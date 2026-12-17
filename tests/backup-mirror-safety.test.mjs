import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { mirrorSnapshotToFolder } from '../dist/src/core/backup-mirror.js';
import { createSnapshot } from '../dist/src/core/snapshots.js';
import { readZip } from '../dist/src/core/zip.js';

async function fixture(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'mirror-safety-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mirrorDir = path.join(root, 'external');
  await mkdir(mirrorDir);
  async function revision(key, text) {
    const source = path.join(root, key, 'server'), storeDir = path.join(root, key, 'store');
    await mkdir(path.join(source, 'world'), { recursive: true });
    await writeFile(path.join(source, 'world', 'level.dat'), text);
    const snapshot = await createSnapshot(source, storeDir);
    return { storeDir, snapshotId: snapshot.id, mirrorDir, forbiddenRoots: [source, storeDir], serverId: key.repeat(32), serverName: 'Valley One' };
  }
  return { mirrorDir, revision };
}

test('different worlds with colliding names cannot rotate each other’s archives', async t => {
  const { revision } = await fixture(t);
  const a = await revision('a', 'one'), b = await revision('b', 'two');
  const first = await mirrorSnapshotToFolder(a);
  await utimes(first.archivePath, 1000, 1000);
  const second = await mirrorSnapshotToFolder({ ...b, serverName: 'Valley-One' });
  assert.equal(second.prunedArchives, 0);
  assert.notEqual(path.dirname(first.archivePath), path.dirname(second.archivePath));
  assert.equal((await readZip(first.archivePath))[0].data.toString(), 'one');
  assert.equal((await readZip(second.archivePath))[0].data.toString(), 'two');
  const renamed = await mirrorSnapshotToFolder({ ...a, serverName: 'Renamed' });
  assert.equal(path.dirname(renamed.archivePath), path.dirname(first.archivePath));
  assert.equal(renamed.prunedArchives, 1);
  assert.equal((await readZip(second.archivePath))[0].data.toString(), 'two');
});

test('an upgrade never claims old name-only folders or deletes their archives', async t => {
  const { mirrorDir, revision } = await fixture(t);
  const options = await revision('a', 'new');
  const legacy = path.join(mirrorDir, 'Valley-One');
  await mkdir(legacy);
  const file = path.join(legacy, 'Valley-One-2025-01-01_12-00-00-abcdef01.zip');
  await writeFile(file, 'unclaimed');
  await utimes(file, 1000, 1000);
  const result = await mirrorSnapshotToFolder(options);
  assert.equal(result.prunedArchives, 0);
  assert.equal(await readFile(file, 'utf8'), 'unclaimed');
  assert.deepEqual(await readdir(legacy), [path.basename(file)]);
});

test('no external copy or pruning without a valid persistent world ID', async t => {
  const { mirrorDir, revision } = await fixture(t);
  const options = await revision('a', 'test');
  for (const serverId of [undefined, '', '..', 'new/world']) {
    await assert.rejects(mirrorSnapshotToFolder({ ...options, serverId }), /world id|server id/i);
  }
  assert.deepEqual(await readdir(mirrorDir), []);
});

test('a same-length corrupt snapshot cannot replace a known-good ZIP; retry restores the correct bytes', async t => {
  const { revision } = await fixture(t);
  const first = await mirrorSnapshotToFolder(await revision('a', 'known good'));
  const before = await readFile(first.archivePath);
  const next = await revision('a', 'next revision');
  const { readSnapshot } = await import('../dist/src/core/snapshots.js');
  const manifest = await readSnapshot(next.storeDir, next.snapshotId);
  const file = manifest.files.find(f => f.path === 'world/level.dat');
  const object = path.join(next.storeDir, 'objects', file.hash);
  const original = await readFile(object);
  const damaged = Buffer.from(original);
  damaged[0] ^= 1;
  await writeFile(object, damaged);
  await assert.rejects(mirrorSnapshotToFolder(next), /integrity|mismatch|verification/i);
  assert.deepEqual(await readFile(first.archivePath), before);
  assert.deepEqual(await readdir(path.dirname(first.archivePath)), [path.basename(first.archivePath)]);
  await writeFile(object, original);
  const retry = await mirrorSnapshotToFolder(next);
  assert.equal(retry.prunedArchives, 1);
  assert.equal((await readZip(retry.archivePath))[0].data.toString(), 'next revision');
});

test('a write fault after ZIP flush prevents publication and preserves the previous archive', async t => {
  const { revision } = await fixture(t);
  const options = await revision('a', 'known good');
  const old = await mirrorSnapshotToFolder(options);
  const folder = path.dirname(old.archivePath);
  const fs = (await import('node:fs/promises')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const originalOpen = fs.open;
  let damaged = false;
  fs.open = async (file, ...args) => {
    const handle = await originalOpen(file, ...args);
    if (path.dirname(String(file)) === folder && String(file).endsWith('.tmp') && args[0] === 'wx') {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        await sync();
        await handle.write(Buffer.from([0]), 0, 1, 0);
        damaged = true;
      };
    }
    return handle;
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(mirrorSnapshotToFolder(options), /integrity|mismatch|verification/i);
  } finally {
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
  assert.ok(damaged, 'the test exercised the faulty write');
  assert.deepEqual(await readdir(folder), [path.basename(old.archivePath)]);
  assert.equal((await readZip(old.archivePath))[0].data.toString(), 'known good');
});
