// The first Start of a group whose relay holds no world yet belongs to the group owner. A member who presses it
// must be told that (not a revision conflict), and must be able to leave a group whose world they never published.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { RelayNode } from '../dist/src/core/relay.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';

const FAKE = path.resolve('tools/fake-java-server.mjs');

test('a member who presses Multi-host Start on an empty group gets an actionable answer', async t => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'group-first-park-'));
  const world = async name => { const dir = path.join(root, name); await mkdir(dir); await writeFile(path.join(dir, 'eula.txt'), 'eula=true\n'); await writeFile(path.join(dir, 'world.bin'), name); return dir; };
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log: () => {} });
  await relay.open(); await relay.listen();
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity());
  const member = new SeedHostApplication(path.join(root, 'member'), await createIdentity(), {
    resolveGroupLaunchProfile: async (_dir, local) => ({ ...local, executable: local.executable || process.execPath, args: [FAKE, '--lifetime-ms=3000'] }),
  });
  await owner.open(); await member.open();
  t.after(async () => { await owner.close(); await member.close(); await relay.close(); await rm(root, { recursive: true, force: true }); });
  await relay.trust('Angel', owner.identity.fingerprint);
  await relay.setOwner(owner.identity.fingerprint);
  await owner.addPeer({ name: 'Relay', fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  await owner.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: true });
  await owner.importExisting(await world('owner-world'), true);
  const ownerInvite = await relay.createInvite({ minutes: 5, recipient: owner.identity.fingerprint, persistAdvertise: false, advertise: { host: '127.0.0.1', port: relay.endpoint.port } });
  await owner.joinHostingGroup({ code: ownerInvite.code, name: 'Angel', serverId: (await owner.getState()).server.id });
  // The owner never publishes a first world. A member joins with their own world selected (pairing behaviour).
  await member.addPeer({ name: 'Relay', fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  await member.importExisting(await world('member-world'), true);
  await member.joinHostingGroup({ code: (await relay.createInvite()).code, name: 'Bob', serverId: (await member.getState()).server.id });
  const group = (await member.getState()).server.group.fingerprint;

  const startFailure = await member.startGroup(group, true).then(() => null, error => error);
  const leaveFailure = await member.leaveGroup((await member.getState()).server.id, group).then(() => null, error => error);
  // Start may still refuse (only the owner may publish the first world), but it must name that owner and the action.
  assert.ok(startFailure, 'the member must not establish the group\'s first world');
  assert.match(startFailure.message, /only its owner \(Angel\) can publish it the first time/i);
  assert.doesNotMatch(startFailure.message, /not the newest it has seen/i, 'Start must not report a revision conflict that never happened');
  // A member whose own world was never published keeps safely held custody locally, so leaving must work.
  assert.equal(leaveFailure, null, 'Leave must be possible: ' + leaveFailure?.message);
  assert.equal((await member.getState()).server.group, null);
  assert.equal((await member.getState()).server.ownership.state, 'owned');
});
