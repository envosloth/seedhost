import test from 'node:test';
import assert from 'node:assert/strict';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';

// RELAY-04 regressions: every claim installs the world into a NEW managed/servers/<uuid> folder, so a claim that
// activates must retire the folder it superseded. At most ONE previous copy is kept as a safety net, a folder any
// library entry still references is never deleted, and a folder Windows will not let go (EBUSY/EPERM) must never
// fail the claim.

const scratch = process.env.TMPDIR || process.env.TEMP || path.resolve('.test-data');

async function fixture(t, prefix, { worldBytes = 2048 } = {}) {
  const base = path.isAbsolute(scratch) ? scratch : path.resolve(scratch);
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(path.join(base, prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), Buffer.alloc(worldBytes, 7));
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {} });
  await relay.open();
  await relay.listen();
  t.after(() => relay.close().catch(() => {}));
  const identity = await createIdentity();
  const app = new SeedHostApplication(path.join(root, 'a'), identity);
  await app.open();
  t.after(() => app.close().catch(() => {}));
  await relay.trust('A', identity.fingerprint);
  await app.addPeer({ name: 'Relay', fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  await app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  const serversDir = path.join(root, 'a', 'managed', 'servers');
  const copies = async () => (await readdir(serversDir)).filter((name) => !name.startsWith('.'));
  return { root, source, relay, app, serversDir, copies };
}

// A claim of the very revision this PC's folder already holds reuses that folder (no copy at all), so each cycle
// changes the local folder after parking: the claim then installs the group's revision into a NEW folder, the case
// that has to retire superseded copies.
const cycle = async (app, relay) => {
  await app.parkAtRelay();
  await relay.settled();
  const { serverDir } = (await app.getState()).server;
  await writeFile(path.join(serverDir, 'local-drift.txt'), `changed here after parking ${Date.now()}`);
  await app.claimFromRelay();
  await relay.settled();
};

test('repeated park/claim cycles keep at most one previous world copy', async (t) => {
  const { source, relay, app, serversDir, copies } = await fixture(t, 'claim-copies-', { worldBytes: 2 * 1024 * 1024 });
  await app.importExisting(source, true);
  const afterImport = (await copies()).length;
  assert.equal(afterImport, 1);

  for (let round = 1; round <= 3; round++) {
    await cycle(app, relay);
    const now = await copies();
    assert.ok(now.length <= afterImport + 1,
      `claim ${round} accumulated whole world copies (${now.length}; allowed ${afterImport + 1} = live + one safety copy)`);
  }

  // The live folder holds the world, and exactly one superseded copy is kept as a safety net.
  const state = await app.getState();
  const live = path.basename(state.server.serverDir);
  const dirs = await copies();
  assert.equal(dirs.length, 2, `expected the live folder plus one safety copy, found ${dirs.join(', ')}`);
  assert.ok(dirs.includes(live), 'the live server folder must survive its own cleanup');
  const bytes = await readFile(path.join(serversDir, live, 'world.bin'));
  assert.equal(bytes.length, 2 * 1024 * 1024);
  assert.ok(!(await readdir(serversDir)).some((name) => name.startsWith('.seedhost-staging-')), 'install staging is gone');
});

test('a claim never removes the folder of another world in the same library', async (t) => {
  const { root, source, relay, app, copies } = await fixture(t, 'claim-other-world-');
  await app.importExisting(source, true);
  await app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  const grouped = (await app.getState()).server;
  const second = path.join(root, 'second');
  await mkdir(second);
  await writeFile(path.join(second, 'world.bin'), 'second-world');
  await app.importExisting(second, true);
  const other = (await app.getState()).server;
  assert.notEqual(other.serverDir, grouped.serverDir);

  // Cycle the grouped world's claims twice; the unrelated world keeps its own folder and bytes.
  await app.selectServer(grouped.id);
  await cycle(app, relay);
  await cycle(app, relay);

  const state = await app.getState();
  assert.ok(state.servers.some((entry) => entry.id === other.id), 'the unrelated world is still in the library');
  assert.equal(await readFile(path.join(other.serverDir, 'world.bin'), 'utf8'), 'second-world');
  assert.ok((await copies()).includes(path.basename(other.serverDir)), 'the referenced folder is still on disk');
});

test('a folder Windows refuses to release never fails the claim and is retried later', async (t) => {
  const { source, relay, app, copies } = await fixture(t, 'claim-busy-');
  await app.importExisting(source, true);
  // Two cycles first, so the next claim has an older superseded folder to remove (the newest one is always kept).
  await cycle(app, relay);
  await cycle(app, relay);
  assert.equal((await copies()).length, 2);

  const realRm = fsPromises.rm;
  let busyOnce = false;
  let busyDir;
  const fault = t.mock.method(fsPromises, 'rm', async (target, options) => {
    const text = String(target);
    if (!busyOnce && text.includes(path.join('managed', 'servers')) && !path.basename(text).startsWith('.')) {
      busyOnce = true;
      busyDir = path.basename(text);
      const error = new Error('EBUSY: resource busy or locked, rmdir');
      error.code = 'EBUSY';
      throw error;
    }
    return realRm(target, options);
  });
  syncBuiltinESMExports();
  try {
    await cycle(app, relay);
  } finally {
    fault.mock.restore();
    syncBuiltinESMExports();
  }
  assert.ok(busyOnce, 'the sweep really tried to remove a superseded folder');
  const state = await app.getState();
  assert.ok(state.logs.some((line) => /kept for now/.test(line)), 'the retained folder is logged, not thrown');
  assert.equal(await readFile(path.join(state.server.serverDir, 'world.bin')).then((b) => b.length), 2048);
  assert.ok((await copies()).includes(busyDir), 'the locked folder stays until it can be released');
  assert.equal((await copies()).length, 3);

  // The next claim retries the sweep and reclaims it.
  await cycle(app, relay);
  assert.ok(!(await copies()).includes(busyDir), `the busy folder is reclaimed on the next claim (${busyDir})`);
  assert.equal((await copies()).length, 2);
});
