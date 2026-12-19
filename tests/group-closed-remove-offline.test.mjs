import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';

// The owner disbands a group, and their always-on PC then goes offline (normal: the group is gone). A member whose
// app already saw the group's own always-on PC refuse it (authenticated "closed") must be able to remove the group from
// its list. Before, "Remove from list" asked the offline PC again and failed with "Leave was not verified" forever.
const fake = path.resolve('tools/fake-java-server.mjs');
const launch = async () => ({ executable: process.execPath, args: [fake, '--lifetime-ms=30000'] });

async function disbanded(t, { claim = false } = {}) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'sh-closed-offline-'));
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'envo_sloth group' });
  const memberIdentity = await createIdentity();
  const apps = [];
  const make = async (who, identity) => { const app = new SeedHostApplication(path.join(root, who), identity ?? await createIdentity(), { resolveGroupLaunchProfile: launch, groupHandbackCheckMs: 0, groupDisbandCheckMs: 0 }); apps.push(app); await app.open(); return app; };
  t.after(async () => { for (const app of apps) await app.close().catch(() => undefined); await relay.close().catch(() => undefined); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await relay.open(); await relay.listen({ host: '127.0.0.1', port: 0 });
  const owner = await make('owner'), member = await make('member', memberIdentity);
  await relay.trust('envo_sloth', owner.identity.fingerprint); await relay.setOwner(owner.identity.fingerprint);
  const pin = relay.identity.fingerprint;
  await owner.addPeer({ name: relay.name, fingerprint: pin, ...relay.endpoint });
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), 'owner world'); await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: pin, parkOnStop: true });
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'pugsy', serverId: null });
  if (claim) { await member.claimPendingGroup(pin); await relay.settled(); await member.parkAtRelay(); await relay.settled(); }
  const ownerServer = (await owner.getState()).server;
  assert.equal((await owner.disbandGroup(ownerServer.id, pin)).disbanded, true);
  const reopen = () => make('member', memberIdentity);
  return { relay, owner, member, pin, reopen };
}

test('a group already confirmed closed is removed from the list even though its always-on PC is now offline', async (t) => {
  const f = await disbanded(t);
  const [check] = await f.member.checkHostingGroups();
  assert.equal(check.closed, true, 'precondition: the member saw the group closed');
  await f.relay.close();
  const result = await f.member.leaveGroup(null, f.pin);
  assert.equal(result.left, true);
  assert.deepEqual(await f.member.listHostingGroups(), [], 'the closed group is gone from the list');
});

test('the confirmed closure survives a restart, so Remove from list still works', async (t) => {
  const f = await disbanded(t);
  await f.member.checkHostingGroups();
  await f.relay.close();
  await f.member.close();
  const again = await f.reopen();
  const [listed] = await again.listHostingGroups();
  assert.equal(listed.closed, true, 'still shown as closed (not just unreachable) after the app restarts');
  const [check] = await again.checkHostingGroups();
  assert.equal(check.closed, true, 'an unreachable check does not hide the confirmed closure');
  assert.equal((await again.leaveGroup(null, f.pin)).left, true);
  assert.deepEqual(await again.listHostingGroups(), []);
});

test('a group that is only unreachable (never confirmed closed) still refuses to be left offline', async (t) => {
  const f = await disbanded(t);
  await f.relay.close(); // gone before this PC ever heard "closed"
  await assert.rejects(f.member.leaveGroup(null, f.pin), /Leave was not verified/);
  assert.equal((await f.member.listHostingGroups()).length, 1, 'membership retained');
});

// The member's copy was handed back, so the group already has that world and this copy is out of date. With the
// group's always-on PC online, leaving a closed group removes such a copy; offline must do the same. Keeping it would
// leave a world that can neither start nor be deleted (its ownership points at the closed group's PC).
test('an out-of-date copy from a confirmed-closed group is removed when its always-on PC is offline, as when online', async (t) => {
  const f = await disbanded(t, { claim: true });
  const before = (await f.member.getState()).server;
  await f.member.checkHostingGroups();
  await f.relay.close();
  const result = await f.member.leaveGroup(before.id, f.pin);
  assert.equal(result.left, true);
  assert.equal(result.deleted, true, 'the stale copy is removed');
  const state = await f.member.getState();
  assert.ok(!state.servers.some((entry) => entry.id === before.id), 'no stuck world is left in the list');
  assert.deepEqual(await f.member.listHostingGroups(), []);
});
