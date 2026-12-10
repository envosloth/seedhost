import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// The Performance tab (Overview → Performance) for a server on this PC and one hosted by a group member. The pure
// mapping runs in a bare VM; the page runs the real renderer in headless Chromium with a TEST-ONLY bridge (not
// Electron, relay or Minecraft evidence: tests/performance-monitor-live.test.mjs runs two real apps through a relay).
const SOURCE = await readFile(new URL('../apps/desktop/performance.js', import.meta.url), 'utf8').catch(() => '');
const ME = 'a'.repeat(64), BOB = 'b'.repeat(64), RELAY = 'c'.repeat(64);
const GROUP_ID = 'f'.repeat(32), SOLO_ID = 'e'.repeat(32);

function pure() {
  const context = { window: {}, document: { addEventListener() {}, readyState: 'loading' }, Date, Math, Intl, Number, String, Object, Array, JSON, Map };
  vm.createContext(context);
  vm.runInContext(SOURCE, context, { filename: 'performance.js' });
  assert.ok(context.window.seedPerformance, 'performance.js exposes window.seedPerformance');
  return context.window.seedPerformance;
}
const LIVE = { cpuPercent: 34, memoryUsedMiB: 14540, memoryTotalMiB: 32768, serverMemoryMiB: 3174, playersOnline: 3, playersMax: 20, uptimeSeconds: 3725,
  serverCpuPercent: 12.3, serverMemoryMaxMiB: 6144, tps: 19.5, mspt: 31.2 };

test('view: this PC — server CPU is its share of the PC with the PC total beside it; memory against -Xmx; PC memory; uptime', () => {
  const { view } = pure();
  const now = 1_700_000_000_000;
  const v = view({ where: 'here', running: true, stats: LIVE, ageMs: 0, fetchedAt: now - 1000 }, now);
  assert.equal(v.state, 'live');
  assert.equal(v.hostPill, 'On this PC');
  assert.equal(v.updated, 'Updated 1s ago');
  assert.equal(v.cpu.value, '12.3%'); assert.equal(v.cpu.detail, 'Whole PC: 34%');
  assert.equal(v.memory.value, '3.1 GiB'); assert.equal(v.memory.detail, 'of 6 GiB allowed');
  assert.equal(v.pc.value, '14.2 / 32 GiB');
  assert.equal(v.uptime.value, '1h 2m', 'uptime counts on from the reading (3725 s + 1 s)');
  assert.equal(v.tick.status, 'healthy'); assert.equal(v.tick.detail, '19.5 TPS · 31.2 ms/tick');
  assert.equal(v.players, '3 / 20');
  // Missing numbers are "Unavailable" (muted), never zero.
  const partial = view({ where: 'here', running: true, stats: { ...LIVE, serverCpuPercent: null, cpuPercent: null, serverMemoryMaxMiB: null, tps: null, mspt: null }, ageMs: 0, fetchedAt: now }, now);
  assert.equal(partial.cpu.value, 'Unavailable'); assert.equal(partial.cpu.missing, true);
  assert.equal(partial.cpu.detail, 'Whole PC: measuring…');
  assert.equal(partial.memory.detail, '');
  assert.equal(partial.tick, null);
  const off = view({ where: 'here', running: false, stats: null, ageMs: 0, fetchedAt: now }, now);
  assert.equal(off.state, 'offline'); assert.equal(off.cpu.value, 'Unavailable'); assert.equal(off.updated, 'Not running');
  // Redesign 7/7: a world that is starting or stopping is not "Not running" next to a Starting… button.
  assert.equal(view({ where: 'here', running: false, phase: 'starting', stats: null, ageMs: 0, fetchedAt: now }, now).updated, 'Starting…');
  assert.equal(view({ where: 'here', running: false, phase: 'stopping', stats: null, ageMs: 0, fetchedAt: now }, now).updated, 'Stopping…');
});

test('view: another PC — labelled with who hosts; greyed out and “waiting for Bob’s PC” once a reading is over 5 s old', () => {
  const { view, STALE_MS } = pure();
  assert.equal(STALE_MS, 5000);
  const now = 1_700_000_000_000;
  const live = view({ where: 'remote', holderName: 'Bob', running: true, stats: LIVE, ageMs: 800, fetchedAt: now - 1200 }, now);
  assert.equal(live.state, 'live'); assert.equal(live.hostPill, 'On Bob’s PC'); assert.equal(live.updated, 'Updated 2s ago');
  assert.match(live.help, /Bob’s PC/);
  assert.equal(live.cpu.value, '12.3%', 'the SERVER’s share, not Bob’s whole-PC 34 %');
  assert.equal(live.cpu.detail, 'Whole PC: 34%');
  const stale = view({ where: 'remote', holderName: 'Bob', running: true, stats: LIVE, ageMs: 4000, fetchedAt: now - 2000 }, now);
  assert.equal(stale.state, 'stale');
  assert.equal(stale.updated, 'Waiting for Bob’s PC… (last update 6s ago)');
  assert.equal(stale.uptime.value, '1h 2m', 'a stale uptime is not counted on');
  const first = view({ where: 'remote', holderName: 'Bob', running: true, stats: null, ageMs: null, fetchedAt: now }, now);
  assert.equal(first.state, 'waiting'); assert.equal(first.updated, 'Waiting for Bob’s PC…');
  // Redesign 4/7: before the first reading nothing has failed yet, so a cell says "Measuring…" (muted), not "Unavailable".
  assert.equal(first.cpu.value, 'Measuring…'); assert.equal(first.cpu.missing, true);
  // An older host shares only the original seven numbers: the server's own CPU and TPS are unknown, not borrowed from the PC total.
  const older = view({ where: 'remote', holderName: 'Bob', running: true, stats: { ...LIVE, serverCpuPercent: null, serverMemoryMaxMiB: null, tps: null, mspt: null }, ageMs: 0, fetchedAt: now }, now);
  assert.equal(older.cpu.value, 'Unavailable'); assert.equal(older.cpu.detail, 'Whole PC: 34%');
  assert.equal(older.tick, null);
  assert.equal(view({ where: 'remote', holderName: 'Bob', running: true, stats: { ...LIVE, tps: 12, mspt: 83 }, ageMs: 0, fetchedAt: now }, now).tick.status, 'overloaded');
  assert.equal(view({ where: 'remote', holderName: 'Bob', running: true, stats: { ...LIVE, tps: 17, mspt: 58 }, ageMs: 0, fetchedAt: now }, now).tick.status, 'lagging');
});

test('history: a rolling three-minute window per server and host that survives re-renders', () => {
  const { History, HISTORY_MS } = pure();
  assert.equal(HISTORY_MS, 180000);
  const history = new History();
  const t0 = 1_700_000_000_000;
  for (let i = 0; i < 240; i++) history.add('w:here', t0 + i * 1000, { cpu: i, memory: 1000 + i });
  history.add('w:here', t0 + 239 * 1000, { cpu: 999, memory: 1 });
  const points = history.points('w:here', 'cpu', t0 + 239 * 1000);
  assert.equal(points.length, 181, 'three minutes of one-second samples; a repeated reading is not added twice');
  assert.equal(points[0].v, 59); assert.equal(points.at(-1).v, 239);
  assert.deepEqual(history.points('w:bob', 'cpu', t0), [], 'each host has its own line');
  assert.equal(history.points('w:here', 'cpu', t0 + 1000 * 1000).length, 0, 'old points age out');
});

// ---------- real renderer in headless Chromium ----------
let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });
const progress = () => ({ version: 1, step: 'server', dismissed: true, completed: false, skipped: [], draft: { name: 'My server', loader: 'vanilla', gameVersion: '', memoryMiB: 2048 }, error: null });
function appState({ local }) {
  const group = { fingerprint: RELAY, parkOnStop: false };
  const server = local
    ? { id: SOLO_ID, name: 'Solo world', state: 'running', serverDir: '/fixture/solo', storeDir: '/fixture/store', snapshotId: 's1', ownership: { state: 'hosting', owner: ME }, ownerName: 'This PC', group: null, playerPort: 25565,
      profile: { executable: '/fixture/java', args: ['-Xmx6G', '-jar', 'server.jar', 'nogui'] }, mods: { server: [], client: [] } }
    : { id: GROUP_ID, name: 'Friends SMP', state: 'offline', serverDir: '/fixture/shared', storeDir: '/fixture/store', snapshotId: 's1', ownership: { state: 'transferred', owner: RELAY }, ownerName: 'Shared world', group, playerPort: 25565,
      profile: { executable: '/fixture/java', args: ['-jar', 'server.jar', 'nogui'] }, mods: { server: [], client: [] } };
  return {
    version: 'test', deviceId: ME, server,
    servers: [
      { id: GROUP_ID, name: 'Friends SMP', active: !local, state: 'offline', ownerName: 'Shared world', configured: true, group },
      { id: SOLO_ID, name: 'Solo world', active: local, state: local ? 'running' : 'offline', ownerName: 'This PC', configured: true, group: null },
    ],
    peers: [{ name: 'Shared world', fingerprint: RELAY, host: '127.0.0.1', port: 1 }], logs: [], settings: {}, relay: { fingerprint: RELAY, name: 'Shared world', parkOnStop: false },
    onboarding: progress(), gateway: { enabled: false, localPort: 25565, state: 'off', detail: '' },
  };
}
async function openApp(t, { local, viewport = { width: 1240, height: 860 } }) {
  const page = await browser.newPage({ viewport });
  t.after(async () => {
    if (!page.isClosed() && process.env.TMPDIR) await page.screenshot({ path: process.env.TMPDIR + '/seedhost-perf-' + t.name.replace(/[^a-z0-9]+/gi, '-').slice(0, 60) + '.png' });
    await page.close();
  });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, [], 'no renderer exceptions'));
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(({ state, BOB, LIVE, local }) => {
    const serverId = state.server.id;
    window.fixture = { state, calls: [], live: { ...LIVE },
      overview: local ? [] : [{ serverId, hosting: true, holder: BOB, holderName: 'Bob', holderIsThisPc: false, error: null }],
      stats: { serverId, hosting: true, holder: BOB, holderName: 'Bob', holderIsThisPc: false, hostingForMs: 1500000, endpoint: null, stats: { ...LIVE }, statsAgeMs: 400 } };
    window.seedhost = { call: async (method, payload) => {
      const f = window.fixture; f.calls.push({ method, payload, at: Date.now() });
      if (method === 'getState') return f.state;
      if (method === 'groupHostingOverview') return f.overview;
      if (method === 'groupHostStats') return { ...f.stats, serverId: payload.id };
      if (method === 'getServerPerformance') return { serverId: payload.id, state: 'running', pid: 4242, processCount: 1, cores: 8, sampledAt: Date.now(), error: null, stats: { ...f.live },
        tickHealth: { status: 'healthy', tps1m: f.live.tps, tps5m: null, tps15m: null, mspt: f.live.mspt, overloadCount5m: 0, lastOverloadMs: null, lastOverloadAt: null, sampledAt: Date.now() } };
      if (method === 'getServerDashboard') return { serverId: payload.id, state: f.state.server.state, performance: { pid: null, cpuPercent: null, memoryMiB: null, uptimeSeconds: null, sampledAt: Date.now(), error: 'Server is not running' },
        players: { online: null, max: null, sample: [], error: null }, playerLists: { whitelist: [], ops: [], banned: [] }, tickHealth: { status: 'offline', tps1m: null, mspt: null, overloadCount5m: 0, sampledAt: null },
        hostingPrefs: { autoStart: false, autoRestartOnCrash: true, backupRetentionCount: 1, protectManualBackups: false, backupMirrorDir: null, pinnedSnapshots: [], manualSnapshots: [] },
        crashAutoRestart: { paused: false, recentAttempts: 0, maxAttempts: 3, pendingAt: null }, lastCrash: null, settings: {}, settingsError: null, schedules: [], scheduleError: null, logs: [] };
      if (method === 'groupRecoveryStatus') throw new Error('Relay refused: Only the exact current holder can inspect recovery status');
      if (method === 'listSnapshots' || method === 'accountRequests' || method === 'accountFriends' || method === 'accountFriendRequests') return [];
      return undefined;
    } };
  }, { state: appState({ local }), BOB, LIVE, local });
  await page.goto('file://' + fileURLToPath(new URL('../apps/desktop/index.html', import.meta.url)));
  await page.waitForFunction(() => document.querySelector('#activity-message').textContent.startsWith('Ready'));
  await page.locator(`#server-list .server-row[data-server-id="${local ? SOLO_ID : GROUP_ID}"]`).click();
  await page.locator('#operate-tab').click();
  return page;
}
const calls = (page, method) => page.evaluate(m => window.fixture.calls.filter(c => c.method === m).map(c => c.at), method);
const text = (page, selector) => page.locator(selector).textContent();

test('this PC: about one reading a second while Overview is open; same numbers and labels; none when hidden or on another tab', async t => {
  const page = await openApp(t, { local: true });
  await page.locator('#performance-cpu').filter({ hasText: '12.3%' }).waitFor({ timeout: 8000 });
  assert.equal(await text(page, '#performance-host'), 'On this PC');
  assert.equal(await text(page, '#performance-cpu-detail'), 'Whole PC: 34%');
  assert.equal(await text(page, '#performance-memory'), '3.1 GiB');
  assert.equal(await text(page, '#performance-memory-detail'), 'of 6 GiB allowed');
  assert.equal(await text(page, '#performance-pc'), '14.2 / 32 GiB');
  assert.match(await text(page, '#performance-updated'), /^Updated \ds ago$/);
  assert.match(await text(page, '#tick-health-detail'), /19\.5 TPS · 31\.2 ms\/tick/);
  await page.waitForTimeout(3200);
  const times = await calls(page, 'getServerPerformance');
  assert.ok(times.length >= 3, `${times.length} readings in ~3 s`);
  const gap = times.at(-1) - times.at(-2);
  assert.ok(gap >= 700 && gap <= 1600, `refresh gap ${gap} ms`);
  // The chart keeps its line across re-renders (a fresh dashboard read does not reset it).
  const before = await page.evaluate(() => document.querySelector('#performance-cpu-spark .metric-spark-line').getAttribute('points').split(' ').length);
  assert.ok(before >= 3, `${before} points`);
  await page.locator('#dashboard-refresh').click();
  await page.waitForTimeout(300);
  assert.ok(await page.evaluate(() => document.querySelector('#performance-cpu-spark .metric-spark-line').getAttribute('points').split(' ').length) >= before);
  // Another tab: no sampling.
  await page.locator('#console-tab').click();
  await page.waitForTimeout(400);
  const away = (await calls(page, 'getServerPerformance')).length;
  await page.waitForTimeout(2500);
  assert.equal((await calls(page, 'getServerPerformance')).length, away, 'no sampling away from Overview');
  // Minimised / in the tray (the window is hidden): no sampling either.
  await page.locator('#operate-tab').click();
  await page.waitForTimeout(1200);
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(400);
  const hidden = (await calls(page, 'getServerPerformance')).length;
  await page.waitForTimeout(2500);
  assert.equal((await calls(page, 'getServerPerformance')).length, hidden, 'no sampling while the window is hidden');
});

test('another PC: the Performance tab shows Bob’s numbers, labelled as his, with TPS and players; stale is greyed and says so', async t => {
  const page = await openApp(t, { local: false });
  await page.locator('#performance-cpu').filter({ hasText: '12.3%' }).waitFor({ timeout: 8000 });
  assert.equal(await text(page, '#performance-host'), 'On Bob’s PC');
  assert.match(await text(page, '#performance-help'), /Bob’s PC/);
  assert.equal(await text(page, '#performance-cpu-detail'), 'Whole PC: 34%');
  assert.equal(await text(page, '#performance-memory-detail'), 'of 6 GiB allowed');
  assert.equal(await text(page, '#performance-pc'), '14.2 / 32 GiB');
  assert.match(await text(page, '#tick-health-detail'), /19\.5 TPS · 31\.2 ms\/tick/);
  assert.equal(await text(page, '#tick-health-badge'), 'Healthy');
  assert.equal(await text(page, '#overview-players'), '3 / 20');
  assert.equal((await calls(page, 'getServerPerformance')).length, 0, 'never this PC’s own (idle) numbers');
  // The host is asked about once a second while the server page is open.
  await page.waitForTimeout(3200);
  const times = await calls(page, 'groupHostStats');
  const gap = times.at(-1) - times.at(-2);
  assert.ok(gap >= 700 && gap <= 1800, `refresh gap ${gap} ms`);
  assert.equal(await page.locator('#performance-card').getAttribute('data-state'), 'live');
  // History continues while another tab of this server is open.
  const before = await page.evaluate(() => document.querySelector('#performance-cpu-spark .metric-spark-line').getAttribute('points').split(' ').filter(Boolean).length);
  await page.locator('#console-tab').click();
  await page.waitForTimeout(2500);
  await page.locator('#operate-tab').click();
  await page.waitForTimeout(200);
  const afterSwitch = await page.evaluate(() => document.querySelector('#performance-cpu-spark .metric-spark-line').getAttribute('points').split(' ').filter(Boolean).length);
  assert.ok(afterSwitch >= before + 2, `history kept growing on another tab: ${before} → ${afterSwitch}`);
  // Bob's PC stops sending fresh numbers.
  await page.evaluate(() => { window.fixture.stats = { ...window.fixture.stats, statsAgeMs: 9000 }; });
  await page.locator('#performance-updated').filter({ hasText: /^Waiting for Bob’s PC… \(last update \d+s ago\)$/ }).waitFor({ timeout: 8000 });
  assert.equal(await page.locator('#performance-card').getAttribute('data-state'), 'stale');
  assert.ok(Number(await page.evaluate(() => getComputedStyle(document.querySelector('#performance-cpu')).opacity)) < 0.8, 'stale numbers are greyed out');
  // Bob stops hosting: his numbers do not linger.
  await page.evaluate(() => { const f = window.fixture; f.overview = [{ ...f.overview[0], hosting: false, holder: null, holderName: null }];
    f.stats = { ...f.stats, hosting: null, holder: null, holderName: null, hostingForMs: null, stats: null, statsAgeMs: null }; });
  await page.locator('#performance-cpu').filter({ hasText: 'Unavailable' }).waitFor({ timeout: 8000 });
  assert.equal(await text(page, '#performance-host'), 'On this PC');
  assert.equal(await text(page, '#performance-updated'), 'Not running');
});

test('at 1000×700 every Performance value is readable in full', async t => {
  const page = await openApp(t, { local: false, viewport: { width: 1000, height: 700 } });
  await page.evaluate(() => { window.fixture.stats = { ...window.fixture.stats, stats: { ...window.fixture.stats.stats, memoryUsedMiB: 120000, memoryTotalMiB: 131072, serverMemoryMiB: 30000, serverMemoryMaxMiB: 32768, uptimeSeconds: 200000 } }; });
  await page.locator('#performance-pc').filter({ hasText: '117.2 / 128 GiB' }).waitFor({ timeout: 8000 });
  const cells = await page.evaluate(() => [...document.querySelectorAll('#performance-card .metric dd, #performance-card .metric-detail, #performance-host, #performance-updated')].map(n => ({ id: n.id, text: n.textContent, cut: n.scrollWidth > n.clientWidth + 1, right: n.getBoundingClientRect().right <= innerWidth })));
  for (const cell of cells) assert.deepEqual({ id: cell.id, cut: cell.cut, right: cell.right }, { id: cell.id, cut: false, right: true }, `${cell.id} "${cell.text}" must be readable in full`);
});
