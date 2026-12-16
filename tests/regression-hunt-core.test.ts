import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { dataLocationFile, readDataLocationSync, relocateProfileData } from '../src/core/profile-relocation.js';
import { setupNameForExistingServer } from '../src/core/server-setup.js';

const scratch = () => mkdtemp(path.join(process.env.TMPDIR || process.env.TEMP || '.', 'seedhost-regression-'));

test('upgrade staging names tolerate normal world names with punctuation', () => {
  assert.equal(setupNameForExistingServer('SMP: Season 2 / Hardcore'), 'SMP- Season 2 - Hardcore');
  assert.equal(setupNameForExistingServer('My World... '), 'My World');
  assert.equal(setupNameForExistingServer('CON'), 'Minecraft server');
  assert.ok(setupNameForExistingServer('a'.repeat(150)).length <= 100);
});

test('a failed move back to the default folder keeps the data-location pointer', { skip: process.platform !== 'win32' }, async (t) => {
  const base = await scratch(), fallback = path.join(base, 'default'), moved = path.join(base, 'moved');
  t.after(async () => {
    await chmod(path.join(moved, 'state.json'), 0o666).catch(() => undefined);
    await chmod(path.join(fallback, 'state.json'), 0o666).catch(() => undefined);
    await rm(base, { recursive: true, force: true });
  });
  await mkdir(path.join(fallback, 'managed'), { recursive: true });
  await writeFile(path.join(fallback, 'state.json'), JSON.stringify({ serverDir: path.join(fallback, 'managed') }));
  await relocateProfileData(fallback, moved, fallback);
  assert.equal(readDataLocationSync(fallback), moved);
  // A read-only copied JSON makes rebaseProfilePaths fail after the copy has already run.
  await chmod(path.join(moved, 'state.json'), 0o444);
  await assert.rejects(relocateProfileData(moved, fallback, fallback), /EPERM|operation not permitted/i);
  assert.equal(readDataLocationSync(fallback), moved, 'later launches still find the untouched old data');
  assert.equal(await readFile(path.join(moved, 'state.json'), 'utf8'), JSON.stringify({ serverDir: path.join(moved, 'managed') }));
  assert.equal(await readFile(dataLocationFile(fallback), 'utf8').then(t => JSON.parse(t).root), moved);
});
