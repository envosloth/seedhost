import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { gatewayStatus } from '../dist/src/core/game-gateway.js';
import { relayHostState } from '../dist/src/core/relay-client.js';
import { GROUP_MIN_LABEL, tooOldForGroups } from '../dist/src/core/app-version.js';
import { randomUUID } from 'node:crypto';

// "Keep this group online": ONE address (the always-on PC's player port, which its own playit tunnel points at)
// forwards players to whichever PC hosts, over the pinned group connection. No extra playit agent is involved.
// TCP echo fixtures stand in for Minecraft (NOT real Minecraft); the relay, ledgers and TLS tunnels are real.
const fakeServer = path.resolve('tools/fake-java-server.mjs');
const healthy = { executable: process.execPath, args: [fakeServer, '--lifetime-ms=60000'] };

async function freePort() { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const { port } = s.address(); await new Promise(r => s.close(r)); return port; }
async function echo(port, name) {
  const server = net.createServer(socket => socket.on('data', data => socket.write(`${name}:${data}`)));
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return { close: () => new Promise(r => { server.close(r); }) };
}
async function play(port, text) {
  const socket = net.connect(port, '127.0.0.1');
  const reply = await new Promise((resolve) => {
    let got = '';
    socket.on('data', d => { got += d; if (got.includes(text)) resolve(got); });
    socket.on('error', () => resolve(got)); socket.on('close', () => resolve(got));
    socket.on('connect', () => socket.write(text));
    setTimeout(() => resolve(got), 4000);
  });
  socket.destroy();
  return reply;
}
async function eventually(check, what, ms = 15000) {
  const end = Date.now() + ms; let last;
  for (;;) { try { last = await check(); if (last === true) return; } catch (e) { last = e; } if (Date.now() > end) assert.fail(`${what}: ${last?.message ?? JSON.stringify(last)}`); await new Promise(r => setTimeout(r, 150)); }
}

test('players use one address; it reaches whoever hosts, and says "nobody is hosting" in between', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'keep-online-address-'));
  const relay = new RelayNode(path.join(root, 'home'), await createIdentity(), { log() {}, name: 'Friends' });
  const apps = [];
  const make = async (name) => { const app = new SeedHostApplication(path.join(root, name), await createIdentity(), { resolveGroupLaunchProfile: async () => healthy, groupHandbackCheckMs: 0 }); apps.push(app); await app.open(); return app; };
  const closers = [];
  t.after(async () => { for (const c of closers) await c.close().catch(() => {}); for (const app of apps) await app.close().catch(() => {}); await relay.close(); await rm(root, { recursive: true, force: true }); });
  const owner = await make('owner'), friend = await make('friend');
  await relay.open(); await relay.listen();
  await relay.trust('Angel', owner.identity.fingerprint); await relay.setOwner(owner.identity.fingerprint);
  await relay.setAlwaysOn(owner.identity.fingerprint, 'address');
  await relay.listenGame({ host: '127.0.0.1', port: 0 });
  const address = relay.gameEndpoint.port;
  await owner.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  const minecraftPort = await freePort();
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), 'w'); await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), `server-port=${minecraftPort}\n`);
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  await friend.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'pugsy' });
  await owner.parkAtRelay(); await relay.settled();
  const pin = relay.identity.fingerprint, peer = { fingerprint: pin, ...relay.endpoint };

  // The friend hosts: the group's address reaches the friend's PC.
  await friend.startGroup(pin, true);
  const friendServer = await echo(minecraftPort, 'pugsy'); closers.push(friendServer);
  await eventually(async () => (await gatewayStatus(friend.identity, peer)).ready, 'the friend\'s PC opened its tunnels to the group address');
  assert.equal(await play(address, 'hello'), 'pugsy:hello');
  await friend.stopServer(); await relay.settled(); await friendServer.close();
  // Nobody hosts: the address still answers, with the plain message.
  assert.equal(await play(address, 'hello').then(reply => reply.includes('pugsy')), false, 'the stopped host is no longer reachable');
  // The owner hosts: the same address now reaches the owner's PC.
  await owner.startGroup(pin, true);
  const ownerServer = await echo(minecraftPort, 'angel'); closers.push(ownerServer);
  await eventually(async () => (await gatewayStatus(owner.identity, peer)).ready, 'the owner\'s PC opened its tunnels');
  assert.equal(await play(address, 'again'), 'angel:again');
  await owner.stopServer(); await relay.settled();
});

// Mixed versions: an 0.8.2 PC hosting would never open its tunnels, so friends would see "nobody is hosting" while it
// hosts. The group refuses its Start up front, in plain words, instead of failing silently.
test('an older Seed Hosting is refused before it starts hosting a group kept online, with the update to make', async (t) => {
  assert.equal(GROUP_MIN_LABEL, '0.9.0');
  assert.equal(tooOldForGroups('0.8.2-alpha'), true);
  assert.equal(tooOldForGroups('0.9.0-test.4'), false);
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'keep-online-old-'));
  const relay = new RelayNode(path.join(root, 'home'), await createIdentity(), { log() {}, name: 'Friends' });
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), { resolveGroupLaunchProfile: async () => healthy, groupHandbackCheckMs: 0 });
  const friend = new SeedHostApplication(path.join(root, 'friend'), await createIdentity(), { resolveGroupLaunchProfile: async () => healthy, groupHandbackCheckMs: 0 });
  t.after(async () => { await friend.close(); await owner.close(); await relay.close(); await rm(root, { recursive: true, force: true }); });
  await relay.open(); await relay.listen(); await owner.open(); await friend.open();
  await relay.trust('Angel', owner.identity.fingerprint); await relay.setOwner(owner.identity.fingerprint);
  await owner.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), 'w'); await writeFile(path.join(source, 'eula.txt'), 'eula=true\n'); await writeFile(path.join(source, 'server.properties'), 'server-port=0\n');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  await friend.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'pugsy' });
  await owner.parkAtRelay(); await relay.settled();
  await friend.claimPendingGroup(relay.identity.fingerprint);
  const held = (await friend.getState()).server.ownership;
  const peer = { fingerprint: relay.identity.fingerprint, ...relay.endpoint };
  const revision = () => ({ generation: held.generation, snapshotId: held.snapshotId, lineage: held.lineage, reservation: randomUUID() });
  await relay.setAlwaysOn(owner.identity.fingerprint, 'address');
  // What an 0.8.2 app sends: the plain host-start.
  await assert.rejects(relayHostState(friend.identity, peer, 'host-start', revision()), /needs Seed Hosting 0\.9\.0 or newer on every PC.*Update Seed Hosting/);
  // A current app says it opens its tunnels, and is admitted (then this test cancels that start).
  const current = revision();
  await relayHostState(friend.identity, peer, 'host-start', current, { tunnels: true });
  await relayHostState(friend.identity, peer, 'host-cancel', current);
});
