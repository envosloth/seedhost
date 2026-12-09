// The group owner couldn't disband a group: Disband needed the stopped world "safely owned here", but stopping a group
// world always hands it back to the always-on PC, so the button was never enabled. Disband now takes the world back
// from the always-on PC first, then closes the group; the world stays on this PC.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { RelayNode } from '../dist/src/core/relay.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';

async function parkedGroup(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'disband-parked-'));
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), 'the group world');
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log: () => {} });
  await relay.open(); await relay.listen();
  const identity = await createIdentity();
  const app = new SeedHostApplication(path.join(root, 'app'), identity);
  await app.open();
  t.after(async () => { await app.close(); await relay.close(); await rm(root, { recursive: true, force: true }); });
  await relay.trust('Owner', identity.fingerprint); await relay.setOwner(identity.fingerprint);
  await app.addPeer({ name: 'Group', fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  await app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: true });
  await app.importExisting(source, true);
  const invite = await relay.createInvite({ minutes: 5, recipient: identity.fingerprint, persistAdvertise: false, advertise: { host: '127.0.0.1', port: relay.endpoint.port } });
  await app.joinHostingGroup({ code: invite.code, name: 'Owner', serverId: (await app.getState()).server.id });
  await app.parkAtRelay(); // as after a normal Stop: the world rests on the always-on PC
  const { server } = await app.getState();
  assert.equal(server.ownership.state, 'transferred');
  return { app, relay, identity, server };
}

test('the owner can disband a group whose world rests on the always-on PC; the world comes back to this PC', async (t) => {
  const { app, relay, identity, server } = await parkedGroup(t);
  const result = await app.disbandGroup(server.id, relay.identity.fingerprint);
  assert.equal(result.disbanded, true);
  const after = (await app.getState()).server;
  assert.equal(after.group, null, 'the world left the group');
  assert.equal(after.ownership.state, 'owned');
  assert.equal(after.ownership.owner, identity.fingerprint, 'the world is safely on this PC again');
  assert.equal(await readFile(path.join(after.serverDir, 'world.bin'), 'utf8'), 'the group world', 'with its files');
});

// The Disband button runs the app's pre-check (checkGroupDisband) before disbanding. That pre-check still required the
// world on this PC, so the user got "sigma nation is resting on its group's always-on PC … Nothing was changed."
test('the Disband button’s pre-check accepts a world resting on its own group’s always-on PC, then disband brings it back', async (t) => {
  const { app, relay, identity, server } = await parkedGroup(t);
  const status = await app.checkGroupDisband(server.id, relay.identity.fingerprint);
  assert.equal(status.disbanded, false, 'the group is still open');
  assert.equal((await app.getState()).server.ownership.state, 'transferred', 'the check itself changes nothing');
  const result = await app.disbandGroup(server.id, relay.identity.fingerprint);
  assert.equal(result.disbanded, true);
  const after = (await app.getState()).server;
  assert.equal(after.ownership.owner, identity.fingerprint);
  assert.equal(after.ownership.state, 'owned');
});

test('the owner deleting a world that rests on the always-on PC is told to disband first; nothing changes', async (t) => {
  const { app, server } = await parkedGroup(t);
  await assert.rejects(app.deleteServer(server.id), /You own this group.*Disband group.*then delete/s);
  const after = (await app.getState()).server;
  assert.equal(after.id, server.id, 'still in the library');
  assert.equal(after.ownership.state, 'transferred');
});

test('the Disband button is offered for a stopped world resting on its group’s always-on PC', async () => {
  const dashboard = await readFile(new URL('../apps/desktop/dashboard.js', import.meta.url), 'utf8');
  assert.match(dashboard, /\$\('disband-group'\)\.disabled = !owner \|\| !\(stoppedOwned\(\) \|\| stoppedParkedInGroup\(\)\)/);
  assert.match(dashboard, /const stoppedParkedInGroup = \(\) =>[^\n]*ownership\?\.state === 'transferred'[^\n]*ownership\.owner === state\?\.relay\?\.fingerprint/);
});
