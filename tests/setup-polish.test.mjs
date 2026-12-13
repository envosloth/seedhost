import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { launch, context } from '../tools/desktop-feature-qa-check.mjs';
import { empty } from '../tools/redesign-baseline.mjs';

async function guide(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 'seed-guide-'));
  const { app, page, errors } = await launch(root);
  t.after(async () => { await app.close(); assert.deepEqual(errors, []); });
  await context({ app, page, root, size: [1000, 700], theme: 'dark' }).reset(f => {
    empty(f);
    f.responses = {
      listServerVersions: { value: { latest: '1.21.1', versions: [{ id: '1.21.1' }, { id: '1.20.1' }] } },
      discoverJava: { value: [] }, searchSetupMods: { value: { hits: [], total: 0 } },
    };
  });
  await page.locator('#nav-setup').click();
  if (await page.locator('#setup-create-form').isVisible()) await page.locator('#setup-back').click();
  await page.locator('#setup-choose-create').waitFor();
  return page;
}

test('Setup opens without the old rail stripe and names the task when creating a world', async t => {
  const page = await guide(t);
  assert.equal(await page.locator('.setup-rail').evaluate(el => getComputedStyle(el, '::before').content), 'none');
  assert.ok(await page.locator('link[href="sprout.css"]').count());
  await page.locator('#setup-choose-create').click();
  assert.equal(await page.locator('#setup-title').textContent(), 'Create a new world');
  const gap = await page.evaluate(() => document.querySelector('#setup-download-note').getBoundingClientRect().top
    - document.querySelector('#setup-create').getBoundingClientRect().bottom);
  assert.ok(gap >= 16, `download note is ${gap}px from Create`);
  await page.locator('#setup-back').click();
  assert.equal(await page.locator('#setup-title').textContent(), 'Welcome to Seed Hosting');
});

test('themed selects retain native keyboard selection and Hardcore pops without a mouse focus halo', async t => {
  const page = await guide(t);
  await page.locator('#setup-choose-create').click();
  for (const id of ['setup-version', 'setup-difficulty', 'setup-runtime-java']) {
    const appearance = await page.locator(`#${id}`).evaluate(el => getComputedStyle(el).appearance);
    assert.equal(appearance, 'base-select', id);
  }
  const difficulty = page.locator('#setup-difficulty');
  await difficulty.click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await difficulty.inputValue(), 'normal');
  const hardcore = page.locator('#setup-hardcore');
  await hardcore.click();
  assert.equal(await difficulty.inputValue(), 'hard');
  assert.ok(await difficulty.isDisabled());
  const effects = () => hardcore.evaluate(el => {
    const style = getComputedStyle(el), mark = getComputedStyle(el, '::before');
    return [style.boxShadow, style.outlineStyle, mark.animationName, mark.animationDuration];
  });
  const [shadow, outline, animation] = await effects();
  assert.deepEqual([shadow, outline], ['none', 'none']);
  assert.notEqual(animation, 'none');
  await page.keyboard.press('Space');
  assert.ok(await difficulty.isEnabled());
  assert.notEqual((await effects())[1], 'none', 'keyboard retains its focus indicator');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.keyboard.press('Space');
  assert.equal((await effects())[3], '0s');
});

test('Game type keeps the scroll position and a steady gutter while changing loaders', async t => {
  const page = await guide(t);
  await page.locator('#setup-choose-create').click();
  const tiles = page.locator('.option-tiles-loaders');
  await tiles.evaluate(el => el.scrollIntoView({block: 'center'}));
  const measure = () => tiles.evaluate(el => {
    const body = el.closest('.setup-body');
    return { top: el.getBoundingClientRect().top, scroll: body.scrollTop, width: body.clientWidth,
      height: body.scrollHeight, gutter: getComputedStyle(body).scrollbarGutter };
  });
  const { height: vanilla, ...position } = await measure();
  assert.equal(position.gutter, 'stable');
  let modHeight;
  for (const loader of ['fabric', 'paper', 'neoforge', 'purpur', 'forge', 'vanilla']) {
    await tiles.locator(`[value="${loader}"]`).click();
    await page.waitForFunction(() => document.querySelector('#setup-mod-list').getAttribute('aria-busy') !== 'true');
    const { height, ...after } = await measure();
    assert.deepEqual(after, position, loader);
    modHeight ??= height;
    assert.equal(height, loader === 'vanilla' ? vanilla : modHeight, loader);
  }
});

test('Setup choices and the form fit a high zoom viewport without sideways scrolling', async t => {
  const page = await guide(t);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 780, deviceScaleFactor: 1, mobile: false });
  const check = async () => {
    for (const selector of ['#setup-dialog', '.setup-main', '.setup-body', '.setup-footer']) {
      assert.ok(await page.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth + 1), selector);
    }
  };
  await check();
  await page.locator('#setup-choose-create').click();
  await page.locator('[name="setup-loader-choice"][value="fabric"]').click();
  await check();
});
