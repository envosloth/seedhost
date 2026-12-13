import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { launch, context } from '../tools/desktop-feature-qa-check.mjs';
import { solo } from '../tools/redesign-baseline.mjs';

test('Home distinguishes worlds without photos and keeps copyable addresses readable', async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 'seed-home-'));
  const { app, page, errors } = await launch(root);
  try {
    const qa = context({ app, page, root, size: [1000, 700], theme: 'dark' });
    await qa.reset(solo);
    assert.equal(await page.locator('#profile-avatar svg:visible').count(), 1, 'signed-out profile shows a person, not a dot');
    const rows = page.locator('#server-list .server-row');
    await rows.first().waitFor();
    const scenes = await rows.evaluateAll(items => items.map(row => getComputedStyle(row.querySelector('.server-card-top')).backgroundImage));
    assert.ok(scenes.length >= 2);
    assert.notEqual(scenes[0], scenes[1]);
    for (const scene of scenes) assert.match(scene, /url\(/);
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
