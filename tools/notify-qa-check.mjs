// Visible Electron QA of notifications: an important event (friend request, group invitation, crash, a member
// starting the group's world) shows a banner until dismissed and red badges on the bell and the screen it is about;
// a quiet event only lands in the bell list. Real renderer through the TEST-ONLY fixture bridge.
// Usage: node tools/notify-qa-check.mjs --profile-root=<absolute disposable dir> [--phase=before|after]
//        [--only=<scenario>] [--reduced-motion]   (1000×700 and 1440×900, dark and light; shots in <root>/shots)
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, context, SIZES, THEMES } from './desktop-feature-qa-check.mjs';

const HOUR = 3600_000;
const option = name => process.argv.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3);
const after = (option('phase') ?? 'after') === 'after';
const signedIn = f => {
  f.accountStatus = { configured: true, signedIn: true, online: true, username: 'pugsy', detail: 'Signed in' };
  f.accountFriends = [{ username: 'envo_sloth', since: 1720000000000 }];
  f.accountFriendRequests = []; f.accountRequests = [];
  return f;
};
const arrive = async page => {
  await page.evaluate(() => {
    const f = window.dashboardFixture.read();
    window.dashboardFixture.set({
      accountFriendRequests: [{ id: '11111111-1111-4111-8111-111111111111', from: 'dave_digs', expiresAt: Date.now() + 3600000 }],
      accountRequests: [{ id: '66666666-7777-4888-9999-000000000000', from: 'envo_sloth', group: 'Weekend SMP', sentAt: Date.now(), expiresAt: Date.now() + 23 * 3600000, controlEndpoint: { host: '100.64.0.7', port: 47625, privateRoute: true } }],
    });
    void f; window.dispatchEvent(new Event('seedhost-account-changed'));
  });
  await page.waitForFunction(() => document.querySelector('#notifications-list')?.textContent.includes('dave_digs'));
  await page.waitForTimeout(400);
};
const crash = page => page.evaluate(() => {
  // What renderer.js does with a pushed `crash` event (the fixture bridge has no push channel).
  const diagnosis = { category: 'memory', headline: 'Mossy Hollow ran out of memory and stopped' };
  window.seedDashboard?.notifyCrash?.('alpha', diagnosis);
  window.seedNotifications?.crash?.('alpha', diagnosis);
  window.seedToast?.(diagnosis.headline, 'error');
});

const SCENARIOS = [
  { name: 'request-arrives', async run(qa) {
    const { page } = qa;
    await qa.reset(signedIn);
    await page.waitForFunction(() => (window.dashboardFixture.read().alerts?.length ?? 0) > 0);
    await arrive(page);
    await qa.shot('request-arrives');
    if (!after) return;
    assert.equal(await qa.visible('#notify-banner'), true, 'an important event shows the banner');
    assert.match(await qa.text('#notify-banner-text'), /envo_sloth|dave_digs/);
    assert.equal(await qa.text('#notifications-count'), '2', 'the bell counts both');
    assert.equal(await page.locator('#notifications-count').evaluate(n => n.classList.contains('is-important')), true);
    assert.equal(await qa.visible('#nav-requests-count'), true, 'Friends has its red badge');
    assert.equal(await page.locator('#toast-stack .toast', { hasText: 'wants to be friends' }).count(), 0, 'no toast on top of the banner');
    await qa.audit({ clip: ['#notify-banner-text', '#notify-banner-more', '#notify-banner-view'], contrast: { '#notify-banner-text': 4.5, '#notify-banner-more': 4.5 } });
    const calls = await qa.calls('notify');
    assert.ok(calls.some(c => c.payload.kind === 'group-invite'), 'the invitation went to the one notification system');
    // Keyboard: the banner's buttons are reachable and show a focus ring.
    await page.locator('#notify-banner-view').focus();
    const ring = await page.locator('#notify-banner-view').evaluate(n => { const s = getComputedStyle(n); return s.outlineStyle !== 'none' || s.boxShadow !== 'none'; });
    assert.equal(ring, true, 'visible focus ring on View');
    await qa.shot('request-banner-focus');
    await page.locator('#notify-banner-dismiss').click();
    await page.waitForTimeout(300);
    assert.equal(await qa.text('#notifications-count'), '1', 'dismissing marks that one read');
    await qa.shot('request-banner-after-dismiss');
    await page.locator('#notify-banner-view').click();
    await page.waitForFunction(() => !document.querySelector('#friends-panel').hidden);
    await page.waitForTimeout(300);
    assert.equal(await qa.visible('#notify-banner'), false, 'View opens Friends and clears the banner');
    assert.equal(await page.locator('#notifications-count').evaluate(n => n.classList.contains('is-empty')), true);
    await qa.shot('request-view-opens-friends');
  } },
  { name: 'crash', async run(qa) {
    const { page } = qa;
    await qa.reset(signedIn);
    await page.waitForTimeout(300);
    await crash(page);
    await page.waitForTimeout(400);
    await qa.shot('crash-home');
    if (!after) return;
    assert.equal(await qa.visible('#notify-banner'), true);
    assert.match(await qa.text('#notify-banner-text'), /ran out of memory/);
    assert.equal(await page.locator('#server-list [data-id="alpha"] .rail-alert, [data-server-id="alpha"] .rail-alert').count() > 0 || await page.locator('.rail-alert').count() > 0, true, 'the world has a red badge');
    await page.locator('#notify-banner-view').click();
    await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
    await page.waitForTimeout(400);
    assert.equal(await qa.visible('#notify-banner'), false, 'opening the world clears it');
    await qa.shot('crash-opened');
  } },
  { name: 'bell-list', async run(qa) {
    const { page } = qa;
    await qa.reset(signedIn);
    await page.waitForFunction(() => (window.dashboardFixture.read().alerts?.length ?? 0) > 0);
    await page.evaluate(() => {
      const f = window.dashboardFixture.read();
      f.state.servers[0].state = 'running'; window.seedNotifications.servers(f.state);
      f.state.servers[0].state = 'offline'; window.seedNotifications.servers(f.state);
    });
    await arrive(page);
    await crash(page);
    await page.waitForTimeout(300);
    await page.locator('#notifications-open').click();
    await page.waitForTimeout(350);
    await qa.shot('bell-list');
    if (!after) return;
    const levels = await page.locator('#notifications-list [data-notification]').evaluateAll(n => n.map(li => li.dataset.level));
    assert.ok(levels.includes('important') && levels.includes('quiet'), 'both levels are listed: ' + levels);
    await qa.audit({ clip: ['#notifications-list [data-notification] button'], contrast: { '#notifications-list [data-notification] button': 4.5, '#notifications-list .field-help': 3.5 } });
    await page.locator('#notifications-close').click();
  } },
  { name: 'settings', async run(qa) {
    const { page } = qa;
    await qa.reset();
    await qa.page_('settings-tab');
    await qa.show(after ? '#notify-windows' : '#sound-enabled');
    await qa.shot('settings-notifications');
    if (!after) return;
    await qa.audit({ clip: ['label[for="notify-windows"]', 'label[for="notify-sound"]'], contrast: { 'label[for="notify-windows"] .setting-label': 4.5, 'label[for="notify-sound"] .setting-label': 4.5 } });
    assert.equal(await page.locator('#notify-windows').isChecked(), true, 'Windows notifications default on');
    assert.equal(await page.locator('#notify-sound').isChecked(), true, 'notification sound defaults on');
    await page.locator('label[for="notify-sound"]').click();
    await page.waitForTimeout(200);
    assert.deepEqual((await qa.calls('saveNotifySettings')).at(-1)?.payload, { windows: true, sound: false });
    await qa.shot('settings-notifications-sound-off');
  } },
];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = option('profile-root');
  if (!root || !path.isAbsolute(root) || /[\0\r\n]/.test(root)) throw new Error('An explicit absolute disposable --profile-root is required');
  const only = option('only');
  const reduced = process.argv.includes('--reduced-motion');
  await mkdir(root, { recursive: true });
  const { app, page, errors } = await launch(await mkdtemp(path.join(root, 'app-')));
  if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' });
  const failures = [];
  try {
    for (const size of reduced ? [[1440, 900]] : SIZES) for (const theme of reduced ? ['dark'] : THEMES) {
      const qa = context({ app, page, root: reduced ? path.join(root, 'reduced') : root, size, theme, log: console.log });
      for (const scenario of SCENARIOS) {
        if (only && !scenario.name.includes(only)) continue;
        try { await scenario.run(qa); console.log(`PASS ${scenario.name} ${theme} ${size.join('×')}`); }
        catch (error) { failures.push(`${scenario.name} ${theme} ${size.join('×')}: ${error.message}`); console.log(`FAIL ${scenario.name} ${theme} ${size.join('×')}: ${error.message}`); await page.screenshot({ path: path.join(root, `failure-${theme}-${size[0]}-${scenario.name}.png`) }).catch(() => {}); }
      }
    }
    assert.deepEqual(errors, [], 'page errors');
  } catch (error) { failures.push(error.message); }
  finally { console.log('ARTIFACT_DIR=' + root); app.process().kill(); await app.close().catch(() => {}); }
  if (failures.length) { console.error(`${failures.length} failing state(s):\n` + failures.join('\n')); process.exitCode = 1; }
  else console.log('PASS: notification states at every size and theme.');
  process.exit(process.exitCode ?? 0);
}
