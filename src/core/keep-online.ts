import { createHash, createPrivateKey, randomUUID, X509Certificate } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { TLSSocket } from 'node:tls';
import { connectPeer, isRetryablePeerError, readFrame, writeFrame, type PeerIdentity } from './peer-transport.js';
import { RelayTooOld, type RelayOperation } from './relay-client.js';
import { receiveSnapshot } from './transfers.js';
import { friendName, fingerprintOK, alwaysOnModeOK, readRelayConfig, type AlwaysOnMode } from './relay-friends-store.js';
import { syncDirectory } from './snapshots.js';
import type { IdentityVault } from './identity-store.js';
import type { RelayNode } from './relay.js';

/*
 * "Keep this group online" — the member side of docs/always-on.md: read the group's setting, ask to keep the group
 * online on this PC, let the owner allow it, and take over the group's authority once allowed.
 */

export type { AlwaysOnMode } from './relay-friends-store.js';
export interface AlwaysOnView {
  alwaysOn: {
    mode: AlwaysOnMode; device: string; deviceName: string; since: number; migrated: boolean;
    address?: string | null;
    addressPhase?: 'online' | 'setup' | 'needs-setup' | 'error' | null;
    addressDetail?: string | null;
  } | null;
  request: { device: string; deviceName: string; mode: AlwaysOnMode; approved: boolean; at: number } | null;
  moving: boolean;
  youKeepItOnline: boolean;
  youOwn: boolean;
  /** The group owner's name (null from groups on an older version). */
  ownerName: string | null;
}
interface RelayPeer { fingerprint: string; host: string; port: number }

const request = (op: RelayOperation | string, extra: Record<string, unknown> = {}) => ({ type: 'relay', version: 1, op, ...extra });

async function ask(identity: PeerIdentity, relay: RelayPeer, frame: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>> {
  const socket = await connectPeer(identity, relay.fingerprint, relay.host, relay.port);
  try {
    await writeFrame(socket, frame);
    const reply = await readFrame(socket, 65536, timeoutMs);
    if (!reply || typeof reply !== 'object' || Array.isArray(reply)) throw new Error('Invalid reply from the group');
    if (reply.type === 'error') {
      const message = String(reply.message).slice(0, 512);
      if (/Unsupported relay request/.test(message)) throw new RelayTooOld('The PC that runs this group has an older Seed Hosting. Update Seed Hosting on every PC in the group.');
      throw new Error(`Relay refused: ${message}`);
    }
    return reply;
  } finally { socket.destroy(); }
}

const PLAYIT_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.(?:tun\.ply\.gg|(?:[a-z0-9]{1,8}\.)?joinmc\.link)$/;
const PHASES = new Set(['online', 'setup', 'needs-setup', 'error']);

function parseView(reply: Record<string, unknown>): AlwaysOnView {
  if (reply.type !== 'relay-always-on') throw new Error('Invalid always-on reply');
  const on = reply.alwaysOn as Record<string, unknown> | null, req = reply.request as Record<string, unknown> | null;
  const time = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0;
  if (on !== null && (!on || !alwaysOnModeOK(on.mode) || !fingerprintOK(on.device) || !time(on.since) || typeof on.migrated !== 'boolean')) throw new Error('Invalid always-on reply');
  if (req !== null && (!req || !alwaysOnModeOK(req.mode) || !fingerprintOK(req.device) || typeof req.approved !== 'boolean' || !time(req.at))) throw new Error('Invalid always-on reply');
  if (typeof reply.moving !== 'boolean' || typeof reply.youKeepItOnline !== 'boolean' || typeof reply.youOwn !== 'boolean') throw new Error('Invalid always-on reply');
  const parsedAddr = on && typeof on.address === 'string' && PLAYIT_HOST.test(on.address) ? on.address : on?.address === null ? null : undefined;
  const parsedPhase = on && typeof on.addressPhase === 'string' && PHASES.has(on.addressPhase) ? on.addressPhase as 'online' | 'setup' | 'needs-setup' | 'error' : on?.addressPhase === null ? null : undefined;
  const parsedDetail = on && typeof on.addressDetail === 'string' ? on.addressDetail.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 400) : on?.addressDetail === null ? null : undefined;
  return {
    alwaysOn: on ? {
      mode: on.mode as AlwaysOnMode, device: on.device as string, deviceName: friendName(on.deviceName, 100), since: on.since as number, migrated: on.migrated as boolean,
      ...(parsedAddr !== undefined ? { address: parsedAddr } : {}),
      ...(parsedPhase !== undefined ? { addressPhase: parsedPhase } : {}),
      ...(parsedDetail !== undefined ? { addressDetail: parsedDetail } : {}),
    } : null,
    request: req ? { device: req.device as string, deviceName: friendName(req.deviceName, 100), mode: req.mode as AlwaysOnMode, approved: req.approved as boolean, at: req.at as number } : null,
    moving: reply.moving, youKeepItOnline: reply.youKeepItOnline, youOwn: reply.youOwn,
    ownerName: typeof reply.ownerName === 'string' && reply.ownerName.trim() ? friendName(reply.ownerName, 100) : null,
  };
}

export async function relayAlwaysOnStatus(identity: PeerIdentity, relay: RelayPeer, options: { retries?: number; retryDelayMs?: number } = {}): Promise<AlwaysOnView> {
  const retries = Math.max(0, options.retries ?? 1);
  const retryDelayMs = Math.max(10, options.retryDelayMs ?? 350);
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return parseView(await ask(identity, relay, request('always-on-status')));
    } catch (error) {
      lastError = error;
      if (attempt >= retries || error instanceof RelayTooOld || !isRetryablePeerError(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
  throw lastError;
}

/** Owner-only remote Turn off: turns Keep this group online off on whichever PC currently keeps it online. */
export async function relayKeepOnlineDisable(identity: PeerIdentity, relay: RelayPeer): Promise<AlwaysOnView> {
  return parseView(await ask(identity, relay, request('keep-online-disable')));
}

export async function relayKeepOnlineRequest(identity: PeerIdentity, relay: RelayPeer, mode: AlwaysOnMode): Promise<AlwaysOnView> {
  if (!alwaysOnModeOK(mode)) throw new Error('Unknown always-on mode');
  return parseView(await ask(identity, relay, request('keep-online-request', { mode })));
}

/** This PC no longer asks to keep the group online (its switch was turned off before the owner answered). */
export async function relayKeepOnlineWithdraw(identity: PeerIdentity, relay: RelayPeer): Promise<AlwaysOnView> {
  return parseView(await ask(identity, relay, request('keep-online-withdraw')));
}

export async function relayKeepOnlineApprove(identity: PeerIdentity, relay: RelayPeer, device: string, allow: boolean): Promise<AlwaysOnView> {
  if (!fingerprintOK(device) || typeof allow !== 'boolean') throw new Error('Invalid request');
  return parseView(await ask(identity, relay, request('keep-online-approve', { device, allow })));
}

/** Mode B: ask the always-on PC to stop the world it runs and hand it back, so this PC can start it. */
export async function relayAlwaysOnYield(identity: PeerIdentity, relay: RelayPeer): Promise<void> {
  const reply = await ask(identity, relay, request('always-on-yield'), 100_000);
  if (reply.type !== 'relay-yielded') throw new Error('Invalid reply from the always-on PC');
}

/**
 * The 0.9 upgrade: a group whose authority already runs on this PC (every 0.8.2 group: its world rests here between
 * hosts) becomes "Address + hand-offs" kept online by this PC's app, `localDevice`. Decided once per group: a later
 * explicit "off" is never undone. Nothing about the world, ledger or store changes. Returns whether it turned it on.
 */
export async function migrateAlwaysOn(relay: RelayNode, localDevice: string): Promise<boolean> {
  const config = await readRelayConfig(relay.root, relay.name);
  if (config.alwaysOnDecided || config.alwaysOn || config.disbandedBy || config.movedTo || config.moving) return false;
  if (!config.owner || !config.trusted.some(member => member.fingerprint === localDevice)) return false;
  await relay.setAlwaysOn(localDevice, 'address', { migrated: true });
  return true;
}

// ---------------------------------------------------------------- taking over the group's authority

const MOVE_FILE = /^(?:relay\.json|contacts\.json|host-observation\.json|ownership\.sqlite|invites\/[a-f0-9]{64}\.json)$/;
export interface ReceivedHome { root: string; id: string; fingerprint: string }

/**
 * Receive a group's authority from the PC that runs it (it must have allowed this PC first) into `root`, a new folder
 * that must not exist yet. Everything is verified and written to `<root>.staging` first; the folder appears under its
 * final name, with a `home-pending.json` marker, only after every byte checked out. The caller then asks the old PC to
 * commit (finishHomeMove) and starts serving only after it did.
 */
export async function receiveGroupHome(identity: PeerIdentity, relay: RelayPeer, root: string, vault: IdentityVault): Promise<ReceivedHome> {
  const staging = `${root}.staging`;
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  const socket = await connectPeer(identity, relay.fingerprint, relay.host, relay.port);
  try {
    await writeFrame(socket, request('home-move'));
    const hello = await readFrame(socket, 1048576, 120_000);
    if (hello?.type === 'error') throw new Error(`Relay refused: ${String(hello.message).slice(0, 512)}`);
    if (hello?.type !== 'relay-home' || typeof hello.id !== 'string' || !/^[a-f0-9-]{36}$/.test(hello.id) || !Array.isArray(hello.files) || hello.files.length > 2000) throw new Error('Invalid move from the group');
    const id = hello.id as string;
    const { certPem, keyPem, fingerprint } = hello.identity ?? {};
    if (typeof certPem !== 'string' || typeof keyPem !== 'string' || fingerprint !== relay.fingerprint) throw new Error('The group sent a key for a different group');
    const cert = new X509Certificate(certPem);
    if (createHash('sha256').update(cert.raw).digest('hex') !== relay.fingerprint || !cert.checkPrivateKey(createPrivateKey(keyPem))) throw new Error('The group sent a key that does not match it');
    const seen = new Set<string>();
    for (const file of hello.files as Array<Record<string, unknown>>) {
      if (typeof file?.name !== 'string' || !MOVE_FILE.test(file.name) || seen.has(file.name) || !Number.isSafeInteger(file.size) || (file.size as number) < 0 ||
          (file.size as number) > 256 * 1024 ** 2 || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error('Invalid move from the group');
      seen.add(file.name);
      const parts: Buffer[] = [];
      let received = 0;
      while (received < (file.size as number)) {
        const chunk = await readFrame(socket, 1048576, 60_000);
        if (chunk?.type !== 'relay-home-chunk' || typeof chunk.data !== 'string') throw new Error('Invalid move from the group');
        const data = Buffer.from(chunk.data, 'base64');
        received += data.length; parts.push(data);
        if (received > (file.size as number)) throw new Error('Invalid move from the group');
      }
      const data = Buffer.concat(parts);
      if (createHash('sha256').update(data).digest('hex') !== file.sha256) throw new Error('A group file was damaged on the way; nothing was changed');
      const target = path.join(staging, ...(file.name as string).split('/'));
      await mkdir(path.dirname(target), { recursive: true });
      await durableWrite(target, data);
    }
    if (!seen.has('relay.json')) throw new Error('Invalid move from the group');
    // The group's address key arrives in the clear over the pinned channel; it is kept only locked with this PC's own
    // key store (the copy in relay.json was locked with the old PC's, which this PC can't read).
    const sharedKey = hello.sharedAddressKey;
    if (typeof sharedKey === 'string' && /^[a-fA-F0-9]{32,256}$/.test(sharedKey)) {
      const file = path.join(staging, 'relay.json');
      const config = JSON.parse(await readFile(file, 'utf8'));
      if (config?.sharedAddress && typeof config.sharedAddress === 'object') {
        config.sharedAddress.keyEncrypted = vault.encrypt(sharedKey).toString('base64');
        await durableWrite(file, Buffer.from(JSON.stringify(config)));
      }
    }
    const snapshotId = hello.snapshotId;
    if (snapshotId !== null) {
      if (typeof snapshotId !== 'string' || !/^[a-f0-9]{64}$/.test(snapshotId)) throw new Error('Invalid move from the group');
      let got: string | null = null;
      await receiveSnapshot(socket, relay.fingerprint, path.join(staging, 'store'), async (snapshot) => { got = snapshot.id; });
      if (got !== snapshotId) throw new Error('The group sent a different world than it announced');
    }
    // The group's key is kept with this PC's own OS key store, never in plain text.
    await durableWrite(path.join(staging, 'identity.json'), Buffer.from(JSON.stringify({ version: 1, certPem, fingerprint, encryptedKey: vault.encrypt(keyPem).toString('base64') })));
    await durableWrite(path.join(staging, 'home-pending.json'), Buffer.from(JSON.stringify({ version: 1, id, from: relay, committed: false })));
    await syncDirectory(staging);
    await rename(staging, root);
    await syncDirectory(path.dirname(root));
    socket.destroy();
    // Confirming the verified copy commits the move on the old PC. A lost reply is recovered by finishHomeMove.
    const committed = await ask(identity, relay, request('home-move-status', { id }), 15_000).catch(() => null);
    if (committed?.type === 'relay-home-committed' && committed.id === id) await markCommitted(root, id, relay);
    else if (committed?.type === 'relay-home-cancelled') { await rm(root, { recursive: true, force: true }); throw new Error('The move was cancelled by the PC that runs the group; nothing changed. Try again.'); }
    return { root, id, fingerprint: relay.fingerprint };
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  } finally { (socket as TLSSocket).destroy(); }
}

async function durableWrite(file: string, data: Buffer): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
  await rename(temporary, file);
}

async function markCommitted(root: string, id: string, from: RelayPeer): Promise<void> {
  await durableWrite(path.join(root, 'home-pending.json'), Buffer.from(JSON.stringify({ version: 1, id, from, committed: true })));
}

export interface PendingHome { id: string; from: RelayPeer; committed: boolean }
/** The marker a received (not yet serving) group folder carries; null for an ordinary folder. */
export async function readPendingHome(root: string): Promise<PendingHome | null> {
  let value: Record<string, unknown>;
  try { value = JSON.parse(await readFile(path.join(root, 'home-pending.json'), 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  const from = value.from as Record<string, unknown>;
  if (value.version !== 1 || typeof value.id !== 'string' || typeof value.committed !== 'boolean' || !from || !fingerprintOK(from.fingerprint) ||
      typeof from.host !== 'string' || !Number.isInteger(from.port)) throw new Error('Damaged group move marker');
  return { id: value.id, committed: value.committed, from: { fingerprint: from.fingerprint as string, host: from.host, port: from.port as number } };
}

/**
 * Finish a received move: make sure the old PC committed it (asking again after a lost reply), tell it to stop serving
 * the group, then drop the marker so this PC serves the group. Returns 'serving' when the folder is ready to serve,
 * 'cancelled' when the old PC cancelled the move (the received copy is deleted), or 'waiting' when the old PC could
 * not be reached (try again later; after `giveUpAfterMs` with a committed marker, it serves anyway).
 */
export async function finishHomeMove(identity: PeerIdentity, root: string, options: { giveUpAfterMs?: number; markerAgeMs?: number } = {}): Promise<'serving' | 'cancelled' | 'waiting'> {
  const pending = await readPendingHome(root);
  if (!pending) return 'serving';
  let answer: Record<string, unknown> | null = null;
  try {
    answer = await ask(identity, pending.from, request('home-move-status', { id: pending.id }), 15_000);
    if (answer.type === 'relay-home-committed') {
      if (!pending.committed) await markCommitted(root, pending.id, pending.from);
      answer = await ask(identity, pending.from, request('home-move-done', { id: pending.id }), 15_000);
    }
  } catch { answer = null; }
  if (answer?.type === 'relay-home-cancelled' && !pending.committed) {
    await rm(root, { recursive: true, force: true });
    return 'cancelled';
  }
  if (answer?.type === 'relay-home-committed' || (pending.committed && (options.markerAgeMs ?? 0) >= (options.giveUpAfterMs ?? 10 * 60_000))) {
    await rm(path.join(root, 'home-pending.json'), { force: true });
    return 'serving';
  }
  return 'waiting';
}

/** Leftover `*.staging` folders from a move interrupted on this PC; never a serving group. */
export async function removeStagedHomes(groupsDir: string): Promise<void> {
  for (const name of await readdir(groupsDir).catch(() => [] as string[])) {
    if (name.endsWith('.staging')) await rm(path.join(groupsDir, name), { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- "Address + server": the always-on PC runs the world

/** The parts of the desktop application the always-on runner drives (SeedHostApplication satisfies it). */
export interface AlwaysOnRunnerApp {
  readonly identity: PeerIdentity;
  getState(): Promise<{ busy: unknown; server: { state: string; group?: { fingerprint: string } | null } | null; servers: Array<{ id: string; state: string; group: { fingerprint: string } | null }> }>;
  startGroup(fingerprint: string, approved: boolean): Promise<void>;
  stopServer(): Promise<void>;
}
export type RunnerTick = 'off' | 'started' | 'running' | 'someone-else' | 'busy' | 'failed';

/**
 * On the PC that keeps a group online in "Address + server" mode: whenever the world rests here and nobody starts or
 * hosts it, start it on this PC; when a member presses Start, stop it (Stop saves and hands the world back as usual)
 * so their Start continues. Started by the desktop app for each group it runs; `tick` is also callable directly.
 */
export class AlwaysOnRunner {
  private timer?: NodeJS.Timeout;
  private ticking?: Promise<RunnerTick>;
  private yielding = false;
  /** This runner started the world running here (not someone at this PC pressing Start). */
  private startedHere = false;
  get startedByRunner(): boolean { return this.startedHere; }
  /** The last reason the world could not be started here, in plain words (shown on this PC). */
  lastError: string | null = null;
  constructor(private readonly app: AlwaysOnRunnerApp, private readonly relay: RelayNode, private readonly options: { settleMs?: number; log?: (line: string) => void } = {}) {
    relay.onYield = () => this.yieldWorld();
  }

  private mine(): boolean {
    const on = this.relay.alwaysOn;
    return Boolean(on && on.mode === 'server' && on.device === this.app.identity.fingerprint && !this.relay.movedAway);
  }

  tick(): Promise<RunnerTick> {
    this.ticking ??= this.tickOnce().finally(() => { this.ticking = undefined; });
    return this.ticking;
  }

  private async startBlocked(group: string): Promise<RunnerTick | null> {
    if (this.yielding) return 'busy';
    const state = await this.app.getState();
    if (state.busy) return 'busy';
    const running = state.servers.find(server => server.state === 'running' || server.state === 'starting' || server.state === 'stopping');
    if (running) return running.group?.fingerprint === group ? 'running' : 'busy';
    const custody = await this.relay.custody().catch(() => null);
    if (custody && custody.state !== 'owned') return custody.owner === this.app.identity.fingerprint ? 'busy' : 'someone-else';
    if (!custody) return 'busy'; // The group stores no world yet.
    return null;
  }

  private async tickOnce(): Promise<RunnerTick> {
    await this.relay.reload().catch(() => undefined);
    if (!this.mine()) return 'off';
    const group = this.relay.identity.fingerprint;
    const blockedBefore = await this.startBlocked(group);
    if (blockedBefore) return blockedBefore;
    if ((this.options.settleMs ?? 5000) > 0) await new Promise(resolve => setTimeout(resolve, this.options.settleMs ?? 5000));
    // A member pressing Start (yield) or any local work during the settle delay must win.
    if (!this.mine()) return 'off';
    const blockedAfter = await this.startBlocked(group);
    if (blockedAfter) return blockedAfter;
    try {
      await this.app.startGroup(group, true);
      this.startedHere = true;
      this.lastError = null;
      this.options.log?.('Nobody else is hosting, so this PC runs the group’s world.');
      return 'started';
    } catch (error) {
      this.lastError = String((error as Error)?.message ?? error).slice(0, 400);
      this.options.log?.('This PC could not run the group’s world: ' + this.lastError);
      return /hosting right now|has the world|checked out|pending/i.test(this.lastError) ? 'someone-else' : 'failed';
    }
  }

  /** A member pressed Start: stop the group's world here; Stop hands it back to the group. */
  private async yieldWorld(): Promise<void> {
    this.yielding = true;
    try {
      await this.ticking?.catch(() => undefined);
      const state = await this.app.getState();
      if (state.server?.group?.fingerprint === this.relay.identity.fingerprint && ['running', 'starting'].includes(state.server.state)) await this.app.stopServer();
      this.startedHere = false;
    } finally { this.yielding = false; }
  }

  /**
   * The PC no longer runs the world when nobody hosts (switched to Address + hand-offs, or off): stop the runner and,
   * if it started the world running here, stop that world too (Stop stores it on the group as usual). A world someone
   * at this PC started themselves keeps running.
   */
  async retire(): Promise<void> {
    this.stop();
    await this.ticking?.catch(() => undefined);
    if (!this.startedHere) return;
    this.startedHere = false;
    const state = await this.app.getState();
    if (state.server?.group?.fingerprint === this.relay.identity.fingerprint && ['running', 'starting'].includes(state.server.state)) {
      await this.app.stopServer();
      this.options.log?.('This PC no longer runs the group’s world when nobody hosts; it stopped and stored it.');
    }
  }

  start(intervalMs = 15_000): void {
    // Restarting the timer must keep answering members' Start (stop() below also lets go of that).
    clearInterval(this.timer);
    this.relay.onYield = () => this.yieldWorld();
    this.timer = setInterval(() => { void this.tick().catch(() => undefined); }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer); this.timer = undefined;
    this.relay.onYield = undefined;
  }
}
