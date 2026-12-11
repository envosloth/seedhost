import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

// World Settings → Minecraft version and Memory. Headed Electron + REAL renderer through the TEST-ONLY fixture bridge
// (tools/dashboard-fixture-preload.cjs): canned IPC replies, no backend, network, Java or Minecraft.
let app, page;
const errors = [];
before(async () => {
  const scratch = process.env.TMPDIR;
  if (!scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch')) throw new Error('Hermes scratch TMPDIR required');
  const root = await mkdtemp(path.join(scratch, 'seed-version-switch-ui-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } assert.deepEqual(errors, []); });

const VERSIONS = { loader: 'fabric', current: '1.21.1', versions: [
  { id: '1.21.5-pre1', test: true, relation: 'newer' }, { id: '1.21.4', test: false, relation: 'newer' }, { id: '1.21.1', test: false, relation: 'current' },
  { id: '1.21', test: false, relation: 'older' }, { id: '1.20.4', test: false, relation: 'older' },
] };
const PAPER = { loader: 'paper', current: '1.21.1', versions: [{ id: '1.21.4', test: false, relation: 'newer' }, { id: '1.21.1', test: false, relation: 'current' }] };
const mod = (title, status) => ({ kind: 'server', name: title.toLowerCase().replaceAll(' ', '-') + '.jar', title, projectId: status === 'manual' ? null : 'P' + title.length, currentVersion: '1.0.0', targetVersion: status === 'upgradable' ? '2.0.0' : null, status, reason: null });
const PREVIEW = { currentLoader: 'fabric', currentGameVersion: '1.21.1', targetLoader: 'fabric', targetGameVersion: '1.21.4', downgrade: false, backupName: 'Before switching to Fabric 1.21.4',
  compatibleCount: 0, upgradableCount: 1, incompatibleCount: 2, manualCount: 1, update: ['Lithium'], turnOff: ['Chunky Border', 'Old Minimap'], unchecked: ['home-made-tweaks'],
  mods: [mod('Lithium', 'upgradable'), mod('Chunky Border', 'incompatible'), mod('Old Minimap', 'incompatible'), mod('home-made-tweaks', 'manual')] };
const DOWN = { ...PREVIEW, targetGameVersion: '1.20.4', downgrade: true, backupName: 'Before switching to Fabric 1.20.4' };
const RESULT = { backupSnapshotId: 'b'.repeat(64), backupName: 'Before switching to Fabric 1.21.4', newSnapshotId: 'c'.repeat(64), targetLoader: 'fabric', targetGameVersion: '1.21.4', previousGameVersion: '1.21.1',
  modsUpdated: ['Lithium → 2.0.0'], modsTurnedOff: ['Chunky Border', 'Old Minimap'], modsFailed: [], testStart: { ok: true, seconds: 38 } };

async function open(responses = {}, mutate = null) {
  await page.bringToFront(); await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.evaluate(({ responses, VERSIONS, mutate }) => {
    const f = window.dashboardFixture.read();
    f.state.server.mods = { server: [{ name: 'lithium.jar', size: 2048 }], client: [] };
    f.state.server.profile.args = ['-Xmx3G', '-jar', 'fabric-server-launch.jar', 'nogui'];
    if (mutate) new Function('f', mutate)(f);
    window.dashboardFixture.set({ state: f.state, dashboard: f.dashboard, responses: { listUpgradeVersions: { value: VERSIONS }, ...responses } });
    document.dispatchEvent(new Event('visibilitychange'));
  }, { responses, VERSIONS, mutate });
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.locator('#world-settings-tab').click(); await page.locator('#server-settings-tab').click();
  await page.waitForFunction(() => document.querySelectorAll('#upgrade-version option').length >= 3);
}
const calls = async method => (await page.evaluate(() => window.dashboardFixture.read().calls)).filter(c => c.method === method);
async function review(version) {
  await page.locator('#upgrade-version').selectOption(version);
  await page.locator('#upgrade-check').click();
  await page.waitForFunction(() => !document.querySelector('#upgrade-preview').hidden);
}

test('the version is picked from a list for this world’s server type: current marked, newer and older apart, test versions on request', async () => {
  await open();
  assert.equal(await page.locator('#upgrade-version').evaluate(el => el.tagName), 'SELECT', 'no typing a version');
  const groups = await page.locator('#upgrade-version optgroup').evaluateAll(gs => gs.map(g => [g.label, [...g.querySelectorAll('option')].map(o => o.textContent)]));
  assert.deepEqual(groups, [['Newer versions', ['1.21.4']], ['Current version', ['1.21.1 (current)']], ['Older versions (may damage your world)', ['1.21', '1.20.4']]]);
  assert.equal(await page.locator('#upgrade-version').inputValue(), '1.21.4', 'the newest release is preselected');
  assert.deepEqual((await calls('listUpgradeVersions')).at(-1).payload, { id: 'alpha' });
  await page.locator('#upgrade-show-test').check();
  assert.deepEqual(await page.locator('#upgrade-version optgroup').first().evaluate(g => [...g.querySelectorAll('option')].map(o => o.textContent)), ['1.21.5-pre1 (test)', '1.21.4']);
  // Another server type loads its own list.
  await page.evaluate(PAPER => { const f = window.dashboardFixture.read(); window.dashboardFixture.set({ responses: { ...f.responses, listUpgradeVersions: { value: PAPER } } }); }, PAPER);
  await page.locator('#upgrade-loader').selectOption('paper');
  await page.waitForFunction(() => [...document.querySelectorAll('#upgrade-version option')].length === 2);
  assert.deepEqual((await calls('listUpgradeVersions')).at(-1).payload, { id: 'alpha', loader: 'paper' });
});

test('a list that can’t load says so and offers a retry', async () => {
  await page.bringToFront(); await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.evaluate(() => window.dashboardFixture.set({ responses: { listUpgradeVersions: { error: 'Official metadata request failed' } } }));
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.locator('#world-settings-tab').click(); await page.locator('#server-settings-tab').click();
  await page.waitForFunction(() => /Couldn’t load versions/.test(document.querySelector('#upgrade-versions-status').textContent));
  assert.equal(await page.locator('#upgrade-check').isDisabled(), true);
  await page.evaluate(VERSIONS => window.dashboardFixture.set({ responses: { listUpgradeVersions: { value: VERSIONS } } }), VERSIONS);
  await page.locator('#upgrade-versions-retry').click();
  await page.waitForFunction(() => document.querySelectorAll('#upgrade-version option').length >= 3);
  assert.equal(await page.locator('#upgrade-versions-status').isHidden(), true);
});

test('the switch plan names the backup, the mods that update and the ones turned off', async () => {
  await open({ previewServerUpgrade: { value: PREVIEW } });
  await review('1.21.4');
  const plan = await page.locator('#upgrade-plan').innerText();
  assert.match(plan, /Backup: Before switching to Fabric 1\.21\.4/);
  assert.match(plan, /Updates: Lithium/);
  assert.match(plan, /Turned off: Chunky Border, Old Minimap/);
  assert.match(plan, /Not checked: home-made-tweaks/);
  assert.equal(await page.locator('#upgrade-downgrade').isHidden(), true);
  assert.equal(await page.locator('#upgrade-apply').isEnabled(), true);
});

test('going back needs the warning ticked, names the backup and sends the confirmation', async () => {
  await open({ previewServerUpgrade: { value: DOWN }, upgradeServer: { value: { ...RESULT, targetGameVersion: '1.20.4', backupName: DOWN.backupName } } });
  await review('1.20.4');
  assert.equal(await page.locator('#upgrade-downgrade').isVisible(), true);
  assert.match(await page.locator('#upgrade-downgrade').innerText(), /Going back can damage your world\. Backup: Before switching to Fabric 1\.20\.4/);
  assert.equal(await page.locator('#upgrade-apply').isDisabled(), true);
  await page.locator('#upgrade-downgrade-ok').check();
  assert.equal(await page.locator('#upgrade-apply').isEnabled(), true);
  await page.locator('#upgrade-apply').click();
  await page.waitForFunction(() => !document.querySelector('#upgrade-result').hidden);
  assert.deepEqual((await calls('upgradeServer')).at(-1).payload, { id: 'alpha', targetGameVersion: '1.20.4', updateMods: true, targetLoader: 'fabric', allowOlder: true });
});

test('after a switch the summary says it started, and lists what was updated and turned off', async () => {
  await open({ previewServerUpgrade: { value: PREVIEW }, upgradeServer: { value: RESULT } });
  await review('1.21.4');
  await page.locator('#upgrade-apply').click();
  await page.waitForFunction(() => !document.querySelector('#upgrade-result').hidden);
  assert.equal((await calls('upgradeServer')).at(-1).payload.allowOlder, undefined, 'no confirmation for a newer version');
  const text = await page.locator('#upgrade-result').innerText();
  assert.match(text, /Switched to Fabric 1\.21\.4/);
  assert.match(text, /Test start: started and stopped normally \(38 s\)/);
  assert.match(text, /Updated: Lithium → 2\.0\.0/);
  assert.match(text, /Turned off: Chunky Border, Old Minimap/);
  assert.match(text, /Backup: Before switching to Fabric 1\.21\.4/);
});

test('a switch that was undone shows why in the card', async () => {
  const why = 'Switched back to Minecraft 1.21.1: the server didn’t start on 1.21.4. The server stopped while it was starting (exit code 1). Your world, mods and settings are back as they were.';
  await open({ previewServerUpgrade: { value: PREVIEW }, upgradeServer: { error: why } });
  await review('1.21.4');
  await page.locator('#upgrade-apply').click();
  await page.waitForFunction(() => /Switched back to Minecraft 1\.21\.1/.test(document.querySelector('#upgrade-feedback').textContent));
  assert.doesNotMatch(await page.locator('#upgrade-feedback').textContent(), /Error invoking remote method/);
  assert.equal(await page.locator('#upgrade-preview').isHidden(), true, 'the undone plan is closed, so it doesn’t invite a second try by accident');
  assert.equal(await page.locator('#upgrade-feedback').evaluate(el => el.classList.contains('is-error')), true, 'shown as a problem, not muted help text');
  assert.equal(await page.locator('#upgrade-result').isHidden(), true);
});

test('Memory shows a narrow recommended range for this world and why', async () => {
  await open({}, `f.dashboard.alpha.memoryAdvice = { low: 2560, high: 4096, ideal: 3072, reason: 'Fabric with 24 mods, 10 players, view distance 12', note: null };`);
  await page.waitForFunction(() => /for Fabric/.test(document.querySelector('#settings-memory-help').textContent));
  assert.equal(await page.locator('#settings-memory-help').textContent(), 'Recommended: 2.5–4 GB for Fabric with 24 mods, 10 players, view distance 12.');
  const slider = page.locator('#settings-memory-slider');
  assert.equal(await page.locator('#settings-memory-zone').getAttribute('data-zone'), 'good', '3 GB is inside the range');
  await slider.fill('2048');
  assert.equal(await page.locator('#settings-memory-zone').getAttribute('data-zone'), 'low');
  await slider.fill('6144');
  assert.equal(await page.locator('#settings-memory-zone').getAttribute('data-zone'), 'high');
  assert.match(await page.locator('#settings-memory-zone').textContent(), /^More than this world needs/);
  assert.equal(await page.locator('#settings-memory-value').getAttribute('data-zone'), 'high', 'the amount is not shown in green next to a warning');
  // Edges sit halfway between slider steps: 2.25 GB and 4.25 GB of a 0.5–16 GB track.
  assert.deepEqual(await slider.evaluate(el => [el.style.getPropertyValue('--ram-low-end'), el.style.getPropertyValue('--ram-high-start')]), ['11.3%', '24.2%']);
});

test('Memory shows the advice’s warning when this PC can’t spare enough', async () => {
  await open({}, `f.dashboard.alpha.memoryAdvice = { low: 3584, high: 4608, ideal: 4608, reason: 'Forge with 150 mods, 10 players, view distance 10', note: 'Ideal is about 7.5 GB, more than this PC can spare.' };`);
  await page.waitForFunction(() => /for Forge/.test(document.querySelector('#settings-memory-help').textContent));
  assert.equal(await page.locator('#settings-memory-help').textContent(), 'Recommended: 3.5–4.5 GB for Forge with 150 mods, 10 players, view distance 10. Ideal is about 7.5 GB, more than this PC can spare.');
});
