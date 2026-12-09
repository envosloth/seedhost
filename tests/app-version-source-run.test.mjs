// On Linux the app runs from its source folder (electron dist/apps/desktop/main.js), where Electron can't find the
// app's package.json and reports "0.0": the sidebar said "v0.0 · alpha" and the updater compared against 0.0.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('an unpackaged app takes its version from the repository package.json before anything reads it', async () => {
  const main = await readFile(new URL('../apps/desktop/main.ts', import.meta.url), 'utf8');
  const set = main.search(/if\(!app\.isPackaged\)\{[^\n]*app\.getVersion=\(\)=>version;/);
  assert.ok(set > 0, 'an unpackaged app answers getVersion() from package.json');
  assert.match(main, /new URL\('\.\.\/\.\.\/\.\.\/package\.json',import\.meta\.url\)/, 'from the repository root package.json');
  assert.ok(main.indexOf('app.getVersion()') > set, 'before anything asks for the version');
});
