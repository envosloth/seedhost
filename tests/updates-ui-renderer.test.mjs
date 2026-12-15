import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
// Headed Electron + REAL renderer, TEST-ONLY deterministic bridge; no backend/network/TLS claims.
let app, page, root;
const errors = [];
before(async () => {
  const scratch = process.env.TMPDIR || process.env.TEMP || process.env.TMP;
  if (!scratch) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-updates-ui-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } });
async function openAppSettings() {
  await page.bringToFront();
  await page.locator('#settings-tab').click();
  await page.locator('#settings-cat-app').click();
}
async function reset() {
  await page.evaluate(() => window.dashboardFixture.reset());
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
}

test('the Updates card checks on demand and reports the result without manual refreshes', async () => {
  await reset();
  await openAppSettings();
  assert.equal(await page.locator('#update-badge').textContent(), 'Not checked');
  assert.match(await page.locator('#update-version').textContent(), /Current version: 0\.5\.0-test/);
  assert.match(await page.locator('#update-version').textContent(), /development build/);
  await page.locator('#update-check').click();
  await page.waitForFunction(() => document.querySelector('#update-badge').textContent === 'Up to date');
  assert.match(await page.locator('#update-feedback').textContent(), /newest published version/);
  assert.deepEqual(errors, []);
});

test('a check that is already running settles the badge by itself once the operation finishes', async () => {
  await reset();
  await openAppSettings();
  // A launch/background check is in flight; clicking returns the busy snapshot instead of a result.
  await page.evaluate(() => window.dashboardFixture.set({ updateBusy: true }));
  await page.locator('#update-check').click();
  await page.waitForFunction(() => document.querySelector('#update-badge').textContent === 'Checking…');
  assert.equal(await page.locator('#update-check').isDisabled(), true, 'no second check can start while one runs');
  // The operation finishes; the card must converge on its own (no further clicks).
  await page.evaluate(() => window.dashboardFixture.set({ updateBusy: false }));
  await page.waitForFunction(() => document.querySelector('#update-badge').textContent === 'Up to date', { timeout: 6000 });
  assert.equal(await page.locator('#update-check').isDisabled(), false, 'the button is usable again after settling');
  assert.deepEqual(errors, []);
});

test('Update & restart on Home downloads, verifies and restarts in one action without another prompt', async () => {
  await reset();
  const latest = { version: '0.7.1-alpha', tag: 'v0.7.1-alpha', notes: 'Reliable restart and prominent update alerts.', publishedAt: '2026-12-07T00:00:00Z', asset: { name: 'SeedHost-0.7.1-alpha-win32-x64.zip', url: 'https://example.invalid/z.zip', size: 1024 }, checksum: null };
  // Simulate the background launch check discovering an update while the user is still on Home.
  await page.evaluate((u) => window.dashboardFixture.set({ updateState: { current: '0.7.0-alpha', packaged: true, checkedAt: '2026-12-07T00:00:00Z', latest: u, upToDate: false } }), latest);
  await page.waitForFunction(() => !document.querySelector('#update-banner').hidden, undefined, { timeout: 7500 });
  assert.equal(await page.locator('#home-panel').isVisible(), true, 'user never had to open Settings to see the update');
  assert.equal(await page.locator('#update-banner-pill').textContent(), 'Update available');
  assert.match(await page.locator('#update-banner-title').textContent(), /0\.7\.1-alpha/);
  assert.equal(await page.locator('#update-banner-action').textContent(), 'Update & restart');
  // Redesign 6/7 (one sidebar cue): the full sidebar shows the pill; the App settings badge stands in for it only
  // when the sidebar is collapsed to icons, where the pill is hidden.
  assert.equal(await page.locator('#nav-update-badge').isVisible(), false);
  assert.equal(await page.locator('#nav-update-badge').textContent(), 'NEW');
  assert.equal(await page.locator('#sidebar-update-pill').isVisible(), true);
  assert.match(await page.locator('#sidebar-update-pill').textContent(), /0\.7\.1-alpha/);
  await page.keyboard.press('Control+\\');
  await page.waitForFunction(() => document.body.classList.contains('sidebar-collapsed'));
  assert.equal(await page.locator('#nav-update-badge').isVisible(), true);
  await page.keyboard.press('Control+\\');
  await page.waitForFunction(() => !document.body.classList.contains('sidebar-collapsed'));

  // Dismissing the banner hides it for this version while keeping sidebar cues visible.
  await page.getByRole('button', {name:/^Later/}).click();
  await page.locator('#update-banner').waitFor({state:'hidden', timeout:900});
  assert.equal(await page.locator('#update-banner').isHidden(), true);
  assert.equal(await page.locator('#sidebar-update-pill').isVisible(), true);

  // Clicking the sidebar pill jumps straight to Settings -> App and restores the banner.
  await page.locator('#sidebar-update-pill').click();
  assert.equal(await page.locator('#settings-app').isVisible(), true);
  assert.equal(await page.locator('#settings-app-update-dot').isVisible(), true);
  await page.waitForFunction(() => document.querySelector('#update-download').getBoundingClientRect().bottom <= innerHeight);
  assert.ok(await page.locator('#update-download').isVisible());
  assert.equal(await page.locator('#update-banner').isVisible(), true);

  // The explicit action authorizes just this version, not a later background check.
  await page.locator('#update-banner-action').click();
  await page.waitForFunction(() => document.querySelector('#update-banner-action').textContent === 'Restarting…');
  assert.ok(await page.locator('#update-transition[open]').isVisible());
  assert.match(await page.locator('#update-transition').innerText(), /0\.7\.1-alpha/);
  assert.equal(await page.locator('#update-banner-action').isDisabled(), true);
  const calls = await page.evaluate(() => window.dashboardFixture.read().calls.map((c) => c.method));
  assert.deepEqual(calls.filter(method => ['updateDownload', 'updateInstall'].includes(method)), ['updateDownload', 'updateInstall']);
  assert.deepEqual(errors, []);
});

test('Restart later during a download leaves the verified update ready, and a refused restart restores control', async () => {
  await reset();
  await page.evaluate(() => window.dashboardFixture.set({holdCalls:['updateDownload'],updateState:{packaged:true,latest:{version:'0.7.1-alpha'}}}));
  await openAppSettings();
  await page.locator('#update-download').click();
  await page.getByRole('button', {name:'Restart later', exact:true}).click({timeout:1800});
  await page.evaluate(() => window.dashboardFixture.releaseCall('updateDownload'));
  await page.locator('#update-restart').waitFor();
  assert.equal(await page.evaluate(() => window.dashboardFixture.read().calls.some(c => c.method === 'updateInstall')), false);
  await page.evaluate(() => window.dashboardFixture.set({responses:{updateInstall:{error:'Stop the server before installing an update'}}}));
  await page.locator('#update-restart').click();
  await page.locator('#error-banner').waitFor();
  assert.match(await page.locator('#error-text').innerText(), /Stop the server/);
  assert.equal(await page.locator('#update-transition').evaluate(el => el.open), false);
  assert.equal(await page.locator('#update-restart').isEnabled(), true);
});

test('An active world allows download only, never an automatic restart', async () => {
  await reset();
  await page.evaluate(() => {
    const f = window.dashboardFixture.read(); f.state.servers[0].state='running';
    window.dashboardFixture.set({state:f.state, updateState:{packaged:true, latest:{version:'0.7.1-alpha'}}});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await openAppSettings();
  await page.locator('#update-download').waitFor();
  assert.equal(await page.locator('#update-download').textContent(), 'Download only');
  await page.locator('#update-download').click();
  await page.locator('#update-restart').waitFor();
  assert.equal(await page.locator('#update-restart').isDisabled(), true);
  assert.equal(await page.evaluate(() => window.dashboardFixture.read().calls.some(c => c.method === 'updateInstall')), false);
});

test('Linux source-checkout installs show source install status, preparing state, and install in one click', async () => {
  await reset();
  const latest = { version: '0.9.3-beta', tag: 'v0.9.3-beta', notes: 'Linux in-app updater support.', publishedAt: '2026-12-11T00:00:00Z', asset: null, checksum: null, mode: 'source' };
  await page.evaluate((u) => window.dashboardFixture.set({
    updateState: { current: '0.9.2-beta', packaged: false, platform: 'linux', installMode: 'source', canInstall: true, checkedAt: '2026-12-11T00:00:00Z', latest: u, upToDate: false },
  }), latest);
  await openAppSettings();
  await page.waitForFunction(() => document.querySelector('#update-version').textContent.includes('source install'));
  assert.match(await page.locator('#update-version').textContent(), /Current version: 0\.9\.2-beta · source install/);
  assert.equal(await page.locator('#update-badge').textContent(), 'Update available');
  assert.equal(await page.locator('#update-download').isVisible(), true);

  // While fetching git tag (busy === 'downloading' with no byte counter), badge and banner show Preparing…
  await page.evaluate((u) => window.dashboardFixture.set({
    updateState: { current: '0.9.2-beta', packaged: false, platform: 'linux', installMode: 'source', canInstall: true, checkedAt: '2026-12-11T00:00:00Z', latest: u, upToDate: false, busy: 'downloading', downloading: null },
  }), latest);
  await openAppSettings();
  await page.waitForFunction(() => document.querySelector('#update-badge').textContent === 'Preparing…');
  assert.match(await page.locator('#update-feedback').textContent(), /Fetching and verifying 0\.9\.3-beta/);
  assert.equal(await page.locator('#update-banner-pill').textContent(), 'Preparing');

  // Once busy clears, the same one-click flow applies to an eligible source install.
  await page.evaluate((u) => window.dashboardFixture.set({
    updateState: { current: '0.9.2-beta', packaged: false, platform: 'linux', installMode: 'source', canInstall: true, checkedAt: '2026-12-11T00:00:00Z', latest: u, upToDate: false, busy: null, downloading: null },
  }), latest);
  await page.waitForFunction(() => document.querySelector('#update-badge').textContent === 'Update available', { timeout: 6000 });
  await page.locator('#update-download').click();
  await page.locator('#update-transition[open]').waitFor();
  assert.match(await page.locator('#restart-detail').textContent(), /0\.9\.3-beta/);
  await page.waitForFunction(() => document.querySelector('#update-restart').textContent === 'Restarting…');
  const calls = await page.evaluate(() => window.dashboardFixture.read().calls.map((c) => c.method));
  assert.ok(calls.includes('updateDownload'));
  assert.ok(calls.includes('updateInstall'));
  assert.deepEqual(errors, []);
});
