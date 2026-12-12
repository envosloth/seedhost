// Mods tab updates: the pill, each mod's Update strip, Update all (2+ updates only) and a refused update, in a real
// Electron window with the real renderer and TEST-ONLY fixture bridge.
// Full screenshot matrix: node tools/mod-updates-qa.mjs --profile-root=<scratch dir> --shots-dir=<dir>.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { launch, context } from '../tools/desktop-feature-qa-check.mjs';
import { SCENARIOS } from '../tools/mod-updates-qa.mjs';

const scratch = process.env.TMPDIR;
let app, page, errors, root;
before(async () => {
  if (!scratch) throw new Error('Disposable scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-mod-updates-'));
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
