import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

// Headed Electron + REAL renderer, TEST-ONLY deterministic bridge; no backend/network/Minecraft claims.
let app, page, root;
const errors = [];
before(async () => {
  const scratch = process.env.TMPDIR || process.env.TEMP || process.env.TMP;
  if (!scratch) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-dashboard-renderer-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } });
async function reset() {
  await page.bringToFront(); await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
}
async function click(selector) { await page.bringToFront(); await page.locator(selector).click(); }
const fixture = () => page.evaluate(() => window.dashboardFixture.read());
const settle = () => page.waitForFunction(() => document.querySelector('#activity-message').textContent === 'Ready');
async function set(value) { await page.evaluate(v => window.dashboardFixture.set(v), value); await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await settle(); }

test('slow actions display an animated loading status until verified completion', async () => {
  await reset(); const f=await fixture();f.state.relay={name:'Group',fingerprint:'c'.repeat(64),parkOnStop:false};
  await set({state:f.state,holdGroupOp:true}); await click('#server-list [data-action="open"][data-id="alpha"]');await click('#sharing-tab'); await click('#peers-tab');
  try {
    await click('#disband-group');await click('#disband-confirm-yes');await page.waitForFunction(()=>window.dashboardFixture.read().groupHeld);
    await page.locator('#action-loading').waitFor({state:'visible',timeout:2000});
    assert.equal(await page.locator('#action-loading').isVisible(),true,'a held real renderer action has visible progress');
    assert.match(await page.locator('#action-loading').textContent(), /disband|working/i);
    assert.equal(await page.locator('#action-loading').getAttribute('role'),'status');
    assert.notEqual(await page.locator('#action-loading .loading-spinner').evaluate(el=>getComputedStyle(el).animationName),'none');
  } finally { await page.evaluate(()=>window.dashboardFixture.release()); }
  await settle();await page.waitForFunction(()=>document.querySelector('#action-loading').hidden);
  assert.match(await page.locator('#disband-feedback').textContent(),/Verified disband/);
});

test('account actions show progress inside the setup modal and clear it after a rejected request', async () => {
  await reset(); const f=await fixture();f.state.onboarding.step='friends'; f.state.relay={fingerprint:'c'.repeat(64),name:'Pals',parkOnStop:true};
  await set({state:f.state,accountStatus:{configured:true,signedIn:true,online:true,username:'alex',detail:'Signed in'},holdFriendOp:'accountFriendSend',failFriendOp:'accountFriendSend'});
  await page.evaluate(()=>window.dispatchEvent(new Event('seedhost-account-changed')));await click('#nav-setup');
  await page.locator('#setup-friend-username').fill('taylor');
  try {
    await click('#setup-friend-send');await page.waitForFunction(()=>window.dashboardFixture.read().heldFriend);
    await page.locator('#setup-dialog [data-loading-context="dialog"]').waitFor({state:'visible',timeout:2000});
    assert.equal(await page.locator('#setup-dialog [data-loading-context="dialog"]').isVisible(),true,'native modal progress cannot live behind the inert backdrop');
    assert.equal(await page.locator('#setup-friend-send').isDisabled(),true);
  } finally {await page.evaluate(()=>window.dashboardFixture.release());}
  await page.waitForFunction(()=>document.querySelector('#setup-friend-feedback').textContent.includes('TEST failure'));
  await page.waitForFunction(()=>document.querySelector('#action-loading').hidden);
  assert.equal(await page.locator('#setup-dialog [data-loading-context="dialog"]').isHidden(),true);
  assert.equal(await page.locator('#setup-friend-send').isEnabled(),true);
});

test('overlapping metadata loads keep progress visible until every load settles', async () => {
  await reset();await page.evaluate(()=>window.dashboardFixture.set({holdCalls:['listServerVersions','discoverJava']}));
  try {
    await click('#nav-setup');await page.waitForFunction(()=>Object.keys(window.dashboardFixture.read().heldCalls||{}).length===2);
    await page.locator('#setup-dialog [data-loading-context="dialog"]').waitFor({state:'visible',timeout:2000});
    assert.equal(await page.locator('#setup-dialog [data-loading-context="dialog"]').isVisible(),true);
    await page.evaluate(()=>window.dashboardFixture.releaseCall('listServerVersions'));
    await page.waitForFunction(()=>!window.dashboardFixture.read().heldCalls?.listServerVersions);
    assert.equal(await page.locator('#action-loading').isVisible(),true,'one completed request must not clear another pending request');
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await page.locator('#action-loading .loading-spinner').evaluate(el=>getComputedStyle(el).animationName),'none');
  } finally {
    await page.evaluate(()=>{window.dashboardFixture.releaseCall('listServerVersions');window.dashboardFixture.releaseCall('discoverJava');});
    await page.emulateMedia({reducedMotion:'no-preference'});
  }
  await page.waitForFunction(()=>document.querySelector('#action-loading').hidden);
});

test('manual performance refresh shows loading while automatic sampling stays quiet', async () => {
  await reset();await click('#server-list [data-action="open"][data-id="alpha"]');await click('#operate-tab');
  await page.waitForFunction(()=>document.querySelector('#dashboard-status').textContent==='Updated from this server');
  await page.evaluate(()=>window.dashboardFixture.set({holdCalls:['getServerDashboard']}));
  try {
    await click('#dashboard-refresh');await page.waitForFunction(()=>window.dashboardFixture.read().heldCalls?.getServerDashboard);
    await page.locator('#action-loading').waitFor({state:'visible',timeout:2000});
    assert.equal(await page.locator('#action-loading').isVisible(),true);
  } finally {await page.evaluate(()=>window.dashboardFixture.releaseCall('getServerDashboard'));}
  await page.waitForFunction(()=>document.querySelector('#action-loading').hidden);
});

test('public-address actions keep a loading animation while the backend is pending', async () => {
  await reset();await click('#server-list [data-action="open"][data-id="alpha"]');await click('#sharing-tab'); await click('#tunnels-tab');
  await page.evaluate(()=>window.dashboardFixture.set({holdCalls:['publicAddressEnable']}));
  try {
    await click('#public-go');await page.waitForFunction(()=>window.dashboardFixture.read().heldCalls?.publicAddressEnable);
    await page.locator('#action-loading').waitFor({state:'visible',timeout:2000});
    assert.equal(await page.locator('#action-loading').isVisible(),true);
    assert.match(await page.locator('#action-loading').textContent(),/public address/i);
  } finally {await page.evaluate(()=>window.dashboardFixture.releaseCall('publicAddressEnable'));}
  await page.waitForFunction(()=>document.querySelector('#action-loading').hidden);
});

test('manual friend-inbox refresh has progress without animating routine account polling', async () => {
  await reset();await page.evaluate(()=>window.dashboardFixture.set({accountStatus:{configured:true,signedIn:true,online:true,username:'alex',detail:'Signed in'}}));
  await page.evaluate(()=>window.dispatchEvent(new Event('seedhost-account-changed')));await click('#friends-tab');
  await page.waitForFunction(()=>!document.querySelector('#friend-requests-refresh').disabled);
  await page.evaluate(()=>window.dashboardFixture.set({holdCalls:['accountFriendRequests']}));
  try {
    await click('#friend-requests-refresh');await page.waitForFunction(()=>window.dashboardFixture.read().heldCalls?.accountFriendRequests);
    await page.locator('#action-loading').waitFor({state:'visible',timeout:2000});
    assert.equal(await page.locator('#action-loading').isVisible(),true);
  } finally {await page.evaluate(()=>window.dashboardFixture.releaseCall('accountFriendRequests'));}
  await page.waitForFunction(()=>document.querySelector('#action-loading').hidden);
});

test('disband refuses a forged success with unchanged group readback', async () => {
  await reset();const f=await fixture();f.state.relay={name:'Group',fingerprint:'c'.repeat(64),parkOnStop:false};await set({state:f.state,disbandReadbackMismatch:true});await click('#server-list [data-action="open"][data-id="alpha"]');await click('#sharing-tab'); await click('#peers-tab');await click('#disband-group');await click('#disband-confirm-yes');
  await page.waitForFunction(()=>document.querySelector('#disband-feedback').textContent.includes('could not be confirmed'));
  assert.doesNotMatch(await page.locator('#disband-feedback').textContent(),/Verified disband/);assert.doesNotMatch(await page.locator('#disband-feedback').textContent(),/relay/i);assert.ok((await fixture()).state.relay);
});

test('disband stale A-B-A completion cannot overwrite the newer group feedback', async () => {
  await reset();const f=await fixture();f.state.relay={name:'Group',fingerprint:'c'.repeat(64),parkOnStop:false};await set({state:f.state,holdGroupOp:true});await click('#server-list [data-action="open"][data-id="alpha"]');await click('#sharing-tab'); await click('#peers-tab');await click('#disband-group');await click('#disband-confirm-yes');
  await page.waitForFunction(()=>window.dashboardFixture.read().groupHeld);
  await page.evaluate(()=>{const f=window.dashboardFixture.read(),a=f.state,b=structuredClone(a);b.server=f.serverMap.bravo;b.servers.forEach(s=>s.active=s.id==='bravo');window.seedDashboard.update(b,false);window.seedDashboard.update(a,false);document.querySelector('#disband-feedback').textContent='Newer group feedback';window.dashboardFixture.release();});await settle();
  assert.equal(await page.locator('#disband-feedback').textContent(),'Newer group feedback');
});

test('clearing a numeric property never silently saves zero', async () => {
  await reset();await click('#server-list [data-action="open"][data-id="alpha"]');await click('#world-settings-tab'); await click('#server-settings-tab');
  await page.locator('#property-spawn-protection').fill('12');await page.locator('#property-spawn-protection').fill('');await page.waitForTimeout(550);await settle();
  assert.equal(await page.locator('#property-spawn-protection').getAttribute('aria-invalid'),'true');
  assert.equal((await fixture()).calls.some(c=>c.method==='saveServerSettings'),false);
});

test('Multi-host disband captures selected group, cancellation retains it, and verifies local readback', async () => {
  await reset();const f=await fixture();f.state.relay={name:'Group',fingerprint:'c'.repeat(64),parkOnStop:false};await set({state:f.state,cancelMethod:'disbandGroup'});
  await click('#server-list [data-action="open"][data-id="alpha"]');await click('#sharing-tab'); await click('#peers-tab');
  assert.equal(await page.locator('#disband-group').isEnabled(),true);await click('#disband-group');await click('#disband-confirm-yes');await settle();
  assert.equal((await fixture()).state.relay.fingerprint,'c'.repeat(64));assert.doesNotMatch(await page.locator('#disband-feedback').textContent(),/Verified disband/);
  await page.evaluate(()=>window.dashboardFixture.set({cancelMethod:null}));await click('#disband-group');await click('#disband-confirm-yes');
  await page.waitForFunction(()=>document.querySelector('#disband-feedback').textContent.includes('Verified disband'));
  assert.equal((await fixture()).state.relay,null);const call=(await fixture()).calls.find(c=>c.method==='disbandGroup');assert.deepEqual(call.payload,{id:'alpha',fingerprint:'c'.repeat(64)});
});

// Always-on 2/2: the app-wide Enable/Disable role buttons are replaced by the per-group "Keep this group online" switch
// (tests/keep-online-ui.test.mjs). What stays from this test: it is optional, it never opens the wizard, and a PC that
// still has the old role on can turn it off from Multi-host.
test('Multi-host keeps the always-on choice optional, outside the wizard, and can turn the old role off', async () => {
  await reset();
  await page.evaluate(()=>{const f=window.dashboardFixture.read();f.state.relay={name:'Group',fingerprint:'c'.repeat(64),parkOnStop:true};f.state.server.group={name:'Group',fingerprint:'c'.repeat(64),parkOnStop:true};window.dashboardFixture.set({state:f.state,responses:{alwaysOnStatus:{value:{enabled:true,running:true,name:'Angel'}},keepOnlineStatus:{value:{fingerprint:'c'.repeat(64),mode:'off',keptBy:null,keptByThisPc:false,waitingForOwner:false,request:null,youOwn:true,address:null,addressState:null,addressDetail:null,problem:null,migrated:false}}}});document.dispatchEvent(new Event('visibilitychange'));});
  await click('#server-list [data-action="open"][data-id="alpha"]');await click('#sharing-tab'); await click('#peers-tab');
  assert.equal(await page.locator('#multi-always-on-enable').count(),0);
  await page.waitForFunction(()=>!document.querySelector('#keep-online-card').hidden);
  assert.match(await page.locator('#keep-online-switch-help').textContent(),/optional/i);
  assert.equal(await page.locator('#keep-online-switch').isChecked(),false,'off by default');
  await page.waitForFunction(()=>!document.querySelector('#keep-online-legacy').hidden);
  await click('#keep-online-legacy-off');await settle();assert.ok((await fixture()).calls.some(c=>c.method==='alwaysOnDisable'));
  assert.equal(await page.locator('#setup-dialog').isVisible(),false);
});

test('signed-in guide sends and accepts friends inline while preserving progress and navigation', async () => {
  await reset(); const f=await fixture(); f.state.onboarding.step='friends'; f.state.relay={fingerprint:'c'.repeat(64),name:'Pals',parkOnStop:true};
  await set({state:f.state,accountStatus:{configured:true,signedIn:true,online:true,username:'alex',detail:'Signed in'},accountFriendRequests:[{id:'request-sam',from:'sam'}]});
  await page.evaluate(()=>window.dispatchEvent(new Event('seedhost-account-changed')));await click('#nav-setup');
  await page.waitForFunction(()=>!document.querySelector('#setup-friends').hidden);
  assert.equal(await page.locator('#setup-friend-add-form').isVisible(),true);
  await page.locator('#setup-friend-username').fill('taylor'); await click('#setup-friend-send');
  await page.waitForFunction(()=>document.querySelector('#setup-friend-feedback').textContent.includes('sent to @taylor'));
  assert.equal(await page.locator('#setup-dialog').isVisible(),true);
  await click('#setup-friend-request-list [data-friend-accept="request-sam"]');
  await page.waitForFunction(()=>document.querySelector('#setup-friend-feedback').textContent.includes('now friends'));
  assert.ok((await fixture()).accountFriends.some(f=>f.username==='sam'));
  assert.equal(await page.locator('#setup-dialog').isVisible(),true);
  assert.equal((await fixture()).calls.some(c=>c.method==='accountSend'||c.method==='accountStartGroup'),false);
  await click('#setup-back');await settle();assert.equal(await page.locator('#setup-runtime').isVisible(),true);
  await click('#setup-next');await settle();await click('#setup-next');await settle();
    assert.equal((await fixture()).state.onboarding.friendsConfigured,'accepted');
});

test('Hardcore and safe additional controls save only edited fields and verify readback', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#world-settings-tab'); await click('#server-settings-tab');
  for (const id of ['hardcore', 'allow-flight', 'spawn-protection']) assert.equal(await page.locator('#property-' + id).count(), 1);
  await page.locator('#property-hardcore').check(); await page.locator('#property-allow-flight').check(); await page.locator('#property-spawn-protection').fill('0');
  await page.waitForFunction(() => {
    const calls = window.dashboardFixture.read().calls.filter(c => c.method === 'saveServerSettings');
    const merged = Object.assign({}, ...calls.map(c => c.payload.settings));
    return merged.hardcore === true && merged['allow-flight'] === true && merged['spawn-protection'] === 0;
  });
  const saved = Object.assign({}, ...(await fixture()).calls.filter(c => c.method === 'saveServerSettings').map(c => c.payload.settings));
  // Deliberate update: Hardcore always uses Hard difficulty, so turning it on saves difficulty=hard with it.
  assert.deepEqual(saved,{difficulty:'hard',hardcore:true,'spawn-protection':0,'allow-flight':true});
});

test('performance rounds measured floats to at most two decimals and rejects nonfinite or missing samples', async () => {
  await reset(); const f=await fixture(); f.dashboard.alpha.performance={pid:123,cpuPercent:12.3456789,memoryMiB:512.987654,uptimeSeconds:61.98765};
  await set({dashboard:f.dashboard}); await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#operate-tab');
  await page.waitForFunction(()=>document.querySelector('#performance-cpu').textContent!=='Unavailable');
  assert.equal(await page.locator('#performance-cpu').textContent(),'12.35%'); assert.equal(await page.locator('#performance-memory').textContent(),'512.99 MiB');
  f.dashboard.alpha.performance={pid:null,cpuPercent:null,memoryMiB:null,uptimeSeconds:null}; await set({dashboard:f.dashboard});await click('#dashboard-refresh');
  await page.waitForFunction(()=>document.querySelector('#performance-cpu').textContent==='Unavailable');
  assert.equal(await page.locator('#performance-memory').textContent(),'Unavailable');
});

test('performance scales large measured memory to GiB without changing unavailable samples', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#operate-tab');
  for (const [memoryMiB, expected] of [[1200, '1.2 GiB'], [1024, '1 GiB'], [16384, '16 GiB'], [1023, '1023 MiB'], [0, '0 MiB'], [null, 'Unavailable'], [-1, 'Unavailable']]) {
    const f=await fixture(); f.dashboard.alpha.performance={pid:123,cpuPercent:0,memoryMiB,uptimeSeconds:10};
    await set({dashboard:f.dashboard}); await click('#dashboard-refresh');
    await page.waitForFunction(expected=>document.querySelector('#performance-memory').textContent===expected, expected);
    assert.equal(await page.locator('#performance-memory').textContent(), expected);
  }
});

test('Friends and Multi-host keep one account card in the Friends page without moving it between contexts', async () => {
  await reset(); await click('#friends-tab');
  assert.equal(await page.locator('#friend-code, #invite-code, #create-invite, #friends-intent-join, #friends-intent-invite').count(), 0, 'manual enrollment is removed, not hidden');
  assert.match(await page.locator('#account-directory-note').textContent(), /without an account/i);
  assert.match((await page.locator('#account-directory-note').getAttribute('data-hint')) || '', /shared directory.*usernames/i);
  assert.equal(await page.locator('#account-open').isDisabled(), true);
  assert.equal(await page.locator('#friends-panel #account-card').isVisible(), true);
  assert.equal(await page.locator('#friends-panel #account-card').count(), 1);
  await click('#home-tab'); await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#sharing-tab'); await click('#peers-tab');
  assert.equal(await page.locator('#peers-panel #hosting-card').isVisible(), true);
  assert.equal(await page.locator('#peers-panel #friends-controls').isVisible(), true);
  assert.equal(await page.locator('#peers-panel #account-card').count(), 0, 'the ordinary account card is never moved into hosting');
  assert.equal(await page.locator('#account-card').count(), 1);
  assert.equal(await page.evaluate(() => Boolean(document.querySelector('#account-card')?.closest('#friends-panel'))), true);
  await click('#home-tab'); await click('#friends-tab');
  assert.equal(await page.locator('#friends-panel #account-card').isVisible(), true);
  assert.deepEqual(errors, []);
});

test('failed local uncertain ownership requires recovery, never self-takeover or invented hosting', async () => {
  await reset(); const f = await fixture();
  f.state.server.state = 'failed'; f.state.server.ownerName = 'This PC';
  f.state.server.ownership = { state: 'uncertain', owner: f.state.deviceId };
  f.state.relay = { name: 'Group', fingerprint: 'c'.repeat(64), parkOnStop: true };
  await set({state:f.state}); await click('#server-list [data-action="open"][data-id="alpha"]');
  assert.doesNotMatch(await page.locator('#server-action-hint').textContent(), /hosting.*right now|take over/i);
  assert.match(await page.locator('#server-action-hint').textContent(), /No server process is tracked here\. Confirm previous processes are stopped & recover local ownership/i);
  assert.doesNotMatch(await page.locator('#server-action-hint').textContent(), /This server is stopped/i);
  assert.equal(await page.locator('#recover-ownership').isVisible(), true);
  assert.equal(await page.locator('#recover-ownership').isEnabled(), true);
  await click('#sharing-tab'); await click('#peers-tab');
  assert.equal(await page.locator('#claim-relay').count(), 0, 'no self-takeover action exists; explicit stopped-process recovery remains available');
  assert.doesNotMatch(await page.locator('#relay-help').textContent(), /is hosting|take over/i);
  assert.match(await page.locator('#relay-help').textContent(), /No server process is tracked here.*Confirm previous processes are stopped.*recover/i);
  for (const state of ['unknown', 'transferred', 'offered']) {
    f.state.server.ownership = {state,owner:'d'.repeat(64)};
    await set({state:f.state});
    assert.doesNotMatch(await page.locator('#relay-help').textContent(), /is hosting/i, state);
    assert.doesNotMatch(await page.locator('#server-action-hint').textContent(), /hosting.*right now/i, state);
  }
});

test('an unconfigured directory opens Friends without moving the group controls', async () => {
  await reset(); const f = await fixture(); f.state.onboarding.step = 'friends'; await set({state:f.state});
  await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#sharing-tab'); await click('#peers-tab');
  await click('#nav-setup');
  await page.waitForFunction(() => !document.querySelector('#setup-friends').hidden);
  assert.equal(await page.locator('#setup-friends-slot #account-card').count(), 0, 'the guide never adopts the account card');
  assert.equal(await page.locator('#setup-friends #friends-controls').count(), 0, 'group controls stay in their workspace');
  assert.equal(await page.locator('#peers-panel #account-card').count(), 0);
  await click('#setup-open-friends');
  await page.waitForFunction(() => !document.querySelector('#setup-dialog').open);
  assert.equal(await page.locator('#friends-panel').isVisible(), true, 'Without a configured directory the guide opens Friends');
  assert.equal(await page.locator('#friends-panel #account-card').count(), 1);
  assert.equal(await page.locator('#account-card').count(), 1);
  await click('#home-tab'); await click('#friends-tab');
  assert.equal(await page.locator('#friends-panel #account-card').isVisible(), true);
});

test('Start and stopped recovery explain trust inline without another consent control', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]');
  // Redesign 3/7: the trust notice is about the Java launch settings, so it sits with them (Settings → Server →
  // Advanced launch settings) instead of under every world header; Start itself still asks the OS for consent.
  assert.equal(await page.locator('#server-workspace-header #server-start-trust').count(), 0);
  await click('#world-settings-tab'); await click('#server-settings-tab');
  await page.locator('#profile-details').evaluate(d => { d.open = true; });
  assert.match(await page.locator('#server-start-trust').textContent(), /Start.*executes.*configured Java.*server.*mods/i);
  assert.equal(await page.locator('#server-start-trust').isVisible(), true);
  const f = await fixture(); f.state.server.state = 'failed'; f.state.server.ownership = {state:'uncertain',owner:f.state.deviceId};
  await set({state:f.state});
  assert.match(await page.locator('#server-recovery-reminder').textContent(), /previous.*Java.*server processes.*stopped/i);
  assert.equal(await page.locator('#server-recovery-reminder').isVisible(), true);
});

// Each feature below is added and run RED before its implementation.
test('global Friends and Settings sit below Home, outside server-only navigation', async () => {
  await reset();
  assert.equal(await page.locator('#friends-tab').count(), 1, 'global Friends destination exists');
  // Redesign 2/7: Home and Friends lead the sidebar; App settings moved to the sidebar footer (same id, same keyboard row).
  assert.deepEqual(await page.locator('.nav-tabs > button').evaluateAll(nodes => nodes.filter(n => !n.hidden).map(n => n.id)), ['home-tab', 'friends-tab']);
  assert.equal(await page.locator('.sidebar-footer #settings-tab').isVisible(), true);
  await click('#friends-tab');
  assert.equal(await page.locator('#friends-panel #account-card').isVisible(), true);
  assert.equal(await page.locator('#friends-panel #friends-controls').count(), 0, 'hosting controls stay out of the ordinary Friends page');
  assert.equal(await page.locator('#peers-panel #friends-controls').count(), 1);
  assert.equal(await page.locator('#server-workspace-header').isVisible(), false);
  await page.locator('#friends-tab').press('ArrowDown');
  assert.equal(await page.locator('#settings-panel').isVisible(), true);
  await page.locator('#settings-tab').press('Home');
  await click('#server-list [data-action="open"][data-id="alpha"]');
  // Two navigation levels: the sidebar keeps app destinations; the server's own sections are header tabs.
  assert.equal(await page.locator('.sidebar #settings-tab').isVisible(), true, 'app settings stay one click away in the sidebar');
  assert.equal(await page.locator('.sidebar #friends-tab').isVisible(), true);
  // Redesign 2/7: server settings are the first sub-tab of the world's Settings tab (header tabs, never the sidebar).
  assert.equal(await page.locator('#server-tabs #world-settings-tab').isVisible(), true, 'world settings live in the server header tabs');
  await click('#world-settings-tab');
  assert.equal(await page.locator('#server-workspace-header #server-settings-tab').isVisible(), true, 'server settings are a sub-tab in the world header');
  await click('#operate-tab');
  assert.equal(await page.locator('.sidebar #server-settings-tab').count(), 0, 'server sections never mix into app navigation');
  assert.equal(await page.locator('#peers-tab .nav-text').textContent(), 'Group', 'Multi-host is now Sharing → Group');
  assert.equal(await page.locator('#peers-panel #account-card').count(), 0);
  await click('#home-tab');
  await click('#friends-tab');
  assert.equal(await page.locator('#friends-panel').isVisible(), true);
  await page.evaluate(() => window.dashboardFixture.set({ state: { ...window.dashboardFixture.read().state, server: null, servers: [] } }));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await settle();
  assert.equal(await page.locator('#friends-panel').isVisible(), true, 'Friends also works without a server');
  await click('#settings-tab');
  assert.equal(await page.locator('#settings-panel').isVisible(), true);
});
test('bottom-left Profile works signed out and preserves the current page', async () => {
  await reset();
  assert.equal(await page.locator('.sidebar-footer #profile-open').count(), 1, 'Profile button stays in sidebar footer');
  await click('#profile-open');
  assert.equal(await page.locator('#account-dialog').isVisible(), true);
  assert.equal(await page.locator('#account-profile-form').isVisible(), false);
  assert.equal(await page.locator('#account-submit').isDisabled(), true, 'unconfigured directory cannot sign in');
  assert.equal(await page.locator('#account-password').isDisabled(), true);
  assert.equal(await page.locator('#account-unavailable').isVisible(), true);
  await page.locator('#account-dialog').press('Escape');
  assert.equal(await page.locator('#home-panel').isVisible(), true);
});

test('Profile verifies account update readback, clears password inputs, and reports service refusals', async () => {
  await reset();
  const status = { configured: true, signedIn: true, online: true, username: 'fixture_user', detail: 'Signed in' };
  await page.evaluate(s => { window.dashboardFixture.set({ accountStatus: s }); window.dispatchEvent(new Event('seedhost-account-changed')); }, status);
  await page.waitForFunction(() => document.querySelector('#account-heading').textContent === '@fixture_user');
  await click('#profile-open');
  assert.equal(await page.locator('#profile-username').inputValue(), 'fixture_user');
  await page.locator('#profile-username').fill('updated_user');
  await page.locator('#profile-current-password').fill('test-only-current');
  await page.locator('#profile-new-password').fill('test-only-new');
  await page.locator('#profile-confirm-password').fill('test-only-mismatch');
  await click('#profile-save');
  assert.match(await page.locator('#account-profile-feedback').textContent(), /match/i);
  assert.equal((await fixture()).calls.some(c => c.method === 'accountUpdateProfile'), false);
  await page.locator('#profile-confirm-password').fill('test-only-new');
  await click('#profile-save');
  await page.waitForFunction(() => document.querySelector('#account-profile-feedback').textContent.includes('Saved'));
  assert.equal(await page.locator('#profile-current-password').inputValue(), '');
  assert.equal(await page.locator('#profile-new-password').inputValue(), '');
  assert.equal(await page.locator('#profile-confirm-password').inputValue(), '');
  assert.equal(await page.locator('#account-heading').textContent(), '@updated_user');
  await page.evaluate(() => window.dashboardFixture.set({ fail: 'accountUpdateProfile' }));
  await page.locator('#profile-current-password').fill('test-only-current');
  await page.locator('#profile-username').fill('refused_user');
  await click('#profile-save');
  await page.waitForFunction(() => document.querySelector('#account-profile-feedback').textContent.includes('TEST failure'));
  assert.equal(await page.locator('#profile-current-password').inputValue(), '');
  assert.equal(await page.locator('#account-heading').textContent(), '@updated_user');
  await page.locator('#profile-new-password').fill('discarded-synthetic');
  await page.locator('#profile-dialog').press('Escape');
  // Escape closes through the browser's task-scheduled dialog machinery; wait for the discard instead of racing it.
  await page.waitForFunction(() => document.querySelector('#profile-new-password').value === '');
  assert.equal(await page.locator('#profile-new-password').inputValue(), '');
});

test('cached signed-in and offline accounts retain a visible reauthentication path', async () => {
  await reset();
  await page.evaluate(() => { window.dashboardFixture.set({accountStatus:{configured:true,signedIn:true,online:false,username:'cached_user',detail:'Account service unavailable'}});window.dispatchEvent(new Event('seedhost-account-changed')); });
  await page.waitForFunction(() => document.querySelector('#account-heading').textContent === '@cached_user');
  await click('#profile-open');
  assert.equal(await page.locator('#profile-signin').isVisible(),true,'offline cached session cannot trap sign-in recovery');
  assert.equal(await page.locator('#profile-signin').isEnabled(),true);
  await click('#profile-signin');
  assert.equal(await page.locator('#account-dialog').isVisible(),true);
  assert.equal(await page.locator('#profile-dialog').isVisible(),false);
  assert.equal(await page.locator('#account-submit').textContent(),'Log in');
});

test('Profile rejects a mismatched account response rather than reporting saved', async () => {
  await reset();
  await page.evaluate(() => { window.dashboardFixture.set({accountStatus:{configured:true,signedIn:true,online:true,username:'fixture_user',detail:'Signed in'},profileResponseMismatch:true}); window.dispatchEvent(new Event('seedhost-account-changed')); });
  await page.waitForFunction(() => document.querySelector('#account-heading').textContent === '@fixture_user');
  await click('#profile-open');
  await page.locator('#profile-username').fill('not_confirmed');
  await page.locator('#profile-current-password').fill('test-only-current');
  await click('#profile-save');
  await page.waitForFunction(() => document.querySelector('#account-profile-feedback').textContent.includes('did not confirm'));
  assert.equal(await page.locator('#account-heading').textContent(), '@fixture_user');
  assert.equal(await page.locator('#profile-current-password').inputValue(), '');
});

test('hosting invitations explain private routes and the directory fallback before accepting', async () => {
  await reset();
  await page.evaluate(() => { window.dashboardFixture.set({accountStatus:{configured:true,signedIn:true,online:true,username:'fixture_user',detail:'Signed in'},accountRequests:[{id:'test-request',from:'owner',group:'Test group',controlEndpoint:{host:'192.168.1.50',port:8443,privateRoute:true,reachability:'unverified'}}]}); window.dispatchEvent(new Event('seedhost-account-changed')); });
  await click('#server-list [data-action="open"][data-id="alpha"]');
  await click('#home-tab');
  await click('#friends-tab');
  await page.waitForFunction(() => document.querySelector('#hosting-request-list').textContent.includes('Test group'));
  const text=await page.locator('#hosting-request-list').textContent();
  assert.match(text,/192\.168\.1\.50:8443/);
  assert.match(text,/private.*same network|same network.*private/i);
  assert.match(text,/SeedHost directory.*encrypted end to end/i);
  assert.match(text,/Seed Hosting open.*Accept again/is);
  assert.doesNotMatch(text,/not reachable|has not been verified/i);
});

test('Home begins with selectable server cards from the library and explicit one-running limit', async () => {
  await reset(); console.log('TEST-ONLY renderer: Home/library selection');
  assert.equal(await page.locator('#home-panel').count(), 1, 'Home exists');
  assert.equal(await page.locator('#home-panel').isVisible(), true, 'fresh renderer opens Home');
  assert.equal(await page.locator('#server-list .server-row').count(), 2);
  assert.match(await page.locator('#server-list').textContent(), /Mossy Hollow.*Sky Islands/s);
  // Redesign 3/7: an unknown owner is left out instead of printed as "Hosted by unknown"; it is still never inferred.
  assert.match(await page.locator('#server-list .server-row[data-server-id="alpha"] .server-card-meta').textContent(), /Stored on this PC/);
  assert.doesNotMatch(await page.locator('#server-list .server-row[data-server-id="bravo"] .server-card-meta').textContent(), /this PC|Stored|Latest copy|Resting/i, 'unknown owner is not inferred');
  assert.match(await page.locator('#home-concurrency').textContent(), /one server.*time/i);
  await click('#server-list [data-action="open"][data-id="bravo"]');
  await page.waitForFunction(() => document.querySelector('#server-name').textContent === 'Sky Islands');
  assert.equal((await fixture()).state.server.id, 'bravo');
  assert.equal(await page.locator('#operate-panel').isVisible(), true);
  await click('#home-tab');
  assert.equal(await page.locator('#home-panel').isVisible(), true);
  assert.deepEqual(errors, []);
});

test('server sections are hidden on Home until a server is opened, then hidden again on return', async () => {
  await reset();
  const sections = ['operate', 'console', 'players', 'backups', 'scheduler', 'peers', 'mods', 'tunnels', 'server-settings', 'server-files', 'sharing', 'world-settings'];
  for (const section of sections) assert.equal(await page.locator('#' + section + '-tab').isVisible(), false, section + ' must not appear on library Home');
  assert.equal(await page.locator('#server-workspace-header').isVisible(), false);
  await click('#server-list [data-action="open"][data-id="alpha"]');
  // Redesign 2/7: seven world tabs; the moved tools are sub-tabs, on screen while their group (Sharing/Settings) is open.
  for (const section of ['operate', 'console', 'players', 'mods', 'backups', 'sharing', 'world-settings']) assert.equal(await page.locator('#' + section + '-tab').isVisible(), true, section + ' appears in opened server workspace');
  for (const [group, subs] of [['sharing', ['peers', 'tunnels']], ['world-settings', ['server-settings', 'scheduler', 'server-files']]]) {
    await page.locator('#' + group + '-tab').click();
    for (const section of subs) assert.equal(await page.locator('#' + section + '-tab').isVisible(), true, section + ' appears inside ' + group);
  }
  await click('#home-tab');
  for (const section of sections) assert.equal(await page.locator('#' + section + '-tab').isVisible(), false, section + ' hides when returning Home');
  assert.equal(await page.locator('#home-stop-first').isVisible(), false);
  await page.screenshot({ path: path.join(root, 'home-without-server-options.png') });
  console.log('SCREENSHOT=' + path.join(root, 'home-without-server-options.png'));
});

test('running server can be stopped from Home without opening its workspace or switching worlds', async () => {
  await reset(); const f = await fixture(); f.state.server.state = 'running'; f.state.server.ownership.state = 'hosting'; f.state.servers[0].state = 'running';
  await set({ state: f.state });
  await click('#server-list [data-action="open"][data-id="alpha"]');
  await click('#home-tab');
  assert.equal(await page.locator('#home-panel').isVisible(), true);
  const other = page.locator('#server-list [data-id="bravo"] .server-row-name');
  assert.equal(await other.isDisabled(), true, 'cannot switch while process runs');
  await other.press('Enter');
  await page.locator('#server-list [data-id="bravo"] .server-card-top').click();
  assert.equal(await page.locator('#home-panel').isVisible(), true, 'neither keyboard nor card clicks can switch');
  assert.equal(await page.locator('#server-list [data-id="alpha"] .server-row-name').isEnabled(), true, 'can reopen the active world');
  assert.match(await page.locator('#home-selection-hint').textContent(), /Stop.*Mossy Hollow.*before.*switch/i);
  assert.equal(await page.locator('#home-stop-first').isEnabled(), true);
  await click('#home-stop-first');
  const afterStop = await fixture();
  assert.ok(afterStop.calls.some(c => c.method === 'stopServer'), 'Home must invoke the real stop action');
  assert.equal(await page.locator('#home-stop-first').textContent(), 'Stop server');
  assert.equal(await page.locator('#home-panel').isVisible(), true, 'stopping does not navigate away from Home');
  assert.equal(await page.locator('#operate-panel').isVisible(), false, 'stopping does not open the server workspace');
  assert.equal((await fixture()).calls.some(c => c.method === 'selectServer' && c.payload.id === 'bravo'), false);
});

test('Performance renders authoritative samples, never invented zeros, with selected-server dashboard request', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]');
  assert.equal(await page.locator('#operate-tab .nav-text').textContent(), 'Overview');
  assert.equal(await page.locator('#performance-cpu').count(), 1, 'performance metrics exist');
  await page.waitForFunction(() => document.querySelector('#dashboard-status')?.textContent.includes('Updated'));
  assert.equal(await page.locator('#performance-cpu').textContent(), 'Unavailable');
  const f = await fixture(); f.dashboard.alpha.performance = { pid: 123, cpuPercent: 12.5, memoryMiB: 512, uptimeSeconds: 61, sampledAt: 1720000000000, error: null };
  await set({ dashboard: f.dashboard }); await click('#dashboard-refresh');
  await page.waitForFunction(() => document.querySelector('#performance-cpu').textContent === '12.5%');
  assert.equal(await page.locator('#performance-memory').textContent(), '512 MiB');
  assert.equal(await page.locator('#performance-uptime').textContent(), '1m 1s');
  assert.equal(await page.locator('#performance-pid').textContent(), '123');
  // A dashboard response that lands after the user switches worlds must never render into the new one.
  const g = await fixture();
  g.dashboard.alpha.performance = { pid: 111, cpuPercent: 33, memoryMiB: 100, uptimeSeconds: 5, sampledAt: 1720000000000, error: null };
  g.dashboard.bravo.performance = { pid: 222, cpuPercent: 77, memoryMiB: 200, uptimeSeconds: 9, sampledAt: 1720000000001, error: null };
  await set({ dashboard: g.dashboard, holdDashboard: null });
  await page.evaluate(() => window.dashboardFixture.set({ holdDashboard: 'alpha' }));
  await click('#dashboard-refresh');
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 60)));
  await click('#home-tab'); await click('#server-list [data-action="open"][data-id="bravo"]');
  await page.evaluate(() => window.dashboardFixture.release()); await settle();
  await page.waitForFunction(() => document.querySelector('#performance-cpu').textContent === '77%');
  assert.equal(await page.locator('#performance-cpu').textContent(), '77%', 'late bravo/alpha responses never cross servers');
  assert.equal(await page.locator('#performance-pid').textContent(), '222');
  assert.ok((await fixture()).calls.some(c => c.method === 'getServerDashboard' && c.payload.id === 'alpha'));
  await page.screenshot({ path: path.join(root, 'performance.png') });
  console.log('TEST-ONLY Electron Performance screenshot: ' + path.join(root, 'performance.png'));
});

test('every per-server section lays out at the minimum window size without clipping or overlap', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]');
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setFullScreen(false); w.setContentSize(1000, 700); });
  await page.waitForFunction(() => innerWidth <= 1000);
  const audit = () => page.evaluate(() => {
    const problems = [];
    const describe = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '');
    const visible = (e) => { const r = e.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; for (let n = e; n; n = n.parentElement) { const s = getComputedStyle(n); if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false; } return !e.closest('[hidden],#splash,dialog:not([open])'); };
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth + 1) problems.push('page scrolls horizontally');
    for (const scroller of document.querySelectorAll('.page:not([hidden]), .sidebar')) if (scroller.scrollWidth > scroller.clientWidth + 1) problems.push('horizontal overflow in ' + describe(scroller));
    const nodes = [...document.querySelectorAll('button,input:not([type=radio]),textarea,select,.badge,h1,h2,h3,summary,label,.chip,.led,.kbd,.metric dd')].filter((e) => visible(e) && !e.closest('dialog'));
    for (const e of nodes) { const r = e.getBoundingClientRect(); if (r.right > innerWidth + 1 || r.left < -1) problems.push('outside viewport: ' + describe(e)); }
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      if (a.contains(b) || b.contains(a)) continue;
      if ((a.tagName === 'LABEL' && a.control === b) || (b.tagName === 'LABEL' && b.control === a)) continue;
      const x = a.getBoundingClientRect(), y = b.getBoundingClientRect();
      const w = Math.min(x.right, y.right) - Math.max(x.left, y.left), h = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
      if (w > 1.5 && h > 1.5) problems.push('overlap: ' + describe(a) + ' × ' + describe(b));
    }
    return problems;
  });
  const groupOf = { peers: 'sharing', tunnels: 'sharing', 'server-settings': 'world-settings', scheduler: 'world-settings', 'server-files': 'world-settings' };
  for (const name of ['home', 'friends', 'settings', 'operate', 'console', 'players', 'backups', 'scheduler', 'peers', 'mods', 'tunnels', 'server-settings', 'server-files']) {
    if (name !== 'home' && !await page.locator('#' + (groupOf[name] || name) + '-tab').isVisible()) { await click('#home-tab'); await click('#server-list [data-action="open"][data-id="alpha"]'); }
    if (groupOf[name] && !await page.locator('#' + name + '-tab').isVisible()) await click('#' + groupOf[name] + '-tab');
    await click('#' + name + '-tab');
    await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
    assert.deepEqual(await audit(), [], 'layout problems in ' + name);
    await page.screenshot({ path: path.join(root, 'section-' + name + '.png') });
  }
  console.log('TEST-ONLY Electron layout screenshots: ' + root);
});

test('Console uses selected-server logs and preserves guarded process command submission', async () => {
  await reset(); const f = await fixture(); f.state.server.state = 'running'; f.state.server.ownership.state = 'hosting'; await set({ state: f.state });
  await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#console-tab');
  await page.waitForFunction(() => document.querySelector('#console-lines').textContent.includes('alpha log'));
  assert.equal(await page.locator('#operate-panel').isVisible(), false);
  await page.bringToFront(); await page.locator('#server-command').fill('say hello'); await click('#send-command'); await settle();
  assert.ok((await fixture()).calls.some(c => c.method === 'sendCommand' && c.payload.command === 'say hello'));
  assert.equal(await page.locator('#server-command').inputValue(), '');
});

test('Players shows sampled names and sends guarded kick/whitelist actions to this server', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]');
  assert.equal(await page.locator('#players-tab').count(), 1, 'Players navigation exists'); await click('#players-tab');
  // Redesign 7/7: a stopped world says so plainly instead of "Unavailable / Unavailable online".
  assert.equal(await page.locator('#players-count').textContent(), 'Server offline');
  assert.equal(await page.locator('#players-list').textContent(), 'Start the server to see who’s online.');
  assert.equal(await page.locator('#player-submit').isDisabled(), false, 'stopped owned server allows offline whitelist management');
  const f = await fixture(); f.state.server.state = 'running'; f.state.server.ownership.state = 'hosting'; f.dashboard.alpha.players = { online: 1, max: 20, sample: [{ name: 'Alex' }], error: null };
  await set({ state: f.state, dashboard: f.dashboard }); await click('#dashboard-refresh');
  await page.waitForFunction(() => document.querySelector('#players-list').textContent.includes('Alex'));
  assert.match(await page.locator('#players-count').textContent(), /1.*20/);
  await click('#players-list button[data-player="Alex"]');
  await page.locator('#player-confirm').waitFor({ state: 'visible' });
  await click('#player-confirm-yes'); await settle();
  await page.waitForFunction(() => !document.querySelector('#players-list').textContent.includes('Alex'));
  await page.bringToFront(); await page.locator('#player-name').fill('Steve'); await click('#player-submit'); await settle();
  const calls = (await fixture()).calls.filter(c => c.method === 'managePlayer');
  assert.deepEqual(calls.map(c => c.payload), [{ id: 'alpha', action: 'kick', name: 'Alex' }, { id: 'alpha', action: 'whitelist-add', name: 'Steve' }]);
});

test('Granting or removing OP asks inside the app first: Cancel/Escape send nothing, the confirm button sends exactly one operator call', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#players-tab');
  const f = await fixture(); f.state.server.state = 'running'; f.state.server.ownership.state = 'hosting';
  f.dashboard.alpha.playerLists = { whitelist: [], ops: [{ name: 'OldAdmin', level: 4 }], banned: [], known: [{ name: 'OldAdmin', uuid: '' }] };
  await set({ state: f.state, dashboard: f.dashboard }); await click('#dashboard-refresh');
  await page.waitForFunction(() => document.querySelector('#players-previous-list').textContent.includes('OldAdmin'));
  const opCalls = async () => (await fixture()).calls.filter(c => c.method === 'manageOperator').map(c => c.payload);
  assert.equal(await page.locator('#operator-confirm').isVisible(), false);
  await page.bringToFront(); await page.locator('#player-name').fill('Steve');
  await click('#player-add-op');
  assert.equal(await page.locator('#operator-confirm').isVisible(), true, 'OP needs an explicit in-app confirmation');
  assert.match(await page.locator('#operator-confirm').textContent(), /Steve.*operator/is);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'operator-confirm-yes', 'confirmation takes keyboard focus');
  await click('#operator-confirm-cancel'); await settle();
  assert.equal(await page.locator('#operator-confirm').isVisible(), false);
  assert.deepEqual(await opCalls(), [], 'Cancel sends nothing');
  await page.locator('#player-name').fill('Steve'); await click('#player-add-op'); await page.keyboard.press('Escape'); await settle();
  assert.deepEqual(await opCalls(), [], 'Escape sends nothing');
  await page.locator('#player-name').fill('Steve'); await click('#player-add-op'); await click('#operator-confirm-yes'); await settle();
  await click('#players-previous-list button[data-op-action="deop"][data-list-name="OldAdmin"]');
  assert.match(await page.locator('#operator-confirm-yes').textContent(), /Remove OP from OldAdmin/);
  await click('#operator-confirm-yes'); await settle();
  assert.deepEqual(await opCalls(), [{ id: 'alpha', action: 'op', name: 'Steve' }, { id: 'alpha', action: 'deop', name: 'OldAdmin' }]);
  assert.equal((await fixture()).calls.some(c => c.method === 'managePlayer' && /op/.test(c.payload.action)), false, 'OP never goes through routine player actions');
});

test('Backups offers at most 3 kept backups and saves the real backupRetentionCount key', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#backups-tab');
  assert.deepEqual(await page.locator('#backup-retention option').evaluateAll(o => o.map(x => x.value)), ['1', '2', '3']);
  assert.equal(await page.locator('#backup-protect-manual').count(), 0, 'manual-protection option is retired under the 3-backup cap');
  await page.waitForFunction(() => !document.querySelector('#backup-retention').disabled);
  await page.locator('#backup-retention').selectOption('3'); await settle();
  const saves = (await fixture()).calls.filter(c => c.method === 'saveServerHostingPrefs').map(c => c.payload);
  assert.deepEqual(saves.at(-1), { id: 'alpha', backupRetentionCount: 3 });
});

test('Backups relocates the real history/actions and follows the selected world after switching', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="bravo"]');
  assert.equal(await page.locator('#backups-tab').count(), 1, 'Backups navigation exists'); await click('#backups-tab');
  assert.equal(await page.locator('#backups-panel #snapshot-history').isVisible(), true);
  assert.equal(await page.locator('#backups-panel #create-snapshot').count(), 1);
  await page.waitForFunction(() => document.querySelector('#snapshot-list').textContent.includes('bravo-backup'));
  await click('#create-snapshot'); await settle();
  assert.equal((await fixture()).state.server.snapshotId, 'bravo-backup-new');
  await click('#home-tab'); await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#backups-tab');
  await page.waitForFunction(() => document.querySelector('#snapshot-list').textContent.includes('alpha-backup'));
  assert.doesNotMatch(await page.locator('#snapshot-list').textContent(), /bravo/);
});

test('Scheduler creates, edits, runs and deletes a real per-server schedule with read-back', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]');
  assert.equal(await page.locator('#scheduler-tab').count(), 1, 'Scheduler navigation exists'); await click('#world-settings-tab'); await click('#scheduler-tab');
  assert.match(await page.locator('#scheduler-help').textContent(), /app.*open/i);
  await page.bringToFront(); await page.locator('#schedule-name').fill('World backup'); await page.locator('#schedule-interval').fill('30'); await click('#schedule-save');
  await page.waitForFunction(() => document.querySelector('#schedule-feedback').textContent.includes('Verified'));
  assert.match(await page.locator('#schedule-list').textContent(), /World backup.*30/s);
  await click('#schedule-list [data-job-action="edit"]'); await page.bringToFront(); await page.locator('#schedule-interval').fill('45'); await click('#schedule-save');
  await page.waitForFunction(() => document.querySelector('#schedule-list').textContent.includes('45'));
  await click('#schedule-list [data-job-action="run"]'); await page.waitForFunction(() => document.querySelector('#schedule-list').textContent.includes('TEST-only ran'));
  await click('#schedule-list [data-job-action="delete"]'); await page.waitForFunction(() => document.querySelector('#schedule-feedback').textContent.includes('Verified removal'));
  assert.equal((await fixture()).dashboard.alpha.schedules.length, 0);
  const calls = (await fixture()).calls.filter(c => c.method === 'saveServerSchedule');
  assert.equal(calls[0].payload.id, 'alpha'); assert.deepEqual(calls[0].payload.schedule, { name: 'World backup', action: 'backup', intervalMinutes: 30, enabled: true });
  assert.equal(calls[1].payload.schedule.id, 'job-1');
});

test('new dashboard text controls retain the existing themed input styling', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#world-settings-tab'); await click('#scheduler-tab');
  const styles = await page.evaluate(() => {
    const text = getComputedStyle(document.querySelector('#schedule-name'));
    const number = getComputedStyle(document.querySelector('#schedule-interval'));
    return { textRadius: text.borderRadius, numberRadius: number.borderRadius, textWidth: document.querySelector('#schedule-name').getBoundingClientRect().width, numberWidth: document.querySelector('#schedule-interval').getBoundingClientRect().width };
  });
  assert.equal(styles.textRadius, styles.numberRadius, 'text and numeric controls must use the same theme');
  assert.ok(Math.abs(styles.textWidth - styles.numberWidth) < 2, 'text input fills its form column');
});

test('Multi-host reuses group/relay controls, explicitly distinguishes app-wide group from selected-world handoff', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]');
  assert.equal(await page.locator('#peers-tab .nav-text').textContent(), 'Group'); await click('#sharing-tab'); await click('#peers-tab');
  // Redesign 7/7: same distinction in plain words ("this world’s group", friends added on the Friends page).
  assert.match(await page.locator('#multi-host-scope').textContent(), /^This is this world’s group\..*Friends page/);
  assert.equal(await page.locator('#peers-panel #relay-card').count(), 1);
  assert.equal(await page.locator('#peers-panel #hosting-card').count(), 1);
  assert.equal(await page.locator('#peers-panel #friends-controls').count(), 1);
  assert.equal(await page.locator('#peers-panel #account-card').count(), 0);
  await click('#home-tab'); await click('#friends-tab');
  assert.equal(await page.locator('#friends-panel #friends-controls').count(), 0);
  assert.equal(await page.locator('#friends-panel #account-card').count(), 1);
  assert.equal(await page.locator('#friend-code, #invite-code').count(), 0);
  await click('#home-tab'); await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#sharing-tab'); await click('#peers-tab');
  const f = await fixture(); f.state.relay = { name: 'Shared relay', fingerprint: 'c'.repeat(64), parkOnStop: false }; f.state.peers = [{ name: 'Shared relay', fingerprint: 'c'.repeat(64), host: '127.0.0.1', port: 1234 }];
  await set({ state: f.state });
  assert.equal(await page.locator('#park-relay').isEnabled(), true);
  await click('#park-relay'); await settle(); assert.ok((await fixture()).calls.some(c => c.method === 'parkAtRelay'));
});

test('Mods retains Modrinth search and local JAR actions inside its per-server section', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="bravo"]');
  assert.equal(await page.locator('#mods-tab').count(), 1, 'Mods navigation exists'); await click('#mods-tab');
  assert.equal(await page.locator('#mods-details').evaluate(n => n.tagName), 'SECTION');
  assert.equal(await page.locator('#mods-panel #mod-browser').isVisible(), true);
  assert.equal(await page.locator('#mods-panel #add-server-mods').isEnabled(), true);
  await click('#add-server-mods'); await settle();
  assert.ok((await fixture()).calls.some(c => c.method === 'addMods' && c.payload.kind === 'server'));
  await page.bringToFront(); await page.locator('#mod-query').fill('Lithium'); await click('#search-mods');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'searchMods' && c.payload.query === 'Lithium'));
  assert.equal(await page.locator('#mods-details').count(), 1, 'original controls not duplicated');
});

test('Tunnels retains public/playit/gateway controls with per-server Playit addresses', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]');
  assert.equal(await page.locator('#tunnels-tab').count(), 1, 'Tunnels navigation exists'); await click('#sharing-tab'); await click('#tunnels-tab');
  for (const id of ['public-card', 'playit-panel']) assert.equal(await page.locator('#tunnels-panel #' + id).count(), 1, 'relocated ' + id);
  assert.equal(await page.locator('#player-gateway').count(), 0, 'the old always-on address card is gone (Always-on 2/2)');
  assert.equal(await page.locator('#home-panel #join-help, #home-panel .marquee').count(), 0, 'the recap and join widgets are gone from Home');
  const tunnelsScope = await page.locator('#tunnels-scope').textContent();
  // Redesign 6/7: plain words. Whether friends can reach the address is the card's own status line ("Checking that
  // friends can reach…" / "Verified"), so the intro no longer repeats a reachability caveat.
  assert.match(tunnelsScope, /each world gets its own free address from playit\.gg/i);
  assert.doesNotMatch(tunnelsScope, /app-wide/i, 'addresses are per server, not one app-wide route');
  await click('#playit-panel summary'); await click('#playit-check');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'playitCheck'));
  assert.equal(await page.locator('#public-go').isVisible(), true);
});

test('Server settings reads properties, sends only changed allowed keys, verifies read-back and blocks running edits', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="bravo"]');
  assert.equal(await page.locator('#server-settings-tab').count(), 1, 'Server settings navigation exists'); await click('#world-settings-tab'); await click('#server-settings-tab');
  assert.equal(await page.locator('#server-settings-panel #profile-form').count(), 1, 'existing launch profile retained');
  await page.waitForFunction(() => document.querySelector('#property-motd').value === 'bravo world');
  await page.bringToFront(); await page.locator('#property-motd').fill('Weekend world'); await page.locator('#property-max-players').fill('12');
  await page.waitForFunction(() => {
    const calls = window.dashboardFixture.read().calls.filter(c => c.method === 'saveServerSettings');
    const merged = Object.assign({}, ...calls.map(c => c.payload.settings));
    return merged.motd === 'Weekend world' && merged['max-players'] === 12;
  });
  const calls = (await fixture()).calls.filter(c => c.method === 'saveServerSettings');
  assert.equal(calls[0].payload.id, 'bravo');
  const merged = Object.assign({}, ...calls.map(c => c.payload.settings));
  assert.deepEqual(merged, { motd: 'Weekend world', 'max-players': 12 });
  const f = await fixture(); f.state.server.state = 'running'; f.state.server.ownership.state = 'hosting'; await set({ state: f.state });
  assert.equal(await page.locator('#property-motd').isDisabled(), true);
  assert.match(await page.locator('#properties-help').textContent(), /stop/i);
});

test('Server settings handles actual properties text values and preserves unsaved checkbox edits during polling', async () => {
  await reset();
  const f = await fixture();
  f.dashboard.alpha.settings = { motd: 'alpha world', 'max-players': '20', pvp: 'true', 'white-list': 'false' };
  await set({ dashboard: f.dashboard });
  await click('#server-list [data-action="open"][data-id="alpha"]');
  await click('#world-settings-tab'); await click('#server-settings-tab');
  await page.waitForFunction(() => document.querySelector('#property-max-players').value === '20');
  assert.equal(await page.locator('#property-pvp').isChecked(), true, 'actual server.properties stores booleans as strings');
  await page.bringToFront(); await page.locator('#property-pvp').uncheck();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await settle();
  await click('#dashboard-refresh');
  assert.equal(await page.locator('#property-pvp').isChecked(), false, 'polling cannot discard an unsaved checkbox edit');
  await page.bringToFront(); await page.locator('#property-max-players').fill('12');
  await page.waitForFunction(() => {
    const calls = window.dashboardFixture.read().calls.filter(c => c.method === 'saveServerSettings');
    const merged = Object.assign({}, ...calls.map(c => c.payload.settings));
    return merged['max-players'] === 12 && merged.pvp === false;
  });
  const saves = (await fixture()).calls.filter(c => c.method === 'saveServerSettings');
  assert.ok(saves.every(c => c.payload.id === 'alpha'));
  const merged = Object.assign({}, ...saves.map(c => c.payload.settings));
  assert.deepEqual(merged, { 'max-players': 12, pvp: false }, 'only edited keys are submitted');
});

test('Server files opens the selected managed directory without in-app browsing', async () => {
  // Redesign 4/7: opening Storage is navigation only; Open folder is the button that opens File Explorer.
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#world-settings-tab'); await click('#server-files-tab');
  assert.equal((await fixture()).calls.some(c => c.method === 'openServerFolder'), false, 'the tab itself opens nothing');
  await click('#file-open-folder');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'openServerFolder'));
  assert.deepEqual((await fixture()).calls.find(c => c.method === 'openServerFolder').payload, { id: 'alpha' });
  assert.equal(await page.locator('#file-editor, #file-list').count(), 0);
  assert.equal((await fixture()).calls.some(c => c.method === 'listServerFiles'), false);
});
test('Server files reports native folder refusal inline and offers retry', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]');
  await set({fail:'openServerFolder'});
  await click('#world-settings-tab'); await click('#server-files-tab'); await click('#file-open-folder'); await page.waitForFunction(() => document.querySelector('#file-feedback').textContent.includes('TEST failure for openServerFolder'));
  assert.equal(await page.locator('#file-feedback').isVisible(), true);
  assert.equal(await page.locator('#file-open-folder').isEnabled(), true);
});
test('Server files ignores a delayed failure after switching to another server', async () => {
  await reset(); await click('#server-list [data-action="open"][data-id="alpha"]');
  await set({holdCalls:['openServerFolder']});
  await click('#world-settings-tab'); await click('#server-files-tab'); await click('#file-open-folder'); await page.waitForFunction(() => !!window.dashboardFixture.read().heldCalls?.openServerFolder);
  await set({holdCalls:[]});
  await click('#home-tab'); await click('#server-list [data-action="open"][data-id="bravo"]'); await click('#world-settings-tab'); await click('#server-files-tab'); await click('#file-open-folder');
  await page.waitForFunction(() => document.querySelector('#file-feedback').textContent.includes('Opened'));
  await set({fail:'openServerFolder'}); await page.evaluate(() => window.dashboardFixture.releaseCall('openServerFolder'));
  assert.doesNotMatch(await page.locator('#file-feedback').textContent(), /TEST failure/);
  assert.equal(await page.locator('#file-open-folder').isEnabled(), true);
});

// Redesign 7/7: while a world starts, Overview and Players say "starting" instead of "Not running" / "Offline".
test('a starting world reads as starting on Performance, Tick health and Players', async () => {
  await reset();
  const f = await fixture(); f.state.server.state = 'starting'; f.state.server.processAlive = true; f.state.servers[0].state = 'starting'; f.dashboard.alpha.state = 'starting';
  await set({ state: f.state, dashboard: f.dashboard });
  await click('#server-list [data-action="open"][data-id="alpha"]');
  await page.waitForFunction(() => document.querySelector('#performance-updated')?.textContent === 'Starting…');
  assert.equal(await page.locator('#tick-health-badge').textContent(), 'Starting');
  assert.match(await page.locator('#tick-health-detail').textContent(), /once the server has finished starting/);
  assert.equal(await page.locator('#overview-players').textContent(), 'Starting…', 'Overview does not say Offline while starting');
  assert.equal(await page.locator('#overview-players').evaluate(n => n.classList.contains('is-missing')), true, 'the phase is muted, not a count');
  await click('#players-tab');
  assert.equal(await page.locator('#players-count').textContent(), 'Server starting…');
});

test('a stopping world reads as stopping on the Overview players fact', async () => {
  await reset();
  const f = await fixture(); f.state.server.state = 'stopping'; f.state.server.processAlive = true; f.state.servers[0].state = 'stopping'; f.dashboard.alpha.state = 'stopping';
  await set({ state: f.state, dashboard: f.dashboard });
  await click('#server-list [data-action="open"][data-id="alpha"]');
  await page.waitForFunction(() => document.querySelector('#overview-players')?.textContent === 'Stopping…');
  assert.equal(await page.locator('#overview-players').evaluate(n => n.classList.contains('is-missing')), true);
});

test('a running world with no player limit shows just the online count', async () => {
  await reset();
  const f = await fixture(); f.state.server.state = 'running'; f.state.server.processAlive = true; f.state.servers[0].state = 'running'; f.dashboard.alpha.state = 'running';
  f.dashboard.alpha.players = { ...(f.dashboard.alpha.players || {}), online: 3, max: null, names: [] };
  await set({ state: f.state, dashboard: f.dashboard });
  await click('#server-list [data-action="open"][data-id="alpha"]');
  await click('#players-tab');
  await page.waitForFunction(() => /online/.test(document.querySelector('#players-count')?.textContent || ''));
  assert.equal(await page.locator('#players-count').textContent(), '3 online');
});
