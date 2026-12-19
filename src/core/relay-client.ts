import type { TLSSocket } from 'node:tls';
import { connectPeer, PeerTransportError, isRetryablePeerError, readFrame, writeFrame, type PeerIdentity } from './peer-transport.js';
import { setTimeout as delay } from 'node:timers/promises';
import type { TransferPeer } from './transfers.js';
import { decodeInvite, inviteRoutes, type CreatedInvite } from './invites.js';
import { isPrivateEndpointHost } from './endpoints.js';
import { friendName, validateServerMetadata } from './relay-friends-store.js';
import { validHostStats, validLiveStats, encodeLiveStats, legacyHostStats, liveFromLegacy, type HostStats, type LiveStats } from './host-stats.js';
import { sameOffer } from './ownership.js';

/** Relay connections start with one of these frames; `park` and `claim` then run the ordinary transfer protocol. */
export const RELAY_PROTOCOL_VERSION = 1;
export type RelayOperation = 'recover-checkout' | 'recover-host' | 'release-idle' | 'withdraw-offer' | 'recovery-status' | 'status' | 'park' | 'claim' | 'claim-v3' | 'claim-v4' | 'fetch' | 'fetch-v3' | 'fetch-v4' | 'join' | 'invite' | 'friends' | 'gateway-status' | 'game-tunnel' | 'public-status' | 'public-enable' | 'public-disable' | 'remove-friend' | 'invite-for' | 'disband' | 'disband-notice' | 'disband-ack' | 'disband-status' | 'leave' | 'leave-status' | 'initial-publish' | 'host-start' | 'host-running' | 'host-cancel' | 'host-stopped' | 'server-metadata' | 'set-members-can-reset' | 'shared-address' | 'shared-address-set' | 'shared-address-key' | 'host-stats' | 'host-stats-2' | 'host-console' | 'host-console-command';
export const relayRequest = (op: RelayOperation) => ({ type: 'relay', version: RELAY_PROTOCOL_VERSION, op });

/** Bounded shared group console parameters (memory-safe, zero impact on Minecraft). */
export const HOST_CONSOLE_RING_MAX = 400;
export const HOST_CONSOLE_LINE_MAX = 512;
export const HOST_CONSOLE_MIN_ASK_MS = 50;
export const HOST_CONSOLE_SIGNAL_MS = 8000;
export const HOST_CONSOLE_DEMAND_MS = 25000;
export const HOST_CONSOLE_COMMAND_MAX = 1024;
export interface ConsoleLineEntry { seq: number; text: string }
export interface RelayHostConsole {
  supported: boolean;
  hosting: boolean;
  holder: string | null;
  holderName: string | null;
  sessionId: string | null;
  cursor: number;
  reset: boolean;
  lines: ConsoleLineEntry[];
}
export interface RelayConsoleCommandRequest { id: string; sender: string; senderName: string; command: string }
export interface RelayConsoleCommandResult { id: string; ok: boolean; error?: string; attributed?: string }
const ANSI_ESCAPE_RE = /(?:\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])|\u009b[0-?]*[ -/]*[@-~])/g;
export function sanitizeConsoleLine(line: unknown): string {
  return String(line ?? '')
    .replace(ANSI_ESCAPE_RE, '')
    .replace(/\p{Cc}+/gu, ' ')
    .slice(0, HOST_CONSOLE_LINE_MAX);
}
export function validateConsoleCommand(command: unknown): string {
  if (typeof command !== 'string') throw new Error('Enter a console command.');
  if (/\p{Cc}/u.test(command)) throw new Error('Commands must be a single line without control characters.');
  const trimmed = command.trim();
  if (!trimmed || trimmed.length > HOST_CONSOLE_COMMAND_MAX) throw new Error('Enter a command up to 1024 characters.');
  return trimmed;
}

/** The only hostnames this app's public addresses take; shared by the relay store and its clients. */
export const HOST_ENDPOINT_ADDRESS = /^[a-z0-9][a-z0-9-]{0,62}\.(?:tun\.ply\.gg|(?:[a-z0-9]{1,8}\.)?joinmc\.link)$/;
export interface HostEndpoint { address: string; verifiedAt: number }
export function validHostEndpoint(value: unknown): value is HostEndpoint {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.address === 'string' && HOST_ENDPOINT_ADDRESS.test(record.address) &&
    Number.isSafeInteger(record.verifiedAt) && (record.verifiedAt as number) > 0;
}

export interface RelayCustody {
  /** Fingerprint of the current authority: the relay itself while parked, otherwise the PC that claimed it. */
  owner: string;
  state: 'owned' | 'offered' | 'transferred';
  generation: number;
  snapshotId: string;
  /** Set while a claim is waiting for that PC's acknowledgment. Only that PC can complete (retry) it. */
  pendingTarget: string | null;
}
/** A host that admitted a start (or opened a session) and never resolved it. Present only while the relay records
 *  such an observation; `recoverable` is true for every member once that PC has been silent long enough. */
export interface RelayStuckHosting {
  device: string;
  name: string | null;
  silentForMs: number;
  timeoutMs: number;
  /** True while that PC still has a live host session: recovery is refused then. */
  connected: boolean;
  recoverable: boolean;
}
export interface RelayStatus extends RelayCustody { ownerName: string | null; pendingName: string | null; /** True only with a current authenticated host control session; null means unknown, never idle. */ hosting: true | null; /** Null for older relays: absence never proves no pending admission. */ pendingStart: boolean | null; /** The verified join address the current host session published, or null. Only meaningful while `hosting` is true. */ holderEndpoint: HostEndpoint | null; /** Set while a host admission is unresolved; drives the stuck-host recovery control. */ stuckHosting: RelayStuckHosting | null; /** Total size in bytes of the latest stored world snapshot, or null on older relays. */ worldBytes?: number | null }
export type RelayFriendsCustody = 'unknown' | 'parked' | 'pending' | 'held';
export interface RelayFriends {
  serverMetadata?: { owner: string; name: string };
  canManage: boolean;
  owner: string | null;
  members: { name: string; fingerprint: string; you: boolean }[];
  /** Relay ledger knowledge, not a claim about servers it has never seen. */
  custody: RelayFriendsCustody;
  /** A device name only when custody is held; otherwise null. */
  holder: string | null;
  /** Whether non-owner members are allowed to reset the world (default false). */
  membersCanResetWorld?: boolean;
}
type RelayPeer = TransferPeer & { name?: string };

const RELAY_RETRY_DELAY_MS = 200;

/** Fast transient transport drops safe to retry on read-only ops without doubling a full 5 s frame-read stall. */
function isFastRetryableRelayError(error: unknown): boolean {
  if (error instanceof PeerTransportError) return error.code === 'PEER_DISCONNECTED' || error.code === 'PEER_HANDSHAKE_TIMEOUT';
  return isRetryablePeerError(error);
}

async function friendRequestOnce(identity: PeerIdentity, relay: RelayPeer, request: unknown, replyTimeoutMs?: number): Promise<Record<string, unknown>> {
  const socket = await connectPeer(identity, relay.fingerprint, relay.host, relay.port);
  try {
    await writeFrame(socket, request);
    const frame: unknown = await readFrame(socket, 262144, replyTimeoutMs);
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw new Error('Invalid relay reply');
    const reply = frame as Record<string, unknown>;
    // A closed relay admits former members for disband receipts only. Its pinned, explicit
    // refusal of other operations has the same meaning as a refusal during admission.
    if (reply.type === 'error' && reply.message === 'Invite required; untrusted device refused') {
      throw new PeerTransportError('PEER_AUTHORIZATION_DENIED', 'Relay refused: Invite required; untrusted device refused');
    }
    if (reply.type === 'error') throw new Error(`Relay refused: ${String(reply.message).slice(0, 512)}`);
    return reply;
  } finally { socket.destroy(); }
}

async function friendRequest(identity: PeerIdentity, relay: RelayPeer, request: unknown, options: number | { replyTimeoutMs?: number; retryable?: boolean } = {}): Promise<Record<string, unknown>> {
  const replyTimeoutMs = typeof options === 'number' ? options : options.replyTimeoutMs;
  const retryable = typeof options === 'object' && options.retryable === true;
  try {
    return await friendRequestOnce(identity, relay, request, replyTimeoutMs);
  } catch (error) {
    if (!retryable || !isFastRetryableRelayError(error)) throw error;
    await delay(RELAY_RETRY_DELAY_MS);
    return friendRequestOnce(identity, relay, request, replyTimeoutMs);
  }
}

/** Redeem only against the code's pinned relay. Caller persists its local peer/config only after success.
 *  A version-2 code names a second route to the SAME pinned relay (Tailscale + LAN): the TLS pin authenticates the relay
 *  on either address before the token is disclosed, so trying the other route never widens who can redeem it. */
export async function joinRelayInvite(identity: PeerIdentity, code: string, name: string): Promise<{ relayName: string; host: string; port: number }> {
  const invite = decodeInvite(code);
  const memberName = friendName(name);
  if (invite.relayFingerprint === identity.fingerprint) throw new Error('Cannot join your own relay identity');
  const routes = inviteRoutes(invite);
  // One route: retry it once (transient handshake). Two routes: try each once, primary first.
  const attempts = routes.length > 1 ? routes : [routes[0]!, routes[0]!];
  const failures: string[] = [];
  let reply: Record<string, unknown> | undefined, joinedHost = invite.host;
  for (let attempt = 0; attempt < attempts.length; attempt++) {
    const host = attempts[attempt]!;
    try {
      reply = await friendRequest(identity, { fingerprint: invite.relayFingerprint, host, port: invite.port },
        { ...relayRequest('join'), token: invite.token.toString('hex'), name: memberName });
      joinedHost = host;
      break;
    } catch (error) {
      // Only an explicit refusal from the pinned relay warrants this diagnostic. Admission
      // precedes token disclosure, so the relay cannot identify which token condition failed.
      if (error instanceof PeerTransportError && error.code === 'PEER_AUTHORIZATION_DENIED') {
        throw new PeerTransportError(error.code, 'Invitation unavailable: expired, used, revoked or not valid');
      }
      if (!isRetryablePeerError(error)) throw error;
      failures.push(`${host}:${invite.port} (${(error as Error).message})`);
      // Join is replay-safe only with this exact token, certificate and pinned relay: the
      // relay's durable receipt allows the same device to recover a lost response, never another.
      if (attempt + 1 < attempts.length) {
        await delay(150);
        decodeInvite(code); // Expiry still fails closed before a second token disclosure.
        continue;
      }
      const privateOnly = routes.every(route => isPrivateEndpointHost(route));
      const privateRoute = privateOnly
        ? ` The invitation names ${routes.length > 1 ? 'only private addresses' : `a private address (${invite.host})`}, which only work when both PCs share the same home network or VPN (such as Tailscale). Ask the group owner for an invitation that uses a public ingress, or join their Tailscale network.` : '';
      throw new Error(`Could not complete invitation acceptance at ${failures.join(' or ')}. This pinned relay must be reachable separately from the account directory and Minecraft player address.${privateRoute} Retry the same invitation on this PC.`, { cause: error });
    }
  }
  if (!reply || reply.type !== 'relay-joined' || typeof reply.relayName !== 'string') throw new Error('Invalid relay join reply');
  return { relayName: friendName(reply.relayName, 100), host: joinedHost, port: invite.port };
}

/** Member-generated invites default to 24 hours and the relay's configured advertised endpoint. */
export async function relayInvite(identity: PeerIdentity, relay: RelayPeer): Promise<CreatedInvite> {
  return parseInvitation(await friendRequest(identity, relay, relayRequest('invite')), relay);
}

export async function relayInviteFor(identity: PeerIdentity, relay: RelayPeer, fingerprint: string): Promise<CreatedInvite> {
  if (!hex(fingerprint)) throw new Error('Invalid friend');
  return parseInvitation(await friendRequest(identity, relay, { ...relayRequest('invite-for'), fingerprint }), relay);
}

function parseInvitation(reply: Record<string, unknown>, relay: RelayPeer): CreatedInvite {
  if (reply.type !== 'relay-invite' || typeof reply.code !== 'string' || !Number.isSafeInteger(reply.expiresAt)) throw new Error('Invalid relay invite reply');
  const invite = decodeInvite(reply.code);
  if (invite.relayFingerprint !== relay.fingerprint || invite.expiresAt * 1000 !== reply.expiresAt) throw new Error('Invalid relay invite pin or expiry');
  return { code: reply.code, expiresAt: reply.expiresAt as number };
}

export async function relayFriends(identity: PeerIdentity, relay: RelayPeer): Promise<RelayFriends> {
  const reply = await friendRequest(identity, relay, relayRequest('friends'), { retryable: true });
  if (reply.type !== 'relay-friends' || !Array.isArray(reply.members) || reply.members.length > 200 ||
      !['unknown', 'parked', 'pending', 'held'].includes(reply.custody as string) ||
      (reply.custody === 'held' ? typeof reply.holder !== 'string' : reply.holder !== null)) throw new Error('Invalid relay friends reply');
  const members = reply.members.map((value: unknown) => {
    const member = value as Record<string, unknown>;
    if (!member || !hex(member.fingerprint) || typeof member.you !== 'boolean' || member.you !== (member.fingerprint === identity.fingerprint)) throw new Error('Invalid relay member');
    return { name: friendName(member.name, 100), fingerprint: member.fingerprint, you: member.you };
  });
  if (new Set(members.map((member) => member.fingerprint)).size !== members.length || !members.some((member) => member.you)) throw new Error('Invalid relay membership');
  if (reply.canManage !== undefined && typeof reply.canManage !== 'boolean') throw new Error('Invalid group permissions');
  const owner = reply.owner ?? null;
  if (owner !== null && (!hex(owner) || !members.some(m => m.fingerprint === owner))) throw new Error('Invalid group owner');
  if (reply.canManage === true && owner !== identity.fingerprint) throw new Error('Invalid group permissions');
  const metadata = reply.serverMetadata === undefined ? {} : { serverMetadata: validateServerMetadata(reply.serverMetadata, owner) };
  return { ...metadata, members, canManage: reply.canManage === true, owner: owner as string | null, custody: reply.custody as RelayFriendsCustody, holder: reply.holder === null ? null : friendName(reply.holder, 100), ...(reply.membersCanResetWorld === true ? { membersCanResetWorld: true } : {}) };
}

/** Any authenticated group member may rename the group's world (last write wins). */
export async function relaySetServerName(identity: PeerIdentity, relay: RelayPeer, name: string): Promise<void> {
  const current = await relayFriends(identity, relay);
  if (!current.owner) throw new Error('Only a group with an appointed owner can set the server name');
  const metadata = validateServerMetadata({ owner: current.owner, name }, current.owner);
  const reply = await friendRequest(identity, relay, { ...relayRequest('server-metadata'), metadata });
  if (Object.keys(reply).join(',') !== 'type' || reply.type !== 'relay-metadata-saved') throw new Error('Invalid server metadata acknowledgment');
  const readback = await relayFriends(identity, relay);
  if (!readback.serverMetadata || readback.serverMetadata.owner !== current.owner) throw new Error('Canonical server name could not be verified');
}

/** Owner-only group setting: allow or disallow members resetting the world. */
export async function relaySetMembersCanResetWorld(identity: PeerIdentity, relay: RelayPeer, enabled: boolean): Promise<boolean> {
  if (typeof enabled !== 'boolean') throw new Error('Invalid world reset setting');
  const reply = await friendRequest(identity, relay, { ...relayRequest('set-members-can-reset'), enabled });
  if (reply.type !== 'relay-members-can-reset' || reply.enabled !== enabled) throw new Error('World reset setting could not be verified');
  const readback = await relayFriends(identity, relay);
  if ((readback.membersCanResetWorld === true) !== enabled) throw new Error('World reset setting could not be verified');
  return enabled;
}

export async function relayDisbandNotice(identity: PeerIdentity, relay: RelayPeer, ack = false) {
  const reply = await friendRequest(identity, relay, relayRequest(ack ? 'disband-ack' : 'disband-notice'), { retryable: !ack });
  if (reply.type !== 'disband-receipt' || reply.recipient !== identity.fingerprint) throw new Error('Unconfirmed group closure');
  return {owner: friendName(reply.owner, 100), name: friendName(reply.name, 100)};
}

export async function relayDisbandStatus(identity: PeerIdentity, relay: RelayPeer): Promise<{disbanded: boolean}> {
  const reply = await friendRequest(identity, relay, relayRequest('disband-status'), { retryable: true });
  if (Object.keys(reply).sort().join(',') !== 'disbanded,owner,type' || reply.type !== 'relay-disband-status' || reply.owner !== identity.fingerprint || typeof reply.disbanded !== 'boolean') throw new Error('Group revocation could not be verified');
  return { disbanded: reply.disbanded };
}

export async function relayDisbandGroup(identity: PeerIdentity, relay: RelayPeer): Promise<void> {
  const reply = await friendRequest(identity, relay, relayRequest('disband'));
  if (Object.keys(reply).sort().join(',') !== 'owner,type' || reply.type !== 'relay-disbanded' || reply.owner !== identity.fingerprint || !(await relayDisbandStatus(identity, relay)).disbanded) throw new Error('Group may have been disbanded, but revocation could not be verified. Check status before retrying.');
}

export async function relayLeaveStatus(identity: PeerIdentity, relay: RelayPeer): Promise<{left: boolean}> {
  const reply = await friendRequest(identity, relay, relayRequest('leave-status'), { retryable: true });
  if (Object.keys(reply).sort().join(',') !== 'fingerprint,left,type' || reply.type !== 'relay-leave-status' || reply.fingerprint !== identity.fingerprint || typeof reply.left !== 'boolean') throw new Error('Member leave could not be verified');
  return {left: reply.left};
}

/** The pinned group relay refused this PC after the verified handshake: it no longer admits this PC, because the owner
 *  removed it or disbanded the group. Its membership has already ended, so there is nothing left to leave. */
export class RelayMembershipEnded extends Error {}
export function deniedByRelay(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== 'object' || depth > 6) return false;
  if ((error as { code?: unknown }).code === 'PEER_AUTHORIZATION_DENIED') return true;
  const nested = (error as AggregateError).errors;
  return deniedByRelay((error as Error).cause, depth + 1) || (Array.isArray(nested) && nested.some((entry) => deniedByRelay(entry, depth + 1)));
}
export async function relayLeaveGroup(identity: PeerIdentity, relay: RelayPeer): Promise<void> {
  let failure: unknown;
  try {
    const reply = await friendRequest(identity, relay, relayRequest('leave'));
    if (Object.keys(reply).sort().join(',') !== 'fingerprint,type' || reply.type !== 'relay-left' || reply.fingerprint !== identity.fingerprint) throw new Error('Invalid leave acknowledgement');
  } catch (error) { failure = error; }
  // An acknowledgement is not authority. Only this certificate's durable receipt permits local cleanup.
  let status;
  try { status = await relayLeaveStatus(identity, relay); }
  catch (error) {
    // Both requests refused by the pinned relay itself (not offline, not a network error): this PC is no longer admitted.
    if (deniedByRelay(failure) && deniedByRelay(error)) throw new RelayMembershipEnded('The group’s always-on PC no longer admits this PC: the group was closed or this PC was removed. Its membership has already ended.', { cause: error });
    throw new Error('Leave was not verified. Retain the local group and retry on this PC when the relay is online.', {cause: failure ?? error});
  }
  if (!status.left) throw failure ?? new Error('Member leave could not be verified; local association retained');
}

export async function relayRecoverCheckout(identity: PeerIdentity, relay: RelayPeer, fingerprint: string): Promise<void> {
  if (!hex(fingerprint)) throw new Error('Invalid pending recipient');
  const reply = await friendRequest(identity, relay, { ...relayRequest('recover-checkout'), fingerprint });
  if (Object.keys(reply).sort().join(',') !== 'fingerprint,type' || reply.type !== 'relay-checkout-recovered' || reply.fingerprint !== fingerprint) throw new Error('Checkout recovery acknowledgment could not be verified');
  const status = await relayStatus(identity, relay);
  if (!status || status.state !== 'owned' || status.owner !== relay.fingerprint || status.pendingTarget !== null) throw new Error('Checkout recovery readback changed or is unavailable; nothing may start from this receipt');
}

/**
 * Any member: ask the relay to take the world back from a host that has been silent for at least ten minutes.
 * The relay refuses while that PC looks alive and never while a host session is connected.
 */
export async function relayRecoverStuckHosting(identity: PeerIdentity, relay: RelayPeer): Promise<{ generation: number; silentForMs: number }> {
  // The relay serializes this with park/claim work, so a transfer already streaming can delay the reply well past
  // the ordinary five-second control budget.
  const reply = await friendRequest(identity, relay, relayRequest('recover-host'), 60000);
  if (Object.keys(reply).sort().join(',') !== 'generation,silentForMs,type' || reply.type !== 'relay-host-recovered' ||
      !Number.isSafeInteger(reply.generation) || (reply.generation as number) < 1 ||
      !Number.isSafeInteger(reply.silentForMs) || (reply.silentForMs as number) < 0) throw new Error('Stuck-host recovery could not be verified');
  // Read the custody back: an acknowledgment alone is not evidence that the relay owns the world again.
  const status = await relayStatus(identity, relay);
  if (!status || status.state !== 'owned' || status.owner !== relay.fingerprint || status.generation < (reply.generation as number)) {
    throw new Error('Stuck-host recovery readback changed or is unavailable; nothing was assumed');
  }
  return { generation: reply.generation as number, silentForMs: reply.silentForMs as number };
}

/** What the always-on PC knows about a PC that holds the world without hosting it (see RelayNode.releaseIdleHolder). */
export interface RelayIdleRelease {
  released: boolean;
  generation: number | null;
  holderName: string | null;
  silentForMs: number | null;
  releaseAfterMs: number;
  observed: 'none' | 'starting' | 'cancelled' | 'hosting' | 'stopped' | null;
}
/** Thrown when the always-on PC runs a Seed Hosting too old to know a newer request. */
export class RelayTooOld extends Error {}

/**
 * Ask the group's always-on PC for the world held by a PC that isn't hosting it. The relay releases it only when that
 * PC never got it running and has been quiet for its short grace; otherwise it says what it knows. Any member may ask.
 */
export async function relayReleaseIdle(identity: PeerIdentity, relay: RelayPeer): Promise<RelayIdleRelease> {
  let reply: Record<string, unknown>;
  // Serialized with park/claim on the relay, like stuck-host recovery.
  try { reply = await friendRequest(identity, relay, relayRequest('release-idle'), 60000); }
  catch (error) {
    if (/Unsupported relay request/.test(String((error as Error)?.message ?? error))) throw new RelayTooOld('The group’s always-on PC runs an older Seed Hosting.', { cause: error });
    throw error;
  }
  const ms = (value: unknown): number | null => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
  if (reply.type !== 'relay-idle-release' || typeof reply.released !== 'boolean' || ms(reply.releaseAfterMs) === null) throw new Error('Invalid hand-back reply from the always-on PC');
  const observed = ['none', 'starting', 'cancelled', 'hosting', 'stopped'].includes(reply.observed as string) ? reply.observed as RelayIdleRelease['observed'] : null;
  return { released: reply.released, generation: ms(reply.generation), holderName: typeof reply.holderName === 'string' ? friendName(reply.holderName, 100) : null,
    silentForMs: ms(reply.silentForMs), releaseAfterMs: ms(reply.releaseAfterMs)!, observed };
}

export async function relayRemoveFriend(identity: PeerIdentity, relay: RelayPeer, fingerprint: string): Promise<void> {
  if (!hex(fingerprint)) throw new Error('Invalid friend');
  const reply = await friendRequest(identity, relay, { ...relayRequest('remove-friend'), fingerprint });
  if (reply.type !== 'relay-removed' || reply.fingerprint !== fingerprint) throw new Error('Invalid removal reply');
  if ((await relayFriends(identity, relay)).members.some(m => m.fingerprint === fingerprint)) throw new Error('Member removal could not be verified');
}

const hex = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const name = (value: unknown): string | null => typeof value === 'string' ? value.slice(0, 100) : null;

function parseStatus(frame: unknown): RelayStatus | null {
  if (!frame || typeof frame !== 'object') throw new Error('Invalid relay status reply');
  const reply = frame as Record<string, unknown>;
  if (reply.type === 'error') throw new Error(`Relay refused: ${String(reply.message).slice(0, 512)}`);
  if (reply.type !== 'relay-status') throw new Error('Invalid relay status reply');
  if (reply.custody === null) return null;
  const custody = reply.custody as Record<string, unknown>;
  if (!custody || !hex(custody.owner) || !hex(custody.snapshotId) || !['owned', 'offered', 'transferred'].includes(custody.state as string) ||
      !Number.isSafeInteger(custody.generation) || (custody.pendingTarget !== null && !hex(custody.pendingTarget))) {
    throw new Error('Invalid relay status reply');
  }
  const stuck = reply.stuckHosting as Record<string, unknown> | null | undefined;
  const stuckHosting: RelayStuckHosting | null = stuck && typeof stuck === 'object' && !Array.isArray(stuck) &&
    hex(stuck.device) && typeof stuck.silentForMs === 'number' && Number.isFinite(stuck.silentForMs) &&
    typeof stuck.timeoutMs === 'number' && Number.isFinite(stuck.timeoutMs) &&
    typeof stuck.connected === 'boolean' && typeof stuck.recoverable === 'boolean'
    ? { device: stuck.device, name: name(stuck.name), silentForMs: Math.max(0, Math.round(stuck.silentForMs)),
        timeoutMs: Math.max(0, Math.round(stuck.timeoutMs)), connected: stuck.connected, recoverable: stuck.recoverable }
    : null;
  return { owner: custody.owner, state: custody.state as RelayCustody['state'], generation: custody.generation as number,
    snapshotId: custody.snapshotId, pendingTarget: custody.pendingTarget as string | null,
    ownerName: name(reply.ownerName), pendingName: name(reply.pendingName), hosting: reply.hosting === true ? true : null,
    pendingStart: typeof reply.pendingStart === 'boolean' ? reply.pendingStart : null,
    // Lenient: a missing or malformed endpoint is simply "not published", never a reply failure.
    holderEndpoint: validHostEndpoint(reply.holderEndpoint) ? reply.holderEndpoint : null,
    stuckHosting,
    worldBytes: typeof reply.worldBytes === 'number' && Number.isSafeInteger(reply.worldBytes) && reply.worldBytes >= 0 ? reply.worldBytes : null };
}

export async function relayWithdrawOffer(identity: PeerIdentity, relay: RelayPeer, offer: import('./ownership.js').TransferOffer) {
  const request = { ...relayRequest('withdraw-offer'), offer };
  const reply = await friendRequest(identity, relay, request);
  const custody = reply.custody as import('./ownership.js').OwnershipState;
  if (Object.keys(reply).sort().join(',') !== 'custody,disposition,offer,type' || reply.type !== 'relay-withdrawal' ||
      !['accepted','withdrawn'].includes(reply.disposition as string) || !sameOffer(reply.offer, offer) || !custody ||
      !hex(custody.owner) || !hex(custody.snapshotId) || custody.version !== 1 || custody.lineage !== offer.lineage || !Number.isSafeInteger(custody.generation) ||
      (reply.disposition === 'withdrawn' && (custody.owner !== identity.fingerprint || custody.state !== 'transferred' || custody.generation + 1 !== offer.generation || custody.offer)) ||
      (reply.disposition === 'accepted' && custody.generation < offer.generation)) throw new Error('Exact durable offer withdrawal could not be verified');
  // Read the same durable receipt again: an acknowledgment alone is not evidence of durable state.
  const readback = await friendRequest(identity, relay, request);
  if (JSON.stringify(readback) !== JSON.stringify(reply)) throw new Error('Withdrawal receipt changed; recovery remains blocked');
  return { disposition: reply.disposition as 'accepted' | 'withdrawn', offer, custody };
}

export interface GroupRecoveryRemote {
  custody: import('./ownership.js').OwnershipState;
  observation: ({ owner: string; state: 'starting' | 'hosting' | 'cancelled' | 'stopped' } & import('./recovery-journal.js').HostingRevision) | null;
}
export async function relayRecoveryStatus(identity: PeerIdentity, relay: RelayPeer): Promise<GroupRecoveryRemote> {
  const reply = await friendRequest(identity, relay, relayRequest('recovery-status'), { retryable: true });
  const c = reply.custody as GroupRecoveryRemote['custody'];
  const o = reply.observation as GroupRecoveryRemote['observation'];
  if (Object.keys(reply).sort().join(',') !== 'custody,observation,type' || reply.type !== 'relay-recovery-status' ||
      !c || c.version !== 1 || c.owner !== identity.fingerprint || c.state !== 'transferred' || c.offer ||
      !Number.isSafeInteger(c.generation) || c.generation < 1 || !hex(c.snapshotId) || typeof c.lineage !== 'string' || !c.lineage) throw new Error('Invalid exact recovery custody');
  if (o !== null && (!o || o.owner !== identity.fingerprint || o.generation !== c.generation || o.snapshotId !== c.snapshotId || o.lineage !== c.lineage ||
      typeof o.reservation !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(o.reservation) ||
      !['starting', 'hosting', 'cancelled', 'stopped'].includes(o.state))) throw new Error('Invalid exact recovery reservation');
  return { custody: c, observation: o };
}

/** `tunnels`: this PC opens its tunnels to a group address kept online by another PC (sent only to 0.9+ groups). */
export async function relayHostState(identity: PeerIdentity, relay: RelayPeer, op: 'host-start' | 'host-running' | 'host-cancel' | 'host-stopped', revision: { generation: number; snapshotId: string; lineage: string; reservation: string }, options: { tunnels?: boolean } = {}): Promise<void> {
  const reply = await friendRequest(identity, relay, { ...relayRequest(op), ...revision, ...(op === 'host-start' && options.tunnels ? { tunnels: true } : {}) });
  if (Object.keys(reply).sort().join(',') !== 'type' || reply.type !== 'relay-host-accepted') throw new Error('Group hosting admission could not be verified; do not retry an uncertain launch automatically');
}

export interface RelayHostSession {
  close(): void;
  /** Publish (or clear, with null) the verified join address on the retained session socket. Transport errors surface to the caller only. */
  sendEndpoint(endpoint: HostEndpoint | null): Promise<void>;
  /**
   * Publish one live stats sample (numbers only) on the retained session socket: the compact frame once the relay
   * has said it understands it, otherwise the original seven numbers an older relay accepts.
   */
  sendStats(stats: HostStats | LiveStats): Promise<void>;
  /** Announce to a newer relay that this host supports shared live console and remote member commands. */
  sendConsoleReady(): Promise<void>;
  /** Stream bounded console lines (each <= 512 chars, chunked <= 3600 bytes per frame) over the retained session. */
  sendConsoleLines(lines: string[], backlog?: boolean): Promise<void>;
  /** Answer a forwarded member console command after host-side membership + rate-limit verification. */
  sendConsoleCommandResult(result: RelayConsoleCommandResult): Promise<void>;
}
export interface RelayHostSessionOptions {
  /** Called when the relay says a group member is viewing this host's stats. Throttled by the relay. */
  onStatsWanted?: () => void;
  /** Called when a newer relay says a group member is viewing this host's console. */
  onConsoleWanted?: () => void;
  /** Called when a newer relay forwards an authenticated member's console command. Host must verify membership itself. */
  onConsoleCommand?: (request: RelayConsoleCommandRequest) => void | Promise<void>;
  /** Called once when the retained host session socket closes unexpectedly. */
  onClose?: () => void;
}
/** Keep authenticated liveness separate from durable custody; a disconnect never releases the world. */
export async function openRelayHostSession(identity: PeerIdentity, relay: RelayPeer, revision: { generation: number; snapshotId: string; lineage: string; reservation: string }, options: RelayHostSessionOptions = {}): Promise<RelayHostSession> {
  const socket = await connectPeer(identity, relay.fingerprint, relay.host, relay.port);
  try {
    await writeFrame(socket, { ...relayRequest('host-running'), ...revision });
    const reply = await readFrame(socket) as Record<string, unknown>;
    if (reply?.type === 'error') throw new Error(`Relay refused: ${String(reply.message).slice(0, 512)}`);
    if (!reply || Object.keys(reply).join(',') !== 'type' || reply.type !== 'relay-host-accepted') throw new Error('Group host session could not be verified');
    try { if (typeof socket.setKeepAlive === 'function') socket.setKeepAlive(true, 15000); } catch { /* non-TCP stream */ }
    socket.on('error', () => {});
    let closedByCaller = false;
    let notifiedClose = false;
    const notifyClose = () => {
      if (closedByCaller || notifiedClose) return;
      notifiedClose = true;
      try { options.onClose?.(); } catch { /* never crash on reconnect callback */ }
    };
    socket.once('close', notifyClose);
    socket.once('end', notifyClose);
    const relayFeatures = { compactStats: false };
    attachRelaySignalParser(socket, options, relayFeatures);
    return {
      close: () => { closedByCaller = true; socket.destroy(); },
      sendStats: async (stats) => {
        const live = validLiveStats(stats) ? stats : validHostStats(stats) ? liveFromLegacy(stats) : null;
        if (!live) throw new Error('Invalid host stats');
        await writeFrame(socket, relayFeatures.compactStats ? { type: 'host-stats-2', s: encodeLiveStats(live) } : { type: 'host-stats', stats: legacyHostStats(live) });
      },
      sendEndpoint: async (endpoint) => {
        if (endpoint !== null && !validHostEndpoint(endpoint)) throw new Error('Invalid join address: expected a verified hostname or null');
        await writeFrame(socket, endpoint === null
          ? { type: 'host-endpoint', address: null, verifiedAt: null }
          : { type: 'host-endpoint', address: endpoint.address, verifiedAt: endpoint.verifiedAt });
      },
      sendConsoleReady: async () => {
        await writeFrame(socket, { type: 'host-console-ready' });
      },
      sendConsoleLines: async (lines, backlog = false) => {
        if (!lines.length) return;
        let batch: string[] = [];
        let batchBytes = 48;
        const flush = async () => {
          if (!batch.length) return;
          const payload = { type: 'host-console', backlog: Boolean(backlog), lines: batch };
          batch = [];
          batchBytes = 48;
          await writeFrame(socket, payload);
        };
        for (const raw of lines) {
          const clean = sanitizeConsoleLine(raw);
          const est = Buffer.byteLength(JSON.stringify(clean)) + 2;
          if (batch.length >= 48 || (batch.length > 0 && batchBytes + est > 3500)) await flush();
          batch.push(clean);
          batchBytes += est;
        }
        await flush();
      },
      sendConsoleCommandResult: async (result) => {
        const frame: Record<string, unknown> = { type: 'host-console-command-result', id: result.id, ok: Boolean(result.ok) };
        if (typeof result.error === 'string' && result.error) frame.error = result.error.slice(0, 300);
        if (typeof result.attributed === 'string' && result.attributed) frame.attributed = sanitizeConsoleLine(result.attributed);
        await writeFrame(socket, frame);
      },
    };
  } catch (error) { socket.destroy(); throw error; }
}

function pickStats(stats: HostStats): HostStats {
  return { cpuPercent: stats.cpuPercent, memoryUsedMiB: stats.memoryUsedMiB, memoryTotalMiB: stats.memoryTotalMiB, serverMemoryMiB: stats.serverMemoryMiB,
    playersOnline: stats.playersOnline, playersMax: stats.playersMax, uptimeSeconds: stats.uptimeSeconds };
}

/** Incremental reader for the relay's small signals and forwarded console commands on a retained host session. Anything unexpected closes only this session. */
function attachRelaySignalParser(socket: TLSSocket, options: RelayHostSessionOptions, features: { compactStats: boolean }): void {
  let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  socket.on('data', (chunk: Buffer) => {
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    if (buffer.length > 16384) { socket.destroy(); return; }
    let offset = 0;
    while (buffer.length - offset >= 4) {
      const length = buffer.readUInt32BE(offset);
      if (length < 1 || length > 4096) { socket.destroy(); return; }
      if (buffer.length - offset < 4 + length) break;
      let frame: unknown;
      try { frame = JSON.parse(buffer.subarray(offset + 4, offset + 4 + length).toString('utf8')); } catch { frame = null; }
      offset += 4 + length;
      const record = frame as Record<string, unknown> | null;
      if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
      const keys = Object.keys(record).sort().join(',');
      if (keys === 'type' && (record.type === 'stats-wanted' || record.type === 'stats-wanted-2')) {
        // The second frame of a newer relay's signal only says it accepts the compact frame; the first already asked.
        if (record.type === 'stats-wanted-2') { features.compactStats = true; continue; }
        try { options.onStatsWanted?.(); } catch { /* a listener failure never breaks the session */ }
      } else if (keys === 'type' && record.type === 'console-wanted') {
        try { options.onConsoleWanted?.(); } catch { /* never break host session */ }
      } else if (keys === 'type' && record.type === 'host-ping') {
        void writeFrame(socket, { type: 'host-pong' }).catch(() => {});
      } else if (record.type === 'host-console-command' && keys === 'command,id,sender,senderName,type' &&
          typeof record.id === 'string' && record.id.length > 0 && record.id.length <= 64 &&
          hex(record.sender) && typeof record.senderName === 'string' && typeof record.command === 'string') {
        try {
          void Promise.resolve(options.onConsoleCommand?.({
            id: record.id,
            sender: record.sender,
            senderName: record.senderName.slice(0, 100),
            command: record.command.slice(0, HOST_CONSOLE_COMMAND_MAX),
          })).catch(() => {});
        } catch { /* never break host session */ }
      }
    }
    if (offset > 0) buffer = buffer.subarray(offset);
  });
}

/** What a group member sees about the PC hosting the group's server right now. */
export interface RelayHostStats {
  /** True only with a current authenticated host session; null means not hosting or unknown. */
  hosting: true | null;
  holder: string | null;
  holderName: string | null;
  /** How long that host session has been hosting, measured on the relay (no cross-PC clock skew). */
  hostingForMs: number | null;
  endpoint: HostEndpoint | null;
  stats: HostStats | null;
  /** Age of `stats` when the relay answered. */
  statsAgeMs: number | null;
}
/** Read the live host stats. Asking is also what tells the host somebody is viewing; it samples only then. */
export async function relayHostStats(identity: PeerIdentity, relay: RelayPeer): Promise<RelayHostStats> {
  const reply = await friendRequest(identity, relay, relayRequest('host-stats'), { retryable: true });
  if (reply.type !== 'relay-host-stats' || Object.keys(reply).sort().join(',') !== 'endpoint,holder,holderName,hosting,hostingForMs,stats,statsAgeMs,type') throw new Error('Invalid host stats reply');
  const hosting = reply.hosting === true ? true : null;
  const ms = (value: unknown): number | null => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
  if (!hosting) return { hosting: null, holder: null, holderName: null, hostingForMs: null, endpoint: null, stats: null, statsAgeMs: null };
  if (!hex(reply.holder)) throw new Error('Invalid host stats reply');
  const stats = validHostStats(reply.stats) ? pickStats(reply.stats) : null;
  return { hosting, holder: reply.holder, holderName: typeof reply.holderName === 'string' ? friendName(reply.holderName, 100) : null,
    hostingForMs: ms(reply.hostingForMs), endpoint: validHostEndpoint(reply.endpoint) ? { address: reply.endpoint.address, verifiedAt: reply.endpoint.verifiedAt } : null,
    stats, statsAgeMs: stats ? ms(reply.statsAgeMs) : null };
}

/** The same picture with the full live record (server CPU share, -Xmx scale, TPS, MSPT) when the relay has it. */
export interface RelayLiveStats extends Omit<RelayHostStats, 'stats'> { stats: LiveStats | null }

/** Relays (by pinned fingerprint) that answered the newer op as unsupported: asked the original op for a while. */
const olderRelays = new Map<string, number>();
const OLDER_RELAY_RECHECK_MS = 10 * 60_000;
/**
 * Read the live host stats with the full record. An older relay does not know this op: then the original seven
 * numbers are returned with the newer four unknown (null), and that relay is remembered so a viewer refreshing every
 * second does not send a refused request each time.
 */
export async function relayLiveStats(identity: PeerIdentity, relay: RelayPeer): Promise<RelayLiveStats> {
  const olderAt = olderRelays.get(relay.fingerprint);
  if (olderAt === undefined || Date.now() - olderAt > OLDER_RELAY_RECHECK_MS) {
    let reply: Record<string, unknown> | null = null;
    try { reply = await friendRequest(identity, relay, relayRequest('host-stats-2'), { retryable: true }); }
    catch (error) {
      if (!/Unsupported relay request/.test((error as Error)?.message ?? '')) throw error;
      olderRelays.set(relay.fingerprint, Date.now());
      if (olderRelays.size > 64) olderRelays.clear();
    }
    if (reply) {
      olderRelays.delete(relay.fingerprint);
      if (reply.type !== 'relay-host-stats-2' || Object.keys(reply).sort().join(',') !== 'endpoint,holder,holderName,hosting,hostingForMs,stats,statsAgeMs,type') throw new Error('Invalid host stats reply');
      return hostStatsReply(reply, validLiveStats(reply.stats) ? { ...reply.stats } : null);
    }
  }
  const legacy = await relayHostStats(identity, relay);
  return { ...legacy, stats: legacy.stats ? liveFromLegacy(legacy.stats) : null };
}

function hostStatsReply<T>(reply: Record<string, unknown>, stats: T | null) {
  const ms = (value: unknown): number | null => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
  if (reply.hosting !== true) return { hosting: null, holder: null, holderName: null, hostingForMs: null, endpoint: null, stats: null, statsAgeMs: null };
  if (!hex(reply.holder)) throw new Error('Invalid host stats reply');
  return { hosting: true as const, holder: reply.holder as string, holderName: typeof reply.holderName === 'string' ? friendName(reply.holderName, 100) : null,
    hostingForMs: ms(reply.hostingForMs), endpoint: validHostEndpoint(reply.endpoint) ? { address: reply.endpoint.address, verifiedAt: reply.endpoint.verifiedAt } : null,
    stats, statsAgeMs: stats ? ms(reply.statsAgeMs) : null };
}

/** Relays that don't yet support `host-console`: remembered briefly so older relays degrade quietly with zero errors. */
const olderConsoleRelays = new Map<string, number>();

/** Read the shared live console backlog / incremental delta from the active group host. Mixed-version safe. */
export async function relayHostConsole(identity: PeerIdentity, relay: RelayPeer, after = 0): Promise<RelayHostConsole> {
  if (!Number.isSafeInteger(after) || after < 0) throw new Error('Invalid console cursor');
  const emptyUnsupported: RelayHostConsole = { supported: false, hosting: false, holder: null, holderName: null, sessionId: null, cursor: 0, reset: false, lines: [] };
  const olderAt = olderConsoleRelays.get(relay.fingerprint);
  if (olderAt !== undefined && Date.now() - olderAt <= OLDER_RELAY_RECHECK_MS) return emptyUnsupported;
  let reply: Record<string, unknown>;
  try {
    reply = await friendRequest(identity, relay, { ...relayRequest('host-console'), after }, { retryable: true });
  } catch (error) {
    if (/Unsupported relay request/.test((error as Error)?.message ?? '')) {
      olderConsoleRelays.set(relay.fingerprint, Date.now());
      if (olderConsoleRelays.size > 64) olderConsoleRelays.clear();
      return emptyUnsupported;
    }
    throw error;
  }
  olderConsoleRelays.delete(relay.fingerprint);
  if (reply.type !== 'relay-host-console' ||
      Object.keys(reply).sort().join(',') !== 'cursor,holder,holderName,hosting,lines,reset,sessionId,supported,type' ||
      typeof reply.hosting !== 'boolean' || typeof reply.supported !== 'boolean' || typeof reply.reset !== 'boolean' ||
      !Number.isSafeInteger(reply.cursor) || (reply.cursor as number) < 0 || !Array.isArray(reply.lines)) {
    throw new Error('Invalid shared console reply');
  }
  if (!reply.hosting) {
    return { supported: reply.supported, hosting: false, holder: null, holderName: null, sessionId: null, cursor: 0, reset: false, lines: [] };
  }
  if (!hex(reply.holder)) throw new Error('Invalid shared console reply');
  const lines: ConsoleLineEntry[] = [];
  for (const item of reply.lines.slice(-HOST_CONSOLE_RING_MAX)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    if (!Number.isSafeInteger(entry.seq) || (entry.seq as number) < 1 || typeof entry.text !== 'string') continue;
    lines.push({ seq: entry.seq as number, text: sanitizeConsoleLine(entry.text) });
  }
  const sessionId = typeof reply.sessionId === 'string' && reply.sessionId.length > 0 && reply.sessionId.length <= 64 ? reply.sessionId : null;
  return {
    supported: reply.supported,
    hosting: true,
    holder: reply.holder,
    holderName: typeof reply.holderName === 'string' ? friendName(reply.holderName, 100) : null,
    sessionId,
    cursor: reply.cursor as number,
    reset: reply.reset,
    lines,
  };
}

/** Send a console command from an authenticated group member to the currently hosting PC. */
export async function relayHostConsoleCommand(identity: PeerIdentity, relay: RelayPeer, command: string): Promise<{ ok: true; attributed: string }> {
  const clean = validateConsoleCommand(command);
  let reply: Record<string, unknown>;
  try {
    reply = await friendRequest(identity, relay, { ...relayRequest('host-console-command'), command: clean }, 10000);
  } catch (error) {
    if (/Unsupported relay request/.test((error as Error)?.message ?? '')) {
      olderConsoleRelays.set(relay.fingerprint, Date.now());
      throw new Error('This group’s always-on PC is running an older Seed Hosting that doesn’t support shared console commands yet.');
    }
    throw error;
  }
  if (reply.type !== 'relay-host-console-command' || Object.keys(reply).sort().join(',') !== 'attributed,ok,type' ||
      reply.ok !== true || typeof reply.attributed !== 'string') {
    throw new Error('Invalid console command reply');
  }
  return { ok: true, attributed: sanitizeConsoleLine(reply.attributed) };
}

/** A member's Start may request ONLY the enrolled owner's bound, safely stopped initial revision. */
export async function relayInitialPublish(identity: PeerIdentity, relay: RelayPeer): Promise<void> {
  // This reply includes snapshot creation and local park, not just a control lookup.
  // Give stopped large worlds up to two minutes (the transport's maximum), without
  // extending status/admission deadlines. Expiry closes only this request socket;
  // it does not cancel publication or authorize a claim/launch on uncertain state.
  const reply = await friendRequest(identity, relay, relayRequest('initial-publish'), 120000);
  if (Object.keys(reply).sort().join(',') !== 'type' || reply.type !== 'relay-initial-published') throw new Error('Initial publication could not be verified');
}

/**
 * Highest verified transfer protocol version advertised by each pinned relay (2 for 0.9.x, 3 for binary streaming,
 * 4 for 1.0.6+). 1.0.6 relays keep `transferVersion: 3` for 1.0.5 members and announce 4 in `transferVersionMax`.
 */
const relayTransferVersions = new Map<string, 2 | 3 | 4>();
export function relayTransferVersion(fingerprint: string): 2 | 3 | 4 {
  return relayTransferVersions.get(fingerprint) ?? 2;
}
function rememberTransferVersion(fingerprint: string, frame: unknown): void {
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return;
  const reply = frame as Record<string, unknown>;
  const v = reply.transferVersionMax === 4 ? 4 : reply.transferVersion === 3 ? 3 : 2;
  if (relayTransferVersions.size >= 128 && !relayTransferVersions.has(fingerprint)) relayTransferVersions.clear();
  relayTransferVersions.set(fingerprint, v);
}

/** Ask the relay what it holds. Read-only; also serves as the reachability check before any offer is prepared. */
export async function relayStatus(identity: PeerIdentity, relay: RelayPeer, options: { retries?: number } = {}): Promise<RelayStatus | null> {
  const attempt = async (): Promise<RelayStatus | null> => {
    const socket = await connectPeer(identity, relay.fingerprint, relay.host, relay.port);
    try {
      await writeFrame(socket, relayRequest('status'));
      const raw = await readFrame(socket);
      const parsed = parseStatus(raw);
      rememberTransferVersion(relay.fingerprint, raw);
      return parsed;
    } finally { socket.destroy(); }
  };
  const retries = options.retries ?? 1;
  try { return await attempt(); }
  catch (error) {
    if (retries < 1 || !isFastRetryableRelayError(error)) throw error;
    await delay(RELAY_RETRY_DELAY_MS);
    return attempt();
  }
}

/** Open a pinned relay connection that has already selected an operation. */
export async function openRelayOperation(identity: PeerIdentity, relay: TransferPeer, op: 'park' | 'claim' | 'claim-v3' | 'claim-v4' | 'fetch' | 'fetch-v3' | 'fetch-v4'): Promise<TLSSocket> {
  const socket = await connectPeer(identity, relay.fingerprint, relay.host, relay.port);
  try { await writeFrame(socket, relayRequest(op)); return socket; }
  catch (error) { socket.destroy(); throw error; }
}

export interface RelayPublicStatus { state: string; address: string | null; detail: string; approveUrl: string | null }
const PUBLIC_STATES = new Set(['off', 'unsupported', 'downloading', 'approve', 'starting', 'creating', 'pending', 'reserved', 'reachable', 'error']);
/** The always-on PC's public address, controlled from a member PC. Reply fields are validated, never trusted. */
export async function relayPublic(identity: PeerIdentity, relay: RelayPeer, op: 'public-status' | 'public-enable' | 'public-disable'): Promise<RelayPublicStatus> {
  const reply = await friendRequest(identity, relay, relayRequest(op), { retryable: op === 'public-status' });
  if (reply.type !== 'relay-public' || !PUBLIC_STATES.has(reply.state as string) || typeof reply.detail !== 'string') throw new Error('Invalid public address reply');
  const address = typeof reply.address === 'string' && /^[a-z0-9][a-z0-9-]{0,62}\.(?:tun\.ply\.gg|(?:[a-z0-9]{1,8}\.)?joinmc\.link)$/.test(reply.address) ? reply.address : null;
  const approveUrl = typeof reply.approveUrl === 'string' && /^https:\/\/playit\.gg\/claim\/[a-f0-9]{10}$/.test(reply.approveUrl) ? reply.approveUrl : null;
  return { state: reply.state as string, address, detail: reply.detail.slice(0, 300), approveUrl };
}

/** The group's one public playit address: identical on every PC, whether or not this PC is the one hosting. */
export interface RelaySharedAddressView { configured: boolean; address: string | null; port: number | null; hosting: boolean; holder: string | null; name: string | null;
  /** The group's agent or tunnel was deleted on playit.gg (false from groups on older versions, which can't tell). */
  gone: boolean;
  /** The group owner (who can set the address up again), or null from groups on older versions. */
  owner: string | null }
const playitHostname = /^[a-z0-9][a-z0-9-]{0,62}\.(?:tun\.ply\.gg|(?:[a-z0-9]{1,8}\.)?joinmc\.link)$/;
/** Anyone in the group may read the address; it is never a secret, only the agent key is. */
export async function relaySharedAddress(identity: PeerIdentity, relay: RelayPeer): Promise<RelaySharedAddressView> {
  const reply = await friendRequest(identity, relay, relayRequest('shared-address'), { retryable: true });
  if (reply.type !== 'relay-shared-address' || typeof reply.configured !== 'boolean' || typeof reply.hosting !== 'boolean') throw new Error('Invalid group public address reply');
  const address = reply.configured === true && typeof reply.address === 'string' && playitHostname.test(reply.address) ? reply.address : null;
  const port = reply.configured === true && Number.isInteger(reply.port) && (reply.port as number) >= 1 && (reply.port as number) <= 65535 ? reply.port as number : null;
  if (reply.configured === true && (address === null || port === null)) throw new Error('Invalid group public address');
  const holder = typeof reply.holder === 'string' && /^[a-f0-9]{64}$/.test(reply.holder) ? reply.holder : null;
  let name: string | null = null;
  try { if (typeof reply.name === 'string') name = validateServerMetadata({ owner: '0'.repeat(64), name: reply.name }, '0'.repeat(64)).name; }
  catch { name = null; }
  const owner = typeof reply.owner === 'string' && /^[a-f0-9]{64}$/.test(reply.owner) ? reply.owner : null;
  return { configured: reply.configured === true, address, port, hosting: reply.hosting === true, holder, name, gone: reply.configured === true && reply.gone === true, owner };
}
/** Appointed owner only: publish the group's dedicated agent and the one tunnel every member will use. */
export async function relaySetSharedAddress(identity: PeerIdentity, relay: RelayPeer, record: { agentId: string; tunnelId: string; tunnelName: string; address: string; port: number }, key: string): Promise<void> {
  const reply = await friendRequest(identity, relay, { ...relayRequest('shared-address-set'), record: { version: 1, agentId: record.agentId, tunnelId: record.tunnelId, tunnelName: record.tunnelName, address: record.address, port: record.port, key } });
  if (Object.keys(reply).join(',') !== 'type' || reply.type !== 'relay-shared-address-saved') throw new Error('Invalid group public address acknowledgment');
  const readback = await relaySharedAddress(identity, relay);
  if (!readback.configured || readback.address !== record.address || readback.port !== record.port) throw new Error('The group public address could not be verified');
}
/** Lease holder only. The relay refuses this to every other member of the group. */
export async function relaySharedAddressKey(identity: PeerIdentity, relay: RelayPeer): Promise<{ record: { version: 1; agentId: string; tunnelId: string; tunnelName: string; address: string; port: number }; key: string }> {
  const reply = await friendRequest(identity, relay, relayRequest('shared-address-key'), { retryable: true });
  if (reply.type !== 'relay-shared-key' || typeof reply.key !== 'string' || !/^[a-fA-F0-9]{32,256}$/.test(reply.key)) throw new Error('Invalid group agent key reply');
  const record = reply.record as Record<string, unknown> | undefined;
  if (!record || record.version !== 1 || typeof record.agentId !== 'string' || typeof record.tunnelId !== 'string' ||
      typeof record.tunnelName !== 'string' || typeof record.address !== 'string' || !playitHostname.test(record.address) ||
      !Number.isInteger(record.port) || (record.port as number) < 1 || (record.port as number) > 65535) throw new Error('Invalid group public address reply');
  return { record: { version: 1, agentId: record.agentId, tunnelId: record.tunnelId, tunnelName: record.tunnelName, address: record.address, port: record.port as number }, key: reply.key };
}
