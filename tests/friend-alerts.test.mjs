import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
// Main-process side of "way more obvious" friend requests and hosting group invitations: a Windows notification when
// the window is hidden, minimised, in the tray or behind other windows; the count on the tray tooltip and icon.
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const alerts = () => import('../dist/apps/desktop/friend-alerts.js');

test('notification text says in plain words who wants what', async () => {
  const { alertMessage } = await alerts();
  assert.deepEqual(alertMessage({ kind: 'friend', from: 'pugsy' }), { title: 'New friend request', body: 'pugsy wants to be friends' });
  assert.deepEqual(alertMessage({ kind: 'hosting', from: 'envo_sloth', group: 'Clover Springs' }),
    { title: 'Hosting group invitation', body: 'envo_sloth invited you to their hosting group “Clover Springs”' });
  for (const text of Object.values(alertMessage({ kind: 'hosting', from: 'envo_sloth', group: 'Clover Springs' }))) assert.doesNotMatch(text, /relay|fingerprint|custody/i);
});

test('the tray tooltip shows how many requests and invitations are waiting', async () => {
  const { trayTooltip } = await alerts();
  assert.equal(trayTooltip(0), 'Seed Hosting — Minecraft servers you share with friends');
  assert.equal(trayTooltip(1), 'Seed Hosting — 1 friend request or invitation waiting');
  assert.equal(trayTooltip(3), 'Seed Hosting — 3 friend requests or invitations waiting');
});

test('the tray icon gets a red dot in its corner while something is waiting', async () => {
  const { paintBadge } = await alerts();
  const size = 32, plain = Buffer.alloc(size * size * 4, 0x80);
  const painted = paintBadge(plain, size, size);
  assert.notEqual(painted, plain, 'the original icon is never changed in place');
  assert.deepEqual([...plain.subarray(0, 4)], [0x80, 0x80, 0x80, 0x80]);
  const pixel = (x, y) => [...painted.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];
  const [b, g, r, a] = pixel(size - 7, size - 7);
  assert.ok(r > 200 && g < 90 && b < 90 && a === 255, `corner pixel is red (BGRA ${[b, g, r, a]})`);
  assert.deepEqual(pixel(4, 4), [0x80, 0x80, 0x80, 0x80], 'the rest of the icon is untouched');
});

test('a Windows notification appears only when the window is out of sight, and clicking it opens Friends at the request', async () => {
  const { createFriendAlerts } = await alerts();
  const seen = { tooltips: [], badges: [], notified: [], opened: [] };
  let hidden = true;
  const friendAlerts = createFriendAlerts({
    setTooltip: text => seen.tooltips.push(text), setBadge: count => seen.badges.push(count),
    windowHidden: () => hidden, notify: (message, onClick) => { seen.notified.push(message); seen.click = onClick; return true; },
    openFriends: destination => seen.opened.push(destination),
  });
  assert.deepEqual(friendAlerts.update({ count: 1, alert: { kind: 'friend', from: 'pugsy' } }), { count: 1, notified: true });
  assert.deepEqual(seen.notified, [{ title: 'New friend request', body: 'pugsy wants to be friends' }]);
  seen.click();
  assert.deepEqual(seen.opened, ['friends']);
  // Same count again (a poll): no repeated tray work; a visible window gets the in-app toast instead.
  hidden = false;
  assert.deepEqual(friendAlerts.update({ count: 2, alert: { kind: 'hosting', from: 'envo_sloth', group: 'Clover Springs' } }), { count: 2, notified: false });
  assert.deepEqual(friendAlerts.update({ count: 2, alert: null }), { count: 2, notified: false });
  hidden = true;
  friendAlerts.update({ count: 2, alert: { kind: 'hosting', from: 'envo_sloth', group: 'Clover Springs' } });
  seen.click();
  assert.deepEqual(seen.opened, ['friends', 'hosting']);
  // Handled everywhere: the count drops to 0 and the tray goes back to normal.
  friendAlerts.update({ count: 0, alert: null });
  assert.deepEqual(seen.badges, [1, 2, 0]);
  assert.equal(seen.tooltips.at(-1), 'Seed Hosting — Minecraft servers you share with friends');
  assert.equal(seen.tooltips.length, 3);
});

test('main process wires the friend alert, group check and presence IPC cases', async () => {
  const main = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  const slice = (name) => {
    const begin = main.indexOf(`case '${name}':`);
    assert.ok(begin >= 0, `${name} IPC case`);
    const end = main.indexOf('case ', begin + 6);
    return main.slice(begin, end);
  };
  const calls = [];
  const run = (name, deps, p) => new AsyncFunction('friendAlerts', 'backend', 'accounts', 'helpers', 'p', `switch('${name}'){${slice(name)}}`)(deps.friendAlerts, deps.backend, deps.accounts, deps.helpers, p);
  const deps = {
    friendAlerts: { update: (value) => { calls.push(['alerts', value]); return { count: value.count, notified: false }; } },
    backend: { checkHostingGroups: async (local) => { calls.push(['check', local]); return []; } },
    accounts: { socialPresence: async () => { calls.push(['presence']); return { supported: true, online: [] }; } },
    helpers: { list: () => [{ host: { localGroupFingerprints: () => ['a'.repeat(64)] } }] },
  };
  assert.deepEqual(await run('friendAlerts', deps, { count: 1, alert: null }), { count: 1, notified: false });
  assert.deepEqual(await run('checkHostingGroups', deps, {}), []);
  assert.deepEqual(await run('accountFriendPresence', deps, {}), { supported: true, online: [] });
  assert.deepEqual(calls, [['alerts', { count: 1, alert: null }], ['check', ['a'.repeat(64)]], ['presence']]);
  const preload = await readFile(new URL('../apps/desktop/preload.cts', import.meta.url), 'utf8');
  for (const method of ['friendAlerts', 'checkHostingGroups', 'accountFriendPresence']) assert.match(preload, new RegExp(`'${method}'`));
});
