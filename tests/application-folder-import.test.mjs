import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { javaProbeFixture } from './java-probe-fixture.mjs';
import { serverLayout } from './zip-fixture.mjs';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { ServerSetupClient } from '../dist/src/core/server-setup.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';

// One Import button: a server FOLDER goes through the same pipeline as a .zip (name, loader/version/Java detection,
// launch command, port check, progress, nothing half-imported), and the user's own folder is never changed.
async function fixture(t) {
  const dir = await mkdtemp(path.join(process.env.TMPDIR, 'sh-dirimp-'));
  const java = await javaProbeFixture(dir);
  const setup = new ServerSetupClient();
  const asked = [];
  setup.javaForRelease = async (gameVersion, runtimeRoot) => { asked.push({ gameVersion, runtimeRoot }); return { executable: java, major: 21, version: '21.0.4' }; };
  const root = path.join(dir, 'app');
  const app = new SeedHostApplication(root, await createIdentity(), { serverSetup: setup });
  await app.open();
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const folder = async (name, entries) => {
    const base = path.join(dir, 'sources', name);
    for (const entry of entries) {
      const file = path.join(base, ...entry.name.split('/'));
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, entry.data);
    }
    return base;
  };
  const leftovers = async () => (await readdir(root)).filter(name => name.startsWith('zip-import-') || name.startsWith('folder-import-'));
  const ledgers = async () => (await readdir(root)).filter(name => /^ownership-.*\.sqlite/.test(name));
  return { app, dir, root, java, asked, folder, leftovers, ledgers };
}

test('a server folder becomes a ready-to-start world with the chosen name, and the folder itself is untouched', async t => {
  const f = await fixture(t);
  const entries = serverLayout('vanilla').map(e => e.name === 'eula.txt' ? { ...e, data: 'eula=false\n' } : e);
  const source = await f.folder('my_old-server', entries);
  const result = await f.app.importServerFolder(source, { name: 'Old SMP', eulaAccepted: true });
  assert.deepEqual({ loader: result.loader, gameVersion: result.gameVersion }, { loader: 'vanilla', gameVersion: '1.21.1' });
  const state = await f.app.getState();
  assert.equal(state.server.id, result.serverId, 'the imported world is selected');
  assert.equal(state.server.name, 'Old SMP', 'the name the user typed is used, not the folder name');
  assert.equal(state.server.profile.executable, f.java, 'Java is set up, no runtime step left');
  assert.deepEqual(state.server.profile.args.slice(-3), ['-jar', 'server.jar', 'nogui']);
  assert.ok(state.server.profile.args.some(arg => /^-Xmx\d+M$/.test(arg)), 'memory is set');
  assert.notEqual(path.resolve(state.server.serverDir), path.resolve(source), 'Seed Hosting works on its own copy');
  assert.match(await readFile(path.join(state.server.serverDir, 'eula.txt'), 'utf8'), /eula=true/, 'EULA accepted in the copy');
  assert.equal(await readFile(path.join(source, 'eula.txt'), 'utf8'), 'eula=false\n', 'the user’s folder is never changed');
  assert.deepEqual(await readFile(path.join(state.server.serverDir, 'world', 'region', 'r.0.0.mca')), Buffer.alloc(4096, 1));
  assert.deepEqual(f.asked.map(a => a.gameVersion), ['1.21.1']);
  assert.equal(state.zipImport, null, 'no import in progress afterwards');
  assert.equal(state.busy, null);
});

test('an imported folder server starts with the detected command', async t => {
  const f = await fixture(t);
  await f.app.importServerFolder(await f.folder('starts', serverLayout('vanilla')), { name: 'Starts', eulaAccepted: true });
  const dir = (await f.app.getState()).server.serverDir;
  await f.app.startServer(true);
  try {
    const argv = (await readFile(path.join(dir, 'fixture-argv.txt'), 'utf8')).trim().split(/\r?\n/);
    assert.deepEqual(argv.slice(-3), ['-jar', 'server.jar', 'nogui']);
  } finally { await f.app.stopServer(); }
});

test('a folder that wraps the server one level down is found; Fabric mods get their loader and version', async t => {
  const f = await fixture(t);
  await f.app.importServerFolder(await f.folder('wrapped', serverLayout('fabric', 'FabricServer/')), { name: 'Fabric world', eulaAccepted: true });
  const state = await f.app.getState();
  assert.deepEqual({ loader: state.server.modTarget.loader, gameVersion: state.server.modTarget.gameVersion }, { loader: 'fabric', gameVersion: '1.21.1' });
  assert.deepEqual(state.server.mods.server.map(m => m.name).sort(), ['fabric-api-0.100.jar', 'lithium-0.13.jar']);
  assert.deepEqual(state.server.profile.args.slice(-3), ['-jar', 'fabric-server-launch.jar', 'nogui']);
});

test('a port another world already uses is moved in the copy; the folder keeps its own', async t => {
  const f = await fixture(t);
  await f.app.importServerFolder(await f.folder('a', serverLayout('vanilla')), { name: 'First', eulaAccepted: true });
  const second = await f.folder('b', serverLayout('vanilla'));
  await f.app.importServerFolder(second, { name: 'Second', eulaAccepted: true });
  const state = await f.app.getState();
  assert.doesNotMatch(await readFile(path.join(state.server.serverDir, 'server.properties'), 'utf8'), /server-port=25570\b/);
  assert.equal(await readFile(path.join(second, 'server.properties'), 'utf8'), 'motd=Imported world\nserver-port=25570\n');
});

test('not-a-server folders are refused in plain words about folders and leave nothing behind', async t => {
  const f = await fixture(t);
  const cases = [
    [await f.folder('world-only', [{ name: 'MyWorld/level.dat', data: 'x' }, { name: 'notes.txt', data: 'x' }]), /folder holds a world save/i],
    [await f.folder('mods-only', [{ name: 'mods/a.jar', data: 'x' }, { name: 'mods/b.jar', data: 'x' }]), /folder holds only mods/i],
    [await f.folder('no-jar', [{ name: 'server.properties', data: '' }, { name: 'eula.txt', data: 'eula=true\n' }]), /No server \.jar found/i],
    [await f.folder('unknown-version', [{ name: 'server.properties', data: '' }, { name: 'server.jar', data: Buffer.from('PK not really') }]), /which Minecraft version/i],
  ];
  for (const [source, message] of cases) {
    const error = await f.app.importServerFolder(source, { name: 'Bad', eulaAccepted: true }).then(() => null, e => e);
    assert.ok(error, 'refused: ' + source);
    assert.match(error.message, message);
    assert.doesNotMatch(error.message, /\.zip/i, 'a folder error never talks about a .zip');
  }
  const state = await f.app.getState();
  assert.equal(state.servers.length, 0);
  assert.deepEqual(await f.leftovers(), []);
  assert.deepEqual(await f.ledgers(), [], 'no stray ownership records');
  assert.deepEqual(await readdir(path.join(f.root, 'managed', 'servers')).catch(() => []), [], 'no half-imported server folder');
  assert.equal(state.busy, null);
});

test('a failure after copying removes the copy and the library entry', async t => {
  const f = await fixture(t);
  const entries = serverLayout('vanilla').map(e => e.name === 'eula.txt' ? { ...e, data: 'eula=false\n' } : e);
  await assert.rejects(f.app.importServerFolder(await f.folder('no-eula', entries), { name: 'No consent', eulaAccepted: false }), /EULA/);
  assert.equal((await f.app.getState()).servers.length, 0);
  assert.deepEqual(await readdir(path.join(f.root, 'managed', 'servers')).catch(() => []), []);
  assert.deepEqual(await f.ledgers(), []);
});

test('folder import validates its input and reports progress', async t => {
  const f = await fixture(t);
  const source = await f.folder('valid', serverLayout('vanilla'));
  await assert.rejects(f.app.importServerFolder(source, { name: '   ', eulaAccepted: true }), /server name/i);
  await assert.rejects(f.app.importServerFolder('relative/folder', { name: 'X', eulaAccepted: true }), /server folder/i);
  await assert.rejects(f.app.importServerFolder(path.join(f.dir, 'missing'), { name: 'X', eulaAccepted: true }), /server folder/i);
  const phases = new Set(), reads = [];
  const stop = f.app.onEvent(() => { reads.push(f.app.getState().then(s => { if (s?.zipImport) phases.add(s.zipImport.phase); }, () => undefined)); });
  await f.app.importServerFolder(source, { name: 'Progress', eulaAccepted: true });
  stop(); await Promise.all(reads);
  assert.ok(phases.has('checking') || phases.has('copying'), `phases seen: ${[...phases]}`);
  assert.ok(!phases.has('extracting'), 'a folder is never "unzipped"');
});
