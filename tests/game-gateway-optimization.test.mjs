import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, connect } from 'node:net';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createIdentity, listenPeer, readFrame, writeFrame } from '../dist/src/core/peer-transport.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { OwnershipLedger } from '../dist/src/core/ownership.js';
import { RelayGameGateway, startHostGameGateway, gatewayStatus } from '../dist/src/core/game-gateway.js';

async function echoServer(t, prefix = '') {
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
    if (prefix) socket.write(prefix);
    socket.pipe(socket);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    for (const s of sockets) s.destroy();
    await new Promise(resolve => server.close(resolve));
  });
  return server.address().port;
}

async function readBytes(socket, length, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error('player bytes timeout')); }, timeoutMs);
    const pump = () => { const chunk = socket.read(length); if (chunk) { cleanup(); resolve(chunk); } };
    const cleanup = () => { clearTimeout(timer); socket.off('readable', pump); socket.off('close', closed); };
    const closed = () => { cleanup(); reject(new Error('player socket closed before bytes arrived')); };
    socket.on('readable', pump);
    socket.once('close', closed);
    pump();
  });
}

test('startHostGameGateway stops 500ms gateway-status polling once healthy and replenishes event-driven', { timeout: 20000 }, async (t) => {
  const hostId = await createIdentity();
  const relayId = await createIdentity();
  let statusCalls = 0;
  let tunnelCalls = 0;
  const openTunnels = new Set();
  const route = { owner: hostId.fingerprint, generation: 1, lineage: 'opt-lineage' };

  const listener = await listenPeer(relayId, [hostId.fingerprint], (socket) => {
    void (async () => {
      const req = await readFrame(socket, 4096);
      if (req.op === 'gateway-status') {
        statusCalls++;
        await writeFrame(socket, {
          type: 'relay-gateway-status', enabled: true, host: '127.0.0.1', port: 25566,
          ready: openTunnels.size > 0, detail: 'ready', route,
        });
        socket.end();
      } else if (req.op === 'game-tunnel') {
        tunnelCalls++;
        openTunnels.add(socket);
        socket.once('close', () => openTunnels.delete(socket));
        await writeFrame(socket, { type: 'relay-tunnel-ready' });
      }
    })().catch(() => socket.destroy());
  });
  t.after(async () => {
    for (const s of openTunnels) s.destroy();
    await listener.close();
  });

  const host = await startHostGameGateway(
    hostId,
    { host: listener.host, port: listener.port, fingerprint: relayId.fingerprint },
    await echoServer(t),
    { expectedRoute: { generation: 1, lineage: 'opt-lineage' } },
  );
  t.after(() => host.close());

  await delay(2600);
  assert.ok(tunnelCalls >= 2, `expected standby tunnels to open (got ${tunnelCalls})`);
  assert.ok(statusCalls <= 2, `expected <=2 gateway-status polls in 2.6 s instead of 500 ms storm (got ${statusCalls})`);
});

test('burst of 6 simultaneous players succeeds without kicking or falsely reporting nobody hosting', { timeout: 20000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'gw-burst-'));
  const hostId = await createIdentity();
  const relay = new RelayNode(root, await createIdentity(), { log() {}, name: 'BurstWorld' });
  await relay.open();
  await relay.trust('Host', hostId.fingerprint);
  await relay.setOwner(hostId.fingerprint);
  await relay.setAlwaysOn(hostId.fingerprint, 'address');
  await relay.listen({ host: '127.0.0.1', port: 0 });
  const ledger = new OwnershipLedger(path.join(root, 'ownership.sqlite'), relay.identity.fingerprint);
  await ledger.initialize('b'.repeat(64));
  const offer = await ledger.prepareTransfer(hostId.fingerprint, 'b'.repeat(64));
  await ledger.confirmTransfer(offer.id, hostId.fingerprint);
  await relay.listenGame({ host: '127.0.0.1', port: 0 });
  const peer = { ...relay.endpoint, fingerprint: relay.identity.fingerprint };
  const host = await startHostGameGateway(hostId, peer, await echoServer(t, 'OK:'));
  t.after(async () => {
    await host.close();
    await relay.close();
    await rm(root, { recursive: true, force: true });
  });

  for (let i = 0; i < 100 && !(await gatewayStatus(hostId, peer)).ready; i++) await delay(30);
  assert.equal((await gatewayStatus(hostId, peer)).ready, true);

  // Connect 6 players simultaneously (exceeds initial standby count of 2-3).
  const results = await Promise.all(Array.from({ length: 6 }, async (_, idx) => {
    const p = connect(relay.gameEndpoint.port, relay.gameEndpoint.host);
    p.on('error', () => {});
    t.after(() => p.destroy());
    const msg = `p${idx}`;
    p.write(msg);
    const echoed = await readBytes(p, 3 + msg.length, 5000);
    return echoed.toString('utf8');
  }));
  assert.deepEqual(results, ['OK:p0', 'OK:p1', 'OK:p2', 'OK:p3', 'OK:p4', 'OK:p5']);
});

test('idle RelayGameGateway does not poll route authority every 250ms when no tunnels exist', { timeout: 10000 }, async (t) => {
  let routeReads = 0;
  const gw = new RelayGameGateway(async () => { routeReads++; return null; });
  await gw.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => gw.close());
  await delay(1100);
  assert.equal(routeReads, 0, `idle gateway with 0 tunnels should not poll route() on disk (saw ${routeReads} reads)`);
});
