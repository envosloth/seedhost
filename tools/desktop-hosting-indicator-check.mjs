// Visible Electron check for "someone else is hosting": Alice's real desktop app (real main, preload, IPC and
// renderer) is in a group whose world Bob is hosting right now. Bob is a real SeedHostApplication in this process
// hosting tools/fake-java-server.mjs (NOT Minecraft); the group relay is a real in-process RelayNode. Every connection
// is pinned TLS on loopback. Only the native folder picker / message boxes are answered by QA.
// Usage: node tools/desktop-hosting-indicator-check.mjs --profile-root=<absolute disposable dir>
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import { dismissInitialSetup } from './desktop-test-setup.mjs';

const option = name => process.argv.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3);
const root = option('profile-root');
if (!root || !path.isAbsolute(root) || /[\0\r\n]/.test(root)) throw new Error('An explicit absolute disposable --profile-root is required');
const project = process.cwd();
const dist = file => pathToFileURL(path.join(project, 'dist/src/core', file)).href;
const { RelayNode } = await import(dist('relay.js'));
const { SeedHostApplication } = await import(dist('application.js'));
const { createIdentity } = await import(dist('peer-transport.js'));
const fake = path.join(project, 'tools/fake-java-server.mjs');
const linuxKeyring = process.platform === 'linux' ? ['--password-store=gnome-libsecret'] : [];
const env = { ...process.env, SEEDHOST_TEST_LOOPBACK: '1' }; delete env.ELECTRON_RUN_AS_NODE; delete env.SEEDHOST_ACCOUNT_SERVICE;
const step = text => console.log('STEP ' + text);
const errors = [];
let app, relay, bob;
const call = (page, method, payload) => page.evaluate(({ method, payload }) => window.seedhost.call(method, payload), { method, payload });
async function until(check, label, ms = 30000) { const end = Date.now() + ms; for (;;) { const v = await check(); if (v) return v; if (Date.now() > end) throw new Error('Timed out: ' + label); await new Promise(r => setTimeout(r, 200)); } }
// No clipped text, nothing outside the window, and the banner never overlaps the server title row.
async function layout(page, selectors) {
  const problems = await page.evaluate(selectors => {
    const out = [], width = innerWidth;
    for (const selector of selectors) for (const el of document.querySelectorAll(selector)) {
      if (!el.getClientRects().length) continue;
      const r = el.getBoundingClientRect();
      if (r.left < 0 || r.right > width + 1) out.push(`${selector} outside the window (${Math.round(r.left)}..${Math.round(r.right)})`);
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow !== 'ellipsis') out.push(`${selector} clips "${el.textContent.trim().slice(0, 40)}"`);
    }
    const banner = document.querySelector('#hosted-elsewhere'), identity = document.querySelector('.server-identity');
    if (banner && identity && banner.getClientRects().length && identity.getClientRects().length) {
      const a = banner.getBoundingClientRect(), b = identity.getBoundingClientRect();
      if (a.top < b.bottom - 1 && b.top < a.bottom - 1 && a.left < b.right && b.left < a.right) out.push('banner overlaps the server title row');
    }
    return out;
  }, selectors);
  assert.deepEqual(problems, [], 'layout');
}
const shot = async (page, name) => { const file = path.join(root, name + '.png'); await page.screenshot({ path: file }); console.log('SCREENSHOT ' + file); };

try {
  await mkdir(root, { recursive: true });
  step('Real group relay and Bob’s real app (fixture server process, loopback only).');
  relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Friends SMP group' });
  await relay.open(); await relay.listen();
  bob = new SeedHostApplication(path.join(root, 'bob'), await createIdentity(), { resolveGroupLaunchProfile: async () => ({ executable: process.execPath, args: [fake, '--lifetime-ms=600000'] }) });
  await bob.open();

  step('Alice’s visible Electron app with an isolated profile.');
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [...linuxKeyring, path.join(project, 'dist/apps/desktop/main.js'), '--profile-root=' + path.join(root, 'alice')], env, timeout: 30000 });
  const page = await app.firstWindow(); page.setDefaultTimeout(20000);
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
  await dismissInitialSetup(page);
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setFullScreen(false); w.setSize(1280, 820); });
  const alice = (await call(page, 'getState')).deviceId;

  step('Alice imports a disposable world and makes it a group world on the relay.');
  const source = path.join(root, 'source'); await mkdir(source, { recursive: true });
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n'); await writeFile(path.join(source, 'world-fixture.bin'), 'friends-smp');
  await app.evaluate(({ dialog }, source) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] }); }, source);
  await page.locator('#home-tab').click(); await page.locator('#import-server').click();
  await until(async () => (await call(page, 'getState')).server?.name, 'imported world');
  await relay.trust('Alice', alice); await relay.setOwner(alice);
  await call(page, 'addPeer', { name: relay.name, fingerprint: relay.identity.fingerprint, host: relay.endpoint.host, port: relay.endpoint.port });
  await call(page, 'saveRelay', { fingerprint: relay.identity.fingerprint, parkOnStop: false });
  const code = (await call(page, 'createInvite')).code;
  await bob.joinHostingGroup({ code, name: 'Bob' });
  await call(page, 'parkAtRelay');
  await until(async () => !(await call(page, 'getState')).busy, 'park finished');

  step('Bob takes the world and starts hosting it.');
  const pin = relay.identity.fingerprint;
  await bob.claimPendingGroup(pin); await relay.settled();
  await bob.saveProfile({ executable: process.execPath, args: [fake, '--lifetime-ms=600000'] });
  await bob.startGroup(pin, true);
  assert.equal((await bob.getState()).server.state, 'running');

  step('Home on Alice’s PC: the world shows an animated “Hosted by Bob”.');
  await page.locator('#home-tab').click();
  const indicator = page.locator('#server-list .hosting-indicator.is-elsewhere');
  await indicator.filter({ hasText: 'Hosted by Bob' }).waitFor({ timeout: 15000 });
  const pulse = await page.evaluate(() => getComputedStyle(document.querySelector('.hosting-indicator.is-elsewhere .hosting-dot'), '::after').animationName);
  assert.notEqual(pulse, 'none', 'the live ring pulses');
  console.log('OBSERVED HOME ' + JSON.stringify({ label: (await indicator.textContent()).trim(), pulse }));
  await layout(page, ['#server-list .hosting-indicator', '#server-list .server-card-meta', '#server-list .server-row-name']);
  await page.waitForTimeout(400);
  await shot(page, '01-home-hosted-by-bob');

  step('Alice opens the server: banner with host, since, address and Bob’s live PC stats.');
  await page.locator('#server-list .server-row.is-hosted-elsewhere').click();
  await page.locator('#hosted-elsewhere').waitFor({ state: 'visible' });
  await page.locator('#hosted-elsewhere-updated').filter({ hasText: /^Live · updated/ }).waitFor({ timeout: 20000 });
  const banner = await page.evaluate(() => Object.fromEntries(['title', 'since', 'address', 'updated', 'cpu', 'ram', 'server', 'players', 'uptime'].map(id => [id, document.getElementById('hosted-elsewhere-' + id).textContent])));
  console.log('OBSERVED BANNER ' + JSON.stringify(banner));
  assert.equal(banner.title, 'Bob is hosting this server');
  assert.match(banner.since, /^Since /);
  assert.match(banner.ram, /^\d+\.\d \/ \d+\.\d GB$/, 'Bob’s RAM used / total');
  assert.match(banner.server, /^(\d+ MB|\d+\.\d GB)$/, 'the hosted server process memory');
  assert.match(banner.uptime, /\d/);
  // CPU needs two readings on Bob's PC, about one refresh apart.
  await page.locator('#hosted-elsewhere-cpu').filter({ hasText: /%$/ }).waitFor({ timeout: 20000 });
  console.log('OBSERVED CPU ' + await page.locator('#hosted-elsewhere-cpu').textContent());
  await layout(page, ['#hosted-elsewhere', '#hosted-elsewhere strong', '.hosted-elsewhere-meta', '#hosted-elsewhere dd', '#hosted-elsewhere dt', '#hosted-elsewhere-updated']);
  await page.waitForTimeout(400);
  await shot(page, '02-server-page-host-stats');
  step('The banner also fits the minimum 1000 × 700 window.');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1000, 700));
  await page.waitForFunction(() => innerWidth <= 1000);
  await layout(page, ['#hosted-elsewhere', '#hosted-elsewhere strong', '.hosted-elsewhere-meta', '#hosted-elsewhere dd', '#hosted-elsewhere dt', '#hosted-elsewhere-updated']);
  await shot(page, '02b-server-page-min-window');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 820));

  step('Reduced motion stops the pulse in the real app.');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#hosted-elsewhere .hosting-dot'), '::after').animationName), 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  step('Bob stops: the banner goes away and Home says Stopped.');
  await bob.stopServer();
  await page.locator('#hosted-elsewhere').waitFor({ state: 'hidden', timeout: 20000 });
  await page.locator('#home-tab').click();
  await page.locator('#server-list .hosting-indicator.is-stopped').waitFor({ timeout: 15000 });
  await shot(page, '03-home-after-bob-stopped');
  assert.deepEqual(errors, []);
  console.log('PASS: real Electron shows Hosted by Bob on Home, Bob’s live PC stats on the server page, and clears both when Bob stops.');
} catch (error) {
  process.exitCode = 1; console.error(error);
  const page = app ? await app.firstWindow().catch(() => null) : null;
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
} finally {
  console.log('ARTIFACT_DIR=' + root);
  if (app) await Promise.race([app.close().catch(e => console.error(e)), new Promise(r => setTimeout(r, 15000))]);
  if (bob) await bob.close().catch(e => console.error(e));
  if (relay) await relay.close().catch(e => console.error(e));
}
