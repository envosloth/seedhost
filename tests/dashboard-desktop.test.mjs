import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

// REAL main/preload/backend; isolated scratch profile. No server or network start.
const scratch = process.env.TMPDIR || process.env.TEMP || process.env.TMP;
if (!scratch) throw new Error('TMPDIR must identify the isolated Hermes scratch directory');
const launch = async () => {
  const root = await mkdtemp(path.join(scratch, 'seed-dashboard-window-'));
  const env = { ...process.env, SEEDHOST_TEST_LOOPBACK: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('dist/apps/desktop/main.js'), '--profile-root=' + root], env });
  const page = await app.firstWindow();
  await page.bringToFront();
  return { app, page, root };
};
const state = page => page.evaluate(() => window.seedhost.call('getWindowState'));

test('Setup X has an accessible name but no hover hint and closes the guide', async () => {
  const { app, page } = await launch();
  try {
    await page.waitForSelector('#splash', { state: 'hidden' });
    const close = page.getByRole('button', { name: 'Close setup guide', exact: true });
    await close.hover({ timeout: 5000 });
    await page.waitForTimeout(550);
    assert.equal(await page.locator('#seed-tooltip').isVisible(), false, 'no tooltip over the Setup X');
    assert.equal(await close.getAttribute('title'), null);
    await close.click();
    await page.waitForSelector('#setup-dialog', { state: 'hidden', timeout: 4000 });
  } finally { await app.close(); }
});

test('fresh launch opens a resizable borderless window; Maximize, F11, Escape and window button work', { timeout: 60000 }, async () => {
  const { app, page, root } = await launch();
  try {
    console.log('REAL Electron: inspect fresh resizable borderless window before renderer interaction');
    const initial = await state(page);
    assert.equal(initial.fullScreen, false, 'fresh BrowserWindow must start in resizable borderless mode');
    assert.equal(initial.maximized, false, 'fresh BrowserWindow must not force maximized');
    assert.equal(app.windows().length, 1);
    const resizable = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isResizable());
    assert.equal(resizable, true, 'the borderless window must remain resizable');
    await page.waitForFunction(() => document.querySelector('#splash').hidden);
    if (await page.locator('#setup-dialog').evaluate(d => d.open)) {
      await page.bringToFront(); await page.locator('#setup-later').click();
    }
    assert.equal(await page.locator('.window-controls .window-button').count(), 3, 'standard 3 window buttons only (no duplicate fullscreen button)');
    assert.equal(await page.locator('#window-mode').count(), 0, 'duplicate fullscreen button removed');
    await page.waitForFunction(() => document.querySelector('#window-maximize')?.dataset.mode === 'borderless');
    await mkdir(path.join(root, 'evidence'), { recursive: true });
    await page.screenshot({ path: path.join(root, 'evidence/borderless.png') });
    console.log('REAL Electron screenshot: ' + path.join(root, 'evidence/borderless.png'));
    await page.bringToFront(); await page.locator('#window-maximize').click();
    const toggle = page.locator('#window-maximize');
    await page.waitForFunction(() => document.querySelector('#window-maximize').dataset.mode === 'fullscreen', null, { timeout: 4000 });
    assert.equal((await state(page)).fullScreen, true);
    assert.equal(await toggle.getAttribute('aria-label'), 'Restore');
    assert.equal(await toggle.locator('svg:visible').count(), 1);
    await page.bringToFront(); await toggle.click();
    await page.waitForFunction(() => document.querySelector('#window-maximize').dataset.mode === 'borderless');
    assert.deepEqual(await state(page), { fullScreen: false, maximized: false });
    assert.equal(await toggle.getAttribute('aria-label'), 'Maximize');
    assert.equal(await toggle.locator('svg:visible').count(), 1);
    await page.bringToFront(); await page.keyboard.press('F11');
    await page.waitForFunction(() => document.querySelector('#window-maximize')?.dataset.mode === 'fullscreen');
    assert.equal((await state(page)).fullScreen, true);
    await page.bringToFront(); await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#window-maximize')?.dataset.mode === 'borderless');
    assert.equal((await state(page)).fullScreen, false);
    await page.bringToFront(); await page.keyboard.press('F11');
    await page.waitForFunction(() => document.querySelector('#window-maximize')?.dataset.mode === 'fullscreen');
    await page.bringToFront(); await page.keyboard.press('F11');
    await page.waitForFunction(() => document.querySelector('#window-maximize')?.dataset.mode === 'borderless');
    console.log('PASS REAL borderless → maximize → restore → F11 fullscreen → Escape → F11 toggle');
  } finally { app.process().kill(); await app.close().catch(() => {}); }
});
