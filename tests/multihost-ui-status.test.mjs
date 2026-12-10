import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Multi-host status UX: the holder read, its hosting state, the relay peer row, a locally created group and
// the player-address check text. Real Chromium renderer with a TEST-ONLY bridge; no backend, relay or Minecraft.
const PIN = 'c'.repeat(64);
const DEVICE = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

let browser;
test.before(async () => { browser = await chromium.launch({ executablePath: chromium.executablePath(), headless: true }); });
test.after(async () => { await browser?.close(); });

function baseState() {
  return {
    version: '0.7.0-alpha', deviceId: DEVICE, deviceName: 'AuditPC',
    settings: {}, appPrefs: {}, peers: [], logs: [], relay: null, pendingGroups: [],
    gateway: { enabled: false, localPort: 25565, state: 'off', detail: '' },
    onboarding: { version: 1, step: 'server', dismissed: true, completed: true, skipped: [], draft: { name: 'x', loader: 'vanilla', gameVersion: '', memoryMiB: 2048 } },
    server: null, servers: [], busy: false, publicAgent: true, incomingHandoff: null, appNotice: null,
  };
}
function groupServer(overrides = {}) {
  const server = {
    id: 'a'.repeat(32), name: 'Shared world', state: 'offline', active: true,
    serverDir: '/fixture/server', storeDir: '/fixture/store', snapshotId: 's1',
    ownership: { state: 'transferred', owner: PIN },
    group: { fingerprint: PIN, parkOnStop: true },
    profile: { executable: '/fixture/java', args: ['-jar', 'server.jar', 'nogui'] },
    mods: { server: [], client: [] }, playerPort: 25565, configured: true, processAlive: false,
  };
  Object.assign(server, overrides);
  return server;
}
function relayGroupState(overrides = {}) {
  const state = baseState();
  state.peers = [{ name: 'Relay PC', fingerprint: PIN, host: '10.0.0.9', port: 8443 }];
  state.relay = { name: 'Relay PC', fingerprint: PIN, parkOnStop: true };
  if (overrides.remote) state.peers[0].name = 'Relay PC';
  const server = groupServer(overrides.remote ? { ...overrides.server, ownership: { state: 'transferred', owner: OTHER } } : overrides.server);
  state.server = server;
  state.servers = [groupServer({ ...server })];
  return state;
}
const parkedStatus = () => ({ owner: PIN, state: 'owned', generation: 1, snapshotId: 's1', pendingTarget: null, ownerName: 'Relay PC', hosting: null, pendingStart: false, holderEndpoint: null });
const remoteStatus = (hosting) => ({ owner: OTHER, state: 'transferred', generation: 2, snapshotId: 's2', pendingTarget: null, ownerName: 'Bob-PC', hosting, pendingStart: false, holderEndpoint: hosting === true ? { address: 'shared-world.joinmc.link', verifiedAt: 1 } : null });

async function open(t, state, extra = {}) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });
  t.after(() => page.close());
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, [], 'no renderer exceptions'));
  await page.route('https://**/*', (route) => route.abort());
  await page.addInitScript(({ state, extra }) => {
    window.fixture = { state, calls: [], ...extra };
    window.seedhost = {
      call: async (method, payload) => {
        const f = window.fixture;
        f.calls.push({ method, payload });
        if (method === 'getState') return f.state;
        if (method === 'checkRelay') return f.relay ?? null;
        if (method === 'listFriends') return f.friends ?? null;
        if (method === 'alwaysOnStatus') return f.alwaysOn ?? { enabled: false, running: false, name: 'Always-on PC', error: null };
        if (method === 'publicAddressStatus') return { state: 'off', address: null, detail: 'No public address is set for this server.', approveUrl: null };
        if (method === 'groupRecoveryStatus') return null;
        if (method === 'checkGameGateway') return f.gatewayCheck ?? { enabled: false, ready: false, host: null, port: null, detail: 'Player gateway is off' };
        if (method === 'accountStatus') return f.accountStatus ?? { configured: false, signedIn: false, online: false, username: null, detail: 'not configured' };
        if (method === 'accountRequests') return [];
        if (method === 'accountFriendRequests') return [];
        if (method === 'accountFriends') return [];
        if (method === 'listHostingGroups') return f.hostingGroups ?? [];
        return undefined;
      },
    };
  }, { state, extra });
  await page.goto('file://' + fileURLToPath(new URL('../apps/desktop/index.html', import.meta.url)));
  await page.waitForFunction(() => document.querySelector('#activity-message').textContent.startsWith('Ready'));
  return page;
}
async function openWorkspace(page, id = 'a'.repeat(32)) {
  await page.click(`#server-list [data-action="open"][data-id="${id}"]`);
  await page.waitForFunction(() => !document.querySelector('#server-workspace-header').hidden);
}
const callCount = (page, method) => page.evaluate((m) => window.fixture.calls.filter((c) => c.method === m).length, method);

test('while the Multi-host card is on screen, a take-over on another PC updates the holder and join address', async (t) => {
  const page = await open(t, relayGroupState({ remote: true }), { relay: parkedStatus() });
  await openWorkspace(page);
  await page.evaluate(() => window.seedDashboard.selectPage('peers', true));
  await page.waitForTimeout(150);
  assert.equal(await page.locator('#relay-holder').textContent(), 'Waiting with the group'); // Redesign 7/7: sentence case, names keep their case

  // Bob takes over and starts hosting; nothing in THIS PC's state changes, only the relay knows.
  await page.evaluate((status) => { window.fixture.relay = status; }, remoteStatus(true));
  // The card polls its own read (8 s) instead of waiting for a manual Check status.
  await page.waitForFunction(() => document.querySelector('#relay-holder').textContent.includes('With Bob-PC'), null, { timeout: 12000 });
  assert.match(await page.locator('#relay-holder').textContent(), /· hosting$/);
  await page.waitForFunction(() => document.querySelector('#relay-join').hidden === false, null, { timeout: 4000 });
  assert.equal((await page.locator('#relay-join-value').textContent()).trim(), 'shared-world.joinmc.link');
});

test('a custody change reported by the group members refreshes the relay read immediately', async (t) => {
  const page = await open(t, relayGroupState({ remote: true }), {
    relay: parkedStatus(),
    friends: { members: [{ name: 'AuditPC', fingerprint: DEVICE, you: true }, { name: 'Bob', fingerprint: OTHER, you: false }], owner: DEVICE, canManage: true, custody: 'parked', holder: null },
  });
  await openWorkspace(page);
  await page.evaluate(() => window.seedDashboard.selectPage('peers', true));
  await page.waitForTimeout(150);
  const before = await callCount(page, 'checkRelay');
  await page.evaluate((status) => {
    window.fixture.relay = status;
    window.fixture.friends = { ...window.fixture.friends, custody: 'held', holder: 'Bob' };
  }, remoteStatus(true));
  await page.click('#refresh-friends');
  await page.waitForFunction(() => document.querySelector('#friend-holder').textContent.includes('World held by Bob'));
  await page.waitForFunction((n) => window.fixture.calls.filter((c) => c.method === 'checkRelay').length > n, before, { timeout: 4000 });
  await page.waitForFunction(() => document.querySelector('#relay-holder').textContent.includes('With Bob-PC'));
});

test('a checked-out holder that is not hosting is never reported as hosting', async (t) => {
  const page = await open(t, relayGroupState({ remote: true }), { relay: remoteStatus(null) });
  await openWorkspace(page);
  await page.evaluate(() => window.seedDashboard.selectPage('peers', true));
  await page.waitForTimeout(150);
  assert.equal((await page.locator('#relay-holder').textContent()).trim(), 'With Bob-PC · not hosting');
  assert.match(await page.locator('#relay-help').textContent(), /Ask Bob-PC to press Start server/);
  assert.equal(await page.locator('#relay-join-note').isVisible(), false, 'no join address is promised for an idle holder');
  assert.equal(await page.locator('#relay-join').isVisible(), false);
});

test('the relay peer row describes where it is managed instead of a removed Take over action', async (t) => {
  const state = relayGroupState({ server: { ownership: { state: 'owned', owner: DEVICE } } });
  const page = await open(t, state);
  await openWorkspace(page);
  await page.evaluate(() => window.seedDashboard.selectPage('settings', true));
  await page.waitForTimeout(150);
  const text = await page.locator('#peer-list').textContent();
  assert.match(text, /MANAGED FROM THE MULTI-HOST CARD/);
  assert.doesNotMatch(text, /TAKE OVER/i);
});

test('a group created on this PC with no world is your group, not a remote group', async (t) => {
  const state = baseState();
  const page = await open(t, state, {
    accountStatus: { configured: true, signedIn: true, online: true, username: 'angel', detail: 'Signed in' },
    hostingGroups: [{ fingerprint: PIN, name: 'angel’s group', serverId: null, serverName: null, pending: true, localAuthority: true }],
  });
  await page.evaluate(() => window.seedDashboard.selectPage('friends', true));
  await page.waitForFunction(() => document.querySelector('#hosting-group-list').textContent.includes('Your group'));
  const text = await page.locator('#hosting-group-list').textContent();
  assert.match(text, /Your group — no world yet/);
  assert.match(text, /Created on this PC/);
  assert.doesNotMatch(text, /Remote group/);
});

// Always-on 2/2: App settings no longer pick a relay (a group's PC comes from its invitation, and "Keep this group
// online" moves it). Saving startup preferences must keep the saved address settings and never change the group.
test('App settings have no relay or park-on-stop choice; saving preferences keeps the group and saved addresses', async (t) => {
  const state = baseState();
  state.peers = [{ name: 'Relay PC', fingerprint: PIN, host: '10.0.0.9', port: 8443 }];
  state.settings = { persistentAddress: true, gatewayAddress: 'mini.example:25565', startAtLogin: false };
  const page = await open(t, state);
  assert.equal(await page.locator('#park-on-stop').count(), 0, 'the switch is removed from the page, not hidden');
  await page.evaluate(() => window.seedDashboard.selectPage('settings', true));
  assert.equal(await page.locator('#settings-cat-network, #relay-peer, #gateway-address, #persistent-address').count(), 0);
  await page.locator('#settings-cat-app').click();
  await page.locator('#start-at-login').check();
  await page.click('#save-settings');
  await page.waitForFunction(() => window.fixture.calls.some((c) => c.method === 'saveSettings'));
  assert.deepEqual(await page.evaluate(() => window.fixture.calls.find((c) => c.method === 'saveSettings').payload), { persistentAddress: true, gatewayAddress: 'mini.example:25565', startAtLogin: true });
  assert.equal(await page.evaluate(() => window.fixture.calls.some((c) => c.method === 'saveRelay')), false);
});

// Always-on 2/2 removed the player-address check of the old always-on gateway; the group's address is now shown in
// full on the PC that keeps the group online (tests/keep-online-ui.test.mjs).
