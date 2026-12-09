import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';

// A member who leaves a hosting group loses its copy of the group's world on that PC. The relay only lets a member
// leave once it no longer holds the newest world, so the group (owner and other members) keeps every change.
const fake = path.resolve('tools/fake-java-server.mjs');
async function group(t) {
  assert.ok(process.env.TMPDIR?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'seed-leave-delete-'));
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Shared world' });
  const launch = async () => ({ executable: process.execPath, args: [fake, '--lifetime-ms=30000'] });
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), { resolveGroupLaunchProfile: launch });
  const member = new SeedHostApplication(path.join(root, 'member'), await createIdentity(), { resolveGroupLaunchProfile: launch });
  t.after(async () => { await member.close(); await owner.close(); await relay.close(); await rm(root, { recursive: true, force: true }); });
  await relay.open(); await relay.listen({ host: '127.0.0.1', port: 0 }); await owner.open(); await member.open();
  await relay.trust('Owner', owner.identity.fingerprint); await relay.setOwner(owner.identity.fingerprint);
  await owner.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), 'owner world'); await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member' });
  await owner.parkAtRelay(); await relay.settled();
  const pin = relay.identity.fingerprint;
  await member.startGroup(pin, true);
  const hosted = (await member.getState()).server;
  assert.equal(hosted.state, 'running', 'the member downloaded and hosts the group world');
  await writeFile(path.join(hosted.serverDir, 'member-edit.txt'), 'kept by the group');
  await member.stopServer(); await relay.settled();
  return { relay, owner, member, pin, hosted };
}

test('leaving a group deletes the member\'s copy of the world; the group keeps it', { timeout: 120000 }, async t => {
  const { relay, owner, member, pin, hosted } = await group(t);
  const local = (await member.getState()).servers.find(entry => entry.id === hosted.id);
  assert.ok(local, 'the member has a local copy before leaving');
  const result = await member.leaveGroup(hosted.id, pin);
  assert.deepEqual(result, { left: true, serverId: hosted.id, fingerprint: pin, deleted: true });
  const after = await member.getState();
  assert.equal(after.servers.some(entry => entry.id === hosted.id), false, 'removed from the member\'s library');
  assert.equal(after.pendingGroups.some(entry => entry.fingerprint === pin), false, 'no leftover group entry');
  assert.equal(existsSync(hosted.serverDir), false, 'the member\'s world files are deleted');
  // The group still has the member's last edit: the owner starts and gets it.
  await owner.startGroup(pin, true);
  assert.equal(await readFile(path.join((await owner.getState()).server.serverDir, 'member-edit.txt'), 'utf8'), 'kept by the group');
  await owner.stopServer(); await relay.settled();
});

test('after the relay confirms the leave, a failing cleanup step never stops the copy being deleted or fails the leave', { timeout: 120000 }, async t => {
  const { member, pin, hosted } = await group(t);
  // TEST-ONLY seam: deleting the group's playit credential folder fails (on Windows a locked file gives EBUSY/EPERM).
  member.purgeGroupAddress = async () => { throw Object.assign(new Error('EBUSY: resource busy or locked (fixture)'), { code: 'EBUSY' }); };
  const result = await member.leaveGroup(hosted.id, pin);
  assert.deepEqual(result, { left: true, serverId: hosted.id, fingerprint: pin, deleted: true }, 'the verified leave is reported as done');
  assert.equal((await member.getState()).servers.some(entry => entry.id === hosted.id), false);
  assert.equal(existsSync(hosted.serverDir), false, 'the copy is still deleted');
});

test('leaving never deletes a folder outside this app\'s managed server folders', { timeout: 120000 }, async t => {
  const { member, pin, hosted } = await group(t);
  // A saved server whose folder is not one of this profile's managed copies (a damaged or hand-edited profile).
  const outside = path.join(path.dirname(member.root), 'not-managed-world');
  await mkdir(outside); await writeFile(path.join(outside, 'precious.txt'), 'user data');
  member.saved.servers.find(entry => entry.id === hosted.id).serverDir = outside;
  const result = await member.leaveGroup(hosted.id, pin);
  assert.equal(result.left, true);
  assert.equal((await member.getState()).servers.some(entry => entry.id === hosted.id), false, 'removed from the library');
  assert.equal(await readFile(path.join(outside, 'precious.txt'), 'utf8'), 'user data', 'a folder outside managed/servers is never deleted');
});

// The owner disbanded the group (or removed this PC). Its always-on PC then refuses this PC outright, so the leave
// itself can never be acknowledged, and the member's outdated copy stayed with no way to remove it. That refusal comes
// from the pinned always-on PC over the verified connection, so it is proof the membership already ended.
test('after the owner disbands the group, Leave on a member removes its outdated copy', { timeout: 120000 }, async t => {
  const { owner, member, pin, hosted } = await group(t);
  const ownerServer = (await owner.getState()).server;
  const disbanded = await owner.disbandGroup(ownerServer.id, pin);
  assert.equal(disbanded.disbanded, true);
  await assert.rejects(member.listFriends(), /no longer admits this PC: the group was closed or this PC was removed/, 'the member is told the group closed, not that it is offline');
  const result = await member.leaveGroup(hosted.id, pin);
  assert.deepEqual(result, { left: true, serverId: hosted.id, fingerprint: pin, deleted: true });
  const after = await member.getState();
  assert.equal(after.servers.some(entry => entry.id === hosted.id), false, 'removed from the member\'s library');
  assert.equal(after.pendingGroups.some(entry => entry.fingerprint === pin), false, 'no leftover group entry');
  assert.equal(existsSync(hosted.serverDir), false, 'the outdated copy is deleted');
});

// The user pressed Delete on the closed group's outdated copy (the natural button) and was told "Only a server whose
// ownership is safely held by this PC can be deleted". A copy this PC handed back to its group is removed by leaving.
test('Delete on a member\'s handed-back copy of a closed group removes it', { timeout: 120000 }, async t => {
  const { owner, member, pin, hosted } = await group(t);
  await owner.disbandGroup((await owner.getState()).server.id, pin);
  await member.deleteServer(hosted.id);
  const after = await member.getState();
  assert.equal(after.servers.some(entry => entry.id === hosted.id), false, 'removed from the member\'s library');
  assert.equal(after.pendingGroups.some(entry => entry.fingerprint === pin), false, 'no leftover group entry');
  assert.equal(existsSync(hosted.serverDir), false, 'the outdated copy is deleted');
});

test('Delete on a member\'s handed-back copy of an open group leaves the group; the group keeps the world', { timeout: 120000 }, async t => {
  const { relay, owner, member, pin, hosted } = await group(t);
  await member.deleteServer(hosted.id);
  assert.equal((await member.getState()).servers.some(entry => entry.id === hosted.id), false);
  assert.equal(existsSync(hosted.serverDir), false);
  await owner.startGroup(pin, true);
  assert.equal(await readFile(path.join((await owner.getState()).server.serverDir, 'member-edit.txt'), 'utf8'), 'kept by the group');
  await owner.stopServer(); await relay.settled();
});

test('Delete never removes a handed-back copy while the group can\'t be reached', { timeout: 120000 }, async t => {
  const { relay, member, hosted } = await group(t);
  await relay.close();
  await assert.rejects(member.deleteServer(hosted.id), /online|verified|relay|reach|connect/i);
  assert.equal((await member.getState()).servers.some(entry => entry.id === hosted.id), true, 'still in the library');
  assert.equal(existsSync(hosted.serverDir), true, 'files untouched');
});

test('a leave the group cannot verify deletes nothing', { timeout: 120000 }, async t => {
  const { relay, member, pin, hosted } = await group(t);
  await relay.close();
  await assert.rejects(member.leaveGroup(hosted.id, pin), /online|verified|relay|reach|connect/i);
  const after = await member.getState();
  assert.equal(after.servers.some(entry => entry.id === hosted.id), true, 'still in the library');
  assert.equal(existsSync(hosted.serverDir), true, 'files untouched');
});

// Like Delete, a copy removed by leaving keeps no playit address: its tunnel slot and Minecraft port are freed.
// Drives the compiled main-process IPC case with TEST-ONLY backend and playit seams (no real playit.gg calls).
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
async function leaveIpc(left, release) {
  const main = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  const begin = main.indexOf("case 'leaveGroup':"), end = main.indexOf("case 'disbandGroup':", begin);
  assert.ok(begin >= 0 && end > begin, 'leaveGroup IPC case');
  const calls = [];
  const backend = { leaveGroup: async (id, fingerprint) => { calls.push(['leave', id, fingerprint]); return left; } };
  const publicAddress = { release: async id => { calls.push(['release', id]); return release(); } };
  const run = new AsyncFunction('backend', 'publicAddress', 'p', `let appNotice=null;const result=await (async()=>{switch('leaveGroup'){${main.slice(begin, end)}}})();return {result,appNotice};`);
  return { ...await run(backend, publicAddress, { id: 'a'.repeat(32), fingerprint: 'c'.repeat(64) }), calls };
}
test('leaving with the copy deleted frees its playit address; a kept copy keeps it', async () => {
  const deleted = { left: true, serverId: 'a'.repeat(32), fingerprint: 'c'.repeat(64), deleted: true };
  let ipc = await leaveIpc(deleted, () => ({ released: true, detail: 'Removed' }));
  assert.deepEqual(ipc.calls, [['leave', 'a'.repeat(32), 'c'.repeat(64)], ['release', 'a'.repeat(32)]]);
  assert.deepEqual(ipc.result, deleted); assert.equal(ipc.appNotice, null);
  ipc = await leaveIpc({ ...deleted, deleted: false }, () => assert.fail('a kept copy keeps its address'));
  assert.deepEqual(ipc.calls, [['leave', 'a'.repeat(32), 'c'.repeat(64)]]);
  // The leave itself already succeeded: a playit failure is a notice (retried at next start), never a failed leave.
  ipc = await leaveIpc(deleted, () => { throw new Error('provider unreachable ' + 'f'.repeat(40)); });
  assert.deepEqual(ipc.result, deleted);
  assert.match(ipc.appNotice, /playit address could not be removed yet \(provider unreachable \[redacted\]\)/);
  ipc = await leaveIpc(deleted, () => ({ released: false, detail: 'playit did not confirm' }));
  assert.match(ipc.appNotice, /playit did not confirm/);
});
