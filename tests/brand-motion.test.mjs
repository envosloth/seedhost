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

// Measure the actual image crop, not the animation's name or just its end time.
async function frame(page, selector, ms) {
  return page.locator(selector).evaluate((art, time) => {
    const animations = art.getAnimations({subtree: true});
    for (const a of animations) { a.pause(); a.currentTime = time; }
    const image = art.querySelector('img'), crop = image.parentElement;
    const bounds = crop.getBoundingClientRect();
    return {
      index: (bounds.x - image.getBoundingClientRect().x) / bounds.width,
      size: crop.clientWidth, height: crop.clientHeight,
      rendering: getComputedStyle(image).imageRendering,
      iterations: animations.map(a => a.effect.getTiming().iterations),
      duration: Math.max(0, ...animations.map(a => a.effect.getComputedTiming().endTime)),
    };
  }, ms);
}

for (const theme of ['dark', 'light']) test(`${theme}: the splash grows once before the 450ms exit, with readable status throughout`, async t => {
  const page = await splash(t, {theme});
  const start = await frame(page, '#splash', 0);
  assert.equal(start.index, 0);
  assert.equal(start.rendering, 'pixelated');
  assert.equal(start.size, start.height);
  assert.equal(start.size % 32, 0);
  assert.ok(start.iterations.length && start.iterations.every(n => n === 1));
  assert.ok(start.duration <= 450);
  assert.equal(await page.locator('.splash-orbit, .splash-track').count(), 0);
  assert.equal(await page.locator('#splash-status').evaluate(el => getComputedStyle(el).opacity), '1');
  assert.equal(await page.locator('.splash-word').textContent(), 'Seed Hosting');
  for (let n = 0; n < 12; n++) {
    const pose = await frame(page, '#splash', (n + .5) * start.duration / 12);
    // Chromium interpolates percentage transforms in fractional CSS pixels.
    assert.ok(Math.abs(pose.index - n) * pose.size < .001, `expected frame ${n}, got ${pose.index}`);
    await page.locator('.splash-stage').screenshot({path: path.join(artifacts, `${theme}-pose-${n}.png`)});
  }
  assert.equal((await frame(page, '#splash', 450)).index, 11);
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
    assert.equal(state.duration, 0);
  }
});
