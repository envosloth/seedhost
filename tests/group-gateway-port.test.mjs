// The shared player address must forward to the world this PC is hosting now, on that world's own
// server-port — never to a port saved for a different world (each world has its own port, and handoffs move it).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { createServer, connect } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { RelayNode } from '../dist/src/core/relay.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';

const FAKE = path.resolve('tools/fake-java-server.mjs');

async function freePort() {
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function fixture(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'group-gateway-port-'));
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), 'fixture');
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log: () => {}, game: { host: '127.0.0.1', port: 0 } });
  await relay.open(); await relay.listen(); await relay.listenGame();
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity(), {
    resolveGroupLaunchProfile: async (_dir, local) => local.executable ? local : { executable: process.execPath, args: [FAKE, '--lifetime-ms=30000'] },
  });
  await app.open();
  await relay.trust('Host', app.identity.fingerprint);
  await app.addPeer({ name: 'Relay', fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  await app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  await app.importExisting(source, true);
  await app.parkAtRelay(); await app.claimFromRelay();
  const worldPort = await freePort();
  await writeFile(path.join((await app.getState()).server.serverDir, 'server.properties'), `server-port=${worldPort}\n`);
  const sockets = new Set();
  const listen = async (port, reply) => {
    const server = createServer(socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); socket.on('error', () => {}); socket.end(reply); });
    await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
    return server;
  };
  const servers = [];
  t.after(async () => { for (const socket of sockets) socket.destroy(); for (const server of servers) await new Promise(resolve => server.close(resolve)); await app.close(); await relay.close(); await rm(root, { recursive: true, force: true }); });
  return { app, relay, worldPort, listen: async (port, reply) => { const server = await listen(port, reply); servers.push(server); return server; } };
}

function read(port, payload = '') {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port }), timer = setTimeout(() => finish(Error('timeout')), 5000);
    let done = false;
    function finish(error, data) { if (done) return; done = true; clearTimeout(timer); socket.destroy(); error ? reject(error) : resolve(data); }
    socket.on('error', finish); socket.on('connect', () => { if (payload) socket.write(payload); });
    socket.on('data', chunk => finish(null, chunk.toString()));
    socket.on('close', () => finish(Error('closed without reply')));
  });
}

async function until(check) { const end = Date.now() + 12000; while (Date.now() < end) { if (await check()) return; await delay(50); } throw Error('readiness timeout'); }

test('the player address follows the running world\'s own port instead of a stale saved port', async t => {
  const { app, relay, worldPort, listen } = await fixture(t);
  // A different world on this PC (or the port this PC hosted before a handoff) is what the saved value names.
  const stalePort = await freePort();
  await listen(stalePort, 'WRONG-WORLD\n');
  await app.saveGameGateway({ enabled: true, localPort: stalePort });
  await app.startServer(true);
  assert.equal((await app.getState()).server.playerPort, worldPort);
  const world = await listen(worldPort, 'THIS-WORLD\n');
  assert.ok(world);
  await until(async () => (await app.checkGameGateway()).ready);
  assert.equal((await app.getState()).gateway.localPort, worldPort, 'the saved player-address port was not corrected to the running world');
  assert.equal(await read(relay.gameEndpoint.port), 'THIS-WORLD\n', 'players were not forwarded to the running world');
  await app.stopServer();
});

test('the player address is not reported ready when no managed world is running here', async t => {
  const { app } = await fixture(t);
  await app.saveGameGateway({ enabled: true, localPort: await freePort() });
  // Nothing is running on this PC: the gateway must refuse rather than advertise a target that has no world.
  await app['startGameGateway']();
  const state = await app.getState();
  assert.equal(state.gateway.state, 'error', 'the gateway claimed a state although no world is running');
  assert.match(state.gateway.detail, /running a world/i);
  assert.equal((await app.checkGameGateway()).ready, false);
});
