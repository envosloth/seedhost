import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
// The one notification system, window side (apps/desktop/notifications.js) in the REAL renderer with the TEST-ONLY
// fixture bridge: important events show a banner until dismissed, a red count on the bell and a red badge on the
// screen they are about, and go to the main process's `notify` (Windows notification + sound); quiet events only
// land in the bell list. Badges clear when seen or acted on, and an unresolved one is still there after a restart.
let app, page;
const errors = [];
before(async () => {
  const scratch = process.env.TMPDIR || process.env.TEMP || process.env.TMP;
  if (!scratch) throw new Error('Hermes scratch TMPDIR required');
  const root = await mkdtemp(path.join(scratch, 'seed-notify-hub-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } });

const INVITE = { id: '66666666-7777-4888-9999-000000000000', from: 'envo_sloth', group: 'Weekend SMP', sentAt: 1, expiresAt: 4102444800000, controlEndpoint: { host: '100.64.0.7', port: 47625, privateRoute: true } };
async function reset({ keepStorage = false } = {}) {
  await page.bringToFront();
  if (!keepStorage) await page.evaluate(() => localStorage.clear());
  await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
}
async function set(value) { await page.evaluate(v => { window.dashboardFixture.set(v); window.dispatchEvent(new Event('seedhost-account-changed')); }, value); }
async function signIn() {
  await set({ accountStatus: { configured: true, signedIn: true, online: true, username: 'pugsy', detail: 'Signed in' }, accountRequests: [], accountFriendRequests: [] });
  await page.waitForFunction(() => document.querySelector('#account-heading').textContent === '@pugsy');
  await page.waitForFunction(() => (window.dashboardFixture.read().alerts?.length ?? 0) > 0); // the quiet baseline
}
const calls = async method => (await page.evaluate(() => window.dashboardFixture.read().calls)).filter(c => c.method === method).map(c => c.payload);
const bell = () => page.locator('#notifications-count').evaluate(n => ({ text: n.textContent, empty: n.classList.contains('is-empty'), important: n.classList.contains('is-important') }));
const banner = () => page.locator('#notify-banner').evaluate(n => ({ shown: !n.hidden, text: n.querySelector('#notify-banner-text')?.textContent ?? '' }));
const railAlert = id => page.locator(`#rail-servers [data-rail-id="${id}"] .rail-alert`).count();
async function crash(id = 'alpha') {
  await page.evaluate(id => window.seedNotifications.crash(id, { category: 'memory', headline: 'Mossy Hollow ran out of memory and stopped' }), id);
}

test('the renderer table is the shared classification and unknown kinds are quiet', async () => {
  await reset();
  const table = await page.evaluate(() => window.seedNotifications.kinds());
  assert.equal(table['group-invite'], 'important');
  assert.equal(table['server-started'], 'quiet');
  assert.equal(await page.evaluate(() => window.seedNotifications.levelOf('nope')), 'quiet');
});

test('an important event: banner until dismissed, red bell count, Friends badge, one `notify` call and the sound', async () => {
  await reset(); await signIn();
  await page.evaluate(() => { window.__sounds = 0; window.seedSounds = { ...window.seedSounds, notify: () => { window.__sounds++; return true; } }; });
  await set({ accountRequests: [INVITE] });
  await page.waitForFunction(() => !document.querySelector('#notify-banner').hidden);
  assert.match((await banner()).text, /envo_sloth/);
  assert.match((await banner()).text, /Weekend SMP/);
  assert.deepEqual(await bell(), { text: '1', empty: false, important: true });
  assert.equal(await page.locator('#nav-requests-count').isVisible(), true);
  const sent = await calls('notify');
  assert.equal(sent.length, 1);
  assert.deepEqual({ ...sent[0], title: undefined, body: undefined }, { key: 'group-invite:' + INVITE.id, kind: 'group-invite', title: undefined, body: undefined, destination: 'hosting' });
  assert.match(sent[0].title, /invitation/i);
  await page.waitForFunction(() => window.__sounds === 1);
  assert.equal(await page.locator('#toast-stack .toast', { hasText: 'invited you' }).count(), 0, 'the banner replaces the old toast');
  // Polling the same invitation again: still one item, one notify, one sound.
  for (let i = 0; i < 3; i++) await set({ accountRequests: [INVITE] });
  await page.waitForTimeout(400);
  assert.equal((await calls('notify')).length, 1);
  assert.equal(await page.evaluate(() => window.__sounds), 1);
  assert.equal(await page.locator('#notifications-list [data-notification]').count(), 1);
  // Dismiss: gone from the banner and the bell count, still in the list.
  await page.locator('#notify-banner-dismiss').click();
  assert.equal((await banner()).shown, false);
  assert.deepEqual(await bell(), { text: '0', empty: true, important: false });
  assert.equal(await page.locator('#notifications-list [data-notification]').count(), 1);
});

test('a quiet event goes to the bell list only: no banner, no count, no notify', async () => {
  await reset(); await signIn();
  await page.evaluate(() => {
    const f = window.dashboardFixture.read();
    window.seedNotifications.servers(f.state);
    f.state.servers[0].state = 'running'; window.seedNotifications.servers(f.state);
  });
  await page.waitForFunction(() => document.querySelector('#notifications-list').textContent.includes('Server started'));
  assert.equal((await banner()).shown, false);
  assert.equal((await bell()).empty, true);
  assert.deepEqual(await calls('notify'), []);
  assert.equal(await page.locator('#notifications-list [data-notification]').first().getAttribute('data-level'), 'quiet');
});

test('a crash: banner, red badge on the world; one crash reported twice is one notification; opening the world clears it', async () => {
  await reset(); await signIn();
  await crash();
  await page.evaluate(() => { const f = window.dashboardFixture.read(); window.seedNotifications.servers(f.state); f.state.servers[0].state = 'crashed'; window.seedNotifications.servers(f.state); });
  await page.waitForFunction(() => !document.querySelector('#notify-banner').hidden);
  assert.match((await banner()).text, /ran out of memory/);
  assert.equal(await railAlert('alpha'), 1, 'red badge on the world');
  assert.equal(await page.locator('#notifications-list [data-notification][data-level="important"]').count(), 1, 'the push event and the state change are one crash');
  assert.deepEqual((await calls('notify')).map(c => [c.kind, c.serverId]), [['server-crashed', 'alpha']]);
  await page.locator('#notify-banner-view').click();
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
  await page.waitForTimeout(300);
  assert.equal((await banner()).shown, false);
  assert.equal(await railAlert('alpha'), 0);
  assert.equal((await bell()).empty, true);
});

test('restart: an unresolved important notification is still shown, without notifying again', async () => {
  await reset(); await signIn();
  await crash();
  await page.waitForFunction(() => !document.querySelector('#notify-banner').hidden);
  await reset({ keepStorage: true }); await signIn();
  await page.waitForFunction(() => !document.querySelector('#notify-banner').hidden);
  assert.match((await banner()).text, /ran out of memory/);
  assert.equal(await railAlert('alpha'), 1);
  assert.deepEqual(await calls('notify'), [], 'already announced before the restart');
});

test('acted on elsewhere: an invitation answered or withdrawn clears its banner and badge', async () => {
  await reset(); await signIn();
  await set({ accountRequests: [INVITE] });
  await page.waitForFunction(() => !document.querySelector('#notify-banner').hidden);
  await set({ accountRequests: [] });
  await page.waitForFunction(() => document.querySelector('#notify-banner').hidden);
  assert.equal((await bell()).empty, true);
});

test('main-process events (someone started hosting the group’s world) land in the same system', async () => {
  await reset(); await signIn();
  await page.evaluate(() => window.seedNotifications.post({ key: 'group-host:alpha:bob:started:1', kind: 'group-host-started', title: 'Bob started hosting Mossy Hollow', body: '', destination: 'server', serverId: 'alpha' }));
  await page.waitForFunction(() => !document.querySelector('#notify-banner').hidden);
  assert.match((await banner()).text, /Bob started hosting Mossy Hollow/);
  assert.equal(await railAlert('alpha'), 1);
  await page.evaluate(() => window.seedNotifications.post({ key: 'group-host:alpha:bob:started:1', kind: 'group-host-started', title: 'Bob started hosting Mossy Hollow', body: '', destination: 'server', serverId: 'alpha' }));
  assert.equal(await page.locator('#notifications-list [data-notification]').count(), 1, 'one event from two reports');
});

test('App settings: Windows notifications and Notification sound switches load from and save to the main process', async () => {
  await reset();
  await page.evaluate(() => window.dashboardFixture.set({ notifySettings: { windows: true, sound: false } }));
  await page.reload(); await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.evaluate(() => window.dashboardFixture.set({ notifySettings: { windows: true, sound: false } }));
  await page.locator('#settings-tab').click();
  await page.waitForFunction(() => document.querySelector('#notify-sound') && document.querySelector('#notify-windows').checked);
  await page.locator('label[for="notify-windows"]').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'saveNotifySettings'));
  assert.deepEqual((await calls('saveNotifySettings')).at(-1), { windows: false, sound: true });
  assert.deepEqual(errors, []);
});

test('wiring: pushed `notify` and `notify-sound` events, keep-online requests, incoming hand-offs and backup failures reach the hub', async () => {
  const renderer = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  assert.match(renderer, /msg\.type === 'notify'[^\n]*seedNotifications\?\.post/);
  assert.match(renderer, /msg\.type === 'notify-sound'[^\n]*seedSounds\?\.notify/);
  assert.match(renderer, /seedNotifications\?\.keepOnline\?\.\(/);
  assert.match(renderer, /seedNotifications\?\.handoff\?\.\(/);
  assert.match(renderer, /ev\.type === 'backup-failed'[\s\S]{0,200}seedNotifications\?\.backupFailed/);
});
