// Visible Electron QA of the Backups tab (backup row actions, Delete with its inline confirm and result) and of
// "Free up space" (the preview by category, the result, and "nothing to free") in a world and in App settings →
// Storage. Real renderer in a real Electron window through the TEST-ONLY bridge tools/dashboard-fixture-preload.cjs
// (canned IPC replies; no backend, files or network). Screenshots are saved for a person to look at.
// Usage: node tools/desktop-backups-space-check.mjs --profile-root=<absolute disposable dir> --out=<dir>
//        [--phase=before|after] [--sizes=1000x700,1440x900] [--themes=dark,light] [--reduced-motion]
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, context } from './desktop-feature-qa-check.mjs';

const MB = 1024 * 1024;
const id = c => c.repeat(64);
export const BACKUPS = [
  { id: id('1'), parentId: id('2'), current: true, bytes: 312 * MB, fileCount: 1834, pinned: false, manual: false, note: null, deleteBlock: 'current' },
  { id: id('2'), parentId: id('3'), current: false, bytes: 309 * MB, fileCount: 1830, pinned: true, manual: true, note: null, deleteBlock: 'pinned' },
  { id: id('3'), parentId: id('4'), current: false, bytes: 301 * MB, fileCount: 1822, pinned: false, manual: false, note: null, deleteBlock: null },
  { id: id('4'), parentId: null, current: false, bytes: 298 * MB, fileCount: 1820, pinned: false, manual: false, note: null, deleteBlock: 'group' },
];
export const SCAN = {
  scope: 'world', serverId: 'alpha', totalBytes: 0,
  categories: [
    { id: 'old-backups', bytes: 41 * MB, items: 2, selected: true },
    { id: 'unused-store', bytes: 12 * MB, items: 340, selected: true },
    { id: 'old-server-copies', bytes: 297 * MB, items: 1, selected: true },
    { id: 'unfinished', bytes: 3 * MB, items: 2, selected: true },
    { id: 'mod-downloads', bytes: 0, items: 0, selected: true },
    { id: 'java-runtimes', bytes: 103 * MB, items: 1, selected: false },
    { id: 'old-updates', bytes: 0, items: 0, selected: true },
    { id: 'old-logs', bytes: 6 * MB, items: 14, selected: true },
    { id: 'startup-cache', bytes: 883 * MB, items: 8, selected: true },
  ],
};
SCAN.totalBytes = SCAN.categories.reduce((sum, c) => sum + c.bytes, 0);
const NOTHING = { ...SCAN, categories: SCAN.categories.map(c => ({ ...c, bytes: 0, items: 0 })), totalBytes: 0 };
const FREED = { freedBytes: 1242 * MB, categories: [] };

const option = name => process.argv.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3);
const parseSizes = v => (v ?? '1000x700,1440x900').split(',').map(s => s.split('x').map(Number));

async function backupsTab(qa, responses) {
  await qa.reset(f => { f.responses = { ...(f.responses ?? {}), ...responses }; });
  await qa.open('alpha');
  await qa.tab('backups-tab');
  // The list was read at start-up, before the canned reply was set: read it again, as a person pressing Refresh would.
  await page_(qa).locator('#refresh-snapshots').click();
  await page_(qa).waitForFunction(n => document.querySelectorAll('#snapshot-list li').length === n, responses.listSnapshots?.value?.length ?? 1);
}
const page_ = qa => qa.page;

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
        await mkdir(out, { recursive: true }); await page.screenshot({ path: file }); shots.push(file); log('SCREENSHOT ' + file); return file;
      };
      // 1. The Backups tab with a current, a pinned, an ordinary and a group-held backup.
      await backupsTab(qa, { listSnapshots: { value: BACKUPS }, scanStorage: { value: SCAN }, freeUpSpace: { value: FREED }, deleteSnapshot: { value: { freedBytes: 4 * MB, backupBytes: 301 * MB } } });
      await page.locator('#snapshot-list li').first().waitFor();
      await qa.show('#snapshot-list');
      await shot('backups-list');
      if (phase === 'before') {
        await page.locator('#clean-up').scrollIntoViewIfNeeded(); await shot('backups-actions');
        await page.locator('#settings-tab').click(); await page.waitForTimeout(300); await shot('settings');
        continue;
      }
      // Row actions: Delete on every row; blocked ones say why on hover/focus and stay reachable by keyboard.
      const rows = page.locator('#snapshot-list li');
      assert.equal(await rows.count(), 4);
      for (const [index, want] of [[0, /current/i], [1, /unpin/i], [3, /group/i]]) {
        const button = rows.nth(index).locator('button[data-delete-snapshot]');
        assert.equal(await button.getAttribute('aria-disabled'), 'true');
        assert.match(await button.getAttribute('data-hint'), want);
      }
      const free = rows.nth(2).locator('button[data-delete-snapshot]');
      assert.notEqual(await free.getAttribute('aria-disabled'), 'true');
      await rows.nth(1).locator('button[data-delete-snapshot]').focus();
      await page.locator('#seed-tooltip').waitFor({ state: 'visible', timeout: 1500 });
      await shot('backups-delete-blocked-hint');
      await page.keyboard.press('Escape');
      await free.click();
      await page.locator('#snapshot-list .snapshot-delete-confirm').waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.dataset?.confirmDelete ?? null), id('3'), 'focus moves to the confirm button');
      await shot('backups-delete-confirm');
      await page.evaluate(remaining => {
        const f = window.dashboardFixture.read();
        f.responses = { ...(f.responses ?? {}), listSnapshots: { value: remaining } };
        window.dashboardFixture.set(f);
      }, BACKUPS.filter(b => b.id !== id('3')));
      await page.locator('#snapshot-list [data-confirm-delete]').click();
      await page.waitForFunction(() => /Freed/.test(document.getElementById('backup-policy-feedback').textContent));
      await page.waitForFunction(() => document.querySelectorAll('#snapshot-list li').length === 3);
      assert.match(await qa.text('#backup-policy-feedback'), /Freed 4\.0 MB.*share/i);
      const deleteCalls = await qa.calls('deleteSnapshot');
      assert.deepEqual(deleteCalls.at(-1).payload, { id: 'alpha', snapshotId: id('3') });
      await shot('backups-delete-result');

      // 2. Free up space: preview by category, untick one, confirm, result.
      await page.locator('#clean-up').click();
      await page.locator('#free-space-panel [data-category="startup-cache"]').waitFor();
      assert.deepEqual((await qa.calls('scanStorage')).at(-1).payload, { scope: 'world' });
      await qa.show('#free-space-panel');
      await shot('free-space-preview');
      for (const row of await page.locator('#free-space-panel .free-space-row').all()) {
        const size = row.locator('.free-space-size');
        const fits = await size.evaluate(el => el.scrollWidth <= el.clientWidth + 1);
        assert.ok(fits, 'sizes are never cut short');
      }
      await page.locator('#free-space-panel [data-category="old-logs"] input').uncheck();
      await page.locator('#free-space-confirm').click();
      await page.waitForFunction(() => /Freed/.test(document.getElementById('free-space-result')?.textContent ?? ''));
      const freeCalls = await qa.calls('freeUpSpace');
      assert.deepEqual(freeCalls.at(-1).payload, { scope: 'world', categories: ['old-backups', 'unused-store', 'old-server-copies', 'unfinished', 'startup-cache'] });
      await shot('free-space-result');

      // 3. Nothing to free.
      await backupsTab(qa, { listSnapshots: { value: BACKUPS.slice(0, 1) }, scanStorage: { value: NOTHING } });
      await page.locator('#clean-up').click();
      await page.waitForFunction(() => /Nothing to free/i.test(document.getElementById('free-space-panel')?.textContent ?? ''));
      await qa.show('#free-space-panel');
      await shot('free-space-nothing');

      // 4. App settings → Storage: the same preview, app-wide.
      await qa.reset(f => { f.responses = { scanStorage: { value: { ...SCAN, scope: 'app', serverId: null } }, freeUpSpace: { value: FREED } }; });
      await page.locator('#settings-tab').click();
      await page.locator('#settings-cat-storage').click();
      await page.locator('#settings-free-space').click();
      await page.locator('#settings-free-space-panel [data-category="startup-cache"]').waitFor();
      assert.deepEqual((await qa.calls('scanStorage')).at(-1).payload, { scope: 'app' });
      await shot('settings-storage-preview');
      await page.locator('#settings-free-space-panel .free-space-confirm').click();
      await page.waitForFunction(() => /Freed/.test(document.querySelector('#settings-free-space-panel .free-space-result')?.textContent ?? ''));
      await shot('settings-storage-result');
    }
    assert.deepEqual(errors, [], 'no renderer errors');
  } finally { await app.close(); }
  return shots;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = option('profile-root'); const out = option('out');
  if (!root || !path.isAbsolute(root) || !out) { console.error('Usage: --profile-root=<absolute dir> --out=<dir>'); process.exit(2); }
  const shots = await run({ root, out, phase: option('phase') ?? 'after', sizes: parseSizes(option('sizes')), themes: (option('themes') ?? 'dark,light').split(','), reducedMotion: process.argv.includes('--reduced-motion') });
  console.log(`OK ${shots.length} screenshots in ${out}`);
}
