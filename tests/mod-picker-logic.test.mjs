import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// "Where should this mod go?" — the pure choice logic shared by the setup guide and the Mods tab. It runs in a bare
// VM (no DOM): the page behaviour is covered by tests/mod-picker-renderer.test.mjs in a real Electron window.
const SOURCE = await readFile(new URL('../apps/desktop/mod-picker.js', import.meta.url), 'utf8').catch(() => '');

function picker() {
  const context = { window: {}, document: { addEventListener() {}, readyState: 'loading' }, Math, Number, String, Object, Array, JSON, Set, Map };
  vm.createContext(context);
  vm.runInContext(SOURCE, context, { filename: 'mod-picker.js' });
  assert.ok(context.window.seedModPicker, 'mod-picker.js exposes window.seedModPicker');
  return context.window.seedModPicker;
}
const hit = (title, clientSide, serverSide, placement, sides) => ({ projectId: title.replace(/\W/g, '').slice(0, 8).padEnd(4, 'x'), title, clientSide, serverSide, placement, sides });
const plain = value => JSON.parse(JSON.stringify(value)); // the VM's arrays come from another realm
const byValue = choice => Object.fromEntries(choice.options.map(option => [option.value, option]));

test('the three places a mod can go use plain words, in a fixed order', () => {
  const choice = picker().placementChoices(hit('Lithium', 'optional', 'optional', ['server'], ['server', 'client']));
  assert.deepEqual(plain(choice.options.map(o => [o.value, o.label])), [
    ['server', 'Server (everyone gets it automatically)'],
    ['client', 'Players’ game (client pack)'],
    ['both', 'Both: server + client pack'],
  ]);
});

test('a mod that works anywhere defaults to the server and allows every choice', () => {
  const choice = picker().placementChoices(hit('Lithium', 'optional', 'optional', ['server'], ['server', 'client']));
  assert.equal(choice.selected, 'server');
  assert.deepEqual(plain(choice.options.map(o => o.disabled)), [false, false, false]);
  assert.match(choice.note, /everyone who joins gets it/i, 'one short line explains the selected choice');
});

test('a client-only mod defaults to the client pack; the server is refused with a reason', () => {
  const choice = picker().placementChoices(hit('Sodium', 'required', 'unsupported', ['client'], ['client']));
  const o = byValue(choice);
  assert.equal(choice.selected, 'client');
  assert.equal(o.server.disabled, true);
  assert.match(o.server.reason, /Sodium only works in players’ games/);
  assert.equal(o.both.disabled, true);
  assert.match(o.both.reason, /Sodium only works in players’ games/);
  assert.equal(o.client.disabled, false);
  assert.match(choice.note, /client pack/i);
});

test('a server-only mod cannot go to the client pack', () => {
  const choice = picker().placementChoices(hit('Chunky', 'unsupported', 'required', ['server'], ['server']));
  const o = byValue(choice);
  assert.equal(choice.selected, 'server');
  assert.equal(o.client.disabled, true);
  assert.match(o.client.reason, /Chunky only works on the server/);
  assert.equal(o.both.disabled, true);
});

test('a mod both sides require is offered as server + client pack together, never half', () => {
  const choice = picker().placementChoices(hit('Fabric API', 'required', 'required', ['server', 'client'], ['server', 'client']));
  const o = byValue(choice);
  assert.equal(choice.selected, 'both');
  assert.equal(o.both.disabled, false);
  for (const side of ['server', 'client']) {
    assert.equal(o[side].disabled, true, side);
    assert.match(o[side].reason, /Fabric API is needed on the server and in players’ games/);
  }
});

test('a client-required, server-optional mod defaults to both but still allows either side', () => {
  const choice = picker().placementChoices(hit('Jade', 'required', 'optional', ['server', 'client'], ['server', 'client']));
  assert.equal(choice.selected, 'both');
  assert.deepEqual(plain(choice.options.map(o => o.disabled)), [false, false, false]);
});

test('older search results without side details fall back to the suggested placement', () => {
  const choice = picker().placementChoices({ projectId: 'abcd', title: 'Old', placement: ['client'] });
  assert.equal(choice.selected, 'client');
  assert.equal(byValue(choice).server.disabled, false, 'unknown support is not refused in the page; the installer still checks it');
});

test('plugins only ever go on the server', () => {
  const choice = picker().placementChoices(hit('EssentialsX', 'unsupported', 'required', ['server'], ['server']), { plugin: true });
  assert.equal(choice.selected, 'server');
  assert.match(byValue(choice).client.reason, /Plugins only run on the server/);
});

test('each choice maps to the installer targets', () => {
  const { targetsFor } = picker();
  assert.deepEqual([...targetsFor('server')], ['server']);
  assert.deepEqual([...targetsFor('client')], ['client']);
  assert.deepEqual([...targetsFor('both')], ['server', 'client']);
  assert.throws(() => targetsFor('auto'), /placement/i);
});

test('the filter lists are fixed, plain-English choices with an Any option first', () => {
  const { CATEGORIES, ENVIRONMENTS } = picker();
  assert.deepEqual(plain(CATEGORIES[0]), ['', 'Any']);
  assert.ok(CATEGORIES.some(([value, label]) => value === 'optimization' && label === 'Performance'));
  assert.deepEqual(plain(ENVIRONMENTS.map(([value]) => value)), ['', 'server', 'client', 'both']);
  for (const [, label] of [...CATEGORIES, ...ENVIRONMENTS]) assert.doesNotMatch(label, /_|facet|client_side|server_side/, 'no jargon');
});
