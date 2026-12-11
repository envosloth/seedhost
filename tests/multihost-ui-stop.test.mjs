import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { RelayNode } from '../dist/src/core/relay.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';

// Stopping a shared world: the hand-off to the always-on PC can fail AFTER the world was stopped and saved.
// That is a next step, not a failed stop, and the UI must say so and keep the retry within reach.
const PIN = 'c'.repeat(64);
const DEVICE = 'a'.repeat(64);
let browser;
test.before(async () => { browser = await chromium.launch({ executablePath: chromium.executablePath(), headless: true }); });
test.after(async () => { await browser?.close(); });

function server(overrides = {}) {
  const entry = {
    id: 'a'.repeat(32), name: 'Shared world', state: 'offline', active: true,
    serverDir: '/fixture/server', storeDir: '/fixture/store', snapshotId: 's1',
    ownership: { state: 'owned', owner: DEVICE },
    group: { fingerprint: PIN, parkOnStop: true },
    profile: { executable: '/fixture/java', args: ['-jar', 'server.jar', 'nogui'] },
    mods: { server: [], client: [] }, playerPort: 25565, configured: true, processAlive: false,
  };
  return Object.assign(entry, overrides);
}
function state0(overrides = {}) {
  const entry = server(overrides.server);
  return {
    version: '0.7.0-alpha', deviceId: DEVICE, deviceName: 'AuditPC',
    settings: { persistentAddress: false, gatewayAddress: '', startAtLogin: false }, appPrefs: {},
    peers: [{ name: 'Relay PC', fingerprint: PIN, host: '10.0.0.9', port: 8443 }],
    logs: [], relay: { name: 'Relay PC', fingerprint: PIN, parkOnStop: true }, pendingGroups: [],
    gateway: { enabled: false, localPort: 25565, state: 'off', detail: '' },
    onboarding: { version: 1, step: 'server', dismissed: true, completed: true, skipped: [], draft: { name: 'x', loader: 'vanilla', gameVersion: '', memoryMiB: 2048 } },
    server: entry, servers: [server({ ...entry })], busy: false, publicAgent: true, incomingHandoff: null, appNotice: null,
  };
}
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
        if (f.fail === method) {
          if (method === 'stopServer' && f.stopDidStop) {
            // The real Stop stops and saves before the publication step can fail.
            const entry = f.state.server;
            entry.state = 'offline'; entry.processAlive = false; entry.snapshotId = 's2';
            f.state.servers[0].state = 'offline'; f.state.servers[0].snapshotId = 's2';
          }
          throw new Error('Error invoking remote method \'seedhost:call\': Error: ' + (f.failMessage || 'fixture refusal'));
        }
        if (method === 'getState') return f.state;
        // Stop stays in progress until the test releases it, so each step's progress text can be read.
        if (method === 'stopServer' && f.holdStop) return new Promise((resolve) => { f.releaseStop = resolve; });
        if (method === 'checkRelay') return f.relay ?? null;
        if (method === 'listFriends') return f.friends ?? null;
        if (method === 'alwaysOnStatus') return { enabled: false, running: false, name: 'Always-on PC', error: null };
        if (method === 'publicAddressStatus') return { state: 'off', address: null, detail: 'No public address is set for this server.', approveUrl: null };
        if (method === 'groupRecoveryStatus') return null;
        if (method === 'accountStatus') return f.accountStatus ?? { configured: false, signedIn: false, online: false, username: null, detail: 'not configured' };
        if (method === 'accountRequests' || method === 'accountFriendRequests' || method === 'accountFriends') return [];
        if (method === 'listHostingGroups') return f.hostingGroups ?? [];
        return undefined;
      },
    };
  }, { state, extra });
  await page.goto('file://' + fileURLToPath(new URL('../apps/desktop/index.html', import.meta.url)));
  await page.waitForFunction(() => document.querySelector('#activity-message').textContent.startsWith('Ready'));
  return page;
}
async function workspace(page) {
  await page.click(`#server-list [data-action="open"][data-id="${'a'.repeat(32)}"]`);
  await page.waitForFunction(() => !document.querySelector('#server-workspace-header').hidden);
  await page.evaluate(() => window.seedDashboard.selectPage('operate', true));
}
const stopCalls = (page) => page.evaluate(() => window.fixture.calls.filter((c) => c.method === 'stopServer').length);

test('a stopped-and-saved world with a pending hand-off is a notice with a Retry hand-off button, not a failed stop', async (t) => {
  const page = await open(t, state0({ server: { state: 'running', processAlive: true } }), {
    fail: 'stopServer', stopDidStop: true,
    failMessage: 'The server stopped and the world is saved on this PC. The always-on PC could not be reached, so the hand-off is still pending. Press Stop again to retry the hand-off.',
  });
  await workspace(page);
  await page.click('#stop-server');
  await page.waitForFunction(() => !document.querySelector('#publish-pending').hidden);
  assert.equal(await page.locator('#error-banner').isVisible(), false, 'the red error banner stays closed');
  const notice = await page.locator('#publish-pending-copy').textContent();
  assert.match(notice, /stopped and the world is saved/i);
  assert.match(notice, /Press Stop again to retry the hand-off/i);
  assert.equal(await page.locator('#retry-publish').isVisible(), true);
  assert.equal(await page.locator('#retry-publish').isEnabled(), true);
  assert.equal(await page.locator('#server-status').textContent(), 'Stopped');
  await page.waitForTimeout(350); // the power switch morphs back to Start
  assert.equal(await page.locator('#stop-server').isVisible(), false);
  assert.equal(await stopCalls(page), 1);

  // Stopping from Home's running strip has no workspace header: the same sentence must reach the app notice.
  await page.click('#home-tab');
  await page.waitForFunction(() => !document.querySelector('#app-notice').hidden);
  assert.match(await page.locator('#app-notice').textContent(), /Press Stop again to retry the hand-off/);
  await page.click(`#server-list [data-action="open"][data-id="${'a'.repeat(32)}"]`);
  await page.evaluate(() => window.seedDashboard.selectPage('operate', true));
  await page.waitForFunction(() => !document.querySelector('#publish-pending').hidden);

  // The retry uses the ordinary Stop method; with no process running it only publishes.
  await page.evaluate(() => {
    window.fixture.fail = null;
    window.fixture.state.server.ownership = { state: 'transferred', owner: 'c'.repeat(64) };
    window.fixture.state.servers[0].ownership = { state: 'transferred', owner: 'c'.repeat(64) };
  });
  await page.click('#retry-publish');
  await page.waitForFunction(() => document.querySelector('#publish-pending').hidden);
  assert.equal(await stopCalls(page), 2);
});

test('while Stop runs, the progress line says which step it is on in plain words', async (t) => {
  const page = await open(t, state0({ server: { state: 'running', processAlive: true } }), { holdStop: true });
  await workspace(page);
  await page.click('#stop-server');
  const shows = async (busy, text, step) => {
    await page.evaluate((busy) => { window.fixture.state.busy = busy; window.fixture.state.server.state = 'stopping'; }, busy);
    await page.waitForFunction((text) => document.querySelector('#activity-message').textContent === text
      && document.querySelector('#action-loading .loading-label').textContent === text, text, { timeout: 5000 })
      .catch(async () => assert.fail(`expected "${text}" for ${busy}, saw "${await page.locator('#activity-message').textContent()}" / "${await page.locator('#action-loading .loading-label').textContent()}"`));
    // The step row under the name follows the same real step (not a guess from the console).
    const steps = await page.evaluate(() => [...document.querySelectorAll('.lifecycle-step')].map((node) => (node.classList.contains('is-active') ? '*' : '') + node.textContent));
    assert.deepEqual(steps, step, `steps for ${busy}`);
  };
  await shows('stopServer: stopping', 'Minecraft is saving the world…', ['*Saving the world', 'Safety copy', 'Sending to the group', 'Stopped']);
  await shows('stopServer: saving', 'Making a safety copy of the world…', ['Saving the world', '*Safety copy', 'Sending to the group', 'Stopped']);
  await page.screenshot({ path: path.join(process.env.TMPDIR, 'seedhost-stop-progress-safety-copy.png') });
  await shows('stopServer: publishing', 'Sending the world to the group…', ['Saving the world', 'Safety copy', '*Sending to the group', 'Stopped']);
  await page.evaluate(() => {
    const f = window.fixture; f.state.busy = false;
    for (const entry of [f.state.server, f.state.servers[0]]) { entry.state = 'offline'; entry.processAlive = false; entry.ownership = { state: 'transferred', owner: 'c'.repeat(64) }; }
    f.releaseStop();
  });
  await page.waitForFunction(() => document.querySelector('#activity-message').textContent.startsWith('Ready'));
});

test('a world without a group shows no group step while it stops', async (t) => {
  const page = await open(t, state0({ server: { state: 'running', processAlive: true, group: null } }), { holdStop: true });
  await workspace(page);
  await page.click('#stop-server');
  await page.evaluate(() => { window.fixture.state.busy = 'stopServer: saving'; window.fixture.state.server.state = 'stopping'; });
  await page.waitForFunction(() => document.querySelector('#activity-message').textContent === 'Making a safety copy of the world…');
  const steps = await page.evaluate(() => [...document.querySelectorAll('.lifecycle-step')].map((node) => (node.classList.contains('is-active') ? '*' : '') + node.textContent));
  assert.deepEqual(steps, ['Saving the world', '*Safety copy', 'Stopped']);
  await page.evaluate(() => { const f = window.fixture; f.state.busy = false; f.state.server.state = 'offline'; f.state.server.processAlive = false; f.releaseStop(); });
});

test('a failed group Start says the always-on PC was unreachable instead of blaming Java', async (t) => {
  const state = state0();
  state.server = null; state.servers = []; state.relay = null;
  state.pendingGroups = [{ fingerprint: PIN, name: 'Relay PC', parkOnStop: true, since: 1 }];
  const page = await open(t, state, {
    accountStatus: { configured: true, signedIn: true, online: true, username: 'angel', detail: 'Signed in' },
    hostingGroups: [{ fingerprint: PIN, name: 'Shared group', serverId: null, serverName: null, pending: true, localAuthority: false }],
    fail: 'startGroup', failMessage: 'The relay is unreachable (connect ETIMEDOUT). Hosting status is unknown; nothing was started.',
  });
  await page.evaluate(() => window.seedDashboard.selectPage('friends', true));
  await page.waitForFunction(() => document.querySelector('#hosting-group-list').textContent.includes('Start server'));
  await page.click('#hosting-group-list button');
  await page.waitForFunction(() => !document.querySelector('#error-banner').hidden);
  assert.match(await page.locator('#error-text').textContent(), /^Couldn’t start the shared world: /);
  const feedback = await page.locator('#hosting-group-feedback').textContent();
  assert.match(feedback, /always-on PC could not be reached/);
  assert.doesNotMatch(feedback, /Java/, 'a network failure is not answered with Java advice');
});

test('a failed group Start that needs local Java points at the Java settings', async (t) => {
  const state = state0();
  state.server = null; state.servers = []; state.relay = null;
  state.pendingGroups = [{ fingerprint: PIN, name: 'Relay PC', parkOnStop: true, since: 1 }];
  const page = await open(t, state, {
    accountStatus: { configured: true, signedIn: true, online: true, username: 'angel', detail: 'Signed in' },
    hostingGroups: [{ fingerprint: PIN, name: 'Shared group', serverId: null, serverName: null, pending: true, localAuthority: false }],
    fail: 'startGroup', failMessage: 'Choose an approved local Java runtime in this server’s settings, then retry Start.',
  });
  await page.evaluate(() => window.seedDashboard.selectPage('friends', true));
  await page.waitForFunction(() => document.querySelector('#hosting-group-list').textContent.includes('Start server'));
  await page.click('#hosting-group-list button');
  await page.waitForFunction(() => !document.querySelector('#error-banner').hidden);
  const feedback = await page.locator('#hosting-group-feedback').textContent();
  assert.match(feedback, /Settings → Java & memory/);
  assert.doesNotMatch(feedback, /always-on PC could not be reached/);
});

// ---------------------------------------------------------------- core behaviour behind the notice
async function relayFixture(t, parkOnStop) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'seed-multihost-stop-'));
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), 'fixture');
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log: () => {} });
  await relay.open();
  await relay.listen();
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity(), {
    resolveGroupLaunchProfile: async (_dir, local) => local.executable ? local : { executable: process.execPath, args: [path.resolve('tools/fake-java-server.mjs'), '--lifetime-ms=30000'] },
  });
  await app.open();
  await relay.trust('Host', app.identity.fingerprint);
  await app.addPeer({ name: 'Relay', fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  await app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop });
  await app.importExisting(source, true);
  await app.saveProfile({ executable: process.execPath, args: [path.resolve('tools/fake-java-server.mjs'), '--lifetime-ms=30000'] });
  t.after(async () => { await app.close().catch(() => {}); await relay.close().catch(() => {}); await rm(root, { recursive: true, force: true }); });
  return { app, relay };
}
async function until(check) { const end = Date.now() + 15000; while (Date.now() < end) { if (await check()) return; await delay(50); } throw new Error('timeout'); }

test('a clean group Stop always hands the world to the always-on PC', async (t) => {
  // The UI no longer offers a park-on-stop switch, so the hand-back must not depend on a hidden preference.
  const { app } = await relayFixture(t, false);
  await app.startServer(true);
  await until(async () => (await app.getState()).server.state === 'running');
  await app.stopServer();
  const state = await app.getState();
  assert.equal(state.server.ownership.state, 'transferred');
  assert.equal(state.server.ownership.owner, state.relay.fingerprint);
});

test('when the hand-off fails, the stop still stopped and saved the world', async (t) => {
  const { app, relay } = await relayFixture(t, true);
  await app.startServer(true);
  await until(async () => (await app.getState()).server.state === 'running');
  const before = (await app.getState()).server.snapshotId;
  await relay.close();
  await assert.rejects(app.stopServer());
  const state = await app.getState();
  assert.equal(state.server.state, 'offline', 'Java really did stop');
  assert.equal(state.server.ownership.state, 'owned', 'the world is still safely held here');
  assert.notEqual(state.server.snapshotId, before, 'the final snapshot was committed before publication failed');
});
