// Backups tab and Free up space in a real Electron window with the real renderer and the TEST-ONLY fixture bridge:
// Delete on each backup row (blocked rows say why on hover/focus, inline confirm, "Freed …" result), the Free up
// space preview by category with sizes, the result, "nothing to free", and App settings → Storage. Runs at the
// minimum 1000×700 window in dark and at 1440×900 in light. The full matrix with screenshots for review:
// node tools/desktop-backups-space-check.mjs --profile-root=<scratch> --out=<dir>.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { run } from '../tools/desktop-backups-space-check.mjs';

const scratch = process.env.TMPDIR;

for (const [size, theme] of [[[1000, 700], 'dark'], [[1440, 900], 'light']]) {
  test(`backup delete and free up space (${theme}, ${size.join('×')})`, { timeout: 180000 }, async () => {
    assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'Hermes scratch TMPDIR required');
    const root = await mkdtemp(path.join(scratch, 'seed-backups-space-'));
    const shots = await run({ root, out: path.join(root, 'shots'), sizes: [size], themes: [theme], log: () => {} });
    assert.ok(shots.length >= 8);
  });
}
