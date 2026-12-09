// Every long-running action shows a plain-English status line. Without a label the activity bar fell back to the
// raw method name ("Working: setUpGroupAddress"), which a user cannot read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('every backend operation has a plain-English busy label in the activity bar', async () => {
  const app = await readFile(new URL('../src/core/application.ts', import.meta.url), 'utf8');
  const renderer = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  const operations = new Set([...app.matchAll(/this\.operation\('([A-Za-z]+)'/g)].map((match) => match[1]));
  const start = renderer.indexOf('busyLabels');
  assert.ok(start >= 0, 'found the busy labels');
  const block = renderer.slice(start, renderer.indexOf('};', start));
  const labels = new Map([...block.matchAll(/\b([A-Za-z]+):\s*'([^']*)'/g)].map((match) => [match[1], match[2]]));
  const missing = [...operations].filter((name) => !labels.has(name)).sort();
  assert.deepEqual(missing, [], 'operations without a busy label');
  for (const name of operations) assert.doesNotMatch(labels.get(name), /[a-z][A-Z]/, `${name}'s label reads as plain English`);
});
