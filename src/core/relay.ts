import { createHash, createPrivateKey, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { appendFile, lstat, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { TLSSocket } from 'node:tls';
import type { Duplex } from 'node:stream';
import { createIdentity, isVerifiedPeerSocket, listenPeer, readFrame, readInviteFrame, writeInviteFrame, writeFrame, type PeerIdentity } from './peer-transport.js';
import { OwnershipLedger, canAcceptOffer, type OwnershipState } from './ownership.js';
import { receiveSnapshot, sendSnapshot } from './transfers.js';
import { loadManifest, pruneStore, syncDirectory } from './snapshots.js';
import { durableWriteFile } from './atomic-fs.js';
import { RELAY_PROTOCOL_VERSION, validHostEndpoint, HOST_CONSOLE_RING_MAX, HOST_CONSOLE_MIN_ASK_MS, HOST_CONSOLE_SIGNAL_MS, sanitizeConsoleLine, validateConsoleCommand, type ConsoleLineEntry, type HostEndpoint, type RelayCustody } from './relay-client.js';
import { encodeInvite, USERNAME_INVITE_HOURS, type CreatedInvite } from './invites.js';
import { validHostStats, decodeLiveStats, legacyHostStats, liveFromLegacy, HOST_STATS_MIN_ASK_MS, HOST_STATS_SIGNAL_MS, type LiveStats } from './host-stats.js';
import { RelayGameGateway, type GameRoute, type GameGatewayOptions } from './game-gateway.js';
import type { PublicAddress } from './public-address.js';
import { validateSharedAddressRecord, type SharedAddressRecord } from './group-address.js';
import type { IdentityVault } from './identity-store.js';
import { durableJSON, fingerprintOK, friendName, validateServerMetadata, readRelayConfig, validAdvertise, withRelayLock,
  alwaysOnModeOK, type AlwaysOnMode, type AlwaysOnSetting, type KeepOnlineRequest, type FriendMember, type PendingInvite, type RelayConfig } from './relay-friends-store.js';

/** Group operations added for "keep this group online" (0.9). */
/** Raw bytes per frame when a group's own files move to another PC (base64 keeps the frame under one MiB). */
export const HOME_CHUNK_BYTES = 512 * 1024;
/** How long a copied group waits for the new PC to confirm it before the move is treated as cancelled. */
export const MOVE_CONFIRM_MS = 10 * 60_000;
export const KEEP_ONLINE_OPS = ['always-on-status', 'keep-online-request', 'keep-online-approve', 'keep-online-withdraw', 'keep-online-disable', 'always-on-yield', 'home-move', 'home-move-status', 'home-move-done'] as const;
/** An unanswered request to keep the group online lapses after a week (the asking PC may be long gone). */
export const KEEP_ONLINE_REQUEST_TTL_MS = 7 * 24 * 3600_000;
/** The request still counts: allowed ones always (the move follows), unanswered ones until they lapse. */
export function liveKeepOnlineRequest(ask: KeepOnlineRequest | undefined, now = Date.now()): KeepOnlineRequest | undefined {
  return ask && (ask.approved || now - ask.at < KEEP_ONLINE_REQUEST_TTL_MS) ? ask : undefined;
}

/** A retained, authenticated host control session: liveness, join address, live stats, and bounded shared console. */
interface PendingConsoleCommand {
  resolve: (result: { ok: boolean; error?: string; attributed?: string }) => void;
  timer: NodeJS.Timeout;
}
interface HostSession {
  socket: TLSSocket;
  generation: number;
  snapshotId: string;
  sessionId: string;
  endpoint: HostEndpoint | null;
  since: number;
  stats: LiveStats | null;
  statsAt: number;
  signalAt: number;
  consoleReady: boolean;
  consoleSignalAt: number;
  consoleLines: ConsoleLineEntry[];
  consoleSeq: number;
  consoleWaiters: Set<() => void>;
  pendingCommands: Map<string, PendingConsoleCommand>;
  pingTimer?: NodeJS.Timeout;
  lastActivityMono: number;
  pongSupported: boolean;
}

export interface RelayOptions {
  name?: string;
  /** Received revisions to keep (the held revision is always kept). Default 10. */
  keepRevisions?: number;
  log?: (line: string) => void;
  /** OS-backed vault for the group's shared playit key. Without it no shared address can be stored here. */
  vault?: IdentityVault;
  /** How long a holder that never ran the world must be silent before any member may release it. Default IDLE_RELEASE_MS. */
  idleReleaseMs?: number;
  /** Per-member console command rate limit on the relay (default: 5 commands per 5 seconds). */
  consoleCommandRateLimit?: { max: number; windowMs: number };
  /** Interval for lightweight keepalive pings on retained host sessions (default 30 s). */
  hostSessionPingMs?: number;
  /** Silence cutoff for pong-capable host sessions before closing a dead socket (default 90 s). */
  hostSessionSilenceMs?: number;
}

/**
 * A PC that took the world but never got it running (a Start that failed or is stuck, an edit, a claim) and has been
 * silent this long is released by the relay when another member asks. Safety argument:
 * - Nothing was played on it: the relay's own observation for that exact checkout is absent, "starting" or
 *   "cancelled" — never "hosting" or "stopped" (those keep the ten-minute STUCK_HOST_TIMEOUT_MS protection, because
 *   that PC may hold gameplay nobody else has).
 * - It is longer than the app's hosting lease grace (two minutes): a PC that did get Minecraft running and lost
 *   contact has stopped the group's public address before anyone else may host.
 * - The release bumps the generation (OwnershipLedger.recoverCustodyToRelay), so the quiet PC can never park its
 *   older copy over the group's world later, and the relay checks the world out to one PC at a time, so two hosts are
 *   never admitted.
 */
export const IDLE_RELEASE_MS = 3 * 60_000;

/** What the relay knows about a PC that holds the world without hosting it, and whether it released it just now. */
export interface IdleReleaseResult {
  released: boolean;
  generation: number | null;
  holderName: string | null;
  silentForMs: number | null;
  releaseAfterMs: number;
  /** The relay's observation of the holder's current checkout: 'none' (an edit or claim), or how far a Start got. */
  observed: 'none' | 'starting' | 'cancelled' | 'hosting' | 'stopped' | null;
}


const DEFAULT_PORT = 47625;
const REQUEST_TIMEOUT_MS = 5000;
/** A holder must have been silent this long before the group owner may take the world back from it. */
export const STUCK_HOST_TIMEOUT_MS = 10 * 60_000;
/** Last-contact timestamps are kept in memory for every request and flushed at most this often via one debounced timer. */
const CONTACT_PERSIST_INTERVAL_MS = 5000;
const CONTACT_FILE_VERSION = 1;
/** Grace window after an invite's expiry during which expired/revoked tombstones earn a bootstrap refusal reply. */
const INVITE_TOMBSTONE_GRACE_MS = 7 * 24 * 3600_000;
const DEFAULT_HOST_SESSION_PING_MS = 30_000;
const DEFAULT_HOST_SESSION_SILENCE_MS = 90_000;
const MAX_QUEUE_DEPTH = 64;
const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });

/** MiB formatting for operator-facing messages. */
const mib = (bytes: number) => `${(bytes / 1024 ** 2).toFixed(1)} MiB`;

/** Recursive byte count for one staging directory; best effort, never fails the caller. */
async function directoryBytes(directory: string): Promise<number> {
  let total = 0;
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); }
  catch { return 0; }
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    try {
      if (entry.isDirectory()) total += await directoryBytes(target);
      else if (entry.isFile()) total += (await stat(target)).size;
    } catch { /* vanished or unreadable: it cannot be counted, and removal still proceeds */ }
  }
  return total;
}

/**
 * Remove `.transfer-*` staging directories left by transfers that never reached their `finally` (a relay power cut
 * during a park). Nothing can be in flight when the relay opens or when an operator runs the clean command, so every
 * one of these is abandoned. The content store itself is never touched.
 */
export async function reclaimAbandonedTransfers(storeDir: string): Promise<{ directories: number; bytes: number }> {
  let names: string[];
  try { names = await readdir(storeDir); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { directories: 0, bytes: 0 }; throw error; }
  let directories = 0, bytes = 0;
  for (const name of names.filter((entry) => /^\.transfer-[A-Za-z0-9_-]+$/.test(entry))) {
    const target = path.join(storeDir, name);
    let info;
    try { info = await lstat(target); } catch { continue; }
    if (!info.isDirectory() || info.isSymbolicLink()) continue;
    bytes += await directoryBytes(target);
    await rm(target, { recursive: true, force: true });
    directories++;
  }
  if (directories) await syncDirectory(storeDir);
  return { directories, bytes };
}

// Older configs lack provenance: preserve their non-loopback routes as explicit advertisements.
type RelayNodeConfig = RelayConfig & { advertiseSource?: 'explicit' | 'inferred' };

/**
 * An always-on custodian for one server lineage. Hosts park the server here (a normal handoff with the relay as
 * the target), and any trusted host can later claim it (a normal handoff from the relay), so the PCs that run the
 * server never need to be online at the same time. The relay never runs Minecraft and never materializes a world.
 */
export class RelayNode {
  private config: RelayNodeConfig = { version: 1, trusted: [], history: [] };
  private configStatKey?: string;
  private listener?: { host: string; port: number; close: () => Promise<void>; inject: (socket: Duplex) => void };
  /** Park and claim run one at a time, in arrival order. Status reads never wait. */
  private queue: Promise<void> = Promise.resolve();
  private queueDepth = 0;
  /** Live second-route candidates for automatically inferred routes (e.g. LAN when the primary is Tailscale). */
  private alternateHosts?: () => string[];
  private game?: RelayGameGateway;
  /** Optional one-click public address for this relay's player gateway; any member can turn it on. */
  publicAddress?: PublicAddress;
  /** Local callback when Keep this group online is turned off remotely by the group owner. */
  onAlwaysOnChanged?: () => Promise<void> | void;
  /** Running same-PC owner application binding only; no file paths or remote commands on the wire. */
  publishStoppedInitial?: (group: string, owner: string) => Promise<void>;
  private initialPublication?: Promise<void>;
  private hostSessions = new Map<string, HostSession>();
  /** When each member last asked for live stats (host-stats-2), for the per-viewer rate limit. */
  private statsAsks = new Map<string, number>();
  /** Per-viewer rate limit for shared console reads (host-console). */
  private consoleAsks = new Map<string, number>();
  /** Per-member sliding window timestamps for forwarded console commands (host-console-command). */
  private consoleCommands = new Map<string, number[]>();
  private readonly consoleCommandRateLimit: { max: number; windowMs: number };
  /** Preserved console ring across a short host-session reconnect for the exact same revision. */
  private lastConsoleState?: { owner: string; generation: number; snapshotId: string; sessionId: string; consoleLines: ConsoleLineEntry[]; consoleSeq: number };
  /** Last authenticated contact per device (epoch ms). Authoritative in memory; persisted to contacts.json. */
  private contacts: Record<string, number> = {};
  private contactsLoaded = false;
  private closed = false;
  private openedAt = Date.now();
  private contactsDirty = false;
  private contactsTimer?: NodeJS.Timeout;
  private contactsFlush?: Promise<void>;
  private readonly snapshotBytesCache = new Map<string, number>();
  /** Refcounted snapshot IDs currently being streamed by serveFetch/serveClaim/serveHomeMove, protected from pruneStore. */
  private readonly pinnedSnapshots = new Map<string, number>();
  /** Stat-keyed cache of ownership.sqlite so 4 Hz gateway validation skips reopening SQLite when unchanged. */
  private ownershipCache?: { statKey: string; state: OwnershipState | null };
  /** Stat-keyed cache of invites/ directory admission status so untrusted TLS connections never double-scan invites/. */
  private inviteCache?: { dirKey: string; configKey: string | undefined; hasLiveInvite: boolean; hasRecentTombstone: boolean; validUntil: number };
  /** Active in-process home-move transfer id so slow large-world copies (>10 min) never expire mid-transfer. */
  private activeHomeMoveId: string | null = null;
  private readonly keepRevisions: number;
  private readonly log: (line: string) => void;
  private readonly defaultName: string;
  private readonly vault?: IdentityVault;
  private readonly idleReleaseMs: number;
  private readonly hostSessionPingMs: number;
  private readonly hostSessionSilenceMs: number;

  constructor(readonly root: string, readonly identity: PeerIdentity, options: RelayOptions = {}) {
    this.keepRevisions = options.keepRevisions ?? 10;
    this.idleReleaseMs = options.idleReleaseMs ?? IDLE_RELEASE_MS;
    if (!Number.isSafeInteger(this.idleReleaseMs) || this.idleReleaseMs < 1 || this.idleReleaseMs > STUCK_HOST_TIMEOUT_MS) throw new RangeError('idleReleaseMs must be a positive whole number of milliseconds, at most the stuck-host window');
    if (!Number.isInteger(this.keepRevisions) || this.keepRevisions < 1) throw new RangeError('keepRevisions must be a positive integer');
    this.hostSessionPingMs = options.hostSessionPingMs !== undefined && Number.isSafeInteger(options.hostSessionPingMs) && options.hostSessionPingMs >= 20 ? options.hostSessionPingMs : DEFAULT_HOST_SESSION_PING_MS;
    this.hostSessionSilenceMs = options.hostSessionSilenceMs !== undefined && Number.isSafeInteger(options.hostSessionSilenceMs) && options.hostSessionSilenceMs >= this.hostSessionPingMs ? options.hostSessionSilenceMs : Math.max(DEFAULT_HOST_SESSION_SILENCE_MS, this.hostSessionPingMs * 3);
    this.log = options.log ?? ((line) => console.log(line));
    this.vault = options.vault;
    const rl = options.consoleCommandRateLimit;
    this.consoleCommandRateLimit = {
      max: rl && Number.isSafeInteger(rl.max) && rl.max >= 1 ? rl.max : 5,
      windowMs: rl && Number.isSafeInteger(rl.windowMs) && rl.windowMs >= 100 ? rl.windowMs : 5000,
    };
    this.defaultName = friendName(options.name ?? 'SeedHost relay', 100);
    if (Buffer.byteLength(this.defaultName) > 100) throw new Error('Relay name must fit in 100 UTF-8 bytes');
  }

  /** Serialize stateful queue work with bounded depth and closed/destroyed cancellation. */
  private enqueue<T>(work: () => Promise<T>, socket?: TLSSocket): Promise<T> {
    if (this.closed || socket?.destroyed) {
      return Promise.reject(new Error('Relay connection closed before queued operation started'));
    }
    if (this.queueDepth >= MAX_QUEUE_DEPTH) {
      return Promise.reject(new Error('Relay is busy; too many queued operations, try again in a moment'));
    }
    this.queueDepth++;
    const run = this.queue.then(async () => {
      if (this.closed || socket?.destroyed) {
        throw new Error('Relay connection closed before queued operation started');
      }
      return work();
    });
    this.queue = run.then(
      () => { this.queueDepth = Math.max(0, this.queueDepth - 1); },
      () => { this.queueDepth = Math.max(0, this.queueDepth - 1); },
    );
    return run;
  }

  private pinSnapshot(snapshotId: string): void {
    this.pinnedSnapshots.set(snapshotId, (this.pinnedSnapshots.get(snapshotId) ?? 0) + 1);
  }

  private unpinSnapshot(snapshotId: string): void {
    const count = this.pinnedSnapshots.get(snapshotId) ?? 0;
    if (count <= 1) this.pinnedSnapshots.delete(snapshotId);
    else this.pinnedSnapshots.set(snapshotId, count - 1);
  }

  private invalidateInviteCache(): void {
    this.inviteCache = undefined;
  }

  private isMovingActive(moving: RelayConfig['moving']): boolean {
    if (!moving) return false;
    if (this.activeHomeMoveId !== null && moving.id === this.activeHomeMoveId) return true;
    return Date.now() - moving.at < MOVE_CONFIRM_MS;
  }

  private hasLiveTrustedHostSession(holder: string): boolean {
    const session = this.hostSessions.get(holder);
    return Boolean(session && !session.socket.destroyed && !this.config.disbandedBy && this.config.trusted.some((m) => m.fingerprint === holder));
  }

  private destroyHostSession(fingerprint: string): void {
    const session = this.hostSessions.get(fingerprint);
    if (!session) return;
    if (session.pingTimer) { clearInterval(session.pingTimer); session.pingTimer = undefined; }
    this.hostSessions.delete(fingerprint);
    if (this.lastConsoleState?.owner === fingerprint) this.lastConsoleState = undefined;
    session.socket.destroy();
  }

  private pruneUntrustedHostSessions(): void {
    if (this.hostSessions.size === 0) return;
    for (const fingerprint of [...this.hostSessions.keys()]) {
      if (this.config.disbandedBy || !this.config.trusted.some((m) => m.fingerprint === fingerprint)) {
        this.destroyHostSession(fingerprint);
      }
    }
    if (this.config.disbandedBy) this.lastConsoleState = undefined;
  }

  get endpoint(): { host: string; port: number } | undefined {
    return this.listener && { host: this.listener.host, port: this.listener.port };
  }

  /** A connection relayed by the SeedHost directory: handled exactly like one that reached the listener directly
   *  (same TLS handshake, certificate pin and admission checks). Dropped when this relay is not listening. */
  injectConnection(socket: Duplex): void {
    if (!this.listener || this.closed) { socket.destroy(); return; }
    this.listener.inject(socket);
  }
  get owner(): string | undefined { return this.config.owner; }
  get trusted(): FriendMember[] { return this.config.trusted.map((host) => ({ ...host })); }
  get gameEndpoint(): { host: string; port: number } | undefined { return this.game?.endpoint; }

  /** Close only the player listener (the group's address on this PC was turned off). */
  async closeGame(): Promise<void> { const game = this.game; this.game = undefined; await game?.close(); }

  /** Explicit opt-in; the player listener is independent of the TLS custody listener. */
  async listenGame(options: GameGatewayOptions = {}): Promise<void> {
    if (this.game) throw new Error('Player gateway is already listening');
    const game = new RelayGameGateway(() => this.gameRoute());
    // With "keep this group online" on, the address always answers, even while nobody hosts.
    game.idleAnswer = () => {
      const on = this.config.alwaysOn;
      if (!on) return null;
      const world = this.config.serverMetadata?.name;
      return on.mode === 'server'
        ? { motd: `${world ?? 'The world'} is starting on the always-on PC`, kick: 'The world is starting on the always-on PC. Try again in a minute.' }
        : { motd: `Nobody is hosting ${world ?? 'this world'} right now`, kick: 'Nobody is hosting right now. Ask someone in the group to press Start.' };
    };
    await game.listen(options);
    this.game = game;
  }

  private async cachedOwnershipState(): Promise<OwnershipState | null> {
    const file = path.join(this.root, 'ownership.sqlite');
    let statKey: string;
    try {
      const info = await stat(file, { bigint: true });
      statKey = `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        if (this.ownershipCache?.statKey === 'ENOENT') return null;
        this.ownershipCache = { statKey: 'ENOENT', state: null };
        return null;
      }
      throw error;
    }
    if (this.ownershipCache && this.ownershipCache.statKey === statKey) return this.ownershipCache.state;
    let state: OwnershipState | null;
    try { state = await this.ledger().status(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.ownershipCache = { statKey, state: null };
        return null;
      }
      throw error;
    }
    this.ownershipCache = { statKey, state };
    return state;
  }

  private async gameRoute(): Promise<GameRoute | null> {
    await this.reload();
    if (this.isMovingActive(this.config.moving) || this.config.movedTo) return null;
    const state = await this.cachedOwnershipState();
    if (!state) return null;
    if (state.version !== 1 || state.state !== 'transferred' || state.offer !== undefined ||
        !fingerprintOK(state.owner) || !fingerprintOK(state.snapshotId) || !Number.isSafeInteger(state.generation) || state.generation < 1 ||
        typeof state.lineage !== 'string' || !state.lineage || state.lineage.length > 128 || /[\u0000-\u001f\u007f]/u.test(state.lineage) ||
        !this.config.trusted.some(m => m.fingerprint === state.owner)) return null;
    return { owner: state.owner, generation: state.generation, lineage: state.lineage };
  }
  get name(): string { return this.config.name ?? this.defaultName; }
  private get invites(): string { return path.join(this.root, 'invites'); }
  private get store(): string { return path.join(this.root, 'store'); }
  private async snapshotBytes(snapshotId: string): Promise<number | null> {
    const cached = this.snapshotBytesCache.get(snapshotId);
    if (cached !== undefined) return cached;
    try {
      const manifest = await loadManifest(this.store, snapshotId);
      const total = manifest.files.reduce((sum, file) => sum + file.size, 0);
      if (this.snapshotBytesCache.size >= 32) this.snapshotBytesCache.clear();
      this.snapshotBytesCache.set(snapshotId, total);
      return total;
    } catch { return null; }
  }
  private ledger(): OwnershipLedger { return new OwnershipLedger(path.join(this.root, 'ownership.sqlite'), this.identity.fingerprint); }

  async open(): Promise<void> {
    this.closed = false;
    this.openedAt = Date.now();
    this.ownershipCache = undefined;
    this.invalidateInviteCache();
    await mkdir(this.root, { recursive: true });
    await mkdir(this.invites, { recursive: true, mode: 0o700 });
    await this.reload();
    // A move that never reached its commit point is cancelled when this PC restarts: the group stays here.
    if (this.config.moving && !this.config.movedTo) await this.mutate(async config => { delete config.moving; });
    await this.loadContacts();
    // A crash or power cut mid-park leaves its staging directory behind; nothing can be in flight now.
    try {
      const reclaimed = await reclaimAbandonedTransfers(this.store);
      if (reclaimed.directories) this.log(`Reclaimed ${reclaimed.directories} abandoned transfer staging director${reclaimed.directories === 1 ? 'y' : 'ies'} (${mib(reclaimed.bytes)}).`);
    } catch (error) { this.log('Abandoned transfer staging could not be reclaimed: ' + (error as Error).message); }
  }

  async reload(): Promise<void> {
    const file = path.join(this.root, 'relay.json');
    let key: string;
    try {
      const info = await stat(file, { bigint: true });
      key = `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        if (this.configStatKey === 'ENOENT') return;
        this.config = await readRelayConfig(this.root, this.defaultName);
        this.configStatKey = 'ENOENT';
        this.pruneUntrustedHostSessions();
        return;
      }
      throw error;
    }
    if (this.configStatKey === key) return;
    this.config = await readRelayConfig(this.root, this.defaultName);
    this.configStatKey = key;
    this.pruneUntrustedHostSessions();
  }

  private async cacheConfigStat(): Promise<void> {
    try {
      const info = await stat(path.join(this.root, 'relay.json'), { bigint: true });
      this.configStatKey = `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
    } catch { this.configStatKey = undefined; }
  }

  /** Restore persisted last-contact timestamps. Unreadable history is reported, never fatal. */
  private async loadContacts(): Promise<void> {
    if (this.contactsLoaded) return;
    this.contactsLoaded = true;
    try {
      const value = JSON.parse(await readFile(path.join(this.root, 'contacts.json'), 'utf8')) as { version?: unknown; devices?: unknown };
      if (value?.version !== CONTACT_FILE_VERSION || !value.devices || typeof value.devices !== 'object' || Array.isArray(value.devices)) throw new Error('invalid last-contact history');
      for (const [fingerprint, at] of Object.entries(value.devices as Record<string, unknown>)) {
        if (fingerprintOK(fingerprint) && Number.isSafeInteger(at) && (at as number) > 0) this.contacts[fingerprint] = at as number;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.log('Last-contact history unreadable; every device is treated as newly seen. ' + (error as Error).message);
    }
  }

  /**
   * Record that a trusted device authenticated a request. Updated in memory on every request (that is what the
   * stuck-host check reads) and flushed to disk via a single debounced timer so active polls never cause fsync storms.
   */
  private async touchDevice(fingerprint: string): Promise<void> {
    if (this.closed) return;
    const now = Date.now();
    if (now <= (this.contacts[fingerprint] ?? 0)) return;
    this.contacts[fingerprint] = now;
    this.contactsDirty = true;
    if (!this.contactsTimer) {
      this.contactsTimer = setTimeout(() => {
        this.contactsTimer = undefined;
        void this.flushContacts();
      }, CONTACT_PERSIST_INTERVAL_MS);
      this.contactsTimer.unref?.();
    }
  }

  private flushContacts(): Promise<void> {
    if (this.contactsFlush) return this.contactsFlush;
    if (!this.contactsDirty) return Promise.resolve();
    const run = (async () => {
      while (this.contactsDirty) {
        this.contactsDirty = false;
        const snapshot = { version: CONTACT_FILE_VERSION, devices: { ...this.contacts } };
        try {
          await durableJSON(path.join(this.root, 'contacts.json'), snapshot);
        } catch (error) {
          this.log('Last-contact history could not be saved: ' + (error as Error).message);
          break;
        }
      }
    })().finally(() => {
      if (this.contactsFlush === run) this.contactsFlush = undefined;
    });
    this.contactsFlush = run;
    return run;
  }

  /** Append-only operator audit trail for consequential, hard-to-undo relay actions. Never fatal. */
  private async audit(action: string, actor: string, detail: Record<string, unknown>): Promise<void> {
    const line = JSON.stringify({ at: new Date().toISOString(), action, actor, ...detail }) + '\n';
    try { await appendFile(path.join(this.root, 'audit.log'), line, { mode: 0o600 }); }
    catch (error) { this.log('Audit log could not be written: ' + (error as Error).message); }
  }

  /** Reload inside the cross-process lock before every write, including transfer bookkeeping. */
  private mutate<T>(work: (config: RelayNodeConfig) => Promise<T>): Promise<T> {
    return withRelayLock(this.root, async () => {
      const config: RelayNodeConfig = await readRelayConfig(this.root, this.defaultName);
      const result = await work(config);
      config.redeemed = Object.fromEntries(Object.entries(config.redeemed ?? {}).filter(([, receipt]) => receipt.expiresAt > Date.now()));
      this.configStatKey = undefined;
      await durableJSON(path.join(this.root, 'relay.json'), config);
      this.config = config;
      await this.cacheConfigStat();
      this.pruneUntrustedHostSessions();
      return result;
    });
  }

  private requireMember(source: string, config = this.config): void {
    if (config.disbandedBy || !config.trusted.some((member) => member.fingerprint === source)) throw new Error('Invite required; untrusted device refused');
    if (this.isMovingActive(config.moving)) throw new Error(`This group is moving to ${this.nameOf(config.moving!.to) ?? 'another member'}’s PC; try again in a minute.`);
    if (config.movedTo) throw new Error(`This group now runs on ${this.nameOf(config.movedTo.device) ?? 'another member'}’s PC. Seed Hosting reconnects to it by itself; try again in a minute.`);
  }

  /** Durable admission is consequential work, even when its acknowledgment/session was lost.
   * Read only while holding withRelayLock; never expire or infer cancellation from a disconnect. */
  private async hostObservation(): Promise<{ owner: string; generation: number; snapshotId: string; lineage: string; state: string; reservation?: string } | null> {
    let observation;
    try { observation = JSON.parse(await readFile(path.join(this.root, 'host-observation.json'), 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    if (!observation || typeof observation !== 'object' || Array.isArray(observation) ||
        !['generation,lineage,owner,reservation,snapshotId,state', 'generation,lineage,owner,snapshotId,state'].includes(Object.keys(observation).sort().join(',')) ||
        !fingerprintOK(observation.owner) || !fingerprintOK(observation.snapshotId) || !Number.isSafeInteger(observation.generation) || observation.generation < 1 ||
        typeof observation.lineage !== 'string' || observation.lineage.length < 1 || observation.lineage.length > 512 || /[\x00-\x1f\x7f]/.test(observation.lineage) ||
        ('reservation' in observation && (typeof observation.reservation !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(observation.reservation))) ||
        !['starting', 'hosting', 'cancelled', 'stopped', 'recovered'].includes(observation.state)) throw new Error('Hosting admission recovery required: invalid durable reservation');
    return observation;
  }

  private async pendingStart(owner?: string): Promise<boolean> {
    const observation = await this.hostObservation();
    return observation?.state === 'starting' && (!owner || observation.owner === owner);
  }

  private async requireNoPendingStart(owner?: string): Promise<void> {
    if (await this.pendingStart(owner)) throw new Error('Hosting start is pending; resolve the exact admitted start before revocation or handoff. Lost acknowledgment is unknown, not cancellation.');
  }

  async trust(name: string, fingerprint: string): Promise<void> {
    const memberName = friendName(name, 100);
    if (!fingerprintOK(fingerprint)) throw new Error('Fingerprint must be exactly 64 lowercase SHA256 hex digits');
    if (fingerprint === this.identity.fingerprint) throw new Error('The relay cannot trust its own identity');
    await this.mutate(async (config) => {
      if (config.disbandedBy) throw new Error('This group is permanently disbanded; its identity cannot be reused');
      if (config.trusted.length >= 200 && !config.trusted.some((entry) => entry.fingerprint === fingerprint)) throw new Error('Relay friend limit reached');
      config.trusted = [...config.trusted.filter((host) => host.fingerprint !== fingerprint), { name: memberName, fingerprint }];
      config.leftMembers = (config.leftMembers ?? []).filter(id => id !== fingerprint);
    });
  }

  /** Local administration only; the wire protocol has no appoint-owner operation. */
  async setOwner(fingerprint: string): Promise<void> {
    if (!fingerprintOK(fingerprint)) throw new Error('Invalid owner');
    await this.mutate(async config => { this.requireMember(fingerprint, config); if (config.owner !== fingerprint) { delete config.serverMetadata; delete config.sharedAddress; } config.owner = fingerprint; });
  }

  /** Permanent group-wide revocation, serialized with park/claim. Retains every world revision and ledger; the owner's
   *  own unresolved hosting admission cannot keep a group alive, while another member's pending start still blocks it. */
  async disbandGroup(source: string): Promise<void> {
    await this.enqueue(() => this.mutate(async config => {
      this.requireMember(source, config);
      if (config.owner !== source) throw new Error('Only the group owner can disband the group');
      const observation = await this.hostObservation();
      if (observation?.state === 'starting' && observation.owner !== source) {
        throw new Error('Hosting start is pending; resolve the exact admitted start before revocation or handoff. Lost acknowledgment is unknown, not cancellation.');
      }
      const custody = await this.custody();
      if (custody && (custody.state !== 'transferred' || custody.owner !== source || custody.pendingTarget)) throw new Error('Hand the world back to the group owner and finish every handoff before disbanding');
      config.disbandNotice = {owner: config.trusted.find(m => m.fingerprint === source)?.name ?? 'The owner',
        recipients: config.trusted.map(m => m.fingerprint).filter(id => id !== source)};
      config.disbandedBy = source;
      config.trusted = [];
      config.redeemed = {};
      config.memberInvites = false;
      delete config.owner;
      delete config.sharedAddress;
    }));
    this.pruneUntrustedHostSessions();
    await this.game?.validate();
  }

  async leaveGroup(source: string): Promise<void> {
    await this.enqueue(() => this.mutate(async config => {
      if (config.leftMembers?.includes(source)) return;
      this.requireMember(source, config);
      if (config.owner === source) throw new Error('The group owner cannot leave; hand back the world and disband instead');
      await this.requireNoPendingStart();
      const observation = await this.hostObservation();
      if (observation?.owner === source && observation.state === 'hosting') throw new Error('Stop and publish the world before leaving; hosting is unresolved');
      const custody = await this.custody();
      if (custody && (custody.owner === source || custody.state === 'offered' || custody.pendingTarget)) throw new Error('Stop and publish or hand off the latest world and finish pending handoffs before leaving');
      config.trusted = config.trusted.filter(member => member.fingerprint !== source);
      config.leftMembers = [...(config.leftMembers ?? []), source];
      await this.removeInvites(record => record.issuer === source || record.recipient === source);
    }));
    this.destroyHostSession(source);
    await this.game?.validate();
  }

  /** Owner-only recovery bypasses a stalled stream queue but shares its durable completion/admission fence. */
  async recoverCheckout(source: string, fingerprint: string): Promise<void> {
    if (!fingerprintOK(fingerprint)) throw new Error('Invalid pending recipient');
    await withRelayLock(this.root, async () => {
      await this.reload(); this.requireMember(source);
      if (this.config.owner !== source) throw new Error('Only the group owner can recover a checkout');
      await this.requireNoPendingStart();
      if ((await this.hostObservation())?.state === 'hosting') throw new Error('Hosting is unresolved; checkout recovery is blocked');
      const ledger = this.ledger(), state = await ledger.status();
      if (state.state !== 'offered' || state.offer?.target !== fingerprint || !await ledger.cancelUncommittedCheckout(state.offer.id, fingerprint)) {
        throw new Error('Checkout acceptance is possible or unknown; the recipient must retry the exact claim and hand the world back. A lost acknowledgment is not cancellation.');
      }
      this.ownershipCache = undefined;
    });
    await this.game?.validate();
  }

  /**
   * Escape from a host that vanished while it owned the world, open to every member of the group (any of them could
   * equally host next, and the safety checks below do not depend on who asks). The last published revision comes back
   * to the relay and the generation is bumped, so the lost PC can never park its own copy over it later. Refused while
   * that PC looks alive: it must have been silent for STUCK_HOST_TIMEOUT_MS and have no live host session.
   */
  async recoverStuckHosting(source: string): Promise<{ generation: number; silentForMs: number }> {
    const result = await this.enqueue(() => withRelayLock(this.root, async () => {
      await this.reload(); this.requireMember(source);
      const observation = await this.hostObservation();
      const activeObservation = observation && ['starting', 'hosting'].includes(observation.state) ? observation : null;
      let custody;
      try { custody = await this.ledger().status(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('No stuck hosting session is recorded on this relay'); throw error; }
      if (custody.state !== 'transferred' || custody.offer || custody.owner === this.identity.fingerprint) {
        throw new Error(activeObservation ? 'Custody no longer matches the stuck hosting session; nothing was changed' : 'No stuck hosting session is recorded on this relay');
      }
      if (activeObservation && (custody.owner !== activeObservation.owner || custody.generation !== activeObservation.generation ||
          custody.snapshotId !== activeObservation.snapshotId || custody.lineage !== activeObservation.lineage)) {
        throw new Error('Custody no longer matches the stuck hosting session; nothing was changed');
      }
      const holder = custody.owner;
      if (!activeObservation && holder === source) throw new Error('This PC already holds the world; stop or hand it off locally instead.');
      if (this.hasLiveTrustedHostSession(holder)) throw new Error('That PC is still connected as the host; nothing was changed');
      // A device missing from contacts.json (upgrade or unreadable history) is treated as newly seen at open().
      const silentForMs = Math.max(0, Date.now() - (this.contacts[holder] ?? this.openedAt));
      if (silentForMs < STUCK_HOST_TIMEOUT_MS) {
        throw new Error(`That PC was in contact ${Math.round(silentForMs / 1000)} seconds ago. Recovery is allowed after ${Math.round(STUCK_HOST_TIMEOUT_MS / 60_000)} minutes without contact, and nothing was changed.`);
      }
      const generation = await this.ledger().recoverCustodyToRelay(holder, custody.generation);
      this.ownershipCache = undefined;
      await durableJSON(path.join(this.root, 'host-observation.json'), {
        owner: holder, generation, snapshotId: custody.snapshotId, lineage: custody.lineage,
        ...(activeObservation?.reservation ? { reservation: activeObservation.reservation } : {}), state: 'recovered',
      });
      await this.audit('recover-stuck-hosting', source, { device: holder, generation, previousGeneration: custody.generation,
        snapshotId: custody.snapshotId, silentForMs });
      this.log(`Recovered the world from ${this.nameOf(holder) ?? 'a device'} after ${Math.round(silentForMs / 60_000)} minutes without contact (generation ${generation}). Anything that PC changed since its last hand-off was not kept.`);
      return { generation, silentForMs };
    }));
    await this.game?.validate();
    return result;
  }

  /**
   * Another member wants the world while a PC holds it without hosting it. Releases it back to the relay only when
   * that PC never got the world running since it took it and has been silent for idleReleaseMs (see IDLE_RELEASE_MS
   * for the safety argument); otherwise reports what is known so the asking PC can wait or explain. A PC that is still
   * online and runs a current Seed Hosting hands an idle world back by itself within seconds.
   */
  async releaseIdleHolder(source: string): Promise<IdleReleaseResult> {
    const result = await this.enqueue(() => withRelayLock(this.root, async () => {
      await this.reload(); this.requireMember(source);
      const custody = await this.ledger().statusOrNull();
      const none: IdleReleaseResult = { released: false, generation: custody?.generation ?? null, holderName: null, silentForMs: null, releaseAfterMs: this.idleReleaseMs, observed: null };
      if (!custody || custody.state !== 'transferred' || custody.offer || custody.owner === this.identity.fingerprint || custody.owner === source) return none;
      const holder = custody.owner;
      const observation = await this.hostObservation();
      const exact = observation && observation.owner === holder && observation.generation === custody.generation &&
        observation.snapshotId === custody.snapshotId && observation.lineage === custody.lineage ? observation : null;
      const observed = (exact && ['starting', 'cancelled', 'hosting', 'stopped'].includes(exact.state) ? exact.state : 'none') as IdleReleaseResult['observed'];
      const connected = this.hasLiveTrustedHostSession(holder);
      const silentForMs = Math.max(0, Date.now() - (this.contacts[holder] ?? this.openedAt));
      const base: IdleReleaseResult = { ...none, holderName: this.nameOf(holder), silentForMs, observed };
      // A world that ran on that PC may hold gameplay nobody else has: only the ten-minute recovery applies to it.
      if (connected || observed === 'hosting' || observed === 'stopped' || silentForMs < this.idleReleaseMs) return base;
      const generation = await this.ledger().recoverCustodyToRelay(holder, custody.generation);
      this.ownershipCache = undefined;
      await durableJSON(path.join(this.root, 'host-observation.json'), {
        owner: holder, generation, snapshotId: custody.snapshotId, lineage: custody.lineage,
        ...(exact?.reservation ? { reservation: exact.reservation } : {}), state: 'recovered',
      });
      await this.audit('release-idle-holder', source, { device: holder, generation, previousGeneration: custody.generation, observed, silentForMs });
      this.log(`Took the world back from ${this.nameOf(holder) ?? 'a PC'}, which had it without hosting it and was silent for ${Math.round(silentForMs / 1000)} seconds (generation ${generation}). Nothing had been played on it.`);
      return { ...base, released: true, generation };
    }));
    await this.game?.validate();
    return result;
  }

  async removeFriend(source: string, fingerprint: string): Promise<void> {
    if (!fingerprintOK(fingerprint)) throw new Error('Invalid friend');
    // Serialize with custody transfers, then recheck authority under the durable configuration lock.
    await this.enqueue(() => this.mutate(async config => {
      this.requireMember(source, config);
      if (config.owner !== source) throw new Error('Only the group owner can remove a member');
      if (fingerprint === config.owner) throw new Error('The group owner cannot be removed');
      await this.requireNoPendingStart(fingerprint);
      let custody = await this.custody();
      if (custody?.pendingTarget === fingerprint) {
        const state = await this.ledger().status();
        if (!state.offer || !await this.ledger().cancelUncommittedCheckout(state.offer.id, fingerprint)) throw new Error('Checkout acceptance is possible or unknown; this friend must retry the exact claim and hand the world back before removal.');
        this.ownershipCache = undefined;
        custody = await this.custody();
      }
      if (custody?.owner === fingerprint) throw new Error('Ask this friend to hand the world back before removing them');
      if (!config.trusted.some(m => m.fingerprint === fingerprint)) return;
      config.trusted = config.trusted.filter(m => m.fingerprint !== fingerprint);
      await this.removeInvites(record => record.issuer === fingerprint || record.recipient === fingerprint);
    }));
    this.destroyHostSession(fingerprint);
    await this.game?.validate();
    this.log('Group member removed by the group owner.');
  }

  async untrust(fingerprint: string): Promise<void> {
    if (!fingerprintOK(fingerprint)) throw new Error('Invalid fingerprint');
    // Serialize with in-process park/claim work, then hold the cross-process configuration lock for the whole
    // check + removal (a serving relay in another process — app vs CLI — has its own queue): a relay must never
    // commit a park or claim decision between the check and the removal. A handoff to this device that is still
    // pending refuses to be cut mid-flight; revoking a settled holder proceeds and disconnects their access.
    await this.enqueue(() => withRelayLock(this.root, async () => {
      const config = await readRelayConfig(this.root, this.defaultName);
      if (!config.trusted.some((host) => host.fingerprint === fingerprint)) throw new Error('Not a trusted relay friend');
      const name = config.trusted.find((host) => host.fingerprint === fingerprint)?.name ?? 'a friend';
      await this.requireNoPendingStart(fingerprint);
      const custody = await this.custody();
      if (custody?.pendingTarget === fingerprint) {
        throw new Error('This friend has a handoff pending; finish or decline that handoff before removing them');
      }
      config.trusted = config.trusted.filter((host) => host.fingerprint !== fingerprint);
      if (config.owner === fingerprint) {
        delete config.owner;
        delete config.serverMetadata;
        delete config.sharedAddress;
      }
      // Keep used-token tombstones: removing a friend must not revive a consumed token after a crash.
      await this.removeInvites((record) => record.issuer === fingerprint || record.recipient === fingerprint);
      config.redeemed = Object.fromEntries(Object.entries(config.redeemed ?? {}).filter(([, receipt]) => receipt.expiresAt > Date.now()));
      this.configStatKey = undefined;
      await durableJSON(path.join(this.root, 'relay.json'), config);
      this.config = config;
      await this.cacheConfigStat();
      this.destroyHostSession(fingerprint);
      this.log('Locally removed ' + name + ' from this group.');
    }));
    await this.game?.validate();
  }

  async setMemberInvites(enabled: boolean): Promise<void> {
    if (typeof enabled !== 'boolean') throw new Error('Member invites must be true or false');
    await this.mutate(async (config) => {
      if (!enabled) await this.removeInvites((record) => record.issuer !== null);
      config.memberInvites = enabled;
    });
  }

  async setName(name: string): Promise<void> {
    const relayName = friendName(name, 100);
    if (Buffer.byteLength(relayName) > 100) throw new Error('Relay name must fit in 100 UTF-8 bytes');
    await this.mutate(async (config) => { config.name = relayName; });
  }

  /** Local operator configuration only; this is not exposed through the relay protocol. */
  async setAdvertisedControlRoute(endpoint: { host: string; port: number }): Promise<void> {
    if (!validAdvertise(endpoint)) throw new Error('Invalid advertised control route');
    await this.mutate(async config => { config.advertise = { ...endpoint }; config.advertiseSource = 'explicit'; });
    await this.reload();
  }

  /** `token` lets a short pairing code stand in for the long invitation: both sides derive the same 16 bytes.
   * `minutes` gives a short-lived code (5–1440); otherwise `hours` (1–720) applies. */
  async createInvite({ hours = 24, minutes, advertise, token, recipient, persistAdvertise = true }: { hours?: number; minutes?: number; advertise?: { host: string; port: number }; token?: Buffer; recipient?: string; persistAdvertise?: boolean } = {}): Promise<CreatedInvite> {
    if (typeof persistAdvertise !== 'boolean') throw new Error('Persist advertised address must be true or false');
    if (recipient !== undefined && !fingerprintOK(recipient)) throw new Error('Invalid invite recipient');
    if (token !== undefined && (!Buffer.isBuffer(token) || token.length !== 16)) throw new Error('Invite token must be 16 bytes');
    if (minutes !== undefined && (!Number.isInteger(minutes) || minutes < 5 || minutes > 1440)) throw new Error('Invite minutes must be between 5 and 1440');
    if (minutes === undefined && (!Number.isFinite(hours) || hours < 1 || hours > 24 * 30)) throw new Error('Invite hours must be between 1 and 720');
    return this.issueInvite(minutes !== undefined ? minutes / 60 : hours, advertise, null, token, recipient, persistAdvertise);
  }

  private issueInvite(hours: number, advertise: { host: string; port: number } | undefined, issuer: string | null, fixedToken?: Buffer, recipient?: string, persistAdvertise = true): Promise<CreatedInvite> {
    if (!Number.isFinite(hours) || hours < 5 / 60 || hours > 24 * 30) return Promise.reject(new Error('Invite hours must be between 1 and 720'));
    return this.mutate(async (config) => {
      if (config.disbandedBy) throw new Error('This group is permanently disbanded');
      if (issuer !== null) {
        this.requireMember(issuer, config);
        if (!config.memberInvites && config.owner !== issuer) throw new Error('Only the relay owner can create invites');
        if (recipient !== undefined && (!fingerprintOK(recipient) || config.owner !== issuer)) throw new Error('Only the group owner can invite by username');
      }
      if (issuer !== null && recipient !== undefined && recipient !== config.owner && config.trusted.some((member) => member.fingerprint === recipient)) {
        throw new Error('This friend is already in this hosting group');
      }
      const endpoint = advertise ?? config.advertise ?? this.endpoint;
      if (!validAdvertise(endpoint)) throw new Error('Invite needs a reachable advertised relay address and port (not a wildcard bind address)');
      // Only automatically chosen routes get a second address: a deliberate route (public ingress, proxy) is exact.
      const inferred = advertise === undefined && (config.advertise === undefined || (config as RelayNodeConfig).advertiseSource === 'inferred');
      const alternateHost = inferred ? (this.alternateHosts?.() ?? []).find(candidate => candidate !== endpoint.host && validAdvertise({ host: candidate, port: endpoint.port })) : undefined;
      const token = fixedToken ? Buffer.from(fixedToken) : randomBytes(16);
      const expiresAt = Math.floor(Date.now() / 1000 + hours * 3600) * 1000;
      const code = encodeInvite({ relayFingerprint: this.identity.fingerprint, host: endpoint.host, port: endpoint.port, token, expiresAt: expiresAt / 1000, relayName: config.name ?? this.defaultName, ...(alternateHost ? { alternateHost } : {}) });
      if (advertise && persistAdvertise) {
        config.advertise = { ...advertise };
        config.advertiseSource = 'explicit';
      }
      const files = await readdir(this.invites);
      for (const file of files.filter((file) => /^[a-f0-9]{64}\.json$/.test(file))) {
        const record = await this.readInvite(file);
        if (record && record.expiresAt <= Date.now()) await rm(path.join(this.invites, file), { force: true });
      }
      if ((await readdir(this.invites)).filter((file) => /^[a-f0-9]{64}\.json$/.test(file)).length >= 100) throw new Error('Too many pending relay invites');
      await durableJSON(path.join(this.invites, this.tokenHash(token) + '.json'), { version: 1, expiresAt, issuer, ...(recipient ? { recipient } : {}) } satisfies PendingInvite);
      this.invalidateInviteCache();
      return { code, expiresAt };
    });
  }

  private tokenHash(token: Buffer): string { return createHash('sha256').update(token).digest('hex'); }

  private async removeInvites(matches: (record: PendingInvite) => boolean): Promise<void> {
    for (const file of (await readdir(this.invites)).filter((file) => /^[a-f0-9]{64}\.json$/.test(file))) {
      const record = await this.readInvite(file);
      if (record && matches(record)) await rm(path.join(this.invites, file), { force: true });
    }
    await syncDirectory(this.invites);
    this.invalidateInviteCache();
  }

  private async readInvite(file: string): Promise<PendingInvite | null> {
    let record: PendingInvite;
    try { record = JSON.parse(await readFile(path.join(this.invites, file), 'utf8')) as PendingInvite; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    if (record?.version !== 1 || !Number.isSafeInteger(record.expiresAt) || (record.issuer !== null && !fingerprintOK(record.issuer)) || (record.recipient !== undefined && !fingerprintOK(record.recipient))) throw new Error('Invalid pending invite record');
    return record;
  }

  /**
   * Single-scan, directory-stat-cached admission check for untrusted invite handshakes.
   * Grants a bounded bootstrap socket when either a live invite exists OR an expired/revoked invite record is within
   * its 7-day grace window (so redeemInvite can return the exact refusal message), without keeping admission open
   * forever or double-scanning invites/ on every untrusted TLS connection.
   */
  private async hasInviteAdmission(): Promise<boolean> {
    const now = Date.now();
    let info;
    try { info = await stat(this.invites, { bigint: true }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.inviteCache = { dirKey: 'ENOENT', configKey: this.configStatKey, hasLiveInvite: false, hasRecentTombstone: false, validUntil: Infinity };
        return false;
      }
      throw error;
    }
    const entries = await readdir(this.invites);
    const inviteFiles = entries.filter((file) => /^[a-f0-9]{64}\.json$/.test(file));
    const dirKey = `${info.ino}:${info.mtimeNs}:${info.ctimeNs}:${inviteFiles.length}`;
    if (inviteFiles.length === 0) {
      this.inviteCache = { dirKey, configKey: this.configStatKey, hasLiveInvite: false, hasRecentTombstone: false, validUntil: Infinity };
      return false;
    }
    if (this.inviteCache && this.inviteCache.dirKey === dirKey && this.inviteCache.configKey === this.configStatKey && now < this.inviteCache.validUntil) {
      return this.inviteCache.hasLiveInvite || this.inviteCache.hasRecentTombstone;
    }
    let hasLiveInvite = false;
    let hasRecentTombstone = false;
    let validUntil = Infinity;
    for (const file of inviteFiles) {
      const record = await this.readInvite(file).catch(() => null);
      if (!record) continue;
      const graceEnd = record.expiresAt + INVITE_TOMBSTONE_GRACE_MS;
      if (now >= graceEnd) continue;
      const issuerAllowed = record.issuer === null ||
        ((this.config.memberInvites || this.config.owner === record.issuer) && this.config.trusted.some((entry) => entry.fingerprint === record.issuer));
      if (record.expiresAt > now && issuerAllowed) {
        hasLiveInvite = true;
        if (record.expiresAt < validUntil) validUntil = record.expiresAt;
      } else {
        hasRecentTombstone = true;
      }
      if (graceEnd < validUntil) validUntil = graceEnd;
    }
    this.inviteCache = { dirKey, configKey: this.configStatKey, hasLiveInvite, hasRecentTombstone, validUntil };
    return hasLiveInvite || hasRecentTombstone;
  }

  private async redeemInvite(token: unknown, name: unknown, source: string): Promise<void> {
    const memberName = friendName(name);
    if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) throw new Error('Invite is not valid');
    if (source === this.identity.fingerprint) throw new Error('Cannot join your own relay');
    const hash = this.tokenHash(Buffer.from(token, 'hex'));
    await this.mutate(async (config) => {
      if (config.disbandedBy) throw new Error('Invite has been revoked: group disbanded');
      const receipt = config.redeemed?.[hash];
      if (receipt) {
        if (receipt.expiresAt <= Date.now()) throw new Error('Invite has expired');
        if (receipt.fingerprint !== source) throw new Error('Invite already used');
        this.requireMember(source, config);
        return;
      }
      const record = await this.readInvite(hash + '.json');
      if (!record) throw new Error('Invite already used or not valid');
      if (record.expiresAt <= Date.now()) throw new Error('Invite has expired');
      if (record.recipient && record.recipient !== source) throw new Error('Only the intended friend can accept this invitation');
      if (record.issuer !== null && ((!config.memberInvites && config.owner !== record.issuer) || !config.trusted.some((entry) => entry.fingerprint === record.issuer))) throw new Error('Invite has been revoked');
      if (config.trusted.length >= 200 && !config.trusted.some((entry) => entry.fingerprint === source)) throw new Error('Relay friend limit reached');
      config.trusted = [...config.trusted.filter((host) => host.fingerprint !== source), { name: memberName, fingerprint: source }];
      config.leftMembers = (config.leftMembers ?? []).filter(id => id !== source);
      config.redeemed = { ...config.redeemed, [hash]: { fingerprint: source, expiresAt: record.expiresAt } };
    });
    // Receipt + membership were committed atomically before deletion; a crash here is still single-use.
    await rm(path.join(this.invites, hash + '.json'), { force: true });
    await syncDirectory(this.invites);
    this.invalidateInviteCache();
  }

  /** Loopback by default. Binding a LAN address is an explicit choice of the person running the relay. */
  async listen({ host = '127.0.0.1', port = 0, advertise, advertiseHost, alternateHosts, maxConnections = 256, maxHandshakes = 32 }: { host?: string; port?: number; advertise?: { host: string; port: number }; advertiseHost?: string; alternateHosts?: () => string[]; maxConnections?: number; maxHandshakes?: number } = {}): Promise<void> {
    if (this.listener) throw new Error('Relay is already listening');
    this.closed = false;
    if (alternateHosts !== undefined && typeof alternateHosts !== 'function') throw new Error('Invalid alternate relay routes');
    this.alternateHosts = alternateHosts;
    if (advertise !== undefined && !validAdvertise(advertise)) throw new Error('Invalid advertised relay address');
    if (advertiseHost !== undefined && !validAdvertise({ host: advertiseHost, port: 1 })) throw new Error('Invalid fallback relay address');
    this.listener = await listenPeer(this.identity, [],
      (socket, source) => { void this.handle(socket, source); }, { host, port, maxConnections, maxHandshakes, authorizeCertificate: async (source) => {
        await this.reload();
        if (this.config.disbandedBy) return this.config.disbandedBy === source || this.config.disbandNotice?.recipients.includes(source) ? 'trusted' : false;
        if (this.config.trusted.some((entry) => entry.fingerprint === source) || this.config.leftMembers?.includes(source)) return 'trusted';
        // Retained unexpired receipts allow a bounded bootstrap socket to return an
        // explicit used-token refusal. This never grants membership: handle() still
        // restricts bootstrap sockets to join, and redeemInvite binds receipt reuse
        // to the original certificate. Expired receipts do not reopen admission.
        const hasReceipt = Object.values(this.config.redeemed ?? {}).some(receipt => receipt.expiresAt > Date.now());
        return hasReceipt || await this.hasInviteAdmission() ? 'invite' : false;
      } });
    try {
      await this.mutate(async (config) => {
        if (advertise) { config.advertise = { ...advertise }; config.advertiseSource = 'explicit'; }
        // Only inferred endpoints follow the bind port; never rewrite deliberate public/proxy routes.
        else if (config.advertise && (config.advertiseSource === 'explicit' ||
          (config.advertiseSource === undefined && config.advertise.host !== 'localhost' && !/^127\./.test(config.advertise.host)))) { /* keep configured route */ }
        else if (advertiseHost) {
          config.advertise = { host: advertiseHost, port: this.listener!.port };
          config.advertiseSource = 'inferred';
        } else if (validAdvertise(this.endpoint)) {
          config.advertise = this.endpoint;
          config.advertiseSource = 'inferred';
        } else {
          delete config.advertise; // Never retain a stale inferred endpoint behind a wildcard bind.
          delete config.advertiseSource;
        }
      });
    } catch (error) { await this.close(); throw error; }
  }

  /** Resolves once every queued park/claim has finished (its post-acknowledgment ledger update included). */
  async settled(): Promise<void> { await this.queue; }

  async custody(): Promise<RelayCustody | null> {
    let state;
    try { state = await this.ledger().status(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    if (state.state === 'hosting' || state.state === 'uncertain') throw new Error(`Relay ledger is in an impossible state (${state.state})`);
    return { owner: state.owner, state: state.state, generation: state.generation, snapshotId: state.snapshotId,
      pendingTarget: state.state === 'offered' ? state.offer!.target : null };
  }

  private nameOf(fingerprint: string | null): string | null {
    if (fingerprint === null) return null;
    if (fingerprint === this.identity.fingerprint) return 'the relay';
    return this.config.trusted.find((host) => host.fingerprint === fingerprint)?.name ?? 'an untrusted device';
  }

  /** Incremental length-prefixed (4-byte BE, 1..4096) frame reader for the retained host telemetry socket. */
  private attachHostEndpointParser(session: HostSession, owner: string): void {
    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    session.socket.on('data', (chunk: Buffer) => {
      if (session.socket.destroyed) return;
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      if (buffer.length > 65536) { session.socket.destroy(); return; }
      let offset = 0;
      while (buffer.length - offset >= 4) {
        const length = buffer.readUInt32BE(offset);
        if (length < 1 || length > 4096) { session.socket.destroy(); return; }
        if (buffer.length - offset < 4 + length) break;
        this.acceptHostFrame(session, owner, buffer.subarray(offset + 4, offset + 4 + length));
        offset += 4 + length;
      }
      if (offset > 0) buffer = buffer.subarray(offset);
    });
  }

  /** Accepts ONLY the exact host-endpoint, host-stats, host-console and host-pong frames from the authenticated holder; anything else is ignored. */
  private acceptHostFrame(session: HostSession, who: string, body: Buffer): void {
    let frame: unknown;
    try { frame = JSON.parse(utf8FatalDecoder.decode(body)); }
    catch { this.log(`Relay ${who}: ignored malformed join-address frame.`); return; }
    session.lastActivityMono = performance.now();
    const record = frame as Record<string, unknown>;
    if (record && typeof frame === 'object' && !Array.isArray(frame) && record.type === 'host-pong') {
      if (Object.keys(record).join(',') === 'type') session.pongSupported = true;
      return;
    }
    if (record && typeof frame === 'object' && !Array.isArray(frame) && record.type === 'host-stats') {
      // An older host's seven numbers. Numbers only, exact keys; a bad sample is dropped quietly (it is sent every
      // second or so while viewed). What it does not send (server CPU, -Xmx, TPS, MSPT) is unknown, never zero.
      if (Object.keys(record).sort().join(',') !== 'stats,type' || !validHostStats(record.stats)) return;
      session.stats = liveFromLegacy(record.stats);
      session.statsAt = Date.now();
      return;
    }
    if (record && typeof frame === 'object' && !Array.isArray(frame) && record.type === 'host-stats-2') {
      // The compact positional frame (LIVE_STATS_KEYS order); exact keys and every number checked.
      const stats = Object.keys(record).sort().join(',') === 's,type' ? decodeLiveStats(record.s) : null;
      if (!stats) return;
      session.stats = stats;
      session.statsAt = Date.now();
      return;
    }
    if (record && typeof frame === 'object' && !Array.isArray(frame) && record.type === 'host-console-ready') {
      if (Object.keys(record).join(',') !== 'type') return;
      session.consoleReady = true;
      this.wakeConsoleWaiters(session);
      return;
    }
    if (record && typeof frame === 'object' && !Array.isArray(frame) && record.type === 'host-console') {
      if (Object.keys(record).sort().join(',') !== 'backlog,lines,type' || typeof record.backlog !== 'boolean' || !Array.isArray(record.lines) || record.lines.length > 64) return;
      session.consoleReady = true;
      if (!record.backlog || session.consoleLines.length === 0) {
        for (const item of record.lines) {
          if (typeof item !== 'string') continue;
          const text = sanitizeConsoleLine(item);
          session.consoleLines.push({ seq: ++session.consoleSeq, text });
        }
        if (session.consoleLines.length > HOST_CONSOLE_RING_MAX) {
          session.consoleLines.splice(0, session.consoleLines.length - HOST_CONSOLE_RING_MAX);
        }
      }
      this.wakeConsoleWaiters(session);
      return;
    }
    if (record && typeof frame === 'object' && !Array.isArray(frame) && record.type === 'host-console-command-result') {
      if (typeof record.id !== 'string' || typeof record.ok !== 'boolean') return;
      const pending = session.pendingCommands.get(record.id);
      if (!pending) return;
      session.pendingCommands.delete(record.id);
      clearTimeout(pending.timer);
      pending.resolve({
        ok: record.ok,
        ...(typeof record.error === 'string' ? { error: record.error.slice(0, 300) } : {}),
        ...(typeof record.attributed === 'string' ? { attributed: sanitizeConsoleLine(record.attributed) } : {}),
      });
      return;
    }
    if (!record || typeof frame !== 'object' || Array.isArray(frame) ||
        Object.keys(record).sort().join(',') !== 'address,type,verifiedAt' || record.type !== 'host-endpoint') {
      this.log(`Relay ${who}: ignored malformed join-address frame.`); return;
    }
    if (record.address === null && record.verifiedAt === null) { session.endpoint = null; return; }
    if (!validHostEndpoint(record)) { this.log(`Relay ${who}: ignored malformed join-address frame.`); return; }
    session.endpoint = { address: record.address, verifiedAt: record.verifiedAt };
  }

  private wakeConsoleWaiters(session: HostSession): void {
    for (const wake of [...session.consoleWaiters]) {
      session.consoleWaiters.delete(wake);
      try { wake(); } catch { /* ignore */ }
    }
  }

  /** Wait briefly for the host to announce console support or push initial backlog lines. */
  private waitForConsole(session: HostSession, timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); session.consoleWaiters.delete(done); resolve(); };
      const timer = setTimeout(done, timeoutMs);
      timer.unref?.();
      session.consoleWaiters.add(done);
    });
  }

  /** Tell the host someone is viewing its console: 25-byte frame, safe to ignore on older 0.9.3 hosts. */
  private signalConsoleWanted(session: HostSession): void {
    const now = Date.now();
    const minGap = session.consoleReady ? HOST_CONSOLE_SIGNAL_MS : 1000;
    if (now - session.consoleSignalAt < minGap) return;
    session.consoleSignalAt = now;
    void writeFrame(session.socket, { type: 'console-wanted' }).catch(() => {});
  }

  /** Test-only helper: simulate a transient network drop on retained host sessions without stopping Minecraft. */
  dropHostSessionsForTest(): void {
    for (const session of this.hostSessions.values()) session.socket.destroy();
  }

  /** The live host session that matches the current custody exactly, as `status` reports it; otherwise null. */
  private currentHostSession(custody: RelayCustody | null): { session: HostSession } | null {
    if (!custody || custody.state !== 'transferred') return null;
    const session = this.hostSessions.get(custody.owner);
    if (!session || session.socket.destroyed || session.generation !== custody.generation || session.snapshotId !== custody.snapshotId) return null;
    if (!this.config.trusted.some(member => member.fingerprint === custody.owner)) return null;
    return { session };
  }

  /** Tell the host someone is viewing its stats: at most one small signal per session per HOST_STATS_SIGNAL_MS. */
  private signalStatsWanted(current: { session: HostSession }): void {
    const session = current.session, now = Date.now();
    if (now - session.signalAt < HOST_STATS_SIGNAL_MS) return;
    session.signalAt = now;
    // Older hosts act on the first and ignore the second; newer ones learn they may send the compact frame.
    void writeFrame(session.socket, { type: 'stats-wanted' }).then(() => writeFrame(session.socket, { type: 'stats-wanted-2' })).catch(() => {});
  }


  // ---------------------------------------------------------------- keep this group online

  /** Called once by the app on this PC after a move commits and the new PC confirmed it: stop serving the group. */
  onMovedAway?: () => Promise<void> | void;
  /** Mode B on this PC: stop the world this PC is hosting and hand it back, because a member pressed Start. */
  onYield?: () => Promise<void>;

  /** What every member sees: who keeps this group online and how, and any pending request. */
  private keepOnlineAddr: { address: string | null; phase: 'online' | 'setup' | 'needs-setup' | 'error'; detail: string | null } | null = null;

  /** Updated locally by KeepOnlineService so every group member sees the real address and live status. */
  setKeepOnlineAddress(next: { address: string | null; phase: 'online' | 'setup' | 'needs-setup' | 'error'; detail: string | null } | null): void {
    this.keepOnlineAddr = next ? { ...next } : null;
  }

  private alwaysOnView(source: string) {
    const on = this.config.alwaysOn, ask = liveKeepOnlineRequest(this.config.keepOnline);
    const addr = on ? this.keepOnlineAddr : null;
    return { type: 'relay-always-on',
      alwaysOn: on ? { mode: on.mode, device: on.device, deviceName: this.nameOf(on.device) ?? 'a PC that left', since: on.since, migrated: on.migrated === true,
        ...(addr ? { address: addr.address, addressPhase: addr.phase, addressDetail: addr.detail } : {}) } : null,
      request: ask ? { device: ask.device, deviceName: this.nameOf(ask.device) ?? 'a PC that left', mode: ask.mode, approved: ask.approved, at: ask.at } : null,
      moving: Boolean(this.config.moving), youKeepItOnline: on?.device === source, youOwn: this.config.owner === source,
      ownerName: this.config.owner ? friendName(this.nameOf(this.config.owner) ?? '', 100) || null : null };
  }

  /** The asking PC turned its switch off before the owner answered: its request goes away. */
  private async withdrawKeepOnline(source: string): Promise<void> {
    await this.mutate(async config => {
      this.requireMember(source, config);
      if (config.moving?.to === source) throw new Error('This group is moving to this PC already; try again in a minute');
      if (config.keepOnline?.device === source) delete config.keepOnline;
    });
  }

  /**
   * The group's one shared address with its playit key, readable only on the PC that runs the group (local, never a
   * network request): null when the group has none, 'unreadable' when this PC can't decrypt the key (a group that moved
   * here from a PC with another key store before the key moved with it).
   */
  sharedAddressCredential(): { record: SharedAddressRecord; key: string } | 'unreadable' | null {
    const shared = this.config.sharedAddress;
    if (!shared) return null;
    if (!this.vault) return 'unreadable';
    try {
      const key = this.vault.decrypt(Buffer.from(shared.keyEncrypted, 'base64'));
      if (typeof key !== 'string' || !/^[a-fA-F0-9]{32,256}$/.test(key)) return 'unreadable';
      return { record: validateSharedAddressRecord({ version: 1, agentId: shared.agentId, tunnelId: shared.tunnelId, tunnelName: shared.tunnelName, address: shared.address, port: shared.port }), key };
    } catch { return 'unreadable'; }
  }

  /**
   * The group's address was deleted on playit.gg (its agent or tunnel), as confirmed by the address check on this PC
   * (the PC that holds the group's key). Members read it with the address, so every PC says it needs setting up
   * again; the owner saving a new address clears it. Kept in memory only: the check confirms it again after a restart.
   */
  private sharedAddressGoneTunnel: string | null = null;
  markSharedAddressGone(gone: boolean): void {
    this.sharedAddressGoneTunnel = gone ? this.config.sharedAddress?.tunnelId ?? null : null;
  }
  get sharedAddressGone(): boolean {
    return Boolean(this.sharedAddressGoneTunnel && this.sharedAddressGoneTunnel === this.config.sharedAddress?.tunnelId);
  }

  /** Local only (the app on this PC, never a network request): turn the setting on/off for `device`, the app on this PC. */
  async setAlwaysOn(device: string, mode: AlwaysOnMode | null, options: { migrated?: boolean } = {}): Promise<void> {
    if (mode !== null && !alwaysOnModeOK(mode)) throw new Error('Unknown always-on mode');
    await this.mutate(async config => {
      if (config.moving || config.movedTo) throw new Error('This group is moving to another PC; try again in a minute');
      this.requireMember(device, config);
      if (mode === null) delete config.alwaysOn;
      else config.alwaysOn = { mode, device, since: config.alwaysOn?.device === device ? config.alwaysOn.since : Date.now(), ...(options.migrated ? { migrated: true as const } : {}) };
      config.alwaysOnDecided = true;
      if (config.keepOnline?.device === device) delete config.keepOnline;
    });
    await this.game?.validate();
  }

  /** A member's PC asks to keep this group online. The owner's own request is approved at once. */
  private async requestKeepOnline(source: string, mode: unknown): Promise<void> {
    if (!alwaysOnModeOK(mode)) throw new Error('Unknown always-on mode');
    await this.mutate(async config => {
      this.requireMember(source, config);
      const approved = config.owner === source || (config.keepOnline?.device === source && config.keepOnline.approved);
      config.keepOnline = { device: source, mode, at: Date.now(), approved };
    });
  }

  private async approveKeepOnline(source: string, device: unknown, allow: unknown): Promise<void> {
    if (!fingerprintOK(device) || typeof allow !== 'boolean') throw new Error('Invalid request');
    await this.mutate(async config => {
      this.requireMember(source, config);
      if (config.owner !== source) throw new Error('Only the group owner can choose which PC keeps the group online');
      const ask = liveKeepOnlineRequest(config.keepOnline);
      if (ask?.device !== device) throw new Error('That PC is not asking to keep this group online any more');
      if (allow) config.keepOnline = { ...ask, approved: true };
      else delete config.keepOnline;
    });
  }

  /** Owner-only remote Turn off: stop keeping this group online on this PC and clear any pending request. */
  private async disableKeepOnline(source: string): Promise<void> {
    await this.mutate(async config => {
      if (config.moving || config.movedTo) throw new Error('This group is moving to another PC; try again in a minute');
      this.requireMember(source, config);
      if (config.owner !== source) throw new Error('Only the group owner can turn Keep this group online off from another PC');
      delete config.alwaysOn;
      delete config.keepOnline;
      config.alwaysOnDecided = true;
    });
    this.setKeepOnlineAddress(null);
    await this.game?.validate();
    await this.onAlwaysOnChanged?.();
  }

  /** Mode B: a member pressed Start while this PC runs the world because nobody else was hosting. */
  private async yieldFor(source: string): Promise<void> {
    const on = this.config.alwaysOn;
    if (!on || on.mode !== 'server') throw new Error('This group’s always-on PC is not running the world for the group');
    if (on.device === source) throw new Error('This PC keeps the group online itself');
    const custody = await this.custody();
    if (!custody || custody.state !== 'transferred' || custody.owner !== on.device) return; // Nothing to hand over.
    if (!this.onYield) throw new Error('Seed Hosting isn’t open on the always-on PC, so it can’t hand the world over right now');
    this.log(`${this.nameOf(source) ?? 'A member'} pressed Start: the always-on PC stops the world and hands it over.`);
    await Promise.race([this.onYield(), new Promise((_, reject) => setTimeout(() => reject(new Error('The always-on PC couldn’t hand the world over in time; try again')), 90_000).unref())]);
  }

  /** Operations that change custody or membership wait while the authority moves, and stop for good once it moved. */
  private refuseWhileMoving(op: string, source: string): void {
    const moved = this.config.movedTo, moving = this.config.moving;
    if (moved) {
      if ((op === 'home-move-status' || op === 'home-move-done') && source === moved.device) return;
      throw new Error(`This group now runs on ${this.nameOf(moved.device) ?? 'another member'}’s PC. Seed Hosting reconnects to it by itself; try again in a minute.`);
    }
    if (this.isMovingActive(moving) && !['status', 'friends', 'always-on-status', 'leave-status', 'disband-status', 'gateway-status', 'host-stats', 'host-stats-2', 'host-console', 'shared-address', 'recovery-status', 'home-move-status'].includes(op)) {
      throw new Error(`This group is moving to ${this.nameOf(moving!.to) ?? 'another member'}’s PC; try again in a minute.`);
    }
  }

  /** The PC that asked (and was allowed) to keep the group online takes over this authority: see docs/always-on.md. */
  private async serveHomeMove(socket: TLSSocket, source: string): Promise<void> {
    const id = randomUUID();
    await this.enqueue(async () => {
      if (this.closed || socket.destroyed) return;
      const custody = await withRelayLock(this.root, async () => {
        // A request read before close() can reach this point only after the relay reopened (its socket was destroyed
        // by close()). Starting the move then would mark the group as moving for a copy that can never be sent.
        if (this.closed || socket.destroyed) throw new Error('The connection closed before the move began; nothing changed');
        await this.reload();
        // A retry by the same PC replaces its own unconfirmed attempt.
        if (this.config.moving?.to === source) delete this.config.moving;
        this.requireMember(source);
        const ask = this.config.keepOnline;
        if (!ask || ask.device !== source || !ask.approved) throw new Error('The group owner hasn’t allowed this PC to keep the group online');
        const observation = await this.hostObservation();
        if (observation && ['starting', 'hosting'].includes(observation.state)) throw new Error('Someone is starting or hosting the world. Try again when they stop.');
        const held = await this.ledger().statusOrNull();
        if (held && (held.state !== 'owned' || held.offer)) throw new Error(`The world is with ${this.nameOf(held.offer?.target ?? held.owner) ?? 'another PC'} right now. Try again when it’s back with the group.`);
        if ([...this.hostSessions.keys()].some(fp => this.hasLiveTrustedHostSession(fp))) throw new Error('Someone is hosting the world. Try again when they stop.');
        this.config.moving = { to: source, id, at: Date.now() };
        this.activeHomeMoveId = id;
        this.configStatKey = undefined;
        await durableJSON(path.join(this.root, 'relay.json'), this.config);
        await this.cacheConfigStat();
        if (held) this.pinSnapshot(held.snapshotId);
        return held ?? null;
      });
      await this.game?.validate();
      let sent = false;
      try {
        await this.flushContacts().catch(() => undefined);
        // Small group files first (names, sizes and hashes, then their bytes in bounded frames), then the world itself
        // through the ordinary verified snapshot transfer.
        const files: Array<{ name: string; data: Buffer }> = [];
        const add = async (name: string) => { try { files.push({ name, data: await readFile(path.join(this.root, name)) }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } };
        for (const name of ['contacts.json', 'host-observation.json']) await add(name);
        for (const name of (await readdir(this.invites).catch(() => [] as string[])).filter(name => /^[a-f0-9]{64}\.json$/.test(name))) await add(`invites/${name}`);
        if (custody) {
          const copy = path.join(this.root, `.move-${id}.sqlite`);
          try { await this.ledger().copyTo(copy); files.push({ name: 'ownership.sqlite', data: await readFile(copy) }); }
          finally { await rm(copy, { force: true }); }
        }
        const moved: RelayNodeConfig = { ...this.config, alwaysOn: { mode: this.config.keepOnline!.mode, device: source, since: Date.now() }, alwaysOnDecided: true };
        delete moved.moving; delete moved.keepOnline; delete moved.movedTo; delete moved.advertise; delete moved.advertiseSource;
        files.push({ name: 'relay.json', data: Buffer.from(JSON.stringify(moved)) });
        if (files.reduce((sum, file) => sum + file.data.length, 0) > 256 * 1024 ** 2) throw new Error('This group’s records are too large to move');
        // The group's address key is locked to this PC's key store: it travels in the clear inside the pinned group
        // channel (like the group's own key above) and the new PC locks it with its own key store.
        const shared = this.sharedAddressCredential();
        await writeFrame(socket, { type: 'relay-home', id, identity: { certPem: this.identity.certPem, keyPem: this.identity.keyPem, fingerprint: this.identity.fingerprint },
          files: files.map(file => ({ name: file.name, size: file.data.length, sha256: createHash('sha256').update(file.data).digest('hex') })), snapshotId: custody?.snapshotId ?? null,
          ...(shared && shared !== 'unreadable' ? { sharedAddressKey: shared.key } : {}) });
        for (const file of files) for (let at = 0; at < file.data.length; at += HOME_CHUNK_BYTES) {
          await writeFrame(socket, { type: 'relay-home-chunk', data: file.data.subarray(at, at + HOME_CHUNK_BYTES).toString('base64') }, 60_000);
        }
        if (custody) await sendSnapshot(socket, this.store, custody.snapshotId);
        // Large-world uploads may exceed MOVE_CONFIRM_MS: refresh the confirmation window right after transfer completes.
        await this.mutate(async config => {
          if (config.moving?.id === id) config.moving = { ...config.moving, at: Date.now() };
        });
        sent = true;
      } finally {
        if (custody) this.unpinSnapshot(custody.snapshotId);
        if (this.activeHomeMoveId === id) this.activeHomeMoveId = null;
        // Until the new PC confirms its copy (home-move-status), every member operation waits; a copy that never
        // arrives is cancelled here at once, and an unconfirmed one expires after MOVE_CONFIRM_MS.
        if (!sent) await this.mutate(async config => { if (config.moving?.id === id) delete config.moving; }).catch(() => undefined);
        await this.game?.validate();
      }
    }, socket);
  }

  /**
   * The new PC confirms it installed the copy (this commits the move: the single commit point), or asks again after a
   * lost reply; `done` tells this PC to stop serving the group now.
   */
  private async homeMoveStatus(source: string, id: unknown, done: boolean) {
    if (typeof id !== 'string') throw new Error('Invalid request');
    if (!done && this.config.moving?.to === source && this.config.moving.id === id) {
      await this.mutate(async config => {
        if (config.moving?.to !== source || config.moving.id !== id) throw new Error('The move was cancelled');
        // Members were free to change the world again after the wait expired: that copy is stale, never committed.
        if (!this.isMovingActive(config.moving)) { delete config.moving; return; }
        delete config.moving;
        config.movedTo = { device: source, id, at: Date.now(), done: false };
      });
      if (this.config.movedTo?.id === id) await this.audit('home-moved', source, { id });
      if (this.config.movedTo?.id === id) this.log(`This group now runs on ${this.nameOf(source) ?? 'another member'}’s PC.`);
      await this.game?.validate();
    }
    const moved = this.config.movedTo;
    if (moved && moved.device === source && moved.id === id) {
      if (done && !moved.done) {
        await this.mutate(async config => { if (config.movedTo?.id === id) config.movedTo = { ...config.movedTo, done: true }; });
        setImmediate(() => { void Promise.resolve(this.onMovedAway?.()).catch(() => undefined); });
      }
      return { type: 'relay-home-committed', id };
    }
    return { type: 'relay-home-cancelled', id };
  }

  /** True once this authority moved to another PC and that PC confirmed it: it must never serve the group again. */
  get movedAway(): boolean { return this.config.movedTo !== undefined; }
  /** The new PC confirmed the move: this PC must not even listen for the group any more. */
  get movedAwayDone(): boolean { return this.config.movedTo?.done === true; }
  get alwaysOn(): AlwaysOnSetting | undefined { return this.config.alwaysOn ? { ...this.config.alwaysOn } : undefined; }
  get keepOnlineRequest(): KeepOnlineRequest | undefined { const ask = liveKeepOnlineRequest(this.config.keepOnline); return ask ? { ...ask } : undefined; }
  /** The group owner's name, as the group knows it. */
  get ownerName(): string | null { return this.config.owner ? this.nameOf(this.config.owner) ?? null : null; }

  private async handle(socket: TLSSocket, source: string): Promise<void> {
    const who = this.nameOf(source)!;
    let retained = false;
    try {
      const request = await readInviteFrame(socket, 4096, REQUEST_TIMEOUT_MS) as Record<string, unknown>;
      if (!request || request.type !== 'relay' || request.version !== RELAY_PROTOCOL_VERSION || !['recover-checkout', 'recover-host', 'release-idle', 'withdraw-offer', 'recovery-status', 'status', 'park', 'claim', 'claim-v3', 'claim-v4', 'fetch', 'fetch-v3', 'fetch-v4', 'join', 'invite', 'friends', 'gateway-status', 'game-tunnel', 'public-status', 'public-enable', 'public-disable', 'remove-friend', 'invite-for', 'disband', 'disband-notice', 'disband-ack', 'disband-status', 'leave', 'leave-status', 'initial-publish', 'host-start', 'host-running', 'host-cancel', 'host-stopped', 'server-metadata', 'set-members-can-reset', 'shared-address', 'shared-address-set', 'shared-address-key', 'host-stats', 'host-stats-2', 'host-console', 'host-console-command', ...KEEP_ONLINE_OPS].includes(request.op as string) ||
          Object.keys(request).length !== (request.op === 'host-start' && request.tunnels === true ? 8 : ['host-start', 'host-running', 'host-cancel', 'host-stopped'].includes(request.op as string) ? 7 : request.op === 'join' || request.op === 'game-tunnel' || request.op === 'keep-online-approve' ? 5 : request.op === 'recover-checkout' || request.op === 'withdraw-offer' || request.op === 'remove-friend' || request.op === 'invite-for' || request.op === 'server-metadata' || request.op === 'set-members-can-reset' || request.op === 'shared-address-set' || request.op === 'keep-online-request' || request.op === 'home-move-status' || request.op === 'home-move-done' || request.op === 'host-console' || request.op === 'host-console-command' ? 4 : 3)) {
        throw new Error('Unsupported relay request; both ends must run the same SeedHost alpha');
      }
      await this.reload();
      this.refuseWhileMoving(request.op as string, source);
      if (request.op === 'join') {
        await this.redeemInvite(request.token, request.name, source);
        await writeInviteFrame(socket, { type: 'relay-joined', relayName: this.name });
        return;
      }
      // Bootstrap sockets stay bootstrap-only even after another connection joins the same certificate.
      if (!isVerifiedPeerSocket(socket)) throw new Error('Invite required; untrusted request refused');
      // Every authenticated request from a trusted device proves it is still alive. Recorded before any
      // operation-specific work so a long park also counts as contact.
      if (this.config.trusted.some((member) => member.fingerprint === source)) await this.touchDevice(source);
      if (request.op === 'disband-notice' || request.op === 'disband-ack') {
        const notice = this.config.disbandNotice;
        if (!this.config.disbandedBy || !notice?.recipients.includes(source)) throw new Error('No confirmed disband for this device');
        if (request.op === 'disband-ack') await this.mutate(async config => {
          if (config.disbandNotice) config.disbandNotice.recipients = config.disbandNotice.recipients.filter(id => id !== source);
        });
        await writeFrame(socket, { type: 'disband-receipt', owner: notice.owner, name: this.name, recipient: source });
        return;
      }
      if (this.config.disbandedBy && this.config.disbandedBy !== source) throw new Error('Invite required; untrusted device refused');
      if (request.op === 'disband-status') {
        if (this.config.disbandedBy !== source && this.config.owner !== source) throw new Error('Only the group owner can inspect disband status');
        await writeFrame(socket, { type: 'relay-disband-status', disbanded: this.config.disbandedBy === source, owner: source });
        return;
      }
      if (request.op === 'leave-status') {
        if (!this.config.leftMembers?.includes(source)) this.requireMember(source);
        await writeFrame(socket, { type: 'relay-leave-status', fingerprint: source, left: this.config.leftMembers?.includes(source) === true });
        return;
      }
      if (request.op === 'leave') {
        await this.leaveGroup(source);
        await writeFrame(socket, { type: 'relay-left', fingerprint: source });
        return;
      }
      if (request.op === 'home-move-status' || request.op === 'home-move-done') {
        await writeFrame(socket, await this.homeMoveStatus(source, request.id, request.op === 'home-move-done'));
        return;
      }
      this.requireMember(source);
      if (request.op === 'always-on-status') { await writeFrame(socket, this.alwaysOnView(source)); return; }
      if (request.op === 'keep-online-request') {
        await this.requestKeepOnline(source, request.mode);
        await writeFrame(socket, this.alwaysOnView(source));
        return;
      }
      if (request.op === 'keep-online-approve') {
        await this.approveKeepOnline(source, request.device, request.allow);
        await writeFrame(socket, this.alwaysOnView(source));
        return;
      }
      if (request.op === 'keep-online-withdraw') {
        await this.withdrawKeepOnline(source);
        await writeFrame(socket, this.alwaysOnView(source));
        return;
      }
      if (request.op === 'keep-online-disable') {
        await this.disableKeepOnline(source);
        await writeFrame(socket, this.alwaysOnView(source));
        return;
      }
      if (request.op === 'always-on-yield') {
        await this.yieldFor(source);
        await writeFrame(socket, { type: 'relay-yielded' });
        return;
      }
      if (request.op === 'home-move') {
        await this.serveHomeMove(socket, source);
        return;
      }
      if (request.op === 'recover-checkout') {
        await this.recoverCheckout(source, request.fingerprint as string);
        await writeFrame(socket, { type: 'relay-checkout-recovered', fingerprint: request.fingerprint });
        return;
      }
      if (request.op === 'recover-host') {
        const recovered = await this.recoverStuckHosting(source);
        await writeFrame(socket, { type: 'relay-host-recovered', generation: recovered.generation, silentForMs: recovered.silentForMs });
        return;
      }
      if (request.op === 'release-idle') {
        const released = await this.releaseIdleHolder(source);
        await writeFrame(socket, { type: 'relay-idle-release', ...released });
        return;
      }
      if (request.op === 'server-metadata') {
        await this.mutate(async config => {
          this.requireMember(source, config);
          if (!config.owner) throw new Error('Only a group with an appointed owner can set the server name');
          config.serverMetadata = validateServerMetadata(request.metadata, config.owner);
        });
        await writeFrame(socket, { type: 'relay-metadata-saved' });
        return;
      }
      if (request.op === 'set-members-can-reset') {
        if (typeof request.enabled !== 'boolean') throw new Error('Invalid world reset setting');
        await this.mutate(async config => {
          this.requireMember(source, config);
          if (config.owner !== source) throw new Error('Only the group owner can change who can reset the world');
          config.membersCanResetWorld = request.enabled as boolean;
        });
        await writeFrame(socket, { type: 'relay-members-can-reset', enabled: request.enabled });
        return;
      }
      if (request.op === 'withdraw-offer') {
        const result = await withRelayLock(this.root, async () => {
          await this.reload(); this.requireMember(source);
          const withdrawn = await this.ledger().withdrawIncoming(request.offer as import('./ownership.js').TransferOffer, source);
          this.ownershipCache = undefined;
          return withdrawn;
        });
        await writeFrame(socket, {type:'relay-withdrawal', offer:request.offer, ...result});
        return;
      }
      if (request.op === 'recovery-status') {
        const recovered = await withRelayLock(this.root, async () => {
          await this.reload(); this.requireMember(source);
          // A group that never stored a world has nothing to recover (and its missing ledger path is not the member's business).
          const custody = await this.ledger().statusOrNull();
          if (!custody) throw new Error('This group doesn’t store a world yet, so there is nothing to recover');
          if (custody.state !== 'transferred' || custody.owner !== source) throw new Error('Only the exact current holder can inspect recovery status');
          const observation = await this.hostObservation();
          if (observation && (observation.owner !== source || observation.generation !== custody.generation || observation.snapshotId !== custody.snapshotId || observation.lineage !== custody.lineage)) throw new Error('Recovery observation does not match exact custody');
          return { custody, observation };
        });
        await writeFrame(socket, { type: 'relay-recovery-status', ...recovered });
        return;
      }
      if (['host-start', 'host-running', 'host-cancel', 'host-stopped'].includes(request.op as string)) {
        // Serialized atomically by withRelayLock without stalling behind unrelated slow snapshot transfers.
        await withRelayLock(this.root, async () => {
          await this.reload(); this.requireMember(source);
          const custody = await this.ledger().status();
          if (custody.state !== 'transferred' || custody.owner !== source || custody.generation !== request.generation || custody.snapshotId !== request.snapshotId || custody.lineage !== request.lineage) throw new Error('Hosting refused: exact latest checked-out lineage is not held by this device');
          if (typeof request.reservation !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(request.reservation)) throw new Error('Invalid hosting reservation');
          const observation = await this.hostObservation();
          const exact = observation?.owner === source && observation.generation === custody.generation && observation.snapshotId === custody.snapshotId && observation.lineage === custody.lineage && observation.reservation === request.reservation;
          if (request.op === 'host-start') {
            // A PC that does not open tunnels to the group's address would host unseen: refuse it plainly instead.
            if (this.config.alwaysOn && request.tunnels !== true) throw new Error(`This group’s address is kept online by ${this.nameOf(this.config.alwaysOn.device) ?? 'another member'}’s PC, which needs Seed Hosting 0.9.0 or newer on every PC in the group. Update Seed Hosting (Settings → App → Updates), then press Start again.`);
            await this.requireNoPendingStart();
            if (observation?.state === 'hosting' && observation.owner === source && observation.generation === custody.generation) throw new Error('Hosting is unresolved; stop the previous process before starting again');
          } else {
            if (!exact) throw new Error('Hosting reservation mismatch; explicit recovery required');
            const allowed = request.op === 'host-running' ? ['starting', 'hosting'] : request.op === 'host-cancel' ? ['starting', 'cancelled'] : ['starting', 'hosting', 'stopped'];
            if (!allowed.includes(observation!.state)) throw new Error('Hosting reservation cannot be resolved from this state');
          }
          const state = request.op === 'host-start' ? 'starting' : request.op === 'host-running' ? 'hosting' : request.op === 'host-cancel' ? 'cancelled' : 'stopped';
          await durableJSON(path.join(this.root, 'host-observation.json'), { owner: source, generation: custody.generation, snapshotId: custody.snapshotId, lineage: custody.lineage, reservation: request.reservation, state });
        });
        if (request.op === 'host-running') {
          const previous = this.hostSessions.get(source);
          if (previous?.pingTimer) { clearInterval(previous.pingTimer); previous.pingTimer = undefined; }
          previous?.socket.destroy();
          try { if (typeof socket.setKeepAlive === 'function') socket.setKeepAlive(true, 15000); } catch { /* non-TCP stream */ }
          const gen = request.generation as number, snap = request.snapshotId as string;
          const sameRev = previous && previous.generation === gen && previous.snapshotId === snap;
          const preserved = !sameRev && this.lastConsoleState && this.lastConsoleState.owner === source && this.lastConsoleState.generation === gen && this.lastConsoleState.snapshotId === snap ? this.lastConsoleState : null;
          // A reconnecting session for the same revision keeps its "hosting since" time and console ring.
          const since = sameRev ? previous.since : Date.now();
          const session: HostSession = {
            socket, generation: gen, snapshotId: snap,
            sessionId: sameRev ? previous.sessionId : preserved ? preserved.sessionId : randomUUID(),
            endpoint: sameRev ? previous.endpoint : null,
            since, stats: sameRev ? previous.stats : null, statsAt: sameRev ? previous.statsAt : 0, signalAt: 0,
            consoleReady: false, consoleSignalAt: 0,
            consoleLines: sameRev ? previous.consoleLines : preserved ? preserved.consoleLines : [],
            consoleSeq: sameRev ? previous.consoleSeq : preserved ? preserved.consoleSeq : 0,
            consoleWaiters: new Set(), pendingCommands: new Map(),
            lastActivityMono: performance.now(), pongSupported: false,
          };
          this.hostSessions.set(source, session);
          const clear = () => {
            if (session.pingTimer) { clearInterval(session.pingTimer); session.pingTimer = undefined; }
            if (this.hostSessions.get(source) === session) {
              this.lastConsoleState = { owner: source, generation: session.generation, snapshotId: session.snapshotId, sessionId: session.sessionId, consoleLines: session.consoleLines, consoleSeq: session.consoleSeq };
              this.hostSessions.delete(source);
            }
            this.wakeConsoleWaiters(session);
            for (const [id, pending] of session.pendingCommands) {
              clearTimeout(pending.timer);
              session.pendingCommands.delete(id);
              pending.resolve({ ok: false, error: 'The host disconnected before confirming the command.' });
            }
          };
          socket.once('close', clear); socket.once('end', clear); socket.on('error', clear);
          // Incremental telemetry reader on the retained socket: idle sessions have no finite deadline, so the
          // request/readFrame loop (which validates a finite deadline <= 120 s) must never be used here.
          this.attachHostEndpointParser(session, source);
          const pingTimer = setInterval(() => {
            if (this.closed || session.socket.destroyed || this.hostSessions.get(source) !== session) {
              clearInterval(pingTimer);
              return;
            }
            if (session.pongSupported && performance.now() - session.lastActivityMono >= this.hostSessionSilenceMs) {
              session.socket.destroy();
              return;
            }
            // Small (20-byte) liveness frame compatible with older hosts (<=256B limit, unknown types ignored).
            void writeFrame(session.socket, { type: 'host-ping' }).catch(() => { session.socket.destroy(); });
          }, this.hostSessionPingMs);
          pingTimer.unref?.();
          session.pingTimer = pingTimer;
          retained = true;
        }
        await writeFrame(socket, { type: 'relay-host-accepted' });
        return;
      }
      if (request.op === 'initial-publish') {
        const owner = await withRelayLock(this.root, async () => {
          await this.reload(); this.requireMember(source);
          if (await this.custody()) return null;
          if (!this.config.owner || !this.publishStoppedInitial) throw new Error('The group owner’s Seed Hosting isn’t open on the always-on PC, so the world can’t be shared with the group for the first time yet. Ask the group owner to open Seed Hosting, then try again.');
          return this.config.owner;
        });
        // Never hold the relay queue/lock across the callback: it parks through this same TLS listener.
        if (owner) {
          if (!this.initialPublication) {
            const publication = this.publishStoppedInitial!(this.identity.fingerprint, owner);
            this.initialPublication = publication;
            void publication.finally(() => { if (this.initialPublication === publication) this.initialPublication = undefined; }).catch(() => {});
          }
          await this.initialPublication;
        }
        await withRelayLock(this.root, async () => {
          await this.reload(); this.requireMember(source);
          if (!(await this.custody())) throw new Error('No durable stopped revision was published');
        });
        await writeFrame(socket, { type: 'relay-initial-published' });
        return;
      }
      if (request.op === 'disband') {
        await this.disbandGroup(source);
        await writeFrame(socket, { type: 'relay-disbanded', owner: source });
        return;
      }
      if (request.op === 'shared-address' || request.op === 'shared-address-key' || request.op === 'shared-address-set') {
        await this.reload();
        this.requireMember(source);
        if (request.op === 'shared-address-set') {
          // The owner appoints the group's ONE address; only the ciphertext is kept, and nothing is advertised here.
          if (this.config.owner !== source) throw new Error('Only the group owner can set the group’s public address');
          if (!this.vault) throw new Error('This always-on PC cannot protect the group’s playit key; the shared address was not saved');
          const raw = (request.record ?? {}) as Record<string, unknown>;
          const record: SharedAddressRecord = validateSharedAddressRecord(raw);
          const key = raw.key;
          if (typeof key !== 'string' || !/^[a-fA-F0-9]{32,256}$/.test(key)) throw new Error('Invalid playit agent key');
          const keyEncrypted = this.vault.encrypt(key).toString('base64');
          await this.mutate(async config => {
            this.requireMember(source, config);
            if (config.owner !== source) throw new Error('Only the group owner can set the group’s public address');
            config.sharedAddress = { ...record, owner: source, keyEncrypted };
          });
          this.sharedAddressGoneTunnel = null;
          await writeFrame(socket, { type: 'relay-shared-address-saved' });
          return;
        }
        const shared = this.config.sharedAddress;
        const custody = await this.custody();
        // Hosting means a live session for exactly the current revision (the same rule as `status` and host stats).
        const hosting = Boolean(shared && this.currentHostSession(custody));
        if (request.op === 'shared-address') {
          // The group's canonical server name travels with it, so every member's page shows the owner's current name.
          // `gone`: its agent or tunnel was deleted on playit.gg; `owner`: who can set it up again (older apps ignore both).
          await writeFrame(socket, { type: 'relay-shared-address', configured: Boolean(shared), address: shared?.address ?? null, port: shared?.port ?? null, hosting, name: this.config.serverMetadata?.name ?? null,
            ...(shared && this.sharedAddressGone ? { gone: true } : {}), ...(this.config.owner ? { owner: this.config.owner } : {}) });
          return;
        }
        // The agent key itself: only the exact PC holding the hosting lease may ask for it, and only over the pinned
        // group channel. Serialized under withRelayLock so membership, custody, and host observation cannot race revocation.
        const sharedKey = await withRelayLock(this.root, async () => {
          await this.reload();
          this.requireMember(source);
          const lockedShared = this.config.sharedAddress;
          if (!lockedShared || !this.vault) throw new Error('This group has no shared public address yet');
          const lockedCustody = await this.ledger().statusOrNull();
          if (lockedCustody?.state !== 'transferred' || lockedCustody.owner !== source) throw new Error('Only the PC that holds the hosting lease can run the group’s public address');
          const observation = await this.hostObservation();
          if (observation && observation.owner !== source && ['starting', 'hosting'].includes(observation.state)) {
            throw new Error('Another hosting session is unresolved; cannot issue the group’s public address key');
          }
          const exactObservation = observation && observation.owner === source &&
            observation.generation === lockedCustody.generation &&
            observation.snapshotId === lockedCustody.snapshotId &&
            observation.lineage === lockedCustody.lineage;
          if (exactObservation && !['starting', 'hosting'].includes(observation.state) && this.config.owner !== source) {
            throw new Error('Only an active hosting session can run the group’s public address');
          }
          const key = this.vault.decrypt(Buffer.from(lockedShared.keyEncrypted, 'base64'));
          return {
            record: { version: 1, agentId: lockedShared.agentId, tunnelId: lockedShared.tunnelId, tunnelName: lockedShared.tunnelName, address: lockedShared.address, port: lockedShared.port },
            key,
          };
        });
        await writeFrame(socket, { type: 'relay-shared-key', ...sharedKey });
        return;
      }
      if (request.op === 'public-status' || request.op === 'public-enable' || request.op === 'public-disable') {
        const pa = this.publicAddress;
        if (!pa) { await writeFrame(socket, { type: 'relay-public', state: 'unsupported', address: null, detail: 'This always-on PC can’t make a public address. Update Seed Hosting on it.', approveUrl: null }); return; }
        // Serialize provider work with revocation. Recheck at admission, not just at TLS authentication.
        // Disband acknowledges only after already-admitted provider work has settled.
        const status = await this.enqueue(async () => {
          if (this.closed || socket.destroyed) return null;
          await this.reload();
          this.requireMember(source);
          if (request.op !== 'public-status' && !this.game) throw new Error('Turn on the player address on the always-on PC first');
          return request.op === 'public-enable' ? pa.enable() : request.op === 'public-disable' ? pa.disable() : pa.refresh();
        }, socket);
        if (!status || this.closed || socket.destroyed) return;
        if (request.op !== 'public-status') this.log(`Public address ${request.op === 'public-enable' ? 'turned on' : 'turned off'} by ${who}.`);
        await writeFrame(socket, { type: 'relay-public', ...status });
        return;
      }
      if (request.op === 'gateway-status') {
        await writeFrame(socket, { type: 'relay-gateway-status', ...(this.game ? await this.game.status() : { enabled: false, host: null, port: null, ready: false, detail: 'Player gateway is off' }) });
        return;
      }
      if (request.op === 'game-tunnel') {
        if (!this.game) throw new Error('Player gateway is off');
        await this.game.register(socket, source, request.generation, request.lineage);
        retained = true;
        return;
      }
      if (request.op === 'invite-for') {
        const invite = await this.issueInvite(USERNAME_INVITE_HOURS, undefined, source, undefined, request.fingerprint as string);
        await writeFrame(socket, { type: 'relay-invite', ...invite });
        return;
      }
      if (request.op === 'invite') {
        const invite = await this.issueInvite(24, undefined, source);
        await writeFrame(socket, { type: 'relay-invite', ...invite });
        return;
      }
      if (request.op === 'remove-friend') {
        await this.removeFriend(source, request.fingerprint as string);
        await writeFrame(socket, { type: 'relay-removed', fingerprint: request.fingerprint });
        return;
      }
      if (request.op === 'friends') {
        const custody = await this.custody();
        await writeFrame(socket, { type: 'relay-friends', canManage: this.config.owner === source, owner: this.config.owner ?? null, members: this.config.trusted.map((member) => ({ ...member, you: member.fingerprint === source })),
          custody: !custody ? 'unknown' : custody.state === 'owned' ? 'parked' : custody.state === 'offered' ? 'pending' : 'held',
          holder: custody?.state === 'transferred' ? this.nameOf(custody.owner) : null,
          ...(this.config.membersCanResetWorld === true ? { membersCanResetWorld: true } : {}),
          ...(this.config.serverMetadata ? { serverMetadata: this.config.serverMetadata } : {}) });
        return;
      }
      if (request.op === 'host-stats' || request.op === 'host-stats-2') {
        const live = request.op === 'host-stats-2';
        if (live) {
          // Viewers refresh about once a second; one member asking much faster than that is refused, not served.
          const now = Date.now(), last = this.statsAsks.get(source) ?? 0;
          if (now - last < HOST_STATS_MIN_ASK_MS && now >= last) throw new Error('Asking for live stats too often; wait a moment.');
          this.statsAsks.set(source, now);
          if (this.statsAsks.size > 256) this.statsAsks.clear();
        }
        await this.reload(); this.requireMember(source);
        const custody = await this.custody();
        const current = this.currentHostSession(custody);
        if (current) this.signalStatsWanted(current);
        const now = Date.now(), type = live ? 'relay-host-stats-2' : 'relay-host-stats';
        const stats = current?.session.stats ? (live ? { ...current.session.stats } : legacyHostStats(current.session.stats)) : null;
        await writeFrame(socket, current && custody ? {
          type, hosting: true, holder: custody.owner, holderName: this.nameOf(custody.owner), hostingForMs: Math.max(0, now - current.session.since),
          endpoint: current.session.endpoint ? { ...current.session.endpoint } : null, stats, statsAgeMs: stats ? Math.max(0, now - current.session.statsAt) : null,
        } : { type, hosting: null, holder: null, holderName: null, hostingForMs: null, endpoint: null, stats: null, statsAgeMs: null });
        return;
      }
      if (request.op === 'host-console') {
        const after = request.after;
        if (!Number.isSafeInteger(after) || (after as number) < 0) throw new Error('Invalid console cursor');
        const now = Date.now(), last = this.consoleAsks.get(source) ?? 0;
        if (now - last < HOST_CONSOLE_MIN_ASK_MS && now >= last) throw new Error('Asking for live console too often; wait a moment.');
        this.consoleAsks.set(source, now);
        if (this.consoleAsks.size > 256) this.consoleAsks.clear();
        await this.reload(); this.requireMember(source);
        const custody = await this.custody();
        const current = this.currentHostSession(custody);
        if (!current || !custody) {
          await writeFrame(socket, { type: 'relay-host-console', hosting: false, supported: true, holder: null, holderName: null, sessionId: null, cursor: 0, reset: false, lines: [] });
          return;
        }
        const session = current.session;
        this.signalConsoleWanted(session);
        if (!session.consoleReady || ((after as number) === 0 && session.consoleLines.length === 0)) {
          await this.waitForConsole(session, 350);
          // Give the host a brief beat to push its initial backlog right after announcing readiness.
          if (session.consoleReady && (after as number) === 0 && session.consoleLines.length === 0) {
            await this.waitForConsole(session, 150);
          }
        }
        const cursor = session.consoleSeq;
        const oldest = session.consoleLines.length ? session.consoleLines[0]!.seq : cursor + 1;
        const reset = (after as number) > 0 && ((after as number) > cursor || (after as number) < oldest - 1);
        let lines = (after as number) === 0 || reset ? session.consoleLines.slice() : session.consoleLines.filter((entry) => entry.seq > (after as number));
        // Budget exact UTF-8 JSON bytes so multi-byte / escaped lines can never overflow the 256 KiB client frame limit.
        const envelope = {
          type: 'relay-host-console', hosting: true, supported: session.consoleReady,
          holder: custody.owner, holderName: this.nameOf(custody.owner), sessionId: session.sessionId,
          cursor, reset, lines: [] as ConsoleLineEntry[],
        };
        let totalBytes = Buffer.byteLength(JSON.stringify(envelope), 'utf8');
        const maxFrameBytes = 240_000;
        let start = lines.length;
        while (start > 0) {
          const entry = lines[start - 1]!;
          const entryBytes = Buffer.byteLength(JSON.stringify(entry), 'utf8') + (start < lines.length ? 1 : 0);
          if (totalBytes + entryBytes > maxFrameBytes) break;
          totalBytes += entryBytes;
          start--;
        }
        if (start > 0) lines = lines.slice(start);
        envelope.lines = lines;
        await writeFrame(socket, envelope);
        return;
      }
      if (request.op === 'host-console-command') {
        const command = validateConsoleCommand(request.command);
        const custody = await withRelayLock(this.root, async () => { await this.reload(); this.requireMember(source); return this.custody(); });
        const now = Date.now();
        const history = (this.consoleCommands.get(source) ?? []).filter((at) => now - at < this.consoleCommandRateLimit.windowMs);
        if (history.length >= this.consoleCommandRateLimit.max) {
          throw new Error('Too many commands at once — wait a few seconds and try again.');
        }
        const current = this.currentHostSession(custody);
        if (!current || !custody) throw new Error('Nobody is hosting this world right now.');
        const session = current.session;
        if (!session.consoleReady) {
          this.signalConsoleWanted(session);
          await this.waitForConsole(session, 350);
          if (!session.consoleReady) throw new Error('The host’s PC is running an older Seed Hosting that doesn’t support shared console commands.');
        }
        if (session.pendingCommands.size >= 16) throw new Error('Too many commands are waiting on the host right now; try again in a moment.');
        history.push(now);
        this.consoleCommands.set(source, history);
        if (this.consoleCommands.size > 256) this.consoleCommands.clear();
        const id = randomUUID();
        const senderName = this.nameOf(source) ?? 'member';
        const verdict = await new Promise<{ ok: boolean; error?: string; attributed?: string }>((resolve) => {
          const timer = setTimeout(() => {
            session.pendingCommands.delete(id);
            resolve({ ok: false, error: 'The host didn’t confirm the command in time.' });
          }, 6000);
          timer.unref?.();
          session.pendingCommands.set(id, { resolve, timer });
          void writeFrame(session.socket, { type: 'host-console-command', id, sender: source, senderName, command }).catch(() => {
            if (session.pendingCommands.delete(id)) {
              clearTimeout(timer);
              resolve({ ok: false, error: 'Could not reach the host’s console session.' });
            }
          });
        });
        if (!verdict.ok) throw new Error(verdict.error || 'The host refused the command.');
        await writeFrame(socket, { type: 'relay-host-console-command', ok: true, attributed: verdict.attributed ?? `@${senderName}: ${command}` });
        return;
      }
      if (request.op === 'status') {
        await this.reload(); this.requireMember(source);
        const observation = await this.hostObservation();
        const pendingStart = observation?.state === 'starting';
        const custody = await this.custody();
        // A host that admitted a start, opened a session, or checked out the world and vanished: members may take
        // the world back once that PC has been silent for STUCK_HOST_TIMEOUT_MS and has no live trusted session.
        let stuckHosting: { device: string; name: string | null; silentForMs: number; timeoutMs: number; connected: boolean; recoverable: boolean } | null = null;
        if (observation && ['starting', 'hosting'].includes(observation.state)) {
          const connected = this.hasLiveTrustedHostSession(observation.owner);
          const silentForMs = Math.max(0, Date.now() - (this.contacts[observation.owner] ?? this.openedAt));
          stuckHosting = { device: observation.owner, name: this.nameOf(observation.owner), silentForMs, timeoutMs: STUCK_HOST_TIMEOUT_MS,
            connected, recoverable: !connected && silentForMs >= STUCK_HOST_TIMEOUT_MS };
        } else if (custody && custody.state === 'transferred' && !custody.pendingTarget && custody.owner !== source) {
          const connected = this.hasLiveTrustedHostSession(custody.owner);
          const silentForMs = Math.max(0, Date.now() - (this.contacts[custody.owner] ?? this.openedAt));
          if (!connected && silentForMs >= STUCK_HOST_TIMEOUT_MS) {
            stuckHosting = { device: custody.owner, name: this.nameOf(custody.owner), silentForMs, timeoutMs: STUCK_HOST_TIMEOUT_MS,
              connected: false, recoverable: true };
          }
        }
        const session = custody ? this.hostSessions.get(custody.owner) : undefined;
        // The SAME predicate gates `hosting` and the published endpoint: a transferred custody with a live,
        // generation/snapshot-matching session from a trusted member.
        const current = custody?.state === 'transferred' && session && !session.socket.destroyed && session.generation === custody.generation && session.snapshotId === custody.snapshotId && this.config.trusted.some(member => member.fingerprint === custody.owner) ? session : null;
        const hosting: true | null = current ? true : null;
        const holderEndpoint = current?.endpoint ? { address: current.endpoint.address, verifiedAt: current.endpoint.verifiedAt } : null;
        const worldBytes = custody ? await this.snapshotBytes(custody.snapshotId) : null;
        await writeFrame(socket, { type: 'relay-status', custody, hosting, pendingStart, holderEndpoint, stuckHosting, worldBytes, transferVersion: 3, transferVersionMax: 4,
          ownerName: this.nameOf(custody?.owner ?? null), pendingName: this.nameOf(custody?.pendingTarget ?? null) });
        socket.end();
        return;
      }
      if (request.op === 'fetch' || request.op === 'fetch-v3' || request.op === 'fetch-v4') {
        await this.serveFetch(socket, source, who, request.op === 'fetch-v4' ? 4 : request.op === 'fetch-v3' ? 3 : 2);
        return;
      }
      await this.enqueue(async () => {
        if (this.closed || socket.destroyed) return;
        await this.reload(); this.requireMember(source);
        return request.op === 'park' ? this.receivePark(socket, source, who) : this.serveClaim(socket, source, who, request.op === 'claim-v4' ? 4 : request.op === 'claim-v3' ? 3 : 2);
      }, socket);
    } catch (error) {
      this.log(`Relay ${who}: ${(error as Error).message}`);
      if (!socket.destroyed) await writeInviteFrame(socket, { type: 'error', message: (error as Error).message.slice(0, 512) }).catch(() => {});
    } finally {
      if (!retained) socket.destroy();
    }
  }

  /** A host hands the server to the relay. Conflicting offers are declined, which lets the host keep ownership. */
  private async receivePark(socket: TLSSocket, source: string, who: string): Promise<void> {
    const ledger = this.ledger();
    let parked: { snapshotId: string; replay: boolean } | undefined;
    await receiveSnapshot(socket, source, this.store, async (snapshot, authenticated, offer) => {
      if (!offer) return false;
      // Re-acknowledging an exact durable acceptance is a recovery path, not a new park.
      let replay = false;
      // The membership, lineage and custody decision — including whether an already-accepted offer may be
      // re-acknowledged — commits under the cross-process lock shared with revocation
      // (`untrust`, CLI included) and with claim preparation: a device revoked while its park streamed, or a
      // member answering before the owner, can never still receive the group's authority.
      const accepted = await withRelayLock(this.root, async () => {
        await this.reload();
        if (this.config.disbandedBy || !this.config.trusted.some((member) => member.fingerprint === authenticated)) {
          this.log(`Declined park from ${who}: the device is not a trusted member of this group.`);
          return false;
        }
        if (await ledger.hasWithdrawn(offer.id)) return false;
        if (await ledger.hasAccepted(offer.id)) {
          // Re-acknowledge ONLY the exact durable acceptance, verified under this same cross-process lock:
          // the device must still be an authenticated member, and the complete offer metadata (source, target,
          // lineage, generation, snapshot) must match both the stored acceptance and this ledger's lineage.
          // A replayed park never re-applies custody, even after it advanced to another holder. Records
          // accepted before the details table existed fail closed (explicit operator recovery required).
          const detail = await ledger.acceptedOfferDetails(offer.id);
          const verified = detail?.durable && detail.custody.lineage !== undefined && detail.custody.lineage === offer.lineage &&
            detail.custody.generation >= offer.generation &&
            detail.offer.id === offer.id && detail.offer.source === offer.source && detail.offer.target === offer.target &&
            detail.offer.lineage === offer.lineage && detail.offer.generation === offer.generation && detail.offer.snapshotId === offer.snapshotId;
          if (!verified) {
            this.log(`Declined replayed park from ${who}: it does not match the durable acceptance record; explicit operator recovery required.`);
            return false;
          }
          replay = true;
          return true;
        }
        await this.requireNoPendingStart();
        if ((await this.hostObservation())?.state === 'hosting') throw new Error('Hosting is unresolved; verified Stop must resolve the exact admission before handoff.');
        let current;
        try { current = await ledger.status(); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        // The first world lineage is established by the group owner, never by whichever member answers first;
        // groups created without a configured owner (older installs) keep accepting the first trusted park.
        if (!current && this.config.owner && authenticated !== this.config.owner) {
          this.log(`Declined first park from ${who}: only the group owner establishes the world lineage.`);
          return false;
        }
        if (!canAcceptOffer(current, offer, authenticated, this.identity.fingerprint)) {
          this.log(`Declined park from ${who}: relay holds generation ${current?.generation} (${current?.state}); offer was generation ${offer.generation}.`);
          return false;
        }
        await ledger.acceptTransfer(offer, authenticated, snapshot.id);
        this.ownershipCache = undefined;
        await this.game?.validate();
        return true;
      });
      if (!accepted) return false;
      await this.recordParkedHistory(snapshot.id, replay, who);
      // Prune outside withRelayLock (so control RPCs never block on prune I/O), but finish before returning the ACK
      // so callers observing the store right after parkAtRelay() see the bounded history deterministically.
      await this.pruneParkedStore(snapshot.id, replay, who);
      return true;
    });
  }

  /**
   * Update relay.json's rolling history for a park the ledger already committed (under withRelayLock).
   * A replay of an already-accepted offer never re-enters rolling history. Best effort: authority already committed.
   */
  private async recordParkedHistory(snapshotId: string, replay: boolean, who: string): Promise<void> {
    try {
      await withRelayLock(this.root, async () => {
        const config: RelayNodeConfig = await readRelayConfig(this.root, this.defaultName);
        if (!replay) config.history = [...config.history.filter((id) => id !== snapshotId), snapshotId].slice(-this.keepRevisions);
        config.redeemed = Object.fromEntries(Object.entries(config.redeemed ?? {}).filter(([, receipt]) => receipt.expiresAt > Date.now()));
        this.configStatKey = undefined;
        await durableJSON(path.join(this.root, 'relay.json'), config);
        this.config = config;
        await this.cacheConfigStat();
      });
    } catch (error) {
      this.log(`Parked ${snapshotId} from ${who}, but history update failed: ${(error as Error).message}`);
    }
  }

  /**
   * Post-ack store pruning outside withRelayLock. Two invariants keep the group available:
   * - the revision custody holds NOW and every in-flight fetch/claim/move snapshot are always kept;
   * - a replay of an already accepted offer never entered rolling history and cannot evict the current revision.
   */
  private async pruneParkedStore(snapshotId: string, replay: boolean, who: string): Promise<void> {
    try {
      const config = await readRelayConfig(this.root, this.defaultName);
      let custodySnapshot: string | undefined;
      try { custodySnapshot = (await this.ledger().status()).snapshotId; }
      catch (error) {
        // Fail closed: without the durable authority there is no proven revision to prune against.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const keep = [...new Set([
        ...(custodySnapshot ? [custodySnapshot] : []),
        ...config.history,
        ...this.pinnedSnapshots.keys(),
      ])];
      if (!keep.length) return;
      const pruned = await pruneStore(this.store, { keep });
      this.log(`Parked ${snapshotId} from ${who}${replay ? ' (already accepted; custody unchanged)' : ''}. Pruned ${pruned.snapshotsRemoved} old revision(s).`);
    } catch (error) {
      this.log(`Parked ${snapshotId} from ${who}, but history cleanup failed: ${(error as Error).message}`);
    }
  }

  /**
   * Replication only: send a trusted member the group's newest published revision, so its copy (mod list, settings,
   * client pack) is current without taking the world. No offer is attached, so custody never moves; it works while
   * another PC holds or hosts the world, because that revision is exactly what the next holder would receive.
   */
  private async serveFetch(socket: TLSSocket, source: string, who: string, protocolVersion: 2 | 3 | 4 = 2): Promise<void> {
    const snapshotId = await withRelayLock(this.root, async () => {
      await this.reload(); this.requireMember(source);
      const custody = await this.custody();
      if (!custody) throw new Error('The relay holds no server yet. Park one on it first.');
      this.pinSnapshot(custody.snapshotId);
      return custody.snapshotId;
    });
    try {
      const result = await sendSnapshot(socket, this.store, snapshotId, undefined, undefined, { protocolVersion });
      this.log(`Sent ${who} a copy of revision ${snapshotId} (${result.filesSent} new file(s)); custody unchanged.`);
    } finally {
      this.unpinSnapshot(snapshotId);
    }
  }

  /** The relay hands the server to a trusted host, or resends a pending claim to the host it is pending for. */
  private async serveClaim(socket: TLSSocket, target: string, who: string, protocolVersion: 2 | 3 | 4 = 2): Promise<void> {
    const ledger = this.ledger();
    // The handoff decision commits under the cross-process lock shared with revocation: a claim can never be
    // prepared for a just-revoked member, and no removal can slip between the membership check and the preparation.
    const offer = await withRelayLock(this.root, async () => {
      await this.reload();
      this.requireMember(target);
      await this.requireNoPendingStart();
      const custody = await this.custody();
      if (!custody) throw new Error('The relay holds no server yet. Park one on it first.');
      if (custody.state === 'owned') {
        const prepared = await ledger.prepareTransfer(target, custody.snapshotId, true);
        this.ownershipCache = undefined;
        await this.game?.validate();
        this.pinSnapshot(prepared.snapshotId);
        return prepared;
      }
      if (custody.state === 'offered') {
        if (custody.pendingTarget !== target) {
          const name = this.nameOf(custody.pendingTarget);
          throw new Error(`The server is pending checkout to ${name}; ${name} must retry its claim to finish it.`);
        }
        const existing = (await ledger.status()).offer!;
        this.pinSnapshot(existing.snapshotId);
        return existing;
      }
      if (custody.owner === target) throw new Error('Your device already holds the server; there is nothing to claim.');
      const name = this.nameOf(custody.owner) ?? 'Another member';
      throw new Error(`${name}’s PC has the world right now, so it can’t be handed to you yet. A current Seed Hosting hands it back by itself as soon as it isn’t hosting; try again in a moment.`);
    });
    let result;
    try {
      try { result = await sendSnapshot(socket, this.store, offer.snapshotId, offer, () => withRelayLock(this.root, async () => {
        await this.reload(); this.requireMember(target);
        await ledger.markCheckoutAcceptancePossible(offer.id, target);
        this.ownershipCache = undefined;
      }), { protocolVersion }); }
      catch (error) {
        const recovered = await withRelayLock(this.root, async () => {
          const ok = await ledger.cancelUncommittedCheckout(offer.id, target);
          this.ownershipCache = undefined;
          return ok;
        });
        this.log(`Claim by ${who} did not complete (${(error as Error).message}); ${recovered ? 'pre-acceptance checkout was safely fenced and returned to the relay' : 'acceptance is possible or unknown; it stays pending for the same PC to retry'}.`);
        throw error;
      }
    } finally {
      this.unpinSnapshot(offer.snapshotId);
    }
    if (!result.ownershipAccepted) {
      const recovered = await withRelayLock(this.root, async () => {
        const ok = await ledger.cancelDeclinedCheckout(offer.id, target);
        this.ownershipCache = undefined;
        return ok;
      });
      this.log(`${who} declined this claim attempt; ${recovered ? 'the relay safely holds the server' : 'another or earlier acceptance remains possible; exact recipient reconciliation is required'}.`);
      return;
    }
    await withRelayLock(this.root, async () => {
      await ledger.confirmTransfer(offer.id, target);
      this.ownershipCache = undefined;
    });
    await this.game?.validate();
    this.log(`Checked the server out to ${who} at generation ${offer.generation}.`);
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const session of this.hostSessions.values()) {
      if (session.pingTimer) { clearInterval(session.pingTimer); session.pingTimer = undefined; }
      session.socket.destroy();
    }
    this.hostSessions.clear();
    await this.publicAddress?.close();
    if (this.game) { await this.game.close(); this.game = undefined; }
    if (this.listener) { await this.listener.close(); this.listener = undefined; }
    await this.queue.catch(() => {});
    if (this.contactsTimer) { clearTimeout(this.contactsTimer); this.contactsTimer = undefined; }
    await this.flushContacts().catch(() => {});
  }
}

/**
 * Headless identity for the relay. There is no desktop keychain on a typical always-on box, so the private key is
 * stored in an owner-only (0600) file. Protect the relay's disk accordingly.
 */
export async function loadOrCreateRelayIdentity(root: string): Promise<PeerIdentity> {
  await mkdir(root, { recursive: true });
  const file = path.join(root, 'identity.json');
  try {
    const data = JSON.parse(await readFile(file, 'utf8'));
    const cert = new X509Certificate(data.certPem);
    const fingerprint = createHash('sha256').update(cert.raw).digest('hex');
    if (data.version !== 1 || fingerprint !== data.fingerprint || !cert.checkPrivateKey(createPrivateKey(data.keyPem))) {
      throw new Error('Relay identity certificate/key mismatch');
    }
    return { keyPem: data.keyPem, certPem: data.certPem, fingerprint };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const identity = await createIdentity();
  await durableWriteFile(file, JSON.stringify({ version: 1, ...identity }), { mode: 0o600 });
  return identity;
}

export { DEFAULT_PORT as DEFAULT_RELAY_PORT };
