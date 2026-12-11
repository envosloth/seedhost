import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { javaProbeFixture } from './java-probe-fixture.mjs';
import { writeTestZip, serverLayout, versionJar } from './zip-fixture.mjs';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { ServerSetupClient } from '../dist/src/core/server-setup.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';

async function fixture(t) {
  const dir = await mkdtemp(path.join(process.env.TMPDIR, 'sh-zipimp-'));
  const java = await javaProbeFixture(dir);
  const setup = new ServerSetupClient();
  const asked = [];
  // The real lookup reads Mojang's Java requirement and installs a runtime; tests answer with the fixture Java.
  setup.javaForRelease = async (gameVersion, runtimeRoot) => { asked.push({ gameVersion, runtimeRoot }); return { executable: java, major: 21, version: '21.0.4' }; };
  const root = path.join(dir, 'app');
  const app = new SeedHostApplication(root, await createIdentity(), { serverSetup: setup });
  await app.open();
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const zip = (name, entries) => writeTestZip(path.join(dir, name), entries);
  const leftovers = async () => (await readdir(root)).filter(name => name.startsWith('zip-import-'));
  return { app, dir, root, java, asked, zip, leftovers };
}

test('a vanilla server zip becomes a ready-to-start world with its own settings and world', async t => {
  const f = await fixture(t);
  const archive = await f.zip('Survival SMP.zip', serverLayout('vanilla'));
  const result = await f.app.importServerZip(archive, { name: 'Survival SMP', eulaAccepted: true });
  assert.equal(result.loader, 'vanilla'); assert.equal(result.gameVersion, '1.21.1');
  const state = await f.app.getState();
  assert.equal(state.server.id, result.serverId, 'the imported world is selected');
  assert.equal(state.server.name, 'Survival SMP');
  assert.equal(state.server.profile.executable, f.java);
  assert.deepEqual(state.server.profile.args.slice(-3), ['-jar', 'server.jar', 'nogui']);
  assert.ok(state.server.profile.args.some(arg => /^-Xmx\d+M$/.test(arg)), 'memory is set');
  assert.equal(await readFile(path.join(state.server.serverDir, 'server.properties'), 'utf8'), 'motd=Imported world\nserver-port=25570\n', 'the server’s own settings are kept exactly');
  assert.deepEqual(await readFile(path.join(state.server.serverDir, 'world', 'region', 'r.0.0.mca')), Buffer.alloc(4096, 1));
  assert.match(await readFile(path.join(state.server.serverDir, 'eula.txt'), 'utf8'), /eula=true/);
  assert.deepEqual(f.asked.map(a => a.gameVersion), ['1.21.1']);
  assert.equal(f.asked[0].runtimeRoot, path.join(f.root, 'runtimes'));
  assert.deepEqual(await f.leftovers(), [], 'the unpack folder is removed');
  assert.equal(state.zipImport, null, 'no import in progress afterwards');
});

test('an imported zip server starts with the detected command', async t => {
  const f = await fixture(t);
  await f.app.importServerZip(await f.zip('s.zip', serverLayout('vanilla')), { name: 'Starts', eulaAccepted: true });
  const dir = (await f.app.getState()).server.serverDir;
  await f.app.startServer(true);
  try {
    const argv = (await readFile(path.join(dir, 'fixture-argv.txt'), 'utf8')).trim().split(/\r?\n/);
    assert.deepEqual(argv.slice(-3), ['-jar', 'server.jar', 'nogui']);
  } finally { await f.app.stopServer(); }
});

test('a Fabric zip with mods shows them on the Mods tab with the right loader and version', async t => {
  const f = await fixture(t);
  await f.app.importServerZip(await f.zip('fabric.zip', serverLayout('fabric', 'FabricServer/')), { name: 'Fabric world', eulaAccepted: true });
  const state = await f.app.getState();
  assert.deepEqual({ loader: state.server.modTarget.loader, gameVersion: state.server.modTarget.gameVersion }, { loader: 'fabric', gameVersion: '1.21.1' });
  assert.deepEqual(state.server.mods.server.map(m => m.name).sort(), ['fabric-api-0.100.jar', 'lithium-0.13.jar']);
  assert.deepEqual(state.server.profile.args.slice(-3), ['-jar', 'fabric-server-launch.jar', 'nogui']);
  assert.equal(await readFile(path.join(state.server.serverDir, 'config', 'lithium.properties'), 'utf8'), 'mixin.ai=true\n');
});

test('Paper, Forge and NeoForge zips get their own launch commands and Java for their version', async t => {
  const f = await fixture(t);
  const args = process.platform === 'win32' ? 'win_args.txt' : 'unix_args.txt';
  await f.app.importServerZip(await f.zip('paper.zip', serverLayout('paper')), { name: 'Paper world', eulaAccepted: true });
  let state = await f.app.getState();
  assert.deepEqual(state.server.profile.args.slice(-3), ['-jar', 'paper-1.21.1-130.jar', 'nogui']);
  assert.equal(state.server.modTarget.loader, 'paper');
  assert.deepEqual(state.server.mods.server.map(m => m.name), ['EssentialsX.jar']);
  await f.app.importServerZip(await f.zip('forge.zip', serverLayout('forge')), { name: 'Forge world', eulaAccepted: true });
  state = await f.app.getState();
  assert.deepEqual(state.server.profile.args.slice(-2), [`@libraries/net/minecraftforge/forge/1.20.1-47.3.0/${args}`, 'nogui']);
  assert.deepEqual({ loader: state.server.modTarget.loader, gameVersion: state.server.modTarget.gameVersion }, { loader: 'forge', gameVersion: '1.20.1' });
  await f.app.importServerZip(await f.zip('neo.zip', serverLayout('neoforge')), { name: 'Neo world', eulaAccepted: true });
  state = await f.app.getState();
  assert.deepEqual(state.server.profile.args.slice(-2), [`@libraries/net/neoforged/neoforge/21.1.77/${args}`, 'nogui']);
  assert.deepEqual(f.asked.map(a => a.gameVersion), ['1.21.1', '1.20.1', '1.21.1']);
  assert.equal(state.servers.length, 3);
});

test('a port another world already uses is moved; otherwise the zip’s port is kept', async t => {
  const f = await fixture(t);
  await f.app.importServerZip(await f.zip('a.zip', serverLayout('vanilla')), { name: 'First', eulaAccepted: true });
  await f.app.importServerZip(await f.zip('b.zip', serverLayout('vanilla')), { name: 'Second', eulaAccepted: true });
  const state = await f.app.getState();
  const ports = state.servers.map(s => s.playerPort ?? null);
  const second = state.server;
  const text = await readFile(path.join(second.serverDir, 'server.properties'), 'utf8');
  assert.match(text, /motd=Imported world/);
  assert.doesNotMatch(text, /server-port=25570\b/, `second world got its own port (${ports})`);
});

test('without EULA consent a zip whose eula.txt is not accepted is refused', async t => {
  const f = await fixture(t);
  const entries = serverLayout('vanilla').map(e => e.name === 'eula.txt' ? { ...e, data: 'eula=false\n' } : e);
  await assert.rejects(f.app.importServerZip(await f.zip('e.zip', entries), { name: 'No consent', eulaAccepted: false }), /EULA/);
  assert.equal((await f.app.getState()).servers.length, 0);
  assert.deepEqual(await f.leftovers(), []);
});

test('not-a-server, zip-slip and bomb zips are refused and leave nothing behind', async t => {
  const f = await fixture(t);
  const cases = [
    [await f.zip('world.zip', [{ name: 'MyWorld/level.dat', data: 'x' }]), /world save/i],
    [await f.zip('slip.zip', [...serverLayout('vanilla'), { name: '../../evil.txt', data: 'x' }]), /isn’t allowed|outside/i],
    [await f.zip('bomb.zip', [...serverLayout('vanilla'), { name: 'world/bomb.bin', data: Buffer.alloc(8 * 1024 * 1024), method: 8 }]), /zip bomb|tightly/i],
  ];
  for (const [archive, message] of cases) await assert.rejects(f.app.importServerZip(archive, { name: 'Bad', eulaAccepted: true }), message);
  const state = await f.app.getState();
  assert.equal(state.servers.length, 0);
  assert.deepEqual(await f.leftovers(), []);
  assert.deepEqual(await readdir(path.join(f.root, 'managed', 'servers')).catch(() => []), [], 'no half-imported server folder');
  assert.equal(state.busy, null);
});

test('progress is reported while unpacking', async t => {
  const f = await fixture(t);
  const phases = new Set();
  const reads = [];
  const stop = f.app.onEvent(() => { reads.push(f.app.getState().then(s => { if (s?.zipImport) phases.add(s.zipImport.phase); }, () => undefined)); });
  await f.app.importServerZip(await f.zip('p.zip', [...serverLayout('vanilla'), { name: 'world/big.bin', data: Buffer.from(Array.from({ length: 3_000_000 }, (_, i) => (i * 7919) & 255)), method: 0 }]), { name: 'Progress', eulaAccepted: true });
  stop(); await Promise.all(reads);
  assert.ok(phases.has('extracting'), `phases seen: ${[...phases]}`);
});

test('the Minecraft version decides Java; an unknown version is refused in plain words', async t => {
  const f = await fixture(t);
  const entries = [{ name: 'server.properties', data: '' }, { name: 'eula.txt', data: 'eula=true\n' }, { name: 'server.jar', data: Buffer.from('PK not really') }];
  await assert.rejects(f.app.importServerZip(await f.zip('u.zip', entries), { name: 'Unknown', eulaAccepted: true }), /which Minecraft version/i);
  await f.app.importServerZip(await f.zip('old.zip', [{ name: 'server.properties', data: '' }, { name: 'server.jar', data: versionJar('1.16.5') }]), { name: 'Old', eulaAccepted: true });
  assert.deepEqual(f.asked.map(a => a.gameVersion), ['1.16.5']);
});
