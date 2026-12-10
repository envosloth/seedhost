import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { ServerSetupClient } from '../dist/src/core/server-setup.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { FAKE_FABRIC_SERVER, clumps, fabricApi, fabricServerDir, fakeFabricMeta, modJar } from './fabric-fixtures.mjs';

const fabric = await import('../dist/src/core/fabric-loader.js').catch((error) => { if (error.code === 'ERR_MODULE_NOT_FOUND') return {}; throw error; });

// The user's world: Minecraft 26.4 on Fabric Loader 0.19.5 with Clumps (needs 0.20.1+) and Fabric API (needs 0.20.0+).
// The server process is a node script standing in for Java + Fabric (NOT Java, NOT Minecraft); the loader files,
// mod jars and the Fabric download path are real, against a loopback stand-in for meta/maven.fabricmc.net.
const scratch = process.env.TMPDIR;
assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');

async function solo(t, { mods = [clumps, fabricApi], meta: metaOptions = {} } = {}) {
  const root = await mkdtemp(path.join(scratch, 'fabric-upgrade-'));
  const meta = await fakeFabricMeta(t, root, metaOptions);
  const script = path.join(root, 'fake-fabric-server.mjs');
  await writeFile(script, FAKE_FABRIC_SERVER);
  const source = await fabricServerDir(root, path.join(root, 'source'), { mods });
  await mkdir(path.join(source, 'world'));
  await writeFile(path.join(source, 'world', 'level.dat'), 'my world');
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'motd=Clover Springs\nserver-port=0\n');
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity(), { serverSetup: new ServerSetupClient({ testOnly: { origin: meta.origin } }) });
  t.after(async () => { await app.close().catch(() => {}); await rm(root, { recursive: true, force: true }); });
  await app.open();
  await app.importExisting(source, true);
  await app.saveProfile({ executable: process.execPath, args: [script] });
  const server = async () => (await app.getState()).server;
  return { root, app, meta, script, server, logs: async () => (await app.getState()).logs };
}

test('Start updates an old Fabric Loader in place so current mods work, keeping the world, settings and mods', async (t) => {
  const f = await solo(t);
  const before = await f.server();
  const modsBefore = (await readdir(path.join(before.serverDir, 'mods'))).sort();
  await f.app.startServer(true);
  const after = await f.server();
  assert.equal(after.state, 'running');
  assert.deepEqual(await fabric.readInstalledFabricLoader(after.serverDir), { layout: 'seedhost', version: '0.20.1' });
  const logs = (await f.logs()).join('\n');
  assert.match(logs, /Updating Fabric Loader to 0\.20\.1 so your mods work…/);
  assert.match(logs, /Loading Minecraft 26\.4 with Fabric Loader 0\.20\.1/);
  assert.equal(await readFile(path.join(after.serverDir, 'world', 'level.dat'), 'utf8'), 'my world');
  assert.match(await readFile(path.join(after.serverDir, 'server.properties'), 'utf8'), /motd=Clover Springs/);
  assert.deepEqual((await readdir(path.join(after.serverDir, 'mods'))).sort(), modsBefore);
  assert.deepEqual(after.profile.args, [f.script], 'the launch settings are unchanged');
  await f.app.stopServer();
  // Nothing to do the next time: no Fabric download on a server whose loader already suits its mods.
  const requests = f.meta.requests.length;
  await f.app.startServer(true);
  assert.equal(f.meta.requests.length, requests);
  await f.app.stopServer();
});

test('when no Fabric Loader can satisfy the mods, Start refuses with a plain message and never launches the server', async (t) => {
  const f = await solo(t, { mods: [{ ...clumps, depends: { fabricloader: '>=9.0.0' } }] });
  await assert.rejects(f.app.startServer(true), (error) => {
    assert.match(error.message, /Clumps needs a newer Fabric Loader \(9\.0\.0 or later\); this server has 0\.19\.5/);
    assert.match(error.message, /Mods tab/);
    assert.doesNotMatch(error.message, /AOT|readiness|exit code/);
    return true;
  });
  const server = await f.server();
  assert.equal(server.state, 'offline');
  assert.doesNotMatch((await f.logs()).join('\n'), /Loading Minecraft/, 'Java/Fabric was never launched');
  assert.deepEqual(await fabric.readInstalledFabricLoader(server.serverDir), { layout: 'seedhost', version: '0.19.5' });
});

test('when the Fabric download fails, Start explains it and does not launch into the known failure', async (t) => {
  const f = await solo(t, { meta: { down: true } });
  await assert.rejects(f.app.startServer(true), (error) => {
    assert.match(error.message, /Clumps and Fabric API need a newer Fabric Loader \(0\.20\.1 or later\); this server has 0\.19\.5/);
    assert.match(error.message, /couldn’t download/i);
    return true;
  });
  assert.doesNotMatch((await f.logs()).join('\n'), /Loading Minecraft/);
  // Back online: the next Start just works.
  f.meta.setDown(false);
  await f.app.startServer(true);
  assert.equal((await f.server()).state, 'running');
  await f.app.stopServer();
});

test('adding a mod that needs a newer Fabric Loader updates the loader right away', async (t) => {
  const f = await solo(t, { mods: [] });
  const jar = path.join(f.root, 'Clumps-fabric-26.4-26.4.1.jar');
  await writeFile(jar, await modJar(f.root, clumps));
  await f.app.addMods('server', [jar]);
  const server = await f.server();
  assert.deepEqual(await fabric.readInstalledFabricLoader(server.serverDir), { layout: 'seedhost', version: '0.20.1' });
  assert.match((await f.logs()).join('\n'), /Updating Fabric Loader to 0\.20\.1 so your mods work…/);
});

// ---- group worlds: the loader travels with the world, and a member's PC can update it by itself ----

async function group(t, { ownerMeta = {}, memberMeta = {} } = {}) {
  const root = await mkdtemp(path.join(scratch, 'fabric-group-'));
  const script = path.join(root, 'fake-fabric-server.mjs');
  await writeFile(script, FAKE_FABRIC_SERVER);
  const metaA = await fakeFabricMeta(t, root, ownerMeta);
  const metaB = await fakeFabricMeta(t, root, memberMeta);
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Clover Springs' });
  const launch = async () => ({ executable: process.execPath, args: [script] });
  const make = async (name, meta) => new SeedHostApplication(path.join(root, name), await createIdentity(), {
    resolveGroupLaunchProfile: launch, groupHandbackCheckMs: 200, groupHandbackWaitMs: 8000,
    serverSetup: new ServerSetupClient({ testOnly: { origin: meta.origin } }),
  });
  const owner = await make('owner', metaA), member = await make('member', metaB);
  t.after(async () => {
    for (const app of [owner, member]) await app.close().catch(() => {});
    await relay.close();
    await rm(root, { recursive: true, force: true });
  });
  await relay.open(); await relay.listen(); await owner.open(); await member.open();
  await relay.trust('Owner', owner.identity.fingerprint);
  await relay.setOwner(owner.identity.fingerprint);
  await owner.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  const source = await fabricServerDir(root, path.join(root, 'source'), { mods: [fabricApi.nested[0]] });
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'motd=Clover Springs\nserver-port=0\n');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'pugsy' });
  const pin = relay.identity.fingerprint;
  await owner.parkAtRelay(); await relay.settled();
  await member.claimPendingGroup(pin); await member.parkAtRelay(); await relay.settled();
  const jar = path.join(root, 'Clumps-fabric-26.4-26.4.1.jar');
  await writeFile(jar, await modJar(root, clumps));
  return { root, relay, owner, member, pin, metaA, metaB, jar };
}

test('group world: the owner adds a mod needing a newer loader, and the member then starts it with no download', async (t) => {
  const f = await group(t);
  await f.owner.addMods('server', [f.jar]);
  await f.relay.settled();
  assert.equal((await f.relay.custody()).state, 'owned', 'the edit went back to the group');
  await f.member.startGroup(f.pin, true);
  const server = (await f.member.getState()).server;
  assert.equal(server.state, 'running');
  assert.deepEqual(await fabric.readInstalledFabricLoader(server.serverDir), { layout: 'seedhost', version: '0.20.1' });
  assert.equal(f.metaB.requests.length, 0, 'the updated loader came with the world');
  await f.member.stopServer();
});

test('group world: if the owner\'s PC couldn\'t update the loader, the member\'s Start updates it, and it travels on', async (t) => {
  const f = await group(t, { ownerMeta: { down: true } });
  await f.owner.addMods('server', [f.jar]);
  await f.relay.settled();
  await f.member.startGroup(f.pin, true);
  const server = (await f.member.getState()).server;
  assert.equal(server.state, 'running');
  assert.deepEqual(await fabric.readInstalledFabricLoader(server.serverDir), { layout: 'seedhost', version: '0.20.1' });
  await f.member.stopServer(); await f.relay.settled();
  // The owner, still offline for Fabric downloads, starts the member's copy: the new loader came back with it.
  await f.owner.startGroup(f.pin, true);
  const ownerCopy = (await f.owner.getState()).server;
  assert.equal(ownerCopy.state, 'running');
  assert.deepEqual(await fabric.readInstalledFabricLoader(ownerCopy.serverDir), { layout: 'seedhost', version: '0.20.1' });
  await f.owner.stopServer();
});
