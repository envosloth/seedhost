import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

// Redesign 3/7: Home (worlds, empty state, in-app delete confirmation), the world header (status model, kind line,
// Start again after a crash, hosted elsewhere) and Overview (join address copy field, crash card, result toasts).
// Headed Electron + REAL renderer through the TEST-ONLY fixture bridge; no backend, network or Minecraft.
let app, page, root;
const errors = [];
before(async () => {
  const scratch = process.env.TMPDIR || process.env.TEMP || process.env.TMP;
  if (!scratch) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-redesign-home-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } });
async function reset(mutate) {
  // A reload re-runs the fixture preload (which resets it), so a scenario is applied after the reload and read in.
  await page.bringToFront(); await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  if (mutate) { const f = await fixture(); mutate(f); await set(f); }
}
async function click(selector) { await page.bringToFront(); await page.locator(selector).click(); }
const fixture = () => page.evaluate(() => window.dashboardFixture.read());
const settle = () => page.waitForFunction(() => document.querySelector('#activity-message').textContent === 'Ready');
async function set(value) { await page.evaluate(v => window.dashboardFixture.set(v), value); await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await settle(); }
const calls = method => page.evaluate(m => window.dashboardFixture.read().calls.filter(c => c.method === m), method);
const openWorld = async (id = 'alpha') => { await click(`#server-list [data-action="open"][data-id="${id}"]`); await page.waitForFunction(() => document.body.classList.contains('in-workspace')); };
const colour = (selector, prop = 'color') => page.locator(selector).first().evaluate((n, p) => getComputedStyle(n)[p], prop);
const token = name => page.evaluate(n => { const probe = document.createElement('span'); probe.style.color = `var(${n})`; document.body.append(probe); const c = getComputedStyle(probe).color; probe.remove(); return c; }, name);
const toasts = () => page.locator('#toast-stack .toast').allTextContents();
const empty = f => { f.state.servers = []; f.state.server = null; f.serverMap = {}; };
const BOB = 'b'.repeat(64), PIN = 'c'.repeat(64);
function hostedByBob(f) {
  f.state.relay = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true };
  f.state.server.group = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true, endpoint: { host: '192.168.1.5', port: 8443 } };
  f.state.server.ownership = { state: 'transferred', owner: PIN };
  f.state.servers[0].group = { fingerprint: PIN, parkOnStop: true }; f.state.servers[0].publicJoinAddress = null;
  f.responses = { groupRecoveryStatus: { value: { serverId: 'alpha', groupFingerprint: PIN, admission: null, remote: null } },
    groupHostingOverview: { value: [{ serverId: 'alpha', hosting: true, holder: BOB, holderName: 'Bob', holderIsThisPc: false }] },
    groupHostStats: { value: { serverId: 'alpha', hosting: true, holder: BOB, holderName: 'Bob', holderIsThisPc: false, hostingForMs: 65 * 60_000, endpoint: { address: 'friends-smp.joinmc.link' }, statsAgeMs: 500,
      stats: { cpuPercent: 23.4, memoryUsedMiB: 9011, memoryTotalMiB: 16_000, serverMemoryMiB: 3020, playersOnline: 3, playersMax: 20, uptimeSeconds: 3700 } } } };
}

test('first run: one clear welcome with sentence-case actions, no empty list label, no always-on step', async () => {
  await reset(empty);
  assert.equal(await page.locator('#server-empty').isVisible(), true);
  assert.equal((await page.locator('#create-server-empty').textContent()).trim(), 'Create a server');
  assert.equal(await page.locator('#server-library-title').isVisible(), false, 'no "Your worlds" heading over nothing');
  assert.equal(await page.locator('#home-concurrency').isVisible(), false, 'the one-at-a-time rule only matters with two or more worlds');
  const steps = await page.locator('#getting-started li').allTextContents();
  assert.equal(steps.length, 4);
  assert.doesNotMatch(steps.join(' '), /always-on/i, 'the checklist no longer advertises the old always-on PC');
  assert.match(steps[3], /public address/i);
  assert.deepEqual(errors, []);
});

test('world cards: plain labels, a muted missing address, no "unknown" owner, and the rule shown once with two worlds', async () => {
  await reset();
  assert.equal(await page.locator('#server-library-title').isVisible(), true);
  assert.match(await page.locator('#server-library-title').textContent(), /Your worlds/);
  assert.equal(await page.locator('#home-concurrency').isVisible(), true);
  const alpha = page.locator('#server-list [data-address-for="alpha"]');
  assert.match(await alpha.textContent(), /Join address/);
  assert.doesNotMatch(await alpha.textContent(), /PLAYIT ADDRESS/);
  const bravo = page.locator('#server-list [data-address-for="bravo"]');
  assert.match(await bravo.textContent(), /No public address yet/);
  assert.equal(await colour('#server-list [data-address-for="bravo"] .server-address-missing'), await token('--c-text-3'), 'a missing value is muted, never accent');
  const meta = await page.locator('#server-list .server-row[data-server-id="bravo"] .server-card-meta').textContent();
  assert.doesNotMatch(meta, /unknown/i, 'no "Hosted by unknown"');
  // Every card says its state with the shared status model (seed = stopped).
  assert.equal(await page.locator('#server-list .server-row[data-server-id="alpha"] .hosting-indicator [data-state="seed"]').count(), 1);
  assert.match(await page.locator('#server-list .server-row[data-server-id="alpha"] .server-card-meta').textContent(), /Stored on this PC/);
});

test('Delete… asks in the app first, says what is removed and what is kept, and Cancel changes nothing', async () => {
  await reset();
  const row = '#server-list .server-row[data-server-id="bravo"]';
  await click(`${row} button[data-action="delete"]`);
  const confirm = page.locator(`${row} .delete-confirm`);
  await confirm.waitFor({ state: 'visible' });
  const text = await confirm.textContent();
  assert.match(text, /Delete Sky Islands/);
  assert.match(text, /backups/i); assert.match(text, /cannot be undone/i); assert.match(text, /other worlds/i);
  assert.equal((await calls('deleteServer')).length, 0, 'nothing is deleted by the first click');
  assert.equal(await page.locator(`${row} .delete-confirm-cancel`).evaluate(n => n === document.activeElement), true, 'Cancel is focused first');
  await click(`${row} .delete-confirm-cancel`);
  await confirm.waitFor({ state: 'hidden' });
  assert.equal(await page.locator(`${row} button[data-action="delete"]`).evaluate(n => n === document.activeElement), true, 'focus returns to Delete…');
  // Esc also cancels.
  await click(`${row} button[data-action="delete"]`); await confirm.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape'); await confirm.waitFor({ state: 'hidden' });
  // The confirm button deletes this world only.
  await click(`${row} button[data-action="delete"]`);
  await click(`${row} .delete-confirm-go`);
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'deleteServer'));
  assert.deepEqual((await calls('deleteServer')).map(c => c.payload), [{ id: 'bravo' }]);
});

test('world header: kind line in sentence case, a status dot per state, and the trust notice lives with the launch settings', async () => {
  await reset();
  await openWorld();
  const kind = (await page.locator('#server-heading').textContent()).trim();
  assert.doesNotMatch(kind, /JAVA SERVER/);
  assert.match(kind, /^Java server · Fabric 1\.21\.1$/);
  assert.equal(await colour('#server-heading', 'textTransform'), 'none');
  assert.equal(await page.locator('#server-status .status-dot').getAttribute('data-state'), 'seed');
  assert.equal(await page.locator('#server-workspace-header #server-start-trust').count(), 0, 'no permanent warning under every header');
  assert.equal(await page.locator('#profile-details #server-start-trust').count(), 1, 'it sits with the Java launch settings it is about');
  for (const [state, dot] of [['starting', 'sprout'], ['running', 'leaf'], ['stopping', 'sprout'], ['failed', 'failed']]) {
    const f = await fixture(); f.state.server.state = state; f.state.server.processAlive = state !== 'failed'; f.state.servers[0].state = state;
    await set({ state: f.state });
    assert.equal(await page.locator('#server-status .status-dot').getAttribute('data-state'), dot, state);
  }
});

test('after a crash the header offers Start again (not Stop), and the crash card has the same next step', async () => {
  await reset(f => {
    f.state.server.state = 'failed'; f.state.server.processAlive = false; f.state.servers[0].state = 'failed';
    f.dashboard.alpha.lastCrash = { at: Date.now() - 60_000, category: 'mod-conflict', headline: 'A mod failed to load', suggestion: 'Remove or update the suspected mod, then start again.', suspectedMods: ['bad.jar'], filename: 'crash.txt' };
  });
  await openWorld();
  assert.equal(await page.locator('#power-switch').getAttribute('data-mode'), 'start');
  assert.equal(await page.locator('#start-server').isVisible(), true);
  assert.equal((await page.locator('#start-server .power-label').textContent()).trim(), 'Start again');
  await page.locator('#crash-diagnosis-card').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#crash-start-again').isVisible(), true);
  await click('#crash-start-again');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'startServer'));
  // One filled (primary) button per view: the header's Start again; the card's copy is a secondary button.
  assert.equal(await page.locator('#crash-start-again').evaluate(n => n.classList.contains('button-primary')), false);
});

test('hosted on another PC: no floating disabled Start, and Overview shows the address friends use right now', async () => {
  await reset(hostedByBob);
  // Home: the card says who hosts and where the address is, instead of a bare "no address".
  await page.locator('#server-list [data-address-for="alpha"]').filter({ hasText: /Bob is hosting; open the world to see the address/ }).waitFor({ timeout: 8000 });
  await openWorld();
  await page.locator('#server-status').filter({ hasText: 'Hosted by Bob' }).waitFor({ timeout: 8000 });
  await page.locator('#power-switch[data-mode="elsewhere"]').waitFor({ state: 'attached', timeout: 8000 });
  assert.equal(await page.locator('#start-server').isVisible(), false, 'Start is not offered while Bob hosts');
  await page.locator('#header-address-value').filter({ hasText: 'friends-smp.joinmc.link' }).waitFor({ timeout: 8000 });
  assert.doesNotMatch(await page.locator('#header-address-value').textContent(), /No public address/);
  // One set of numbers per screen: on Overview the Performance card has the host's numbers, so the strip shows only
  // who, since when and the address; on the other tabs it keeps its quick stats.
  await page.locator('#hosted-elsewhere').waitFor({ state: 'visible', timeout: 8000 });
  assert.equal(await page.locator('#hosted-elsewhere-stats').isVisible(), false);
  await click('#console-tab');
  await page.locator('#hosted-elsewhere-stats').waitFor({ state: 'visible', timeout: 8000 });
});

test('Overview: the header address bubble copies in full, Overview shows version & backup tiles, and missing values are muted', async () => {
  await reset(f => { delete f.dashboard.alpha.settings['server-port']; });
  await openWorld();
  const address = page.locator('#header-address-value');
  assert.equal(await address.textContent(), 'mossy-hollow.playit.gg:25565');
  assert.equal(await address.evaluate(n => n.scrollWidth <= n.clientWidth + 1), true, 'the address is never cut by an ellipsis');
  assert.equal(await colour('#overview-version-label', 'textTransform'), 'none', 'labels are sentence case, not tracked caps');
  await click('#header-address-bubble');
  await page.waitForFunction(async () => (await window.dashboardFixture.clipboardText()) === 'mossy-hollow.playit.gg:25565');
  await page.locator('#toast-stack .toast').filter({ hasText: /copied/i }).waitFor();
  // No port recorded: a muted dash, never the accent.
  assert.equal(await colour('#overview-port'), await token('--c-text-3'));
});

test('Start and Stop end with a visible result: a toast when the world is live and when it is saved and stopped', async () => {
  await reset();
  await openWorld();
  let f = await fixture(); f.state.server.state = 'starting'; f.state.server.processAlive = true; f.state.servers[0].state = 'starting'; await set({ state: f.state });
  f = await fixture(); f.state.server.state = 'running'; f.state.servers[0].state = 'running'; await set({ state: f.state });
  await page.locator('#toast-stack .toast-success').filter({ hasText: /Mossy Hollow is running/ }).waitFor();
  f = await fixture(); f.state.server.state = 'stopping'; f.state.servers[0].state = 'stopping'; await set({ state: f.state });
  f = await fixture(); f.state.server.state = 'offline'; f.state.server.processAlive = false; f.state.servers[0].state = 'offline'; await set({ state: f.state });
  await page.locator('#toast-stack .toast-success').filter({ hasText: /Mossy Hollow stopped/ }).waitFor();
  // A crash is not a success: the crash event has its own error toast (renderer.js), so no "running"/"stopped" here.
  f = await fixture(); f.state.server.state = 'running'; f.state.servers[0].state = 'running'; await set({ state: f.state });
  const before = (await toasts()).length;
  f = await fixture(); f.state.server.state = 'failed'; f.state.servers[0].state = 'failed'; await set({ state: f.state });
  await page.waitForTimeout(300);
  assert.deepEqual((await toasts()).slice(before).filter(t => /is running|stopped/.test(t)), []);
  // A world that is simply found running (the app opened on it, or another read caught up) is not a Start result.
  await reset(g => { g.state.server.state = 'running'; g.state.server.processAlive = true; g.state.servers[0].state = 'running'; });
  await page.waitForTimeout(400);
  assert.deepEqual((await toasts()).filter(t => /is running/.test(t)), []);
});

test('error banner keeps the plain message and adds Copy details', async () => {
  await reset(f => { f.fail = 'selectServer'; });
  await click('#server-list [data-action="open"][data-id="bravo"]');
  await page.locator('#error-banner').waitFor({ state: 'visible' });
  const message = await page.locator('#error-text').textContent();
  assert.match(message, /Couldn’t switch servers/);
  await click('#error-copy');
  // The label says Copied for 2 s; watch for it instead of reading it once later on a busy machine.
  await page.waitForFunction(() => /Copied/.test(document.getElementById('error-copy').textContent));
  await page.waitForFunction(async m => (await window.dashboardFixture.clipboardText()) === m, message);
});

test('journey: create a world → start → stop → open its page → delete (fixture only)', async () => {
  await reset(f => {
    empty(f); f.simulateLifecycle = true; f.state.onboarding = { ...f.state.onboarding, step: 'server', dismissed: true };
    f.responses = { listServerVersions: { value: { latest: '1.21.1', versions: [{ id: '1.21.1' }, { id: '1.20.6' }] } }, discoverJava: { value: [] } };
    const made = { id: 'charlie', name: 'Pine Valley', state: 'offline', ownerName: 'This PC', serverDir: '/fixture/charlie', storeDir: '/fixture/store/charlie', snapshotId: null, ownership: { state: 'owned', owner: f.state.deviceId }, profile: { executable: 'fixture-java', args: ['-jar', 'server.jar'] }, mods: { server: [], client: [] }, modTarget: { loader: 'vanilla', gameVersion: '1.21.1' } };
    f.createdServer = made; f.dashboard.charlie = { ...f.dashboard.alpha, serverId: 'charlie' };
  });
  await click('#create-server-empty');
  await click('#setup-choose-create');
  await page.locator('#setup-create-form').waitFor({ state: 'visible' });
  await page.locator('#setup-name').fill('Pine Valley');
  await page.waitForFunction(() => [...document.querySelectorAll('#setup-version option')].some(o => o.value === '1.21.1'));
  await page.locator('#setup-version').selectOption('1.21.1');
  await click('#setup-create');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'createServer'));
  await page.waitForFunction(() => document.querySelector('#setup-dialog').open);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#setup-dialog').open);
  await click('#home-tab');
  await page.locator('#server-list .server-row[data-server-id="charlie"]').waitFor();
  await openWorld('charlie');
  await click('#start-server');
  await page.locator('#toast-stack .toast-success').filter({ hasText: /Pine Valley is running/ }).waitFor({ timeout: 8000 });
  assert.equal(await page.locator('#server-status .status-dot').getAttribute('data-state'), 'leaf');
  await click('#stop-server');
  await page.locator('#toast-stack .toast-success').filter({ hasText: /Pine Valley stopped/ }).waitFor({ timeout: 8000 });
  await click('#home-tab');
  await openWorld('charlie');
  assert.equal(await page.locator('#server-name').textContent(), 'Pine Valley');
  await click('#home-tab');
  const row = '#server-list .server-row[data-server-id="charlie"]';
  await click(`${row} button[data-action="delete"]`);
  await click(`${row} .delete-confirm-go`);
  await page.locator(row).waitFor({ state: 'detached', timeout: 8000 });
  assert.equal(await page.locator('#server-empty').isVisible(), true, 'back to the welcome once the only world is gone');
  assert.deepEqual(errors, []);
});
