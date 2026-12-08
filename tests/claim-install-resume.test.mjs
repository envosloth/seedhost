import test from 'node:test';
import assert from 'node:assert/strict';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';

// RELAY-02 regressions: a claim must acknowledge ownership for what a transfer actually proves — a published,
// hash-verified replica — and copy the world into its own server folder afterwards, outside the transfer's fixed
// 120 s approval window. A slow or failed copy may never make the claim fail, hand the world back, or leave the
// relay with a pending checkout nobody can resolve.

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

async function claimFixture(t, prefix) {
  const { root, source } = await workspace(t, prefix);
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {} });
  await relay.open();
  await relay.listen();
  t.after(() => relay.close().catch(() => {}));
  const aId = await createIdentity(), bId = await createIdentity();
  const a = new SeedHostApplication(path.join(root, 'a'), aId);
  const b = new SeedHostApplication(path.join(root, 'b'), bId);
  await a.open(); await b.open();
  t.after(() => a.close().catch(() => {}));
  t.after(() => b.close().catch(() => {}));
  await relay.trust('A', aId.fingerprint);
  await relay.trust('B', bId.fingerprint);
  for (const app of [a, b]) {
    await app.addPeer({ name: 'Relay', fingerprint: relay.identity.fingerprint, ...relay.endpoint });
    await app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  }
  await a.importExisting(source, true);
  await a.parkAtRelay();
  await relay.settled();
  return { root, relay, a, b, bId };
}

// The staging directory of the world's own folder copy is the only mkdir under managed/servers that a real install
// does per file tree; holding it is exactly where a multi-GB copy is still running minutes later.
const installStaging = (target) => String(target).includes(path.join('managed', 'servers', '.seedhost-staging-'));

test('a world install slower than the 120 s approval window no longer fails the claim', async (t) => {
  const { root, relay, b, bId } = await claimFixture(t, 'claim-slow-');

  let entered;
  const installStarted = new Promise((resolve) => { entered = resolve; });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const realMkdir = fsPromises.mkdir;
  const realClearTimeout = globalThis.clearTimeout;
  let timersVirtualized = false;
  const fault = t.mock.method(fsPromises, 'mkdir', async (target, options) => {
    if (installStaging(target)) {
      if (!timersVirtualized) {
        timersVirtualized = true;
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const mockedClear = globalThis.clearTimeout;
        globalThis.clearTimeout = (timer) => { realClearTimeout(timer); mockedClear(timer); };
        entered();
      }
      await gate;
    }
    return realMkdir(target, options);
  });
  syncBuiltinESMExports();

  let claimError;
  let acknowledged;
  try {
    const claiming = b.claimFromRelay().catch((error) => { claimError = error; });
    await installStarted;
    // The receiver's fixed approval budget is exhausted while the copy is still running.
    t.mock.timers.tick(120001);
    // Ownership is already acknowledged durably: the relay shows this PC as the holder, not as a pending checkout.
    acknowledged = await relay.custody();
    release();
    await claiming;
  } finally {
    fault.mock.restore();
    syncBuiltinESMExports();
    if (timersVirtualized) t.mock.timers.reset();
  }

  assert.equal(claimError, undefined, 'a slow local copy must never fail the claim');
  assert.equal(acknowledged.owner, bId.fingerprint, 'the world is acknowledged to this PC before the slow copy starts');
  assert.equal(acknowledged.state, 'transferred');
  const custody = await relay.custody();
  assert.equal(custody.owner, bId.fingerprint);
  assert.equal(custody.state, 'transferred');

  const state = await b.getState();
  assert.ok(!state.server.installPending, 'the install finished and its marker was cleared');
  assert.equal(await readFile(path.join(state.server.serverDir, 'world.bin'), 'utf8'), 'original');
  const saved = JSON.parse(await readFile(path.join(root, 'b', 'state.json'), 'utf8'));
  assert.ok(!saved.servers.some((entry) => entry.installPending), 'no server is left marked as installing');
});

test('a failed install keeps ownership, says what to do next, and resumes from the local copy', async (t) => {
  const { root, relay, b, bId } = await claimFixture(t, 'claim-resume-');

  const realMkdir = fsPromises.mkdir;
  let failed = false;
  const fault = t.mock.method(fsPromises, 'mkdir', async (target, options) => {
    if (!failed && installStaging(target)) {
      failed = true;
      const error = new Error('EACCES: permission denied, mkdir (simulated disk failure)');
      error.code = 'EACCES';
      throw error;
    }
    return realMkdir(target, options);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(b.claimFromRelay(), /server folder could not be finished/);
  } finally {
    fault.mock.restore();
    syncBuiltinESMExports();
  }

  const custody = await relay.custody();
  assert.equal(custody.owner, bId.fingerprint, 'a failed local copy neither gives the world back nor leaves it unowned');
  assert.equal(custody.state, 'transferred');

  const pending = await b.getState();
  assert.equal(pending.server.installPending, true, 'the interrupted install is durably marked for resumption');
  assert.match(pending.logs.join('\n'), /start this world again, or reopen SeedHost/, 'the failure states the next step');
  await assert.rejects(readFile(path.join(pending.server.serverDir, 'world.bin')), /ENOENT/);

  // The relay is gone: finishing the install must come from the verified local copy, never from another download.
  await relay.close().catch(() => {});
  await b.close();
  const reopened = new SeedHostApplication(path.join(root, 'b'), bId);
  t.after(() => reopened.close().catch(() => {}));
  await reopened.open();
  await reopened.finishPendingInstall();

  const state = await reopened.getState();
  assert.ok(!state.server.installPending, 'the resumed install cleared its marker');
  assert.equal(state.server.snapshotId, pending.server.snapshotId);
  assert.equal(await readFile(path.join(state.server.serverDir, 'world.bin'), 'utf8'), 'original');
  assert.equal(await readFile(path.join(state.server.serverDir, 'eula.txt'), 'utf8'), 'eula=true\n');
});
