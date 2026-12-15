import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { launch, context } from '../tools/desktop-feature-qa-check.mjs';

async function prepare(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'notices-'));
  const { app, page, errors } = await launch(root);
  t.after(async () => { await app.close(); assert.deepEqual(errors, []); });
  await context({ app, page, root, size: [1000, 700], theme: 'dark' }).reset(f => {
    f.state.appNotice = 'Quit refused.';
  });
  return page;
}

test('A compact yellow notice stays dismissed across state reads but new messages still appear', async t => {
  const page = await prepare(t);
  const message = page.locator('#app-notice');
  await message.waitFor();
  assert.ok((await message.boundingBox()).width < 290, 'short message should not span the window');
  const refresh = (next) => page.evaluate(next => {
    const f = window.dashboardFixture.read(); f.state.appNotice = next;
    window.dashboardFixture.set(f); document.dispatchEvent(new Event('visibilitychange'));
  }, next);
  await page.getByRole('button', { name: 'Dismiss notice', exact: true }).click();
  await message.waitFor({ state: 'hidden' });
  await refresh('Quit refused.');
  await page.waitForTimeout(450);
  assert.equal(await message.isVisible(), false);
  await refresh('Different warning');
  await page.getByText('Different warning', {exact:true}).waitFor();
});

test('A member can dismiss an address warning without approving, deleting or replacing anything', async t => {
  const page = await prepare(t);
  await page.evaluate(() => {
    const f = window.dashboardFixture.read();
    f.state.addressHealth = {deleted:[{serverId:'alpha',kind:'group',owner:false,name:'Grove'}]};
    window.dashboardFixture.set({state:f.state});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const address = page.locator('#address-health-banner');
  await address.waitFor();
  const dismiss = address.getByRole('button', {name:'Dismiss address notice'});
  assert.equal(await dismiss.count(), 1);
  await dismiss.click();
  await address.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(() => window.dashboardFixture.read().calls.some(c=>['oldAddressKeep','oldAddressRemove','groupAddressSetup','publicAddressReplace'].includes(c.method))),false);
});

test('Toast close never invokes the action; exits are single-use and respect reduced motion', async t => {
  const page = await prepare(t);
  const add = () => page.evaluate(() => {
    window.hits = 0;
    window.seedToast('File moved', 'warn', 9000, null, { label: 'Undo', run: () => window.hits++ });
  });
  await add();
  const toast = page.locator('.toast').filter({hasText:'File moved'});
  const close = toast.getByRole('button', {name:'Dismiss notification'});
  assert.equal(await close.count(), 1);
  await close.click();
  await toast.waitFor({state:'detached'});
  assert.equal(await page.evaluate(() => window.hits), 0);
  await add();
  await toast.locator('.toast-action').evaluate(el => { el.click(); el.click(); });
  assert.equal(await page.evaluate(() => window.hits), 1);
  await toast.waitFor({state:'detached'});
  await page.emulateMedia({reducedMotion:'reduce'});
  await add();
  assert.equal(await close.evaluate(el => { el.click(); return el.isConnected; }), false);
});
