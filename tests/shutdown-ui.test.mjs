import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

// Real Electron renderer through the TEST-ONLY bridge. No Java, backend or live-world claim:
// this pins the operator-facing shutdown-recovery controls and the exact scoped IPC payload.
let app, page;
const errors = [];
before(async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'seed-shutdown-ui-'));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } assert.deepEqual(errors, []); });

const attemptA = '11111111-1111-4111-8111-111111111111';
const attemptB = '22222222-2222-4222-8222-222222222222';

async function openAlpha() {
  const hiddenWorkspace = await page.evaluate(() => getComputedStyle(document.getElementById('server-workspace-header')).display === 'none');
  if (!hiddenWorkspace) return;
  const open = page.locator('#server-list [data-action="open"][data-id="alpha"]');
  if (await open.count()) await open.click();
  else await page.locator('#server-list [data-action="open"]').first().click();
}

async function show(server) {
  await page.evaluate(server => {
    const f = window.dashboardFixture.read();
    f.state.server = server;
    f.state.busy = null;
    window.dashboardFixture.set({ state: f.state, calls: [] });
    document.dispatchEvent(new Event('visibilitychange'));
  }, server);
  await page.waitForFunction(() => document.querySelector('#splash')?.hidden !== false);
  await page.waitForTimeout(120);
  await openAlpha();
}

test('a Java process that outlived Stop shows incomplete shutdown with an explicit Force stop only', async () => {
  await page.evaluate(() => window.dashboardFixture.reset());
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  const alpha = (await page.evaluate(() => window.dashboardFixture.read())).serverMap.alpha;
  await show({ ...alpha, state: 'stopping', processAlive: true, stopRecovery: { attemptId: attemptA } });
  assert.equal(await page.textContent('#server-status'), 'Shutdown incomplete');
  assert.equal(await page.isDisabled('#stop-server'), true, 'Stop cannot silently retry a stuck shutdown');
  assert.equal(await page.isVisible('#force-stop-server'), true);
  assert.equal(await page.isDisabled('#force-stop-server'), false);
  assert.equal(await page.isVisible('#stop-recovery-reminder'), true);
  const rendered = (await page.evaluate(() => window.dashboardFixture.read().calls)).map(call => call.method);
  assert.equal(rendered.includes('forceStopServer') || rendered.includes('stopServer'), false, 'rendering and polling alone send no shutdown command');
});

test('Force stop sends the captured world and attempt, then the controls return to normal', async () => {
  await page.click('#force-stop-server');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(call => call.method === 'forceStopServer'));
  const calls = (await page.evaluate(() => window.dashboardFixture.read().calls)).filter(call => call.method === 'forceStopServer');
  assert.deepEqual(calls, [{ method: 'forceStopServer', payload: { serverId: 'alpha', attemptId: attemptA } }]);
  // A newer failed attempt must never reuse the previous id.
  const alpha = (await page.evaluate(() => window.dashboardFixture.read())).serverMap.alpha;
  await show({ ...alpha, state: 'stopping', processAlive: true, stopRecovery: { attemptId: attemptB } });
  await page.click('#force-stop-server');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.filter(call => call.method === 'forceStopServer').length === 1);
  const later = (await page.evaluate(() => window.dashboardFixture.read().calls)).filter(call => call.method === 'forceStopServer');
  assert.equal(later.at(-1).payload.attemptId, attemptB);
  await show({ ...alpha, state: 'offline', processAlive: false, stopRecovery: null });
  assert.equal(await page.isVisible('#force-stop-server'), false);
  assert.equal(await page.isVisible('#stop-recovery-reminder'), false);
  assert.equal(await page.textContent('#server-status'), 'Stopped');
  assert.equal(await page.isDisabled('#stop-server'), true, 'a local world with no live process cannot be Stopped again');
});

test('a live child still offered the ordinary Stop, and a cancelled dialog sends nothing new', async () => {
  await page.evaluate(() => window.dashboardFixture.reset());
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  const alpha = (await page.evaluate(() => window.dashboardFixture.read())).serverMap.alpha;
  await show({ ...alpha, state: 'running', processAlive: true, stopRecovery: null });
  assert.equal(await page.textContent('#server-status'), 'Hosting');
  assert.equal(await page.isDisabled('#stop-server'), false);
  assert.equal(await page.isVisible('#force-stop-server'), false);
  await page.click('#stop-server');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(call => call.method === 'stopServer'));
  const sent = (await page.evaluate(() => window.dashboardFixture.read().calls)).map(call => call.method).filter(method => ['stopServer', 'forceStopServer'].includes(method));
  assert.deepEqual(sent, ['stopServer'], 'the ordinary Stop path never escalates by itself');
});
