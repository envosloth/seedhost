// The Mods tab must accept every loader the core accepts. Paper and Purpur are offered in the picker and supported
// end to end (plugins folder, Modrinth filters), so refusing them in the form left those servers unable to save.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { MOD_LOADERS } from '../dist/src/core/modrinth.js';

const html = await readFile(new URL('../apps/desktop/index.html', import.meta.url), 'utf8');
const renderer = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');

test('the Mods tab offers every loader the core accepts, Paper and Purpur included', () => {
  const select = html.match(/<select id="mod-loader"[\s\S]*?<\/select>/)?.[0] ?? '';
  const offered = [...select.matchAll(/<option value="([a-z]+)"/g)].map(match => match[1]).sort();
  assert.deepEqual(offered, [...MOD_LOADERS].sort());
});

test('saving the Mods tab target does not refuse a loader the picker offers', () => {
  const submit = renderer.slice(renderer.indexOf("$('mod-target-form').addEventListener('submit'"));
  const check = submit.slice(0, submit.indexOf("runAction('saveModTarget'"));
  assert.ok(check.length > 0, 'the Mods tab save handler was found');
  for (const loader of MOD_LOADERS) {
    const hardCoded = /\[\s*'[a-z]+'(?:\s*,\s*'[a-z]+')*\s*\]\.includes\(loader\)/.exec(check);
    if (hardCoded) assert.ok(hardCoded[0].includes(`'${loader}'`), `${loader} is refused by the Mods tab`);
  }
});
