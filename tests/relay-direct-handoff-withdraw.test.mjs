import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { createIdentity, listenPeer } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { OwnershipLedger } from '../dist/src/core/ownership.js';

// Regression: a direct hand-off to a peer that never answered used to fence the world permanently (no cancel path,
// recoverStopped refuses an 'offered' ledger). The sender can now release that offer with an explicit confirmation,
// but only when the recipient is provably unreachable, and never for a hand-off to the always-on PC.

const scratch = process.env.TMPDIR || process.env.TEMP || path.resolve('.test-data');
const fixture = path.resolve('tools/fake-java-server.mjs');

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
async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test('an unanswered direct hand-off can be released only while its recipient is unreachable', async (t) => {
  const { root, source } = await workspace(t, 'relay-handoff-withdraw-');
  const identity = await createIdentity();
  const peerIdentity = await createIdentity();
  const app = new SeedHostApplication(path.join(root, 'a'), identity, { confirmIncomingHandoff: async () => true });
  await app.open();
  t.after(() => app.close().catch(() => {}));
  const port = await freePort();
  await app.addPeer({ name: 'B', fingerprint: peerIdentity.fingerprint, host: '127.0.0.1', port });
  await app.importExisting(source, true);
  await app.saveProfile({ executable: process.execPath, args: [fixture, '--lifetime-ms=20000'] });

  await assert.rejects(app.handoff(peerIdentity.fingerprint), /Handoff did not complete/i);
  assert.equal((await app.getState()).server.ownership.state, 'offered');
  // Nothing else could release it: this is exactly the dead end the withdraw exists for.
  await assert.rejects(app.recoverStopped(true), /Cannot recover/i);
  await assert.rejects(app.startServer(true), /not safely held|Hosting blocked/i);
  await assert.rejects(app.withdrawDirectHandoff(false), /Confirm/i);

  // The recipient comes online: a definitive "it is alive" answer wins, and no release is allowed.
  const listener = await listenPeer(peerIdentity, [identity.fingerprint], () => {}, { host: '127.0.0.1', port });
  t.after(() => listener.close());
  await assert.rejects(app.withdrawDirectHandoff(true), /is online|Retry the hand-off/i);
  assert.equal((await app.getState()).server.ownership.state, 'offered', 'a live recipient keeps the offer pending');

  // It goes away again: the explicit confirmation now moves the ledger to 'uncertain' without granting anything.
  await listener.close();
  await app.withdrawDirectHandoff(true);
  const released = (await app.getState()).server.ownership;
  assert.equal(released.state, 'uncertain');
  assert.equal(released.offer, undefined, 'the pending offer is gone, so the ordinary recovery applies');

  // The existing stopped-process confirmation finishes the job and this PC can host again.
  await app.recoverStopped(true);
  assert.equal((await app.getState()).server.ownership.state, 'owned');
  await app.startServer(true);
  assert.equal((await app.getState()).server.state, 'running');
  await app.stopServer();
});

test('a hand-off to the always-on PC is refused by the direct-withdraw path', async (t) => {
  const { root, source } = await workspace(t, 'relay-handoff-relay-refused-');
  const identity = await createIdentity();
  const relayIdentity = await createIdentity();
  const app = new SeedHostApplication(path.join(root, 'a'), identity);
  await app.open();
  t.after(() => app.close().catch(() => {}));
  await app.addPeer({ name: 'Relay', fingerprint: relayIdentity.fingerprint, host: '127.0.0.1', port: await freePort() });
  await app.saveRelay({ fingerprint: relayIdentity.fingerprint, parkOnStop: false });
  await app.importExisting(source, true);
  await app.saveProfile({ executable: process.execPath, args: [fixture, '--lifetime-ms=20000'] });

  // The exact durable state a fenced park leaves behind (the relay was reachable when the offer was prepared).
  const server = (await app.getState()).server;
  await new OwnershipLedger(server.ledgerFile, identity.fingerprint).prepareTransfer(relayIdentity.fingerprint, server.snapshotId);
  assert.equal((await app.getState()).server.ownership.state, 'offered');

  await assert.rejects(app.withdrawDirectHandoff(true), /always-on PC|relay/i);
  assert.equal((await app.getState()).server.ownership.offer?.target, relayIdentity.fingerprint);
});
