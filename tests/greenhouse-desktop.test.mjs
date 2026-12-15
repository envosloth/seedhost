import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { launch, context } from '../tools/desktop-feature-qa-check.mjs';
import { empty, solo } from '../tools/redesign-baseline.mjs';

test('Home softens only the background scenery, including the first-run grove', async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 'seed-scenery-'));
  const { app, page, errors } = await launch(root);
  try {
    const qa = context({ app, page, root, size: [1000, 700], theme: 'light' });
    for (const [state, selector] of [[empty, '#server-empty'], [solo, '.server-card-top']]) {
      await qa.reset(state);
      const surface = page.locator(selector).first();
      await surface.waitFor({ timeout: 4000 });
      const [background, foreground] = await surface.evaluate(node => [
        getComputedStyle(node, '::before').filter, getComputedStyle(node).filter,
      ]);
      const radius = Number(/^blur\(([\d.]+)px\)$/.exec(background)?.[1]);
      assert.ok(radius > 2 && radius <= 3, `${selector} needs a softer landscape, got ${background}`);
      assert.equal(foreground, 'none');
    }
    const overlays = await page.locator('.server-card-top :is(.server-card-art, .hosting-indicator)').evaluateAll(nodes =>
      nodes.map(node => getComputedStyle(node).filter));
    assert.ok(overlays.length && overlays.every(filter => filter === 'none'));
    assert.deepEqual(errors, []);
  } finally { await app.close(); }
});

test('the library uses a dozen local landscapes and keeps each one on rename and reorder', async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 'seed-panoramas-'));
  const { app, page, errors } = await launch(root);
  try {
    const qa = context({ app, page, root, size: [1000, 700], theme: 'dark' });
    const readScenes = () => page.locator('#server-list .server-row').evaluateAll(rows => Object.fromEntries(rows.map(row => {
      const image = getComputedStyle(row.querySelector('.server-card-top'), '::before').backgroundImage;
      return [row.dataset.id, image];
    })));
    await qa.reset(f => {
      empty(f);
      f.state.servers = Array.from('abcdefghijkl', ch => ({ id: `demo${ch}`, name: `Hills ${ch}`, state: 'offline', configured: true }));
    });
    const scenes = await readScenes();
    assert.equal(new Set(Object.values(scenes)).size, 12);
    await page.evaluate(() => {
      const f = window.dashboardFixture.read();
      f.state.servers.reverse()[0].name = 'Renamed';
      window.dashboardFixture.set(f);
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.getByRole('button', { name: 'Open Renamed', exact: true }).waitFor();
    assert.deepEqual(await readScenes(), scenes);
    assert.deepEqual(errors, []);
  } finally { await app.close(); }
});

test('Home distinguishes worlds without photos and keeps copyable addresses readable', async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 'seed-home-'));
  const { app, page, errors } = await launch(root);
  try {
    const qa = context({ app, page, root, size: [1000, 700], theme: 'dark' });
    await qa.reset(solo);
    assert.equal(await page.locator('#profile-avatar svg:visible').count(), 1, 'signed-out profile shows a person, not a dot');
    const rows = page.locator('#server-list .server-row');
    await rows.first().waitFor();
    const scenes = await rows.evaluateAll(items => items.map(row => getComputedStyle(row.querySelector('.server-card-top'), '::before').backgroundImage));
    assert.ok(scenes.length >= 2);
    assert.notEqual(scenes[0], scenes[1]);
    for (const scene of scenes) assert.match(scene, /url\(/);
    const art = rows.first().locator('.server-card-top');
    const scenery = () => art.evaluate(node => {
      const style = getComputedStyle(node, '::before');
      return [style.transform, style.transitionDuration];
    });
    const bounds = await art.boundingBox();
    await art.hover();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.server-card-top'), '::before').transform !== 'none', null, { timeout: 2000 });
    assert.deepEqual(await art.boundingBox(), bounds, 'only the scenery moves');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.deepEqual(await scenery(), ['none', '0s']);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => document.documentElement.dataset.motion = 'reduced');
    assert.deepEqual(await scenery(), ['none', '0s']);
    const widths = await page.locator('.server-address-value:visible').evaluateAll(nodes => nodes.map(n => n.scrollWidth <= n.clientWidth));
    assert.ok(widths.length && widths.every(Boolean));
    const worlds = page.locator('#server-list').getByRole('listitem');
    assert.equal(await worlds.count(), scenes.length, 'world cards retain list semantics');
    const open = worlds.first().getByRole('button', { name: 'Open Mossy Hollow' });
    await open.focus();
    await page.keyboard.press('Enter');
    await page.locator('body.in-workspace').waitFor({ timeout: 4000 });
    assert.deepEqual(errors, []);
  } finally { await app.close(); }
});
