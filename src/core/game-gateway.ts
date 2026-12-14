import { createServer, connect, type Socket, type Server } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { connectPeer, isVerifiedPeerSocket, readFrame, writeFrame, type PeerIdentity } from './peer-transport.js';
import { relayRequest } from './relay-client.js';

export interface GatewayStatus { enabled: boolean; host: string | null; port: number | null; ready: boolean; detail: string }
type RelayEndpoint = { host: string; port: number; fingerprint: string };
export interface GameRoute { owner: string; generation: number; lineage: string }
export const MAX_GAME_CONNECTIONS = 32;
const MAX_STANDBY_TUNNELS = 4;
const TARGET_STANDBY_TUNNELS = 3;
const MAX_WAITING_PLAYERS = 8;
const DEFAULT_WAIT_TUNNEL_MS = 3000;
const HEALTH_CHECK_MS = 15000;
const sameRoute = (a: GameRoute | null, b: GameRoute): boolean => !!a && a.owner === b.owner && a.generation === b.generation && a.lineage === b.lineage;

async function discovery(identity: PeerIdentity, relay: RelayEndpoint): Promise<GatewayStatus & { route: GameRoute | null }> {
  const socket = await connectPeer(identity, relay.fingerprint, relay.host, relay.port);
  try {
    await writeFrame(socket, relayRequest('gateway-status'));
    const reply = await readFrame(socket, 4096, 15000);
    if (reply?.type === 'error') throw new Error(`Relay refused: ${String(reply.message).slice(0, 512)}`);
    if (reply?.type !== 'relay-gateway-status' || typeof reply.enabled !== 'boolean' || typeof reply.ready !== 'boolean' ||
        typeof reply.detail !== 'string' || reply.detail.length > 512 ||
        (reply.enabled ? typeof reply.host !== 'string' || !Number.isInteger(reply.port) || reply.port < 1 || reply.port > 65535
          : reply.host !== null || reply.port !== null || reply.ready)) throw new Error('Invalid gateway status');
    const route = reply.route ?? null;
    if (route && (typeof route.owner !== 'string' || !/^[a-f0-9]{64}$/.test(route.owner) ||
        !Number.isSafeInteger(route.generation) || route.generation < 1 || typeof route.lineage !== 'string' || !route.lineage || route.lineage.length > 128)) throw new Error('Invalid gateway route');
    return { enabled: reply.enabled, host: reply.host, port: reply.port, ready: reply.ready, detail: reply.detail, route };
  } finally { socket.destroy(); }
}
export async function gatewayStatus(identity: PeerIdentity, relay: RelayEndpoint): Promise<GatewayStatus> {
  const { route: _route, ...status } = await discovery(identity, relay);
  return status;
}

/** Duplex piping keeps Node's stream backpressure; errors explicitly close both endpoints.
 * https://nodejs.org/docs/latest-v22.x/api/stream.html#readablepipedestination-options */
function bridge(a: Socket, b: Socket, idleMs = 120000): void {
  const destroy = () => { a.destroy(); b.destroy(); };
  if (typeof a.setNoDelay === 'function') a.setNoDelay(true);
  if (typeof b.setNoDelay === 'function') b.setNoDelay(true);
  a.once('error', destroy); b.once('error', destroy);
  a.once('close', destroy); b.once('close', destroy);
  // Node emits timeout without closing; explicitly tear down both sockets.
  // https://nodejs.org/docs/latest-v22.x/api/net.html#socketsettimeouttimeout-callback
  a.setTimeout(idleMs, destroy); b.setTimeout(idleMs, destroy);
  a.pipe(b); b.pipe(a);
}
interface Tunnel { socket: TLSSocket; route: GameRoute; active: boolean; lease: NodeJS.Timeout; rejectEarlyData: () => void }
interface WaitingPlayer { route: GameRoute; resolve: (tunnel: Tunnel | null) => void; timer: NodeJS.Timeout }
export interface GameGatewayOptions { host?: string; port?: number; leaseMs?: number; idleMs?: number; waitTunnelMs?: number }

/** Raw player listener; route authority comes only from the relay's durable ledger. */
export class RelayGameGateway {
  private server?: Server;
  private readonly tunnels = new Set<Tunnel>();
  private readonly players = new Set<Socket>();
  private readonly waiters = new Set<WaitingPlayer>();
  private lastTunnel: { route: GameRoute; at: number } | null = null;
  private stopping = false;
  private closing?: Promise<void>;
  private timer?: NodeJS.Timeout;
  private validating?: Promise<void>;
  endpoint?: { host: string; port: number };
  private leaseMs = 15000;
  private idleMs = 120000;
  private waitTunnelMs = DEFAULT_WAIT_TUNNEL_MS;
  /** What players are told when nobody hosts (keep-this-group-online); absent: such players are just disconnected. */
  idleAnswer?: () => { motd: string; kick: string } | null;
  constructor(private readonly route: () => Promise<GameRoute | null>) {}

  async listen({ host = '127.0.0.1', port = 0, leaseMs = 15000, idleMs = 120000, waitTunnelMs = DEFAULT_WAIT_TUNNEL_MS }: GameGatewayOptions = {}): Promise<void> {
    if (this.server) throw new Error('Player gateway is already listening');
    if (!Number.isInteger(leaseMs) || leaseMs < 100 || leaseMs > 15000) throw new Error('Gateway lease must be 100–15000 ms');
    if (!Number.isInteger(idleMs) || idleMs < 100 || idleMs > 120000) throw new Error('Gateway idle timeout must be 100–120000 ms');
    if (!Number.isInteger(waitTunnelMs) || waitTunnelMs < 0 || waitTunnelMs > 10000) throw new Error('Gateway wait timeout must be 0–10000 ms');
    this.leaseMs = leaseMs; this.idleMs = idleMs; this.waitTunnelMs = waitTunnelMs;
    const server = createServer(player => {
      player.pause(); player.setNoDelay(true); player.on('error', () => {});
      if (this.stopping || this.players.size >= MAX_GAME_CONNECTIONS) { player.destroy(); return; }
      this.players.add(player); player.once('close', () => this.players.delete(player));
      void this.forward(player).catch(() => player.destroy());
    });
    server.maxConnections = MAX_GAME_CONNECTIONS;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => { server.off('error', reject); resolve(); });
    });
    this.server = server;
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Player listener has no address');
    this.endpoint = { host: address.address, port: address.port };
    // Only poll authority while active/standby tunnels or waiting players exist (zero disk churn when idle).
    this.timer = setInterval(() => { if (this.tunnels.size > 0 || this.waiters.size > 0) void this.validate(); }, 250);
    this.timer.unref?.();
  }

  /** Serial, fail-closed reread also notices membership changes by another CLI process. */
  validate(): Promise<void> {
    if (!this.validating) {
      this.validating = (async () => {
        let route: GameRoute | null = null;
        try { route = await this.route(); } catch { /* uncertain authority revokes all routes */ }
        if (this.stopping || !route || (this.lastTunnel && !sameRoute(route, this.lastTunnel.route))) {
          this.lastTunnel = null;
        }
        for (const t of this.tunnels) if (this.stopping || !sameRoute(route, t.route)) t.socket.destroy();
        for (const w of [...this.waiters]) {
          if (this.stopping || !sameRoute(route, w.route)) {
            this.waiters.delete(w);
            clearTimeout(w.timer);
            w.resolve(null);
          }
        }
      })().finally(() => { this.validating = undefined; });
    }
    return this.validating;
  }

  async status(): Promise<GatewayStatus & { route: GameRoute | null }> {
    const route = await this.route();
    const ready = !!route && [...this.tunnels].some(t => !t.active && !t.socket.destroyed && sameRoute(route, t.route));
    return { enabled: true, ...this.endpoint!, ready, route, detail: ready ? 'Player gateway is ready' : 'Waiting for the checked-out host tunnel' };
  }

  async register(socket: TLSSocket, source: string, generation: unknown, lineage: unknown): Promise<void> {
    if (!isVerifiedPeerSocket(socket) || !this.server || this.stopping) throw new Error('Player gateway is unavailable');
    const route = await this.route();
    if (!route || route.owner !== source || route.generation !== generation || route.lineage !== lineage) throw new Error('Gateway denied: no confirmed custody for this generation and lineage');
    if (this.stopping || this.tunnels.size >= MAX_GAME_CONNECTIONS) throw new Error('Gateway tunnel limit reached');
    const waiter = [...this.waiters].find(w => sameRoute(route, w.route));
    if (!waiter && [...this.tunnels].filter(t => !t.active && !t.socket.destroyed).length >= MAX_STANDBY_TUNNELS) throw new Error('Gateway tunnel limit reached');
    const tunnel: Tunnel = { socket, route, active: false, lease: setTimeout(() => socket.destroy(), this.leaseMs), rejectEarlyData: () => {} };
    const rejectEarlyData = () => { if (!tunnel.active && socket.readableLength > 0) socket.destroy(); };
    tunnel.rejectEarlyData = rejectEarlyData;
    socket.on('readable', rejectEarlyData);
    this.tunnels.add(tunnel); socket.once('close', () => { clearTimeout(tunnel.lease); this.tunnels.delete(tunnel); });
    this.lastTunnel = { route, at: Date.now() };
    await writeFrame(socket, { type: 'relay-tunnel-ready' });
    rejectEarlyData();
    if (socket.destroyed || this.stopping) return;
    // Hand straight to a player waiting during a burst/replenishment gap so they aren't falsely kicked.
    const matched = [...this.waiters].find(w => sameRoute(route, w.route));
    if (matched) {
      this.waiters.delete(matched);
      clearTimeout(matched.timer);
      tunnel.active = true;
      socket.off('readable', rejectEarlyData);
      clearTimeout(tunnel.lease);
      matched.resolve(tunnel);
    }
  }

  private waitForTunnel(route: GameRoute, player: Socket): Promise<Tunnel | null> {
    return new Promise<Tunnel | null>((resolve) => {
      let settled = false;
      const done = (tunnel: Tunnel | null) => {
        if (settled) { if (tunnel) tunnel.socket.destroy(); return; }
        settled = true;
        this.waiters.delete(waiter);
        clearTimeout(waiter.timer);
        player.off('close', onPlayerClose);
        resolve(tunnel);
      };
      const onPlayerClose = () => done(null);
      const waiter: WaitingPlayer = {
        route,
        resolve: done,
        timer: setTimeout(() => done(null), this.waitTunnelMs),
      };
      waiter.timer.unref?.();
      this.waiters.add(waiter);
      player.once('close', onPlayerClose);
    });
  }

  private async forward(player: Socket): Promise<void> {
    const route = await this.route();
    if (this.stopping || player.destroyed) { player.destroy(); return; }
    let tunnel = route ? [...this.tunnels].find(t => !t.active && !t.socket.destroyed && sameRoute(route, t.route)) : undefined;
    if (tunnel) {
      tunnel.active = true;
      tunnel.socket.off('readable', tunnel.rejectEarlyData);
      clearTimeout(tunnel.lease);
    } else if (route && this.waitTunnelMs > 0 && this.waiters.size < MAX_WAITING_PLAYERS) {
      // Only wait when the checked-out host has active or recently registered tunnels (e.g. player join burst or rotation).
      const hostRecentlyActive = [...this.tunnels].some(t => !t.socket.destroyed && sameRoute(route, t.route)) ||
        (this.lastTunnel !== null && sameRoute(route, this.lastTunnel.route) && Date.now() - this.lastTunnel.at <= Math.max(this.leaseMs + 5000, 20000));
      if (hostRecentlyActive) {
        const awaited = await this.waitForTunnel(route, player);
        if (awaited) tunnel = awaited;
      }
    }
    if (this.stopping || player.destroyed) { tunnel?.socket.destroy(); player.destroy(); return; }
    if (!tunnel) {
      const idle = this.idleAnswer?.();
      if (idle) await answerNobodyHosting(player, idle); else player.destroy();
      return;
    }
    player.once('close', () => tunnel!.socket.destroy());
    tunnel.socket.once('close', () => player.destroy());
    try {
      await writeFrame(tunnel.socket, { type: 'relay-tunnel-start' });
      if ((await readFrame(tunnel.socket, 4096)).type !== 'relay-tunnel-connected') throw new Error('Host tunnel did not connect');
      if (!sameRoute(await this.route(), route!) || this.stopping || player.destroyed) throw new Error('Gateway route changed');
      bridge(player, tunnel.socket, this.idleMs);
    } catch (error) { tunnel.socket.destroy(); throw error; }
  }

  async close(): Promise<void> {
    if (!this.closing) {
      this.stopping = true;
      clearInterval(this.timer);
      for (const w of [...this.waiters]) { this.waiters.delete(w); clearTimeout(w.timer); w.resolve(null); }
      for (const t of this.tunnels) t.socket.destroy();
      for (const p of this.players) p.destroy();
      this.closing = new Promise<void>((resolve, reject) => this.server ? this.server.close(e => e ? reject(e) : resolve()) : resolve());
      this.endpoint = undefined;
    }
    return this.closing;
  }
}

const varint = (value: number): Buffer => { const out: number[] = []; do { let byte = value & 0x7f; value >>>= 7; if (value) byte |= 0x80; out.push(byte); } while (value); return Buffer.from(out); };
const mcString = (text: string): Buffer => { const data = Buffer.from(text, 'utf8'); return Buffer.concat([varint(data.length), data]); };
const mcPacket = (id: number, body: Buffer): Buffer => { const payload = Buffer.concat([varint(id), body]); return Buffer.concat([varint(payload.length), payload]); };

/**
 * Answer one player connection as a tiny Minecraft "server" that only says nobody is hosting: the server list gets
 * `motd` with 0/0 players, a login gets `kick` as its disconnect reason. Reads at most 2 KiB for 5 s; anything that is
 * not a Minecraft handshake is simply closed. Never forwards bytes anywhere.
 */
export async function answerNobodyHosting(player: Socket, text: { motd: string; kick: string }): Promise<void> {
  player.resume();
  let buffered = Buffer.alloc(0);
  const deadline = setTimeout(() => player.destroy(), 5000);
  const readPacket = (from: number): { id: number; body: Buffer; next: number } | null => {
    let value = 0, shift = 0, at = from, byte: number;
    do { if (at >= buffered.length || shift > 21) return null; byte = buffered[at++]!; value |= (byte & 0x7f) << shift; shift += 7; } while (byte & 0x80);
    if (value < 1 || value > 1024) throw new Error('Not a Minecraft packet');
    if (at + value > buffered.length) return null;
    const body = buffered.subarray(at, at + value);
    return { id: body[0]!, body: body.subarray(1), next: at + value };
  };
  const nextState = (body: Buffer): number => body[body.length - 1]!; // The handshake ends with a one-byte VarInt state.
  try {
    let offset = 0, state = 0;
    for await (const chunk of player) {
      buffered = Buffer.concat([buffered, chunk as Buffer]);
      if (buffered.length > 2048) break;
      for (let packet = readPacket(offset); packet; packet = readPacket(offset)) {
        offset = packet.next;
        if (state === 0) {
          if (packet.id !== 0) throw new Error('Not a Minecraft handshake');
          state = nextState(packet.body);
          if (state !== 1 && state !== 2 && state !== 3) throw new Error('Unknown Minecraft state');
        } else if (state === 1 && packet.id === 0) {
          player.write(mcPacket(0, mcString(JSON.stringify({ version: { name: 'Seed Hosting', protocol: -1 }, players: { max: 0, online: 0 }, description: { text: text.motd } }))));
        } else if (state === 1 && packet.id === 1) {
          player.write(mcPacket(1, packet.body)); player.end(); return;
        } else if (state !== 1) {
          player.write(mcPacket(0, mcString(JSON.stringify({ text: text.kick })))); player.end(); return;
        }
      }
    }
  } catch { /* not Minecraft: closed below */ }
  finally { clearTimeout(deadline); if (!player.writableEnded) player.destroy(); }
}

/** Caller starts this only while safely owning and running its local server, and closes it before stop/park. */
export async function startHostGameGateway(identity: PeerIdentity, relay: RelayEndpoint, localPort: number,
  options: { expectedRoute?: { generation: number; lineage: string }; onStatus?: (status: { state: 'connecting' | 'ready' | 'error' | 'off'; detail: string }) => void } = {}): Promise<{ close: () => Promise<void> }> {
  if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) throw new Error('Local Minecraft port must be 1–65535');
  let stopped = false, idle = 0;
  let activeRoute: GameRoute | null = null;
  let lastDiscoveryAt = 0;
  let backoffMs = 250;
  let replenishTimer: NodeJS.Timeout | undefined;
  const sockets = new Set<Socket>();
  const work = new Set<Promise<void>>();
  const report = (state: 'connecting' | 'ready' | 'error' | 'off', detail: string) => {
    try { options.onStatus?.({ state, detail }); } catch { /* observers cannot own socket lifecycle */ }
  };
  const track = (socket: Socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); if (stopped) socket.destroy(); };
  const launch = (promise: Promise<void>) => { work.add(promise); void promise.finally(() => work.delete(promise)); };
  const scheduleReplenish = (delayMs: number, forceDiscovery = false) => {
    if (stopped) return;
    if (delayMs <= 0 && !forceDiscovery) {
      if (replenishTimer) { clearTimeout(replenishTimer); replenishTimer = undefined; }
      launch(tick(false));
      return;
    }
    if (replenishTimer) return;
    replenishTimer = setTimeout(() => {
      replenishTimer = undefined;
      if (!stopped) launch(tick(forceDiscovery));
    }, delayMs);
    replenishTimer.unref?.();
  };
  async function tunnel(route: GameRoute): Promise<void> {
    idle++;
    let standby = true;
    let becameReady = false;
    let errored = false;
    const leaveStandby = () => { if (standby) { standby = false; idle--; } };
    let socket: TLSSocket | undefined;
    let local: Socket | undefined;
    try {
      socket = await connectPeer(identity, relay.fingerprint, relay.host, relay.port); track(socket);
      if (stopped) return;
      await writeFrame(socket, { ...relayRequest('game-tunnel'), generation: route.generation, lineage: route.lineage });
      if ((await readFrame(socket, 4096, 15000)).type !== 'relay-tunnel-ready') throw new Error('Relay refused host tunnel');
      becameReady = true;
      backoffMs = 250;
      report('ready', 'Pinned host tunnel is ready');
      const start = await readFrame(socket, 4096, 20000);
      if (start.type !== 'relay-tunnel-start' || stopped) throw new Error('Invalid tunnel activation');
      leaveStandby();
      // Replenish immediately so bursts of players never starve the standby pool.
      scheduleReplenish(0);
      // No requested remote target is accepted. Only the configured Minecraft port on literal loopback.
      // https://nodejs.org/docs/latest-v22.x/api/net.html#netcreateconnectionoptions-connectlistener
      local = connect({ host: '127.0.0.1', port: localPort }); track(local); local.setNoDelay(true); local.on('error', () => {});
      const destination = local;
      socket.once('close', () => destination.destroy());
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { destination.destroy(); reject(new Error('Local Minecraft connection timed out')); }, 5000);
        const connected = () => { clearTimeout(timer); resolve(); };
        const failed = (error: Error) => { clearTimeout(timer); reject(error); };
        destination.once('connect', connected); destination.once('error', failed);
        destination.once('close', () => { clearTimeout(timer); reject(new Error('Local Minecraft connection closed')); });
      });
      if (stopped) { local.destroy(); return; }
      await writeFrame(socket, { type: 'relay-tunnel-connected' });
      bridge(socket, local);
      await new Promise<void>(resolve => socket!.once('close', resolve));
    } catch (error) {
      errored = true;
      if (!stopped) report('error', (error as Error).message.slice(0, 512));
    } finally {
      const wasStandby = standby;
      leaveStandby(); socket?.destroy(); local?.destroy();
      if (!stopped) {
        if (!becameReady && errored) {
          // Registration/connect failed: re-verify route after bounded backoff instead of hammering the relay/directory.
          activeRoute = null;
          const wait = backoffMs;
          backoffMs = Math.min(backoffMs * 2, 5000);
          scheduleReplenish(wait, true);
        } else if (idle < TARGET_STANDBY_TUNNELS) {
          // Standby lease expired or active player finished: replenish promptly without polling gateway-status.
          scheduleReplenish(wasStandby ? 30 : 0, false);
        }
      }
    }
  }
  let ticking = false;
  async function tick(forceDiscovery = false): Promise<void> {
    if (stopped || ticking) return;
    ticking = true;
    try {
      const needsDiscovery = forceDiscovery || !activeRoute || Date.now() - lastDiscoveryAt >= HEALTH_CHECK_MS;
      if (needsDiscovery) {
        const status = await discovery(identity, relay);
        if (stopped) return;
        if (!status.enabled || !status.route || status.route.owner !== identity.fingerprint) {
          activeRoute = null;
          report('off', status.detail);
          const wait = backoffMs;
          backoffMs = Math.min(backoffMs * 2, 5000);
          scheduleReplenish(wait, true);
          return;
        }
        if (options.expectedRoute && (status.route.generation !== options.expectedRoute.generation || status.route.lineage !== options.expectedRoute.lineage)) {
          activeRoute = null;
          for (const socket of sockets) socket.destroy();
          report('error', 'Confirmed gateway route does not match local ownership lineage/generation');
          return;
        }
        activeRoute = status.route;
        lastDiscoveryAt = Date.now();
        backoffMs = 250;
      }
      const route = activeRoute;
      if (!route) return;
      while (idle < TARGET_STANDBY_TUNNELS && work.size < MAX_GAME_CONNECTIONS && !stopped) launch(tunnel(route));
    } catch (error) {
      if (!stopped) {
        activeRoute = null;
        report('error', (error as Error).message.slice(0, 512));
        const wait = backoffMs;
        backoffMs = Math.min(backoffMs * 2, 5000);
        scheduleReplenish(wait, true);
      }
    } finally { ticking = false; }
  }
  report('connecting', 'Connecting pinned host tunnels');
  const timer = setInterval(() => launch(tick(true)), HEALTH_CHECK_MS);
  timer.unref?.();
  launch(tick(true));
  return { close: async () => {
    stopped = true; clearInterval(timer);
    if (replenishTimer) { clearTimeout(replenishTimer); replenishTimer = undefined; }
    for (const socket of sockets) socket.destroy();
    await Promise.all([...work]);
    report('off', 'Host gateway is closed');
  } };
}
