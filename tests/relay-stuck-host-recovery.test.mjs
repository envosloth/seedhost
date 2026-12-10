import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { OwnershipLedger } from '../dist/src/core/ownership.js';
import { RelayNode, STUCK_HOST_TIMEOUT_MS } from '../dist/src/core/relay.js';
import { relayStatus, relayHostState, openRelayHostSession } from '../dist/src/core/relay-client.js';

// Regression: a host PC that vanished with an admitted Start (or an open host session) used to freeze park, claim,
// Start, removal and disband for the whole group with no way out. The group owner can now take the world back after
// the relay has seen no contact for ten minutes, and the lost PC can still rejoin afterwards.

const scratch = process.env.TMPDIR || process.env.TEMP || path.resolve('.test-data');

async function workspace(t, prefix) {
  const base = path.isAbsolute(scratch) ? scratch : path.resolve(scratch);
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(path.join(base, prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), 'original');
  return { root, source };
}
async function startRelay(t, root) {
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {} });
  await relay.open();
  await relay.listen();
  t.after(() => relay.close());
  return relay;
}
async function member(t, root, name, relay) {
  const identity = await createIdentity();
  const app = new SeedHostApplication(path.join(root, name), identity, {
    // These PCs vanish or stand in for Seed Hosting 0.8.1, so they never hand a world back by themselves.
    groupHandbackCheckMs: 0,
    resolveGroupLaunchProfile: async () => ({ executable: process.execPath, args: [path.resolve('tools/fake-java-server.mjs'), '--lifetime-ms=30000'] }),
  });
  await app.open();
  t.after(() => app.close().catch(() => {}));
  await relay.trust(name, identity.fingerprint);
  await app.addPeer({ name: 'Relay', fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  await app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  return { app, identity };
}
const peerOf = (relay) => ({ fingerprint: relay.identity.fingerprint, host: relay.endpoint.host, port: relay.endpoint.port });

/** Move only Date.now forward; every other clock use in the process stays consistent with it. */
function skewClock(t, milliseconds) {
  const realNow = Date.now;
  Date.now = () => realNow() + milliseconds;
  t.after(() => { Date.now = realNow; });
}

test('the owner can take the world back from a PC that admitted a Start and vanished, and that PC can rejoin', async (t) => {
  const { root, source } = await workspace(t, 'relay-stuck-start-');
  const relay = await startRelay(t, root);
  const a = await member(t, root, 'a', relay);
  const b = await member(t, root, 'b', relay);
  const c = await member(t, root, 'c', relay);
  await relay.setOwner(a.identity.fingerprint);
  await a.app.importExisting(source, true);
  await a.app.parkAtRelay();
  await b.app.claimFromRelay();

  // Exactly what launchInsideOperation does on a real Start: admit it, then open the host session only much later.
  const ownership = (await b.app.getState()).server.ownership;
  const revision = { generation: ownership.generation, snapshotId: ownership.snapshotId, lineage: ownership.lineage, reservation: randomUUID() };
  await relayHostState(b.identity, peerOf(relay), 'host-start', revision);
  let status = await relayStatus(a.identity, peerOf(relay));
  assert.equal(status.pendingStart, true);
  assert.equal(status.stuckHosting?.device, b.identity.fingerprint);
  assert.equal(status.stuckHosting?.recoverable, false, 'a host that just contacted the relay is never recoverable');

  // b is gone: no more contact. Before the window elapses everyone is refused (any member may recover once it has).
  await assert.rejects(a.app.recoverStuckHosting(true), /in contact \d+ seconds ago|minutes without contact/i);
  await assert.rejects(c.app.recoverStuckHosting(true), /in contact \d+ seconds ago|minutes without contact/i);
  await assert.rejects(a.app.recoverStuckHosting(false), /Confirm/i);

  skewClock(t, STUCK_HOST_TIMEOUT_MS + 60_000);
  status = await relayStatus(a.identity, peerOf(relay));
  assert.equal(status.stuckHosting?.recoverable, true, 'the owner may recover after ten silent minutes');
  const recovered = await a.app.recoverStuckHosting(true);
  assert.equal(recovered.generation, ownership.generation + 1, 'recovery bumps the generation');
  status = await relayStatus(c.identity, peerOf(relay));
  assert.equal(status.state, 'owned', 'the relay holds the last published revision again');
  assert.equal(status.pendingStart, false, 'the terminal observation no longer blocks park/claim/start/disband');

  // The relay recorded the recovery for the operator.
  const audit = await readFile(path.join(root, 'relay', 'audit.log'), 'utf8');
  assert.match(audit, /"action":"recover-stuck-hosting"/);
  assert.match(audit, new RegExp(b.identity.fingerprint));

  // b's own copy is now stale: its park is refused and says so, and its ownership is restored locally.
  await assert.rejects(b.app.parkAtRelay(), /not the newest|newer revision/i);

  // ...but b can still rejoin by claiming the relay's recovered revision (it adopts the group's newer generation).
  await b.app.claimFromRelay();
  const after = (await b.app.getState()).server.ownership;
  assert.equal(after.owner, b.identity.fingerprint);
  assert.equal(after.generation, ownership.generation + 2);
  assert.equal(await relayStatus(a.identity, peerOf(relay)).then(s => s.state), 'transferred');
});

test('a live host session is never recovered, even after the silence window', async (t) => {
  const { root, source } = await workspace(t, 'relay-stuck-live-');
  const relay = await startRelay(t, root);
  const a = await member(t, root, 'a', relay);
  const b = await member(t, root, 'b', relay);
  await relay.setOwner(a.identity.fingerprint);
  await a.app.importExisting(source, true);
  await a.app.parkAtRelay();
  await b.app.claimFromRelay();

  const ownership = (await b.app.getState()).server.ownership;
  const revision = { generation: ownership.generation, snapshotId: ownership.snapshotId, lineage: ownership.lineage, reservation: randomUUID() };
  await relayHostState(b.identity, peerOf(relay), 'host-start', revision);
  const session = await openRelayHostSession(b.identity, peerOf(relay), revision);

  skewClock(t, STUCK_HOST_TIMEOUT_MS * 2);
  await assert.rejects(a.app.recoverStuckHosting(true), /still connected as the host/i);
  const status = await relayStatus(a.identity, peerOf(relay));
  assert.equal(status.stuckHosting?.connected, true);
  assert.equal(status.stuckHosting?.recoverable, false);

  // The PC dies: the session drops, and only then is the owner allowed to take the world back.
  session.close();
  for (let i = 0; i < 100 && (await relayStatus(a.identity, peerOf(relay))).stuckHosting?.connected; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal((await relayStatus(a.identity, peerOf(relay))).stuckHosting?.connected, false);
  await a.app.recoverStuckHosting(true);
  assert.equal((await relayStatus(a.identity, peerOf(relay))).state, 'owned');
});

test('disband works while the owner’s own hosting admission is unresolved and keeps every stored revision', async (t) => {
  const { root, source } = await workspace(t, 'relay-stuck-disband-');
  const relay = await startRelay(t, root);
  const a = await member(t, root, 'a', relay);
  await relay.setOwner(a.identity.fingerprint);
  await a.app.importExisting(source, true);
  await a.app.parkAtRelay();
  await a.app.claimFromRelay();

  // The owner's own PC admitted a Start and died before it could finish it. Only this device could resolve the
  // reservation, and it is gone — so the group could never be dissolved before this fix.
  const ownership = (await a.app.getState()).server.ownership;
  await relayHostState(a.identity, peerOf(relay), 'host-start',
    { generation: ownership.generation, snapshotId: ownership.snapshotId, lineage: ownership.lineage, reservation: randomUUID() });
  assert.equal((await relayStatus(a.identity, peerOf(relay))).pendingStart, true);

  const before = (await relay.custody()).snapshotId;
  await relay.disbandGroup(a.identity.fingerprint);
  // The tombstone keeps the world: the revision the relay held is still on disk and the ledger is unchanged.
  assert.equal((await relay.custody()).snapshotId, before);
  const manifest = JSON.parse(await readFile(path.join(root, 'relay', 'store', 'snapshots', `${before}.json`), 'utf8'));
  assert.equal(manifest.id, before, 'disband never deletes the stored world');
  await assert.rejects(a.app.parkAtRelay(), /Relay refused|disband/i);
});

test('a checked-out holder who vanished before starting can also be recovered after 10 min, and corrupt contacts.json defaults to newly seen', async (t) => {
  const { root, source } = await workspace(t, 'relay-stuck-checkout-');
  let relay = await startRelay(t, root);
  const a = await member(t, root, 'a', relay);
  const b = await member(t, root, 'b', relay);
  await relay.setOwner(a.identity.fingerprint);
  await a.app.importExisting(source, true);
  await a.app.parkAtRelay();
  await b.app.claimFromRelay();
  // b never called host-start and never started Java — custody is simply transferred to b.
  assert.equal((await relayStatus(a.identity, peerOf(relay))).stuckHosting, null, 'normal freshly checked-out world is not flagged stuck');
  await assert.rejects(a.app.recoverStuckHosting(true), /in contact|minutes without contact/i);

  // Restart relay with unreadable contacts.json: unseen holder must be treated as newly seen at open(), not 56 years silent.
  await relay.close();
  await writeFile(path.join(root, 'relay', 'contacts.json'), '{broken');
  relay = new RelayNode(path.join(root, 'relay'), relay.identity, { log() {} });
  await relay.open();
  await relay.listen();
  t.after(() => relay.close());
  await a.app.addPeer({ name: 'Relay', fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  await a.app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  await assert.rejects(a.app.recoverStuckHosting(true), /in contact|minutes without contact/i, 'corrupt contacts.json must not unlock immediate recovery');

  skewClock(t, STUCK_HOST_TIMEOUT_MS + 60_000);
  const status = await relayStatus(a.identity, peerOf(relay));
  assert.equal(status.stuckHosting?.device, b.identity.fingerprint);
  assert.equal(status.stuckHosting?.recoverable, true);
  await a.app.recoverStuckHosting(true);
  assert.equal((await relayStatus(a.identity, peerOf(relay))).state, 'owned');
});
