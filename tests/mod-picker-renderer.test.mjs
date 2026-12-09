// The mod browsers' Filters dropdown and the "where should this mod go?" choice, in the setup guide and on the Mods
// tab, in a real Electron window with the real renderer and the TEST-ONLY fixture bridge (no backend, Modrinth,
// network or Minecraft). Dark theme at the minimum 1000×700 window and light theme at 1440×900. The full 2 × 2 matrix
// with screenshots for review: node tools/mod-picker-qa.mjs --profile-root=<scratch dir>.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { launch, context } from '../tools/desktop-feature-qa-check.mjs';
import { SCENARIOS } from '../tools/mod-picker-qa.mjs';

const scratch = process.env.TMPDIR;
let app, page, errors, root;
before(async () => {
  if (!scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch')) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-mod-picker-'));
  ({ app, page, errors } = await launch(root));
  console.log('Screenshots: ' + path.join(root, 'shots'));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } assert.deepEqual(errors, []); });

for (const [size, theme] of [[[1000, 700], 'dark'], [[1440, 900], 'light']]) {
  for (const scenario of SCENARIOS) {
    test(`${scenario.name} (${theme}, ${size.join('×')})`, { timeout: 120000 }, async () => {
      await scenario.run(context({ app, page, root, size, theme }));
    });
  }
}
