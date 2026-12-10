import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { AlwaysOnRunner } from '../dist/src/core/keep-online.js';

// "Address + server": the always-on PC runs the world whenever nobody else hosts. A friend's Start makes it save,
// stop and hand the world over; when the friend stops, the always-on PC runs it again.
// Synthetic server processes only (NOT Java, NOT Minecraft); the relay, ledgers and transfers are real.
const fakeServer = path.resolve('tools/fake-java-server.mjs');
const healthy = { executable: process.execPath, args: [fakeServer, '--lifetime-ms=60000'] };

async function fixture(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'keep-online-server-'));
  const relay = new RelayNode(path.join(root, 'home'), await createIdentity(), { log() {}, name: 'Friends' });
  const apps = [];
  const make = async (name, options = {}) => { const app = new SeedHostApplication(path.join(root, name), await createIdentity(), { resolveGroupLaunchProfile: async () => healthy, groupHandbackCheckMs: 0, ...options }); apps.push(app); await app.open(); return app; };
  // `home` is the Seed Hosting app on the always-on PC (the same PC that runs the group).
  const home = await make('home'), friend = await make('friend');
  const runners = [];
  t.after(async () => { for (const r of runners) r.stop(); for (const app of apps) await app.close().catch(() => {}); await relay.close(); await rm(root, { recursive: true, force: true }); });
  await relay.open(); await relay.listen();
  await relay.trust('Mini PC', home.identity.fingerprint); await relay.setOwner(home.identity.fingerprint);
  await home.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), 'day 1'); await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'server-port=0\n');
  await home.importExisting(source, true);
  await home.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  await friend.joinHostingGroup({ code: (await home.createInvite()).code, name: 'pugsy' });
  await home.parkAtRelay(); await relay.settled();
  await relay.setAlwaysOn(home.identity.fingerprint, 'server');
  const runner = new AlwaysOnRunner(home, relay, { settleMs: 0 });
  runners.push(runner);
  return { root, relay, home, friend, runner, pin: relay.identity.fingerprint };
}
const world = async (app) => readFile(path.join((await app.getState()).server.serverDir, 'world.bin'), 'utf8');

test('the always-on PC runs the world, hands it to a friend who presses Start, and runs it again after', async (t) => {
  const f = await fixture(t);
  assert.equal(await f.runner.tick(), 'started', 'nobody hosts, so the always-on PC runs the world');
  assert.equal((await f.home.getState()).server.state, 'running');
  await writeFile(path.join((await f.home.getState()).server.serverDir, 'world.bin'), 'day 2 on the mini PC');
  assert.equal(await f.runner.tick(), 'running');
  // The friend presses Start: hosting moves to the friend, with the world as the always-on PC left it.
  await f.friend.startGroup(f.pin, true);
  assert.equal((await f.friend.getState()).server.state, 'running');
  assert.notEqual((await f.home.getState()).server.state, 'running', 'the always-on PC stopped its server');
  assert.equal(await world(f.friend), 'day 2 on the mini PC');
  assert.equal(await f.runner.tick(), 'someone-else', 'it never takes the world back while the friend hosts');
  await writeFile(path.join((await f.friend.getState()).server.serverDir, 'world.bin'), 'day 3 with pugsy');
  await f.friend.stopServer(); await f.relay.settled();
  // The friend stops: the world goes back and the always-on PC runs it again, with the friend's progress.
  assert.equal(await f.runner.tick(), 'started');
  assert.equal(await world(f.home), 'day 3 with pugsy');
  await f.home.stopServer();
});

test('Address + hand-offs never runs the world on the always-on PC', async (t) => {
  const f = await fixture(t);
  await f.relay.setAlwaysOn(f.home.identity.fingerprint, 'address');
  assert.equal(await f.runner.tick(), 'off');
  assert.notEqual((await f.home.getState()).server.state, 'running');
});
