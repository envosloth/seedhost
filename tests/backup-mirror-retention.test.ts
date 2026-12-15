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
  // Three zips left by earlier backups, oldest first, plus a file the user put there themselves.
  const ownFolder = path.join(mirror, 'Survival');
  await mkdir(ownFolder);
  const old = ['2026-01-01_10-00-00', '2026-01-02_10-00-00', '2026-01-03_10-00-00'].map((stamp, index) => ({ name: `Survival-${stamp}-0000000${index}.zip`, index }));
  for (const { name, index } of old) {
    const file = path.join(ownFolder, name);
    await writeFile(file, 'old zip');
    const when = new Date(Date.UTC(2026, 0, 1 + index));
    await utimes(file, when, when);
  }
  await writeFile(path.join(ownFolder, 'notes.txt'), 'mine');
  const result = await mirrorSnapshotToFolder({ storeDir: store, snapshotId: snapshot.id, serverName: 'Survival', mirrorDir: mirror, forbiddenRoots: [source, store], retentionCount: 2 });
  const left = (await readdir(ownFolder)).sort();
  assert.equal(result.prunedArchives, 2);
  assert.deepEqual(left, [old[2]!.name, path.basename(result.archivePath), 'notes.txt'].sort());
});
