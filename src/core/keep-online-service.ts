import { randomUUID } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { PeerIdentity } from './peer-transport.js';
import type { IdentityVault } from './identity-store.js';
import type { RelayNode } from './relay.js';
import type { AlwaysOnHost } from './always-on.js';
import { AlwaysOnRunner, finishHomeMove, migrateAlwaysOn, readPendingHome, receiveGroupHome, relayAlwaysOnStatus, relayKeepOnlineApprove,
  relayKeepOnlineDisable, relayKeepOnlineRequest, relayKeepOnlineWithdraw, type AlwaysOnRunnerApp, type AlwaysOnView } from './keep-online.js';
import type { AlwaysOnMode } from './relay-friends-store.js';
import { GROUP_ADDRESS_DELETED, groupAddressGoneAtPlayit, validateSharedAddressRecord, type SharedAddressRecord } from './group-address.js';
import { deniedByRelay, relaySetSharedAddress, relaySharedAddress, RelayTooOld } from './relay-client.js';
import { privateLanAddresses } from './network-info.js';

/*
 * "Keep this group online" inside one PC's Seed Hosting (docs/always-on.md): ties the group helpers this PC runs, its
 * own playit agent and the app together. Electron-free; the desktop main process creates one and forwards IPC to it.
 */

export interface KeepOnlineApp extends AlwaysOnRunnerApp {
  readonly identity: PeerIdentity;
  getState(): Promise<Awaited<ReturnType<AlwaysOnRunnerApp['getState']>> & {
    peers: Array<{ fingerprint: string; host: string; port: number; name?: string }>;
    pendingGroups?: Array<{ fingerprint: string; name?: string }>;
  }>;
}
export interface KeepOnlineHelpers {
  readonly groupsDir: string;
  list(): Array<{ fingerprint: string; host: AlwaysOnHost }>;
  adopt(root: string): Promise<{ fingerprint: string; host: AlwaysOnHost }>;
}
export interface KeepOnlinePublic {
  agentApproved(): Promise<boolean>;
  enableGroupGateway(groupFingerprint: string, port: number): Promise<unknown>;
  groupGatewayStatus(groupFingerprint: string): { state: string; address: string | null; detail: string; approveUrl?: string | null; numericAddress?: string | null; readiness?: string | null; repairAction?: string | null };
  /** Start this PC's one playit approval (opens playit's window); it runs in the background. */
  connectAgent?(): Promise<unknown>;
  /** How this PC's own playit approval is going. */
  agentStatus?(): { state: string; detail: string; approveUrl?: string | null; repairAction?: string | null };
  disableGroupGateway?(groupFingerprint: string): Promise<void>;
  /** Re-poll a keep-online gateway tunnel (moves a pending tunnel to online once playit assigns its address). */
  refreshGroupGateway?(groupFingerprint: string, force?: boolean): Promise<unknown>;
  /** Guided recovery when the group gateway address failed or its playit tunnel/agent was deleted. */
  recoverGroupGateway?(groupFingerprint: string, port: number): Promise<unknown>;
}
/** The group's own playit agent (its one shared address), run on the PC that keeps the group online. */
export interface KeepOnlineGroupAgent {
  /** Point the group's tunnel at `port` on this PC and run the group's agent here; resolves once it runs. */
  start(groupFingerprint: string, record: SharedAddressRecord, key: string, port: number): Promise<void>;
  stop(groupFingerprint: string): Promise<void>;
}
export interface KeepOnlineDeps {
  app: KeepOnlineApp;
  helpers: KeepOnlineHelpers;
  publicAddress: KeepOnlinePublic;
  /** Runs the group's existing address on this PC; without it, the address is always one on this PC's own agent. */
  groupAgent?: KeepOnlineGroupAgent;
  vault: IdentityVault;
  /** Why this PC cannot run Minecraft (Address + server), in plain words; null when it can. */
  javaProblem: () => Promise<string | null>;
  log?: (line: string) => void;
  /** How old a committed move's marker must be before this PC serves the group without the old PC's answer. */
  giveUpAfterMs?: number;
  /** How long the group's address may take to set up before it is shown as a problem to fix (default 5 minutes). */
  setupTimeoutMs?: number;
  /** How long one look at another PC's group may take when listing requests (default 8 seconds). */
  requestTimeoutMs?: number;
  /** Sustained unreachability duration (ms) before a previously online remote keeper is reported offline (default 35 s). */
  offlineThresholdMs?: number;
  /** Brief delay (ms) before a silent retry on a transient remote status error (default 350 ms). */
  statusRetryDelayMs?: number;
  /** Backoff schedule (ms) for bounded automatic group-address retries on transient errors (default [5s, 15s, 30s]). */
  retryBackoffMs?: number[];
  /** Test-only override for discovering local Tailscale/LAN fallback hosts when playit fails. */
  fallbackHosts?: () => Array<{ kind: 'tailscale' | 'lan'; host: string }>;
}
export type KeepOnlineSetting = AlwaysOnMode | 'off';
/**
 * Where the group's address stands on the PC that keeps the group online, for every place that shows it:
 * online (it works), setup (being set up; never for longer than the setup timeout), needs-setup (nothing runs: the
 * PC has to set an address up, or the owner's PC has to share the group's address once), error (with Try again).
 */
export type KeepOnlineAddressPhase = 'online' | 'setup' | 'needs-setup' | 'error';
/** What fixes it: approve (set up an address on this PC), retry (Try again), owner (open the owner's app once). */
export type KeepOnlineAddressAction = 'approve' | 'retry' | 'owner';
export type KeepOnlineAddressStep = 'needs-approval' | 'downloading' | 'approve' | 'starting' | 'creating' | 'pending' | 'online' | 'error';
export type KeepOnlineAddressErrorKind = 'over-limit' | 'deleted-agent' | 'deleted-tunnel' | 'timeout' | 'transient' | 'other';
export interface KeepOnlineFallbackAddress { kind: 'numeric' | 'tailscale' | 'lan'; label: string; address: string }
export interface KeepOnlineStatus {
  fingerprint: string;
  mode: KeepOnlineSetting;
  keptBy: string | null;
  keptByThisPc: boolean;
  /** This PC asked to keep the group online and the owner has not allowed it yet. */
  waitingForOwner: boolean;
  /** Another member asks to keep the group online (shown to the owner, who can allow or decline). */
  request: { device: string; deviceName: string; mode: AlwaysOnMode; approved: boolean; at: number } | null;
  /** This PC's own request, while it waits for the owner. */
  myRequest: { mode: AlwaysOnMode; at: number } | null;
  youOwn: boolean;
  /** The group owner's name (null when the group runs an older version). */
  ownerName: string | null;
  /** The group's address (only known on the PC that keeps it online). */
  address: string | null;
  addressState: string | null;
  addressDetail: string | null;
  addressPhase: KeepOnlineAddressPhase | null;
  addressAction: KeepOnlineAddressAction | null;
  /** 'group': the group's own address (the one friends already use); 'this-pc': a tunnel on this PC's own agent. */
  addressSource: 'group' | 'this-pc' | null;
  /** Fine-grained stage for step-by-step setup clarity. */
  addressStep?: KeepOnlineAddressStep | null;
  /** Active playit approval URL while waiting for the user to approve. */
  addressApproveUrl?: string | null;
  /** Structured failure class so the UI can show the exact fix instead of a generic error. */
  addressErrorKind?: KeepOnlineAddressErrorKind | null;
  /** Number of automatic recovery retries attempted for the current failure. */
  retryAttempt?: number;
  /** True once bounded automatic retries are exhausted (or error is permanent), revealing fallback alternatives. */
  retriesExhausted?: boolean;
  /** Concrete alternative addresses (direct playit IP, Tailscale VPN, or LAN) when the main address is unavailable. */
  fallbackAddresses?: KeepOnlineFallbackAddress[];
  /** Why "Address + server" can't run the world here right now, if it tried. */
  problem: string | null;
  /** The setting was turned on by the 0.9 upgrade (the group already stored its world on that PC), not by a person. */
  migrated: boolean;
  /** Whether the PC keeping the group online is currently reachable (false only after sustained unreachability). */
  online?: boolean;
  /** Epoch ms when the PC keeping the group online was last reached, or null if never reached. */
  lastSeenAt?: number | null;
  /** Short plain-English reason when `online === false`, else null. */
  offlineDetail?: string | null;
}
/** One request to keep a group online, for the app-wide banner, badges and notification. */
export interface KeepOnlineRequestEntry {
  /** owner: another PC asks this PC's user (the owner) to allow it; requester: this PC waits for the owner. */
  role: 'owner' | 'requester';
  fingerprint: string;
  serverId: string | null;
  world: string;
  mode: AlwaysOnMode;
  at: number;
  device?: string;
  deviceName?: string;
  ownerName?: string;
}

const ONLINE_STATES = new Set(['reachable', 'reserved', 'ready', 'ok', 'running', 'live', 'verified']);
const SETUP_TOO_LONG = 'The group’s address took too long to set up. Press Try again.';
const DEFAULT_RETRY_BACKOFF_MS = [5_000, 15_000, 30_000];
const clean = (error: unknown) => String((error as Error)?.message ?? error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 300);
interface GroupRun { address: string; key: string; port: number; state: 'starting' | 'online' | 'error'; detail: string; at: number; gone?: boolean }
interface RecoveryState { attempts: number; nextRetryAt: number; permanent: boolean; lastError: string | null }

function isTailscaleIpv4(host: string): boolean {
  const m = /^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const second = Number(m[1]);
  return second >= 64 && second <= 127;
}

function defaultFallbackHosts(): Array<{ kind: 'tailscale' | 'lan'; host: string }> {
  const ips = privateLanAddresses().filter((ip) => ip && !ip.startsWith('127.'));
  const tailscale = ips.filter(isTailscaleIpv4).map((host) => ({ kind: 'tailscale' as const, host }));
  const lan = ips.filter((ip) => !isTailscaleIpv4(ip)).map((host) => ({ kind: 'lan' as const, host }));
  return [...tailscale.slice(0, 1), ...lan.slice(0, 2)];
}

function classifyAddressError(detail: string | null | undefined, readiness?: string | null, repairAction?: string | null): KeepOnlineAddressErrorKind {
  const text = String(detail ?? '');
  if (/more agents than|over the agent limit|AgentDisabledOverLimit/i.test(text)) return 'over-limit';
  if (repairAction === 'approve-new-agent' || /approved agent is missing|InvalidAgentKey|AgentNotFound|AgentDeleted/i.test(text)) return 'deleted-agent';
  if (readiness === 'missing-binding' || readiness === 'route-changed' || /tunnel is missing|tunnel is gone|was deleted on playit/i.test(text)) return 'deleted-tunnel';
  if (text === SETUP_TOO_LONG || /took too long|timed out/i.test(text)) return 'timeout';
  if (/couldn’t reach|could not reach|network|ECONN|ENOTFOUND|still preparing|has not listed|hasn’t seen|offline|unavailable|try again/i.test(text)) return 'transient';
  return 'transient';
}

export class KeepOnlineService {
  private readonly runners = new Map<string, AlwaysOnRunner>();
  /** Groups this PC asked to keep online (group fingerprint → mode), moved here once the owner allows it. */
  private readonly asked = new Map<string, AlwaysOnMode>();
  /** The group's own address running on this PC, per group. */
  private readonly groupRuns = new Map<string, GroupRun>();
  /** When each group's address started setting up (for the setup timeout). */
  private readonly setupSince = new Map<string, number>();
  /** Groups whose address waits for this PC's playit approval, which the user started. */
  private readonly approving = new Set<string>();
  /** Bounded automatic recovery state for this-PC group gateway errors (prevents infinite 15 s retry storms). */
  private readonly gatewayRecovery = new Map<string, RecoveryState>();
  /** Active local player-gateway port per group (used to build Tailscale/LAN fallback addresses if playit fails). */
  private readonly groupPorts = new Map<string, number>();
  /** Groups whose address key this (owner's) PC already handed to the PC the group moved to, this run. */
  private readonly reshared = new Set<string>();
  /** Last known remote status + outage hysteresis per group so brief network blips never flash offline. */
  private readonly remoteCache = new Map<string, { view: AlwaysOnView; lastSeenAt: number; failingSince: number | null; failures: number; lastError: string | null }>();
  private timer?: NodeJS.Timeout;
  private ticking?: Promise<string>;
  constructor(private readonly deps: KeepOnlineDeps) {}

  private get me(): string { return this.deps.app.identity.fingerprint; }
  private log(line: string): void { this.deps.log?.(line); }

  /** Every group authority running on this PC, by group fingerprint. */
  private localGroups(): Map<string, { host: AlwaysOnHost; relay: RelayNode }> {
    const found = new Map<string, { host: AlwaysOnHost; relay: RelayNode }>();
    for (const entry of this.deps.helpers.list()) for (const fingerprint of entry.host.localGroupFingerprints()) {
      const host = entry.host.forGroupFingerprint(fingerprint), relay = host?.groupRelay;
      if (host && relay && !relay.movedAway) found.set(fingerprint, { host, relay });
    }
    return found;
  }

  /** Whether this PC keeps any group online (its group address runs on this PC). */
  keepsAGroupOnline(): boolean {
    for (const { relay } of this.localGroups().values()) if (relay.alwaysOn?.device === this.me) return true;
    return false;
  }

  private async peer(fingerprint: string) {
    const peer = (await this.deps.app.getState()).peers.find(entry => entry.fingerprint === fingerprint);
    if (!peer) throw new Error('This PC is not in that hosting group');
    return peer;
  }

  /**
   * Finish one received move (docs/always-on.md, failure table): ask the old PC again, or, once a committed marker is
   * `giveUpAfterMs` old, serve without its answer. Serves the group here on 'serving'.
   */
  private async finishMove(root: string): Promise<'serving' | 'cancelled' | 'waiting'> {
    const pending = await readPendingHome(root).catch(() => null);
    if (!pending) return 'waiting';
    const age = Date.now() - (await stat(path.join(root, 'home-pending.json')).then(info => info.mtimeMs).catch(() => Date.now()));
    const result = await finishHomeMove(this.deps.app.identity, root, { markerAgeMs: age, giveUpAfterMs: this.deps.giveUpAfterMs }).catch(() => 'waiting' as const);
    if (result === 'serving') {
      await this.deps.helpers.adopt(root);
      this.asked.delete(pending.from.fingerprint);
      await this.apply(pending.from.fingerprint).catch(error => this.log('Keeping the group online: ' + clean(error)));
      this.log('This PC now keeps the group online.');
    }
    return result;
  }

  /** Every received move still waiting on this PC; returns the groups that are still on their way here. */
  private async finishPendingMoves(): Promise<{ moved: boolean; waiting: Set<string> }> {
    const waiting = new Set<string>();
    let moved = false;
    for (const name of await readdir(this.deps.helpers.groupsDir).catch(() => [] as string[])) {
      if (name.endsWith('.staging')) continue;
      const root = path.join(this.deps.helpers.groupsDir, name);
      const pending = await readPendingHome(root).catch(() => null);
      if (!pending) continue;
      const result = await this.finishMove(root).catch(error => {
        this.log('Keeping the group online on this PC: ' + clean(error));
        return 'waiting' as const;
      });
      if (result === 'serving') moved = true;
      else if (result === 'waiting') waiting.add(pending.from.fingerprint);
    }
    return { moved, waiting };
  }

  /** Every folder on this PC that holds (or held) a group's authority: the first helper's own folder and the group folders. */
  private async groupRoots(): Promise<string[]> {
    const groupsDir = this.deps.helpers.groupsDir, base = path.dirname(groupsDir);
    const roots = [base];
    for (const name of await readdir(groupsDir).catch(() => [] as string[])) {
      if (name.endsWith('.staging')) continue;
      roots.push(path.join(groupsDir, name));
      for (const inner of await readdir(path.join(groupsDir, name, 'groups')).catch(() => [] as string[])) if (!inner.endsWith('.staging')) roots.push(path.join(groupsDir, name, 'groups', inner));
    }
    return roots;
  }

  /**
   * The owner's PC, for a group that moved to the PC keeping it online with an older version: that move left the
   * group's address key locked to this PC's key store, so the new PC can't run the address. Hand the key over once
   * (owner only, over the pinned group channel, where the new PC locks it with its own key store), and only while the
   * group still has the same address, so a newer address is never replaced by an older one.
   */
  private async reshareMovedAddresses(): Promise<void> {
    for (const root of await this.groupRoots()) {
      let config: Record<string, any>, fingerprint: unknown;
      try {
        config = JSON.parse(await readFile(path.join(root, 'relay.json'), 'utf8'));
        fingerprint = JSON.parse(await readFile(path.join(root, 'identity.json'), 'utf8'))?.fingerprint;
      } catch { continue; }
      if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint) || this.reshared.has(fingerprint)) continue;
      const shared = config?.sharedAddress;
      if (config?.movedTo?.done !== true || !shared || config.owner !== this.me || typeof shared.keyEncrypted !== 'string') continue;
      let record: SharedAddressRecord, key: string;
      try {
        record = validateSharedAddressRecord({ version: 1, agentId: shared.agentId, tunnelId: shared.tunnelId, tunnelName: shared.tunnelName, address: shared.address, port: shared.port });
        key = this.deps.vault.decrypt(Buffer.from(shared.keyEncrypted, 'base64'));
        if (!/^[a-fA-F0-9]{32,256}$/.test(key)) continue;
      } catch { this.reshared.add(fingerprint); continue; }
      const peer = await this.peer(fingerprint).catch(() => null);
      if (!peer) continue;
      try {
        const now = await relaySharedAddress(this.deps.app.identity, peer);
        if (now.configured && now.address === record.address) {
          await relaySetSharedAddress(this.deps.app.identity, peer, record, key);
          this.log('Shared the group’s address with the PC that keeps the group online.');
        }
        this.reshared.add(fingerprint);
      } catch (error) { this.log('Sharing the group’s address with the PC that keeps it online: ' + clean(error)); }
    }
  }

  /** At start-up: finish moves that reached this PC, decide the 0.9 upgrade once per group, reshare moved keys, and apply every setting. */
  async restore(): Promise<void> {
    await this.finishPendingMoves();
    for (const [fingerprint, { relay }] of this.localGroups()) {
      if (await migrateAlwaysOn(relay, this.me).catch(() => false)) this.log('This group was already kept online by this PC; it is now “Address + hand-offs” here.');
      await this.apply(fingerprint).catch(error => this.log('Keeping the group online: ' + clean(error)));
    }
    await this.reshareMovedAddresses().catch(error => this.log('Sharing the group’s address: ' + clean(error)));
  }

  private async stopGroupAgent(fingerprint: string): Promise<void> {
    if (!this.groupRuns.delete(fingerprint)) return;
    await this.deps.groupAgent?.stop(fingerprint).catch(error => this.log('Stopping the group’s address on this PC: ' + clean(error)));
  }

  private async startGroupAgent(fingerprint: string, credential: { record: SharedAddressRecord; key: string }, port: number): Promise<void> {
    const run: GroupRun = { address: credential.record.address, key: credential.key, port, state: 'starting', detail: 'Starting the group’s address on this PC…', at: Date.now() };
    this.groupRuns.set(fingerprint, run);
    try {
      await this.deps.groupAgent!.start(fingerprint, credential.record, credential.key, port);
      if (this.groupRuns.get(fingerprint) === run) { run.state = 'online'; run.detail = 'Online'; run.at = Date.now(); run.gone = false; }
      this.log('The group’s address now runs on this PC.');
    } catch (error) {
      const gone = groupAddressGoneAtPlayit(error);
      if (this.groupRuns.get(fingerprint) === run) {
        run.state = 'error';
        run.gone = gone;
        run.detail = gone ? GROUP_ADDRESS_DELETED : clean(error);
        run.at = Date.now();
      }
      this.log('The group’s address could not start on this PC: ' + clean(error));
    }
  }

  /**
   * Make this PC match the group's setting: player port, the group's address and (Address + server) the runner. The
   * address is the group's existing one when it has one (no approval, the address friends already use), else one
   * tunnel on this PC's own approved playit agent; with neither, the PC is asked to set one up (never started alone).
   */
  private async apply(fingerprint: string, options: { retry?: boolean } = {}): Promise<void> {
    const local = this.localGroups().get(fingerprint);
    const runner = this.runners.get(fingerprint);
    if (!local) {
      runner?.stop();
      this.runners.delete(fingerprint);
      await this.stopGroupAgent(fingerprint);
      await this.deps.publicAddress.disableGroupGateway?.(fingerprint).catch(() => undefined);
      return;
    }
    local.relay.onAlwaysOnChanged = () => this.apply(fingerprint).catch(error => this.log('Keeping the group online: ' + clean(error)));
    const port = await local.host.ensureKeepOnlineListener();
    const on = local.relay.alwaysOn;
    if (port === null) {
      this.groupPorts.delete(fingerprint);
      this.gatewayRecovery.delete(fingerprint);
      local.relay.setKeepOnlineAddress(null);
      await this.stopGroupAgent(fingerprint);
      await this.deps.publicAddress.disableGroupGateway?.(fingerprint).catch(() => undefined);
    } else {
      this.groupPorts.set(fingerprint, port);
      const shared = this.deps.groupAgent ? local.relay.sharedAddressCredential() : null;
      if (shared && shared !== 'unreadable') {
        const run = this.groupRuns.get(fingerprint);
        const stale = !run || run.port !== port || run.address !== shared.record.address || run.key !== shared.key;
        const retry = run?.state === 'error' && !run.gone && (options.retry || Date.now() - run.at >= 60_000);
        if (stale || retry || (run?.gone && options.retry)) { if (run) await this.stopGroupAgent(fingerprint); await this.startGroupAgent(fingerprint, shared, port); }
        // One address for the group: a tunnel this PC made on its own agent before steps aside.
        if (this.deps.publicAddress.groupGatewayStatus(fingerprint).state !== 'off') await this.deps.publicAddress.disableGroupGateway?.(fingerprint).catch(() => undefined);
      } else {
        await this.stopGroupAgent(fingerprint);
        if (shared !== 'unreadable' && await this.deps.publicAddress.agentApproved()) {
          this.approving.delete(fingerprint);
          const current = this.deps.publicAddress.groupGatewayStatus(fingerprint);
          if (ONLINE_STATES.has(current.state) && current.address) {
            this.gatewayRecovery.delete(fingerprint);
          } else if (options.retry) {
            // Manual Try again / recovery: clear retry budget and run guided recovery if available.
            this.gatewayRecovery.delete(fingerprint);
            if (current.state === 'error' && this.deps.publicAddress.recoverGroupGateway) {
              await this.deps.publicAddress.recoverGroupGateway(fingerprint, port);
            } else if (current.state === 'off' || current.state === 'error') {
              await this.deps.publicAddress.enableGroupGateway(fingerprint, port);
            } else {
              await this.deps.publicAddress.refreshGroupGateway?.(fingerprint, true).catch(() => undefined);
              const after = this.deps.publicAddress.groupGatewayStatus(fingerprint);
              if (after.state === 'off' || after.state === 'error') {
                if (after.state === 'error' && this.deps.publicAddress.recoverGroupGateway) await this.deps.publicAddress.recoverGroupGateway(fingerprint, port);
                else await this.deps.publicAddress.enableGroupGateway(fingerprint, port);
              }
            }
            const afterManual = this.deps.publicAddress.groupGatewayStatus(fingerprint);
            if (ONLINE_STATES.has(afterManual.state) && afterManual.address) this.gatewayRecovery.delete(fingerprint);
          } else if (current.state === 'off') {
            this.gatewayRecovery.delete(fingerprint);
            await this.deps.publicAddress.enableGroupGateway(fingerprint, port);
            const afterStart = this.deps.publicAddress.groupGatewayStatus(fingerprint);
            if (afterStart.state === 'error') this.noteGatewayFailure(fingerprint, afterStart);
          } else if (current.state === 'error') {
            const kind = classifyAddressError(current.detail, current.readiness, current.repairAction);
            const permanent = kind === 'over-limit' || kind === 'deleted-agent' || kind === 'deleted-tunnel';
            const backoff = this.deps.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS;
            const rec = this.gatewayRecovery.get(fingerprint) ?? this.noteGatewayFailure(fingerprint, current);
            rec.permanent = permanent;
            rec.lastError = current.detail;
            if (!permanent && rec.attempts < backoff.length && Date.now() >= rec.nextRetryAt) {
              const attemptIndex = rec.attempts;
              rec.attempts += 1;
              rec.nextRetryAt = Date.now() + (backoff[Math.min(attemptIndex, backoff.length - 1)] ?? 30_000);
              this.log(`Retrying group address automatically (attempt ${rec.attempts} of ${backoff.length})…`);
              await this.deps.publicAddress.enableGroupGateway(fingerprint, port);
              const afterRetry = this.deps.publicAddress.groupGatewayStatus(fingerprint);
              if (ONLINE_STATES.has(afterRetry.state) && afterRetry.address) {
                this.gatewayRecovery.delete(fingerprint);
              } else if (afterRetry.state === 'error') {
                const retryKind = classifyAddressError(afterRetry.detail, afterRetry.readiness, afterRetry.repairAction);
                rec.permanent = retryKind === 'over-limit' || retryKind === 'deleted-agent' || retryKind === 'deleted-tunnel';
                rec.lastError = afterRetry.detail;
              }
            }
          } else if (current.state === 'pending' || (!ONLINE_STATES.has(current.state) && current.state !== 'starting')) {
            await this.deps.publicAddress.refreshGroupGateway?.(fingerprint, false).catch(() => undefined);
          }
        }
      }
      await this.addressView(fingerprint, local.relay).catch(() => undefined);
    }
    if (on?.mode === 'server' && on.device === this.me) {
      if (!runner) { const next = new AlwaysOnRunner(this.deps.app, local.relay, { log: line => this.log(line) }); next.start(); this.runners.set(fingerprint, next); void next.tick().catch(() => undefined); }
    } else if (runner) { this.runners.delete(fingerprint); await runner.retire(); }
  }

  private noteGatewayFailure(fingerprint: string, status: { detail: string; readiness?: string | null; repairAction?: string | null }): RecoveryState {
    const kind = classifyAddressError(status.detail, status.readiness, status.repairAction);
    const permanent = kind === 'over-limit' || kind === 'deleted-agent' || kind === 'deleted-tunnel';
    const backoff = this.deps.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS;
    const rec: RecoveryState = {
      attempts: 0,
      nextRetryAt: Date.now() + (backoff[0] ?? 5_000),
      permanent,
      lastError: status.detail,
    };
    this.gatewayRecovery.set(fingerprint, rec);
    return rec;
  }

  private buildFallbackAddresses(fingerprint: string, numericAddress?: string | null): KeepOnlineFallbackAddress[] {
    const out: KeepOnlineFallbackAddress[] = [];
    if (typeof numericAddress === 'string' && numericAddress.trim()) {
      out.push({ kind: 'numeric', label: 'Direct playit IP (bypasses DNS)', address: numericAddress.trim() });
    }
    const port = this.groupPorts.get(fingerprint);
    if (port && port >= 1 && port <= 65535) {
      const hosts = this.deps.fallbackHosts ? this.deps.fallbackHosts() : defaultFallbackHosts();
      for (const entry of hosts) {
        if (!entry?.host) continue;
        const label = entry.kind === 'tailscale' ? 'Tailscale VPN' : 'Same network (LAN)';
        out.push({ kind: entry.kind, label, address: `${entry.host}:${port}` });
      }
    }
    return out;
  }

  /** The address part of the status, on the PC that keeps the group online. */
  private async addressView(fingerprint: string, relay: RelayNode): Promise<Pick<KeepOnlineStatus, 'address' | 'addressState' | 'addressDetail' | 'addressPhase' | 'addressAction' | 'addressSource' | 'addressStep' | 'addressApproveUrl' | 'addressErrorKind' | 'retryAttempt' | 'retriesExhausted' | 'fallbackAddresses'>> {
    const run = this.groupRuns.get(fingerprint);
    const shared = this.deps.groupAgent ? relay.sharedAddressCredential() : null;
    const backoff = this.deps.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS;
    let view: Pick<KeepOnlineStatus, 'address' | 'addressState' | 'addressDetail' | 'addressPhase' | 'addressAction' | 'addressSource' | 'addressStep' | 'addressApproveUrl' | 'addressErrorKind' | 'retryAttempt' | 'retriesExhausted' | 'fallbackAddresses'>;
    let numericAddress: string | null = null;
    if (run && shared && shared !== 'unreadable') {
      const errKind = run.state === 'error' ? (run.gone ? 'deleted-tunnel' : classifyAddressError(run.detail)) : null;
      view = { address: run.address, addressState: run.state === 'online' ? 'reachable' : run.state, addressDetail: run.detail, addressSource: 'group',
        addressPhase: run.state === 'online' ? 'online' : run.state === 'error' ? 'error' : 'setup', addressAction: run.state === 'error' ? 'retry' : null,
        addressStep: run.state === 'online' ? 'online' : run.state === 'error' ? 'error' : 'starting',
        addressApproveUrl: null, addressErrorKind: errKind, retryAttempt: 0, retriesExhausted: run.state === 'error' && Boolean(run.gone) };
    } else if (shared === 'unreadable') {
      const owner = relay.ownerName;
      view = { address: null, addressState: 'off', addressSource: 'group', addressPhase: 'needs-setup', addressAction: 'owner',
        addressStep: 'needs-approval', addressApproveUrl: null, addressErrorKind: null, retryAttempt: 0, retriesExhausted: false,
        addressDetail: `Open Seed Hosting on ${owner ? owner + '’s' : 'the group owner’s'} PC once to bring the group’s address here.` };
    } else {
      const gateway = this.deps.publicAddress.groupGatewayStatus(fingerprint);
      numericAddress = gateway.numericAddress ?? null;
      const approved = await this.deps.publicAddress.agentApproved().catch(() => false);
      const agent = this.deps.publicAddress.agentStatus?.() ?? { state: 'starting', detail: '', approveUrl: null, repairAction: null };
      if (gateway.state === 'off') {
        if (!approved && this.approving.has(fingerprint)) {
          const agentErr = agent.state === 'error';
          const errKind = agentErr ? classifyAddressError(agent.detail, null, agent.repairAction) : null;
          view = agentErr
            ? { address: null, addressState: 'error', addressDetail: agent.detail || 'playit.gg approval didn’t finish.', addressSource: 'this-pc', addressPhase: 'error', addressAction: 'approve', addressStep: 'error', addressApproveUrl: null, addressErrorKind: errKind, retryAttempt: 0, retriesExhausted: true }
            : { address: null, addressState: agent.state === 'downloading' ? 'downloading' : 'awaiting-approval', addressDetail: agent.state === 'downloading' ? 'Downloading playit.gg’s official agent…' : 'Approve playit.gg in the window that opened.', addressSource: 'this-pc', addressPhase: 'setup', addressAction: null, addressStep: agent.state === 'downloading' ? 'downloading' : 'approve', addressApproveUrl: agent.approveUrl ?? null, addressErrorKind: null, retryAttempt: 0, retriesExhausted: false };
        } else if (!approved) {
          view = { address: null, addressState: 'off', addressDetail: 'Set up the group’s address so friends can join.', addressSource: null, addressPhase: 'needs-setup', addressAction: 'approve', addressStep: 'needs-approval', addressApproveUrl: null, addressErrorKind: null, retryAttempt: 0, retriesExhausted: false };
        } else view = { address: null, addressState: 'starting', addressDetail: 'Setting up the group’s address…', addressSource: 'this-pc', addressPhase: 'setup', addressAction: null, addressStep: 'starting', addressApproveUrl: null, addressErrorKind: null, retryAttempt: 0, retriesExhausted: false };
      } else if (ONLINE_STATES.has(gateway.state) && gateway.address) {
        this.gatewayRecovery.delete(fingerprint);
        view = { address: gateway.address, addressState: gateway.state, addressDetail: gateway.detail, addressSource: 'this-pc', addressPhase: 'online', addressAction: null, addressStep: 'online', addressApproveUrl: null, addressErrorKind: null, retryAttempt: 0, retriesExhausted: false };
      } else if (gateway.state === 'error') {
        const errKind = classifyAddressError(gateway.detail, gateway.readiness, gateway.repairAction);
        const rec = this.gatewayRecovery.get(fingerprint);
        const attempts = rec?.attempts ?? 0;
        const exhausted = errKind === 'over-limit' || errKind === 'deleted-agent' || errKind === 'deleted-tunnel' || Boolean(rec && (rec.permanent || rec.attempts >= backoff.length));
        view = { address: null, addressState: 'error', addressDetail: gateway.detail, addressSource: 'this-pc', addressPhase: 'error', addressAction: errKind === 'deleted-agent' ? 'approve' : 'retry', addressStep: 'error', addressApproveUrl: null, addressErrorKind: errKind, retryAttempt: attempts, retriesExhausted: exhausted };
      } else {
        const step: KeepOnlineAddressStep = gateway.state === 'downloading' ? 'downloading' : gateway.state === 'approve' ? 'approve' : gateway.state === 'creating' ? 'creating' : gateway.state === 'pending' ? 'pending' : 'starting';
        view = { address: gateway.address ?? null, addressState: gateway.state, addressDetail: gateway.detail, addressSource: 'this-pc', addressPhase: 'setup', addressAction: null, addressStep: step, addressApproveUrl: gateway.approveUrl ?? agent.approveUrl ?? null, addressErrorKind: null, retryAttempt: 0, retriesExhausted: false };
      }
    }
    // Setting up never lasts for ever: past the timeout it is a problem with Try again (and clears stale approving lock).
    if (view.addressPhase === 'setup') {
      const since = this.setupSince.get(fingerprint) ?? Date.now();
      this.setupSince.set(fingerprint, since);
      if (Date.now() - since > (this.deps.setupTimeoutMs ?? 5 * 60_000)) {
        const wasApproving = view.addressSource === 'this-pc' && this.approving.has(fingerprint);
        this.approving.delete(fingerprint);
        view = { ...view, addressState: 'error', addressPhase: 'error', addressAction: wasApproving ? 'approve' : 'retry', addressStep: 'error', addressErrorKind: 'timeout', retriesExhausted: true, addressDetail: SETUP_TOO_LONG };
      }
    } else this.setupSince.delete(fingerprint);
    if (view.addressPhase === 'error' || view.addressPhase === 'needs-setup' || (view.addressPhase === 'setup' && numericAddress)) {
      view.fallbackAddresses = this.buildFallbackAddresses(fingerprint, numericAddress);
    } else {
      view.fallbackAddresses = [];
    }
    if (view.addressPhase) {
      relay.setKeepOnlineAddress({ address: view.address, phase: view.addressPhase, detail: view.addressDetail });
    }
    return view;
  }

  async status(fingerprint: string): Promise<KeepOnlineStatus> {
    const local = this.localGroups().get(fingerprint);
    let view: AlwaysOnView;
    let online = true;
    let lastSeenAt: number | null = Date.now();
    let offlineDetail: string | null = null;
    if (local) {
      this.remoteCache.delete(fingerprint);
      await local.relay.reload();
      const on = local.relay.alwaysOn, ask = local.relay.keepOnlineRequest;
      const name = (device: string) => local.relay.trusted.find(member => member.fingerprint === device)?.name ?? 'a PC that left';
      view = { alwaysOn: on ? { mode: on.mode, device: on.device, deviceName: name(on.device), since: on.since, migrated: on.migrated === true } : null,
        request: ask ? { device: ask.device, deviceName: name(ask.device), mode: ask.mode, approved: ask.approved, at: ask.at } : null,
        moving: false, youKeepItOnline: on?.device === this.me, youOwn: local.relay.owner === this.me, ownerName: local.relay.ownerName };
    } else {
      const peer = await this.peer(fingerprint);
      try {
        view = await relayAlwaysOnStatus(this.deps.app.identity, peer, { retries: 1, retryDelayMs: this.deps.statusRetryDelayMs ?? 350 });
        const now = Date.now();
        this.remoteCache.set(fingerprint, { view, lastSeenAt: now, failingSince: null, failures: 0, lastError: null });
        lastSeenAt = now;
      } catch (error) {
        const message = clean(error);
        const definitive = deniedByRelay(error) || error instanceof RelayTooOld || /^Relay refused:/.test(message);
        const cached = this.remoteCache.get(fingerprint);
        if (definitive || !cached) {
          if (definitive) this.remoteCache.delete(fingerprint);
          throw error;
        }
        const now = Date.now();
        if (cached.failingSince === null) cached.failingSince = now;
        cached.failures += 1;
        cached.lastError = message;
        const threshold = this.deps.offlineThresholdMs ?? 35_000;
        const sustained = now - cached.failingSince >= threshold && cached.failures >= 2;
        view = cached.view;
        lastSeenAt = cached.lastSeenAt;
        if (sustained) {
          online = false;
          offlineDetail = cached.lastError;
        }
      }
    }
    const here = Boolean(local && view.alwaysOn?.device === this.me);
    let address: Pick<KeepOnlineStatus, 'address' | 'addressState' | 'addressDetail' | 'addressPhase' | 'addressAction' | 'addressSource'>;
    if (here && local) {
      if (this.deps.publicAddress.groupGatewayStatus(fingerprint).state === 'pending') {
        void this.deps.publicAddress.refreshGroupGateway?.(fingerprint, false).catch(() => undefined);
      }
      address = await this.addressView(fingerprint, local.relay);
    } else if (view.alwaysOn && (view.alwaysOn.address !== undefined || view.alwaysOn.addressPhase !== undefined)) {
      const rPhase = view.alwaysOn.addressPhase ?? null;
      address = {
        address: view.alwaysOn.address ?? null,
        addressState: rPhase === 'online' ? 'reachable' : rPhase === 'setup' ? 'starting' : rPhase === 'error' ? 'error' : rPhase === 'needs-setup' ? 'off' : null,
        addressDetail: view.alwaysOn.addressDetail ?? null,
        addressPhase: rPhase,
        addressAction: null,
        addressSource: null,
      };
    } else {
      address = { address: null, addressState: null, addressDetail: null, addressPhase: null, addressAction: null, addressSource: null };
    }
    const mine = view.request && view.request.device === this.me && !view.request.approved ? view.request : null;
    return {
      fingerprint, mode: view.alwaysOn?.mode ?? 'off', keptBy: view.alwaysOn?.deviceName ?? null, keptByThisPc: here,
      waitingForOwner: Boolean(mine),
      request: view.request && view.request.device !== this.me ? { device: view.request.device, deviceName: view.request.deviceName, mode: view.request.mode, approved: view.request.approved, at: view.request.at } : null,
      myRequest: mine ? { mode: mine.mode, at: mine.at } : null,
      youOwn: view.youOwn, ownerName: view.ownerName ?? null, ...address,
      problem: this.runners.get(fingerprint)?.lastError ?? null,
      migrated: view.alwaysOn?.migrated === true,
      online, lastSeenAt, offlineDetail,
    };
  }

  /** The switch, on this PC. */
  async set(fingerprint: string, setting: KeepOnlineSetting): Promise<KeepOnlineStatus> {
    if (setting !== 'off' && setting !== 'address' && setting !== 'server') throw new Error('Unknown setting');
    if (setting === 'server') {
      const problem = await this.deps.javaProblem();
      if (problem) throw new Error(`Address + server needs Java on this PC: ${problem} Choose “Address + hand-offs”, or set up Java first.`);
    }
    const local = this.localGroups().get(fingerprint);
    if (local) {
      await local.relay.reload();
      const on = local.relay.alwaysOn;
      // Owner approval guards taking the role away from another PC; once this PC already runs the group's
      // authority, it can turn its own switch back on when nobody else is keeping the group online.
      if (local.relay.owner !== this.me && on && on.device !== this.me) throw new Error('Only the group owner, or the PC that keeps the group online, can change this');
      const wasOff = !on || on.device !== this.me;
      const turningOff = setting === 'off';
      if (wasOff !== turningOff && !(turningOff && this.runners.get(fingerprint)?.startedByRunner)) {
        const appState = await this.deps.app.getState();
        const busyHere = appState.servers.some(s => s.group?.fingerprint === fingerprint && ['running', 'starting', 'stopping'].includes(s.state));
        if (busyHere) throw new Error('Stop the server before turning Keep this group online on or off.');
      }
      await local.relay.setAlwaysOn(this.me, setting === 'off' ? null : setting);
      this.asked.delete(fingerprint);
      if (setting === 'off') { this.approving.delete(fingerprint); this.setupSince.delete(fingerprint); this.gatewayRecovery.delete(fingerprint); this.groupPorts.delete(fingerprint); local.relay.setKeepOnlineAddress(null); }
      await this.apply(fingerprint);
      return this.status(fingerprint);
    }
    if (setting === 'off') {
      const hadRequest = this.asked.delete(fingerprint);
      const peer = await this.peer(fingerprint);
      const current = this.remoteCache.get(fingerprint)?.view ?? await relayAlwaysOnStatus(this.deps.app.identity, peer, { retries: 1, retryDelayMs: this.deps.statusRetryDelayMs ?? 350 }).catch(() => null);
      if (current?.youOwn && current.alwaysOn && !hadRequest) {
        const updated = await relayKeepOnlineDisable(this.deps.app.identity, peer);
        this.remoteCache.set(fingerprint, { view: updated, lastSeenAt: Date.now(), failingSince: null, failures: 0, lastError: null });
        return this.status(fingerprint);
      }
      // Withdraw this PC's request, so the owner isn't asked any more. A group on an older version can't: it lapses.
      await relayKeepOnlineWithdraw(this.deps.app.identity, peer).catch(error => this.log('Withdrawing the request: ' + clean(error)));
      return this.status(fingerprint);
    }
    const view = await relayKeepOnlineRequest(this.deps.app.identity, await this.peer(fingerprint), setting);
    this.asked.set(fingerprint, setting);
    if (view.request?.approved) await this.tick();
    return this.status(fingerprint);
  }

  /**
   * "Set up the group's address" / "Try again" on the PC that keeps the group online: restart the group's address,
   * or, when this PC has no playit approval yet, start that one approval (playit's window opens once, now).
   */
  async setUpAddress(fingerprint: string): Promise<KeepOnlineStatus> {
    const local = this.localGroups().get(fingerprint);
    if (!local) throw new Error('This PC doesn’t keep this group online.');
    await local.relay.reload();
    if (local.relay.alwaysOn?.device !== this.me) throw new Error('This PC doesn’t keep this group online.');
    this.setupSince.delete(fingerprint);
    this.gatewayRecovery.delete(fingerprint);
    const shared = this.deps.groupAgent ? local.relay.sharedAddressCredential() : null;
    if (shared === 'unreadable') return this.status(fingerprint);
    if (!shared && !await this.deps.publicAddress.agentApproved()) {
      if (!this.deps.publicAddress.connectAgent) throw new Error('This build of Seed Hosting can’t set up playit.gg here.');
      this.approving.add(fingerprint);
      await this.deps.publicAddress.connectAgent();
      return this.status(fingerprint);
    }
    await this.apply(fingerprint, { retry: true });
    return this.status(fingerprint);
  }

  /** The owner allows (or declines) another member's PC to keep the group online. */
  async approve(fingerprint: string, device: string, allow: boolean): Promise<KeepOnlineStatus> {
    await relayKeepOnlineApprove(this.deps.app.identity, await this.peer(fingerprint), device, allow);
    return this.status(fingerprint);
  }

  /**
   * Every request to keep one of this PC's groups online that needs someone: another PC asking this PC's user (the
   * group owner) to allow it, or this PC waiting for the owner. Read from each group, so it survives restarts and
   * clears when the request is answered, withdrawn or lapses.
   */
  async requests(): Promise<KeepOnlineRequestEntry[]> {
    const state = await this.deps.app.getState();
    const groups = new Map<string, { serverId: string | null; world: string }>();
    for (const server of state.servers) {
      const fingerprint = server.group?.fingerprint;
      if (fingerprint && !groups.has(fingerprint)) groups.set(fingerprint, { serverId: server.id, world: (server as { name?: string }).name || 'Your world' });
    }
    for (const pending of state.pendingGroups ?? []) if (!groups.has(pending.fingerprint)) groups.set(pending.fingerprint, { serverId: null, world: pending.name || 'Hosting group' });
    const found: KeepOnlineRequestEntry[] = [];
    for (const [fingerprint, where] of groups) {
      const limit = this.deps.requestTimeoutMs ?? 8000;
      let timer: NodeJS.Timeout | undefined;
      const status = await Promise.race([this.status(fingerprint), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), limit); timer.unref?.(); })])
        .catch(() => null).finally(() => clearTimeout(timer));
      if (!status) continue;
      if (status.youOwn && status.request && !status.request.approved) {
        found.push({ role: 'owner', fingerprint, ...where, mode: status.request.mode, at: status.request.at, device: status.request.device, deviceName: status.request.deviceName });
      } else if (status.myRequest) {
        found.push({ role: 'requester', fingerprint, ...where, mode: status.myRequest.mode, at: status.myRequest.at, ownerName: status.ownerName ?? 'the group owner' });
        // After a restart this PC must still take the group over once the owner allows it.
        if (!this.asked.has(fingerprint)) this.asked.set(fingerprint, status.myRequest.mode);
      }
    }
    return found.sort((a, b) => b.at - a.at);
  }

  /** Background step: move allowed groups here; re-apply settings (a playit approval that arrived later, a mode change). */
  tick(): Promise<string> {
    this.ticking ??= this.tickOnce().finally(() => { this.ticking = undefined; });
    return this.ticking;
  }

  private async tickOnce(): Promise<string> {
    // A group already on its way here (the old PC's answer was lost, or it went offline after the commit) is finished
    // first, every tick; it is never fetched a second time.
    const pending = await this.finishPendingMoves();
    let result = pending.moved ? 'moved' : 'idle';
    for (const [fingerprint] of this.asked) {
      if (this.localGroups().has(fingerprint)) { this.asked.delete(fingerprint); continue; }
      if (pending.waiting.has(fingerprint)) continue;
      const peer = await this.peer(fingerprint).catch(() => null);
      if (!peer) { this.asked.delete(fingerprint); continue; }
      const view = await relayAlwaysOnStatus(this.deps.app.identity, peer).catch(() => null);
      if (!view?.request || view.request.device !== this.me) { if (view) this.asked.delete(fingerprint); continue; }
      if (!view.request.approved) continue;
      try {
        const root = path.join(this.deps.helpers.groupsDir, randomUUID());
        await receiveGroupHome(this.deps.app.identity, peer, root, this.deps.vault);
        if (await this.finishMove(root) === 'serving') result = 'moved';
      } catch (error) { this.log('Keeping the group online on this PC: ' + clean(error)); result = 'failed'; }
    }
    await this.reshareMovedAddresses().catch(error => this.log('Sharing the group’s address: ' + clean(error)));
    for (const fingerprint of this.localGroups().keys()) await this.apply(fingerprint).catch(() => undefined);
    return result;
  }

  start(intervalMs = 15_000): void {
    this.stop();
    this.timer = setInterval(() => { void this.tick().catch(() => undefined); }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer); this.timer = undefined;
    for (const runner of this.runners.values()) runner.stop();
    this.runners.clear();
  }

  /** App shutdown: also stop the group's address agents this PC runs. */
  async close(): Promise<void> {
    this.stop();
    for (const fingerprint of [...this.groupRuns.keys()]) await this.stopGroupAgent(fingerprint);
  }
}
