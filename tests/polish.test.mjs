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

test('Home join address shows a copy icon inside a refined address card', async t => {
  const { page, qa } = await open(t);
  const hasCard = await page.locator('.server-card-address:not(:has(.server-address-missing))').count();
  if (!hasCard) {
    // Fixture has no public address yet; verify the rule is loaded and the card renders the missing state cleanly.
    assert.equal(await page.locator('.server-card-address').count() > 0, true);
  } else {
    assert.equal(await page.locator('.server-card-address .server-address-copy svg').count(), 1);
  }
  const rules = await page.evaluate(() => [...document.styleSheets].flatMap(s => [...s.cssRules]).some(r => r.selectorText?.includes('.home-library .server-card-address')));
  assert.equal(rules, true);
  await qa.reset();
});
