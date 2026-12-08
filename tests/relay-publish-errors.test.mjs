import test from 'node:test';
import assert from 'node:assert/strict';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { mkdir, mkdtemp, rm, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';

// Regressions for two misleading failures:
//  - a group Stop whose hand-off failed claimed "nothing was changed" even though the world was stopped and saved;
//  - a relay that was out of space was reported as if the member's own disk were full, with no next step.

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
async function startRelay(t, root) {
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {} });
  await relay.open();
  await relay.listen();
  t.after(() => relay.close().catch(() => {}));
  return relay;
}
async function member(t, root, name, relay) {
  const identity = await createIdentity();
  const app = new SeedHostApplication(path.join(root, name), identity, {
    resolveGroupLaunchProfile: async () => ({ executable: process.execPath, args: [fixture, '--lifetime-ms=20000'] }),
  });
  await app.open();
  t.after(() => app.close().catch(() => {}));
  await relay.trust(name, identity.fingerprint);
  await app.addPeer({ name: 'Relay', fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  await app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  return { app, identity };
}

test('a group Stop whose hand-off fails says the world is saved here and offers a Stop retry', async (t) => {
  const { root, source } = await workspace(t, 'relay-stop-pending-');
  const relay = await startRelay(t, root);
  const a = await member(t, root, 'a', relay);
  await a.app.importExisting(source, true);
  await a.app.startGroup(relay.identity.fingerprint, true);
  assert.equal((await a.app.getState()).server.state, 'running');

  // The always-on PC goes away while this PC is hosting (same address, so the retry reaches it again).
  const relayPort = relay.endpoint.port;
  await relay.close();
  const error = await a.app.stopServer().then(() => null, (failure) => failure);
  assert.ok(error, 'the Stop reports the publication failure');
  assert.equal(error.code, 'GROUP_PUBLISH_PENDING', 'a stable code the UI turns into a retry');
  assert.match(error.message, /server stopped and the world is saved on this PC/i);
  assert.match(error.message, /did not finish/i);
  assert.match(error.message, /Press Stop again to retry the hand-off/i);
  assert.doesNotMatch(error.message, /nothing was changed/i, 'the world was stopped and saved, so nothing was NOT changed');
  assert.equal((await a.app.getState()).server.state, 'offline', 'the server really is stopped');

  // Pressing Stop again once the relay is back finishes the hand-off.
  await relay.listen({ host: '127.0.0.1', port: relayPort });
  await a.app.stopServer();
  await relay.settled();
  assert.equal((await relay.custody()).state, 'owned');
});

test('a full always-on PC is named as the side to fix, and the park succeeds after space is freed', async (t) => {
  const { root, source } = await workspace(t, 'relay-disk-full-');
  const relay = await startRelay(t, root);
  const a = await member(t, root, 'a', relay);
  await a.app.importExisting(source, true);

  const realStatfs = fsPromises.statfs;
  const fault = t.mock.method(fsPromises, 'statfs', async (target, options) => {
    if (String(target).includes(path.join('relay', 'store'))) return { bavail: 0n, bsize: 4096n };
    return realStatfs(target, options);
  });
  syncBuiltinESMExports();
  try {
    const error = await a.app.parkAtRelay().then(() => null, (failure) => failure);
    assert.ok(error, 'the park fails while the relay has no space');
    assert.match(error.message, /Insufficient disk space on the receiving PC/i);
    assert.match(error.message, /Free space on the always-on PC, then try again/i);
  } finally { fault.mock.restore(); syncBuiltinESMExports(); }

  // Space is freed: the same offer is retried and lands without a second owner.
  await a.app.parkAtRelay();
  await relay.settled();
  const custody = await relay.custody();
  assert.equal(custody.state, 'owned');
  assert.equal((await a.app.getState()).server.ownership.state, 'transferred');
});
