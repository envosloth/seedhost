// Visible Electron QA of mod updates in the Mods tab: the "N updates available" pill, each mod's Update strip, pressing
// Update (the strip goes away), Update all (shown for 2+ updates; every strip goes away, one summary toast) and an
// update that can't be installed (its strip goes away, the reason is shown). Real renderer in a real Electron window
// driven through tools/dashboard-fixture-preload.cjs: no backend, network or Minecraft.
// Usage: node tools/mod-updates-qa.mjs --profile-root=<absolute disposable dir> [--shots-dir=<dir>] [--only=<name>]
//        [--phase=before] (screenshots of the old UI: skips the Update all steps) [--reduced-motion]
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SIZES, THEMES, launch, context } from './desktop-feature-qa-check.mjs';

const CLIP = ['#mod-updates-pill', '#update-all-mods', '.mod-update-copy', '.mod-update-strip .mod-update', '#mods-summary'];
const READ = { '#mod-updates-pill': 4.5, '.mod-update-copy': 4.5, '#update-all-mods': 4.5 };
const option = name => process.argv.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3);
const BEFORE = option('phase') === 'before';

const MODS = [
  { name: 'lithium-fabric-0.26.5+mc26.3.jar', title: 'Lithium', version: 'mc26.3-0.26.5-fabric', update: 'mc26.3-0.26.6-fabric', slug: 'lithium' },
  { name: 'ScalableLux-fabric-mc26.3-0.3.0-alpha.0.6-all.jar', title: 'ScalableLux', version: '0.3.0-alpha.0.6+26.3', update: '0.3.0-alpha.0.7+26.3', slug: 'scalablelux' },
  { name: 'voicechat-fabric-2.6.26+26.3.jar', title: 'Simple Voice Chat', version: 'fabric-2.6.26+26.3', update: 'fabric-2.6.27+26.3', slug: 'simple-voice-chat' },
  { name: 'ferritecore-9.0.0-fabric.jar', title: 'FerriteCore', version: '9.0.0-fabric', update: null, slug: 'ferrite-core' },
];

function fabricWorld(f, mods = MODS) {
  f.state.server.name = 'sigma of the century';
  f.state.servers[0].name = 'sigma of the century';
  f.state.server.modTarget = { loader: 'fabric', gameVersion: '26.3' };
  f.state.server.mods = { server: mods.map(m => ({ name: m.name, size: 900_000, source: { title: m.title, versionNumber: m.version, slug: m.slug } })), client: [] };
  f.modDetails = { serverId: f.state.server.id, error: null, mods: mods.map(m => ({ kind: 'server', name: m.name, size: 900_000, projectId: m.slug.replace(/-/g, ''), slug: m.slug,
    title: m.title, description: `${m.title} for Fabric.`, iconUrl: null, downloads: 1_200_000, versionNumber: m.version, origin: 'modrinth', update: m.update ? { versionNumber: m.update } : null })) };
  f.responses = { ...(f.responses ?? {}), searchMods: { value: { hits: [], total: 0, sort: 'downloads', sortScope: 'catalogue' } } };
  return f;
}
const strips = page => page.locator('#server-mods .mod-update-strip').count();
const toastText = page => page.locator('#toast-stack .toast-text').allTextContents().then(t => t.join(' | '));

export const SCENARIOS = [
  { name: 'mods-updates-available', async run(qa) {
    const { page } = qa;
    await qa.reset(f => fabricWorld(f));
    await qa.open(); await qa.tab('mods-tab');
    await page.waitForFunction(() => document.querySelectorAll('#server-mods .mod-update-strip').length === 3);
    assert.equal(await qa.text('#mod-updates-pill'), '3 updates available');
    if (!BEFORE) {
      assert.equal(await qa.visible('#update-all-mods'), true, 'Update all shows for 2+ updates');
      assert.equal(await qa.text('#update-all-mods'), 'Update all');
      await page.locator('#update-all-mods').focus();
      assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== 'none' || getComputedStyle(document.activeElement).boxShadow !== 'none'), true, 'visible focus ring');
    }
    await qa.audit({ clip: CLIP, contrast: READ });
    await qa.shot('mods-updates-available');
  } },
  { name: 'mods-after-one-update', async run(qa) {
    const { page } = qa;
    await qa.reset(f => fabricWorld(f));
    await qa.open(); await qa.tab('mods-tab');
    await page.waitForFunction(() => document.querySelectorAll('#server-mods .mod-update-strip').length === 3);
    await page.locator('#server-mods button[data-mod-action="update"]').first().click();
    await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'updateMod'));
    await page.waitForFunction(() => document.querySelectorAll('#server-mods .mod-update-strip').length === 2);
    assert.equal(await qa.text('#mod-updates-pill'), '2 updates available');
    assert.match(await toastText(page), /Lithium updated to mc26\.3-0\.26\.6-fabric/);
    if (!BEFORE) assert.equal(await qa.visible('#update-all-mods'), true);
    await qa.audit({ clip: CLIP, contrast: READ });
    await qa.shot('mods-after-one-update');
  } },
  { name: 'mods-one-update-left', async run(qa) {
    if (BEFORE) return;
    const { page } = qa;
    await qa.reset(f => fabricWorld(f, MODS.map((m, i) => ({ ...m, update: i === 0 ? m.update : null }))));
    await qa.open(); await qa.tab('mods-tab');
    await page.waitForFunction(() => document.querySelectorAll('#server-mods .mod-update-strip').length === 1);
    assert.equal(await qa.text('#mod-updates-pill'), '1 update available');
    assert.equal(await page.locator('#update-all-mods').isHidden(), true, 'Update all is hidden with only one update');
    await qa.shot('mods-one-update-left');
  } },
  { name: 'mods-update-all', async run(qa) {
    if (BEFORE) return;
    const { page } = qa;
    await qa.reset(f => fabricWorld(f));
    await qa.open(); await qa.tab('mods-tab');
    await page.waitForFunction(() => document.querySelectorAll('#server-mods .mod-update-strip').length === 3);
    await page.locator('#update-all-mods').click();
    await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'updateAllMods'));
    await page.waitForFunction(() => document.querySelectorAll('#server-mods .mod-update-strip').length === 0);
    assert.equal(await page.locator('#mod-updates-pill').isHidden(), true);
    assert.equal(await page.locator('#update-all-mods').isHidden(), true);
    assert.match(await toastText(page), /Updated 3 mods/);
    await qa.audit({ clip: CLIP, contrast: READ });
    await qa.shot('mods-update-all-done');
  } },
  { name: 'mods-update-all-partial', async run(qa) {
    if (BEFORE) return;
    const { page } = qa;
    await qa.reset(f => { fabricWorld(f); f.updateAllFails = { 'voicechat-fabric-2.6.26+26.3.jar': 'Simple Voice Chat fabric-2.6.27+26.3 needs Fabric API 0.170 or later. Kept the old version.' }; });
    await qa.open(); await qa.tab('mods-tab');
    await page.waitForFunction(() => document.querySelectorAll('#server-mods .mod-update-strip').length === 3);
    await page.locator('#update-all-mods').click();
    await page.waitForFunction(() => document.querySelectorAll('#server-mods .mod-update-strip').length === 0);
    const toasts = await toastText(page);
    assert.match(toasts, /Updated 2 mods/);
    assert.match(toasts, /Simple Voice Chat/);
    await qa.audit({ clip: CLIP, contrast: READ });
    await qa.shot('mods-update-all-partial');
  } },
  { name: 'mods-update-refused', async run(qa) {
    if (BEFORE) return;
    const { page } = qa;
    await qa.reset(f => { fabricWorld(f); f.responses.updateMod = { error: 'Kept the old version. Lithium mc26.3-0.26.6-fabric needs Minecraft 26.4.' }; });
    await qa.open(); await qa.tab('mods-tab');
    await page.waitForFunction(() => document.querySelectorAll('#server-mods .mod-update-strip').length === 3);
    // The backend stops offering a version it couldn't install: the next describe has no update for Lithium.
    await page.evaluate(() => { const f = window.dashboardFixture.read(); f.modDetails.mods[0].update = null; window.dashboardFixture.set({ modDetails: f.modDetails }); });
    await page.locator('#server-mods button[data-mod-action="update"]').first().click();
    await page.waitForFunction(() => document.querySelectorAll('#server-mods .mod-update-strip').length === 2);
    assert.match(await toastText(page) + ' ' + await qa.text('#error-text').catch(() => ''), /needs Minecraft 26\.4/);
    await qa.shot('mods-update-refused');
  } },
];

// ------------------------------------------------------------------ CLI
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = option('profile-root');
  if (!root || !path.isAbsolute(root) || /[\0\r\n]/.test(root)) throw new Error('An explicit absolute disposable --profile-root is required');
  const shotsDir = option('shots-dir');
  const only = option('only');
  const reduced = process.argv.includes('--reduced-motion');
  await mkdir(root, { recursive: true });
  if (shotsDir) await mkdir(shotsDir, { recursive: true });
  const { app, page, errors } = await launch(await mkdtemp(path.join(root, 'app-')), reduced ? ['--force-prefers-reduced-motion'] : []);
  if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' });
  const failures = [];
  try {
    for (const size of reduced ? [[1440, 900]] : SIZES) for (const theme of reduced ? ['dark'] : THEMES) {
      const qa = context({ app, page, root, size, theme, log: console.log });
      if (shotsDir) qa.shot = async (name) => {
        await page.waitForTimeout(300);
        const file = path.join(shotsDir, `${theme}-${size[0]}x${size[1]}${reduced ? '-reduced' : ''}-${name}.png`);
        await page.screenshot({ path: file });
        console.log('SCREENSHOT ' + file);
        return file;
      };
      for (const scenario of SCENARIOS) {
        if (only && !scenario.name.includes(only)) continue;
        try { await scenario.run(qa); console.log(`PASS ${scenario.name} ${theme} ${size.join('×')}`); }
        catch (error) { failures.push(`${scenario.name} ${theme} ${size.join('×')}: ${error.message}`); console.log(`FAIL ${scenario.name} ${theme} ${size.join('×')}: ${error.message}`); await page.screenshot({ path: path.join(shotsDir || root, `failure-${theme}-${size[0]}-${scenario.name}.png`) }).catch(() => {}); }
      }
    }
    assert.deepEqual(errors, [], 'page errors');
  } catch (error) { failures.push(error.message); }
  finally { console.log('ARTIFACT_DIR=' + (shotsDir || root)); app.process().kill(); await app.close().catch(() => {}); }
  if (failures.length) { console.error(`${failures.length} failing state(s):\n` + failures.join('\n')); process.exitCode = 1; }
  else console.log('PASS: every mod update state.');
  process.exit(process.exitCode ?? 0);
}
