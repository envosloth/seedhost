// Renderer side of the server-defaults lane: the whitelist state on Players (with one click to turn it on), Hardcore
// locking difficulty at Hard in the setup guide and in Settings, and the Tunnels card offering only "Approve a new
// playit agent" when the agent was deleted (never "Fix server port").
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import { renderer, settled } from '../tools/ui-renderer-fixture.mjs';

// ---- Tunnels card: "Fix server port" only for a real port problem ----
async function card(status) {
  const source = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('  let publicStatus ='), source.indexOf('  async function refreshAlwaysOn()'));
  const elements = new Map();
  const get = (id) => { if (!elements.has(id)) elements.set(id, { hidden: false, disabled: false, textContent: '', dataset: {}, handlers: {}, classList: { toggle() {} }, addEventListener(kind, handler) { this.handlers[kind] = handler; }, querySelectorAll: () => [], focus() {} }); return elements.get(id); };
  const ctx = { state: { deviceId: 'm'.repeat(64), relay: null, server: { id: 'a'.repeat(32), playerPort: 25570, state: 'running', group: null, ownership: { state: 'hosting', owner: 'm'.repeat(64) } } },
    bridgeReady: true, isBusy: () => false, $: get, busyLabels: {}, formatEndpoint: (h, p) => `${h}:${p}`,
    setInterval: () => 1, clearInterval() {}, setTimeout() {}, navigator: { clipboard: { writeText: async () => {} } },
    window: { seedhost: { call: async () => status } } };
  vm.createContext(ctx); vm.runInContext(block, ctx); await vm.runInContext('refreshPublicAddress()', ctx);
  return get;
}

test('a deleted playit agent offers only "Approve a new playit agent", never "Fix server port"', async () => {
  // The exact details the app produces for a deleted agent ("playit reports…" used to match /port/).
  for (const detail of ['playit reports the approved agent is missing. Approve a new agent explicitly; existing world bytes and saved routes were not changed.',
    'playit no longer accepts this PC’s agent (InvalidAgentKey): it was deleted or replaced on playit.gg. Approve a new agent. No existing tunnel was changed.']) {
    const get = await card({ state: 'error', address: null, approveUrl: null, readiness: 'agent-failure', repairAction: 'approve-new-agent', detail });
    assert.equal(get('public-go').hidden, false);
    assert.equal(get('public-go').textContent, 'Approve a new playit agent');
    assert.equal(get('public-port-settings').hidden, true, detail);
    assert.equal(get('public-off').hidden, true, 'no other action next to it');
    assert.equal(get('public-approve').hidden, true);
  }
});

test('"Fix server port" still appears when the problem really is the port', async () => {
  for (const status of [
    { state: 'error', address: null, approveUrl: null, readiness: 'route-changed', repairAction: 'review-provider-binding', detail: 'Minecraft port changed. The saved public tunnel was not rebound.' },
    { state: 'error', address: null, approveUrl: null, detail: 'This Minecraft port conflicts with another server or the helper gateway. Set a distinct server-port in Server settings first.' },
  ]) assert.equal((await card(status))('public-port-settings').hidden, false, status.detail);
  assert.equal((await card({ state: 'error', address: null, approveUrl: null, detail: 'playit request failed. The result may be uncertain.' }))('public-port-settings').hidden, true);
});

// ---- Setup guide: difficulty + Hardcore ----
test('setup guide: Hardcore sets difficulty to Hard and locks it; turning it off unlocks and keeps Hard', async t => {
  const page = await renderer(t);
  if (await page.locator('#setup-choose-create').isVisible()) await page.locator('#setup-choose-create').click();
  await page.waitForFunction(() => document.querySelector('#setup-version').options.length > 1);
  assert.equal(await page.locator('#setup-difficulty').count(), 1, 'a difficulty choice');
  assert.equal(await page.locator('#setup-hardcore').count(), 1, 'a Hardcore switch');
  assert.equal(await page.locator('#setup-difficulty').inputValue(), 'easy', 'Minecraft’s own default');
  assert.equal(await page.locator('#setup-difficulty').isDisabled(), false);
  await page.locator('#setup-hardcore').check();
  assert.equal(await page.locator('#setup-difficulty').inputValue(), 'hard');
  assert.equal(await page.locator('#setup-difficulty').isDisabled(), true);
  assert.equal(await page.locator('#setup-difficulty-lock').isVisible(), true);
  assert.equal((await page.locator('#setup-difficulty-lock').textContent()).trim(), 'Hardcore worlds always use Hard difficulty');
  await page.locator('#setup-hardcore').uncheck();
  assert.equal(await page.locator('#setup-difficulty').isDisabled(), false);
  assert.equal(await page.locator('#setup-difficulty').inputValue(), 'hard', 'still Hard until the user changes it');
  assert.equal(await page.locator('#setup-difficulty-lock').isVisible(), false);
  await page.locator('#setup-hardcore').check();
  await page.locator('#setup-create').click(); await settled(page);
  const payload = await page.evaluate(() => window.fixture.calls.find(c => c.method === 'createServer').payload);
  assert.equal(payload.difficulty, 'hard'); assert.equal(payload.hardcore, true);
});

// ---- Dashboard fixture: Players whitelist + Settings Hardcore lock ----
let app, page;
const errors = [];
before(async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'seed-server-defaults-ui-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } });
async function reset() { await page.bringToFront(); await page.evaluate(() => window.dashboardFixture.reset()); await page.reload(); await page.waitForFunction(() => document.querySelector('#splash').hidden); }
async function click(selector) { await page.bringToFront(); await page.locator(selector).click(); }
const fixture = () => page.evaluate(() => window.dashboardFixture.read());
const ready = () => page.waitForFunction(() => document.querySelector('#activity-message').textContent === 'Ready');
async function set(value) { await page.evaluate(v => window.dashboardFixture.set(v), value); await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await ready(); }

test('Players shows the whitelist is off and turns it on with one click on a stopped server', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#players-tab');
  await page.waitForFunction(() => /Whitelist is off/.test(document.querySelector('#whitelist-state')?.textContent ?? ''));
  assert.match(await page.locator('#whitelist-state').textContent(), /anyone with your address can join/i);
  assert.equal(await page.locator('#whitelist-toggle').textContent(), 'Turn whitelist on');
  assert.equal(await page.locator('#whitelist-toggle').isDisabled(), false, 'one click, even while the server is stopped');
  await click('#whitelist-toggle');
  await page.waitForFunction(() => /Whitelist is on/.test(document.querySelector('#whitelist-state').textContent));
  const saved = (await fixture()).calls.filter(c => c.method === 'saveServerSettings').map(c => c.payload);
  assert.deepEqual(saved, [{ id: 'alpha', settings: { 'white-list': true } }]);
  assert.equal(await page.locator('#whitelist-toggle').textContent(), 'Turn whitelist off');
  assert.deepEqual(errors, []);
});

test('Players turns the whitelist on through the running server when it is running', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#players-tab');
  const f = await fixture(); f.state.server.state = 'running'; f.state.server.ownership.state = 'hosting';
  await set({ state: f.state }); await click('#dashboard-refresh');
  await page.waitForFunction(() => /Whitelist is off/.test(document.querySelector('#whitelist-state').textContent) && !document.querySelector('#whitelist-toggle').disabled);
  await click('#whitelist-toggle');
  await page.waitForFunction(() => /Whitelist is on/.test(document.querySelector('#whitelist-state').textContent));
  assert.deepEqual((await fixture()).calls.filter(c => c.method === 'managePlayer').map(c => c.payload), [{ id: 'alpha', action: 'whitelist-on', name: '' }]);
  assert.equal((await fixture()).calls.some(c => c.method === 'saveServerSettings'), false);
});

test('Settings: Hardcore sets difficulty to Hard and locks it with the reason; off unlocks and keeps Hard', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#world-settings-tab'); await click('#server-settings-tab');
  await page.waitForFunction(() => document.querySelector('#property-difficulty').value === 'normal');
  assert.equal(await page.locator('#property-difficulty-lock').isVisible(), false);
  await page.locator('#property-hardcore').check();
  assert.equal(await page.locator('#property-difficulty').inputValue(), 'hard');
  assert.equal(await page.locator('#property-difficulty').isDisabled(), true);
  assert.equal((await page.locator('#property-difficulty-lock').textContent()).trim(), 'Hardcore worlds always use Hard difficulty');
  await click('#properties-save'); await page.waitForFunction(() => document.querySelector('#properties-feedback').textContent.includes('Verified'));
  const saved = (await fixture()).calls.find(c => c.method === 'saveServerSettings');
  assert.deepEqual(saved.payload.settings, { difficulty: 'hard', hardcore: true });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await ready();
  assert.equal(await page.locator('#property-difficulty').isDisabled(), true, 'stays locked after the read-back');
  await page.locator('#property-hardcore').uncheck();
  assert.equal(await page.locator('#property-difficulty').isDisabled(), false);
  assert.equal(await page.locator('#property-difficulty').inputValue(), 'hard');
  assert.equal(await page.locator('#property-difficulty-lock').isVisible(), false);
  assert.deepEqual(errors, []);
});
