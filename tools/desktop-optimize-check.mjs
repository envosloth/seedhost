// Visible Electron QA for "Optimize server": the Optimize button on Overview & Settings, hardware-aware preview
// (memory, Java, settings, performance mods, skipped mods, Vanilla → Fabric switch), live progress step text,
// measured result summary, and inline Undo confirmation. Real renderer in a real Electron window through the
// TEST-ONLY bridge tools/dashboard-fixture-preload.cjs.
// Usage: node tools/desktop-optimize-check.mjs --profile-root=<absolute disposable dir> --out=<dir>
//        [--phase=before|after] [--sizes=1000x700,1440x900] [--themes=dark,light] [--reduced-motion]
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, context } from './desktop-feature-qa-check.mjs';

const option = name => process.argv.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3);
const parseSizes = v => (v ?? '1000x700,1440x900').split(',').map(s => s.split('x').map(Number));

export const FABRIC_PLAN = {
  serverId: 'alpha',
  hardware: { logicalCores: 12, totalMiB: 16384, freeMiB: 9200, disk: 'ssd', javaMajor: 25, summary: '12 threads · 16 GB · SSD · Java 25', tier: 'high' },
  collector: null,
  loader: 'fabric',
  gameVersion: '1.21.1',
  changes: [
    { id: 'memory', group: 'memory', scope: 'pc', title: 'Memory 2 GB → 4 GB', notice: null, caution: null, hint: 'Sized for Fabric with 8 mods on this PC.' },
    { id: 'java', group: 'java', scope: 'pc', title: 'Java tuned for 4 GB (G1)', notice: null, caution: null, hint: 'Garbage collection tuned for steady ticks: fewer lag spikes.' },
    { id: 'property:simulation-distance', group: 'game', scope: 'world', title: 'Simulation distance 10 → 8', notice: 'Farms and mobs past 8 chunks pause', caution: null, hint: 'Fewer chunks tick around each player.' },
    { id: 'property:sync-chunk-writes', group: 'game', scope: 'world', title: 'Faster chunk saving', notice: null, caution: 'A power cut can lose the last few seconds', hint: 'Saves chunks without waiting on the disk, like Paper does.' },
    { id: 'mod:gvQqBUqZ', group: 'mods', scope: 'world', title: 'Add Lithium', notice: null, caution: null, hint: 'Faster game logic: mobs, blocks, physics. Same gameplay. Server only: players don’t need it.' },
    { id: 'mod:uXXizFIs', group: 'mods', scope: 'world', title: 'Add FerriteCore', notice: null, caution: null, hint: 'Uses much less memory. Server only: players don’t need it.' },
  ],
  skipped: [
    { title: 'C2ME', reason: 'Left out: can clash with other mods’ world generation' },
  ],
  present: ['ModernFix'],
  fabricOffer: null,
  measure: { supported: true },
  optimized: null,
  backupName: 'Before optimizing',
  signature: 'a'.repeat(64),
};

export const VANILLA_PLAN = {
  ...FABRIC_PLAN,
  loader: 'vanilla',
  changes: FABRIC_PLAN.changes.filter(c => c.group !== 'mods'),
  skipped: [],
  present: [],
  fabricOffer: { mods: ['Lithium', 'FerriteCore', 'ModernFix', 'C2ME', 'ScalableLux'] },
  signature: 'b'.repeat(64),
};

export const VANILLA_WITH_FABRIC_PLAN = {
  ...VANILLA_PLAN,
  changes: [
    { id: 'loader:fabric', group: 'loader', scope: 'world', title: 'Switch to Fabric', notice: 'Players join with their normal game', caution: null, hint: 'Keeps your world. Fabric runs the performance mods below.' },
    ...FABRIC_PLAN.changes,
  ],
  fabricOffer: null,
  signature: 'c'.repeat(64),
};

export const OPTIMIZE_RESULT = {
  backupSnapshotId: '1'.repeat(64),
  backupName: 'Before optimizing',
  summary: 'Ticks 38% faster · uses 1.1 GB less memory · starts 4 s sooner',
  before: { startSeconds: 18.4, mspt: 14.2, memoryMiB: 2850 },
  after: { startSeconds: 14.1, mspt: 8.8, memoryMiB: 1720 },
  applied: ['Memory 2 GB → 4 GB', 'Java tuned for 4 GB (G1)', 'Simulation distance 10 → 8', 'Faster chunk saving', 'Added Lithium', 'Added FerriteCore'],
  skipped: FABRIC_PLAN.skipped,
  testStart: { ok: true, seconds: 14.1 },
};

export const AFTER_PLAN = {
  ...FABRIC_PLAN,
  changes: [],
  optimized: {
    at: Date.now(),
    canUndo: true,
    here: true,
    summary: OPTIMIZE_RESULT.summary,
    before: OPTIMIZE_RESULT.before,
    after: OPTIMIZE_RESULT.after,
  },
  signature: 'd'.repeat(64),
};

export async function run({ root, out, phase = 'after', sizes = parseSizes(), themes = ['dark', 'light'], reducedMotion = false, log = console.log }) {
  const { app, page, errors } = await launch(root);
  const shots = [];
  try {
    if (reducedMotion) await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const size of sizes) for (const theme of themes) {
      const qa = context({ app, page, root: null, size, theme, log });
      const shot = async name => {
        await page.waitForTimeout(200);
        const file = path.join(out, `${theme}-${size[0]}x${size[1]}${reducedMotion ? '-reduced' : ''}-${name}.png`);
        await mkdir(out, { recursive: true });
        await page.screenshot({ path: file });
        shots.push(file);
        log('SCREENSHOT ' + file);
        return file;
      };

      await qa.reset(f => {
        f.responses = {
          ...(f.responses ?? {}),
          previewOptimize: { value: FABRIC_PLAN },
          optimizeServer: { value: OPTIMIZE_RESULT },
          undoOptimize: { value: { backupName: 'Before undoing Optimize', restored: 4, kept: [], launchSettings: true } },
        };
      });
      await qa.open('alpha');
      await shot('overview');
      await qa.tab('server-settings-tab');
      await shot('settings');
      if (phase === 'before') continue;

      // 1. Overview shortcut button stands out (primary + icon) and opens Settings to load the Optimize preview.
      await qa.tab('operate-tab');
      assert.equal(await page.locator('#overview-optimize').isVisible(), true);
      assert.equal(await page.locator('#overview-optimize').evaluate(el => el.classList.contains('button-primary') && el.querySelectorAll('svg.icon').length === 1), true);
      assert.equal(await page.locator('#overview-optimized-badge').isHidden(), true);
      await page.locator('#overview-optimize').click();
      await page.locator('#optimize-preview:not([hidden])').waitFor();
      assert.match(await qa.text('#optimize-hardware'), /12 threads · 16 GB · SSD · Java 25/);
      assert.equal(await page.locator('#optimize-changes-list li').count(), FABRIC_PLAN.changes.length);
      assert.match(await qa.text('#optimize-changes-list'), /Simulation distance 10 → 8/);
      assert.match(await qa.text('#optimize-changes-list'), /Farms and mobs past 8 chunks pause/);
      assert.match(await qa.text('#optimize-changes-list'), /A power cut can lose the last few seconds/);
      assert.match(await qa.text('#optimize-changes-list'), /Add Lithium/);
      assert.equal(await page.locator('#optimize-skipped').isVisible(), true);
      await qa.show('#optimize-card');
      await shot('optimize-preview');

      // 2. Vanilla world offers switching to Fabric; toggling updates preview with Switch to Fabric + mods.
      await qa.reset(f => {
        f.responses = { ...(f.responses ?? {}), previewOptimize: { value: VANILLA_PLAN } };
      });
      await qa.open('alpha');
      await qa.tab('server-settings-tab');
      await page.locator('#optimize-preview-btn').click();
      await page.locator('#optimize-fabric-offer:not([hidden])').waitFor();
      assert.match(await qa.text('#optimize-fabric-offer'), /Switch to Fabric/);
      await qa.show('#optimize-card');
      await shot('optimize-vanilla-offer');
      await page.evaluate(next => {
        const f = window.dashboardFixture.read();
        f.responses = { ...(f.responses ?? {}), previewOptimize: { value: next } };
        window.dashboardFixture.set(f);
      }, VANILLA_WITH_FABRIC_PLAN);
      await page.locator('#optimize-switch-fabric').check();
      await page.waitForFunction(() => document.querySelector('#optimize-changes-list')?.textContent?.includes('Switch to Fabric'));
      const previewCalls = await qa.calls('previewOptimize');
      assert.deepEqual(previewCalls.at(-1).payload, { id: 'alpha', switchToFabric: true });

      // 3. Apply optimize: progress state while held, then measured result + Undo confirm.
      await qa.reset(f => {
        f.responses = {
          ...(f.responses ?? {}),
          previewOptimize: { value: FABRIC_PLAN },
          optimizeServer: { value: OPTIMIZE_RESULT },
          undoOptimize: { value: { backupName: 'Before undoing Optimize', restored: 4, kept: [], launchSettings: true } },
        };
        f.holdCalls = ['optimizeServer'];
      });
      await qa.open('alpha');
      await qa.tab('server-settings-tab');
      await page.locator('#optimize-preview-btn').click();
      await page.locator('#optimize-apply-btn:not([hidden])').waitFor();
      await page.evaluate(afterPlan => {
        const f = window.dashboardFixture.read();
        window.dashboardFixture.set({ responses: { ...(f.responses ?? {}), previewOptimize: { value: afterPlan } } });
      }, AFTER_PLAN);
      await page.locator('#optimize-apply-btn').click();
      await page.waitForFunction(() => window.dashboardFixture.read().heldCalls?.optimizeServer);
      await page.evaluate(() => {
        const f = window.dashboardFixture.read();
        f.state.busy = 'optimizeServer: measuring after';
        window.dashboardFixture.set({ state: f.state });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForFunction(() => /Measuring performance after/i.test(document.getElementById('optimize-progress-text')?.textContent ?? ''));
      await qa.show('#optimize-card');
      await shot('optimize-progress');
      await page.evaluate(() => {
        const f = window.dashboardFixture.read();
        f.state.busy = null;
        window.dashboardFixture.set({ state: f.state });
        window.dashboardFixture.releaseCall('optimizeServer');
      });
      await page.locator('#optimize-result:not([hidden])').waitFor();
      assert.match(await qa.text('#optimize-result-gain'), /Ticks 38% faster · uses 1\.1 GB less memory · starts 4 s sooner/);
      assert.equal(await page.locator('#optimize-undo-btn').isVisible(), true);
      assert.equal(await page.locator('#optimize-preview-btn').isHidden(), true, 'Optimize button hides in Settings once optimized');
      assert.equal(await page.locator('#optimize-done-badge').isVisible(), true, 'Quiet Optimized badge is shown in Settings');
      const optCalls = await qa.calls('optimizeServer');
      assert.deepEqual(optCalls.at(-1).payload, { id: 'alpha', switchToFabric: false, signature: FABRIC_PLAN.signature });
      await qa.show('#optimize-card');
      await shot('optimize-result');

      // On Overview too, Optimize is hidden and replaced by a quiet Optimized status badge.
      await qa.tab('operate-tab');
      assert.equal(await page.locator('#overview-optimize').isHidden(), true, 'Optimize button hides on Overview once optimized');
      assert.equal(await page.locator('#overview-optimized-badge').isVisible(), true, 'Quiet Optimized badge shows on Overview');
      await shot('overview-optimized');
      await qa.tab('server-settings-tab');

      // 4. Undo asks inline (never native confirm), calls undoOptimize, and restores the Optimize buttons.
      await page.locator('#optimize-undo-btn').click();
      await page.locator('#optimize-undo-confirm:not([hidden])').waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'optimize-undo-yes');
      await shot('optimize-undo-confirm');
      await page.locator('#optimize-undo-yes').click();
      await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'undoOptimize'));
      assert.deepEqual((await qa.calls('undoOptimize')).at(-1).payload, { id: 'alpha' });
      await page.waitForFunction(() => /undone/i.test(document.getElementById('optimize-result-title')?.textContent ?? ''));
      assert.equal(await page.locator('#optimize-preview-btn').isVisible(), true, 'Optimize button returns in Settings after Undo');
      await qa.tab('operate-tab');
      assert.equal(await page.locator('#overview-optimize').isVisible(), true, 'Optimize button returns on Overview after Undo');
    }
    assert.deepEqual(errors, [], 'no renderer errors');
  } finally {
    await app.close();
  }
  return shots;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = option('profile-root');
  const out = option('out');
  if (!root || !path.isAbsolute(root) || !out) { console.error('Usage: --profile-root=<absolute dir> --out=<dir>'); process.exit(2); }
  const shots = await run({
    root,
    out,
    phase: option('phase') ?? 'after',
    sizes: parseSizes(option('sizes')),
    themes: (option('themes') ?? 'dark,light').split(','),
    reducedMotion: process.argv.includes('--reduced-motion'),
  });
  console.log(`OK ${shots.length} screenshots in ${out}`);
}
