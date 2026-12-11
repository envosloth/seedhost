// Optimize server UI in a real Electron window with the real renderer and TEST-ONLY fixture bridge:
// Overview shortcut + Settings card, hardware-aware preview with changes/notices/cautions/skipped mods,
// Vanilla -> Fabric toggle, live progress step text, measured gain result, and inline Undo confirm.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { run } from '../tools/desktop-optimize-check.mjs';

const scratch = process.env.TMPDIR;

for (const [size, theme] of [[[1000, 700], 'dark'], [[1440, 900], 'light']]) {
  test(`optimize server preview, progress, result, and Undo (${theme}, ${size.join('×')})`, { timeout: 180000 }, async () => {
    assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'Hermes scratch TMPDIR required');
    const root = await mkdtemp(path.join(scratch, 'seed-optimize-ui-'));
    const shots = await run({ root, out: path.join(root, 'shots'), sizes: [size], themes: [theme], log: () => {} });
    assert.ok(shots.length >= 6);
  });
}
