import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

// "Keep this group online" (Always-on 2/2): one switch on Sharing → Group, the two modes as a clear choice, and a
// status anyone in the group understands (which PC keeps it online, mode, online/offline, the group's address, who is
// hosting now, what Start does). Real Electron renderer with the TEST-ONLY fixture bridge; no backend, network or world.
let app, page;
const errors = [];
const pin = 'c'.repeat(64), mini = 'd'.repeat(64), bob = 'e'.repeat(64);
before(async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'seed-keep-online-ui-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(5000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } assert.deepEqual(errors, []); });
const read = () => page.evaluate(() => window.dashboardFixture.read());
const text = id => page.locator(id).textContent();
/** Open the group world's Sharing → Group page with `status` as the keep-online answer (or `error`). */
async function open(status, { error = null, hold = null, hosting = null, legacy = null } = {}) {
  await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.evaluate(({ pin, bob, status, error, hold, hosting, legacy }) => {
    const f = window.dashboardFixture.read();
    f.state.relay = { name: 'Group', fingerprint: pin, parkOnStop: true };
    f.state.server.group = { name: 'Group', fingerprint: pin, parkOnStop: true };
    f.state.servers[0].group = { fingerprint: pin, parkOnStop: true };
    f.state.server.ownership = { state: 'transferred', owner: pin }; f.state.pendingGroups = [];
    const responses = { keepOnlineStatus: error ? { error } : { value: status }, keepOnlineSet: { value: status }, keepOnlineApprove: { value: { ...status, request: null } },
      groupHostingOverview: { value: [hosting ? { serverId: 'alpha', hosting: true, holder: bob, holderName: hosting, holderIsThisPc: false } : { serverId: 'alpha', hosting: false, holder: null, holderName: null, holderIsThisPc: false }] } };
    if (legacy) responses.alwaysOnStatus = { value: legacy };
    window.dashboardFixture.set({ state: f.state, friends: { members: [{ name: 'Angel', fingerprint: f.state.deviceId, you: true }], canManage: true, owner: f.state.deviceId, custody: 'parked', holder: null },
      responses, ...(hold ? { holdCalls: [hold] } : {}) });
    document.dispatchEvent(new Event('visibilitychange'));
  }, { pin, bob, status, error, hold, hosting, legacy });
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click(); await page.locator('#sharing-tab').click(); await page.locator('#peers-tab').click();
  await page.waitForFunction(() => !document.getElementById('keep-online-card').hidden && !/Checking/.test(document.getElementById('keep-online-status').textContent));
}
const base = { fingerprint: pin, mode: 'off', keptBy: null, keptByThisPc: false, waitingForOwner: false, request: null, youOwn: true, address: null, addressState: null, addressDetail: null, problem: null, migrated: false };
const here = { keptBy: 'Angel', keptByThisPc: true, address: 'mossy.tun.ply.gg', addressState: 'reachable', addressDetail: 'Online' };
const lastSet = async () => (await read()).calls.filter(c => c.method === 'keepOnlineSet').at(-1)?.payload;

test('off: one switch, modes hidden while off, and the owner allows another PC with one click', async () => {
  await open({ ...base, request: { device: mini, deviceName: 'Mini PC', mode: 'address', approved: false } });
  const sw = page.locator('#keep-online-switch');
  assert.equal(await sw.getAttribute('role'), 'switch');
  assert.equal(await sw.isChecked(), false);
  assert.equal(await sw.isEnabled(), true);
  assert.equal(await page.locator('#keep-online-modes').isVisible(), false, 'mode options stay hidden while off');
  assert.match(await text('#keep-online-status'), /^Off\./);
  assert.match(await text('#keep-online-request-text'), /Mini PC wants to keep this group online \(Address \+ hand-offs\)/);
  await page.evaluate(() => { const f = window.dashboardFixture.read(); window.dashboardFixture.set({ responses: { ...f.responses, keepOnlineStatus: { value: { ...f.responses.keepOnlineStatus.value, request: null } } } }); });
  await page.locator('#keep-online-allow').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'keepOnlineApprove'));
  assert.deepEqual((await read()).calls.find(c => c.method === 'keepOnlineApprove').payload, { fingerprint: pin, device: mini, allow: true });
  await page.waitForFunction(() => document.getElementById('keep-online-request').hidden);
});

test('flipping the switch sends the default mode, reveals the modes, and says it is turning on while it waits', async () => {
  await open(base, { hold: 'keepOnlineSet' });
  assert.equal(await page.locator('#keep-online-modes').isVisible(), false, 'modes start hidden while off');
  await page.locator('#keep-online-switch').click();
  await page.waitForFunction(() => window.dashboardFixture.read().heldCalls?.keepOnlineSet);
  assert.deepEqual(await lastSet(), { fingerprint: pin, mode: 'address' });
  assert.match(await text('#keep-online-status'), /Turning on \(Address \+ hand-offs\)…/);
  assert.equal(await page.locator('#keep-online-modes').isVisible(), true, 'modes appear once turning on');
  assert.equal(await page.locator('#keep-online-switch').isDisabled(), true, 'no second flip while the first is on its way');
  await page.evaluate(() => window.dashboardFixture.releaseCall('keepOnlineSet'));
});

test('on here and online: facts in plain words, the address in full with a copy button; mode change and off', async () => {
  await open({ ...base, mode: 'address', ...here });
  assert.equal(await page.locator('#keep-online-switch').isChecked(), true);
  assert.equal(await text('#keep-online-by'), 'This PC');
  assert.equal(await text('#keep-online-mode-label'), 'Address + hand-offs');
  assert.match(await text('#keep-online-online'), /^Online/);
  assert.equal(await page.locator('#keep-online-online').getAttribute('data-state'), 'online');
  assert.equal(await text('#keep-online-address code'), 'mossy.tun.ply.gg');
  assert.equal(await page.locator('#keep-online-address code').evaluate(n => n.scrollWidth <= n.clientWidth + 1), true, 'the address is never cut short');
  assert.equal(await page.locator('#keep-online-address-copy').count(), 1);
  assert.equal(await text('#keep-online-host'), 'Nobody right now');
  assert.match(await text('#keep-online-explain'), /even when the last host’s PC is off/);
  await page.locator('#keep-online-mode-server').click(); // the fixture answers with the saved setting, which puts the radio back
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'keepOnlineSet'));
  assert.deepEqual(await lastSet(), { fingerprint: pin, mode: 'server' }, 'while on, a mode change applies at once');
  await page.waitForFunction(() => !document.getElementById('keep-online-switch').disabled);
  await page.locator('#keep-online-switch').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.filter(c => c.method === 'keepOnlineSet').length === 2);
  assert.deepEqual(await lastSet(), { fingerprint: pin, mode: 'off' });
});

test('Sharing → Addresses points at the one group address while a PC keeps the group online', async () => {
  await open({ ...base, mode: 'address', ...here });
  await page.locator('#tunnels-tab').click();
  await page.waitForFunction(() => !document.getElementById('group-address-kept').hidden);
  assert.match(await text('#group-address-kept-text'), /This PC keeps the group online\. The group’s address, mossy\.tun\.ply\.gg, works whoever hosts\./);
  assert.equal(await page.locator('#group-address').isVisible(), false, 'the older per-group address (an extra playit agent) steps aside');
  assert.equal(await page.locator('#player-gateway').count(), 0);
  assert.doesNotMatch(await page.locator('#tunnels-panel').innerText(), /^null$/m, 'nothing renders a stray "null"');
  await page.locator('#group-address-kept-open').click();
  await page.waitForFunction(() => !document.getElementById('peers-panel').hidden);
  // Off: the note goes away.
  await open({ ...base });
  await page.locator('#tunnels-tab').click();
  assert.equal(await page.locator('#group-address-kept').isHidden(), true);
});

test('Address + server here, world stopped: Hosting now says nobody (muted), the rule is in the explain line, and a Java problem is shown', async () => {
  await open({ ...base, mode: 'server', ...here, problem: 'No Java runtime is installed on this PC.' });
  assert.equal(await text('#keep-online-mode-label'), 'Address + server');
  assert.equal(await text('#keep-online-host'), 'Nobody right now', 'who hosts right now, never the rule');
  assert.equal(await page.locator('#keep-online-host').evaluate(n => n.classList.contains('is-missing')), true, 'nobody hosting is muted');
  assert.match(await text('#keep-online-explain'), /When nobody else hosts, this PC runs the world\./);
  assert.match(await text('#keep-online-explain'), /When a friend presses Start, .*hosting moves to their PC/);
  assert.match(await text('#keep-online-status'), /No Java runtime is installed on this PC\./);
});

test('on here but offline: the address problem is said plainly and the missing address is muted', async () => {
  await open({ ...base, mode: 'address', ...here, address: null, addressState: 'error', addressDetail: 'playit switched this agent off: your account is over its agent limit.' });
  assert.match(await text('#keep-online-online'), /^Offline/);
  assert.equal(await page.locator('#keep-online-online').getAttribute('data-state'), 'offline');
  assert.match(await text('#keep-online-status'), /over its agent limit/);
  assert.equal(await text('#keep-online-address'), 'Not set up yet');
  assert.equal(await page.locator('#keep-online-address').evaluate(n => n.classList.contains('is-missing')), true);
});

test('a friend in Address + hand-offs mode sees info only (no switch/modes), who keeps it online, who hosts now and what Start does', async () => {
  await open({ ...base, mode: 'address', keptBy: 'Mini PC', youOwn: false }, { hosting: 'Bob' });
  assert.equal(await page.locator('#keep-online-switch').isVisible(), false, 'member sees info only while another PC keeps it online');
  assert.equal(await page.locator('#keep-online-modes').isVisible(), false, 'mode choices stay hidden for members');
  assert.equal(await page.locator('#keep-online-owner-actions').isVisible(), false, 'owner actions stay hidden for members');
  assert.equal(await text('#keep-online-by'), 'Mini PC');
  assert.match(await text('#keep-online-online'), /^Online/);
  await page.waitForFunction(() => document.getElementById('keep-online-host').textContent === 'Bob');
  assert.match(await text('#keep-online-explain'), /The world stays on Mini PC between hosts, so you can press Start even when the last host’s PC is off\..*Start hosts it on your PC/s);
  assert.match(await text('#keep-online-switch-help'), /Managed by Mini PC\./);
  assert.equal(await text('#keep-online-address'), 'Shown on Mini PC', 'a member is never shown a made-up address');
});

test('a friend in Address + server mode is told the world runs on the always-on PC and Start moves it to them', async () => {
  await open({ ...base, mode: 'server', keptBy: 'Mini PC', youOwn: false });
  assert.equal(await text('#keep-online-host'), 'Nobody right now');
  assert.equal(await page.locator('#keep-online-host').evaluate(n => n.classList.contains('is-missing')), true);
  // Once the always-on PC actually runs it, it is named as the host (not muted).
  await open({ ...base, mode: 'server', keptBy: 'Mini PC', youOwn: false }, { hosting: 'Mini PC' });
  await page.waitForFunction(() => document.getElementById('keep-online-host').textContent === 'Mini PC');
  assert.equal(await page.locator('#keep-online-host').evaluate(n => n.classList.contains('is-missing')), false);
  assert.match(await text('#keep-online-explain'), /Mini PC runs the world whenever nobody else hosts\..*Pressing Start moves hosting to your PC/s);
});

test('a friend who can\'t reach the group\'s PC sees it offline, with the last known setting kept', async () => {
  await open({ ...base, mode: 'address', keptBy: 'Mini PC', youOwn: false });
  await page.evaluate(() => { const f = window.dashboardFixture.read(); window.dashboardFixture.set({ responses: { ...f.responses, keepOnlineStatus: { error: 'The PC that keeps this group online did not answer.' } } }); });
  await page.locator('#refresh-friends').click();
  await page.waitForFunction(() => document.getElementById('keep-online-online').dataset.state === 'offline');
  assert.equal(await text('#keep-online-by'), 'Mini PC', 'the last answer is kept');
  assert.match(await text('#keep-online-status'), /Can’t reach Mini PC right now/);
  // First answer already an error: say so, no invented facts.
  await open(null, { error: 'Relay refused: did not answer in time' });
  assert.match(await text('#keep-online-status'), /Couldn’t check: did not answer in time/);
  assert.equal(await page.locator('#keep-online-facts').isHidden(), true);
});

test('a member PC that asked waits for the owner; the card has no internal jargon', async () => {
  await open({ ...base, mode: 'address', keptBy: 'Mini PC', youOwn: false, waitingForOwner: true });
  assert.match(await text('#keep-online-status'), /Waiting for the group owner to allow this PC/);
  assert.doesNotMatch(await text('#keep-online-card'), /relay|lease|fingerprint|ledger|peer|park/i);
});

test('an upgraded group shows the switch already on, in Address + hand-offs, and says why', async () => {
  await open({ ...base, mode: 'address', ...here, migrated: true });
  assert.equal(await page.locator('#keep-online-switch').isChecked(), true);
  assert.equal(await page.locator('#keep-online-mode-address').isChecked(), true);
  assert.equal(await page.locator('#keep-online-migrated').isVisible(), true);
  assert.match(await text('#keep-online-migrated'), /Turned on for you when Seed Hosting updated/);
});

test('the old app-wide always-on setting, if still on, can be turned off from the same card', async () => {
  await open({ ...base, mode: 'address', ...here }, { legacy: { enabled: true, running: true, name: 'Angel' } });
  await page.waitForFunction(() => !document.getElementById('keep-online-legacy').hidden);
  assert.match(await text('#keep-online-legacy'), /older version/);
  await page.locator('#keep-online-legacy-off').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'alwaysOnDisable'));
});

test('the old always-on screens are gone: pairing codes, gateway and relay settings, always-on address cards', async () => {
  await open({ ...base });
  for (const id of ['#setup-gateway', '#always-on-code', '#always-on-pair-form', '#multi-always-on-enable', '#player-gateway', '#relay-peer', '#gateway-address', '#settings-cat-network', '#setup-gateway-form'])
    assert.equal(await page.locator(id).count(), 0, `${id} is removed`);
  const html = await page.evaluate(() => document.body.innerText + [...document.querySelectorAll('button')].map(b => b.textContent).join(' '));
  assert.doesNotMatch(html, /\bPark\b|Hand off to always-on PC|Always-on relay|pairing code/i);
  assert.match(await text('#recovery-park'), /^Give the world back to the group$/);
});

test('Sharing → Group renders no stray "null" and the Disband card speaks plainly (no relays, no always-on PC)', async () => {
  await open({ ...base });
  const stray = await page.evaluate(() => { const out = []; const walk = document.createTreeWalker(document.getElementById('peers-panel'), NodeFilter.SHOW_TEXT); while (walk.nextNode()) if (walk.currentNode.nodeValue.trim() === 'null') out.push(walk.currentNode.parentElement?.className || 'root'); return out; });
  assert.deepEqual(stray, [], 'no text node reads "null"');
  const disband = await page.locator('#disband-group').evaluate(n => n.closest('section').innerText);
  const disbandHint = await page.locator('#group-danger h2').getAttribute('data-hint') || '';
  assert.doesNotMatch(disband + ' ' + disbandHint, /relay|always-on/i);
  assert.match(disbandHint, /Older versions of Seed Hosting can’t confirm disbanding/);
  assert.match(disbandHint, /If the group is keeping the world, it comes back to this PC first\./);
});

test('Address + server: while the always-on PC runs the world, a friend can still press Start (it moves hosting to them)', async () => {
  await open({ ...base, mode: 'server', keptBy: 'Mini PC', youOwn: false }, { hosting: 'Mini PC' });
  await page.waitForFunction(() => document.getElementById('keep-online-host').textContent === 'Mini PC');
  await page.waitForFunction(() => !document.getElementById('start-server').disabled);
  assert.equal(await page.locator('#power-switch').getAttribute('data-mode'), 'start', 'Start is offered, not "hosted elsewhere"');
  assert.match(await text('#server-status'), /Hosted by Mini PC/, 'the pill still says who runs it now');
  assert.match(await text('#server-action-hint'), /Mini PC is running the world for the group\. Press Start to host it on this PC\./);
  // The members list agrees with the header: the holder is hosting, not "hosting not observed".
  await page.evaluate(() => { const f = window.dashboardFixture.read(); window.dashboardFixture.set({ friends: { ...f.friends, custody: 'held', holder: 'Mini PC' } }); });
  await page.locator('#refresh-friends').click();
  await page.waitForFunction(() => /Mini PC/.test(document.getElementById('friend-holder').textContent));
  assert.equal(await text('#friend-holder'), 'Hosting: Mini PC · live now');
  // Any other host (a friend, or the always-on PC in Address + hand-offs) still blocks Start.
  await open({ ...base, mode: 'address', keptBy: 'Mini PC', youOwn: false }, { hosting: 'Mini PC' });
  await page.waitForFunction(() => document.getElementById('keep-online-host').textContent === 'Mini PC');
  assert.equal(await page.locator('#start-server').isDisabled(), true);
  await open({ ...base, mode: 'server', keptBy: 'Mini PC', youOwn: false }, { hosting: 'Bob' });
  await page.waitForFunction(() => document.getElementById('keep-online-host').textContent === 'Bob');
  assert.equal(await page.locator('#start-server').isDisabled(), true);
  assert.match(await text('#server-action-hint'), /Bob is hosting right now/);
});
