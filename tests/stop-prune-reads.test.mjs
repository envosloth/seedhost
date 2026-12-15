// Every Stop ends with automatic backup retention. Before deleting the previous backup it re-reads backup files to
// prove the new backup is intact. Only files whose older copy is about to be deleted need that proof: re-reading the
// whole world (every unchanged region file, mod and library) on every Stop made stopping slow on large worlds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createSnapshot, pruneBackupHistory, readSnapshot } from '../dist/src/core/snapshots.js';

async function world(t) {
  await mkdir(path.resolve('.test-data'), { recursive: true });
  const root = await mkdtemp(path.join(path.resolve('.test-data'), 'stop-prune-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'world'), store = path.join(root, 'store');
  await mkdir(source);
  await writeFile(path.join(source, 'unchanged.mca'), Buffer.alloc(8192, 1));
  await writeFile(path.join(source, 'changed.mca'), 'first');
  const first = await createSnapshot(source, store);
  await writeFile(path.join(source, 'changed.mca'), 'second');
  const second = await createSnapshot(source, store, first.id);
  const objectOf = async (name) => (await readSnapshot(store, second.id)).files.find(file => file.path === name).hash;
  return { store, first, second, objectOf };
}

test('retention after a Stop does not re-read files that are the same in the backup it deletes', async (t) => {
  const { store, first, second, objectOf } = await world(t);
  // If retention re-read this unchanged file it would refuse; the deleted backup holds no other copy of it anyway.
  await writeFile(path.join(store, 'objects', await objectOf('unchanged.mca')), 'not read');
  const pruned = await pruneBackupHistory(store, second.id, []);
  assert.equal(pruned.snapshotsRemoved, 1);
  assert.deepEqual(await readdir(path.join(store, 'snapshots')), [second.id + '.json']);
  assert.ok(first.id);
});

test('retention still refuses to delete the older backup when a changed file in the new one is damaged', async (t) => {
  const { store, first, second, objectOf } = await world(t);
  await writeFile(path.join(store, 'objects', await objectOf('changed.mca')), 'CORRUPTED');
  await assert.rejects(pruneBackupHistory(store, second.id, []), /integrity|mismatch/i);
  assert.deepEqual((await readdir(path.join(store, 'snapshots'))).sort(), [first.id + '.json', second.id + '.json'].sort());
});
