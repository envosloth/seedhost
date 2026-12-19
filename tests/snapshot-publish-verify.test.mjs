import test from 'node:test';
import assert from 'node:assert/strict';
import fsp, { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { createSnapshot, readSnapshot } from '../dist/src/core/snapshots.js';

// A backup file is re-read after it is published, so damage during the write (same size, different bytes) is caught
// before the backup is recorded as good. 1.0.6 briefly skipped that re-read for new files, and a backup could then be
// "saved" yet fail to restore. Deterministic: the damage is applied right after the file is linked into the store.
test('a backup file damaged right after it is saved is caught, even when its size is unchanged', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'sh-publish-verify-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const source = path.join(root, 'server'), store = path.join(root, 'store');
  await mkdir(path.join(source, 'world'), { recursive: true });
  await writeFile(path.join(source, 'world', 'level.dat'), 'first');
  const previous = await createSnapshot(source, store);
  const fresh = 'a brand new save that gets damaged on its way to disk';
  await writeFile(path.join(source, 'world', 'level.dat'), fresh);

  const { link } = fsp;
  let damaged = 0;
  fsp.link = async (from, to, ...rest) => {
    await link(from, to, ...rest);
    if (path.dirname(String(to)).endsWith('objects') || /[\\/]objects[\\/]/.test(String(to))) {
      const handle = await open(to, 'r+');
      try { await handle.write(Buffer.from('X'), 0, 1, 0); damaged++; } finally { await handle.close(); }
    }
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(createSnapshot(source, store), /integrity|hash|corrupt/i);
  } finally { fsp.link = link; syncBuiltinESMExports(); }
  assert.ok(damaged > 0, 'the damage really happened');
  assert.deepEqual(await readSnapshot(store, previous.id), previous, 'the previous backup is untouched');
});
