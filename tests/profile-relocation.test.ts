import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { dataLocationFile, planProfileMove, readDataLocationSync, relocateProfileData } from '../src/core/profile-relocation.js';

const scratch = () => mkdtemp(path.join(process.env.TMPDIR || process.env.TEMP || '.', 'seedhost-move-'));

async function sample(root: string) {
  await mkdir(path.join(root, 'world', 'region'), { recursive: true });
  await mkdir(path.join(root, 'backups'), { recursive: true });
  await writeFile(path.join(root, 'state.json'), '{"theme":"dark"}');
  await writeFile(path.join(root, 'world', 'level.dat'), 'world-bytes');
  await writeFile(path.join(root, 'world', 'region', 'r.0.0.mca'), Buffer.alloc(2048, 7));
  await writeFile(path.join(root, 'backups', 'b1'), 'backup');
}

test('moving copies everything, verifies it, points future launches at it and removes the old copy', async () => {
  const base = await scratch(), fallback = path.join(base, 'default'), target = path.join(base, 'drive-d', 'SeedHostData');
  await sample(fallback);
  const plan = await planProfileMove(fallback, target, fallback);
  assert.equal(plan.files, 4);
  await relocateProfileData(fallback, target, fallback);
  assert.equal(await readFile(path.join(target, 'state.json'), 'utf8'), '{"theme":"dark"}');
  assert.equal((await stat(path.join(target, 'world', 'region', 'r.0.0.mca'))).size, 2048);
  assert.equal(readDataLocationSync(fallback), target);
  assert.deepEqual((await readdir(fallback)).filter(n => n !== 'data-location.json'), []);
  assert.equal(JSON.parse(await readFile(dataLocationFile(fallback), 'utf8')).root, target);
});

test('refuses another drive folder with existing files and leaves both folders untouched', async () => {
  const base = await scratch(), fallback = path.join(base, 'default'), target = path.join(base, 'existing');
  await sample(fallback); await mkdir(target); await writeFile(path.join(target, 'other.txt'), 'mine');
  await assert.rejects(planProfileMove(fallback, target, fallback), /already has files/i);
  assert.equal(await readFile(path.join(target, 'other.txt'), 'utf8'), 'mine');
  assert.equal(await readFile(path.join(fallback, 'state.json'), 'utf8'), '{"theme":"dark"}');
});

test('refuses a folder inside the current data folder or the same folder', async () => {
  const base = await scratch(), fallback = path.join(base, 'default');
  await sample(fallback);
  await assert.rejects(planProfileMove(fallback, path.join(fallback, 'inside'), fallback), /outside/i);
  await assert.rejects(planProfileMove(fallback, fallback, fallback), /already stores/i);
});

test('moving back to the default folder clears the pointer and keeps the data', async () => {
  const base = await scratch(), fallback = path.join(base, 'default'), moved = path.join(base, 'moved');
  await sample(fallback);
  await relocateProfileData(fallback, moved, fallback);
  await relocateProfileData(moved, fallback, fallback);
  assert.equal(readDataLocationSync(fallback), null);
  assert.equal(await readFile(path.join(fallback, 'world', 'level.dat'), 'utf8'), 'world-bytes');
  await assert.rejects(stat(moved));
});

test('a broken pointer is ignored instead of hiding the data', async () => {
  const base = await scratch(), fallback = path.join(base, 'default');
  await mkdir(fallback, { recursive: true });
  await writeFile(dataLocationFile(fallback), '{bad json');
  assert.equal(readDataLocationSync(fallback), null);
  await writeFile(dataLocationFile(fallback), JSON.stringify({ version: 1, root: path.join(base, 'missing') }));
  assert.equal(readDataLocationSync(fallback), null);
});
