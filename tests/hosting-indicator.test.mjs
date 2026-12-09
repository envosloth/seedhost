import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { validateCall } from '../dist/src/core/ipc-policy.js';

// "Someone else is hosting" on Home and on the server page, plus the host PC's live stats. The pure mapping runs in a
// bare VM; the page behaviour runs the real renderer in headless Chromium with a TEST-ONLY bridge (not Electron,
// relay or Minecraft evidence: tests/host-stats-relay.test.mjs and tools/desktop-hosting-indicator-check.mjs cover those).
const SOURCE = await readFile(new URL('../apps/desktop/hosting.js', import.meta.url), 'utf8').catch(() => '');
const ME = 'a'.repeat(64), BOB = 'b'.repeat(64), RELAY = 'c'.repeat(64);

function pure() {
  const context = { window: {}, document: { addEventListener() {}, readyState: 'loading' }, Date, Math, Intl, Number, String, Object, Array, JSON };
  vm.createContext(context);
  vm.runInContext(SOURCE, context, { filename: 'hosting.js' });
  assert.ok(context.window.seedHosting, 'hosting.js exposes window.seedHosting');
  return context.window.seedHosting;
}

test('IPC: the overview takes no payload; host stats take exactly one server id', () => {
  const url = 'file:///seedhost/index.html', ctx = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
  const call = (method, payload) => validateCall(method, payload, url, url, ctx);
  assert.deepEqual(call('groupHostingOverview', undefined), {});
  assert.throws(() => call('groupHostingOverview', { id: 'x' }), /no arguments/);
  assert.deepEqual(call('groupHostStats', { id: 'a'.repeat(32) }), { id: 'a'.repeat(32) });
  for (const bad of [undefined, {}, { id: '../x' }, { id: 'a'.repeat(32), extra: 1 }]) assert.throws(() => call('groupHostStats', bad));
});

test('IPC: preload and main forward both read-only methods to the backend', async () => {
  const preload = await readFile(new URL('../apps/desktop/preload.cts', import.meta.url), 'utf8');
  const main = await readFile(new URL('../apps/desktop/main.ts', import.meta.url), 'utf8');
  for (const method of ['groupHostingOverview', 'groupHostStats']) {
    assert.match(preload, new RegExp(`'${method}'`));
    assert.match(main, new RegExp(`case '${method}':`));
  }
  assert.match(await readFile(new URL('../apps/desktop/index.html', import.meta.url), 'utf8'), /<script src="hosting\.js" defer><\/script>/);
});

test('home state mapping: hosted elsewhere, here and stopped are distinct', () => {
  const { homeState } = pure();
  const group = { fingerprint: RELAY, parkOnStop: false };
  const elsewhere = homeState({ id: 'w', active: false, state: 'offline', group }, { hosting: true, holder: BOB, holderName: 'Bob', holderIsThisPc: false }, ME);
  assert.equal(elsewhere.kind, 'elsewhere'); assert.equal(elsewhere.label, 'Hosted by Bob'); assert.equal(elsewhere.live, true);
  const here = homeState({ id: 'w', active: true, state: 'running', group }, { hosting: true, holder: ME, holderName: 'Me', holderIsThisPc: true }, ME);
  assert.equal(here.kind, 'here'); assert.equal(here.label, 'Running on this PC');
  assert.equal(homeState({ id: 'w', active: true, state: 'running', group: null }, null, ME).kind, 'here', 'a solo server running here');
  assert.equal(homeState({ id: 'w', active: false, state: 'offline', group }, { hosting: false, holder: null, holderName: null }, ME).kind, 'stopped');
  assert.equal(homeState({ id: 'w', active: false, state: 'offline', group }, { hosting: null, error: 'unreachable' }, ME).kind, 'stopped', 'unknown is never shown as hosted');
  assert.equal(homeState({ id: 'w', active: false, state: 'offline', group: null }, { hosting: true, holder: BOB, holderName: 'Bob' }, ME).kind, 'stopped', 'only group servers can be hosted elsewhere');
  assert.equal(homeState({ id: 'w', active: false, state: 'offline', group }, { hosting: true, holder: ME, holderName: 'Me', holderIsThisPc: true }, ME).kind, 'stopped', 'this PC is never "someone else"');
  const odd = homeState({ id: 'w', active: false, state: 'offline', group }, { hosting: true, holder: BOB, holderName: 'Bob\u0000\n<b>x</b>' + 'y'.repeat(200), holderIsThisPc: false }, ME);
  assert.ok(odd.label.length <= 80 && !/[\u0000-\u001f]/.test(odd.label));
});

test('stats view: live, stale with "last updated Xs ago", unavailable and waiting', () => {
  const { statsView } = pure();
  const stats = { cpuPercent: 37.5, memoryUsedMiB: 6144, memoryTotalMiB: 16384, serverMemoryMiB: 3072, playersOnline: 2, playersMax: 20, uptimeSeconds: 3725 };
  const reply = { hosting: true, holder: BOB, holderName: 'Bob', holderIsThisPc: false, hostingForMs: 25 * 60000, endpoint: { address: 'bob.tun.ply.gg', verifiedAt: 5 }, stats, statsAgeMs: 1000 };
  const now = 1_700_000_000_000;
  const live = statsView({ reply, fetchedAt: now - 1000, error: null, firstAskedAt: now - 9000 }, now);
  assert.equal(live.kind, 'live');
  assert.match(live.updated, /^Live · updated 2s ago$/);
  assert.equal(live.holderName, 'Bob'); assert.equal(live.address, 'bob.tun.ply.gg');
  assert.equal(live.sinceAt, now - 1000 - 25 * 60000);
  const values = Object.fromEntries(live.rows.map(r => [r.id, r.value]));
  assert.deepEqual(values, { cpu: '37.5%', ram: '6.0 / 16.0 GB', server: '3.0 GB', players: '2 / 20', uptime: '1 h 2 min' });
  const stale = statsView({ reply, fetchedAt: now - 40000, error: 'timeout', firstAskedAt: now - 90000 }, now);
  assert.equal(stale.kind, 'stale');
  assert.equal(stale.updated, 'Last updated 41s ago');
  const unavailable = statsView({ reply: null, fetchedAt: 0, error: 'The relay is unreachable', firstAskedAt: now - 6000 }, now);
  assert.equal(unavailable.kind, 'unavailable');
  assert.match(unavailable.message, /Live stats are unavailable right now/);
  const waiting = statsView({ reply: { ...reply, stats: null, statsAgeMs: null }, fetchedAt: now, error: null, firstAskedAt: now - 2000 }, now);
  assert.equal(waiting.kind, 'waiting'); assert.match(waiting.message, /Asking Bob’s PC/);
  const silent = statsView({ reply: { ...reply, stats: null, statsAgeMs: null }, fetchedAt: now, error: null, firstAskedAt: now - 30000 }, now);
  assert.equal(silent.kind, 'unavailable'); assert.match(silent.message, /isn’t sharing live stats/);
  assert.equal(statsView({ reply: { hosting: null }, fetchedAt: now, error: null, firstAskedAt: now }, now).kind, 'not-hosting');
  const partial = statsView({ reply: { ...reply, endpoint: null, stats: { ...stats, cpuPercent: null, playersOnline: null, playersMax: null } }, fetchedAt: now, error: null, firstAskedAt: now - 9000 }, now);
  const partialValues = Object.fromEntries(partial.rows.map(r => [r.id, r.value]));
  assert.equal(partialValues.cpu, 'Measuring…'); assert.equal(partialValues.players, 'Unavailable'); assert.equal(partial.address, null);
  const small = statsView({ reply: { ...reply, stats: { ...stats, serverMemoryMiB: 48.4, memoryUsedMiB: 700, memoryTotalMiB: 1000 } }, fetchedAt: now, error: null, firstAskedAt: now }, now);
  const smallValues = Object.fromEntries(small.rows.map(r => [r.id, r.value]));
  assert.equal(smallValues.server, '48 MB', 'under 1 GB reads in MB, never "0.0 GB"');
  assert.equal(smallValues.ram, '0.7 / 1.0 GB');
});

// ---------- real renderer in headless Chromium ----------
let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });
const progress = () => ({ version: 1, step: 'server', dismissed: true, completed: false, skipped: [], draft: { name: 'My server', loader: 'vanilla', gameVersion: '', memoryMiB: 2048 }, error: null });
function appState() {
  const group = { fingerprint: RELAY, parkOnStop: false };
  const shared = { id: 'f'.repeat(32), name: 'Friends SMP', state: 'offline', serverDir: '/fixture/shared', storeDir: '/fixture/store', snapshotId: 's1',
    ownership: { state: 'transferred', owner: RELAY }, ownerName: 'Shared world', group,
    profile: { executable: '/fixture/java', args: ['-jar', 'server.jar', 'nogui'] }, mods: { server: [], client: [] } };
  return {
    version: 'test', deviceId: ME, server: shared,
    servers: [
      { id: shared.id, name: 'Friends SMP', active: true, state: 'offline', ownerName: 'Shared world', configured: true, group },
      { id: 'e'.repeat(32), name: 'Solo world', active: false, state: 'offline', ownerName: 'This PC', configured: true, group: null },
    ],
    peers: [{ name: 'Shared world', fingerprint: RELAY, host: '127.0.0.1', port: 1 }], logs: [], settings: {}, relay: { fingerprint: RELAY, name: 'Shared world', parkOnStop: false },
    onboarding: progress(), gateway: { enabled: false, localPort: 25565, state: 'off', detail: '' },
  };
}
const STATS = { cpuPercent: 42, memoryUsedMiB: 8192, memoryTotalMiB: 16384, serverMemoryMiB: 3584, playersOnline: 3, playersMax: 20, uptimeSeconds: 5400 };
async function openApp(t, { reducedMotion = 'no-preference', motionSetting = null } = {}) {
  const page = await browser.newPage({ viewport: { width: 1240, height: 860 }, reducedMotion });
  t.after(async () => {
    if (!page.isClosed() && process.env.TMPDIR) await page.screenshot({ path: process.env.TMPDIR + '/seedhost-hosting-' + t.name.replace(/[^a-z0-9]+/gi, '-').slice(0, 70) + '.png' });
    await page.close();
  });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, [], 'no renderer exceptions'));
  await page.route('https://**/*', route => route.abort());
  if (motionSetting) await page.addInitScript(motion => localStorage.setItem('seedhost.appearance', JSON.stringify({ motion })), motionSetting);
  await page.addInitScript(({ state, ME, BOB, STATS }) => {
    window.fixture = { state, calls: [], overview: [{ serverId: state.servers[0].id, hosting: true, holder: BOB, holderName: 'Bob', holderIsThisPc: false, error: null }],
      stats: { serverId: state.servers[0].id, hosting: true, holder: BOB, holderName: 'Bob', holderIsThisPc: false, hostingForMs: 1500000, endpoint: { address: 'bob-smp.tun.ply.gg', verifiedAt: 9 }, stats: STATS, statsAgeMs: 800 },
      statsError: null };
    window.seedhost = { call: async (method, payload) => {
      const f = window.fixture; f.calls.push({ method, payload, at: Date.now() });
      if (method === 'getState') return f.state;
      if (method === 'groupHostingOverview') return f.overview;
      if (method === 'groupHostStats') { if (f.statsError) throw new Error(f.statsError); return { ...f.stats, serverId: payload.id }; }
      if (method === 'listSnapshots' || method === 'accountRequests' || method === 'accountFriends' || method === 'accountFriendRequests') return [];
      return undefined;
    } };
  }, { state: appState(), ME, BOB, STATS });
  await page.goto('file://' + fileURLToPath(new URL('../apps/desktop/index.html', import.meta.url)));
  await page.waitForFunction(() => document.querySelector('#activity-message').textContent.startsWith('Ready'));
  return page;
}
const indicator = (page, id) => page.locator(`#server-list .server-row[data-server-id="${id}"] .hosting-indicator`);

test('Home shows an animated "Hosted by Bob" that is distinct from Stopped and Running on this PC', async t => {
  const page = await openApp(t);
  const shared = indicator(page, 'f'.repeat(32)), solo = indicator(page, 'e'.repeat(32));
  await shared.filter({ hasText: 'Hosted by Bob' }).waitFor({ timeout: 8000 });
  assert.equal(await shared.getAttribute('data-hosting-state'), 'elsewhere');
  assert.equal(await solo.getAttribute('data-hosting-state'), 'stopped');
  assert.equal((await solo.textContent()).trim(), 'Stopped');
  const look = await page.evaluate(() => {
    const live = document.querySelector('.hosting-indicator.is-elsewhere .hosting-dot'), idle = document.querySelector('.hosting-indicator.is-stopped .hosting-dot');
    const a = getComputedStyle(live, '::after');
    return { liveAnimation: a.animationName, liveColor: getComputedStyle(live).backgroundColor, idleColor: getComputedStyle(idle).backgroundColor, idleAnimation: getComputedStyle(idle, '::after').animationName };
  });
  assert.notEqual(look.liveAnimation, 'none', 'a pulsing live ring');
  assert.equal(look.idleAnimation, 'none');
  assert.notEqual(look.liveColor, look.idleColor);
  // Running here wins over the overview and reads differently.
  await page.evaluate(() => { const f = window.fixture; f.state = { ...f.state, servers: f.state.servers.map((s, i) => i === 0 ? { ...s, state: 'running' } : s), server: { ...f.state.server, state: 'running', ownership: { state: 'hosting', owner: f.state.deviceId } } };
    f.overview = [{ ...f.overview[0], holder: f.state.deviceId, holderName: 'Me', holderIsThisPc: true }]; });
  await shared.filter({ hasText: 'Running on this PC' }).waitFor({ timeout: 8000 });
  assert.equal(await shared.getAttribute('data-hosting-state'), 'here');
  // The overview is polled only while Home is on screen.
  await page.locator('#settings-tab').click();
  await page.waitForTimeout(300);
  const count = await page.evaluate(() => window.fixture.calls.filter(c => c.method === 'groupHostingOverview').length);
  await page.waitForTimeout(6000);
  assert.equal(await page.evaluate(() => window.fixture.calls.filter(c => c.method === 'groupHostingOverview').length), count, 'no overview polling away from Home');
});

test('reduced motion stops the pulse: the OS preference and the app’s Motion setting', async t => {
  for (const options of [{ reducedMotion: 'reduce' }, { motionSetting: 'reduced' }]) {
    const page = await openApp(t, options);
    await indicator(page, 'f'.repeat(32)).filter({ hasText: 'Hosted by Bob' }).waitFor({ timeout: 8000 });
    const animation = await page.evaluate(() => getComputedStyle(document.querySelector('.hosting-indicator.is-elsewhere .hosting-dot'), '::after').animationName);
    assert.equal(animation, 'none', JSON.stringify(options));
  }
});

test('server page: banner with host, since, address and live stats; stale and unavailable states; polls only while open', async t => {
  const page = await openApp(t);
  await indicator(page, 'f'.repeat(32)).filter({ hasText: 'Hosted by Bob' }).waitFor({ timeout: 8000 });
  assert.equal(await page.evaluate(() => window.fixture.calls.filter(c => c.method === 'groupHostStats').length), 0, 'Home never asks for host stats');
  await page.locator('#server-list .server-row[data-server-id="' + 'f'.repeat(32) + '"]').click();
  const banner = page.locator('#hosted-elsewhere');
  await banner.waitFor({ state: 'visible', timeout: 8000 });
  await page.locator('#hosted-elsewhere-cpu').filter({ hasText: '42%' }).waitFor({ timeout: 8000 });
  assert.match(await page.locator('#hosted-elsewhere-title').textContent(), /Bob is hosting this server/);
  assert.match(await page.locator('#hosted-elsewhere-since').textContent(), /^Since \d{1,2}:\d{2}/);
  assert.equal(await page.locator('#hosted-elsewhere-address').textContent(), 'bob-smp.tun.ply.gg');
  assert.equal(await page.locator('#hosted-elsewhere-ram').textContent(), '8.0 / 16.0 GB');
  assert.equal(await page.locator('#hosted-elsewhere-server').textContent(), '3.5 GB');
  assert.equal(await page.locator('#hosted-elsewhere-players').textContent(), '3 / 20');
  assert.equal(await page.locator('#hosted-elsewhere-uptime').textContent(), '1 h 30 min');
  assert.match(await page.locator('#hosted-elsewhere-updated').textContent(), /^Live · updated \ds ago$/);
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.querySelector('#hosted-elsewhere .hosting-dot'), '::after').animationName), 'none');
  // It stays on every section of this server.
  await page.locator('#console-tab').click();
  assert.equal(await banner.isVisible(), true, 'the banner is in the shared server header');
  // About every five seconds while open.
  const first = await page.evaluate(() => window.fixture.calls.filter(c => c.method === 'groupHostStats').map(c => c.at));
  await page.waitForFunction(n => window.fixture.calls.filter(c => c.method === 'groupHostStats').length >= n + 1, first.length, { timeout: 8000 });
  const times = await page.evaluate(() => window.fixture.calls.filter(c => c.method === 'groupHostStats').map(c => c.at));
  const gap = times.at(-1) - times.at(-2);
  assert.ok(gap >= 4500 && gap <= 7000, `refresh gap ${gap} ms`);
  // Stale: the host stopped sending fresh samples.
  await page.evaluate(() => { window.fixture.stats = { ...window.fixture.stats, statsAgeMs: 47000 }; });
  await page.locator('#hosted-elsewhere-updated').filter({ hasText: /^Last updated \d+s ago$/ }).waitFor({ timeout: 8000 });
  assert.equal(await banner.getAttribute('data-stats-state'), 'stale');
  // Unavailable from the start of a fresh visit.
  await page.evaluate(() => { window.fixture.statsError = 'The relay is unreachable (connect ETIMEDOUT).'; });
  await page.locator('#home-tab').click();
  await page.locator('#server-list .server-row[data-server-id="' + 'f'.repeat(32) + '"]').click();
  await page.locator('#hosted-elsewhere-message').filter({ hasText: 'Live stats are unavailable right now' }).waitFor({ timeout: 8000 });
  assert.equal(await banner.getAttribute('data-stats-state'), 'unavailable');
  // Leaving the server stops the polling.
  await page.locator('#home-tab').click();
  await page.waitForTimeout(300);
  const stopped = await page.evaluate(() => window.fixture.calls.filter(c => c.method === 'groupHostStats').length);
  await page.waitForTimeout(6000);
  assert.equal(await page.evaluate(() => window.fixture.calls.filter(c => c.method === 'groupHostStats').length), stopped, 'no stats polling once the server page is closed');
});

test('server page shows no banner when nobody else is hosting', async t => {
  const page = await openApp(t);
  await page.evaluate(() => { window.fixture.overview = [{ ...window.fixture.overview[0], hosting: false, holder: null, holderName: null }];
    window.fixture.stats = { serverId: '', hosting: null, holder: null, holderName: null, holderIsThisPc: false, hostingForMs: null, endpoint: null, stats: null, statsAgeMs: null }; });
  await page.locator('#server-list .server-row[data-server-id="' + 'f'.repeat(32) + '"]').click();
  await page.waitForFunction(() => window.fixture.calls.some(c => c.method === 'groupHostStats'));
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#hosted-elsewhere').isVisible(), false);
});
