import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateCall } from '../dist/src/core/ipc-policy.js';
// The window reaches the one notification system through three IPC methods: `notify` (an important event),
// `notifySettings` (read the App settings switches) and `saveNotifySettings`. Payloads are strict.
const url = 'file:///seedhost/index.html', context = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
const call = (method, payload) => validateCall(method, payload, url, url, context);
const SERVER = '0123456789abcdef0123456789abcdef';
const good = { key: 'group-invite:66666666-7777-4888-9999-000000000000', kind: 'group-invite', title: '@envo_sloth sent a hosting invitation', body: 'envo_sloth invited you', destination: 'hosting' };

test('notify accepts a bounded event and rejects anything else', () => {
  assert.deepEqual(call('notify', good), good);
  assert.deepEqual(call('notify', { ...good, kind: 'server-crashed', destination: 'server', serverId: SERVER }), { ...good, kind: 'server-crashed', destination: 'server', serverId: SERVER });
  assert.deepEqual(call('notify', { ...good, kind: 'keep-online-request', destination: 'group', fingerprint: 'c'.repeat(64) }), { ...good, kind: 'keep-online-request', destination: 'group', fingerprint: 'c'.repeat(64) });
  for (const bad of [
    undefined, null, {}, { ...good, kind: 'made-up' }, { ...good, destination: 'elsewhere' }, { ...good, key: '' }, { ...good, key: 'x'.repeat(301) },
    { ...good, title: '' }, { ...good, title: 'x'.repeat(161) }, { ...good, body: 'x'.repeat(201) }, { ...good, title: 'a\u0000b' },
    { ...good, extra: 1 }, { ...good, serverId: '../x' }, { ...good, fingerprint: 'nope' }, { ...good, title: 5 },
  ]) assert.throws(() => call('notify', bad), /Invalid/, JSON.stringify(bad));
});

test('notification settings: read takes no arguments, save takes exactly two switches', () => {
  assert.deepEqual(call('notifySettings'), {});
  assert.throws(() => call('notifySettings', {}), /no arguments/);
  assert.deepEqual(call('saveNotifySettings', { windows: false, sound: true }), { windows: false, sound: true });
  for (const bad of [{}, { windows: true }, { windows: 'yes', sound: true }, { windows: true, sound: true, extra: 1 }, null])
    assert.throws(() => call('saveNotifySettings', bad), /Invalid/, JSON.stringify(bad));
});

test('the main process routes every notification through the one center', async () => {
  const main = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  for (const method of ['notify', 'notifySettings', 'saveNotifySettings']) assert.match(main, new RegExp(`case '${method}':`), method);
  assert.match(main, /createNotifyCenter\(/);
  // Exactly one place creates Windows notifications.
  assert.equal((main.match(/new Notification\(/g) ?? []).length, 1, 'one Notification constructor');
  const preload = await readFile(new URL('../apps/desktop/preload.cts', import.meta.url), 'utf8');
  for (const method of ['notify', 'notifySettings', 'saveNotifySettings']) assert.match(preload, new RegExp(`'${method}'`), method);
  const renderer = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  for (const method of ['notify', 'notifySettings', 'saveNotifySettings']) assert.match(renderer, new RegExp(`\\b${method}: '`), 'busy label for ' + method);
});
