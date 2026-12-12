import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { access, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { ServerSetupClient } from '../dist/src/core/server-setup.js';
import { validateCall } from '../dist/src/core/ipc-policy.js';
import { PERFORMANCE_MODS } from '../dist/src/core/server-optimize.js';
import { runBenchmark } from '../dist/src/core/optimize-service.js';
import { fabricServerDir, fakeModrinth, jarBytes, loaderJar, modJar } from './fabric-fixtures.mjs';
import { javaProbeFixture } from './java-probe-fixture.mjs';

// Optimize, applied: backup first, test start, everything put back on failure, Undo byte for byte. Loopback stand-ins for
// Mojang, Fabric and Modrinth; the server is a native fixture (NOT Java, NOT Minecraft) that prints Done and waits for stop.
const scratch = process.env.TMPDIR;
assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
const hash = (bytes, algorithm = 'sha1') => createHash(algorithm).update(bytes).digest('hex');
const GB = 1024;
const OFFICE = { logicalCores: 4, totalMiB: 8 * GB, freeMiB: 4 * GB, disk: 'ssd', javaMajor: 21 };

/** Every file under `dir` (relative path → sha256), skipping what a test start creates. */
async function tree(dir, skip = /^(?:world|logs|fixture-argv\.txt|usercache\.json|\.seedhost-optimize)(?:\/|$)/) {
  const out = {};
  async function walk(sub) {
    for (const entry of await readdir(path.join(dir, sub), { withFileTypes: true })) {
      const rel = sub ? `${sub}/${entry.name}` : entry.name;
      if (skip.test(rel)) continue;
      if (entry.isDirectory()) await walk(rel);
      else out[rel] = hash(await readFile(path.join(dir, rel)), 'sha256');
    }
  }
  await walk('');
  return out;
}

/** Loopback Mojang + Fabric meta/maven for 26.4 (the version-switch fixture's endpoints). */
async function fakeOfficial(t, root) {
  const jar = await jarBytes(root, { 'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\r\n' });
  const asm = await jarBytes(root, { 'org/objectweb/asm/Opcodes.class': 'asm' });
  const loader = await loaderJar(root, '0.20.1');
  let origin;
  const meta = id => JSON.stringify({ id, javaVersion: { majorVersion: 21 }, downloads: { server: { url: origin + '/server.jar', sha1: hash(jar), size: jar.length } } });
  const server = createServer((req, res) => {
    const send = body => res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    if (req.url === '/mc/game/version_manifest_v2.json') return send({ latest: { release: '26.4', snapshot: '26.4' }, versions: [{ id: '26.4', type: 'release', url: origin + '/version/26.4', sha1: hash(meta('26.4')) }] });
    if (req.url === '/version/26.4') return send(meta('26.4'));
    if (req.url === '/server.jar') return send(jar);
    if (req.url === '/v2/versions/game') return send([{ version: '26.4', stable: true }]);
    if (req.url === '/v2/versions/loader/26.4') return send([{ loader: { version: '0.20.1', stable: true }, intermediary: { maven: 'net.fabricmc:intermediary:0.0.0', version: '0.0.0', stable: true }, launcherMeta: { version: 2, min_java_version: 8 } }]);
    if (req.url === '/v2/versions/loader/26.4/0.20.1/server/json') return send({ id: 'fabric-loader-0.20.1-26.4', inheritsFrom: '26.4', mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotServer', libraries: [
      { name: 'org.ow2.asm:asm:9.10.1', url: origin + '/', sha256: hash(asm, 'sha256'), size: asm.length },
      { name: 'net.fabricmc:fabric-loader:0.20.1', url: origin + '/', sha256: hash(loader, 'sha256'), size: loader.length },
    ] });
    if (req.url === '/org/ow2/asm/asm/9.10.1/asm-9.10.1.jar') return send(asm);
    if (req.url === '/net/fabricmc/fabric-loader/0.20.1/fabric-loader-0.20.1.jar') return send(loader);
    res.statusCode = 404; res.end('missing');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return { origin };
}

/** Modrinth with every catalog mod for Fabric 26.4, except FerriteCore (no 26.4 build). */
async function catalogModrinth(t, root, extra = []) {
  const projects = [...extra];
  for (const mod of PERFORMANCE_MODS) {
    const bytes = await modJar(root, { id: mod.modId, name: mod.title, version: '1.0.0', depends: { minecraft: '26.4' } });
    const game = mod.slug === 'ferrite-core' ? ['26.3'] : ['26.4'];
    projects.push({ id: mod.projectId, slug: mod.slug, title: mod.title, client_side: 'optional', server_side: 'optional', versions: [{ id: (mod.slug.replace(/[^a-z]/g, '') + 'v1').slice(0, 12), number: '1.0.0', game_versions: game, loaders: mod.loaders, bytes }] });
  }
  return fakeModrinth(t, projects);
}

const PROPS = 'motd=My world\r\nserver-port=0\r\nmax-players=10\r\nview-distance=12\r\nsimulation-distance=10\r\n';

/** A Fabric 26.4 world with one content mod, or a plain Vanilla 26.4 world. */
async function world(t, { kind = 'fabric', starts = true, benchmark } = {}) {
  const root = await mkdtemp(path.join(scratch, 'optimize-apply-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const official = await fakeOfficial(t, root);
  const good = await modJar(root, { id: 'goodmod', name: 'Good Mod', version: '1.0.0', depends: { minecraft: '26.4' } });
  const modrinth = await catalogModrinth(t, root, [{ id: 'GOODid01', slug: 'goodmod', title: 'Good Mod', versions: [{ id: 'GOODv1', number: '1.0.0', game_versions: ['26.4'], bytes: good }] }]);
  const java = await javaProbeFixture(root, { server: starts });
  const source = path.join(root, 'source');
  if (kind === 'fabric') {
    await fabricServerDir(root, source, { mods: [], loader: '0.20.1', gameVersion: '26.4' });
    await writeFile(path.join(source, 'mods', 'goodmod-1.0.0.jar'), good);
    await writeFile(path.join(source, 'seedhost-mods.json'), JSON.stringify({ version: 1, target: { loader: 'fabric', gameVersion: '26.4' }, mods: [
      { kind: 'server', name: 'goodmod-1.0.0.jar', source: { provider: 'modrinth', projectId: 'GOODid01', versionId: 'GOODv1', slug: 'goodmod', title: 'Good Mod', versionNumber: '1.0.0', sha512: hash(good, 'sha512'), loader: 'fabric', gameVersion: '26.4' } },
    ] }));
  } else {
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, 'server.jar'), 'original vanilla 26.4 server bytes');
    await writeFile(path.join(source, 'seedhost-mods.json'), JSON.stringify({ version: 1, target: null, mods: [] }));
    await mkdir(path.join(source, 'versions', '26.4'), { recursive: true });
    await writeFile(path.join(source, 'versions', '26.4', 'server-26.4.jar'), 'unpacked vanilla');
  }
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), PROPS);
  await mkdir(path.join(source, 'world'), { recursive: true });
  await writeFile(path.join(source, 'world', 'level.dat'), 'the world');
  const runs = [];
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity(), {
    serverSetup: new ServerSetupClient({ testOnly: { origin: official.origin } }), modrinth: modrinth.client,
    optimizeHardware: async () => ({ ...OFFICE }), javaOptionsEnv: {},
    optimizeBenchmark: benchmark ?? (async run => { runs.push(run); return { startSeconds: runs.length === 1 ? 20 : 15, mspt: runs.length === 1 ? 10 : 6, memoryMiB: runs.length === 1 ? 3000 : 2400 }; }),
  });
  t.after(() => app.close().catch(() => {}));
  await app.open();
  await app.importExisting(source, true);
  const jar = kind === 'fabric' ? 'fabric-server-launch.jar' : 'server.jar';
  const profile = { executable: java, args: ['-Xms512M', '-Xmx1G', '-jar', jar, 'nogui'] };
  await app.saveProfile(profile);
  const state = await app.getState();
  return { app, id: state.server.id, root, profile, runs, serverDir: () => app.getState().then(s => s.server.serverDir) };
}

test('preview: this PC’s hardware, then every change (memory, Java, settings, mods) and what is left out, before anything happens', async t => {
  const { app, id, serverDir } = await world(t);
  const before = await tree(await serverDir());
  const plan = await app.previewOptimize(id);
  assert.equal(plan.hardware.summary, '4 threads · 8 GB · SSD · Java 21');
  assert.equal(plan.backupName, 'Before optimizing');
  const titles = plan.changes.map(c => c.title);
  assert.ok(titles.includes('Memory 1 GB → 2.5 GB'), titles.join(' | '));
  assert.ok(titles.some(t => /^Java tuned for 2\.5 GB/.test(t)), titles.join(' | '));
  assert.ok(titles.includes('View distance 12 → 9') && titles.includes('Simulation distance 10 → 6'));
  assert.ok(titles.includes('Add Lithium') && titles.includes('Add Krypton'));
  assert.ok(!titles.includes('Add C2ME'), 'C2ME stays out of a world with other mods');
  assert.deepEqual(plan.skipped.map(s => s.title).sort(), ['C2ME', 'FerriteCore']);
  assert.equal(plan.changes.find(c => c.title.startsWith('Memory')).scope, 'pc', 'memory belongs to this PC');
  assert.equal(plan.changes.find(c => c.title === 'Add Lithium').scope, 'world', 'mods travel with the world');
  assert.equal(plan.fabricOffer, null, 'already Fabric');
  assert.match(plan.signature, /^[a-f0-9]{64}$/);
  assert.deepEqual(await tree(await serverDir()), before, 'a preview changes nothing');
});

test('optimize: backup first, measure, apply, test-start, measure again; the result says what improved', async t => {
  const { app, id, runs, serverDir } = await world(t);
  const plan = await app.previewOptimize(id);
  const result = await app.optimizeServer(id, { signature: plan.signature });
  assert.equal(result.summary, 'Ticks 40% faster · uses 600 MB less memory · starts 5 s sooner');
  assert.equal(result.testStart.ok, true);
  assert.equal(runs.length, 2, 'measured before and after');
  const dir = await serverDir();
  for (const run of runs) {
    assert.notEqual(path.resolve(run.dir), path.resolve(dir), 'measured on a copy, never the world itself');
    await assert.rejects(access(run.dir), 'the copy is removed afterwards');
  }
  const props = await readFile(path.join(dir, 'server.properties'), 'utf8');
  assert.match(props, /^view-distance=9$/m);
  assert.match(props, /^simulation-distance=6$/m);
  assert.match(props, /^sync-chunk-writes=false$/m);
  assert.match(props, /^motd=My world$/m, 'everything else kept');
  const mods = (await readdir(path.join(dir, 'mods'))).sort();
  assert.ok(mods.includes('lithium-1.0.0.jar') && mods.includes('goodmod-1.0.0.jar'));
  const args = (await app.getState()).server.profile.args;
  assert.deepEqual(args.slice(0, 3), ['-Xms2560M', '-Xmx2560M', '-XX:+UseG1GC']);
  assert.deepEqual(args.slice(-3), ['-jar', 'fabric-server-launch.jar', 'nogui']);
  const started = await readFile(path.join(dir, 'fixture-argv.txt'), 'utf8');
  assert.match(started, /-XX:\+UseG1GC/, 'the test start used the new flags');
  const backup = (await app.listSnapshots()).find(row => row.id === result.backupSnapshotId);
  assert.ok(backup?.pinned);
  assert.equal(backup.note, 'Before optimizing');
  const after = await app.previewOptimize(id);
  assert.equal(after.optimized?.canUndo, true);
  assert.deepEqual(after.changes, [], 'nothing left to do on this PC');
  // The world's own record never carries this PC's memory: another PC computes its own.
  const record = await readFile(path.join(dir, '.seedhost-optimize', 'undo.json'), 'utf8');
  assert.doesNotMatch(record, /Xmx|Xms|G1/);
});

test('a plan that changed since it was shown is refused before anything is touched', async t => {
  const { app, id } = await world(t);
  const snapshots = (await app.listSnapshots()).length;
  await assert.rejects(app.optimizeServer(id, { signature: 'f'.repeat(64) }), /The plan changed\. Review it again\./);
  assert.equal((await app.listSnapshots()).length, snapshots);
});

test('a failed test start puts the world, mods, settings and Java flags back exactly, and says why', async t => {
  const { app, id, profile, serverDir } = await world(t, { starts: false });
  const before = await tree(await serverDir());
  await assert.rejects(app.optimizeServer(id, {}), error => {
    assert.match(error.message, /^Couldn’t optimize: the server didn’t start with the changes\./);
    assert.match(error.message, /Your world, mods and settings are back as they were\.$/);
    return true;
  });
  const state = await app.getState();
  assert.deepEqual(state.server.profile.args, profile.args);
  assert.deepEqual(await tree(state.server.serverDir), before, 'every file as it was');
  assert.equal((await app.previewOptimize(id)).optimized, null, 'nothing to undo: nothing was kept');
});

test('Undo puts back the exact previous files and Java flags (byte for byte), keeping the world', async t => {
  const { app, id, profile, serverDir } = await world(t);
  const before = await tree(await serverDir());
  await app.optimizeServer(id, {});
  const dir = await serverDir();
  await writeFile(path.join(dir, 'world', 'level.dat'), 'played after optimizing');
  const undone = await app.undoOptimize(id);
  assert.equal(undone.backupName, 'Before undoing Optimize');
  const after = await tree(await serverDir());
  assert.deepEqual({ ...after }, { ...before }, 'mods, settings, configs: byte-identical');
  assert.equal(await readFile(path.join(await serverDir(), 'world', 'level.dat'), 'utf8'), 'played after optimizing', 'the world keeps its progress');
  assert.deepEqual((await app.getState()).server.profile.args, profile.args);
  await assert.rejects(access(path.join(await serverDir(), '.seedhost-optimize')));
  await assert.rejects(app.undoOptimize(id), /Nothing to undo/);
});

test('Undo keeps a setting changed by hand after optimizing, and still reverts the rest', async t => {
  const { app, id, serverDir } = await world(t);
  await app.optimizeServer(id, {});
  await app.saveServerSettings(id, { 'max-players': '15' });
  await app.undoOptimize(id);
  const props = await readFile(path.join(await serverDir(), 'server.properties'), 'utf8');
  assert.match(props, /^max-players=15$/m, 'the later edit is kept');
  assert.match(props, /^view-distance=12$/m);
  assert.match(props, /^simulation-distance=10$/m);
  assert.doesNotMatch(props, /sync-chunk-writes=false/);
});

test('Vanilla: offers Fabric; switching keeps the world, adds the mods, and Undo restores Vanilla byte for byte', async t => {
  const { app, id, profile, serverDir } = await world(t, { kind: 'vanilla' });
  const before = await tree(await serverDir());
  const plan = await app.previewOptimize(id);
  assert.ok(plan.fabricOffer, 'Fabric is offered');
  assert.ok(plan.fabricOffer.mods.includes('Lithium') && plan.fabricOffer.mods.includes('C2ME'), plan.fabricOffer.mods.join(', '));
  assert.ok(!plan.changes.some(c => c.title.startsWith('Add ')), 'no mods without the switch');
  const withFabric = await app.previewOptimize(id, { switchToFabric: true });
  assert.ok(withFabric.changes.some(c => c.title === 'Switch to Fabric'));
  assert.ok(withFabric.changes.some(c => c.title === 'Add Lithium'));
  const result = await app.optimizeServer(id, { switchToFabric: true, signature: withFabric.signature });
  assert.equal(result.testStart.ok, true);
  const dir = await serverDir();
  await access(path.join(dir, 'fabric-server-launch.jar'));
  assert.ok((await readdir(path.join(dir, 'mods'))).includes('lithium-1.0.0.jar'));
  assert.equal(await readFile(path.join(dir, 'world', 'level.dat'), 'utf8'), 'the world', 'the world is kept');
  assert.deepEqual((await app.getState()).server.profile.args.slice(-3), ['-jar', 'fabric-server-launch.jar', 'nogui']);
  await app.undoOptimize(id);
  assert.deepEqual(await tree(await serverDir()), before, 'Vanilla files back exactly; Fabric files and mods gone');
  assert.deepEqual((await app.getState()).server.profile.args, profile.args);
});

test('the benchmark runs a copy on a fresh test world, on its own loopback port, and reads the tick sprint', async t => {
  const root = await mkdtemp(path.join(scratch, 'optimize-bench-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, 'server');
  await mkdir(path.join(dir, 'world'), { recursive: true });
  await mkdir(path.join(dir, 'mods'), { recursive: true });
  await writeFile(path.join(dir, 'world', 'level.dat'), 'the real world');
  await writeFile(path.join(dir, 'mods', 'Geyser-Fabric.jar'), 'binds UDP 19132');
  await writeFile(path.join(dir, 'mods', 'lithium.jar'), 'perf');
  await writeFile(path.join(dir, 'server.properties'), 'server-port=25565\r\nenable-rcon=true\r\nrcon.port=25575\r\nlevel-name=world\r\n');
  const fixture = path.join(root, 'sprint-server.mjs');
  await writeFile(fixture, `import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
writeFileSync('seen.json', JSON.stringify({ props: readFileSync('server.properties', 'utf8'), mods: readdirSync('mods'), cwd: process.cwd() }));
console.log('[Server thread/INFO]: Done (1.0s)! For help, type "help"');
createInterface({ input: process.stdin }).on('line', line => {
  if (line.startsWith('tick sprint')) console.log('[Server thread/INFO]: Sprint completed with 400.0 ticks per second, or 2.50 ms per tick');
  if (line === 'stop') process.exit(0);
});
`);
  let seen = null;
  const reading = await runBenchmark({ serverDir: dir, scratchParent: root, executable: process.execPath, args: [fixture], gameVersion: '26.4',
    startTimeoutMs: 30000, stopTimeoutMs: 30000, beforeCleanup: async copy => { seen = JSON.parse(await readFile(path.join(copy, 'seen.json'), 'utf8')); } });
  assert.equal(reading.mspt, 2.5);
  assert.ok(reading.startSeconds > 0);
  assert.notEqual(path.resolve(seen.cwd), path.resolve(dir));
  assert.match(seen.props, /^level-name=seedhost-benchmark$/m, 'a fresh test world, never the real one');
  assert.match(seen.props, /^server-ip=127\.0\.0\.1$/m);
  assert.match(seen.props, /^enable-rcon=false$/m);
  assert.doesNotMatch(seen.props, /^server-port=25565$/m, 'never the world’s own port');
  assert.deepEqual(seen.mods, ['lithium.jar'], 'port-binding Bedrock bridges are left out of the copy');
  assert.deepEqual((await readdir(root)).sort(), ['server', 'sprint-server.mjs'], 'the copy is gone');
  assert.equal(await readFile(path.join(dir, 'world', 'level.dat'), 'utf8'), 'the real world');
  assert.equal((await stat(path.join(dir, 'server.properties'))).size > 0, true);
});

test('IPC: preview, optimize and undo are checked; the renderer can call them with plain labels', async () => {
  const url = 'file:///seedhost/index.html';
  const invoke = (method, payload) => validateCall(method, payload, url, url, { senderId: 1, expectedSenderId: 1, isMainFrame: true });
  const sid = 'a'.repeat(32);
  assert.deepEqual(invoke('previewOptimize', { id: sid }), { id: sid });
  assert.deepEqual(invoke('previewOptimize', { id: sid, switchToFabric: true }), { id: sid, switchToFabric: true });
  assert.deepEqual(invoke('optimizeServer', { id: sid, switchToFabric: false, signature: 'b'.repeat(64) }), { id: sid, switchToFabric: false, signature: 'b'.repeat(64) });
  assert.deepEqual(invoke('undoOptimize', { id: sid }), { id: sid });
  assert.throws(() => invoke('optimizeServer', { id: sid, switchToFabric: 'yes' }));
  assert.throws(() => invoke('optimizeServer', { id: sid, signature: 'nope' }));
  assert.throws(() => invoke('undoOptimize', { id: sid, extra: 1 }));
  assert.throws(() => invoke('previewOptimize', { id: '../x' }));
  const preload = await readFile(new URL('../apps/desktop/preload.cts', import.meta.url), 'utf8');
  for (const method of ['previewOptimize', 'optimizeServer', 'undoOptimize']) assert.match(preload, new RegExp(`'${method}'`));
  const renderer = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  for (const method of ['previewOptimize', 'optimizeServer', 'undoOptimize']) assert.match(renderer, new RegExp(`${method}: '[^']+'`), `a plain-English busy label for ${method}`);
  const main = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  for (const method of ['previewOptimize', 'optimizeServer', 'undoOptimize']) assert.match(main, new RegExp(`case '${method}':`));
});

test('getState exposes server.optimized as active until Undo or a Minecraft version/loader change', async t => {
  const { app, id } = await world(t);
  assert.equal((await app.getState()).server.optimized, null, 'unoptimized server reports null');
  await app.optimizeServer(id, {});
  const afterOpt = (await app.getState()).server.optimized;
  assert.equal(afterOpt?.active, true, 'optimized server reports active: true');
  assert.equal(afterOpt?.canUndo, true);
  assert.equal(afterOpt?.versionChanged, false);

  // Changing Minecraft version (e.g. upgrading from 1.21.1 to 1.21.4) re-enables Optimize.
  await app.saveModTarget({ loader: 'fabric', gameVersion: '1.21.4' });
  const afterVersion = (await app.getState()).server.optimized;
  assert.equal(afterVersion?.active, false, 'version change makes Optimize available again');
  assert.equal(afterVersion?.versionChanged, true);
  assert.equal(afterVersion?.canUndo, true);

  // Restoring the original target returns active: true, and Undo clears it completely.
  await app.saveModTarget({ loader: afterOpt.loader, gameVersion: afterOpt.gameVersion });
  assert.equal((await app.getState()).server.optimized?.active, true);
  await app.undoOptimize(id);
  assert.equal((await app.getState()).server.optimized, null, 'Undo clears server.optimized');
});
