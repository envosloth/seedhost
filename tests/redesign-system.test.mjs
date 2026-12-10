import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

// Redesign 6/7: setup step 2, Sharing → Addresses (Bedrock row), App settings (Advanced category), updates (one
// sidebar cue, progress bar), toasts with a tone icon. Headed Electron + REAL renderer through the TEST-ONLY fixture
// bridge; no backend, network, playit or Minecraft.
let app, page, root;
const errors = [];
before(async () => {
  const scratch = process.env.TMPDIR || (process.platform === 'win32' && path.join(process.env.LOCALAPPDATA, 'hermes/cache/scratch'));
  if (!scratch) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-redesign-system-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } });
async function reset(mutate) {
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
const OVER_LIMIT = 'playit turned off this PC’s new playit agent because your playit.gg account has more agents than its plan allows. Delete old agents you no longer use at playit.gg/account/agents, then turn the public address on again. Your approval is kept, so you won’t need to approve again.';
const LATEST = { version: '0.9.0-alpha', tag: 'v0.9.0-alpha', notes: 'Friends tab redesign.', publishedAt: '2026-12-07T00:00:00Z' };

test('setup step 2: too many playit agents is named, with the agents page one click away', async () => {
  await reset(f => { f.playitAgent = { approved: false, state: 'error', detail: OVER_LIMIT, approveUrl: null }; });
  await click('#nav-setup'); await click('[data-setup-step="address"]');
  await page.waitForFunction(() => document.querySelector('#setup-address-card').dataset.state === 'error');
  assert.equal(await page.locator('#setup-address-title').textContent(), 'Your playit.gg account has too many agents');
  assert.doesNotMatch(await page.locator('#setup-address-detail').textContent(), /Press the button/);
  assert.equal(await page.locator('#setup-address-agents').isVisible(), true);
  await click('#setup-address-agents');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'openSetupLink'));
  assert.deepEqual((await calls('openSetupLink')).at(-1).payload, { page: 'playit-agents' });
  // Redesign 7/7: while the app is busy every step 2 button waits, the agents link included.
  const busy = value => page.evaluate(v => { const s = window.dashboardFixture.read().state; s.busy = v; window.dashboardFixture.set({ state: s }); document.dispatchEvent(new Event('visibilitychange')); }, value);
  await busy('createSnapshot');
  await page.waitForFunction(() => document.querySelector('#setup-address-connect').disabled);
  assert.equal(await page.locator('#setup-address-agents').isDisabled(), true, 'the agents link waits while the app is busy');
  await busy(null);
  await page.waitForFunction(() => !document.querySelector('#setup-address-connect').disabled);
  assert.equal(await page.locator('#setup-address-agents').isDisabled(), false);
  // Any other failure keeps a plain title and no agents link.
  await page.evaluate(() => window.dashboardFixture.set({ playitAgent: { approved: false, state: 'error', detail: 'playit.gg could not be reached.', approveUrl: null } }));
  await page.waitForFunction(() => document.querySelector('#setup-address-title').textContent === 'Couldn’t connect playit.gg', undefined, { timeout: 6000 });
  assert.equal(await page.locator('#setup-address-agents').isVisible(), false);
  assert.deepEqual(errors, []);
});

test('Sharing → Addresses explains itself plainly and shows the Bedrock address and port to copy', async () => {
  await reset(f => { f.state.server.bedrock = { supported: true, enabled: true, public: { address: 'mossy-bedrock.joinmc.link', port: 19132 } }; });
  await openWorld(); await click('#sharing-tab'); await click('#tunnels-tab');
  assert.doesNotMatch(await page.locator('#tunnels-scope').textContent(), /Playit address|multi-host|gateway|reachability|handoff/i);
  const row = page.locator('#addresses-bedrock');
  assert.equal(await row.isVisible(), true);
  assert.match(await row.textContent(), /mossy-bedrock\.joinmc\.link/);
  assert.match(await row.textContent(), /19132/);
  assert.doesNotMatch(await row.textContent(), /BEDROCK ADDRESS/, 'labels are sentence case');
  for (const sel of ['#addresses-bedrock .bedrock-address', '#addresses-bedrock .bedrock-port']) assert.equal(await page.locator(sel).evaluate(n => n.scrollWidth <= n.clientWidth + 1), true, sel + ' is not cut');
  await click('#addresses-bedrock-copy');
  await page.waitForFunction(async () => (await window.dashboardFixture.clipboardText()) === 'mossy-bedrock.joinmc.link'); // Bedrock asks for the address and the port separately
  // Off: say where the switch is, and go there.
  await reset(f => { f.state.server.bedrock = { supported: true, enabled: false }; });
  await openWorld(); await click('#sharing-tab'); await click('#tunnels-tab');
  assert.match(await page.locator('#addresses-bedrock').textContent(), /Off/);
  await click('#addresses-bedrock-open');
  await page.waitForFunction(() => !document.querySelector('#server-settings-panel').hidden);
  assert.deepEqual(errors, []);
});

test('App settings: direct PC-to-PC transfers live in their own Advanced category; no “Optional” eyebrow', async () => {
  await reset();
  await click('#settings-tab');
  assert.equal(await page.locator('#settings-panel .eyebrow').count(), 0);
  assert.doesNotMatch(await page.locator('#settings-panel .page-lead').textContent(), /Network/);
  assert.equal(await page.locator('#advanced-peers').isVisible(), false, 'not under Appearance any more');
  await click('#settings-cat-advanced');
  assert.equal(await page.locator('#settings-advanced #advanced-peers').isVisible(), true);
  // Redesign 7/7: the collapsed summary says what the section is for in plain words, not "Fingerprints".
  assert.doesNotMatch(await page.locator('#advanced-peers > summary').textContent(), /fingerprint|peer|listener/i);
  assert.equal(await page.locator('#settings-appearance').isVisible(), false);
  // Arrow keys still move along the category row.
  await page.locator('#settings-cat-advanced').focus(); await page.keyboard.press('Home');
  assert.equal(await page.locator('#settings-appearance').isVisible(), true);
  assert.deepEqual(errors, []);
});

test('updates: one sidebar cue (the pill), no extra toast, a progress bar while downloading', async () => {
  await reset();
  await page.evaluate(u => window.dashboardFixture.set({ updateState: { current: '0.8.2-alpha', packaged: true, checkedAt: '2026-12-07T00:00:00Z', latest: u, upToDate: false } }), LATEST);
  await page.waitForFunction(() => !document.querySelector('#update-banner').hidden, undefined, { timeout: 7500 });
  assert.equal(await page.locator('#sidebar-update-pill').isVisible(), true);
  assert.equal(await page.locator('#nav-update-badge').isVisible(), false, 'the pill is the sidebar’s one update cue');
  assert.equal(await page.locator('#toast-stack .toast').filter({ hasText: /update/i }).count(), 0, 'the banner already says it');
  // With the sidebar collapsed the pill is hidden, so the App settings icon carries the cue.
  await page.keyboard.press('Control+\\');
  await page.waitForFunction(() => document.body.classList.contains('sidebar-collapsed'));
  assert.equal(await page.locator('#nav-update-badge').isVisible(), true);
  await page.keyboard.press('Control+\\');
  // Downloading: the banner and the Updates card show how far it got.
  await page.evaluate(u => window.dashboardFixture.set({ updateState: { current: '0.8.2-alpha', packaged: true, latest: u, upToDate: false, downloading: { received: 25 * 1048576, total: 100 * 1048576 } } }), LATEST);
  await click('#sidebar-update-pill');
  await page.waitForFunction(() => document.querySelector('#update-banner').dataset.state === 'downloading');
  for (const id of ['update-banner-progress', 'update-progress']) {
    assert.equal(await page.locator('#' + id).isVisible(), true, id);
    assert.equal(await page.locator('#' + id).evaluate(n => n.style.getPropertyValue('--value')), '25%', id);
  }
  assert.deepEqual(errors, []);
});

test('toasts carry an icon for their tone and keep their text', async () => {
  await reset();
  await page.evaluate(() => { window.seedToast('Saved', 'success'); window.seedToast('Couldn’t save', 'error'); window.seedToast('Heads up', 'info'); window.seedToast('Removed a mod', 'info', 6000, null, { label: 'Undo', run: () => {} }); });
  const icons = await page.locator('#toast-stack .toast').evaluateAll(nodes => nodes.map(n => [n.textContent.trim(), n.querySelector('.toast-icon use')?.getAttribute('href') ?? null]));
  assert.deepEqual(icons, [['Saved', '#i-check'], ['Couldn’t save', '#i-alert'], ['Heads up', '#i-info'], ['Removed a modUndo', '#i-info']]);
  assert.deepEqual(errors, []);
});

// Redesign 7/7: the incoming hand-off offer is a notice under the title bar (never above the window buttons) and speaks
// plainly: no "world revision" or "authorize".
test('an incoming hand-off sits under the title bar and explains itself plainly', async () => {
  await reset(f => { f.state.incomingHandoff = { id: 'offer-1', source: 'Bob’s PC', snapshotId: 'bravo-backup', expiresAt: Date.now() + 110_000 }; });
  await page.waitForFunction(() => !document.querySelector('#incoming-handoff').hidden);
  const box = await page.evaluate(() => ({ bar: document.querySelector('.topbar').getBoundingClientRect().bottom, offer: document.querySelector('#incoming-handoff').getBoundingClientRect().top }));
  assert.ok(box.offer >= box.bar, 'the offer starts below the title bar: ' + JSON.stringify(box));
  const text = await page.locator('#incoming-handoff').textContent();
  assert.match(text, /Bob’s PC/);
  assert.doesNotMatch(text, /revision|authorize/i);
  assert.deepEqual(errors, []);
});

// Redesign 7/7: an empty answer for the Minecraft version list says what to do, never a raw JavaScript error.
test('setup: a missing version list reads as a plain, actionable error', async () => {
  await reset(f => { f.state.servers = []; f.state.server = null; f.responses = { listServerVersions: { value: null }, discoverJava: { value: [] } }; });
  await click('#nav-setup');
  await page.waitForFunction(() => document.querySelector('#setup-error')?.textContent.trim().length > 0, null, { timeout: 6000 });
  const text = await page.locator('#setup-error').textContent();
  assert.doesNotMatch(text, /destructure|undefined|Invalid release list/);
  assert.match(text, /Couldn’t load Minecraft versions.*internet connection/);
});
