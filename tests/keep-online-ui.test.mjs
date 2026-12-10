import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

// The temporary "Keep this group online" control (the redesign replaces it): one switch with a mode choice on the
// Multi-host tab, who keeps the group online, and the owner's Allow / Decline for another member's PC.
// Real Electron renderer with the TEST-ONLY fixture bridge; no backend, network or live world.
let app, page;
const errors = [];
const pin = 'c'.repeat(64), mini = 'd'.repeat(64);
before(async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'seed-keep-online-ui-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(5000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } assert.deepEqual(errors, []); });
const read = () => page.evaluate(() => window.dashboardFixture.read());
async function open(status) {
  await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.evaluate(({ pin, status }) => {
    const f = window.dashboardFixture.read();
    f.state.relay = { name: 'Group', fingerprint: pin, parkOnStop: true };
    f.state.server.group = { name: 'Group', fingerprint: pin, parkOnStop: true };
    f.state.server.ownership = { state: 'transferred', owner: pin }; f.state.pendingGroups = [];
    window.dashboardFixture.set({ state: f.state, friends: { members: [{ name: 'Angel', fingerprint: f.state.deviceId, you: true }], canManage: true, owner: f.state.deviceId, custody: 'parked', holder: null },
      responses: { keepOnlineStatus: { value: status }, keepOnlineSet: { value: { ...status, mode: 'server', keptByThisPc: true, keptBy: 'Angel' } }, keepOnlineApprove: { value: { ...status, request: null } } } });
    document.dispatchEvent(new Event('visibilitychange'));
  }, { pin, status });
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click(); await page.locator('#sharing-tab').click(); await page.locator('#peers-tab').click();
  await page.waitForFunction(() => !document.getElementById('keep-online-card').hidden);
}
const base = { fingerprint: pin, mode: 'address', keptBy: 'Mini PC', keptByThisPc: false, waitingForOwner: false, request: null, youOwn: true, address: null, addressState: null, addressDetail: null, problem: null };

test('every member sees which PC keeps the group online, and the owner allows another PC with one click', async () => {
  await open({ ...base, mode: 'off', keptBy: null, request: { device: mini, deviceName: 'Mini PC', mode: 'address', approved: false } });
  assert.match(await page.locator('#keep-online-status').textContent(), /Off/);
  assert.match(await page.locator('#keep-online-request-text').textContent(), /Mini PC wants to keep this group online/);
  await page.locator('#keep-online-card').scrollIntoViewIfNeeded(); await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(process.env.TMPDIR, 'keep-online-request.png') });
  // Once allowed, the group no longer reports a pending request.
  await page.evaluate(() => { const f = window.dashboardFixture.read(); window.dashboardFixture.set({ responses: { ...f.responses, keepOnlineStatus: { value: { ...f.responses.keepOnlineStatus.value, request: null } } } }); });
  await page.locator('#keep-online-allow').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'keepOnlineApprove'));
  assert.deepEqual((await read()).calls.find(c => c.method === 'keepOnlineApprove').payload, { fingerprint: pin, device: mini, allow: true });
  await page.waitForFunction(() => document.getElementById('keep-online-request').hidden);
});

test('the switch sends the chosen mode; the PC that keeps it online shows the group address', async () => {
  await open({ ...base, keptBy: 'Angel', keptByThisPc: true, address: 'mossy.tun.ply.gg', addressState: 'reserved', addressDetail: 'ready' });
  assert.equal(await page.locator('#keep-online-mode').inputValue(), 'address');
  assert.match(await page.locator('#keep-online-status').textContent(), /This PC keeps the group online.*mossy\.tun\.ply\.gg/s);
  await page.locator('#keep-online-card').scrollIntoViewIfNeeded(); await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(process.env.TMPDIR, 'keep-online-here.png') });
  await page.locator('#keep-online-mode').selectOption('server');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'keepOnlineSet'));
  assert.deepEqual((await read()).calls.find(c => c.method === 'keepOnlineSet').payload, { fingerprint: pin, mode: 'server' });
});

test('a member PC shows who keeps it online and that it waits for the owner after asking', async () => {
  await open({ ...base, youOwn: false, waitingForOwner: true });
  assert.equal(await page.locator('#keep-online-mode').inputValue(), 'off');
  assert.match(await page.locator('#keep-online-status').textContent(), /Mini PC keeps the group online \(address \+ hand-offs\).*Waiting for the group owner to allow this PC/s);
  assert.doesNotMatch(await page.locator('#keep-online-card').textContent(), /relay|lease|fingerprint|ledger|peer/i);
});
