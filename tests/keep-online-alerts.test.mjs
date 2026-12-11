import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateCall } from '../dist/src/core/ipc-policy.js';
import { createKeepOnlineAlerts, keepOnlineAlertMessage } from '../dist/apps/desktop/keep-online-alerts.js';

// "Keep this group online" requests are impossible to miss: a Windows notification for the owner (click opens the
// group), pushed to the window for its banner and badges; and the address set-up button reaches the main process.
const url = 'file:///fixture/index.html';
const trusted = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
const pin = 'a'.repeat(64), device = 'b'.repeat(64);
const ask = (extra = {}) => ({ role: 'owner', fingerprint: pin, serverId: 'alpha', world: 'Mossy Hollow', mode: 'address', at: 1000, device, deviceName: 'Mini PC', ...extra });

test('the requests list and the address set-up button are validated IPC calls, wired end to end', async () => {
  assert.deepEqual(validateCall('keepOnlineRequests', undefined, url, url, trusted), {});
  assert.deepEqual(validateCall('keepOnlineSetUpAddress', { fingerprint: pin }, url, url, trusted), { fingerprint: pin });
  for (const [method, payload] of [['keepOnlineRequests', { all: true }], ['keepOnlineSetUpAddress', { fingerprint: 'x' }], ['keepOnlineSetUpAddress', { fingerprint: pin, port: 1 }]])
    assert.throws(() => validateCall(method, payload, url, url, trusted), undefined, `${method} ${JSON.stringify(payload)}`);
  const preload = await readFile(new URL('../apps/desktop/preload.cts', import.meta.url), 'utf8');
  const main = await readFile(new URL('../apps/desktop/main.ts', import.meta.url), 'utf8');
  const renderer = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  for (const method of ['keepOnlineRequests', 'keepOnlineSetUpAddress']) {
    assert.match(preload, new RegExp(`'${method}'`), `${method} is exposed to the renderer`);
    assert.match(main, new RegExp(`case '${method}'`), `${method} is handled by the main process`);
  }
  assert.match(renderer, /keepOnlineSetUpAddress: '[A-Z][^']+'/, 'a plain-English busy label');
  assert.match(main, /type:'keep-online-requests'/, 'the main process pushes the list to the window');
  assert.match(main, /type:'open-keep-online'/, 'a notification click opens the group');
});

test('a new request notifies once, with who asks for which world; clicking opens that group', () => {
  const shown = [], opened = [], pushed = [];
  const alerts = createKeepOnlineAlerts({
    notify: (message, onClick) => { shown.push({ message, onClick }); return true; },
    openGroup: (fingerprint, serverId) => opened.push([fingerprint, serverId]),
    push: (list) => pushed.push(list),
  });
  assert.deepEqual(alerts.update([]), { notified: 0 });
  assert.deepEqual(alerts.update([ask()]), { notified: 1 });
  assert.equal(shown[0].message.title, 'Keep this group online?');
  assert.equal(shown[0].message.body, 'Mini PC wants to keep “Mossy Hollow” online.');
  shown[0].onClick();
  assert.deepEqual(opened, [[pin, 'alpha']]);
  // The same request again (every poll, a restart of the list): no second notification.
  assert.deepEqual(alerts.update([ask()]), { notified: 0 });
  // The asking PC itself is never notified about its own request.
  assert.deepEqual(alerts.update([ask(), ask({ role: 'requester', fingerprint: 'c'.repeat(64), ownerName: 'Angel' })]), { notified: 0 });
  // A new request (asked again later) notifies again.
  assert.deepEqual(alerts.update([ask({ at: 2000 })]), { notified: 1 });
  // The window gets every change, including the list going empty when the request is answered.
  alerts.update([]);
  assert.deepEqual(pushed.at(-1), []);
  assert.equal(pushed.length, 5, 'only changes are pushed');
});

test('notification text is plain and safe', () => {
  const message = keepOnlineAlertMessage(ask({ deviceName: 'Mini\u0007 PC', world: 'A\nB' }));
  assert.equal(message.body, 'Mini PC wants to keep “A B” online.');
  assert.doesNotMatch(JSON.stringify(message), /relay|lease|fingerprint|peer/i);
});
