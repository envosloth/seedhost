// A Start journal entry written just before the relay is told about it must never wedge the world: the relay can
// only hold an admission it actually received, so an unacknowledged reservation the relay does not name is
// cancelled locally (and an explicit confirmed recovery completes). An acknowledged one stays fenced.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { RelayNode } from '../dist/src/core/relay.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { saveAdmission, readAdmission } from '../dist/src/core/recovery-journal.js';

const FAKE = path.resolve('tools/fake-java-server.mjs');
// This PC stands in for Seed Hosting 0.8.1, which never handed a group world back by itself: these tests pin the
// explicit recovery of an unacknowledged admission. Automatic hand-back is covered by group-failed-start-handback.test.mjs.
const options = { groupHandbackCheckMs: 0, resolveGroupLaunchProfile: async (_dir, local) => local.executable ? local : { executable: process.execPath, args: [FAKE, '--lifetime-ms=30000'] } };

async function stage(t, name) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, name));
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), 'fixture');
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log: () => {} });
  await relay.open(); await relay.listen();
  const identity = await createIdentity();
  const app = new SeedHostApplication(path.join(root, 'app'), identity, options);
  await app.open();
  // Hooks run in registration order; each test closes its restarted profile before the relay, then removes the
  // directory last (a running world keeps its folder busy until it is parked).
  t.after(async () => { await app.close(); });
  await relay.trust('Owner', identity.fingerprint);
  await relay.setOwner(identity.fingerprint);
  await app.addPeer({ name: 'Relay', fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  await app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: true });
  await app.importExisting(source, true);
  const invite = await relay.createInvite({ minutes: 5, recipient: identity.fingerprint, persistAdvertise: false, advertise: { host: '127.0.0.1', port: relay.endpoint.port } });
  await app.joinHostingGroup({ code: invite.code, name: 'Owner', serverId: (await app.getState()).server.id });
  // A world a group hosts has been through at least one park/claim, so its generation is not zero.
  await app.parkAtRelay(); await app.claimFromRelay();
  const server = (await app.getState()).server;
  return { root, relay, identity, app, server };
}

/** Exactly what the Start path writes before it contacts the relay, then the PC dies. */
async function wedge(app, server, identity, acknowledged) {
  await app['ledger']().startHosting();
  const ledger = await app['ledger']().status();
  await saveAdmission(app.root, {
    version: 1, serverId: server.id, deviceId: identity.fingerprint, relayFingerprint: server.group.fingerprint,
    revision: { generation: ledger.generation, snapshotId: ledger.snapshotId, lineage: ledger.lineage, reservation: randomUUID() },
    attempted: true, acknowledged, stopped: false, recoverySnapshot: null, phase: acknowledged ? 'acknowledged' : 'attempted',
  });
  await app.close();
}

test('a Start that never reached the relay is recovered with explicit confirmation and can start again', async t => {
  const { root, relay, identity, app, server } = await stage(t, 'group-admission-unacknowledged-');
  await wedge(app, server, identity, false);
  const restarted = new SeedHostApplication(path.join(root, 'app'), identity, options);
  await restarted.open();
  t.after(() => restarted.close());
  t.after(() => relay.close());
  t.after(() => rm(root, { recursive: true, force: true }));

  // The relay holds no observation for this reservation: nothing was admitted there.
  const evidence = await restarted.groupRecoveryStatus();
  assert.equal(evidence.admission.acknowledged, false);
  assert.equal(evidence.remote.observation, null);

  // The explicit "every previous process is stopped" confirmation completes; the journal stops fencing Start.
  await restarted.recoverStopped(true);
  const journal = await readAdmission(restarted.root, server.id);
  assert.equal(journal?.phase, 'cancelled');
  await restarted.startGroup(server.group.fingerprint, true);
  assert.equal((await restarted.getState()).server.state, 'running');
});

test('an acknowledged admission stays fenced when the relay has no matching evidence', async t => {
  const { root, relay, identity, app, server } = await stage(t, 'group-admission-acknowledged-');
  await wedge(app, server, identity, true);
  const restarted = new SeedHostApplication(path.join(root, 'app'), identity, options);
  await restarted.open();
  t.after(() => restarted.close());
  t.after(() => relay.close());
  t.after(() => rm(root, { recursive: true, force: true }));

  // Acknowledged means the relay may hold this admission: recovery must keep refusing without exact evidence.
  await assert.rejects(restarted.recoverStopped(true), /Exact group admission recovery evidence is unavailable/);
  await assert.rejects(restarted.startGroup(server.group.fingerprint, true), /previous hosting admission .*is unresolved|Exact group admission recovery evidence is unavailable/i);
  assert.equal((await restarted.getState()).server.state, 'offline');
});
