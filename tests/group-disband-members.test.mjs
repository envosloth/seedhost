// The owner disbanding a hosting group removes every member's copy of the world (the user's request). The newest
// version reaches the owner's PC first: when a member's PC still has it, the disband waits (the owner can cancel) and
// nothing is deleted anywhere until the world is safely back. Members that are offline remove their copy when their
// app next opens. The owner keeps the world as a normal world.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';
import * as relayClient from '../dist/src/core/relay-client.js';
import { validateCall } from '../dist/src/core/ipc-policy.js';

const fake = path.resolve('tools/fake-java-server.mjs');
const launch = async () => ({ executable: process.execPath, args: [fake, '--lifetime-ms=30000'] });

async function group(t, { memberHolds = false } = {}) {
  assert.ok(process.env.TMPDIR, 'disposable scratch root required');
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'seed-disband-members-'));
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Pals group' });
  const ownerIdentity = await createIdentity(), memberIdentity = await createIdentity();
  const apps = [];
  const make = (who, identity, options = {}) => { const app = new SeedHostApplication(path.join(root, who), identity, { resolveGroupLaunchProfile: launch, groupHandbackCheckMs: 0, groupDisbandCheckMs: 0, ...options }); apps.push(app); return app; };
  const owner = make('owner', ownerIdentity), member = make('member', memberIdentity);
  t.after(async () => { for (const app of apps) await app.close().catch(() => undefined); await relay.close(); await rm(root, { recursive: true, force: true }); });
  await relay.open(); await relay.listen({ host: '127.0.0.1', port: 0 }); await owner.open(); await member.open();
  await relay.trust('Angel', owner.identity.fingerprint); await relay.setOwner(owner.identity.fingerprint);
  const pin = relay.identity.fingerprint;
  await owner.addPeer({ name: relay.name, fingerprint: pin, ...relay.endpoint });
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), 'owner world'); await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: pin, parkOnStop: true });
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Pugsy', serverId: null });
  await member.claimPendingGroup(pin); await relay.settled();
  if (!memberHolds) { await member.parkAtRelay(); await relay.settled(); }
  const ownerServer = (await owner.getState()).server, memberServer = (await member.getState()).server;
  const reopenMember = async (options) => { const again = make('member', memberIdentity, options); await again.open(); return again; };
  return { root, relay, owner, member, pin, ownerServer, memberServer, reopenMember };
}

test('disband with the world resting on the group: each member’s copy is removed with a plain notice; the owner keeps a normal world', { timeout: 120000 }, async t => {
  const { relay, owner, member, pin, ownerServer, memberServer } = await group(t);
  const result = await owner.disbandGroup(ownerServer.id, pin);
  assert.equal(result.disbanded, true);
  const kept = (await owner.getState()).server;
  assert.equal(kept.group, null, 'the owner keeps the world as a normal world');
  assert.equal(kept.ownership.state, 'owned');
  assert.equal(await readFile(path.join(kept.serverDir, 'world.bin'), 'utf8'), 'owner world');

  // Before the member's app acts on it, the group still reads as closed (not "can't reach") everywhere else.
  assert.equal((await member.checkHostingGroups()).find(g => g.fingerprint === pin)?.closed, true);

  const removed = await member.checkGroupDisbands();
  assert.deepEqual(removed.map(entry => entry.serverId), [memberServer.id]);
  const state = await member.getState();
  assert.equal(state.servers.some(entry => entry.id === memberServer.id), false, 'the member’s copy left the library');
  assert.equal(existsSync(memberServer.serverDir), false, 'and its files are gone');
  assert.equal(state.pendingGroups.some(group => group.fingerprint === pin), false);
  const notice = state.groupDisbands.notices[0];
  assert.equal(notice.text, `Angel disbanded Pals group. Your copy of ${memberServer.name} was removed.`);

  // Told once: the group no longer answers this PC, and a second check changes nothing.
  assert.deepEqual(await member.checkGroupDisbands(), []);
  await assert.rejects(async () => relayClient.relayDisbandNotice(member.identity, { fingerprint: pin, ...relay.endpoint }));
  await member.dismissDisbandNotice(notice.id);
  assert.deepEqual((await member.getState()).groupDisbands.notices, []);
});

test('a member holding a newer version: disband waits and deletes nothing until the newest version is on the owner’s PC', { timeout: 120000 }, async t => {
  const { owner, member, pin, ownerServer, memberServer, relay } = await group(t, { memberHolds: true });
  await writeFile(path.join(memberServer.serverDir, 'world.bin'), 'newest from Pugsy');
  const waiting = await owner.disbandGroup(ownerServer.id, pin);
  assert.equal(waiting.disbanded, false);
  assert.equal(waiting.waitingFor, 'Pugsy');
  const pending = (await owner.getState()).groupDisbands.waiting;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].text, 'Waiting for Pugsy’s PC to send the newest version');
  assert.equal((await owner.getState()).server.group?.fingerprint, pin, 'the group is still open');

  // Nothing is deleted while the newest version is only on the member's PC.
  assert.deepEqual(await member.checkGroupDisbands(), []);
  assert.equal(await readFile(path.join(memberServer.serverDir, 'world.bin'), 'utf8'), 'newest from Pugsy');
  assert.deepEqual(await owner.finishPendingDisbands(), [], 'still waiting');

  // The member's PC sends the world back: the disband finishes with that version on the owner's PC.
  await member.parkAtRelay(); await relay.settled();
  const finished = await owner.finishPendingDisbands();
  assert.deepEqual(finished.map(entry => entry.fingerprint), [pin]);
  const kept = (await owner.getState()).server;
  assert.equal(kept.group, null);
  assert.equal(kept.ownership.state, 'owned');
  assert.equal(await readFile(path.join(kept.serverDir, 'world.bin'), 'utf8'), 'newest from Pugsy', 'the newest version is on the owner’s PC');
  assert.deepEqual((await owner.getState()).groupDisbands.waiting, []);

  assert.deepEqual((await member.checkGroupDisbands()).map(entry => entry.serverId), [memberServer.id]);
  assert.equal(existsSync(memberServer.serverDir), false);
});

test('a member holding the world is offline: disband waits; Cancel leaves the group exactly as it was', { timeout: 120000 }, async t => {
  const { owner, member, pin, ownerServer, memberServer } = await group(t, { memberHolds: true });
  await member.close();
  const waiting = await owner.disbandGroup(ownerServer.id, pin);
  assert.equal(waiting.disbanded, false);
  assert.deepEqual(await owner.finishPendingDisbands(), []);
  await owner.cancelDisband(pin);
  assert.deepEqual((await owner.getState()).groupDisbands.waiting, []);
  assert.deepEqual(await owner.finishPendingDisbands(), []);
  assert.equal((await owner.checkGroupDisband(ownerServer.id, pin)).disbanded, false, 'the group is still open');
  assert.equal((await owner.getState()).server.group?.fingerprint, pin);
  assert.equal(existsSync(memberServer.serverDir), true, 'the member’s copy is untouched');
});

test('disband is refused while a member is hosting', { timeout: 120000 }, async t => {
  const { owner, member, pin, ownerServer } = await group(t);
  await member.startGroup(pin, true);
  try {
    await assert.rejects(owner.disbandGroup(ownerServer.id, pin), /Pugsy is hosting right now\. Ask them to stop, then disband\./);
    assert.deepEqual((await owner.getState()).groupDisbands.waiting, [], 'no waiting disband was recorded');
    assert.equal((await owner.getState()).server.group?.fingerprint, pin);
  } finally { await member.stopServer(); }
});

test('a member offline at disband time removes its copy when its app next opens', { timeout: 120000 }, async t => {
  const { owner, member, pin, ownerServer, memberServer, reopenMember } = await group(t);
  await member.close();
  assert.equal((await owner.disbandGroup(ownerServer.id, pin)).disbanded, true);
  const again = await reopenMember({ groupDisbandCheckMs: 200 });
  const deadline = Date.now() + 20000;
  // The app forgets the copy first and deletes its files after, so wait for both (deleting is slow on Windows).
  while (((await again.getState()).servers.some(entry => entry.id === memberServer.id) || existsSync(memberServer.serverDir)) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 200));
  const state = await again.getState();
  assert.equal(state.servers.some(entry => entry.id === memberServer.id), false, 'removed at the next start');
  assert.equal(existsSync(memberServer.serverDir), false);
  assert.equal(state.groupDisbands.notices.length, 1);
});

test('IPC policy validates cancelDisband and dismissDisbandNotice strictly', () => {
  const url = 'file:///seedhost/index.html', ctx = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
  const fp = 'a'.repeat(64), id = '0123abcd-0000-4000-8000-0123456789ab';
  assert.deepEqual(validateCall('cancelDisband', { fingerprint: fp }, url, url, ctx), { fingerprint: fp });
  assert.deepEqual(validateCall('dismissDisbandNotice', { id }, url, url, ctx), { id });
  for (const [method, payload] of [['cancelDisband', { fingerprint: 'nope' }], ['cancelDisband', { fingerprint: fp, extra: 1 }], ['dismissDisbandNotice', { id: '../x' }], ['dismissDisbandNotice', {}]]) {
    assert.throws(() => validateCall(method, payload, url, url, ctx));
  }
});

test('a group schedule follows the world; another host never silently runs an imported command',async t=>{
 const {owner,member,ownerServer,memberServer,pin,relay}=await group(t);
 const job={name:'Tip',action:'announce',intervalMinutes:10,command:'Drink water',enabled:true};
 await owner.saveServerSchedule(ownerServer.id,job);
 await owner.saveServerSchedule(ownerServer.id,{...job,name:'Command',action:'command',command:'list'});
 await relay.settled();await member.claimFromRelay();
 const jobs=(await member.getServerDashboard(memberServer.id)).schedules;
 assert.equal(jobs.find(x=>x.action==='announce')?.command,'Drink water');
 assert.equal(jobs.find(x=>x.action==='command')?.enabled,false);
});
