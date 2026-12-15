import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
let browser;
const artifacts=await mkdtemp(path.join(process.env.TMPDIR || tmpdir(),'seedhost-brand-'));
before(async()=>{browser=await chromium.launch({channel:'chromium',args:['--profile-root='+artifacts]});});
after(async()=>{await browser?.close();console.log('BRAND_ARTIFACTS='+artifacts);});
async function splash(t, {theme='dark', motion='full', system=false}={}){
 const page=await browser.newPage({viewport:{width:1000,height:700},reducedMotion:system?'reduce':'no-preference'});t.after(()=>page.close());
 const errors=[];page.on('pageerror',e=>errors.push(e.message));t.after(()=>assert.deepEqual(errors,[]));
 await page.addInitScript(appearance=>{
   localStorage.setItem('seedhost.appearance',JSON.stringify(appearance));
   window.seedhost={call:async m=>m==='accountStatus'?{configured:false,signedIn:false}:new Promise(()=>{})};
   document.addEventListener('DOMContentLoaded',()=>{
     document.querySelector('#splash').getAnimations({subtree:true}).forEach(a=>a.pause());
   });
 }, {theme, motion});
 await page.goto(new URL('../apps/desktop/index.html',import.meta.url).href);
 return page;
}

for (const theme of ['dark', 'light']) test(`${theme}: one labelled, outlined wordmark fits all four lockups`, async t => {
  const page = await splash(t, {theme, motion: 'reduced'});
  const drawing = page.locator('symbol#seed-wordmark');
  assert.ok(await drawing.locator('path').count() > 0, 'custom lettering is drawn with paths');
  assert.equal(await drawing.locator('text, image, foreignObject').count(), 0);
  for (const [container, dialog] of [['.splash-stage'], ['.sidebar-brand'], ['.setup-brand', '#setup-dialog'], ['.account-brand', '#account-dialog']]) {
    if (container === '.sidebar-brand') {
      await page.evaluate(() => {
        document.querySelector('#splash').hidden = true;
        document.body.classList.remove('is-splashing');
        const channel = document.querySelector('#app-channel');
        channel.textContent = 'BETA'; channel.hidden = false;
      });
    }
    if (dialog) await page.locator(dialog).evaluate(el => el.showModal());
    const lockup = page.locator(container);
    const mark = lockup.getByRole('img', {name: 'Seed Hosting', exact: true});
    assert.equal(await mark.locator('use[href="#seed-wordmark"]').count(), 1, container);
    const box = await mark.locator('use').boundingBox();
    assert.ok(box.width >= 100 && box.height >= 14, `${container} lettering: ${JSON.stringify(box)}`);
    assert.ok(await lockup.evaluate(el => el.scrollWidth <= el.clientWidth), `${container} fits`);
    await lockup.screenshot({path: path.join(artifacts, `${theme}-${container.slice(1)}.png`)});
    if (dialog) await page.locator(dialog).evaluate(el => el.close());
  }
  await page.evaluate(() => document.body.classList.add('sidebar-collapsed'));
  // The rail preserves the accessible name in a clipped 1px box.
  assert.ok((await page.locator('.brand-name').boundingBox()).width <= 1);
  assert.equal(await page.locator('.brand-logo').isVisible(), true);
});

// Measure the actual image crop, not the animation's name or just its end time.
async function frame(page, selector, ms) {
  return page.locator(selector).evaluate((art, time) => {
    const animations = art.getAnimations({subtree: true});
    for (const a of animations) { a.pause(); a.currentTime = time; }
    const image = art.querySelector('img'), crop = image.parentElement;
    // Sample local matrices: a rotated strip's page-space bounding box
    // includes all twelve cells and does not describe the crop anymore.
    const strip = new DOMMatrix(getComputedStyle(image).transform);
    const block = new DOMMatrix(getComputedStyle(crop).transform);
    const growth = image.getAnimations()[0]?.effect.getTiming();
    return {
      index: -(image.offsetLeft + strip.e) / crop.clientWidth || 0,
      lean: block.b, heightScale: Math.hypot(block.c, block.d), settled: block.isIdentity,
      delay: growth?.delay, growth: growth?.duration,
      size: crop.clientWidth, height: crop.clientHeight,
      rendering: getComputedStyle(image).imageRendering,
      iterations: animations.map(a => a.effect.getTiming().iterations),
      duration: Math.max(0, ...animations.map(a => a.effect.getComputedTiming().endTime)),
    };
  }, ms);
}

for (const selector of ['.splash-art', '.setup-art']) test(`${selector}: bare block rocks and squashes before the seed releases`, async t => {
  const page = await splash(t);
  if (selector === '.setup-art') await page.locator('#setup-dialog').evaluate(el => {
    el.showModal(); el.getAnimations().forEach(a => a.finish());
  });
  const start = await frame(page, selector, 0);
  const release = start.delay + start.growth / 12;
  const poses = [];
  for (let n = 0; n < 10; n++) {
    const pose = await frame(page, selector, release * n / 10);
    assert.equal(pose.index, 0, 'bare block throughout the windup');
    poses.push(pose);
  }
  assert.ok(poses.some(p => p.lean < -.025) && poses.some(p => p.lean > .025), 'rocks in both directions');
  assert.ok(poses.some(p => p.heightScale < .95), 'compresses before release');
  assert.ok((await frame(page, selector, release + start.growth / 16)).heightScale > 1, 'springs back as the seed lifts');
  assert.ok((await frame(page, selector, start.duration)).settled, 'no residual tilt or scaling');
});

for (const theme of ['dark', 'light']) test(`${theme}: the splash grows once before the 920ms exit, with readable status throughout`, async t => {
  const page = await splash(t, {theme});
  const start = await frame(page, '#splash', 0);
  assert.equal(start.index, 0);
  assert.equal(start.rendering, 'pixelated');
  assert.equal(start.size, start.height);
  assert.equal(start.size % 32, 0);
  assert.ok(start.iterations.length && start.iterations.every(n => n === 1));
  assert.ok(start.duration <= 760);
  assert.ok(start.duration >= 600, 'slower, readable growth');
  assert.equal(await page.locator('.splash-orbit, .splash-track').count(), 0);
  assert.equal(await page.locator('#splash-status').evaluate(el => getComputedStyle(el).opacity), '1');
  assert.equal(await page.locator('.splash-word').textContent(), 'Seed Hosting');
  for (let n = 0; n < 12; n++) {
    const pose = await frame(page, '#splash', start.delay + (n + .5) * start.growth / 12);
    // Chromium interpolates percentage transforms in fractional CSS pixels.
    assert.ok(Math.abs(pose.index - n) * pose.size < .001, `expected frame ${n}, got ${pose.index}`);
    await page.locator('.splash-stage').screenshot({path: path.join(artifacts, `${theme}-pose-${n}.png`)});
  }
  assert.equal((await frame(page, '#splash', 760)).index, 11);
  await page.screenshot({path: path.join(artifacts, `${theme}-splash.png`)});
  assert.equal((await frame(page, '#splash', 2400)).index, 11);
});

test('the setup rail starts from the block on each open, grows once, then rests', async t => {
  const page = await splash(t);
  assert.equal(await page.locator('.setup-art .phyllo').count(), 0);
  for (const [width, height] of [[1000, 700], [1440, 900]]) {
    await page.setViewportSize({width, height});
    await page.locator('#setup-dialog').evaluate(dialog => { dialog.showModal(); dialog.getAnimations().forEach(a => a.finish()); });
    const start = await frame(page, '.setup-art', 0);
    assert.equal(start.index, 0);
    assert.ok(start.duration > 450 && start.duration <= 1600);
    assert.ok(start.iterations.every(n => n === 1));
    assert.equal(start.size % 32, 0);
    assert.equal(start.rendering, 'pixelated');
    assert.equal((await frame(page, '.setup-art', 2000)).index, 11);
    await page.locator('#setup-dialog').evaluate(dialog => dialog.close());
  }
});

for (const system of [true, false]) test(`${system ? 'system' : 'app'} reduced motion starts with both marks fully grown`, async t => {
  const page = await splash(t, system ? {system} : {motion: 'reduced'});
  await page.locator('#setup-dialog').evaluate(dialog => dialog.showModal());
  for (const selector of ['#splash', '.setup-art']) {
    const state = await frame(page, selector, 0);
    assert.equal(state.index, 11);
    assert.ok(state.settled);
    assert.equal(state.duration, 0);
  }
});
