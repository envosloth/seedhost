import test from 'node:test';
import assert from 'node:assert/strict';
import { renderer, appState, server, settled } from '../tools/ui-renderer-fixture.mjs';
import { openSelectedServer } from '../tools/desktop-test-setup.mjs';

// TEST-ONLY bridge: an 8 GB PC. The slider ends at 8 GB and its track shows too little / recommended / too much.
const eightGB = () => ({ ...appState(server()), system: { totalMemoryMiB: 8192 } });
const zones = [[1024, 'low', /Too little/], [2048, 'good', /Recommended/], [4096, 'good', /Recommended/], [6144, 'high', /Too much/], [8192, 'high', /Too much/]];

test('setup Memory slider stops at this PC\'s memory and labels too little, recommended and too much', async t => {
  const page = await renderer(t, eightGB());
  await page.locator('#nav-setup').click();
  await page.locator('[data-setup-step="runtime"]').click(); await settled(page);
  const slider = page.locator('#setup-runtime-memory');
  assert.equal(await slider.getAttribute('max'), '8192', 'cannot go past the 8 GB this PC has');
  assert.match(await page.locator('#setup-memory-help').textContent(), /This PC has 8 GB.*Recommended: 2–4 GB/s);
  assert.equal(await page.locator('.ram-presets[data-ram-target="setup-runtime-memory"] [data-ram="12288"]').isDisabled(), true, '12 GB preset is more than this PC has');
  assert.equal(await page.locator('.ram-presets[data-ram-target="setup-runtime-memory"] [data-ram="4096"]').isDisabled(), false);
  for (const [mib, zone, label] of zones) {
    await slider.fill(String(mib));
    assert.equal(await page.locator('#setup-memory-zone').getAttribute('data-zone'), zone, mib + ' MiB');
    assert.match(await page.locator('#setup-memory-zone').textContent(), label, mib + ' MiB');
  }
  // Track colours: too little below 2 GB, recommended up to half of this PC's memory, too much above. The edges sit
  // halfway between slider steps (1.75 GB and 4.25 GB), so a one-step recommended range still shows as a band.
  assert.deepEqual(await slider.evaluate(el => [el.style.getPropertyValue('--ram-low-end'), el.style.getPropertyValue('--ram-high-start')]), ['16.7%', '50.0%']);
});

test('server Settings memory slider uses the same limit and zones', async t => {
  const page = await renderer(t, eightGB());
  await openSelectedServer(page);
  await page.locator('#world-settings-tab').click(); await page.locator('#server-settings-tab').click();
  const slider = page.locator('#settings-memory-slider');
  assert.equal(await slider.getAttribute('max'), '8192');
  assert.equal(await page.locator('#settings-memory-presets [data-ram="12288"]').isDisabled(), true);
  await slider.fill('1024');
  assert.equal(await page.locator('#settings-memory-zone').getAttribute('data-zone'), 'low');
  await slider.fill('6144');
  assert.equal(await page.locator('#settings-memory-zone').getAttribute('data-zone'), 'high');
  assert.match(await page.locator('#settings-memory-zone').textContent(), /Too much/);
});

test('without a memory reading the sliders keep their previous range', async t => {
  const page = await renderer(t, appState(server()));
  await page.locator('#nav-setup').click();
  await page.locator('[data-setup-step="runtime"]').click(); await settled(page);
  assert.equal(await page.locator('#setup-runtime-memory').getAttribute('max'), '65536');
});
