import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { assertServerFileTransactionsComplete } from '../dist/src/core/server-file-recovery.js';
import { editableServerPath } from '../dist/src/core/server-files.js';

// The launch/backup gate looks for unfinished text-editor saves. Folders it skips for speed must be folders the editor
// can never write to; otherwise a crashed save of a datapack or a Forge world config is never found, the file stays
// missing, and the next backup records it as deleted.
async function serverWithJournalIn(t, relativeDir) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'sh-journal-scan-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  await mkdir(path.join(root, relativeDir), { recursive: true });
  await writeFile(path.join(root, relativeDir, '.seedhost-transaction-1.json'), '{}');
  return root;
}

for (const dir of ['world/datapacks/pack/data/x', 'world/serverconfig', 'world_nether/datapacks', 'mods/config', 'config']) {
  test(`an unfinished editor save under ${dir} blocks launch and backup`, async (t) => {
    assert.equal(editableServerPath(`${dir}/file.json`), true, 'the editor can write here');
    await assert.rejects(assertServerFileTransactionsComplete(await serverWithJournalIn(t, dir)), /Unresolved server file recovery transaction/);
  });
}

for (const dir of ['world/region', 'world/entities', 'world/poi', 'world/playerdata', 'world/DIM-1/region', 'logs', 'libraries/x', 'versions/1.21', 'cache', '.fabric']) {
  test(`${dir} is skipped by the scan, so the editor refuses to write there`, (t) => {
    assert.equal(editableServerPath(`${dir}/file.json`), false);
  });
}
