import { createHash, timingSafeEqual, X509Certificate } from "node:crypto";
import { createServer, connect, type TLSSocket } from "node:tls";
import { isIP, createServer as createTcpServer, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { generate } from "selfsigned";

export interface PeerIdentity {
  keyPem: string;
  certPem: string;
  /** SHA256 of the DER certificate, encoded as exactly 64 lowercase hex digits. */
  fingerprint: string;
}

export async function createIdentity(): Promise<PeerIdentity> {
  const pems = await generate([{ name: "commonName", value: "SeedHost" }], {
    keyType: "ec",
    curve: "P-256",
    algorithm: "sha256",
    extensions: [
      { name: "basicConstraints", cA: false, critical: true },
      { name: "keyUsage", digitalSignature: true, critical: true },
      { name: "extKeyUsage", serverAuth: true, clientAuth: true },
    ],
  });
  return {
    keyPem: pems.private,
    certPem: pems.cert,
    fingerprint: createHash("sha256").update(new X509Certificate(pems.cert).raw).digest("hex"),
  };
}

const ACCEPTED = Buffer.from("SeedHost/1\n", "ascii");
// Fixed-size, token-free admission refusal. Only interpreted after the server pin is checked.
const REFUSED = Buffer.from("SeedHost/!\n", "ascii");
const HANDSHAKE_TIMEOUT_MS = 5000;
const RELAYED_HANDSHAKE_TIMEOUT_MS = 12000;
const FRAME_TIMEOUT_MS = 5000;
const MAX_FRAME_BYTES = 1048576;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const verifiedSockets = new WeakSet<TLSSocket>();
const inviteSockets = new WeakSet<TLSSocket>();

/** Typed transport failures are distinct from pin/protocol/authorization refusals. */
export class PeerTransportError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'PeerTransportError'; }
}
export function isRetryablePeerError(error: unknown): boolean {
  if (error instanceof PeerTransportError) {
    if (error.code === 'PEER_HOST_OFFLINE') return false;
    return ['PEER_HANDSHAKE_TIMEOUT', 'PEER_FRAME_TIMEOUT', 'PEER_DISCONNECTED'].includes(error.code);
  }
  return error instanceof Error && ['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN'].includes((error as NodeJS.ErrnoException).code ?? '');
}

/** Narrow bootstrap capability: never usable by ordinary framing or snapshot transfers. */
function requireInviteSocket(socket: TLSSocket): void {
  if (!inviteSockets.has(socket) && !verifiedSockets.has(socket)) throw new Error('Socket has not been invite-gate verified');
}

function requireVerified(socket: TLSSocket): void {
  if (!verifiedSockets.has(socket)) throw new Error("Socket has not been peer-pin verified");
}

export function isVerifiedPeerSocket(socket: TLSSocket): boolean { return verifiedSockets.has(socket); }

function pinBytes(fingerprint: string): Buffer {
  if (typeof fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(fingerprint)) {
    throw new Error("Fingerprint must be exactly 64 lowercase SHA256 hex digits");
  }
  return Buffer.from(fingerprint, "hex");
}

/** The connecting client's address. Behind a trusted PROXY-protocol forwarder (Tailscale Funnel) this is the
 *  real remote client the forwarder reported, never a value an arbitrary peer could claim. */
export function peerClientAddress(socket: TLSSocket): string {
  return (socket as TLSSocket & { seedhostClientAddress?: string }).seedhostClientAddress ?? socket.remoteAddress ?? 'unknown';
}
const PROXY_V1_MAX = 107;
const normalizeAddress = (address: string | undefined) => (address ?? '').replace(/^::ffff:/, '');
/** Reads an optional PROXY protocol v1 line. Bytes that are not a PROXY header are pushed back untouched. */
function readProxyHeader(raw: Socket, timeoutMs = 5000): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let buffered = Buffer.alloc(0);
    let settled = false;
    const timer = setTimeout(() => finish(new Error('PROXY header timed out')), timeoutMs);
    timer.unref?.();
    const finish = (error: Error | null, client: string | null = null, rest = Buffer.alloc(0)) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      raw.removeListener('data', onData);
      raw.removeListener('end', onEnd);
      raw.removeListener('close', onClose);
      raw.removeListener('error', onError);
      if (error) { reject(error); return; }
      raw.pause();
      if (rest.length) raw.unshift(rest);
      resolve(client);
    };
    const onEnd = () => finish(new Error('Connection closed before the PROXY header'));
    const onClose = () => finish(new Error('Connection closed before the PROXY header'));
    const onError = (error: Error) => finish(error);
    const onData = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      const prefix = Buffer.from('PROXY ');
      if (!buffered.subarray(0, Math.min(prefix.length, buffered.length)).equals(prefix.subarray(0, Math.min(prefix.length, buffered.length)))) {
        finish(null, null, buffered); return; // Direct TLS from a trusted local source: no header.
      }
      const end = buffered.indexOf('\r\n');
      if (end === -1) { if (buffered.length > PROXY_V1_MAX) finish(new Error('Invalid PROXY header')); return; }
      const parts = buffered.subarray(0, end).toString('ascii').split(' ');
      const rest = buffered.subarray(end + 2);
      if (parts[1] === 'UNKNOWN') { finish(null, null, rest); return; }
      if (parts.length !== 6 || !['TCP4', 'TCP6'].includes(parts[1]!) || isIP(parts[2]!) === 0) { finish(new Error('Invalid PROXY header')); return; }
      finish(null, parts[2]!, rest);
    };
    raw.on('data', onData);
    raw.once('end', onEnd);
    raw.once('close', onClose);
    raw.once('error', onError);
    if (raw.destroyed) onClose();
  });
}

export async function listenPeer(
  identity: PeerIdentity,
  trustedFingerprints: string[],
  onConnection: (socket: TLSSocket, fingerprint: string) => void,
  { host = "127.0.0.1", port = 0, authorizeCertificate, maxConnections, maxHandshakes, proxyProtocolFrom }: {
    host?: string; port?: number;
    /** Accept a PROXY v1 header ONLY from these source addresses (a local Tailscale Funnel forwarder). */
    proxyProtocolFrom?: string[];
    /** Optional pre-TLS socket cap for publicly reachable account services. */
    maxConnections?: number;
    /** Optional cap on network sockets that have not finished their TLS handshake yet (excess ones close at once). */
    maxHandshakes?: number;
    /** Checked anew per connection. 'invite' permits only invite framing, not ordinary transfers. */
    authorizeCertificate?: (fingerprint: string) => Promise<'trusted' | 'invite' | false>;
  } = {},
): Promise<{ host: string; port: number; close: () => Promise<void>; inject: (socket: Duplex) => void }> {
  if (maxConnections !== undefined && (!Number.isInteger(maxConnections) || maxConnections < 1 || maxConnections > 10000)) throw new Error('Invalid connection limit');
  if (maxHandshakes !== undefined && (!Number.isInteger(maxHandshakes) || maxHandshakes < 1 || maxHandshakes > 10000)) throw new Error('Invalid handshake limit');
  const trustedPins = trustedFingerprints.map(pinBytes);
  if (proxyProtocolFrom !== undefined && (!Array.isArray(proxyProtocolFrom) || proxyProtocolFrom.some(address => isIP(normalizeAddress(address)) === 0))) throw new Error('Invalid PROXY protocol source list');
  const proxySources = new Set((proxyProtocolFrom ?? []).map(normalizeAddress));
  const clientAddresses = new Map<string, { raw: Socket; address: string }>();
  const connectionKey = (socket: Socket) => `${normalizeAddress(socket.remoteAddress)}|${socket.remotePort}`;
  const sockets = new Set<Socket>();
  // Network sockets still before their completed TLS handshake, keyed like clientAddresses (unique per live TCP connection).
  const unfinished = new Map<string, Socket>();
  const injected = new WeakSet<object>();
  let stopping = false;
  let closing: Promise<void> | undefined;
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    if (stopping) socket.destroy();
  };
  const server = createServer({
    key: identity.keyPem,
    cert: identity.certPem,
    minVersion: "TLSv1.2",
    handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
    requestCert: true,
    // Self-signed leaves are accepted ONLY behind the mandatory raw-certificate pin gate below.
    rejectUnauthorized: false,
  }, (socket) => {
    track(socket);
    if (typeof socket.setNoDelay === "function") socket.setNoDelay(true);
    const connKey = connectionKey(socket);
    if (unfinished.get(connKey)) unfinished.delete(connKey);
    if (stopping) return;
    socket.on("error", () => {});
    const forwarded = clientAddresses.get(connKey);
    if (forwarded !== undefined) { clientAddresses.delete(connKey); (socket as TLSSocket & { seedhostClientAddress?: string }).seedhostClientAddress = forwarded.address; }
    // Certificate possession is authenticated by TLS; capability is decided before the callback.
    const raw = socket.getPeerCertificate().raw;
    if (!raw) { socket.destroy(); return; }
    const hash = createHash("sha256").update(raw).digest();
    const fingerprint = hash.toString("hex");
    void (async () => {
      const access = authorizeCertificate ? await authorizeCertificate(fingerprint)
        : trustedPins.some((pin) => timingSafeEqual(pin, hash)) ? 'trusted' : false;
      if (stopping || socket.destroyed) { socket.destroy(); return; }
      if (!access) {
        socket.write(REFUSED);
        // Legitimate peers read REFUSED and close immediately; stalled attackers are force-reset after 1 s.
        const killer = setTimeout(() => {
          const inner = (socket as unknown as { _handle?: { _parentWrap?: Socket & { _handle?: { reset?: (cb: () => void) => void } } }; _parent?: Socket })._handle?._parentWrap
            ?? (socket as unknown as { _parent?: Socket & { _handle?: { reset?: (cb: () => void) => void } } })._parent;
          if (inner?._handle && typeof inner._handle.reset === 'function') {
            try { inner._handle.reset(() => {}); } catch { /* fall through */ }
          } else if (inner && typeof inner.resetAndDestroy === 'function') {
            try { inner.resetAndDestroy(); } catch { inner.destroy(); }
          }
          socket.destroy();
        }, 1000);
        killer.unref?.();
        socket.once("close", () => clearTimeout(killer));
        return;
      }
      socket.disableRenegotiation();
      if (access === 'trusted') verifiedSockets.add(socket);
      else inviteSockets.add(socket);
      socket.write(ACCEPTED);
      onConnection(socket, fingerprint);
    })().catch(() => socket.destroy());
  });
  server.on("connection", track);
  server.on("tlsClientError", (_error, socket) => socket.destroy());
  const gateHandshake = (raw: Socket): (() => void) | null => {
    if (maxHandshakes === undefined || injected.has(raw)) return () => {};
    const key = connectionKey(raw);
    if (unfinished.size >= maxHandshakes) { raw.destroy(); return null; }
    unfinished.set(key, raw);
    const release = () => { if (unfinished.get(key) === raw) unfinished.delete(key); };
    raw.once("close", release);
    raw.once("error", release);
    return release;
  };
  // With PROXY support a plain TCP front accepts, strips the forwarder's header, then hands the socket to TLS.
  const front = proxySources.size || maxHandshakes !== undefined ? createTcpServer((raw) => {
    track(raw); raw.on("error", () => {});
    raw.setNoDelay(true);
    if (stopping) { raw.destroy(); return; }
    const releaseHandshake = gateHandshake(raw);
    if (!releaseHandshake) return;
    const rawKey = connectionKey(raw);
    if (!proxySources.has(normalizeAddress(raw.remoteAddress))) {
      clientAddresses.delete(rawKey);
      server.emit("connection", raw);
      return;
    }
    readProxyHeader(raw).then((client) => {
      if (stopping || raw.destroyed) { releaseHandshake(); raw.destroy(); return; }
      if (client) {
        // Capture connectionKey BEFORE close (remoteAddress/remotePort become undefined on close).
        clientAddresses.set(rawKey, { raw, address: normalizeAddress(client) });
        raw.once("close", () => { if (clientAddresses.get(rawKey)?.raw === raw) clientAddresses.delete(rawKey); });
      } else {
        clientAddresses.delete(rawKey);
      }
      server.emit("connection", raw); raw.resume();
    }, () => { releaseHandshake(); raw.destroy(); });
  }) : server;
  if (maxConnections !== undefined) front.maxConnections = maxConnections;
  await new Promise<void>((resolve, reject) => {
    front.once("error", reject);
    front.listen(port, host, () => {
      front.removeListener("error", reject);
      resolve();
    });
  });
  const address = front.address();
  if (!address || typeof address === "string") throw new Error("Peer listener has no TCP address");
  return {
    host: address.address,
    port: address.port,
    // A connection that arrived another way (the SeedHost directory's relayed splice) gets the exact same TLS
    // handshake, certificate pin gate and admission checks as a direct one.
    inject: (socket: Duplex) => {
      if (stopping) { socket.destroy(); return; }
      socket.on("error", () => {});
      const adapter = gracefulStream(socket);
      injected.add(adapter);
      server.emit("connection", adapter);
    },
    close: () => {
      if (!closing) {
        stopping = true;
        clientAddresses.clear();
        unfinished.clear();
        closing = new Promise<void>((resolve, reject) => {
          front.close((error) => error ? reject(error) : resolve());
          for (const socket of sockets) socket.destroy();
        });
      }
      return closing;
    },
  };
}

/** Optional second route: when a direct connection cannot be made, ask a rendezvous (the SeedHost account
 *  directory) for a raw byte splice to the pinned peer. The pinned TLS handshake then runs end to end over it,
 *  so the rendezvous only ever carries ciphertext and can neither read nor impersonate either side. */
export type PeerRouteFallback = (identity: PeerIdentity, expectedFingerprint: string) => Promise<Duplex | null>;
let routeFallback: PeerRouteFallback | undefined;
/** Peers that were last reached only through the fallback: try it first for a while instead of paying a direct timeout. */
const preferFallback = new Map<string, number>();
const PREFER_FALLBACK_MS = 10 * 60_000;
const LOOPBACK_FALLBACK_MS = 60_000;
export function setPeerRouteFallback(fallback: PeerRouteFallback | undefined): void { routeFallback = fallback; preferFallback.clear(); }
/**
 * Groups served by a helper in THIS process (this PC runs the group, for example because it keeps the group online),
 * by group fingerprint. The app reaches them here directly, whatever route it saved: after a group moved to this PC its
 * saved route still names the old PC, and a detour through the internet directory back to this same PC is slow and
 * fragile. Returns the function that removes the registration (only its own).
 */
const localPeers = new Map<string, { host: string; port: number }>();
export function registerLocalPeer(fingerprint: string, endpoint: { host: string; port: number }): () => void {
  const entry = { host: /^(0\.0\.0\.0|::|\[::\])$/.test(endpoint.host) ? '127.0.0.1' : endpoint.host, port: endpoint.port };
  localPeers.set(fingerprint, entry);
  preferFallback.delete(fingerprint);
  return () => { if (localPeers.get(fingerprint) === entry) localPeers.delete(fingerprint); };
}
const LOOPBACK_HOST = /^(localhost|127(?:\.\d{1,3}){3}|::1|\[::1\])$/i;
/** A different PC (another identity) answered at the address: the pinned peer is not there. Searches wrapped causes. */
export function wrongPeerAnswered(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== 'object' || depth > 6) return false;
  if ((error as { code?: unknown }).code === 'PEER_PIN_MISMATCH') return true;
  const nested = (error as AggregateError).errors;
  return wrongPeerAnswered((error as Error).cause, depth + 1) || (Array.isArray(nested) && nested.some((entry) => wrongPeerAnswered(entry, depth + 1)));
}
/** Only "could not reach it" failures use the second route. A refusal, wrong pin or protocol error is definitive. */
export function isPeerRouteFailure(error: unknown): boolean {
  if (error instanceof PeerTransportError) return error.code === 'PEER_HANDSHAKE_TIMEOUT' || error.code === 'PEER_DISCONNECTED' || error.code === 'PEER_HOST_OFFLINE';
  return error instanceof Error && ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'ENOTFOUND', 'EADDRNOTAVAIL', 'ENETDOWN', 'EHOSTDOWN'].includes((error as NodeJS.ErrnoException).code ?? '');
}

export async function connectPeer(
  identity: PeerIdentity, expectedFingerprint: string, host: string, port: number,
): Promise<TLSSocket> {
  const local = localPeers.get(expectedFingerprint);
  if (local) {
    try { return await connectPeerDirect(identity, expectedFingerprint, local.host, local.port); }
    catch (error) { if (!isPeerRouteFailure(error)) throw error; }
  }
  const fallback = routeFallback;
  if (!fallback) return connectPeerDirect(identity, expectedFingerprint, host, port);
  const loopback = LOOPBACK_HOST.test(host);
  const viaFallback = async (): Promise<TLSSocket | null> => {
    const outer = await fallback(identity, expectedFingerprint);
    return outer ? connectPeerOver(identity, expectedFingerprint, outer) : null;
  };
  const unreachable = (directError: unknown, relayError: unknown) => new PeerTransportError(relayError instanceof PeerTransportError ? relayError.code : 'PEER_DISCONNECTED',
    `Couldn’t reach the other PC directly (${(directError as Error).message}) or through the SeedHost directory (${(relayError as Error).message}).`);
  if ((preferFallback.get(expectedFingerprint) ?? 0) > Date.now()) {
    let relayError: unknown;
    try {
      const relayed = await viaFallback();
      if (relayed) {
        // Refresh the remembered relayed route while it keeps working so friends never hit recurring 5 s direct stalls.
        preferFallback.set(expectedFingerprint, Date.now() + (loopback ? LOOPBACK_FALLBACK_MS : PREFER_FALLBACK_MS));
        return relayed;
      }
    }
    catch (error) { if (!isPeerRouteFailure(error)) throw error; relayError = error; }
    preferFallback.delete(expectedFingerprint);
    try { return await connectPeerDirect(identity, expectedFingerprint, host, port); }
    catch (directError) {
      if (relayError === undefined || !isPeerRouteFailure(directError)) throw directError;
      // Direct is still unreachable too: remember fallback briefly so retries don't stall on the dead direct route again.
      preferFallback.set(expectedFingerprint, Date.now() + LOOPBACK_FALLBACK_MS);
      throw unreachable(directError, relayError);
    }
  }
  try { return await connectPeerDirect(identity, expectedFingerprint, host, port); }
  catch (directError) {
    if (!isPeerRouteFailure(directError)) throw directError;
    let relayed: TLSSocket | null;
    try { relayed = await viaFallback(); }
    catch (relayError) { if (!isPeerRouteFailure(relayError)) throw relayError; throw unreachable(directError, relayError); }
    if (!relayed) throw directError;
    // Remember directory fallback so Windows never pays a 2 s loopback SYN-retry stall on every call after a group moved
    // away. If the group moves back to this PC, registerLocalPeer() clears preferFallback and hits the local fast path.
    preferFallback.set(expectedFingerprint, Date.now() + (loopback ? LOOPBACK_FALLBACK_MS : PREFER_FALLBACK_MS));
    return relayed;
  }
}

/** Direct TCP + pinned TLS only; never uses the fallback route (the rendezvous itself is reached this way). */
export async function connectPeerDirect(
  identity: PeerIdentity, expectedFingerprint: string, host: string, port: number,
): Promise<TLSSocket> {
  return establishPeer(identity, expectedFingerprint, { host, port });
}

/** The pinned peer handshake over an already-open byte stream (for example a relayed splice). */
export async function connectPeerOver(identity: PeerIdentity, expectedFingerprint: string, stream: Duplex): Promise<TLSSocket> {
  return establishPeer(identity, expectedFingerprint, { socket: gracefulStream(stream) });
}

/** TLS layered on another stream destroys that stream as soon as it closes, which can discard its final bytes (a
 *  refusal preface, the last frame, close_notify) still queued in the carrier. This adapter ends the carrier instead,
 *  so everything written is delivered before the carrier closes. On an error destroy, tear down immediately. */
function gracefulStream(carrier: Duplex): Duplex {
  let ended = false;
  let timer: NodeJS.Timeout | undefined;
  const detachIO = () => {
    carrier.off("data", onData);
    carrier.off("end", onEnd);
  };
  const cleanup = () => {
    clearTimeout(timer);
    timer = undefined;
    detachIO();
    carrier.off("error", onError);
    carrier.off("close", onClose);
  };
  const finish = (immediate: boolean) => {
    if (immediate) {
      ended = true;
      clearTimeout(timer);
      timer = undefined;
      detachIO();
      if (!carrier.destroyed) carrier.destroy();
      if (carrier.closed) cleanup();
      return;
    }
    if (ended || carrier.destroyed) return;
    ended = true;
    carrier.end();
    timer = setTimeout(() => { if (!carrier.destroyed) carrier.destroy(); }, 2000);
    timer.unref?.();
  };
  const adapter = new Duplex({
    read() { carrier.resume(); },
    write(chunk, encoding, callback) {
      if (carrier.destroyed || carrier.writableEnded) { callback(new PeerTransportError('PEER_DISCONNECTED', 'Relayed connection closed')); return; }
      carrier.write(chunk, encoding, callback);
    },
    final(callback) { finish(false); callback(); },
    destroy(error, callback) { finish(Boolean(error)); callback(error); },
  }) as Duplex & { destroyImmediate?: () => void };
  adapter.destroyImmediate = () => finish(true);
  const onData = (chunk: Buffer) => { if (!adapter.push(chunk)) carrier.pause(); };
  const onEnd = () => adapter.push(null);
  const onError = (error: Error) => { if (!adapter.destroyed) adapter.destroy(error); };
  const onClose = () => { cleanup(); if (!adapter.destroyed) adapter.destroy(); };
  carrier.on("data", onData);
  carrier.once("end", onEnd);
  carrier.on("error", onError);
  carrier.once("close", onClose);
  carrier.resume();
  return adapter;
}

function establishPeer(identity: PeerIdentity, expectedFingerprint: string, target: { host: string; port: number } | { socket: Duplex }): Promise<TLSSocket> {
  const expectedPin = pinBytes(expectedFingerprint);
  return new Promise<TLSSocket>((resolve, reject) => {
    const socket = connect({
      ...('socket' in target ? { socket: target.socket } : { host: target.host, port: target.port,
        // Public TLS ingress routes by DNS SNI; authentication still uses the raw certificate pin below.
        ...(isIP(target.host) === 0 ? { servername: target.host } : {}) }),
      key: identity.keyPem, cert: identity.certPem,
      minVersion: "TLSv1.2", rejectUnauthorized: false,
    });
    if ('host' in target && typeof socket.setNoDelay === "function") socket.setNoDelay(true);
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener("error", fail);
      socket.removeListener("end", disconnected);
      socket.removeListener("close", disconnected);
      socket.removeListener("readable", accepted);
      socket.removeListener("secureConnect", secured);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if ('socket' in target) (target.socket as Duplex & { destroyImmediate?: () => void }).destroyImmediate?.();
      socket.destroy(error);
      reject(error);
    };
    const disconnected = () => fail(new PeerTransportError('PEER_DISCONNECTED', "Peer disconnected before client acceptance"));
    const accepted = () => {
      if (settled) return;
      // Exact-size reads preserve application bytes coalesced with the acceptance preface.
      const response = socket.read(ACCEPTED.length) as Buffer | null;
      if (!response) return;
      if (response.length !== ACCEPTED.length) {
        fail(new PeerTransportError('PEER_DISCONNECTED', 'Truncated peer acceptance preface'));
        return;
      }
      if (response.equals(REFUSED)) {
        fail(new PeerTransportError('PEER_AUTHORIZATION_DENIED', 'Peer refused admission; connection closed'));
        return;
      }
      if (!response.equals(ACCEPTED)) { fail(new Error("Peer rejected the transport protocol")); return; }
      settled = true;
      cleanup();
      verifiedSockets.add(socket);
      resolve(socket);
    };
    // A relayed splice crosses the internet twice (and the rendezvous's ingress): allow it a little longer.
    const timer = setTimeout(() => fail(new PeerTransportError('PEER_HANDSHAKE_TIMEOUT', "Peer handshake timed out")), 'socket' in target ? RELAYED_HANDSHAKE_TIMEOUT_MS : HANDSHAKE_TIMEOUT_MS);
    socket.on("error", () => {});
    socket.once("error", fail);
    socket.once("end", disconnected);
    socket.once("close", disconnected);
    function secured() {
      if (settled) return;
      const raw = socket.getPeerCertificate().raw;
      const fingerprint = raw && createHash("sha256").update(raw).digest();
      if (!fingerprint || !timingSafeEqual(fingerprint, expectedPin)) {
        fail(Object.assign(new Error("Server certificate fingerprint does not match the expected pin"), { code: 'PEER_PIN_MISMATCH' }));
        return;
      }
      socket.disableRenegotiation();
      socket.on("readable", accepted);
      accepted();
    }
    socket.once("secureConnect", secured);
  });
}

const writeQueues = new WeakMap<TLSSocket, Promise<void>>();

// One active reader/writer per direction: no competing reads or accumulating event listeners.
function serialize<T>(queues: WeakMap<TLSSocket, Promise<void>>, socket: TLSSocket, work: () => Promise<T>): Promise<T> {
  const result = (queues.get(socket) ?? Promise.resolve()).then(work);
  queues.set(socket, result.then(() => {}, () => {}));
  return result;
}

/** Whole-frame completion deadline (not inactivity); ordinary controls retain the 5 s default. */
export async function writeFrame(socket: TLSSocket, value: unknown, timeoutMs = FRAME_TIMEOUT_MS): Promise<void> {
  requireVerified(socket);
  validateFrameTimeout(timeoutMs);
  return writeCheckedFrame(socket, value, timeoutMs);
}

export async function writeBinaryFrame(socket: TLSSocket, payload: Buffer, timeoutMs = FRAME_TIMEOUT_MS): Promise<void> {
  requireVerified(socket);
  validateFrameTimeout(timeoutMs);
  if (!Buffer.isBuffer(payload) || payload.length < 1 || payload.length > MAX_FRAME_BYTES) {
    throw new RangeError("Binary frame must be 1 to 1048576 bytes");
  }
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(payload.length, 0);
  return serialize(writeQueues, socket, () => writeFramedParts(socket, header, payload, timeoutMs));
}

export async function writeInviteFrame(socket: TLSSocket, value: unknown): Promise<void> {
  requireInviteSocket(socket);
  if (Buffer.byteLength(JSON.stringify(value)) > 4096) throw new RangeError('Invite frame exceeds the bootstrap byte limit');
  return writeCheckedFrame(socket, value);
}

function writeCheckedFrame(socket: TLSSocket, value: unknown, timeoutMs = FRAME_TIMEOUT_MS): Promise<void> {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  if (body.length > MAX_FRAME_BYTES) throw new Error("Frame exceeds the one-MiB byte limit");
  const packet = Buffer.allocUnsafe(4 + body.length);
  packet.writeUInt32BE(body.length, 0);
  body.copy(packet, 4);
  return serialize(writeQueues, socket, () => writePacket(socket, packet, timeoutMs));
}

function writeFramedParts(socket: TLSSocket, header: Buffer, payload: Buffer, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener("error", fail);
      socket.removeListener("close", disconnected);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(error);
    };
    const disconnected = () => fail(new PeerTransportError('PEER_DISCONNECTED', "Peer disconnected during a frame write"));
    const timer = setTimeout(() => fail(new PeerTransportError('PEER_FRAME_TIMEOUT', "Frame write timed out")), timeoutMs);
    socket.once("error", fail);
    socket.once("close", disconnected);
    if (socket.destroyed || !socket.writable || socket.writableEnded) { disconnected(); return; }
    let headerFailed = false;
    try {
      socket.cork();
      try {
        socket.write(header, (error) => {
          if (error) { headerFailed = true; fail(error); }
        });
        socket.write(payload, (error) => {
          if (error) { fail(error); return; }
          if (headerFailed || settled) return;
          settled = true;
          cleanup();
          resolve();
        });
      } finally {
        socket.uncork();
      }
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

function writePacket(socket: TLSSocket, packet: Buffer, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener("error", fail);
      socket.removeListener("close", disconnected);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(error);
    };
    const disconnected = () => fail(new PeerTransportError('PEER_DISCONNECTED', "Peer disconnected during a frame write"));
    const timer = setTimeout(() => fail(new PeerTransportError('PEER_FRAME_TIMEOUT', "Frame write timed out")), timeoutMs);
    socket.once("error", fail);
    socket.once("close", disconnected);
    if (socket.destroyed || !socket.writable || socket.writableEnded) { disconnected(); return; }
    socket.write(packet, (error) => {
      if (error) { fail(error); return; }
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    });
  });
}

const readQueues = new WeakMap<TLSSocket, Promise<void>>();

export async function readFrame(socket: TLSSocket, maxBytes = 1048576, timeoutMs = FRAME_TIMEOUT_MS): Promise<any> {
  requireVerified(socket);
  return readCheckedFrame(socket, maxBytes, timeoutMs);
}

export async function readBinaryFrame(socket: TLSSocket, maxBytes = MAX_FRAME_BYTES, timeoutMs = FRAME_TIMEOUT_MS): Promise<Buffer> {
  requireVerified(socket);
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_FRAME_BYTES) {
    throw new RangeError("maxBytes must be an integer between 1 and 1048576");
  }
  validateFrameTimeout(timeoutMs);
  return serialize(readQueues, socket, () => readOneBinaryFrame(socket, maxBytes, timeoutMs));
}

export async function readInviteFrame(socket: TLSSocket, maxBytes = 4096, timeoutMs = FRAME_TIMEOUT_MS): Promise<any> {
  requireInviteSocket(socket);
  if (maxBytes > 4096) throw new RangeError('Invite frame exceeds the bootstrap byte limit');
  return readCheckedFrame(socket, maxBytes, timeoutMs);
}

function validateFrameTimeout(timeoutMs: number): void {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120000) {
    throw new RangeError("timeoutMs must be finite, positive, and at most 120000");
  }
}

function readCheckedFrame(socket: TLSSocket, maxBytes: number, timeoutMs: number): Promise<any> {
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_FRAME_BYTES) {
    throw new RangeError("maxBytes must be an integer between 1 and 1048576");
  }
  validateFrameTimeout(timeoutMs);
  return serialize(readQueues, socket, () => readOneFrame(socket, maxBytes, timeoutMs));
}

function readOneBinaryFrame(socket: TLSSocket, maxBytes: number, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let length: number | undefined;
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener("readable", pump);
      socket.removeListener("end", disconnected);
      socket.removeListener("close", disconnected);
      socket.removeListener("error", fail);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(error);
    };
    const missing = () => {
      if (socket.destroyed || socket.readableEnded) fail(new PeerTransportError('PEER_DISCONNECTED', "Peer disconnected during a frame"));
    };
    const pump = () => {
      if (settled) return;
      try {
        if (length === undefined) {
          const header = socket.read(4) as Buffer | null;
          if (!header) { missing(); return; }
          if (header.length !== 4) throw new PeerTransportError('PEER_DISCONNECTED', "Truncated frame header");
          length = header.readUInt32BE(0);
          if (length === 0) throw new Error("Empty frame is not valid");
          if (length > maxBytes) throw new Error("Frame exceeds the configured byte limit");
        }
        const body = socket.read(length) as Buffer | null;
        if (!body) { missing(); return; }
        if (body.length !== length) throw new PeerTransportError('PEER_DISCONNECTED', "Truncated frame body");
        settled = true;
        cleanup();
        resolve(body);
      } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
    };
    const disconnected = () => {
      pump();
      if (!settled) fail(new PeerTransportError('PEER_DISCONNECTED', "Peer disconnected during a frame"));
    };
    const timer = setTimeout(() => fail(new PeerTransportError('PEER_FRAME_TIMEOUT', "Frame read timed out")), timeoutMs);
    socket.on("readable", pump);
    socket.once("end", disconnected);
    socket.once("close", disconnected);
    socket.once("error", fail);
    pump();
  });
}

function readOneFrame(socket: TLSSocket, maxBytes: number, timeoutMs: number): Promise<any> {
  return new Promise((resolve, reject) => {
    let length: number | undefined;
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener("readable", pump);
      socket.removeListener("end", disconnected);
      socket.removeListener("close", disconnected);
      socket.removeListener("error", fail);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(error);
    };
    const missing = () => {
      if (socket.destroyed || socket.readableEnded) fail(new PeerTransportError('PEER_DISCONNECTED', "Peer disconnected during a frame"));
    };
    const pump = () => {
      if (settled) return;
      try {
        if (length === undefined) {
          // Never drain the whole stream: later coalesced frames stay buffered with Node backpressure.
          const header = socket.read(4) as Buffer | null;
          if (!header) { missing(); return; }
          if (header.length !== 4) throw new PeerTransportError('PEER_DISCONNECTED', "Truncated frame header");
          length = header.readUInt32BE(0);
          if (length === 0) throw new Error("Empty frame is not valid JSON");
          if (length > maxBytes) throw new Error("Frame exceeds the configured byte limit");
        }
        const body = socket.read(length) as Buffer | null;
        if (!body) { missing(); return; }
        if (body.length !== length) throw new PeerTransportError('PEER_DISCONNECTED', "Truncated frame body");
        const value: unknown = JSON.parse(utf8Decoder.decode(body));
        settled = true;
        cleanup();
        resolve(value);
      } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
    };
    const disconnected = () => {
      pump(); // Complete buffered frames still win over an EOF notification.
      if (!settled) fail(new PeerTransportError('PEER_DISCONNECTED', "Peer disconnected during a frame"));
    };
    const timer = setTimeout(() => fail(new PeerTransportError('PEER_FRAME_TIMEOUT', "Frame read timed out")), timeoutMs);
    socket.on("readable", pump);
    socket.once("end", disconnected);
    socket.once("close", disconnected);
    socket.once("error", fail);
    pump();
  });
}
