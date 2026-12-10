import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';

// Synthetic process and jar bytes only (NOT Java, NOT Minecraft); the pinned loopback TLS and relay are real.
const fakeProcess = path.resolve('tools/fake-java-server.mjs');
const launch = async () => ({ executable: process.execPath, args: [fakeProcess, '--lifetime-ms=30000'] });

async function fixture(t) {
  const scratch = process.env.TMPDIR;
  assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
  const root = await mkdtemp(path.join(scratch, 'seedhost-member-edits-'));
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Shared world' });
  // A short hand-back check so a PC that holds the world without hosting it gives it back within the test's time.
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), { resolveGroupLaunchProfile: launch, groupHandbackCheckMs: 300 });
  const member = new SeedHostApplication(path.join(root, 'member'), await createIdentity(), { resolveGroupLaunchProfile: launch, groupHandbackCheckMs: 300 });
  t.after(async () => {
    await member.close(); await owner.close(); await relay.close();
    await rm(root, { recursive: true, force: true });
  });
  await relay.open(); await relay.listen(); await owner.open(); await member.open();
  await relay.trust('Owner', owner.identity.fingerprint);
  await relay.setOwner(owner.identity.fingerprint);
  await owner.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), 'initial');
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'motd=initial\ndifficulty=easy\nserver-port=0\n');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member' });
  const pin = relay.identity.fingerprint;
  // The usual steady state: the world is parked on the always-on PC and both PCs have a (stale-able) local copy.
  await owner.parkAtRelay(); await relay.settled();
  await member.claimPendingGroup(pin); await member.parkAtRelay(); await relay.settled();
  const jars = path.join(root, 'jars');
  await mkdir(jars);
  const jar = async (name) => {
    const file = path.join(jars, name);
    await writeFile(file, Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('synthetic ' + name)]));
    return file;
  };
  return { root, owner, member, relay, pin, jar };
}

const serverDir = async (app) => (await app.getState()).server.serverDir;
const properties = async (app) => readFile(path.join(await serverDir(app), 'server.properties'), 'utf8');
const serverMods = async (app) => (await app.getState()).server.mods.server.map((mod) => mod.name);
const clientMods = async (app) => (await app.getState()).server.mods.client.map((mod) => mod.name);
const serverId = async (app) => (await app.getState()).server.id;
// server.properties saves go through the Windows-only safe writer (windows-server-writer.ts); elsewhere the shared
// "game settings" change used is the world's version/type (mod target), which the app supports on every platform.
const nativeSave = process.platform === 'win32';
async function changeSetting(app, value) {
  if (nativeSave) await app.saveServerSettings(await serverId(app), { motd: value });
  else await app.saveModTarget({ loader: 'fabric', gameVersion: value });
}
async function assertSetting(app, value) {
  if (nativeSave) assert.match(await properties(app), new RegExp(`^motd=${value.replace(/[.]/g, '\\.')}$`, 'm'));
  else assert.deepEqual((await app.getState()).server.modTarget, { loader: 'fabric', gameVersion: value, detected: false });
}

test('a member adds a mod and changes a setting; the owner hosts with both; the owner removes the mod; the member sees it gone', async (t) => {
  const { root, owner, member, relay, pin, jar } = await fixture(t);
  assert.equal((await member.getState()).server.ownership.state, 'transferred', 'the member does not hold the world');
  const before = await relay.custody();
  const setting = nativeSave ? 'Set by the member' : '1.21.1';

  await member.addMods('server', [await jar('member-mod.jar')]);
  await member.addMods('client', [await jar('member-client.jar')]);
  await changeSetting(member, setting);

  // Each change became the group's newest revision on the always-on PC, and the member gave the world back.
  const after = await relay.custody();
  assert.equal(after.state, 'owned', 'the world is parked again, free for anyone');
  assert.ok(after.generation > before.generation, 'the edits are a newer group revision');
  assert.equal((await member.getState()).server.ownership.state, 'transferred');

  // The owner never held the world while the member edited; hosting brings both changes.
  await owner.startGroup(pin, true);
  assert.equal((await owner.getState()).server.state, 'running');
  assert.deepEqual(await serverMods(owner), ['member-mod.jar']);
  await assertSetting(owner, setting);
  await owner.stopServer(); await relay.settled();

  // The client pack export on the owner reflects the member's client mod.
  assert.equal((await owner.exportClientPack(path.join(root, 'owner-pack.zip'))).mods, 1);

  await owner.removeMod('server', 'member-mod.jar');
  assert.equal((await relay.custody()).state, 'owned');

  // The member's local copy is stale until it looks again; looking syncs the newest revision without custody.
  assert.deepEqual(await serverMods(member), ['member-mod.jar']);
  const synced = await member.syncGroupWorld();
  assert.equal(synced.updated, true);
  assert.deepEqual(await serverMods(member), []);
  assert.deepEqual(await clientMods(member), ['member-client.jar']);
  await assertSetting(member, setting);
  assert.equal((await member.getState()).server.ownership.state, 'transferred', 'looking never takes the world');
  assert.equal((await relay.custody()).state, 'owned');
  assert.equal((await member.syncGroupWorld()).updated, false, 'already current');
});

test('the client pack export always reflects the group\'s current mods, even before the member looks', async (t) => {
  const { owner, member, jar, root } = await fixture(t);
  await owner.addMods('client', [await jar('owner-client.jar')]);
  assert.equal((await member.exportClientPack(path.join(root, 'member-pack.zip'))).mods, 1);
  assert.deepEqual(await clientMods(member), ['owner-client.jar']);
});

test('a member can change the game version/type and per-PC launch settings stay on that PC', async (t) => {
  const { owner, member, relay } = await fixture(t);
  await member.saveModTarget({ loader: 'fabric', gameVersion: '1.21.1' });
  await owner.syncGroupWorld();
  assert.deepEqual((await owner.getState()).server.modTarget, { loader: 'fabric', gameVersion: '1.21.1', detected: false });
  assert.equal((await relay.custody()).state, 'owned');
  // RAM / Java path are per-PC: a member's launch settings never reach the owner.
  const ownerProfile = (await owner.getState()).server.profile;
  await member.saveProfile({ executable: process.execPath, args: ['-Xmx3G', fakeProcess] });
  await member.saveModTarget({ loader: 'fabric', gameVersion: '1.21.4' });
  await owner.syncGroupWorld();
  assert.deepEqual((await owner.getState()).server.profile, ownerProfile);
  assert.deepEqual((await member.getState()).server.profile.args, ['-Xmx3G', fakeProcess]);
});

test('editing while someone else hosts is refused with a clear message and changes nothing', async (t) => {
  const { owner, member, relay, pin, jar } = await fixture(t);
  await owner.startGroup(pin, true); await relay.settled();
  const custody = await relay.custody();
  const before = await serverDir(member);
  const hosting = 'Owner is hosting right now — try again when they stop. Nothing was changed.';
  await assert.rejects(member.saveServerSettings(await serverId(member), { motd: 'too early' }), { message: hosting });
  await assert.rejects(member.addMods('server', [await jar('too-early.jar')]), { message: hosting });
  await assert.rejects(member.removeMod('server', 'anything.jar'), { message: hosting });
  await assert.rejects(member.saveModTarget({ loader: 'fabric', gameVersion: '1.21.1' }), { message: hosting });
  assert.deepEqual(await relay.custody(), custody);
  assert.equal(await serverDir(member), before);
  assert.deepEqual(await serverMods(member), []);
  assert.equal((await owner.getState()).server.state, 'running');
  await owner.stopServer(); await relay.settled();
  await member.addMods('server', [await jar('after-stop.jar')]);
  await owner.syncGroupWorld();
  assert.deepEqual(await serverMods(owner), ['after-stop.jar']);
});

test('concurrent edits never silently overwrite each other', async (t) => {
  const { owner, member, relay, jar } = await fixture(t);
  // The owner holds the world without hosting it (a stopped checkout): the member's edit waits until the owner's app
  // hands it back by itself, then applies on top of the group's newest revision, never on a stale copy.
  await owner.claimFromRelay(); await relay.settled();
  await member.addMods('server', [await jar('member-a.jar')]);
  assert.equal((await relay.custody()).state, 'owned');
  // ... and the owner's later edit is applied on top of the member's.
  await owner.addMods('server', [await jar('owner-a.jar')]);
  assert.equal((await relay.custody()).state, 'owned');
  await owner.syncGroupWorld();
  assert.deepEqual(await serverMods(owner), ['member-a.jar', 'owner-a.jar']);

  // Truly simultaneous edits: every edit that reports success is in the final revision, and every refusal says
  // who has the world. No reported success is ever lost.
  const ownerJar = await jar('owner-b.jar'), memberJar = await jar('member-b.jar');
  const outcomes = await Promise.allSettled([owner.addMods('server', [ownerJar]), member.addMods('server', [memberJar])]);
  assert.ok(outcomes.some((outcome) => outcome.status === 'fulfilled'));
  for (const outcome of outcomes) {
    if (outcome.status === 'rejected') assert.match(outcome.reason.message, /^(Owner|Member)( has the group’s world right now| is taking the group’s world right now|’s PC has the world)/);
  }
  await relay.settled();
  assert.equal((await relay.custody()).state, 'owned', 'nobody is left holding the world');
  await owner.syncGroupWorld();
  const final = await serverMods(owner);
  assert.ok(final.includes('member-a.jar') && final.includes('owner-a.jar'));
  assert.equal(final.includes('owner-b.jar'), outcomes[0].status === 'fulfilled');
  assert.equal(final.includes('member-b.jar'), outcomes[1].status === 'fulfilled');
  console.log('SIMULTANEOUS EDITS: ' + outcomes.map((outcome) => outcome.status).join(', '));
});

test('server.properties edits from two PCs merge instead of overwriting', { skip: nativeSave ? false : 'safe server.properties save is Windows-only' }, async (t) => {
  const { owner, member } = await fixture(t);
  await owner.saveServerSettings(await serverId(owner), { motd: 'owner edit' });
  await member.saveServerSettings(await serverId(member), { difficulty: 'hard' });
  await owner.syncGroupWorld();
  const merged = await properties(owner);
  assert.match(merged, /^motd=owner edit$/m);
  assert.match(merged, /^difficulty=hard$/m);
});

test('a change that fails after checkout still hands the unchanged world back to the group', async (t) => {
  const { root, member, relay } = await fixture(t);
  const before = await relay.custody();
  const notAJar = path.join(root, 'broken.jar');
  await writeFile(notAJar, 'not a zip archive');
  await assert.rejects(member.addMods('server', [notAJar]), /not a valid jar/);
  const after = await relay.custody();
  assert.equal(after.state, 'owned', 'nobody is left holding the world');
  assert.ok(after.generation > before.generation);
  assert.equal((await member.getState()).server.ownership.state, 'transferred');
  assert.deepEqual(await serverMods(member), []);
});

test('an unreachable always-on PC refuses the edit instead of changing an unshared copy', async (t) => {
  const { member, relay, jar } = await fixture(t);
  const before = await serverDir(member);
  await relay.close();
  await assert.rejects(member.addMods('server', [await jar('offline.jar')]), /unreachable.*Nothing was changed/);
  assert.equal(await serverDir(member), before);
  assert.deepEqual(await serverMods(member), []);
  assert.equal((await member.getState()).server.ownership.state, 'transferred');
});
