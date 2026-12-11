import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

// "Keep this group online", 0.9.2: a request is impossible to miss (a banner across the top of the app with Allow /
// Decline for the owner, "Waiting for <owner>" on the asking PC, red badges on the world and on Friends), and the
// address never says "Setting up" for ever: it says what is wrong and offers the fix, in the card and in the header.
// Real Electron renderer with the TEST-ONLY fixture bridge; no backend, network or world.
let app, page;
const errors = [];
const pin = 'c'.repeat(64), mini = 'd'.repeat(64);
before(async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'seed-keep-online-notify-ui-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(5000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } assert.deepEqual(errors, []); });
const read = () => page.evaluate(() => window.dashboardFixture.read());
const text = id => page.locator(id).textContent();
const base = { fingerprint: pin, mode: 'off', keptBy: null, keptByThisPc: false, waitingForOwner: false, request: null, myRequest: null, youOwn: true, ownerName: 'Angel', address: null, addressState: null, addressDetail: null, addressPhase: null, addressAction: null, addressSource: null, problem: null, migrated: false };
const here = { mode: 'address', keptBy: 'Angel', keptByThisPc: true };
const ownerAsk = { role: 'owner', fingerprint: pin, serverId: 'alpha', world: 'Mossy Hollow', mode: 'address', at: 1000, device: mini, deviceName: 'Mini PC' };
const waitAsk = { role: 'requester', fingerprint: pin, serverId: 'alpha', world: 'Mossy Hollow', mode: 'address', at: 1000, ownerName: 'Angel' };

/** A fresh app whose world "Mossy Hollow" is in a group, with `status` as the keep-online answer and `requests` listed. */
async function start(status, requests = [], { hold = null, setUp = null } = {}) {
  await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.evaluate(({ pin, status, requests, hold, setUp }) => {
    const f = window.dashboardFixture.read();
    f.state.relay = { name: 'Group', fingerprint: pin, parkOnStop: true };
    f.state.server.group = { name: 'Group', fingerprint: pin, parkOnStop: true };
    f.state.servers[0].group = { fingerprint: pin, parkOnStop: true };
    f.state.servers[0].publicJoinAddress = null;
    f.state.server.ownership = { state: 'transferred', owner: pin }; f.state.pendingGroups = [];
    const responses = { keepOnlineStatus: { value: status }, keepOnlineSet: { value: status }, keepOnlineApprove: { value: { ...status, request: null } },
      keepOnlineRequests: { value: requests }, keepOnlineSetUpAddress: { value: setUp ?? { ...status, addressPhase: 'setup', addressAction: null, addressState: 'awaiting-approval', addressDetail: 'Approve playit.gg in the window that opened.' } },
      groupHostingOverview: { value: [{ serverId: 'alpha', hosting: false, holder: null, holderName: null, holderIsThisPc: false }] } };
    window.dashboardFixture.set({ state: f.state, friends: { members: [{ name: 'Angel', fingerprint: f.state.deviceId, you: true }], canManage: true, owner: f.state.deviceId, custody: 'parked', holder: null },
      responses, ...(hold ? { holdCalls: [hold] } : {}) });
    document.dispatchEvent(new Event('visibilitychange'));
  }, { pin, status, requests, hold, setUp });
}
async function openGroupPage() {
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click(); await page.locator('#sharing-tab').click(); await page.locator('#peers-tab').click();
  await page.waitForFunction(() => !document.getElementById('keep-online-card').hidden && !/Checking/.test(document.getElementById('keep-online-status').textContent));
}
const setRequests = list => page.evaluate(list => { const f = window.dashboardFixture.read(); window.dashboardFixture.set({ responses: { ...f.responses, keepOnlineRequests: { value: list } } }); document.dispatchEvent(new Event('visibilitychange')); }, list);

test('a request shows a banner across the top with Allow / Decline, and red badges on the world and on Friends', async () => {
  await start({ ...base, request: { device: mini, deviceName: 'Mini PC', mode: 'address', approved: false, at: 1000 } }, [ownerAsk]);
  await page.waitForFunction(() => !document.getElementById('keep-online-banner').hidden);
  assert.equal(await text('#keep-online-banner-text'), 'Mini PC wants to keep Mossy Hollow online.');
  assert.equal(await page.locator('#keep-online-banner-allow').isVisible(), true);
  assert.equal(await page.locator('#keep-online-banner-decline').isVisible(), true);
  assert.equal(await page.locator('#rail-servers [data-rail-id="alpha"] .rail-alert').isVisible(), true, 'red badge on the world');
  assert.equal(await page.locator('#rail-servers [data-rail-id="bravo"] .rail-alert').count(), 0, 'only on that world');
  assert.equal(await page.locator('#nav-keep-online-alert').isVisible(), true, 'red badge on Friends');
  assert.match(await page.locator('#friends-tab').getAttribute('aria-label'), /keep a group online/);
  const badge = await page.locator('#nav-keep-online-alert').evaluate(n => getComputedStyle(n).backgroundColor);
  assert.match(badge, /rgb\((2[0-5]\d|1[5-9]\d), \d{1,2}, \d{1,2}\)|rgb\((2[0-5]\d), [0-9]{1,2}, [0-9]{1,3}\)/, `the badge is red (${badge})`);
  // The banner is on every page, not just the group's.
  await page.locator('#friends-tab').click();
  assert.equal(await page.locator('#keep-online-banner').isVisible(), true);
  // Allow answers it right there; the banner and badges go away once the group no longer lists it.
  await setRequests([]);
  await page.locator('#keep-online-banner-allow').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'keepOnlineApprove'));
  assert.deepEqual((await read()).calls.find(c => c.method === 'keepOnlineApprove').payload, { fingerprint: pin, device: mini, allow: true });
  await page.waitForFunction(() => document.getElementById('keep-online-banner').hidden);
  assert.equal(await page.locator('#rail-servers .rail-alert').count(), 0);
  assert.equal(await page.locator('#nav-keep-online-alert').isHidden(), true);
});

test('Decline answers no; View opens the group\'s Sharing → Group page', async () => {
  await start({ ...base, request: { device: mini, deviceName: 'Mini PC', mode: 'server', approved: false, at: 1000 } }, [{ ...ownerAsk, mode: 'server' }]);
  await page.waitForFunction(() => !document.getElementById('keep-online-banner').hidden);
  await page.locator('#keep-online-banner-view').click();
  await page.waitForFunction(() => !document.getElementById('peers-panel').hidden && !document.getElementById('keep-online-card').hidden);
  assert.equal(await page.locator('#keep-online-request').isVisible(), true, 'the request is on the group page too');
  await page.locator('#keep-online-banner-decline').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'keepOnlineApprove'));
  assert.deepEqual((await read()).calls.find(c => c.method === 'keepOnlineApprove').payload, { fingerprint: pin, device: mini, allow: false });
});

test('a Windows notification click (or its event) opens the group', async () => {
  await start({ ...base }, [ownerAsk]);
  await page.evaluate(pin => window.dispatchEvent(new CustomEvent('seedhost-keep-online-open', { detail: { fingerprint: pin, serverId: 'alpha' } })), pin);
  await page.waitForFunction(() => !document.getElementById('peers-panel').hidden && !document.getElementById('keep-online-card').hidden);
});

test('the asking PC sees "Waiting for <owner>" across the top, with no Allow / Decline and no red badge', async () => {
  await start({ ...base, youOwn: false, waitingForOwner: true, myRequest: { mode: 'address', at: 1000 } }, [waitAsk]);
  await page.waitForFunction(() => !document.getElementById('keep-online-banner').hidden);
  assert.equal(await text('#keep-online-banner-text'), 'Waiting for Angel to allow keeping Mossy Hollow online.');
  assert.equal(await page.locator('#keep-online-banner-allow').isVisible(), false);
  assert.equal(await page.locator('#keep-online-banner-decline').isVisible(), false);
  assert.equal(await page.locator('#rail-servers .rail-alert').count(), 0);
  assert.equal(await page.locator('#nav-keep-online-alert').isHidden(), true);
  await openGroupPage();
  assert.match(await text('#keep-online-status'), /Waiting for Angel to allow this PC/);
});

test('kept online here with no address yet: "Set up the group\'s address", never "Setting up" (card and header)', async () => {
  await start({ ...base, ...here, addressState: 'off', addressDetail: 'Set up the group’s address so friends can join.', addressPhase: 'needs-setup', addressAction: 'approve' });
  await openGroupPage();
  assert.doesNotMatch(await text('#keep-online-online'), /Setting up/);
  assert.equal(await page.locator('#keep-online-online').getAttribute('data-state'), 'offline');
  assert.equal(await page.locator('#keep-online-address-setup').isVisible(), true);
  assert.equal(await text('#keep-online-address-setup'), 'Set up the group’s address');
  assert.match(await text('#keep-online-status'), /Set up the group’s address so friends can join\./);
  assert.doesNotMatch(await text('#header-address-value'), /Setting up/);
  assert.equal(await page.locator('#header-address-bubble').getAttribute('data-state'), 'problem');
  assert.equal(await text('#header-address-value'), 'Set up group address');
  await page.locator('#keep-online-address-setup').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'keepOnlineSetUpAddress'));
  assert.deepEqual((await read()).calls.find(c => c.method === 'keepOnlineSetUpAddress').payload, { fingerprint: pin });
  await page.waitForFunction(() => /Approve playit\.gg/.test(document.getElementById('keep-online-status').textContent));
  assert.equal(await page.locator('#keep-online-address-setup').isVisible(), false, 'no second press while it waits');
  // The header bubble, clicked without an address, opens Sharing → Group where the fix is.
  await page.locator('#overview-tab').click().catch(() => {});
  await page.locator('#header-address-bubble').click();
  await page.waitForFunction(() => !document.getElementById('peers-panel').hidden);
});

test('a problem shows Try again; an address the owner\'s PC must share says so, with no button', async () => {
  await start({ ...base, ...here, addressState: 'error', addressDetail: 'The group’s address took too long to set up. Press Try again.', addressPhase: 'error', addressAction: 'retry' });
  await openGroupPage();
  assert.match(await text('#keep-online-online'), /^Offline/);
  assert.equal(await text('#keep-online-address-setup'), 'Try again');
  assert.match(await text('#keep-online-status'), /took too long/);
  assert.equal(await page.locator('#keep-online-status').getAttribute('data-tone'), 'problem');
  assert.equal(await page.locator('#header-address-bubble').getAttribute('data-state'), 'problem');
  await start({ ...base, ...here, addressState: 'off', addressDetail: 'Open Seed Hosting on Angel’s PC once to bring the group’s address here.', addressPhase: 'needs-setup', addressAction: 'owner', addressSource: 'group' });
  await openGroupPage();
  assert.match(await text('#keep-online-status'), /Open Seed Hosting on Angel’s PC once/);
  assert.equal(await page.locator('#keep-online-address-setup').isVisible(), false);
});

test('setting up and online states read the same in the card and the header', async () => {
  await start({ ...base, ...here, addressState: 'starting', addressDetail: 'Starting the group’s address on this PC…', addressPhase: 'setup' });
  await openGroupPage();
  assert.match(await text('#keep-online-online'), /^Setting up the address/);
  assert.equal(await text('#header-address-value'), 'Setting up address…');
  await start({ ...base, ...here, address: 'lr-praying.tun.ply.gg', addressState: 'reachable', addressDetail: 'Online', addressPhase: 'online', addressSource: 'group' });
  await openGroupPage();
  assert.match(await text('#keep-online-online'), /^Online/);
  assert.equal(await text('#header-address-value'), 'lr-praying.tun.ply.gg');
  assert.equal(await page.locator('#header-address-bubble').getAttribute('data-state'), 'online');
  assert.equal(await page.locator('#keep-online-address-setup').isVisible(), false);
});

test('turning it on with no address prompts to set one up right there; with one, it just works', async () => {
  const needs = { ...base, ...here, addressState: 'off', addressDetail: 'Set up the group’s address so friends can join.', addressPhase: 'needs-setup', addressAction: 'approve' };
  await start({ ...base });
  await openGroupPage();
  await page.evaluate(needs => { const f = window.dashboardFixture.read(); window.dashboardFixture.set({ responses: { ...f.responses, keepOnlineSet: { value: needs }, keepOnlineStatus: { value: needs } } }); }, needs);
  await page.locator('#keep-online-switch').click();
  await page.waitForFunction(() => !document.getElementById('keep-online-address-setup').hidden);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'keep-online-address-setup', 'the prompt takes focus');
  const online = { ...base, ...here, address: 'lr-praying.tun.ply.gg', addressState: 'reachable', addressPhase: 'online', addressSource: 'group' };
  await start({ ...base });
  await openGroupPage();
  await page.evaluate(online => { const f = window.dashboardFixture.read(); window.dashboardFixture.set({ responses: { ...f.responses, keepOnlineSet: { value: online }, keepOnlineStatus: { value: online } } }); }, online);
  await page.locator('#keep-online-switch').click();
  await page.waitForFunction(() => document.getElementById('keep-online-address')?.textContent.includes('lr-praying.tun.ply.gg'));
  assert.equal(await page.locator('#keep-online-address-setup').isVisible(), false, 'no prompt when the group already has an address');
  assert.equal((await read()).calls.filter(c => c.method === 'keepOnlineSetUpAddress').length, 0);
});

test('when another PC keeps the group online and reports its address and status, members see the copyable address and real status in card and header', async () => {
  const remoteOnline = { ...base, mode: 'address', keptBy: 'Mini PC', keptByThisPc: false, address: 'mini-group.tun.ply.gg', addressState: 'reachable', addressPhase: 'online', addressDetail: 'Online' };
  await start(remoteOnline);
  await openGroupPage();
  assert.equal(await page.locator('#keep-online-address').textContent(), 'mini-group.tun.ply.gg');
  assert.equal(await page.locator('#keep-online-address-copy').isVisible(), true, 'members can copy the group address');
  assert.match(await text('#keep-online-online'), /^Online/);
  assert.equal(await text('#header-address-value'), 'mini-group.tun.ply.gg');
  assert.equal(await page.locator('#header-address-bubble').getAttribute('data-state'), 'online');

  // If the remote keeper's address is offline/errored, members see Offline (not fake green Online)
  const remoteErr = { ...base, mode: 'address', keptBy: 'Mini PC', keptByThisPc: false, address: null, addressState: 'error', addressPhase: 'error', addressDetail: 'playit agent offline.' };
  await start(remoteErr);
  await openGroupPage();
  assert.match(await text('#keep-online-online'), /^Offline/);
  assert.equal(await page.locator('#keep-online-online').getAttribute('data-state'), 'offline');
  assert.equal(await page.locator('#header-address-bubble').getAttribute('data-state'), 'problem');
});
