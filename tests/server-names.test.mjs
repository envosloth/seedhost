import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// The world-name dice ("Surprise me"): funny brain-rot names from ONE editable data file, always valid and never a
// name one of the user's worlds already has.
async function load(random = Math.random) {
  const source = await readFile('apps/desktop/server-names.js', 'utf8');
  const window = {};
  vm.runInNewContext(source, { window, Math: Object.assign(Object.create(Math), { random }) });
  assert.ok(window.seedServerNames, 'server-names.js defines window.seedServerNames');
  return window.seedServerNames;
}
// Nothing hateful, sexual, violent, about tragedies or crimes; no heads of government (names ship to everyone).
const BANNED = ['nazi', 'hitler', 'kkk', 'kill', 'killer', 'murder', 'shoot', 'shooting', 'gun', 'bomb', 'bombardiro', 'terror', 'terrorist', 'isis', 'war', 'genocide', 'holocaust', 'gulag', 'suicide', 'dead', 'death', 'die', 'cancer',
  'rape', 'sex', 'sexy', 'porn', 'nude', 'naked', 'onlyfans', 'goon', 'gooning', 'edging', 'diddy', 'epstein', 'thot', 'horny', 'cocaine', 'meth', 'weed', 'drug', 'drunk', 'slave', 'retard', 'retarded', 'fag', 'tranny',
  'trump', 'biden', 'obama', 'netanyahu', 'putin', 'zelensky', 'harris', 'xi', 'jong', 'modi', 'assassino', 'jihad', 'cartel'];
const words = text => text.toLowerCase().split(/[^a-z0-9']+/).filter(Boolean);

test('the word lists are clever, funny, large, and free of banned words', async () => {
  const names = await load();
  const curated = Array.isArray(names.curated) ? names.curated : [];
  const all = [...names.heads, ...names.tails, ...curated];
  assert.ok(names.heads.length >= 80 && names.tails.length >= 80, `large variety (${names.heads.length} × ${names.tails.length})`);
  assert.ok(curated.length >= 60, `curated clever names (${curated.length})`);
  for (const list of [names.heads, names.tails, curated]) assert.equal(new Set(list.map(w => w.toLowerCase())).size, list.length, 'no duplicates in a list');
  const text = all.join(' | ').toLowerCase();
  for (const meme of ['skibidi', 'rizz', 'gyatt', 'fanum tax', 'ohio', 'sigma', 'aura', 'mewing', 'pirate token']) assert.ok(text.includes(meme), meme + ' is in the mix');
  for (const old of ['Mossy', 'Willow', 'Clover', 'Meadow', 'Grove', 'Orchard', 'Glade']) assert.ok(!all.includes(old), old + ' (boring) is gone');
  for (const entry of all) for (const word of words(entry)) assert.ok(!BANNED.includes(word), `“${entry}” uses banned word “${word}”`);
});

test('repeated Surprise me clicks avoid repeating recent names', async () => {
  const names = await load();
  const seen = new Set();
  let prev = '';
  for (let i = 0; i < 60; i++) {
    prev = names.suggest([], prev);
    assert.ok(!seen.has(prev.toLowerCase()), `repeated recent name “${prev}” on roll ${i + 1}`);
    seen.add(prev.toLowerCase());
  }
});

test('every suggestion is a valid server name: 1–80 characters, no control characters, trimmed', async () => {
  const names = await load();
  for (let i = 0; i < 3000; i++) {
    const name = names.suggest([], '');
    assert.equal(typeof name, 'string');
    assert.ok(name.length >= 1 && name.length <= 80, name);
    assert.equal(name, name.trim());
    assert.doesNotMatch(name, /[\u0000-\u001f\u007f]/);
    assert.ok(Buffer.byteLength(name) <= 100, 'fits the app’s byte limit');
    const parts = words(name);
    assert.equal(new Set(parts).size, parts.length, `no repeated word in “${name}”`);
  }
});

test('a suggestion never repeats the current name or one of the user’s worlds (any case)', async () => {
  const names = await load();
  const taken = [];
  for (let i = 0; i < 200; i++) taken.push(names.suggest(taken, '').toUpperCase());
  const next = names.suggest(taken, 'Skibidi Pirate Token');
  assert.ok(!taken.map(n => n.toLowerCase()).includes(next.toLowerCase()), next);
  assert.notEqual(next, 'Skibidi Pirate Token');
  // Even when every combination is taken, it still finds a fresh, valid name.
  const fixed = await load(() => 0);
  const only = fixed.suggest([], '');
  const fresh = fixed.suggest([only], only);
  assert.notEqual(fresh.toLowerCase(), only.toLowerCase());
  assert.ok(fresh.length <= 80);
});

test('the renderer uses the data file, and the old word lists are gone from renderer.js', async () => {
  const renderer = await readFile('apps/desktop/renderer.js', 'utf8');
  const html = await readFile('apps/desktop/index.html', 'utf8');
  assert.doesNotMatch(renderer, /NAME_START|NAME_END|'Mossy', 'Sunny'/);
  assert.match(renderer, /seedServerNames\.suggest\(/);
  assert.ok(html.indexOf('server-names.js') > 0 && html.indexOf('server-names.js') < html.indexOf('renderer.js'), 'loaded before renderer.js');
});
