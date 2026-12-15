import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// An incoming hand-off offer is declined automatically after two minutes. The banner must say so, count it
// down, and leave a record when it expires instead of silently vanishing.
const DEVICE = 'a'.repeat(64);
const OFFER_ID = '11111111-1111-4111-8111-111111111111';
let browser;
test.before(async () => { browser = await chromium.launch({ executablePath: chromium.executablePath(), headless: true }); });
test.after(async () => { await browser?.close(); });

async function open(t, offer) {
  const state = {
    version: '0.7.0-alpha', deviceId: DEVICE, deviceName: 'AuditPC',
    settings: {}, appPrefs: {}, peers: [], logs: [], relay: null, pendingGroups: [],
    gateway: { enabled: false, localPort: 25565, state: 'off', detail: '' },
    onboarding: { version: 1, step: 'server', dismissed: true, completed: true, skipped: [], draft: { name: 'x', loader: 'vanilla', gameVersion: '', memoryMiB: 2048 } },
    server: null, servers: [], busy: false, publicAgent: true, incomingHandoff: offer, appNotice: null,
  };
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  t.after(() => page.close());
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, [], 'no renderer exceptions'));
  await page.route('https://**/*', (route) => route.abort());
  await page.addInitScript(({ state }) => {
    window.fixture = { state, calls: [] };
    window.seedhost = {
      call: async (method, payload) => {
        const f = window.fixture;
        f.calls.push({ method, payload });
        if (method === 'getState') return f.state;
        if (method === 'checkRelay') return null;
        if (method === 'listFriends') return null;
        if (method === 'alwaysOnStatus') return { enabled: false, running: false, name: 'Always-on PC', error: null };
        if (method === 'publicAddressStatus') return { state: 'off', address: null, detail: '', approveUrl: null };
        if (method === 'groupRecoveryStatus') return null;
        if (method === 'accountStatus') return { configured: false, signedIn: false, online: false, username: null, detail: 'not configured' };
        if (method === 'accountRequests' || method === 'accountFriendRequests' || method === 'accountFriends' || method === 'listHostingGroups') return [];
        return undefined;
      },
    };
  }, { state });
  await page.goto('file://' + fileURLToPath(new URL('../apps/desktop/index.html', import.meta.url)));
  await page.waitForFunction(() => document.querySelector('#activity-message').textContent.startsWith('Ready'));
  return page;
}
const clearOffer = async (page) => {
  await page.evaluate(() => {
    window.fixture.state.incomingHandoff = null;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(250);
};

test('the hand-off banner says it is declined automatically and counts down', async (t) => {
  const page = await open(t, { id: OFFER_ID, source: 'Bob-PC', snapshotId: 'f'.repeat(64), expiresAt: Date.now() + 65000 });
  assert.match(await page.locator('#incoming-handoff-copy').textContent(), /declined automatically after 2 minutes/);
  await page.waitForFunction(() => /Declined automatically in 1:0\d/.test(document.querySelector('#incoming-handoff-expiry').textContent), null, { timeout: 4000 });
  assert.match(await page.locator('#incoming-handoff-expiry').textContent(), /nothing is transferred until you accept/);
});

test('an expired offer leaves a clear record instead of vanishing', async (t) => {
  const page = await open(t, { id: OFFER_ID, source: 'Bob-PC', snapshotId: 'f'.repeat(64), expiresAt: Date.now() + 600 });
  await page.waitForFunction(() => /Expiring now/.test(document.querySelector('#incoming-handoff-expiry').textContent), null, { timeout: 4000 });
  await clearOffer(page);
  await page.waitForFunction(() => !document.querySelector('#app-notice').hidden);
  assert.equal((await page.locator('#app-notice-text').textContent()).trim(), 'The hand-off offer expired; nothing was transferred.');
});

test('an offer the user answered never reports an expiry', async (t) => {
  const page = await open(t, { id: OFFER_ID, source: 'Bob-PC', snapshotId: 'f'.repeat(64), expiresAt: Date.now() + 600 });
  await page.click('#incoming-handoff-decline');
  await page.waitForFunction(() => window.fixture.calls.some((c) => c.method === 'respondIncomingHandoff'));
  assert.deepEqual(await page.evaluate(() => window.fixture.calls.find((c) => c.method === 'respondIncomingHandoff').payload), { id: OFFER_ID, accepted: false });
  await clearOffer(page);
  assert.equal(await page.locator('#app-notice').isVisible(), false, 'no expiry claim after an explicit answer');
});
