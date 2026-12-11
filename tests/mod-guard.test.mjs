import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { ServerSetupClient } from '../dist/src/core/server-setup.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { FAKE_FABRIC_SERVER, clumps, fabricApi, fabricServerDir, fakeFabricMeta, fakeModrinth, jarBytes, modJar } from './fabric-fixtures.mjs';
import { javaProbeFixture } from './java-probe-fixture.mjs';

// "Adding a mod must never leave the user with a server that won't start." The server process is a node script that
// stands in for Java + Fabric (NOT Java, NOT Minecraft); the mod jars, the mod check and the Modrinth/Fabric
// download paths are real, against loopback stand-ins.
const scratch = process.env.TMPDIR;
assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');

const sodium = { id: 'sodium', name: 'Sodium', version: '0.8.2+mc26.4', environment: 'client', depends: { minecraft: '~26.4', fabricloader: '>=0.18.0' } };
const betterStats = { id: 'betterstats', name: 'Better Statistics Screen', version: '4.0.0', depends: { minecraft: '26.4', 'cloth-config': '>=20.0.0', fabricloader: '>=0.18' } };
const cloth = { id: 'cloth-config', name: 'Cloth Config v20', version: '20.0.149', depends: { minecraft: '>=26.4', fabricloader: '*' } };
const lithium = (version, minecraft = '26.4') => ({ id: 'lithium', name: 'Lithium', version, depends: { minecraft, fabricloader: '>=0.18.0' } });
const crashy = { id: 'crashy', name: 'Crashy', version: '1.0.0', depends: { minecraft: '26.4' } };

async function world(t, { mods = [clumps, fabricApi], loader = '0.20.1' } = {}) {
  const root = await mkdtemp(path.join(scratch, 'mod-guard-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const meta = await fakeFabricMeta(t, root);
  const lithium021 = await modJar(root, lithium('0.21.0'));
  const modrinth = await fakeModrinth(t, [
    { id: 'CLOTHid1', slug: 'cloth-config', title: 'Cloth Config API', versions: [{ id: 'CLOTHv20', number: '20.0.149', bytes: await modJar(root, cloth) }] },
    { id: 'LITHid01', slug: 'lithium', title: 'Lithium', versions: [
      { id: 'LITHv021', number: '0.21.0', bytes: lithium021, date: '2026-11-01T00:00:00Z' },
      // Listed for 26.4 on Modrinth, but the jar itself says Minecraft 26.5: the update must be refused.
      { id: 'LITHv022', number: '0.22.0', bytes: await modJar(root, lithium('0.22.0', '>=26.5')), date: '2026-12-01T00:00:00Z' },
    ] },
  ]);
  const script = path.join(root, 'fake-fabric-server.mjs');
  await writeFile(script, FAKE_FABRIC_SERVER);
  const source = await fabricServerDir(root, path.join(root, 'source'), { mods, loader });
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'motd=Clover Springs\nserver-port=0\n');
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity(), { serverSetup: new ServerSetupClient({ testOnly: { origin: meta.origin } }), modrinth: modrinth.client });
  t.after(() => app.close().catch(() => {}));
  await app.open();
  await app.importExisting(source, true);
  await app.saveProfile({ executable: process.execPath, args: [script] });
  const jar = async (spec, name = `${spec.id}-${spec.version}.jar`) => { const file = path.join(root, 'picked', name); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, await modJar(root, spec)); return file; };
  const state = async () => (await app.getState()).server;
  const serverMods = async () => (await readdir(path.join((await state()).serverDir, 'mods'))).filter((name) => name.endsWith('.jar')).sort();
  return { root, app, jar, state, serverMods, meta, modrinth, lithium021 };
}
const startAndStop = async (app) => { await app.startServer(true); assert.equal((await app.getState()).server.state, 'running'); await app.stopServer(); };

test('a players\'-game-only mod is moved to the players\' mods by itself, and the server still starts', async (t) => {
  const f = await world(t);
  await f.app.addMods('server', [await f.jar(sodium, 'sodium-fabric-0.8.2+mc26.4.jar')]);
  const server = await f.state();
  assert.deepEqual(await f.serverMods(), ['clumps-26.4.1.jar', 'fabric-api-0.169.3+26.4.jar']);
  assert.deepEqual(server.mods.client.map((mod) => mod.name), ['sodium-fabric-0.8.2+mc26.4.jar']);
  assert.deepEqual(server.modSafety.notice.fixes, ['Moved Sodium to the players\' mods: it only runs in the game']);
  await startAndStop(f.app);
});

test('a mod for another loader is refused before anything changes, naming the mod and the reason', async (t) => {
  const f = await world(t);
  const before = await f.serverMods();
  const create = path.join(f.root, 'create-1.20.1-0.5.1.j.jar');
  await writeFile(create, await jarBytes(f.root, { 'META-INF/mods.toml': 'modLoader="javafml"\nloaderVersion="[47,)"\n[[mods]]\nmodId="create"\nversion="0.5.1.j"\ndisplayName="Create"\n' }));
  await assert.rejects(f.app.addMods('server', [create]), (error) => {
    assert.match(error.message, /^Didn’t add create-1\.20\.1-0\.5\.1\.j\.jar: Create 0\.5\.1\.j is a Forge mod; this server runs Fabric/);
    assert.match(error.message, /Nothing was changed/);
    return true;
  });
  assert.deepEqual(await f.serverMods(), before);
  assert.match((await f.state()).modSafety.notice.problem, /Create 0\.5\.1\.j is a Forge mod/);
  await startAndStop(f.app);
});

test('a mod for another Minecraft version is refused when added', async (t) => {
  const f = await world(t);
  await assert.rejects(f.app.addMods('server', [await f.jar({ ...clumps, version: '26.5.0', depends: { minecraft: '26.5' } }, 'Clumps-26.5.0.jar')]),
    /Clumps 26\.5\.0 needs Minecraft 26\.5; this server runs 26\.4/);
  assert.deepEqual(await f.serverMods(), ['clumps-26.4.1.jar', 'fabric-api-0.169.3+26.4.jar']);
});

test('a missing required mod is installed from Modrinth by itself and named', async (t) => {
  const f = await world(t);
  await f.app.addMods('server', [await f.jar(betterStats)]);
  assert.ok((await f.serverMods()).includes('cloth-config-20.0.149.jar'), (await f.serverMods()).join(', '));
  assert.deepEqual((await f.state()).modSafety.notice.fixes, ['Added Cloth Config API, which Better Statistics Screen needs']);
  await startAndStop(f.app);
});

test('adding a newer copy of a mod removes the older one by itself', async (t) => {
  const f = await world(t);
  await f.app.addMods('server', [await f.jar({ ...clumps, version: '26.4.2' }, 'Clumps-fabric-26.4-26.4.2.jar')]);
  assert.deepEqual(await f.serverMods(), ['Clumps-fabric-26.4-26.4.2.jar', 'fabric-api-0.169.3+26.4.jar']);
  assert.match((await f.state()).modSafety.notice.fixes[0], /^Removed the older copy of Clumps \(clumps-26\.4\.1\.jar\)$/);
});

test('removing a mod another mod needs is refused, and nothing is removed', async (t) => {
  const f = await world(t, { mods: [betterStats, cloth] });
  await assert.rejects(f.app.removeMod('server', 'cloth-config-20.0.149.jar'), /Didn’t remove cloth-config-20\.0\.149\.jar: Better Statistics Screen 4\.0\.0 needs cloth-config 20\.0\.0 or later, which isn’t installed\. Remove Better Statistics Screen first/);
  assert.ok((await f.serverMods()).includes('cloth-config-20.0.149.jar'));
});

test('Start refuses, before Java runs, a mod the server can\'t load that got in some other way', async (t) => {
  const f = await world(t);
  await writeFile(path.join((await f.state()).serverDir, 'mods', 'old-lithium.jar'), await modJar(f.root, lithium('0.12.0', '1.21.1')));
  await assert.rejects(f.app.startServer(true), /Lithium 0\.12\.0 needs Minecraft 1\.21\.1; this server runs 26\.4\. Pick another version of Lithium in the Mods tab, or remove it\./);
  assert.equal((await f.state()).state, 'offline');
  assert.doesNotMatch((await f.app.getState()).logs.join('\n'), /Loading Minecraft/);
});

test('the picker never installs a version the server can\'t load (Modrinth lists it, its jar disagrees)', async (t) => {
  const f = await world(t);
  const before = await f.serverMods();
  await assert.rejects(f.app.installMod({ projectId: 'lithium', targets: ['server'] }), (error) => {
    assert.match(error.message, /^Didn’t add Lithium: Lithium 0\.22\.0 needs Minecraft 26\.5 or later; this server runs 26\.4/);
    return true;
  });
  assert.deepEqual(await f.serverMods(), before);
});

test('updating a mod to a version the server can\'t load is refused, and the old version stays', async (t) => {
  const f = await world(t);
  await writeFile(path.join((await f.state()).serverDir, 'mods', 'lithium-0.21.0.jar'), f.lithium021);
  await assert.rejects(f.app.updateMod({ kind: 'server', name: 'lithium-0.21.0.jar' }), (error) => {
    assert.match(error.message, /^Didn’t update Lithium: Lithium 0\.22\.0 needs Minecraft 26\.5 or later; this server runs 26\.4\. The version you had is still installed\./);
    return true;
  });
  assert.deepEqual(await f.serverMods(), ['clumps-26.4.1.jar', 'fabric-api-0.169.3+26.4.jar', 'lithium-0.21.0.jar']);
  await startAndStop(f.app);
});

test('the last mods that worked are remembered; after a change breaks Start, one undo puts them back exactly', async (t) => {
  const f = await world(t);
  await startAndStop(f.app);
  const worked = await f.serverMods();
  await f.app.addMods('server', [await f.jar(crashy)]);
  const failure = await f.app.startServer(true).then(() => null, (error) => error);
  assert.ok(failure, 'the start fails');
  assert.match(failure.message, /crashy/i, 'the real cause from the server');
  assert.match(failure.message, /Undo the last mod change/);
  const before = await f.state();
  assert.equal(before.modSafety.undo.available, true);
  const undone = await f.app.undoModChange();
  assert.deepEqual(undone.restored.sort(), worked);
  assert.deepEqual(await f.serverMods(), worked);
  assert.equal((await f.state()).modSafety.undo.available, false);
  await startAndStop(f.app);
});

test('group world: a member\'s mod change that breaks Start is undone by the owner, and the undo travels to the member', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'mod-guard-group-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const meta = await fakeFabricMeta(t, root);
  const script = path.join(root, 'fake-fabric-server.mjs');
  await writeFile(script, FAKE_FABRIC_SERVER);
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Clover Springs' });
  const make = async (name) => new SeedHostApplication(path.join(root, name), await createIdentity(), {
    resolveGroupLaunchProfile: async () => ({ executable: process.execPath, args: [script] }), groupHandbackCheckMs: 200, groupHandbackWaitMs: 8000,
    serverSetup: new ServerSetupClient({ testOnly: { origin: meta.origin } }),
  });
  const owner = await make('owner'), member = await make('member');
  t.after(async () => { for (const app of [owner, member]) await app.close().catch(() => {}); await relay.close(); });
  await relay.open(); await relay.listen(); await owner.open(); await member.open();
  await relay.trust('Owner', owner.identity.fingerprint); await relay.setOwner(owner.identity.fingerprint);
  await owner.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  const source = await fabricServerDir(root, path.join(root, 'source'), { mods: [clumps], loader: '0.20.1' });
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'server-port=0\n');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'pugsy' });
  const pin = relay.identity.fingerprint;
  await owner.parkAtRelay(); await relay.settled();
  await member.claimPendingGroup(pin); await member.parkAtRelay(); await relay.settled();
  // The world starts once with Clumps: that set is remembered inside the world.
  await owner.startGroup(pin, true); await owner.stopServer(); await relay.settled();
  // The member adds a mod that crashes the server; their Start fails and the world goes back to the group.
  const crashJar = path.join(root, 'crashy-1.0.0.jar');
  await writeFile(crashJar, await modJar(root, crashy));
  await member.addMods('server', [crashJar]); await relay.settled();
  const failure = await member.startGroup(pin, true).then(() => null, (error) => error);
  assert.ok(failure && /Undo the last mod change/.test(failure.message), failure?.message);
  await relay.settled();
  // The owner presses Undo: the group's world gets the mods that worked, and the member's next Start works.
  await owner.syncGroupWorld().catch(() => {});
  await owner.undoModChange(); await relay.settled();
  await member.startGroup(pin, true);
  const server = (await member.getState()).server;
  assert.equal(server.state, 'running');
  assert.deepEqual((await readdir(path.join(server.serverDir, 'mods'))).sort(), ['clumps-26.4.1.jar']);
  await member.stopServer();
});

test('a mod depending on a Fabric API submodule auto-installs Fabric API from Modrinth', async (t) => {
  const f = await world(t, { mods: [clumps] });
  const needsSubmodule = { id: 'cmdmod', name: 'Command Mod', version: '1.0.0', depends: { minecraft: '26.4', 'fabric-advancement-api-v1': '*' } };
  // Add fabric-api to a fresh world with fabric-api in fakeModrinth
  const root = await mkdtemp(path.join(scratch, 'mod-guard-fapi-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const meta = await fakeFabricMeta(t, root);
  const modrinth = await fakeModrinth(t, [
    { id: 'P7dR8mSH', slug: 'fabric-api', title: 'Fabric API', versions: [{ id: 'FAPIv1', number: '0.169.3+26.4', bytes: await modJar(root, fabricApi) }] },
  ]);
  const script = path.join(root, 'fake-fabric-server.mjs');
  await writeFile(script, FAKE_FABRIC_SERVER);
  const source = await fabricServerDir(root, path.join(root, 'source'), { mods: [clumps], loader: '0.20.1' });
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'motd=Test\nserver-port=0\n');
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity(), { serverSetup: new ServerSetupClient({ testOnly: { origin: meta.origin } }), modrinth: modrinth.client });
  t.after(() => app.close().catch(() => {}));
  await app.open();
  await app.importExisting(source, true);
  await app.saveProfile({ executable: process.execPath, args: [script] });
  const jarFile = path.join(root, 'cmdmod-1.0.0.jar');
  await writeFile(jarFile, await modJar(root, needsSubmodule));
  await app.addMods('server', [jarFile]);
  const state = (await app.getState()).server;
  const installed = (await readdir(path.join(state.serverDir, 'mods'))).sort();
  assert.ok(installed.includes('fabric-api-0.169.3+26.4.jar'), installed.join(', '));
  assert.deepEqual(state.modSafety.notice.fixes, ['Added Fabric API, which Command Mod needs']);
  void f;
});

test('an update that upgrades Fabric Loader and then fails preflight rolls back both the mod AND the loader', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'mod-guard-upd-rollback-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const meta = await fakeFabricMeta(t, root);
  const { readInstalledFabricLoader } = await import('../dist/src/core/fabric-loader.js');
  const oldLithium = await modJar(root, { id: 'lithium', name: 'Lithium', version: '0.21.0', depends: { minecraft: '26.4', fabricloader: '>=0.19.0' } });
  const badNewLithium = await modJar(root, { id: 'lithium', name: 'Lithium', version: '0.22.0', depends: { minecraft: '26.5', fabricloader: '>=0.20.1' } });
  const modrinth = await fakeModrinth(t, [
    { id: 'LITHid01', slug: 'lithium', title: 'Lithium', versions: [
      { id: 'LITHv021', number: '0.21.0', bytes: oldLithium, date: '2026-11-01T00:00:00Z' },
      { id: 'LITHv022', number: '0.22.0', bytes: badNewLithium, date: '2026-12-01T00:00:00Z' },
    ] },
  ]);
  const source = await fabricServerDir(root, path.join(root, 'source'), { mods: [], loader: '0.19.5' });
  await writeFile(path.join(source, 'mods', 'lithium-0.21.0.jar'), oldLithium);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'server-port=0\n');
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity(), { serverSetup: new ServerSetupClient({ testOnly: { origin: meta.origin } }), modrinth: modrinth.client });
  t.after(() => app.close().catch(() => {}));
  await app.open();
  await app.importExisting(source, true);
  await assert.rejects(app.updateMod({ kind: 'server', name: 'lithium-0.21.0.jar' }), /Didn’t update Lithium:/);
  const serverDir = (await app.getState()).server.serverDir;
  assert.deepEqual(await readInstalledFabricLoader(serverDir), { layout: 'seedhost', version: '0.19.5' }, 'loader upgrade rolled back with refused update');
  assert.deepEqual((await readdir(path.join(serverDir, 'mods'))).sort(), ['lithium-0.21.0.jar']);
});

test('adding a mod that triggers a Fabric Loader update reports plain progress in state.busy', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'mod-guard-busy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const meta = await fakeFabricMeta(t, root);
  const source = await fabricServerDir(root, path.join(root, 'source'), { mods: [], loader: '0.19.5' });
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'server-port=0\n');
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity(), { serverSetup: new ServerSetupClient({ testOnly: { origin: meta.origin } }) });
  t.after(() => app.close().catch(() => {}));
  await app.open();
  await app.importExisting(source, true);
  const busySeen = [];
  app.onEvent((event) => { if (event.type === 'state') { const b = app.busy; if (b) busySeen.push(b); } });
  const jarFile = path.join(root, 'Clumps-26.4.1.jar');
  await writeFile(jarFile, await modJar(root, clumps));
  await app.addMods('server', [jarFile]);
  assert.ok(busySeen.some((op) => /: updating Fabric Loader to 0\.20\.1$/.test(op)), `expected loader update busy text, saw: ${busySeen.join(', ')}`);
});

test('server upgrade bulk mod updates refuse a mod version whose jar disagrees with the new server', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'mod-guard-bulk-upd-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { createServer } = await import('node:http');
  const { createHash } = await import('node:crypto');
  const hash = (b, a = 'sha1') => createHash(a).update(b).digest('hex');
  const jar = await jarBytes(root, { 'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\r\n' });
  const asm = await jarBytes(root, { 'org/objectweb/asm/Opcodes.class': 'asm' });
  const { loaderJar } = await import('./fabric-fixtures.mjs');
  const loader201 = await loaderJar(root, '0.20.1');
  let origin;
  const setupServer = createServer((req, res) => {
    const metaJson = () => JSON.stringify({ id: '26.4', javaVersion: { majorVersion: 25 }, downloads: { server: { url: origin + '/server.jar', sha1: hash(jar), size: jar.length } } });
    if (req.url === '/mc/game/version_manifest_v2.json') return res.end(JSON.stringify({ latest: { release: '26.4' }, versions: [{ id: '26.4', type: 'release', url: origin + '/version', sha1: hash(metaJson()) }] }));
    if (req.url === '/version') return res.end(metaJson());
    if (req.url === '/server.jar') return res.end(jar);
    if (req.url === '/v2/versions/loader/26.4') return res.end(JSON.stringify([{ loader: { version: '0.20.1', stable: true }, intermediary: { maven: 'net.fabricmc:intermediary:0.0.0', version: '0.0.0', stable: true }, launcherMeta: { version: 2, min_java_version: 8 } }]));
    if (req.url === '/v2/versions/loader/26.4/0.20.1/server/json') return res.end(JSON.stringify({ id: 'fabric-loader-0.20.1-26.4', inheritsFrom: '26.4', mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotServer', libraries: [
      { name: 'org.ow2.asm:asm:9.10.1', url: origin + '/', sha256: hash(asm, 'sha256'), size: asm.length },
      { name: 'net.fabricmc:fabric-loader:0.20.1', url: origin + '/', sha256: hash(loader201, 'sha256'), size: loader201.length },
    ] }));
    if (req.url === '/org/ow2/asm/asm/9.10.1/asm-9.10.1.jar') return res.end(asm);
    if (req.url === '/net/fabricmc/fabric-loader/0.20.1/fabric-loader-0.20.1.jar') return res.end(loader201);
    res.statusCode = 404; res.end('missing');
  });
  await new Promise((r) => setupServer.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${setupServer.address().port}`;
  t.after(() => { setupServer.closeAllConnections(); return new Promise((r) => setupServer.close(r)); });
  const goodMod264 = await modJar(root, { id: 'goodmod', name: 'Good Mod', version: '2.0.0', depends: { minecraft: '26.4', fabricloader: '>=0.20.0' } });
  const badMod265 = await modJar(root, { id: 'badmod', name: 'Bad Mod', version: '2.0.0', depends: { minecraft: '26.5', fabricloader: '>=0.20.0' } });
  const oldGood = await modJar(root, { id: 'goodmod', name: 'Good Mod', version: '1.0.0', depends: { minecraft: '26.3' } });
  const oldBad = await modJar(root, { id: 'badmod', name: 'Bad Mod', version: '1.0.0', depends: { minecraft: '26.3' } });
  const modrinth = await fakeModrinth(t, [
    { id: 'GOODid01', slug: 'goodmod', title: 'Good Mod', versions: [{ id: 'GOODv2', number: '2.0.0', game_versions: ['26.4'], bytes: goodMod264 }] },
    { id: 'BADid001', slug: 'badmod', title: 'Bad Mod', versions: [{ id: 'BADv02', number: '2.0.0', game_versions: ['26.4'], bytes: badMod265 }] },
  ]);
  // The switch test-starts the server afterwards: a native stand-in that prints Done and stops (NOT Java, NOT Minecraft).
  const javaExe = await javaProbeFixture(root, { version: '25.0.1' });
  const source = await fabricServerDir(root, path.join(root, 'source'), { mods: [], loader: '0.19.5', gameVersion: '26.3' });
  await writeFile(path.join(source, 'mods', 'goodmod-1.0.0.jar'), oldGood);
  await writeFile(path.join(source, 'mods', 'badmod-1.0.0.jar'), oldBad);
  await writeFile(path.join(source, 'seedhost-mods.json'), JSON.stringify({ version: 1, target: { loader: 'fabric', gameVersion: '26.3' }, mods: [
    { kind: 'server', name: 'goodmod-1.0.0.jar', source: { provider: 'modrinth', projectId: 'GOODid01', versionId: 'GOODv1', slug: 'goodmod', title: 'Good Mod', versionNumber: '1.0.0', sha512: hash(oldGood, 'sha512'), loader: 'fabric', gameVersion: '26.3' } },
    { kind: 'server', name: 'badmod-1.0.0.jar', source: { provider: 'modrinth', projectId: 'BADid001', versionId: 'BADv01', slug: 'badmod', title: 'Bad Mod', versionNumber: '1.0.0', sha512: hash(oldBad, 'sha512'), loader: 'fabric', gameVersion: '26.3' } },
  ] }));
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'server-port=0\n');
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity(), { serverSetup: new ServerSetupClient({ testOnly: { origin } }), modrinth: modrinth.client });
  t.after(() => app.close().catch(() => {}));
  await app.open();
  await app.importExisting(source, true);
  await app.saveProfile({ executable: javaExe, args: ['-Xmx1G', '-jar', 'fabric-server-launch.jar', 'nogui'] });
  const serverId = (await app.getState()).server.id;
  const result = await app.upgradeServer(serverId, { targetGameVersion: '26.4', targetLoader: 'fabric', updateMods: true });
  assert.equal(result.modsUpdated.length, 1, 'only the compatible mod updated: ' + JSON.stringify(result));
  assert.equal(result.modsFailed.length, 1, 'the incompatible mod update was refused');
  assert.match(result.modsFailed[0].reason, /Bad Mod 2\.0\.0 needs Minecraft 26\.5; this server runs 26\.4/);
  assert.deepEqual(result.modsTurnedOff, ['Bad Mod'], 'the refused mod is turned off, so the switched server still starts');
  const serverDir = (await app.getState()).server.serverDir;
  const jars = (await readdir(path.join(serverDir, 'mods'))).sort();
  assert.ok(jars.includes('goodmod-2.0.0.jar'), jars.join(', '));
  assert.equal(jars.includes('badmod-2.0.0.jar'), false, 'broken 26.5 jar was NOT left in mods/');
});
