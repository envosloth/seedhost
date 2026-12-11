import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { access, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { validateCall } from '../dist/src/core/ipc-policy.js';
import { ServerSetupClient } from '../dist/src/core/server-setup.js';
import { annotateVersions, compareGameVersions } from '../dist/src/core/server-upgrade.js';
import { adviseMemory } from '../dist/src/core/memory-advice.js';
import { fabricServerDir, fakeModrinth, jarBytes, loaderJar, modJar } from './fabric-fixtures.mjs';
import { javaProbeFixture } from './java-probe-fixture.mjs';

// "When changing versions make sure the server still starts and doesn't break." Loopback stand-ins for Mojang,
// Fabric, Paper, Purpur, NeoForge, Forge and Modrinth; the server process is a native fixture (NOT Java, NOT
// Minecraft) that prints Done and waits for stop, or exits at once to stand in for a server that won't start.
const scratch = process.env.TMPDIR;
assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
const hash = (b, a = 'sha1') => createHash(a).update(b).digest('hex');

/** Every official metadata endpoint the version list and a Fabric switch read, on one loopback origin. */
async function fakeOfficial(t, root) {
  const jar = await jarBytes(root, { 'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\r\n' });
  const asm = await jarBytes(root, { 'org/objectweb/asm/Opcodes.class': 'asm' });
  const loader = await loaderJar(root, '0.20.1');
  let origin;
  const requests = [];
  const ids = [['26.4.1-rc-1', 'snapshot'], ['26.4', 'release'], ['26.4-pre-1', 'snapshot'], ['26.3', 'release'], ['1.21.11', 'release'], ['1.21.10', 'release'], ['1.21', 'release'], ['1.20.1', 'release'], ['25w14craftmine', 'snapshot']];
  const meta = id => JSON.stringify({ id, javaVersion: { majorVersion: 21 }, downloads: { server: { url: origin + '/server.jar', sha1: hash(jar), size: jar.length } } });
  const server = createServer((req, res) => {
    requests.push(req.url);
    const send = body => res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    if (req.url === '/mc/game/version_manifest_v2.json') return send({ latest: { release: '26.4', snapshot: '26.4.1-rc-1' }, versions: ids.map(([id, type]) => ({ id, type, url: origin + '/version/' + id, sha1: hash(meta(id)) })) });
    const version = /^\/version\/(.+)$/.exec(req.url);
    if (version) return send(meta(version[1]));
    if (req.url === '/server.jar') return send(jar);
    if (req.url === '/v2/versions/game') return send([{ version: '26.4.1-rc-1', stable: false }, { version: '26.4', stable: true }, { version: '26.4-pre-1', stable: false }, { version: '26.3', stable: true }, { version: '1.21.11', stable: true }, { version: '25w14craftmine', stable: false }]);
    if (req.url === '/v3/projects/paper') return send({ project: { id: 'paper', name: 'Paper' }, versions: { '26.4': ['26.4', '26.4-rc-1'], '26.3': ['26.3'], '1.21': ['1.21.11', '1.21.10', '1.21'] } });
    if (req.url === '/v2/purpur') return send({ project: 'purpur', metadata: { current: '26.3' }, versions: ['1.20.1', '1.21', '1.21.10', '1.21.11', '26.3'] });
    if (req.url === '/api/maven/versions/releases/net/neoforged/neoforge') return send({ isSnapshot: false, versions: ['0.25w14craftmine.3-beta', '20.1.5', '21.0.167', '21.10.3', '21.11.42', '26.3.0.5', '26.4.0.1-beta', '26.4.0.2-beta'] });
    if (req.url === '/net/minecraftforge/forge/promotions_slim.json') return send({ homepage: 'x', promos: { '1.20.1-latest': '47.4.0', '1.20.1-recommended': '47.3.0', '1.21.11-latest': '61.0.1', '26.3-latest': '63.0.2', '26.3-recommended': '63.0.1' } });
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
  return { origin, requests };
}

test('version list per loader: only versions this loader publishes, newest first, test versions flagged', async t => {
  const root = await mkdtemp(path.join(scratch, 'version-list-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { origin } = await fakeOfficial(t, root);
  const client = new ServerSetupClient({ testOnly: { origin } });
  const list = async loader => (await client.listLoaderVersions(loader)).map(v => `${v.id}${v.test ? '*' : ''}`);
  assert.deepEqual(await list('vanilla'), ['26.4.1-rc-1*', '26.4', '26.4-pre-1*', '26.3', '1.21.11', '1.21.10', '1.21', '1.20.1'], 'Mojang releases plus snapshots as test versions; ids the app cannot handle are left out');
  assert.deepEqual(await list('fabric'), ['26.4.1-rc-1*', '26.4', '26.4-pre-1*', '26.3', '1.21.11']);
  assert.deepEqual(await list('paper'), ['26.4', '26.3', '1.21.11', '1.21.10', '1.21'], 'a Paper id Mojang does not list is never offered');
  assert.deepEqual(await list('purpur'), ['26.3', '1.21.11', '1.21.10', '1.21', '1.20.1']);
  assert.deepEqual(await list('neoforge'), ['26.4*', '26.3', '1.21.11', '1.21.10', '1.21', '1.20.1'], 'beta-only NeoForge builds are test versions');
  assert.deepEqual(await list('forge'), ['26.3', '1.21.11', '1.20.1']);
});

test('versions compare newest first, with snapshots, pre-releases and release candidates before their release', () => {
  const ids = ['1.20.1', '26.4-pre-1', '1.21', '26.4', '26.4-snapshot-2', '1.21.11', '26.4-rc-1', '1.21.5-pre1', '26.3'];
  assert.deepEqual([...ids].sort((a, b) => compareGameVersions(b, a)), ['26.4', '26.4-rc-1', '26.4-pre-1', '26.4-snapshot-2', '26.3', '1.21.11', '1.21.5-pre1', '1.21', '1.20.1']);
  const annotated = annotateVersions([{ id: '26.4', test: false }, { id: '26.4-pre-1', test: true }, { id: '26.3', test: false }, { id: '1.21.11', test: false }], '26.3');
  assert.deepEqual(annotated.map(v => [v.id, v.relation]), [['26.4', 'newer'], ['26.4-pre-1', 'newer'], ['26.3', 'current'], ['1.21.11', 'older']]);
  assert.deepEqual(annotateVersions([{ id: '26.4', test: false }], null).map(v => v.relation), ['newer'], 'an unknown current version marks nothing as older');
});

/** A modded Fabric 26.3 world on this PC: Good Mod has a 26.4 build, Bad Mod doesn't. */
async function moddedWorld(t, { starts = true } = {}) {
  const root = await mkdtemp(path.join(scratch, 'version-switch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const official = await fakeOfficial(t, root);
  const good264 = await modJar(root, { id: 'goodmod', name: 'Good Mod', version: '2.0.0', depends: { minecraft: '26.4', fabricloader: '>=0.20.0' } });
  const oldGood = await modJar(root, { id: 'goodmod', name: 'Good Mod', version: '1.0.0', depends: { minecraft: '26.3' } });
  const oldBad = await modJar(root, { id: 'badmod', name: 'Bad Mod', version: '1.0.0', depends: { minecraft: '26.3' } });
  const modrinth = await fakeModrinth(t, [
    { id: 'GOODid01', slug: 'goodmod', title: 'Good Mod', versions: [{ id: 'GOODv1', number: '1.0.0', game_versions: ['26.3'], bytes: oldGood }, { id: 'GOODv2', number: '2.0.0', game_versions: ['26.4'], bytes: good264 }] },
    { id: 'BADid001', slug: 'badmod', title: 'Bad Mod', versions: [{ id: 'BADv01', number: '1.0.0', game_versions: ['26.3'], bytes: oldBad }] },
  ]);
  const java = await javaProbeFixture(root, { server: starts });
  const source = await fabricServerDir(root, path.join(root, 'source'), { mods: [], loader: '0.19.5', gameVersion: '26.3' });
  await writeFile(path.join(source, 'mods', 'goodmod-1.0.0.jar'), oldGood);
  await writeFile(path.join(source, 'mods', 'badmod-1.0.0.jar'), oldBad);
  await writeFile(path.join(source, 'seedhost-mods.json'), JSON.stringify({ version: 1, target: { loader: 'fabric', gameVersion: '26.3' }, mods: [
    { kind: 'server', name: 'goodmod-1.0.0.jar', source: { provider: 'modrinth', projectId: 'GOODid01', versionId: 'GOODv1', slug: 'goodmod', title: 'Good Mod', versionNumber: '1.0.0', sha512: hash(oldGood, 'sha512'), loader: 'fabric', gameVersion: '26.3' } },
    { kind: 'server', name: 'badmod-1.0.0.jar', source: { provider: 'modrinth', projectId: 'BADid001', versionId: 'BADv01', slug: 'badmod', title: 'Bad Mod', versionNumber: '1.0.0', sha512: hash(oldBad, 'sha512'), loader: 'fabric', gameVersion: '26.3' } },
  ] }));
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'server-port=0\nmax-players=10\nview-distance=12\n');
  await writeFile(path.join(source, 'world.dat'), 'the 26.3 world');
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity(), { serverSetup: new ServerSetupClient({ testOnly: { origin: official.origin } }), modrinth: modrinth.client });
  t.after(() => app.close().catch(() => {}));
  await app.open();
  await app.importExisting(source, true);
  const profile = { executable: java, args: ['-Xmx1G', '-jar', 'fabric-server-launch.jar', 'nogui'] };
  await app.saveProfile(profile);
  const id = (await app.getState()).server.id;
  return { app, id, root, profile };
}

test('the version list for a world marks its current version and separates newer from older', async t => {
  const { app, id } = await moddedWorld(t);
  const list = await app.listUpgradeVersions(id, {});
  assert.equal(list.loader, 'fabric');
  assert.equal(list.current, '26.3');
  assert.deepEqual(list.versions.map(v => [v.id, v.test, v.relation]), [['26.4.1-rc-1', true, 'newer'], ['26.4', false, 'newer'], ['26.4-pre-1', true, 'newer'], ['26.3', false, 'current'], ['1.21.11', false, 'older']]);
  const paper = await app.listUpgradeVersions(id, { loader: 'paper' });
  assert.equal(paper.loader, 'paper');
  assert.deepEqual(paper.versions.map(v => v.id), ['26.4', '26.3', '1.21.11', '1.21.10', '1.21']);
});

test('the switch plan names the mods that update and the ones that are turned off; going back warns and names the backup', async t => {
  const { app, id } = await moddedWorld(t);
  const up = await app.previewServerUpgrade(id, { targetGameVersion: '26.4' });
  assert.equal(up.downgrade, false);
  assert.deepEqual(up.update, ['Good Mod']);
  assert.deepEqual(up.turnOff, ['Bad Mod']);
  assert.equal(up.backupName, 'Before switching to Fabric 26.4');
  const down = await app.previewServerUpgrade(id, { targetGameVersion: '1.21.11' });
  assert.equal(down.downgrade, true, 'an older version is a downgrade');
  assert.equal(down.backupName, 'Before switching to Fabric 1.21.11');
});

test('switching backs up first, updates mods, turns off the ones with no build, then test-starts the server', async t => {
  const { app, id } = await moddedWorld(t);
  const before = (await app.getState()).server.serverDir;
  const result = await app.upgradeServer(id, { targetGameVersion: '26.4', updateMods: true });
  assert.deepEqual(result.modsUpdated, ['Good Mod → 2.0.0']);
  assert.deepEqual(result.modsTurnedOff, ['Bad Mod']);
  assert.equal(result.backupName, 'Before switching to Fabric 26.4');
  assert.equal(result.previousGameVersion, '26.3');
  assert.equal(result.testStart.ok, true, JSON.stringify(result.testStart));
  const serverDir = (await app.getState()).server.serverDir;
  assert.equal(serverDir, before, 'a good switch keeps the world folder');
  await access(path.join(serverDir, 'fixture-argv.txt')); // the fixture server really was started
  assert.deepEqual((await readdir(path.join(serverDir, 'mods'))).sort(), ['goodmod-2.0.0.jar']);
  assert.deepEqual(await readdir(path.join(serverDir, 'mods-turned-off')), ['badmod-1.0.0.jar'], 'the turned-off mod is kept, outside mods/');
  assert.equal(JSON.parse(await readFile(path.join(serverDir, 'seedhost-mods.json'), 'utf8')).target.gameVersion, '26.4');
  assert.equal((await app.getState()).server.state ?? 'offline', 'offline', 'the test start was stopped again');
  const backup = (await app.listSnapshots()).find(row => row.id === result.backupSnapshotId);
  assert.ok(backup?.pinned, 'the backup is pinned');
  assert.equal(backup.note, 'Before switching to Fabric 26.4', 'and shows its name in Backups');
});

test('a switch whose test start fails puts the previous version, mods and world back and says why', async t => {
  const { app, id, profile } = await moddedWorld(t, { starts: false });
  const before = (await app.listSnapshots()).length;
  await assert.rejects(app.upgradeServer(id, { targetGameVersion: '26.4', updateMods: true }), error => {
    assert.match(error.message, /^Switched back to Minecraft 26\.3: the server didn’t start on 26\.4\./);
    assert.match(error.message, /Your world, mods and settings are back as they were\./);
    return true;
  });
  const state = await app.getState();
  const serverDir = state.server.serverDir;
  assert.deepEqual(state.server.profile.args, profile.args, 'the previous launch settings are back');
  assert.deepEqual((await readdir(path.join(serverDir, 'mods'))).sort(), ['badmod-1.0.0.jar', 'goodmod-1.0.0.jar']);
  await assert.rejects(access(path.join(serverDir, 'mods-turned-off')), 'nothing is left turned off');
  assert.equal(JSON.parse(await readFile(path.join(serverDir, 'seedhost-mods.json'), 'utf8')).target.gameVersion, '26.3');
  assert.equal(await readFile(path.join(serverDir, 'world.dat'), 'utf8'), 'the 26.3 world');
  const rows = await app.listSnapshots();
  assert.ok(rows.length > before, 'the backup taken before the switch is kept');
  assert.equal(rows.find(row => row.current).note, 'Before switching to Fabric 26.4', 'the world is exactly that backup again');
});

test('going back to an older version is refused until its warning is confirmed, before anything is touched', async t => {
  const { app, id } = await moddedWorld(t);
  const serverDir = (await app.getState()).server.serverDir;
  const before = (await app.listSnapshots()).length;
  await assert.rejects(app.upgradeServer(id, { targetGameVersion: '1.21.11', updateMods: true }), /^Error: Going back to Minecraft 1\.21\.11 can damage your world\. Confirm the warning first\.$/);
  assert.equal((await app.listSnapshots()).length, before, 'no backup taken, nothing switched');
  // Confirmed: the switch is tried. This fake has no Fabric build for 1.21.11, so it fails and everything is put back.
  await assert.rejects(app.upgradeServer(id, { targetGameVersion: '1.21.11', updateMods: true, allowOlder: true }), error => {
    assert.match(error.message, /^Couldn’t switch to Minecraft 1\.21\.11: .+ Your world, mods and settings are back as they were\.$/s);
    return true;
  });
  const state = await app.getState();
  assert.equal(state.server.serverDir, serverDir, 'nothing on disk was replaced before the download failed');
  assert.deepEqual((await readdir(path.join(serverDir, 'mods'))).sort(), ['badmod-1.0.0.jar', 'goodmod-1.0.0.jar']);
  assert.equal(JSON.parse(await readFile(path.join(serverDir, 'seedhost-mods.json'), 'utf8')).target.gameVersion, '26.3');
  assert.equal((await app.listSnapshots()).find(row => row.pinned && row.note)?.note, 'Before switching to Fabric 1.21.11', 'the backup is still there, named');
});

test('IPC: the version list and the older-version confirmation are checked; the renderer can call them', async () => {
  const url = 'file:///seedhost/index.html';
  const invoke = (method, payload) => validateCall(method, payload, url, url, { senderId: 1, expectedSenderId: 1, isMainFrame: true });
  const sid = 'a'.repeat(32);
  assert.deepEqual(invoke('listUpgradeVersions', { id: sid }), { id: sid });
  assert.deepEqual(invoke('listUpgradeVersions', { id: sid, loader: 'paper' }), { id: sid, loader: 'paper' });
  assert.throws(() => invoke('listUpgradeVersions', { id: sid, loader: 'bukkit' }));
  assert.throws(() => invoke('listUpgradeVersions', { id: sid, test: true }));
  assert.throws(() => invoke('listUpgradeVersions', { id: '../x' }));
  assert.deepEqual(invoke('upgradeServer', { id: sid, targetGameVersion: '1.20.1', updateMods: true, allowOlder: true }), { id: sid, targetGameVersion: '1.20.1', updateMods: true, allowOlder: true });
  assert.deepEqual(invoke('upgradeServer', { id: sid, targetGameVersion: '26.4', updateMods: false }), { id: sid, targetGameVersion: '26.4', updateMods: false });
  assert.throws(() => invoke('upgradeServer', { id: sid, targetGameVersion: '1.20.1', updateMods: true, allowOlder: 'yes' }));
  const preload = await readFile(new URL('../apps/desktop/preload.cts', import.meta.url), 'utf8');
  assert.match(preload, /'listUpgradeVersions'/);
  const renderer = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  assert.match(renderer, /listUpgradeVersions: '[^']+'/, 'a plain-English busy label');
  const main = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  assert.match(main, /case 'listUpgradeVersions':/);
  assert.match(/case 'upgradeServer':[\s\S]*?\n\s*}/.exec(main)?.[0] ?? '', /allowOlder/, 'main passes the confirmation through');
});

test('RAM recommendation is a narrow range for this PC, loader, mods, players and view distance', () => {
  const MiB = 1024 * 1024;
  const table = [
    // [PC total GB, free GB, loader, mods, mod MiB, players, view distance] → [low GB, high GB, reason]
    [[16, 10, 'vanilla', 0, 0, 20, 10], [2.5, 4, 'Vanilla, 20 players, view distance 10']],
    [[16, 10, 'fabric', 24, 60, 10, 12], [2.5, 4, 'Fabric with 24 mods, 10 players, view distance 12']],
    [[16, 10, 'fabric', 120, 500, 20, 12], [5.5, 7, 'Fabric with 120 mods, 20 players, view distance 12']],
    [[4, 2, 'vanilla', 0, 0, 5, 8], [1.5, 2, 'Vanilla, 5 players, view distance 8']],
    [[32, 20, 'neoforge', 200, 600, 8, 10], [8.5, 10, 'NeoForge with 200 mods, 8 players, view distance 10']],
    [[8, 6, 'forge', 150, 400, 10, 10], [3.5, 4.5, 'Forge with 150 mods, 10 players, view distance 10']],
    [[16, 10, 'paper', 1, 5, 30, 8], [2.5, 4, 'Paper with 1 plugin, 30 players, view distance 8']],
  ];
  for (const [[total, free, loader, modCount, modMiB, maxPlayers, viewDistance], [low, high, reason]] of table) {
    const advice = adviseMemory({ totalMiB: total * 1024, freeMiB: free * 1024, loader, modCount, modBytes: modMiB * MiB, maxPlayers, viewDistance });
    const label = `${total} GB PC, ${reason}`;
    assert.deepEqual([advice.low / 1024, advice.high / 1024], [low, high], label);
    assert.ok(advice.high - advice.low >= 512 && advice.high - advice.low <= 2048, `${label}: 0.5–2 GB wide`);
    assert.equal(advice.reason, reason, label);
    assert.ok(advice.high <= total * 1024 * 0.6, `${label}: leaves this PC enough memory`);
  }
  assert.match(adviseMemory({ totalMiB: 8192, freeMiB: 6144, loader: 'forge', modCount: 150, modBytes: 400 * MiB, maxPlayers: 10, viewDistance: 10 }).note, /more than this PC can spare/);
  assert.match(adviseMemory({ totalMiB: 16384, freeMiB: 2048, loader: 'fabric', modCount: 24, modBytes: 60 * MiB, maxPlayers: 10, viewDistance: 12 }).note, /Only 2 GB is free right now/);
  assert.equal(adviseMemory({ totalMiB: 16384, freeMiB: 12288, loader: 'vanilla', modCount: 0, modBytes: 0, maxPlayers: 20, viewDistance: 10 }).note, null);
  assert.equal(adviseMemory({ totalMiB: null, freeMiB: null, loader: 'vanilla', modCount: 0, modBytes: 0, maxPlayers: 20, viewDistance: 10 }), null, 'no reading, no advice');
});

test('the world dashboard carries its memory advice; the app state carries one for a new world', async t => {
  const { app, id } = await moddedWorld(t);
  const dashboard = await app.getServerDashboard(id);
  assert.match(dashboard.memoryAdvice.reason, /^Fabric with 2 mods, 10 players, view distance 12$/);
  assert.ok(dashboard.memoryAdvice.high - dashboard.memoryAdvice.low <= 2048);
  const state = await app.getState();
  assert.match(state.system.memoryAdvice.reason, /^Vanilla, 20 players, view distance 10$/);
});
