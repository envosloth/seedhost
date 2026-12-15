import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import path from 'node:path';
import { launch, context } from '../tools/desktop-feature-qa-check.mjs';

async function open(t, size = [1000, 700], theme = 'dark') {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'polish-'));
  const { app, page, errors } = await launch(root);
  t.after(async () => { await app.close(); assert.deepEqual(errors, []); });
  const qa = context({ app, page, root, size, theme });
  await qa.reset();
  return { page, qa, root };
}

test('Background colours restyle the whole app independently of the accent and persist', async t => {
  const { page, qa } = await open(t);
  await page.locator('#settings-tab').click();
  await page.locator('#settings-cat-appearance').click();
  assert.equal(await page.locator('#appearance-background input[type=radio]').count(), 4);
  const before = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--c-canvas').trim());
  const accentBefore = await page.evaluate(() => document.documentElement.dataset.accent);
  await page.locator('#appearance-background input[value="slate"]').check();
  const after = await page.evaluate(() => ({ bg: document.documentElement.dataset.background, canvas: getComputedStyle(document.documentElement).getPropertyValue('--c-canvas').trim(), accent: document.documentElement.dataset.accent }));
  assert.equal(after.bg, 'slate');
  assert.notEqual(after.canvas, before);
  assert.equal(after.accent, accentBefore);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.background), 'slate');
  await page.locator('#settings-tab').click();
  await page.locator('#settings-cat-appearance').click();
  await page.locator('#reset-appearance').click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.background), 'moss');
  await qa.reset();
});

test('Notifications close from the X, Escape and an outside click, and the X hint never sticks', async t => {
  const { page } = await open(t);
  const dialog = page.locator('#notifications-dialog');
  const tip = page.locator('#seed-tooltip');
  const openIt = async () => {
    await page.locator('#notifications-open').click();
    await dialog.waitFor({ state: 'visible' });
  };
  await openIt();
  assert.equal(await page.locator('#notifications-close').getAttribute('data-hint'), 'Close notifications');
  const sidebarWidth = await page.locator('.sidebar').evaluate(el => el.getBoundingClientRect().width);
  const popup = await dialog.boundingBox();
  assert.ok(popup.x >= sidebarWidth, 'notifications pop up beside the bell, not centered on the screen');
  await page.locator('#notifications-close').hover();
  await page.waitForTimeout(520);
  await page.locator('#notifications-close').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await tip.isVisible(), false, 'tooltip must not remain after closing');
  await page.waitForTimeout(420);
  assert.equal(await tip.isVisible(), false);
  await openIt();
  await page.mouse.click(8, 8);
  await dialog.waitFor({ state: 'hidden' });
  await openIt();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
});

test('Notifications close animation exists in CSS and respects reduced motion', async t => {
  const css = await readFile(new URL('../apps/desktop/polish.css', import.meta.url), 'utf8');
  assert.match(css, /#notifications-dialog[^\n]*\.is-closing\s*\{[^}]*animation:\s*notif-out/);
  assert.match(css, /prefers-reduced-motion/);
  const main = await readFile(new URL('../apps/desktop/main.ts', import.meta.url), 'utf8');
  assert.match(main, /icon\.ico/, 'Windows tray and window use the multi-size ICO');
});

test('Setup guide shares the UI hints switch with Settings and applies it immediately', async t => {
  const { page } = await open(t);
  await page.locator('#nav-setup').click();
  const setupHints = page.locator('#setup-ui-hints');
  await setupHints.waitFor();
  assert.equal(await setupHints.isChecked(), true);
  await setupHints.uncheck();
  assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-hints-off')), true);
  assert.equal(await page.evaluate(() => localStorage.getItem('seedhost.uiHints')), 'off');
  await setupHints.check();
  assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-hints-off')), false);
  await page.locator('#setup-save-close').click();
  await page.locator('#settings-tab').click(); await page.locator('#settings-cat-appearance').click();
  await page.locator('#ui-hints').uncheck();
  assert.equal(await setupHints.isChecked(), false);
  assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-hints-off')), true);
});

test('Storage has a short cleanup action, a cache-only button and a data-location control', async t => {
  const { page } = await open(t);
  await page.locator('#settings-tab').click(); await page.locator('#settings-cat-storage').click();
  assert.equal(await page.locator('#settings-free-space').innerText(), 'Review space');
  await page.evaluate(() => window.dashboardFixture.set({
    responses: {
      dataLocationInfo: { value: { current: 'C:\\Users\\Demo\\AppData\\Roaming\\SeedHost', defaultPath: 'C:\\Users\\Demo\\AppData\\Roaming\\SeedHost' } },
      scanStorage: { value: { scope: 'app', categories: [{ id: 'startup-cache', bytes: 2048, items: 1, selected: false }, { id: 'old-backups', bytes: 4096, items: 2, selected: false }] } },
      freeUpSpace: { value: { scope: 'app', freedBytes: 2048, categories: [{ id: 'startup-cache', freedBytes: 2048 }] } },
    },
  }));
  await page.locator('#settings-cat-appearance').click(); await page.locator('#settings-cat-storage').click();
  await page.waitForFunction(() => document.querySelector('#data-location-path').textContent.includes('SeedHost'));
  await page.locator('#settings-clear-cache').click();
  await page.getByText('Cleared 2 KB of cache').waitFor();
  const call = await page.evaluate(() => window.dashboardFixture.read().calls.filter(c => c.method === 'freeUpSpace').pop());
  assert.deepEqual(call.payload, { scope: 'app', categories: ['startup-cache'] });
});

test('Minimize when I start server is saved and only explicit start actions hide the window', async t => {
  const { page } = await open(t);
  await page.locator('#settings-tab').click(); await page.locator('#settings-cat-app').click();
  const toggle = page.locator('#minimize-on-start');
  assert.equal(await toggle.isChecked(), false);
  await toggle.check();
  assert.equal(await page.evaluate(() => localStorage.getItem('seedhost.minimizeOnServerStart')), 'on');
  await page.reload(); await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.locator('#settings-tab').click(); await page.locator('#settings-cat-app').click();
  assert.equal(await page.locator('#minimize-on-start').isChecked(), true);
  const source = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  assert.match(source, /minimizeOnServerStart && \(method === 'startServer' \|\| method === 'startGroup'\)[^\n]*windowMinimize/, 'only explicit start actions hide the window');
});

test('Home join address shows a copy icon inside a refined address card', async t => {
  const { page } = await open(t);
  const hasCard = await page.locator('.server-card-address:not(:has(.server-address-missing))').count();
  if (hasCard) assert.equal(await page.locator('.server-card-address .server-address-copy').count() >= 1, true);
  const icon = await page.evaluate(() => [...document.styleSheets].flatMap(s => [...s.cssRules]).some(r => r.selectorText === '.home-library .server-card-address .server-address-copy::before' && /data:image\/svg/.test(r.style.mask || r.style.webkitMask || '')));
  assert.equal(icon, true, 'copy control has a CSS-masked copy icon');
});
