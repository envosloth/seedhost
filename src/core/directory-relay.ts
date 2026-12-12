import { randomUUID } from 'node:crypto';
import type { TLSSocket } from 'node:tls';
import type { Duplex } from 'node:stream';
import { connectPeerDirect, readFrame, writeFrame, PeerTransportError, type PeerIdentity, type PeerRouteFallback } from './peer-transport.js';
import type { AccountEndpoint } from './accounts.js';

// Group connections through the SeedHost account directory.
//
// A group's host PC is usually behind a home router (or only reachable on its own Tailscale/LAN), so a friend on
// another network cannot open a connection to it. Both PCs can always reach the account directory, though: that is
// where the invitation arrived. The host PC keeps one outbound control connection to the directory; when a friend
// cannot connect directly, the directory asks the host PC to open a second outbound connection and splices the two
// byte streams together. The group's pinned TLS handshake then runs end to end inside that splice, so the directory
// only ever forwards ciphertext: it cannot read, alter or impersonate either side, and it grants no access (the host
// PC still runs its normal certificate pin and membership checks on every relayed connection).

const FINGERPRINT = /^[a-f0-9]{64}$/;
const SESSION = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const OPS = new Set(['relay-host', 'relay-accept', 'relay-connect']);
export const HOST_OFFLINE_MESSAGE = 'The group’s host PC is offline right now (Seed Hosting is closed there, or it has no internet). Ask them to open Seed Hosting, then try again.';
const UNSUPPORTED = 'Unsupported account operation';

interface HostEntry { socket: TLSSocket; ip: string }
interface Pending { host: string; ip: string; resolve: (socket: TLSSocket) => void; reject: (error: Error) => void }
interface Splice { a: TLSSocket; b: TLSSocket; host: string; ip: string }
export interface RendezvousLimits { acceptTimeoutMs: number; perHost: number; perClient: number; total: number }

/** Directory side. Owns sockets handed to it by the account service. */
export class RelayRendezvous {
  static handles(op: string): boolean { return OPS.has(op); }
  private readonly hosts = new Map<string, HostEntry>();
  private readonly pending = new Map<string, Pending>();
  private readonly splices = new Set<Splice>();
  private closed = false;
  private readonly limits: RendezvousLimits;
  constructor(limits: Partial<RendezvousLimits> = {}) {
    this.limits = { acceptTimeoutMs: 15000, perHost: 48, perClient: 24, total: 400, ...limits };
  }

  /** Counts for tests and operators; never exposes identities. */
  stats(): { hosts: number; pending: number; splices: number } { return { hosts: this.hosts.size, pending: this.pending.size, splices: this.splices.size }; }

  /** Resolves once the socket is owned by the rendezvous; throws (socket still owned by the caller) on refusal. */
  async handle(socket: TLSSocket, op: string, payload: Record<string, unknown>, fingerprint: string, ip: string): Promise<void> {
    if (this.closed) throw new Error('Service is busy; try again shortly');
    if (op === 'relay-host') return this.host(socket, payload, fingerprint, ip);
    if (op === 'relay-accept') return this.accept(socket, payload, fingerprint);
    if (op === 'relay-connect') return this.connect(socket, payload, ip);
    throw new Error(UNSUPPORTED);
  }

  private static exact(payload: Record<string, unknown>, keys: string): void {
    if (Object.keys(payload).sort().join(',') !== keys) throw new Error('Invalid relay request');
  }

  /** The TLS client certificate proves the caller holds the group's relay key: only it can receive that group's connections. */
  private async host(socket: TLSSocket, payload: Record<string, unknown>, fingerprint: string, ip: string): Promise<void> {
    RelayRendezvous.exact(payload, '');
    const entry: HostEntry = { socket, ip };
    const previous = this.hosts.get(fingerprint);
    this.hosts.set(fingerprint, entry);
    if (previous && previous.socket !== socket) previous.socket.destroy();
    socket.setKeepAlive(true, 10000);
    socket.once('close', () => { if (this.hosts.get(fingerprint) === entry) this.hosts.delete(fingerprint); });
    try { await writeFrame(socket, { type: 'account-result', data: { hosting: true } }); }
    catch (error) { if (this.hosts.get(fingerprint) === entry) this.hosts.delete(fingerprint); throw error; }
    void (async () => {
      try {
        for (;;) {
          const frame = await readFrame(socket, 256, 75000);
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
    if (!host || host.socket.destroyed) throw new Error(HOST_OFFLINE_MESSAGE);
    let perHost = 0, perClient = 0;
    for (const s of this.splices) { if (s.host === target) perHost++; if (s.ip === ip) perClient++; }
    for (const p of this.pending.values()) { if (p.host === target) perHost++; if (p.ip === ip) perClient++; }
    if (this.splices.size + this.pending.size >= this.limits.total || perHost >= this.limits.perHost || perClient >= this.limits.perClient) throw new Error('Service is busy; try again shortly');
    const session = randomUUID();
    const hostSide = await new Promise<TLSSocket>((resolve, reject) => {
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
    try {
      // Each side starts its end-to-end TLS only after both ends are attached, so no handshake byte can be lost.
      await writeFrame(hostSide, { type: 'account-result', data: { spliced: true } });
      await writeFrame(socket, { type: 'account-result', data: { spliced: true } });
    } catch (error) { hostSide.destroy(); throw error; }
    this.splice(socket, hostSide, target, ip);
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

  private splice(a: TLSSocket, b: TLSSocket, host: string, ip: string): void {
    const entry: Splice = { a, b, host, ip };
    this.splices.add(entry);
    a.setKeepAlive(true, 30000); b.setKeepAlive(true, 30000);
    let ended = false;
    const end = () => { if (ended) return; ended = true; this.splices.delete(entry); a.destroy(); b.destroy(); };
    for (const side of [a, b]) { side.on('error', end); side.once('close', end); }
    a.pipe(b); b.pipe(a);
  }

  close(): void {
    this.closed = true;
    for (const host of this.hosts.values()) host.socket.destroy();
    this.hosts.clear();
    for (const pending of [...this.pending.values()]) pending.reject(new Error('Service is busy; try again shortly'));
    for (const splice of [...this.splices]) { splice.a.destroy(); splice.b.destroy(); }
    this.splices.clear();
  }
}

export interface DirectoryRelayStatus { state: 'off' | 'connecting' | 'online' | 'unsupported' | 'retrying'; detail: string; since: number | null }

/** Host PC side: keeps this group reachable through the directory while its relay is listening. */
export class DirectoryRelayHost {
  private stopped = true;
  private control?: TLSSocket;
  private loop?: Promise<void>;
  private wake?: () => void;
  private current: DirectoryRelayStatus = { state: 'off', detail: 'Not connected to the SeedHost directory.', since: null };
  constructor(private readonly identity: PeerIdentity, private readonly endpoint: AccountEndpoint,
    private readonly inject: (socket: Duplex) => void, private readonly options: { pingMs?: number; retryMaxMs?: number } = {}) {}

  status(): DirectoryRelayStatus { return { ...this.current }; }

  start(): void {
    if (this.loop) return;
    this.stopped = false;
    this.loop = this.run().finally(() => { this.loop = undefined; });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.control?.destroy();
    this.wake?.();
    await this.loop?.catch(() => undefined);
    this.current = { state: 'off', detail: 'Not connected to the SeedHost directory.', since: null };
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
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, wait); this.wake = () => { clearTimeout(timer); resolve(); }; });
      this.wake = undefined;
    }
  }

  private async session(): Promise<void> {
    const socket = await connectPeerDirect(this.identity, this.endpoint.fingerprint, this.endpoint.host, this.endpoint.port);
    this.control = socket;
    if (this.stopped) { socket.destroy(); return; }
    const pingMs = this.options.pingMs ?? 15000;
    let ping: NodeJS.Timeout | undefined;
    try {
      socket.setKeepAlive(true, 10000);
      await writeFrame(socket, { type: 'account', version: 1, op: 'relay-host', payload: {} });
      const reply = await readFrame(socket, 4096, 10000);
      if (reply?.type === 'account-error') throw new Error(String(reply.message ?? 'Directory refused'));
      if (reply?.type !== 'account-result' || reply.data?.hosting !== true) throw new Error('Invalid directory reply');
      this.current = { state: 'online', detail: 'Friends on any network can reach this group through the SeedHost directory (encrypted end to end).', since: Date.now() };
      ping = setInterval(() => { void writeFrame(socket, { type: 'relay-ping' }).catch(() => socket.destroy()); }, pingMs);
      ping.unref?.();
      for (;;) {
        const frame = await readFrame(socket, 4096, Math.min(90000, Math.max(pingMs * 2 + 5000, pingMs * 3)));
        if (frame?.type === 'relay-pong') continue;
        if (frame?.type === 'relay-incoming' && typeof frame.session === 'string' && SESSION.test(frame.session)) { void this.acceptSession(frame.session); continue; }
        throw new Error('Invalid directory frame');
      }
    } finally {
      if (ping) clearInterval(ping);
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
      try {
        socket = await connectPeerDirect(this.identity, this.endpoint.fingerprint, this.endpoint.host, this.endpoint.port);
        await writeFrame(socket, { type: 'account', version: 1, op: 'relay-accept', payload: { session } });
        const reply = await readFrame(socket, 4096, 20000);
        answered = reply !== null && reply !== undefined;
        if (reply?.type !== 'account-result' || reply.data?.spliced !== true || this.stopped) throw new Error('Relay session refused');
        this.inject(socket);
        return;
      } catch {
        socket?.destroy();
        if (answered || Date.now() > deadline) return;
        await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
  }
}

/** Friend side: the second route connectPeer() uses when the group's host PC cannot be reached directly. */
export function directoryRouteFallback(endpoint: AccountEndpoint): PeerRouteFallback {
  const attemptConnect = async (identity: PeerIdentity, fingerprint: string): Promise<TLSSocket> => {
    const socket = await connectPeerDirect(identity, endpoint.fingerprint, endpoint.host, endpoint.port);
    try {
      await writeFrame(socket, { type: 'account', version: 1, op: 'relay-connect', payload: { fingerprint } });
      const reply = await readFrame(socket, 4096, 25000);
      if (reply?.type === 'account-error') {
        const message = typeof reply.message === 'string' ? reply.message.slice(0, 200) : 'refused';
        throw new PeerTransportError('PEER_DISCONNECTED', message === UNSUPPORTED ? 'the SeedHost directory cannot relay group connections yet' : message);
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
      // A host PC reconnecting to the directory leaves a ~250 ms gap; retry once silently before reporting offline.
      const msg = String((error as Error)?.message ?? '');
      if (error instanceof PeerTransportError && error.code === 'PEER_DISCONNECTED' && (msg === HOST_OFFLINE_MESSAGE || /did not answer in time/i.test(msg))) {
        await new Promise((resolve) => setTimeout(resolve, 350));
        return attemptConnect(identity, fingerprint);
      }
      throw error;
    }
  };
}
