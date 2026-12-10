import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

// Headed Electron + the REAL renderer with the TEST-ONLY fixture bridge: no backend, network, Geyser or playit.
let app, page;
const errors = [];
before(async () => {
  const scratch = process.env.TMPDIR;
  if (!scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch')) throw new Error('Hermes scratch TMPDIR required');
  const root = await mkdtemp(path.join(scratch, 'seed-bedrock-ui-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(7000);
  page.on('pageerror', (e) => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } assert.deepEqual(errors, []); });

const OFF = { supported: true, reason: null, enabled: false, platform: null, port: null, groupAddress: null, public: null };
const UNSUPPORTED = 'Bedrock players need a Paper, Purpur, Fabric or NeoForge server.';
async function click(selector) { await page.bringToFront(); await page.locator(selector).click(); }
async function withBedrock(bedrock, server = {}) {
  await page.bringToFront(); await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.evaluate(({ bedrock, server }) => {
    const f = window.dashboardFixture.read();
    Object.assign(f.state.server, server, { bedrock });
    window.dashboardFixture.set({ state: f.state });
    document.dispatchEvent(new Event('visibilitychange'));
  }, { bedrock, server });
  await click('#server-list [data-action="open"][data-id="alpha"]');
}
const calls = async (method) => (await page.evaluate(() => window.dashboardFixture.read())).calls.filter((c) => c.method === method);

test('Server settings: one "Let Bedrock players join" switch, off by default; turning it on and off calls the backend', async () => {
  await withBedrock(OFF);
  await click('#world-settings-tab'); await click('#server-settings-tab');
  await page.waitForFunction(() => !document.querySelector('#settings-bedrock-switch').disabled);
  assert.match(await page.locator('label[for="settings-bedrock-switch"]').textContent(), /Let Bedrock players join/);
  assert.equal(await page.locator('#settings-bedrock-switch').isChecked(), false, 'off by default');
  await click('#settings-bedrock-switch');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some((c) => c.method === 'setBedrock'));
  assert.deepEqual((await calls('setBedrock'))[0].payload, { id: 'alpha', enabled: true });
  await page.waitForFunction(() => document.querySelector('#settings-bedrock-switch').checked);
  assert.match(await page.locator('#settings-bedrock-help').textContent(), /Geyser and Floodgate are installed/);
  await click('#settings-bedrock-switch');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.filter((c) => c.method === 'setBedrock').length === 2);
  assert.deepEqual((await calls('setBedrock'))[1].payload, { id: 'alpha', enabled: false });
});

test('server types Geyser cannot run on: the switch is disabled with the plain reason', async () => {
  await withBedrock({ ...OFF, supported: false, reason: UNSUPPORTED }, { modTarget: { loader: 'forge', gameVersion: '1.21.1' } });
  await click('#world-settings-tab'); await click('#server-settings-tab');
  await page.waitForFunction((reason) => document.querySelector('#settings-bedrock-help').textContent.includes(reason), UNSUPPORTED);
  assert.equal(await page.locator('#settings-bedrock-switch').isDisabled(), true);
  assert.equal(await page.locator('#settings-bedrock-switch').isChecked(), false);
});

test('a running server keeps the switch locked and the server page shows the Bedrock address and port separately', async () => {
  await withBedrock({ ...OFF, enabled: true, platform: 'spigot', port: 19133, public: { state: 'ready', address: 'bedrock-world.gl.at.ply.gg', port: 41234, detail: 'Bedrock players join with this address and port.' } }, { state: 'running' });
  await page.evaluate(() => { const f = window.dashboardFixture.read(); f.state.servers[0].state = 'running'; window.dashboardFixture.set({ state: f.state }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForFunction(() => document.querySelector('[data-bedrock-for="alpha"] .bedrock-address')?.textContent === 'bedrock-world.gl.at.ply.gg');
  assert.equal(await page.locator('[data-bedrock-for="alpha"] .bedrock-port').textContent(), '41234');
  await click('#world-settings-tab'); await click('#server-settings-tab');
  await page.waitForFunction(() => document.querySelector('#settings-bedrock-switch').disabled);
  assert.equal(await page.locator('#settings-bedrock-switch').isChecked(), true);
  assert.match(await page.locator('#settings-bedrock-help').textContent(), /Stop the server to change this/);
  assert.match(await page.locator('#settings-bedrock-help').textContent(), /UDP port 19133/);
  assert.equal(await page.locator('#settings-bedrock-address .bedrock-address').textContent(), 'bedrock-world.gl.at.ply.gg');
  assert.equal(await page.locator('#settings-bedrock-address .bedrock-port').textContent(), '41234');
});

test('the Setup guide offers the same switch on its Public address step', async () => {
  await withBedrock(OFF);
  await click('#nav-setup');
  await click('[data-setup-step="address"]');
  await page.waitForFunction(() => document.querySelector('#setup-bedrock-switch') && !document.querySelector('#setup-bedrock-switch').disabled && document.querySelector('#setup-bedrock-switch').offsetParent !== null);
  assert.match(await page.locator('label[for="setup-bedrock-switch"]').textContent(), /Let Bedrock players join/);
  await click('#setup-bedrock-switch');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some((c) => c.method === 'setBedrock'));
  assert.deepEqual((await calls('setBedrock'))[0].payload, { id: 'alpha', enabled: true });
  await page.waitForFunction(() => document.querySelector('#setup-bedrock-switch').checked);
});
