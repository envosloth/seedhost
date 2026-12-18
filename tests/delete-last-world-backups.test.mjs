import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';

// Imported worlds keep their backups in the profile's shared store. Deleting the last world that uses it must delete
// those backups too ("Deleted X, its managed copy and its own backups"), not leave gigabytes nobody can see.
const exists = (target) => access(target).then(() => true, () => false);

async function importWorld(app, root, name) {
  const source = path.join(root, name);
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), name + ' v1');
  await app.importExisting(source, true);
  const server = (await app.getState()).server;
  await writeFile(path.join(server.serverDir, 'world.bin'), name + ' v2');
  await app.createSnapshot();
  return (await app.getState()).server;
}

test('deleting the last world that uses the shared backup store deletes its backups', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'sh-delete-last-'));
  const app = new SeedHostApplication(path.join(root, 'profile'), await createIdentity());
  t.after(async () => { await app.close().catch(() => undefined); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await app.open();
  const world = await importWorld(app, root, 'Valley');
  assert.ok(await exists(path.join(world.storeDir, 'snapshots')), 'precondition: the world has backups');
  await app.deleteServer(world.id);
  assert.equal(await exists(world.storeDir), false, 'no orphaned backups remain');
  const logs = (await app.getState()).logs;
  assert.ok(!logs.some((line) => /could not be pruned/i.test(line)), logs.slice(-4).join(' | '));
});

test('deleting one of two worlds sharing the store keeps the other world\'s backups restorable', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'sh-delete-one-'));
  const app = new SeedHostApplication(path.join(root, 'profile'), await createIdentity());
  t.after(async () => { await app.close().catch(() => undefined); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await app.open();
  const first = await importWorld(app, root, 'Valley');
  const second = await importWorld(app, root, 'Ridge');
  assert.equal(path.resolve(first.storeDir), path.resolve(second.storeDir), 'precondition: one shared store');
  await app.deleteServer(first.id);
  assert.ok(await exists(path.join(second.storeDir, 'snapshots', second.snapshotId + '.json')), 'the remaining world keeps its latest backup');
});
