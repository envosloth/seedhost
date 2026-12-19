import { randomUUID } from 'node:crypto';
import type { TLSSocket } from 'node:tls';
import type { Duplex } from 'node:stream';
import { connectPeerDirect, isRetryablePeerError, readFrame, writeFrame, PeerTransportError, type PeerIdentity, type PeerRouteFallback } from './peer-transport.js';
import type { AccountEndpoint } from './accounts.js';

// Group connections through the SeedHost account directory.
//
// A group's host PC is usually behind a home router (or only reachable on its own Tailscale/LAN), so a friend on
// another network cannot open a connection to it. Both PCs can always reach the account directory, though: that is
// where the invitation arrived. The host PC keeps one outbound control connection to the directory; when a friend
// cannot connect directly, the directory either splices into a pre-warmed standby socket opened by the host PC
// (for active groups) or asks the host PC to open a second outbound connection and splices the two byte streams
// together. The group's pinned TLS handshake then runs end to end inside that splice, so the directory only ever
// forwards ciphertext: it cannot read, alter or impersonate either side, and it grants no access (the host PC still
// runs its normal certificate pin and membership checks on every relayed connection).

const FINGERPRINT = /^[a-f0-9]{64}$/;
const SESSION = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const OPS = new Set(['relay-host', 'relay-accept', 'relay-connect', 'relay-standby']);
export const HOST_OFFLINE_MESSAGE = 'The group’s host PC is offline right now (Seed Hosting is closed there, or it has no internet). Ask them to open Seed Hosting, then try again.';
const UNSUPPORTED = 'Unsupported account operation';

interface HostEntry { socket: TLSSocket; ip: string }
interface Pending { host: string; ip: string; resolve: (socket: TLSSocket) => void; reject: (error: Error) => void }
interface Splice { a: TLSSocket; b: TLSSocket; host: string; ip: string; close: () => void }
interface StandbyEntry { socket: TLSSocket; host: string; ip: string; timer: NodeJS.Timeout; rejectEarly: () => void; onClose: () => void }
export interface RendezvousLimits {
  acceptTimeoutMs: number;
  perHost: number;
  perClient: number;
  total: number;
  hostReconnectGraceMs: number;
  standbyPerHost: number;
  standbyTotal: number;
  standbyIdleMs: number;
  controlIdleMs: number;
  maxHosts: number;
  maxHostsPerIp: number;
  standbyPerIp: number;
  spliceIdleMs: number;
}

function incCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}
function decCount(map: Map<string, number>, key: string): void {
  const current = map.get(key);
  if (current === undefined) return;
  if (current <= 1) map.delete(key);
  else map.set(key, current - 1);
}

/** Directory side. Owns sockets handed to it by the account service. */
export class RelayRendezvous {
  static handles(op: string): boolean { return OPS.has(op); }
  private readonly hosts = new Map<string, HostEntry>();
  private readonly hostsByIp = new Map<string, number>();
  private readonly pending = new Map<string, Pending>();
  private readonly splices = new Set<Splice>();
  private readonly hostCounts = new Map<string, number>();
  private readonly clientCounts = new Map<string, number>();
  private connecting = 0;
  private readonly standby = new Map<string, Set<StandbyEntry>>();
  private readonly standbyByIp = new Map<string, number>();
  private standbyCount = 0;
  private readonly dropTimers = new Map<string, NodeJS.Timeout>();
  private closed = false;
  private readonly limits: RendezvousLimits;
  constructor(limits: Partial<RendezvousLimits> = {}) {
    this.limits = {
      acceptTimeoutMs: 15000,
      perHost: 64,
      perClient: 48,
      total: 800,
      hostReconnectGraceMs: 1500,
      standbyPerHost: 2,
      standbyTotal: 256,
      standbyIdleMs: 90_000,
      // 0.8.2-0.9.2 hosts ping every 25 s and 0.9.3+ every 15 s: keep the 0.9.x directory's 75 s so a delayed
      // ping on a busy uplink never drops an older host's control connection.
      controlIdleMs: 75_000,
      maxHosts: 1024,
      maxHostsPerIp: 16,
      standbyPerIp: 32,
      spliceIdleMs: 5 * 60_000,
      ...limits,
    };
  }

  /** Counts for tests and operators; never exposes identities. */
  stats(): { hosts: number; pending: number; splices: number; standby: number } {
    return { hosts: this.hosts.size, pending: this.pending.size, splices: this.splices.size, standby: this.standbyCount };
  }

  /** Resolves once the socket is owned by the rendezvous; throws (socket still owned by the caller) on refusal. */
  async handle(socket: TLSSocket, op: string, payload: Record<string, unknown>, fingerprint: string, ip: string): Promise<void> {
    if (this.closed) throw new Error('Service is busy; try again shortly');
    if (op === 'relay-host') return this.host(socket, payload, fingerprint, ip);
    if (op === 'relay-accept') return this.accept(socket, payload, fingerprint);
    if (op === 'relay-standby') return this.registerStandby(socket, payload, fingerprint, ip);
    if (op === 'relay-connect') return this.connect(socket, payload, ip);
    throw new Error(UNSUPPORTED);
  }

  private static exact(payload: Record<string, unknown>, keys: string): void {
    if (Object.keys(payload).sort().join(',') !== keys) throw new Error('Invalid relay request');
  }

  private removeStandbyEntry(entry: StandbyEntry): void {
    clearTimeout(entry.timer);
    entry.socket.off('readable', entry.rejectEarly);
    entry.socket.off('close', entry.onClose);
    const pool = this.standby.get(entry.host);
    if (pool?.delete(entry)) {
      this.standbyCount = Math.max(0, this.standbyCount - 1);
      decCount(this.standbyByIp, entry.ip);
      if (pool.size === 0) this.standby.delete(entry.host);
    }
  }

  private clearStandby(host: string): void {
    const pool = this.standby.get(host);
    if (!pool) return;
    for (const entry of [...pool]) {
      this.removeStandbyEntry(entry);
      entry.socket.destroy();
    }
  }

  private popStandby(host: string): TLSSocket | null {
    const pool = this.standby.get(host);
    if (!pool) return null;
    for (const entry of [...pool]) {
      this.removeStandbyEntry(entry);
      if (!entry.socket.destroyed && entry.socket.writable && entry.socket.readableLength === 0) {
        return entry.socket;
      }
      entry.socket.destroy();
    }
    return null;
  }

  private async registerStandby(socket: TLSSocket, payload: Record<string, unknown>, fingerprint: string, ip: string): Promise<void> {
    RelayRendezvous.exact(payload, '');
    const host = this.hosts.get(fingerprint);
    if (!host || host.socket.destroyed) throw new Error(HOST_OFFLINE_MESSAGE);
    const existing = this.standby.get(fingerprint);
    if (this.standbyCount >= this.limits.standbyTotal || (existing?.size ?? 0) >= this.limits.standbyPerHost || (this.standbyByIp.get(ip) ?? 0) >= this.limits.standbyPerIp) {
      throw new Error('Standby pool full');
    }
    socket.setKeepAlive(true, 10000);
    socket.setNoDelay(true);
    await writeFrame(socket, { type: 'account-result', data: { standby: true } });
    if (this.closed || socket.destroyed || !this.hosts.has(fingerprint)) { socket.destroy(); return; }
    let pool = this.standby.get(fingerprint);
    if (!pool) { pool = new Set(); this.standby.set(fingerprint, pool); }
    if (this.standbyCount >= this.limits.standbyTotal || pool.size >= this.limits.standbyPerHost || (this.standbyByIp.get(ip) ?? 0) >= this.limits.standbyPerIp) {
      if (pool.size === 0) this.standby.delete(fingerprint);
      socket.destroy();
      return;
    }
    const entry: StandbyEntry = {
      socket,
      host: fingerprint,
      ip,
      timer: setTimeout(() => { this.removeStandbyEntry(entry); socket.destroy(); }, this.limits.standbyIdleMs),
      rejectEarly: () => { if (socket.readableLength > 0) { this.removeStandbyEntry(entry); socket.destroy(); } },
      onClose: () => { this.removeStandbyEntry(entry); },
    };
    entry.timer.unref?.();
    pool.add(entry);
    this.standbyCount++;
    incCount(this.standbyByIp, ip);
    socket.on('readable', entry.rejectEarly);
    socket.once('close', entry.onClose);
    entry.rejectEarly();
  }

  /** The TLS client certificate proves the caller holds the group's relay key: only it can receive that group's connections. */
  private async host(socket: TLSSocket, payload: Record<string, unknown>, fingerprint: string, ip: string): Promise<void> {
    RelayRendezvous.exact(payload, '');
    const previous = this.hosts.get(fingerprint);
    if (!previous) {
      if (this.hosts.size >= this.limits.maxHosts || (this.hostsByIp.get(ip) ?? 0) >= this.limits.maxHostsPerIp) {
        throw new Error('Service is busy; try again shortly');
      }
    } else if (previous.ip !== ip && (this.hostsByIp.get(ip) ?? 0) >= this.limits.maxHostsPerIp) {
      throw new Error('Service is busy; try again shortly');
    }
    const pendingDrop = this.dropTimers.get(fingerprint);
    if (pendingDrop) { clearTimeout(pendingDrop); this.dropTimers.delete(fingerprint); }
    const entry: HostEntry = { socket, ip };
    if (previous) decCount(this.hostsByIp, previous.ip);
    this.hosts.set(fingerprint, entry);
    incCount(this.hostsByIp, ip);
    if (previous && previous.socket !== socket) previous.socket.destroy();
    socket.setKeepAlive(true, 10000);
    socket.setNoDelay(true);
    socket.once('close', () => {
      if (this.hosts.get(fingerprint) !== entry) return;
      this.hosts.delete(fingerprint);
      decCount(this.hostsByIp, entry.ip);
      this.clearStandby(fingerprint);
      const waiting = (this.hostCounts.get(fingerprint) ?? 0) > 0 && [...this.pending.values()].some(p => p.host === fingerprint);
      if (waiting && !this.closed) {
        const timer = setTimeout(() => {
          this.dropTimers.delete(fingerprint);
          if (this.hosts.has(fingerprint)) return;
          for (const [, p] of [...this.pending]) {
            if (p.host === fingerprint) p.reject(new Error(HOST_OFFLINE_MESSAGE));
          }
        }, this.limits.hostReconnectGraceMs);
        timer.unref?.();
        this.dropTimers.set(fingerprint, timer);
      }
    });
    try { await writeFrame(socket, { type: 'account-result', data: { hosting: true } }); }
    catch (error) {
      if (this.hosts.get(fingerprint) === entry) {
        this.hosts.delete(fingerprint);
        decCount(this.hostsByIp, entry.ip);
      }
      throw error;
    }
    // Re-dispatch any friend connections waiting during a brief host reconnect so they succeed without hanging.
    for (const [session, p] of this.pending) {
      if (p.host === fingerprint) {
        void writeFrame(socket, { type: 'relay-incoming', session }).catch(() => {});
      }
    }
    void (async () => {
      try {
        for (;;) {
          const frame = await readFrame(socket, 256, this.limits.controlIdleMs);
          if (!frame || frame.type !== 'relay-ping' || Object.keys(frame).length !== 1) throw new Error('Invalid relay control frame');
          await writeFrame(socket, { type: 'relay-pong' });
        }
      } catch { socket.destroy(); }
    })();
  }

  private async connect(socket: TLSSocket, payload: Record<string, unknown>, ip: string): Promise<void> {
    RelayRendezvous.exact(payload, 'fingerprint');
    const target = payload.fingerprint;
    if (typeof target !== 'string' || !FINGERPRINT.test(target)) throw new Error('Invalid relay request');
    const host = this.hosts.get(target);
    if (!host || host.socket.destroyed || host.socket.writableEnded) throw new Error(HOST_OFFLINE_MESSAGE);
    const perHost = this.hostCounts.get(target) ?? 0;
    const perClient = this.clientCounts.get(ip) ?? 0;
    if (this.splices.size + this.connecting >= this.limits.total || perHost >= this.limits.perHost || perClient >= this.limits.perClient) {
      throw new Error('Service is busy; try again shortly');
    }
    // Reserve counts immediately (O(1), eliminates TOCTOU gaps across standby/accept/writeFrame).
    this.connecting++;
    incCount(this.hostCounts, target);
    incCount(this.clientCounts, ip);
    let slotReleased = false;
    const releaseCounts = () => {
      if (slotReleased) return;
      slotReleased = true;
      decCount(this.hostCounts, target);
      decCount(this.clientCounts, ip);
    };
    let connectingDone = false;
    const finishConnecting = () => {
      if (connectingDone) return;
      connectingDone = true;
      this.connecting = Math.max(0, this.connecting - 1);
    };
    let transferred = false;
    try {
      let hostSide = this.popStandby(target);
      if (!hostSide) {
        const session = randomUUID();
        hostSide = await new Promise<TLSSocket>((resolve, reject) => {
          let done = false;
          const finish = (error: Error | null, accepted?: TLSSocket) => {
            if (done) { accepted?.destroy(); return; }
            done = true; clearTimeout(timer); socket.removeListener('close', gaveUp); this.pending.delete(session);
            if (error) reject(error); else resolve(accepted!);
          };
          const gaveUp = () => finish(new Error('The friend’s PC disconnected before the host answered'));
          const timer = setTimeout(() => finish(new Error('The group’s host PC did not answer in time. Try again in a moment.')), this.limits.acceptTimeoutMs);
          this.pending.set(session, { host: target, ip, resolve: (accepted) => finish(null, accepted), reject: (error) => finish(error) });
          socket.once('close', gaveUp);
          writeFrame(host.socket, { type: 'relay-incoming', session }).catch(() => finish(new Error(HOST_OFFLINE_MESSAGE)));
        });
      }
      try {
        // Each side starts its end-to-end TLS only after both ends are attached, so no handshake byte can be lost.
        await Promise.all([
          writeFrame(hostSide, { type: 'account-result', data: { spliced: true } }),
          writeFrame(socket, { type: 'account-result', data: { spliced: true } }),
        ]);
      } catch (error) { hostSide.destroy(); throw error; }
      finishConnecting();
      transferred = true;
      this.splice(socket, hostSide, target, ip, releaseCounts);
    } finally {
      finishConnecting();
      if (!transferred) releaseCounts();
    }
  }

  private async accept(socket: TLSSocket, payload: Record<string, unknown>, fingerprint: string): Promise<void> {
    RelayRendezvous.exact(payload, 'session');
    const id = payload.session;
    if (typeof id !== 'string' || !SESSION.test(id)) throw new Error('Invalid relay request');
    const pending = this.pending.get(id);
    // Only the exact host the friend asked for may answer its session.
    if (!pending || pending.host !== fingerprint) throw new Error('Relay session not found');
    pending.resolve(socket);
  }

  private splice(a: TLSSocket, b: TLSSocket, host: string, ip: string, releaseCounts: () => void): void {
    const idleMs = this.limits.spliceIdleMs;
    let ended = false;
    let halfClosed = false;
    let idleTimer: NodeJS.Timeout | undefined;
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimeout(idleTimer);
      idleTimer = undefined;
      for (const side of [a, b]) {
        side.off('data', resetIdle);
        side.off('end', onHalfClose);
        side.off('error', end);
        side.off('close', end);
      }
      this.splices.delete(entry);
      releaseCounts();
      a.destroy();
      b.destroy();
    };
    const resetIdle = () => {
      if (ended || idleMs <= 0) return;
      clearTimeout(idleTimer);
      const timeout = halfClosed ? Math.min(idleMs, 30_000) : idleMs;
      idleTimer = setTimeout(end, timeout);
      idleTimer.unref?.();
    };
    const onHalfClose = () => {
      halfClosed = true;
      resetIdle();
    };
    const entry: Splice = { a, b, host, ip, close: end };
    this.splices.add(entry);
    a.setKeepAlive(true, 30000); b.setKeepAlive(true, 30000);
    a.setNoDelay(true); b.setNoDelay(true);
    for (const side of [a, b]) {
      side.on('error', end);
      side.once('close', end);
      side.once('end', onHalfClose);
    }
    a.pipe(b); b.pipe(a);
    // Attach data listeners after pipe() so flowing mode never drops bytes before pipes attach.
    a.on('data', resetIdle); b.on('data', resetIdle);
    resetIdle();
  }

  close(): void {
    this.closed = true;
    for (const timer of this.dropTimers.values()) clearTimeout(timer);
    this.dropTimers.clear();
    for (const host of [...this.standby.keys()]) this.clearStandby(host);
    this.standbyByIp.clear();
    for (const host of this.hosts.values()) host.socket.destroy();
    this.hosts.clear();
    this.hostsByIp.clear();
    for (const pending of [...this.pending.values()]) pending.reject(new Error('Service is busy; try again shortly'));
    for (const splice of [...this.splices]) splice.close();
    this.splices.clear();
    this.hostCounts.clear();
    this.clientCounts.clear();
    this.connecting = 0;
  }
}

export interface DirectoryRelayStatus { state: 'off' | 'connecting' | 'online' | 'unsupported' | 'retrying'; detail: string; since: number | null }

/** Host PC side: keeps this group reachable through the directory while its relay is listening. */
export class DirectoryRelayHost {
  private stopped = true;
  private control?: TLSSocket;
  private loop?: Promise<void>;
  private wake?: () => void;
  private sessionEpoch = 0;
  private readonly standbySockets = new Set<TLSSocket>();
  private readonly dialingStandby = new Set<TLSSocket>();
  private readonly acceptSockets = new Set<TLSSocket>();
  private readonly acceptWakes = new Set<() => void>();
  private standbyDialing = 0;
  private standbySupported = true;
  private standbyBackoffUntil = 0;
  private activeUntil = 0;
  private standbyTimer?: NodeJS.Timeout;
  private current: DirectoryRelayStatus = { state: 'off', detail: 'Not connected to the SeedHost directory.', since: null };
  constructor(private readonly identity: PeerIdentity, private readonly endpoint: AccountEndpoint,
    private readonly inject: (socket: Duplex) => void, private readonly options: { pingMs?: number; retryMaxMs?: number; standbyTarget?: number; standbyActiveWindowMs?: number } = {}) {}

  status(): DirectoryRelayStatus { return { ...this.current }; }

  start(): void {
    if (this.loop) return;
    this.stopped = false;
    this.loop = this.run().finally(() => { this.loop = undefined; });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.sessionEpoch++;
    clearTimeout(this.standbyTimer);
    this.standbyTimer = undefined;
    this.closeAllStandby();
    for (const wake of [...this.acceptWakes]) wake();
    this.acceptWakes.clear();
    for (const s of [...this.acceptSockets]) s.destroy();
    this.acceptSockets.clear();
    this.control?.destroy();
    this.wake?.();
    await this.loop?.catch(() => undefined);
    this.current = { state: 'off', detail: 'Not connected to the SeedHost directory.', since: null };
  }

  private closeAllStandby(): void {
    for (const s of [...this.dialingStandby]) s.destroy();
    this.dialingStandby.clear();
    for (const s of [...this.standbySockets]) s.destroy();
    this.standbySockets.clear();
  }

  private markActive(): void {
    this.activeUntil = Date.now() + (this.options.standbyActiveWindowMs ?? 5 * 60_000);
    this.warmStandby();
  }

  private warmStandby(): void {
    const target = this.options.standbyTarget ?? 2;
    if (target <= 0 || this.stopped || this.current.state !== 'online' || !this.standbySupported) return;
    const now = Date.now();
    if (now >= this.activeUntil) return;
    if (now < this.standbyBackoffUntil) {
      if (!this.standbyTimer) {
        this.standbyTimer = setTimeout(() => { this.standbyTimer = undefined; this.warmStandby(); }, Math.max(50, this.standbyBackoffUntil - Date.now()));
        this.standbyTimer.unref?.();
      }
      return;
    }
    const epoch = this.sessionEpoch;
    while (this.standbySockets.size + this.standbyDialing < target && !this.stopped && this.sessionEpoch === epoch && this.current.state === 'online') {
      void this.openStandby(epoch);
    }
  }

  private async openStandby(epoch: number): Promise<void> {
    this.standbyDialing++;
    let socket: TLSSocket | undefined;
    let countedAsStandby = false;
    try {
      socket = await connectPeerDirect(this.identity, this.endpoint.fingerprint, this.endpoint.host, this.endpoint.port);
      if (this.stopped || this.sessionEpoch !== epoch || this.current.state !== 'online') { socket.destroy(); return; }
      this.dialingStandby.add(socket);
      socket.once('close', () => { this.dialingStandby.delete(socket!); });
      socket.setKeepAlive(true, 10000);
      socket.setNoDelay(true);
      await writeFrame(socket, { type: 'account', version: 1, op: 'relay-standby', payload: {} });
      const ready = await readFrame(socket, 4096, 10000);
      this.dialingStandby.delete(socket);
      if (ready?.type === 'account-error') {
        // A directory older than standby support routes the unknown op to its signed-in RPCs and answers
        // "Sign in again" (the same reply AccountClient's keep-alive probe treats as unsupported).
        if (this.sessionEpoch === epoch) {
          if (ready.message === UNSUPPORTED || ready.message === 'Sign in again') this.standbySupported = false;
          else this.standbyBackoffUntil = Date.now() + 2000;
        }
        socket.destroy();
        return;
      }
      if (ready?.type !== 'account-result' || ready.data?.standby !== true || this.stopped || this.sessionEpoch !== epoch || this.current.state !== 'online') {
        socket.destroy();
        return;
      }
      this.standbyDialing--;
      countedAsStandby = true;
      this.standbySockets.add(socket);
      socket.once('close', () => { this.standbySockets.delete(socket!); });
      // Wait for a friend to splice into this standby socket (or for the directory's 90 s idle refresh).
      const spliced = await readFrame(socket, 4096, 110_000);
      this.standbySockets.delete(socket);
      if (spliced?.type === 'account-result' && spliced.data?.spliced === true && !this.stopped && this.sessionEpoch === epoch) {
        this.markActive();
        this.inject(socket);
        return;
      }
      socket.destroy();
    } catch {
      if (socket) {
        this.dialingStandby.delete(socket);
        socket.destroy();
        if (countedAsStandby) this.standbySockets.delete(socket);
      }
      // Clean idle timeout or transient network blip: small backoff before refreshing standby.
      if (!this.stopped && this.sessionEpoch === epoch && this.current.state === 'online' && Date.now() < this.activeUntil) {
        this.standbyBackoffUntil = Math.max(this.standbyBackoffUntil, Date.now() + 250);
        this.warmStandby();
      }
    } finally {
      if (!countedAsStandby) this.standbyDialing--;
    }
  }

  private async run(): Promise<void> {
    let delay = 250;
    while (!this.stopped) {
      if (this.current.state !== 'online') this.current = { ...this.current, state: this.current.state === 'off' ? 'connecting' : this.current.state };
      let wait = delay;
      try { await this.session(); delay = 250; wait = 250; }
      catch (error) {
        if (this.stopped) break;
        const unsupported = (error as Error)?.message === UNSUPPORTED;
        this.current = unsupported
          ? { state: 'unsupported', detail: 'This SeedHost directory cannot relay group connections yet, so only friends on your network or VPN can connect.', since: null }
          : { state: 'retrying', detail: 'Reconnecting to the SeedHost directory. Friends on other networks can connect again once it is back.', since: null };
        wait = unsupported ? 10 * 60_000 : delay;
        delay = Math.min(delay * 2, this.options.retryMaxMs ?? 30000);
      }
      if (this.stopped) break;
      // Randomized jitter prevents thundering-herd reconnect storms after a directory restart.
      const jittered = Math.max(50, Math.round(wait * (0.5 + Math.random())));
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, jittered); this.wake = () => { clearTimeout(timer); resolve(); }; });
      this.wake = undefined;
    }
  }

  private async session(): Promise<void> {
    const socket = await connectPeerDirect(this.identity, this.endpoint.fingerprint, this.endpoint.host, this.endpoint.port);
    this.control = socket;
    if (this.stopped) { socket.destroy(); return; }
    const pingMs = this.options.pingMs ?? 10000;
    let ping: NodeJS.Timeout | undefined;
    try {
      socket.setKeepAlive(true, 10000);
      socket.setNoDelay(true);
      await writeFrame(socket, { type: 'account', version: 1, op: 'relay-host', payload: {} });
      const reply = await readFrame(socket, 4096, 10000);
      if (reply?.type === 'account-error') throw new Error(String(reply.message ?? 'Directory refused'));
      if (reply?.type !== 'account-result' || reply.data?.hosting !== true) throw new Error('Invalid directory reply');
      this.sessionEpoch++;
      this.standbySupported = true;
      this.standbyBackoffUntil = 0;
      this.current = { state: 'online', detail: 'Friends on any network can reach this group through the SeedHost directory (encrypted end to end).', since: Date.now() };
      if (Date.now() < this.activeUntil) this.warmStandby();
      ping = setInterval(() => { void writeFrame(socket, { type: 'relay-ping' }).catch(() => socket.destroy()); }, pingMs);
      ping.unref?.();
      for (;;) {
        const frame = await readFrame(socket, 4096, Math.min(60000, Math.max(pingMs * 2 + 5000, pingMs * 3)));
        if (frame?.type === 'relay-pong') continue;
        if (frame?.type === 'relay-incoming' && typeof frame.session === 'string' && SESSION.test(frame.session)) {
          void this.acceptSession(frame.session);
          continue;
        }
        throw new Error('Invalid directory frame');
      }
    } finally {
      this.sessionEpoch++;
      if (ping) clearInterval(ping);
      clearTimeout(this.standbyTimer);
      this.standbyTimer = undefined;
      this.closeAllStandby();
      socket.destroy();
      if (this.control === socket) this.control = undefined;
    }
  }

  /**
   * Answer one friend: a new connection to the directory carries their session. A dropped connection (a lost
   * handshake while this PC is busy, a network blip) is tried again at once, within the directory's 15 s wait, so the
   * friend isn't told "did not answer in time". The directory's own answer (spliced, or the session is gone) is final.
   */
  private async acceptSession(session: string): Promise<void> {
    const deadline = Date.now() + 12_000;
    for (let attempt = 0; attempt < 3 && !this.stopped; attempt++) {
      let socket: TLSSocket | undefined, answered = false;
      const untrack = () => { if (socket) this.acceptSockets.delete(socket); };
      try {
        socket = await connectPeerDirect(this.identity, this.endpoint.fingerprint, this.endpoint.host, this.endpoint.port);
        if (this.stopped) { socket.destroy(); return; }
        this.acceptSockets.add(socket);
        socket.once('close', untrack);
        socket.setNoDelay(true);
        await writeFrame(socket, { type: 'account', version: 1, op: 'relay-accept', payload: { session } });
        const reply = await readFrame(socket, 4096, 20000);
        answered = reply !== null && reply !== undefined;
        if (reply?.type !== 'account-result' || reply.data?.spliced !== true || this.stopped) throw new Error('Relay session refused');
        socket.off('close', untrack);
        this.acceptSockets.delete(socket);
        this.inject(socket);
        // Active group: warm standby sockets after answering the first friend so follow-up calls splice immediately.
        this.markActive();
        return;
      } catch {
        if (socket) {
          socket.off('close', untrack);
          this.acceptSockets.delete(socket);
          socket.destroy();
        }
        if (this.stopped || answered || Date.now() > deadline) return;
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            this.acceptWakes.delete(done);
            resolve();
          };
          const timer = setTimeout(done, 250 * (attempt + 1));
          timer.unref?.();
          this.acceptWakes.add(done);
        });
      }
    }
  }
}

/** Friend side: the second route connectPeer() uses when the group's host PC cannot be reached directly. */
export function directoryRouteFallback(endpoint: AccountEndpoint): PeerRouteFallback {
  const attemptConnect = async (identity: PeerIdentity, fingerprint: string): Promise<TLSSocket> => {
    const socket = await connectPeerDirect(identity, endpoint.fingerprint, endpoint.host, endpoint.port);
    try {
      socket.setNoDelay(true);
      await writeFrame(socket, { type: 'account', version: 1, op: 'relay-connect', payload: { fingerprint } });
      const reply = await readFrame(socket, 4096, 25000);
      if (reply?.type === 'account-error') {
        const message = typeof reply.message === 'string' ? reply.message.slice(0, 200) : 'refused';
        const code = message === HOST_OFFLINE_MESSAGE ? 'PEER_HOST_OFFLINE' : 'PEER_DISCONNECTED';
        throw new PeerTransportError(code, message === UNSUPPORTED ? 'the SeedHost directory cannot relay group connections yet' : message);
      }
      if (reply?.type !== 'account-result' || reply.data?.spliced !== true) throw new PeerTransportError('PEER_DISCONNECTED', 'the SeedHost directory sent an invalid relay reply');
      return socket;
    } catch (error) { socket.destroy(); throw error; }
  };
  return async (identity, fingerprint) => {
    // The directory itself is only ever reached directly.
    if (fingerprint === endpoint.fingerprint) return null;
    try {
      return await attemptConnect(identity, fingerprint);
    } catch (error) {
      // Definitive offline answer: never retry internally so offline polls do not multiply 4x-8x.
      if (error instanceof PeerTransportError && error.code === 'PEER_HOST_OFFLINE') throw error;
      // Retry once silently on a brief host timeout/busy or transient transport blip talking to the directory.
      const msg = String((error as Error)?.message ?? '');
      const retryable = isRetryablePeerError(error) && !/cannot relay group connections yet/i.test(msg);
      if (retryable || /did not answer in time|Service is busy/i.test(msg)) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return attemptConnect(identity, fingerprint);
      }
      throw error;
    }
  };
}
