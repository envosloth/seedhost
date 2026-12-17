import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { mirrorSnapshotToFolder } from '../src/core/backup-mirror.js';
import { createSnapshot } from '../src/core/snapshots.js';

test('the off-PC backup copy keeps only the newest zips and deletes older ones', async (t) => {
  const root = path.resolve('.test-data');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'mirror-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'source'), store = path.join(dir, 'store'), mirror = path.join(dir, 'usb-drive');
  await mkdir(path.join(source, 'world'), { recursive: true });
  await mkdir(mirror);
  await writeFile(path.join(source, 'world', 'level.dat'), 'world-bytes');
  const snapshot = await createSnapshot(source, store);
  const options = { serverId: 'a'.repeat(32), storeDir: store, snapshotId: snapshot.id, serverName: 'Survival', mirrorDir: mirror, forbiddenRoots: [source, store] };
  // Generate three genuine archives, oldest first, then lower the retention setting.
  const old = [];
  for (let index = 0; index < 3; index++) {
    const { archivePath } = await mirrorSnapshotToFolder({ ...options, retentionCount: 3 });
    const when = new Date(Date.UTC(2026, 0, 1 + index));
    await utimes(archivePath, when, when);
    old.push({ name: path.basename(archivePath), folder: path.dirname(archivePath) });
  }
  const ownFolder = old[0]!.folder;
  assert.equal((await readdir(ownFolder)).length, 3);
  await writeFile(path.join(ownFolder, 'notes.txt'), 'mine');
  const result = await mirrorSnapshotToFolder({ ...options, retentionCount: 2 });
  const left = (await readdir(ownFolder)).sort();
  assert.equal(result.prunedArchives, 2);
  assert.deepEqual(left, [old[2]!.name, path.basename(result.archivePath), 'notes.txt'].sort());
});
