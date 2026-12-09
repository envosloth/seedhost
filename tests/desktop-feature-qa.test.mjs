// Every screen and state the 0.7.3 features changed, in a real Electron window with the real renderer and the
// TEST-ONLY fixture bridge (no backend, network, playit or Minecraft). Each scenario asserts layout, contrast, copy,
// keyboard and busy/error behaviour; it runs at the minimum 1000×700 window in the dark theme and at 1440×900 in the
// light theme. The full 2 × 2 matrix with screenshots for review: node tools/desktop-feature-qa-check.mjs.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { SCENARIOS, launch, context } from '../tools/desktop-feature-qa-check.mjs';

const scratch = process.env.TMPDIR;
let app, page, errors, root;
before(async () => {
  if (!scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch')) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-feature-qa-'));
  ({ app, page, errors } = await launch(root));
  console.log('Screenshots: ' + path.join(root, 'shots'));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } assert.deepEqual(errors, []); });

for (const [size, theme] of [[[1000, 700], 'dark'], [[1440, 900], 'light']]) {
  for (const scenario of SCENARIOS) {
    test(`${scenario.name} (${theme}, ${size.join('×')})`, { timeout: 90000 }, async () => {
      await scenario.run(context({ app, page, root, size, theme }));
    });
  }
}
