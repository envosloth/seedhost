// Visible Electron QA of the Mods tab safety notices, "Undo the last mod change" buttons (Mods tab + error banner),
// and the plain-English Fabric Loader update progress text. Real renderer in a real Electron window driven through
// tools/dashboard-fixture-preload.cjs: no backend, network or Minecraft.
// Usage: node tools/mod-safety-qa.mjs --profile-root=<absolute disposable dir> [--shots-dir=<dir>]
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SIZES, THEMES, launch, context } from './desktop-feature-qa-check.mjs';

const CLIP = ['#mod-safety', '#mod-safety-title', '#mod-safety-text', '#mod-safety-fixes li', '#mod-undo', '#error-banner', '#error-text', '#error-undo-mods', '#dismiss-error', '#activity-message'];
const READ = {
  '#mod-safety-title': 4.5,
  '#mod-safety-text': 4.5,
  '#mod-safety-fixes li': 4.5,
  '#mod-undo': 4.5,
  '#error-text': 4.5,
  '#error-undo-mods': 4.5,
  '#dismiss-error': 4.5,
  '#activity-message': 3.5,
};

function fabricWorld(f, modSafety) {
  f.state.server.name = 'Clover Springs';
  f.state.servers[0].name = 'Clover Springs';
  f.state.server.modTarget = { loader: 'fabric', gameVersion: '26.4' };
  f.state.server.mods = {
    server: [
      { name: 'fabric-api-0.169.3+26.4.jar', size: 2_300_000, source: { title: 'Fabric API', versionNumber: '0.169.3+26.4', slug: 'fabric-api' } },
      { name: 'Clumps-fabric-26.4-26.4.1.jar', size: 84_000, source: { title: 'Clumps', versionNumber: '26.4.1', slug: 'clumps' } },
    ],
    client: [
      { name: 'sodium-fabric-0.9.4+mc26.4.jar', size: 1_200_000, source: { title: 'Sodium', versionNumber: '0.9.4+mc26.4', slug: 'sodium' } },
    ],
  };
  f.state.server.modSafety = modSafety;
  f.responses = {
    ...(f.responses ?? {}),
    searchMods: { value: { hits: [], total: 0, sort: 'downloads', sortScope: 'catalogue' } },
    undoModChange: { value: { restored: ['fabric-api-0.169.3+26.4.jar'] } },
  };
  return f;
}

export const SCENARIOS = [
  { name: 'mod-safety-fixed', async run(qa) {
    const { page } = qa;
    await qa.reset(f => fabricWorld(f, {
      undo: { available: true, savedAt: Date.now() - 60_000, server: ['fabric-api-0.169.3+26.4.jar'] },
      notice: {
        at: Date.now(),
        fixes: [
          'Updated Fabric Loader to 0.20.1 so your mods work',
          'Added Cloth Config API, which Better Statistics Screen needs',
          "Moved Sodium to the players' mods: it only runs in the game",
        ],
        problem: null,
      },
    }));
    await qa.open(); await qa.tab('mods-tab');
    await qa.show('#mod-safety');
    assert.equal(await qa.visible('#mod-safety'), true);
    assert.equal(await page.locator('#mod-safety').evaluate(el => el.classList.contains('is-fixed') && !el.classList.contains('is-problem')), true);
    assert.equal(await qa.text('#mod-safety-title'), 'Seed Hosting fixed this by itself');
    const items = await page.locator('#mod-safety-fixes li').allTextContents();
    assert.equal(items.length, 3);
    assert.match(items[0], /Updated Fabric Loader to 0\.20\.1 so your mods work\./);
    assert.match(items[1], /Added Cloth Config API, which Better Statistics Screen needs\./);
    assert.match(items[2], /Moved Sodium to the players' mods: it only runs in the game\./);
    assert.equal(await qa.visible('#mod-undo'), true);
    assert.equal(await page.locator('#mod-undo').isEnabled(), true);
    await qa.audit({ clip: CLIP, contrast: READ });
    await qa.shot('mod-safety-fixed');
  } },
  { name: 'mod-safety-problem', async run(qa) {
    const { page } = qa;
    await qa.reset(f => fabricWorld(f, {
      undo: { available: false, savedAt: null, server: [] },
      notice: {
        at: Date.now(),
        fixes: [],
        problem: 'Didn’t add Clumps 26.5.0: Clumps 26.5.0 needs Minecraft 26.5; this server runs 26.4. Nothing was changed — pick a version of Clumps made for this server.',
      },
    }));
    await qa.open(); await qa.tab('mods-tab');
    await qa.show('#mod-safety');
    assert.equal(await qa.visible('#mod-safety'), true);
    assert.equal(await page.locator('#mod-safety').evaluate(el => el.classList.contains('is-problem') && !el.classList.contains('is-fixed')), true);
    assert.equal(await qa.text('#mod-safety-title'), 'This change wasn’t made');
    assert.match(await qa.text('#mod-safety-text'), /Clumps 26\.5\.0 needs Minecraft 26\.5; this server runs 26\.4/);
    assert.equal(await page.locator('#mod-undo').isHidden(), true);
    await qa.audit({ clip: CLIP, contrast: READ });
    await qa.shot('mod-safety-problem');
  } },
  { name: 'mod-safety-undo-card', async run(qa) {
    const { page } = qa;
    await qa.reset(f => fabricWorld(f, {
      undo: { available: true, savedAt: Date.now() - 120_000, server: ['fabric-api-0.169.3+26.4.jar'] },
      notice: null,
    }));
    await qa.open(); await qa.tab('mods-tab');
    await qa.show('#mod-safety');
    assert.equal(await qa.visible('#mod-safety'), true);
    assert.equal(await page.locator('#mod-safety').evaluate(el => !el.classList.contains('is-problem') && !el.classList.contains('is-fixed')), true, 'undo-only card uses neutral style');
    assert.equal(await qa.text('#mod-safety-title'), 'Your mods changed since this world last started');
    assert.match(await qa.text('#mod-safety-text'), /put back the mods that last worked/);
    assert.equal(await page.locator('#mod-undo').isEnabled(), true);
    await qa.audit({ clip: CLIP, contrast: READ });
    await qa.shot('mod-safety-undo-card');
    // Running server disables the Undo button so it cannot be clicked mid-session.
    await page.evaluate(() => {
      const f = window.dashboardFixture.read();
      f.state.server.state = 'running'; f.state.server.processAlive = true;
      window.dashboardFixture.set(f); document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(() => document.querySelector('#mod-undo').disabled);
    // Stopped again: clicking Undo calls undoModChange and clears undo availability.
    await page.evaluate(() => {
      const f = window.dashboardFixture.read();
      f.state.server.state = 'offline'; f.state.server.processAlive = false;
      window.dashboardFixture.set(f); document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(() => !document.querySelector('#mod-undo').disabled);
    await page.locator('#mod-undo').click();
    await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'undoModChange'));
    assert.equal((await qa.calls('undoModChange')).length, 1);
  } },
  { name: 'mod-safety-error-banner-undo', async run(qa) {
    const { page } = qa;
    const startError = 'The server stopped while it was starting (exit code 1). Clumps and Fabric API need a newer Fabric Loader (0.20.1 or later); this server has 0.19.5. Press Start again so Seed Hosting can update Fabric Loader by itself, or remove Clumps and Fabric API in the Mods tab. The mods changed since this world last started: press “Undo the last mod change” in the Mods tab to put back the mods that worked.';
    await qa.reset(f => {
      fabricWorld(f, {
        undo: { available: true, savedAt: Date.now() - 120_000, server: ['fabric-api-0.169.3+26.4.jar'] },
        notice: null,
      });
      f.responses.startServer = { error: startError };
    });
    await qa.open();
    await page.locator('#start-server').click();
    await page.waitForFunction(() => !document.querySelector('#error-banner').hidden);
    assert.equal(await qa.visible('#error-banner'), true);
    assert.equal(await qa.visible('#error-undo-mods'), true, 'Undo button appears in the red banner after a mod crash');
    assert.equal(await page.locator('#error-undo-mods').isEnabled(), true);
    assert.match(await qa.text('#error-text'), /Clumps and Fabric API need a newer Fabric Loader \(0\.20\.1 or later\)/);
    assert.doesNotMatch(await qa.text('#error-text'), /AOTCache|\[warning\]\[aot\]/);
    await qa.audit({ clip: CLIP, contrast: READ });
    await qa.shot('mod-safety-error-banner-undo');
    // One-click undo right from the error banner calls undoModChange and dismisses the banner.
    await page.locator('#error-undo-mods').click();
    await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'undoModChange'));
    await page.waitForFunction(() => document.querySelector('#error-banner').hidden);
  } },
  { name: 'mod-safety-loader-busy', async run(qa) {
    const { page } = qa;
    await qa.reset(f => {
      fabricWorld(f, { undo: { available: false, savedAt: null, server: [] }, notice: null });
      f.holdCalls = ['startServer'];
    });
    await qa.open();
    await page.locator('#start-server').click();
    await page.waitForFunction(() => window.dashboardFixture.read().heldCalls?.startServer);
    try {
      await page.evaluate(() => {
        const f = window.dashboardFixture.read();
        f.state.busy = 'startServer: updating Fabric Loader to 0.20.1';
        window.dashboardFixture.set({ state: f.state });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForFunction(() => /Updating Fabric Loader to 0\.20\.1 so your mods work/.test(document.querySelector('#activity-message').textContent));
      assert.equal(await qa.text('#activity-message'), 'Updating Fabric Loader to 0.20.1 so your mods work…');
      assert.equal(await qa.text('#action-loading .loading-label'), 'Updating Fabric Loader to 0.20.1 so your mods work…');
      await qa.audit({ clip: [...CLIP, '#action-loading .loading-label'], contrast: { ...READ, '#action-loading .loading-label': 3.5 } });
      await qa.shot('mod-safety-loader-busy');
    } finally {
      await page.evaluate(() => window.dashboardFixture.releaseCall('startServer'));
    }
  } },
];

// ------------------------------------------------------------------ CLI
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const option = name => process.argv.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3);
  const root = option('profile-root');
  if (!root || !path.isAbsolute(root) || /[\0\r\n]/.test(root)) throw new Error('An explicit absolute disposable --profile-root is required');
  const shotsDir = option('shots-dir');
  const only = option('only');
  await mkdir(root, { recursive: true });
  if (shotsDir) await mkdir(shotsDir, { recursive: true });
  const { app, page, errors } = await launch(await mkdtemp(path.join(root, 'app-')));
  const failures = [];
  try {
    for (const size of SIZES) for (const theme of THEMES) {
      const qa = context({ app, page, root, size, theme, log: console.log });
      if (shotsDir) {
        const origShot = qa.shot;
        qa.shot = async (name) => {
          await page.waitForTimeout(150);
          const file = path.join(shotsDir, `${theme}-${size[0]}x${size[1]}-${name}.png`);
          await page.screenshot({ path: file });
          console.log('SCREENSHOT ' + file);
          return file;
        };
        void origShot;
      }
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
  else console.log('PASS: every mod safety state at 1000×700 and 1440×900, dark and light.');
  process.exit(process.exitCode ?? 0);
}
