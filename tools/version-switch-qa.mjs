// Visible Electron QA of the world Settings version switch and memory slider (0.9.1 version-switch card).
// Real renderer through the TEST-ONLY fixture bridge (tools/dashboard-fixture-preload.cjs): no backend, network or
// Minecraft. Screenshots go to <out>/<theme>-<W>x<H>[-reduced]-<state>.png for a person to look at.
// Usage: node tools/version-switch-qa.mjs --profile-root=<absolute scratch dir> --out=<absolute dir> [--phase=before|after]
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { launch, context, SIZES, THEMES } from './desktop-feature-qa-check.mjs';

const option = name => process.argv.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3);
const root = option('profile-root'), out = option('out'), phase = option('phase') ?? 'after';
if (!root || !path.isAbsolute(root) || !out || !path.isAbsolute(out)) throw new Error('Absolute --profile-root and --out are required');

const VERSIONS = { loader: 'fabric', current: '1.21.1', versions: [
  { id: '1.21.5-pre1', test: true, relation: 'newer' }, { id: '1.21.4', test: false, relation: 'newer' }, { id: '1.21.3', test: false, relation: 'newer' },
  { id: '1.21.2', test: false, relation: 'newer' }, { id: '1.21.1', test: false, relation: 'current' }, { id: '1.21', test: false, relation: 'older' },
  { id: '1.20.6', test: false, relation: 'older' }, { id: '1.20.4', test: false, relation: 'older' }, { id: '1.20.1', test: false, relation: 'older' },
] };
const mod = (title, status, targetVersion = null) => ({ kind: 'server', name: title.toLowerCase().replaceAll(' ', '-') + '.jar', title, projectId: status === 'manual' ? null : 'P' + title.length, currentVersion: '1.0.0', targetVersion, status, reason: status === 'incompatible' ? `${title} has no version for fabric 1.21.4` : null });
const PREVIEW = { currentLoader: 'fabric', currentGameVersion: '1.21.1', targetLoader: 'fabric', targetGameVersion: '1.21.4', downgrade: false, backupName: 'Before switching to Fabric 1.21.4',
  compatibleCount: 1, upgradableCount: 2, incompatibleCount: 2, manualCount: 1,
  mods: [mod('Fabric API', 'upgradable', '0.119.2+1.21.4'), mod('Lithium', 'upgradable', '0.15.0'), mod('Sodium', 'compatible', '0.6.13'), mod('Chunky Border', 'incompatible'), mod('Old Minimap', 'incompatible'), mod('home-made-tweaks', 'manual')] };
const DOWN = { ...PREVIEW, targetGameVersion: '1.20.4', downgrade: true, backupName: 'Before switching to Fabric 1.20.4' };
const RESULT = { backupSnapshotId: 'b'.repeat(64), backupName: 'Before switching to Fabric 1.21.4', newSnapshotId: 'c'.repeat(64), targetLoader: 'fabric', targetGameVersion: '1.21.4', previousGameVersion: '1.21.1',
  modsUpdated: ['Fabric API → 0.119.2+1.21.4', 'Lithium → 0.15.0'], modsTurnedOff: ['Chunky Border', 'Old Minimap'], modsUnchecked: ['home-made-tweaks'], testStart: { ok: true, seconds: 38 } };
const ADVICE = { low: 4096, high: 5632, ideal: 4608, reason: 'Fabric with 24 mods, 10 players, view distance 12', note: null };

const world = (extra = {}) => f => {
  f.state.server.bedrock = { supported: true, enabled: false };
  f.state.system = { totalMemoryMiB: 16384, freeMemoryMiB: 9216 };
  f.state.server.profile.args = ['-Xmx6G', '-jar', 'fabric-server-launch.jar', 'nogui']; f.serverMap.alpha.profile.args = f.state.server.profile.args;
  f.dashboard.alpha.settings['max-players'] = 10; f.dashboard.alpha.settings['view-distance'] = 12;
  if (phase === 'after') f.dashboard.alpha.memoryAdvice = ADVICE;
  f.responses = { ...(f.responses ?? {}), listUpgradeVersions: { value: VERSIONS }, listServerVersions: { value: { latest: '1.21.4', versions: VERSIONS.versions.filter(v => !v.test).map(v => ({ id: v.id })) } }, ...extra };
};

await mkdir(out, { recursive: true }); await mkdir(root, { recursive: true });
const failures = [];
async function run(reduced) {
  const { app, page, errors } = await launch(await mkdtemp(path.join(root, 'app-')));
  await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
  try {
    for (const size of reduced ? [SIZES[0]] : SIZES) for (const theme of reduced ? ['dark'] : THEMES) {
      const qa = context({ app, page, root, size, theme });
      const shot = async name => { await page.waitForTimeout(200); const file = path.join(out, `${theme}-${size[0]}x${size[1]}${reduced ? '-reduced' : ''}-${name}.png`); await page.screenshot({ path: file }); console.log('SCREENSHOT ' + file); };
      const step = async (name, fn) => { try { await fn(); console.log(`PASS ${name} ${theme} ${size.join('x')}`); } catch (error) { failures.push(`${name} ${theme} ${size.join('x')}: ${error.message}`); console.log(`FAIL ${name}: ${error.message}`); await shot('FAIL-' + name).catch(() => {}); } };
      await step('upgrade-card', async () => {
        await qa.reset(world()); await qa.open(); await qa.tab('server-settings-tab'); await qa.show('#server-upgrade-card');
        await shot('upgrade-card');
      });
      await step('memory-card', async () => {
        await qa.reset(world()); await qa.open(); await qa.tab('server-settings-tab'); await qa.show('#server-memory-card');
        await shot('memory-card');
        if (phase === 'after') {
          assert.match(await qa.text('#settings-memory-help'), /Recommended: 4–5\.5 GB for Fabric with 24 mods, 10 players, view distance 12/);
          await qa.audit({ clip: ['#settings-memory-value', '#settings-memory-zone', '#settings-memory-help', '#server-memory-card .ram-preset'], contrast: { '#settings-memory-zone': 3, '#settings-memory-help': 4.5 } });
        }
      });
      if (phase !== 'after') continue;
      await step('version-dropdown', async () => {
        await qa.reset(world()); await qa.open(); await qa.tab('server-settings-tab'); await qa.show('#server-upgrade-card');
        await page.waitForFunction(() => document.querySelectorAll('#upgrade-version option').length > 3);
        const groups = await page.locator('#upgrade-version optgroup').evaluateAll(gs => gs.map(g => [g.label, [...g.querySelectorAll('option')].map(o => o.textContent)]));
        assert.deepEqual(groups.map(g => g[0]), ['Newer versions', 'Current version', 'Older versions (may damage your world)']);
        assert.equal(groups.flatMap(g => g[1]).some(t => /pre/.test(t)), false, 'test versions hidden until asked for');
        assert.match(groups[1][1][0], /1\.21\.1 \(current\)/);
        await page.locator('#upgrade-check').hover(); await shot('version-dropdown-hover');
        await qa.audit({ clip: ['#upgrade-version', '#upgrade-current', '#upgrade-test-versions-label'], contrast: { '#upgrade-current': 4.5 } });
        await shot('version-dropdown');
        await page.locator('#upgrade-show-test').check();
        assert.ok(await page.locator('#upgrade-version option[value="1.21.5-pre1"]').count(), 'test versions listed once asked for');
        await shot('version-dropdown-test-versions');
        // The native popup isn't captured in screenshots: show the same grouped list inline once, for a person to read.
        await page.locator('#upgrade-version').evaluate(el => { el.size = 12; }); await shot('version-dropdown-list'); await page.locator('#upgrade-version').evaluate(el => { el.size = 0; });
        // Keyboard: Tab reaches the dropdown with a visible focus ring.
        await page.locator('#upgrade-loader').focus(); await page.keyboard.press('Shift+Tab');
        const ring = await page.evaluate(() => { const el = document.activeElement; const s = getComputedStyle(el); return { id: el.id, ring: s.outlineStyle !== 'none' || s.boxShadow !== 'none' }; });
        assert.deepEqual(ring, { id: 'upgrade-version', ring: true });
        await shot('version-dropdown-focus');
      });
      await step('switch-preview', async () => {
        await qa.reset(world({ previewServerUpgrade: { value: PREVIEW } })); await qa.open(); await qa.tab('server-settings-tab');
        await page.waitForFunction(() => document.querySelectorAll('#upgrade-version option').length > 3);
        await page.locator('#upgrade-version').selectOption('1.21.4'); await page.locator('#upgrade-check').click();
        await page.waitForFunction(() => !document.querySelector('#upgrade-preview').hidden);
        assert.match(await qa.text('#upgrade-plan'), /Chunky Border, Old Minimap/);
        assert.equal(await page.locator('#upgrade-downgrade').isVisible(), false);
        await qa.show('#upgrade-preview');
        await qa.audit({ clip: ['#upgrade-plan', '#upgrade-preview-summary', '#upgrade-mod-list li'], contrast: { '#upgrade-plan': 4.5, '#upgrade-preview-summary': 4.5 } });
        await shot('switch-preview');
      });
      await step('downgrade-warning', async () => {
        await qa.reset(world({ previewServerUpgrade: { value: DOWN } })); await qa.open(); await qa.tab('server-settings-tab');
        await page.waitForFunction(() => document.querySelectorAll('#upgrade-version option').length > 3);
        await page.locator('#upgrade-version').selectOption('1.20.4'); await page.locator('#upgrade-check').click();
        await page.waitForFunction(() => !document.querySelector('#upgrade-preview').hidden);
        assert.equal(await page.locator('#upgrade-downgrade').isVisible(), true);
        assert.match(await qa.text('#upgrade-downgrade'), /Before switching to Fabric 1\.20\.4/);
        assert.equal(await page.locator('#upgrade-apply').isDisabled(), true, 'going back needs the warning ticked');
        await qa.show('#upgrade-downgrade');
        await qa.audit({ clip: ['#upgrade-downgrade'], contrast: { '#upgrade-downgrade p': 4.5 } });
        await shot('downgrade-warning');
        await page.locator('#upgrade-downgrade-ok').check();
        assert.equal(await page.locator('#upgrade-apply').isEnabled(), true);
        await shot('downgrade-warning-ticked');
      });
      await step('switch-summary', async () => {
        await qa.reset(world({ previewServerUpgrade: { value: PREVIEW }, upgradeServer: { value: RESULT } })); await qa.open(); await qa.tab('server-settings-tab');
        await page.waitForFunction(() => document.querySelectorAll('#upgrade-version option').length > 3);
        await page.locator('#upgrade-version').selectOption('1.21.4'); await page.locator('#upgrade-check').click();
        await page.waitForFunction(() => !document.querySelector('#upgrade-preview').hidden);
        await page.locator('#upgrade-apply').click();
        await page.waitForFunction(() => !document.querySelector('#upgrade-result').hidden);
        assert.match(await qa.text('#upgrade-result'), /started and stopped normally/i);
        assert.match(await qa.text('#upgrade-result'), /Chunky Border, Old Minimap/);
        await qa.show('#upgrade-result');
        await qa.audit({ clip: ['#upgrade-result li', '#upgrade-result h3'], contrast: { '#upgrade-result li': 4.5 } });
        await shot('switch-summary');
      });
      await step('switch-rolled-back', async () => {
        const why = 'Switched back to Minecraft 1.21.1: the server didn’t start on 1.21.4. The server stopped while it was starting (exit code 1). Incompatible mods found. Your world, mods and settings are back as they were.';
        await qa.reset(world({ previewServerUpgrade: { value: PREVIEW }, upgradeServer: { error: why } })); await qa.open(); await qa.tab('server-settings-tab');
        await page.waitForFunction(() => document.querySelectorAll('#upgrade-version option').length > 3);
        await page.locator('#upgrade-version').selectOption('1.21.4'); await page.locator('#upgrade-check').click();
        await page.waitForFunction(() => !document.querySelector('#upgrade-preview').hidden);
        await page.locator('#upgrade-apply').click();
        await page.waitForFunction(() => /Switched back/.test(document.querySelector('#upgrade-feedback').textContent));
        await qa.show('#upgrade-feedback');
        await shot('switch-rolled-back');
      });
      await step('versions-unavailable', async () => {
        await qa.reset(world({ listUpgradeVersions: { error: 'Official metadata request failed (redirects are refused)' } })); await qa.open(); await qa.tab('server-settings-tab'); await qa.show('#server-upgrade-card');
        await page.waitForFunction(() => /Couldn’t load/.test(document.querySelector('#upgrade-versions-status').textContent));
        assert.equal(await page.locator('#upgrade-versions-retry').isVisible(), true);
        await shot('versions-unavailable');
      });
    }
    assert.deepEqual(errors, [], 'page errors');
  } catch (error) { failures.push(error.message); }
  finally { app.process().kill(); await app.close().catch(() => {}); }
}
await run(false);
await run(true);
if (failures.length) { console.error(`${failures.length} failing state(s):\n` + failures.join('\n')); process.exitCode = 1; }
else console.log(`PASS: version switch QA (${phase}) at 1000x700 and 1440x900, dark and light, plus reduced motion.`);
process.exit(process.exitCode ?? 0);
