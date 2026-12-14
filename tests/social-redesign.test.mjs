import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
// Redesign 5/7 (social): Friends, hosting groups, invitations and Profile, in the REAL renderer with the TEST-ONLY
// fixture bridge (tools/dashboard-fixture-preload.cjs). No backend, network or Minecraft.
let app, page, root;
const errors = [];
const PIN = 'c'.repeat(64);
before(async () => {
  const scratch = process.env.TMPDIR || process.env.TEMP || process.env.TMP;
  if (!scratch) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-social-redesign-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } });
async function reset(setup = {}) {
  // The preload starts a fresh fixture on every load, so the test's setup is applied after the reload.
  await page.bringToFront(); await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  if (Object.keys(setup).length) await page.evaluate(v => window.dashboardFixture.set(v), setup);
}
async function click(selector) { await page.bringToFront(); await page.locator(selector).click(); }
const fixture = () => page.evaluate(() => window.dashboardFixture.read());
const calls = async method => (await fixture()).calls.filter(c => c.method === method).map(c => c.payload);
const settle = () => page.waitForFunction(() => document.querySelector('#activity-message').textContent === 'Ready');
async function set(value) { await page.evaluate(v => { window.dashboardFixture.set(v); window.dispatchEvent(new Event('seedhost-account-changed')); }, value); }
async function signIn(username = 'pugsy') {
  await set({ accountStatus: { configured: true, signedIn: true, online: true, username, detail: 'Signed in' } });
  await page.waitForFunction(u => document.querySelector('#account-heading').textContent === '@' + u, username);
}
async function withGroup() {
  const f = await fixture();
  f.state.relay = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true };
  f.state.server.group = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true };
  await page.evaluate(v => window.dashboardFixture.set(v), { state: f.state });
}
async function openGroupPage() {
  await click('#server-list [data-action="open"][data-id="alpha"]');
  await page.waitForFunction(() => document.querySelector('#server-name').textContent === 'Mossy Hollow');
  await click('#sharing-tab'); await click('#peers-tab'); await settle();
}

test('Friends explains hosting groups and starts a new group from a chosen world’s Sharing → Group', async () => {
  await reset();
  await signIn();
  await click('#friends-tab');
  const howto = page.locator('#groups-howto');
  await howto.waitFor({ state: 'visible' });
  assert.match(await howto.innerText(), /world/i);
  assert.match(await howto.innerText(), /invite/i);
  assert.match(await howto.innerText(), /one at a time/i);
  await click('#friends-new-group');
  const choices = page.locator('#friends-new-group-menu [data-new-group-world]');
  await choices.first().waitFor({ state: 'visible' });
  assert.deepEqual(await choices.evaluateAll(n => n.map(b => [b.dataset.newGroupWorld, b.textContent.trim()])), [['alpha', 'Mossy Hollow'], ['bravo', 'Sky Islands']]);
  await click('#friends-new-group-menu [data-new-group-world="bravo"]');
  await page.waitForFunction(() => !document.querySelector('#peers-panel').hidden);
  assert.deepEqual((await calls('selectServer')).at(-1), { id: 'bravo' });
  await page.locator('#hosting-start-group').waitFor({ state: 'visible' });
  assert.deepEqual(errors, []);
});

test('a world already in a group is not offered for a new group', async () => {
  await reset();
  await withGroup();
  await page.evaluate(() => { const f = window.dashboardFixture.read(); f.state.servers[0].group = { fingerprint: 'c'.repeat(64) }; window.dashboardFixture.set({ state: f.state }); });
  await signIn();
  await click('#friends-tab');
  await click('#friends-new-group');
  await page.locator('#friends-new-group-menu [data-new-group-world]').first().waitFor({ state: 'visible' });
  assert.deepEqual(await page.locator('#friends-new-group-menu [data-new-group-world]').evaluateAll(n => n.map(b => b.dataset.newGroupWorld)), ['bravo']);
});

test('a new friend request banner offers View, which opens the inbox at Accept', async () => {
  await reset();
  await signIn();
  await page.waitForFunction(() => window.dashboardFixture.read().alerts?.length > 0);
  await set({ accountFriendRequests: [{ id: '11111111-1111-4111-8111-111111111111', from: 'dave_digs', expiresAt: Date.now() + 3600000 }] });
  const banner = page.locator('#notify-banner', { hasText: '@dave_digs sent a friend request' });
  await banner.waitFor();
  await banner.locator('#notify-banner-view', { hasText: 'View' }).click();
  await page.waitForFunction(() => !document.querySelector('#friends-panel').hidden);
  await page.waitForFunction(() => document.activeElement?.matches('#friend-request-list [data-friend-accept]'));
});

test('Sharing → Group: Disband asks inside the app first, and Cancel changes nothing', async () => {
  await reset();
  await withGroup();
  await openGroupPage();
  await page.locator('#disband-group').waitFor({ state: 'visible' });
  await click('#disband-group');
  await page.locator('#disband-confirm').waitFor({ state: 'visible' });
  assert.equal((await calls('disbandGroup')).length, 0, 'nothing happens before the second click');
  assert.match(await page.locator('#disband-confirm').innerText(), /Friends SMP/);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'disband-confirm-no', 'Cancel is focused first');
  await click('#disband-confirm-no');
  await page.locator('#disband-confirm').waitFor({ state: 'hidden' });
  assert.equal((await calls('disbandGroup')).length, 0);
  await click('#disband-group');
  await click('#disband-confirm-yes');
  await page.waitForFunction(() => document.querySelector('#disband-feedback').textContent.includes('Verified disband'));
  assert.deepEqual(await calls('disbandGroup'), [{ id: 'alpha', fingerprint: PIN }]);
});

test('Sharing → Group: the owner opens Group settings as a side sheet from the world page', async () => {
  await reset({ responses: { getHostingControlRoute: { value: { fingerprint: PIN, listener: { host: '127.0.0.1', port: 47627 }, advertised: { host: '127.0.0.1', port: 47627 }, reachability: 'unverified', memberInvites: true } } } });
  await withGroup();
  await signIn();
  await openGroupPage();
  const open = page.locator('#group-settings-open');
  await open.waitFor({ state: 'visible' });
  await open.click();
  await page.locator('#hosting-route-dialog[open]').waitFor();
  assert.match(await page.locator('#hosting-route-dialog').getAttribute('class'), /\bsheet\b/);
  assert.deepEqual((await calls('getHostingControlRoute')).at(-1), { fingerprint: PIN });
  await page.waitForFunction(() => document.querySelector('#hosting-members-invite').checked);
  assert.doesNotMatch(await page.locator('#hosting-route-dialog').innerText(), /listener|TCP\/TLS|control route/i, 'plain words in Group settings');
});

test('a member does not get Group settings on the world page', async () => {
  await reset({ friends: { members: [{ name: 'You', fingerprint: 'a'.repeat(64), you: true }, { name: 'Bob', fingerprint: 'e'.repeat(64) }], canManage: false, owner: 'd'.repeat(64), custody: 'parked', holder: null } });
  await withGroup();
  await signIn();
  await openGroupPage();
  await page.locator('#friend-list li').first().waitFor();
  assert.equal(await page.locator('#group-settings-open').isVisible(), false);
});

test('Profile is a side sheet with Profile and Account jumps; signed in, Sign in again is a quiet link', async () => {
  await reset();
  await signIn();
  await click('#profile-open');
  await page.locator('#profile-dialog[open]').waitFor();
  assert.match(await page.locator('#profile-dialog').getAttribute('class'), /\bsheet\b/);
  assert.deepEqual(await page.locator('#profile-nav [data-profile-jump]').evaluateAll(n => n.map(b => [b.dataset.profileJump, b.textContent.trim()])), [['look', 'Profile'], ['account', 'Account']]);
  await click('#profile-nav [data-profile-jump="account"]');
  await page.waitForFunction(() => { const d = document.querySelector('#profile-dialog').getBoundingClientRect(), a = document.querySelector('#profile-account').getBoundingClientRect(); return a.top >= d.top && a.top < d.top + d.height / 2; });
  await page.waitForFunction(() => document.querySelector('#profile-nav [data-profile-jump="account"]').getAttribute('aria-current') === 'true');
  const signin = page.locator('#profile-signin');
  assert.equal(await signin.textContent(), 'Sign in again');
  assert.match(await signin.getAttribute('class'), /\btext-button\b/);
  assert.doesNotMatch(await signin.getAttribute('class'), /button-primary/);
  // Every account option is still there.
  for (const id of ['profile-username', 'profile-current-password', 'profile-save', 'account-signout']) assert.equal(await page.locator('#profile-account #' + id).isVisible(), true, id);
});

test('an invitation to a friend on an older Seed Hosting shows its warning as a warning', async () => {
  await reset({ accountFriends: [{ username: 'sam', since: 1720000000000 }],
    responses: { accountSend: { value: { sent: true, username: 'sam', group: PIN, versionWarning: '@sam has Seed Hosting 0.7.0, which can’t host this group yet. Ask them to update.' } } } });
  await withGroup();
  await signIn();
  await openGroupPage();
  await page.waitForFunction(() => !document.querySelector('#hosting-friend-list [data-host-invite="sam"]')?.disabled);
  await click('#hosting-friend-list [data-host-invite="sam"]');
  await page.waitForFunction(() => document.querySelector('#hosting-friend-feedback').textContent.includes('@sam'));
  assert.equal(await page.locator('#hosting-friend-feedback').getAttribute('data-tone'), 'warning');
  assert.match(await page.locator('#hosting-friend-feedback').textContent(), /can’t host this group yet/);
});

test('a failed acceptance is an error callout with Copy details; no old page names in Friends', async () => {
  await reset({ accountRequests: [{ id: 'invite-1', from: 'envo_sloth', group: 'Clover Springs', sentAt: Date.now(), controlEndpoint: { host: '192.168.1.5', port: 8443 } }],
    accountFriendRequests: [{ id: '11111111-1111-4111-8111-111111111111', from: 'dave_digs', expiresAt: Date.now() + 3600000 }],
    responses: { accountAccept: { value: { joined: false, failure: { message: 'The owner’s PC did not answer.', details: 'group: Clover Springs' } } } } });
  await signIn();
  await click('#friends-tab');
  await click('#hosting-request-list [data-account-accept]');
  await page.locator('#hosting-request-feedback [data-copy-accept-details]').waitFor();
  assert.equal(await page.locator('#hosting-request-feedback').getAttribute('data-tone'), 'error');
  await click('#friend-request-list [data-friend-accept]');
  await page.locator('#account-friends-feedback').filter({ hasText: 'are now friends' }).waitFor();
  assert.doesNotMatch(await page.locator('#friends-panel').innerText(), /Multi-host/);
  assert.match(await page.locator('#account-friends-feedback').textContent(), /Sharing → Group/);
});

test('New group works from the keyboard: Enter opens it on the first world, arrows move, Esc returns to the button', async () => {
  await reset();
  await signIn();
  await click('#friends-tab');
  await page.locator('#friends-new-group').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.dataset.newGroupWorld === 'alpha');
  assert.equal(await page.locator('#friends-new-group').getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.newGroupWorld), 'bravo');
  await page.keyboard.press('Escape');
  await page.locator('#friends-new-group-menu').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'friends-new-group');
  assert.equal(await page.locator('#friends-new-group').getAttribute('aria-expanded'), 'false');
});

test('signed out, Profile opens a centred login, switching to sign up keeps only the username', async () => {
  await reset();
  await set({ accountStatus: { configured: true, signedIn: false, online: true, detail: 'Signed out' },
    responses: { accountLogin: { error: 'Login refused' }, accountRegister: { error: 'Username taken' } } });
  await page.locator('#account-dialog[open]').waitFor();
  await click('#account-offline');
  await click('#profile-open');
  const dialog = page.locator('#account-dialog');
  assert.equal(await dialog.isVisible(), true, 'no intermediate profile sheet');
  assert.equal(await page.locator('#profile-dialog').isVisible(), false);
  const user = dialog.getByLabel('Username', { exact: true });
  const password = dialog.getByLabel('Password', { exact: true });
  assert.equal(await user.evaluate(node => node === document.activeElement), true);
  assert.equal(await password.getAttribute('autocomplete'), 'current-password');
  await dialog.evaluate(node => Promise.all(node.getAnimations().map(a => a.finished)));
  assert.ok(await dialog.evaluate(node => {
    const b = node.getBoundingClientRect();
    return Math.abs(b.left + b.width / 2 - innerWidth / 2) < 2 && Math.abs(b.top + b.height / 2 - innerHeight / 2) < 2;
  }));
  await user.fill('fixture_user');
  await password.fill('test-fixture-only');
  await password.press('Enter');
  await page.locator('#account-error:visible').waitFor();
  assert.equal((await calls('accountLogin')).length, 1);
  assert.equal(await password.inputValue(), '');
  await password.fill('test-fixture-only');
  await dialog.getByRole('button', { name: 'Sign up', exact: true }).click();
  const animation = () => page.locator('#account-title').evaluate(node => getComputedStyle(node).animationName);
  assert.notEqual(await animation(), 'none', 'mode change gives feedback without remounting the form');
  assert.equal(await user.inputValue(), 'fixture_user');
  assert.equal(await password.inputValue(), '');
  assert.equal(await password.getAttribute('autocomplete'), 'new-password');
  assert.equal(await page.locator('#account-error').isVisible(), false);
  await password.fill('test-fixture-only');
  await click('#account-submit');
  await page.locator('#account-error:visible').waitFor();
  assert.equal((await calls('accountRegister')).length, 1);
  await password.fill('test-fixture-only');
  await click('#account-close');
  assert.equal(await password.inputValue(), '');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'profile-open');
  await click('#profile-open');
  assert.equal(await password.getAttribute('autocomplete'), 'current-password');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await click('#account-mode');
  assert.equal(await page.locator('#account-title').evaluate(node => getComputedStyle(node).animationDuration), '0s');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.keyboard.press('Escape');
  assert.equal(await dialog.isVisible(), false);
});

// Review round 2: the member's Leave flow spoke of "the relay" and "SeedHost backups". It is plain words now.
test('a member\u2019s Leave help, confirmation and failure say nothing about relays or SeedHost', async () => {
  await reset({ responses: { leaveGroup: { error: 'Group unreachable' } } });
  await page.evaluate(() => {
    const f = window.dashboardFixture.read(), pin = 'c'.repeat(64);
    f.state.relay = { name: 'Group', fingerprint: pin, parkOnStop: true };
    f.state.server.group = { name: 'Group', fingerprint: pin, parkOnStop: true };
    f.state.server.ownership = { state: 'transferred', owner: pin };
    f.state.pendingGroups = [];
    window.dashboardFixture.set({ state: f.state, friends: { members: [{ name: 'Member', fingerprint: f.state.deviceId, you: true }], canManage: false, owner: 'd'.repeat(64), custody: 'parked', holder: null } });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await click('#server-list [data-action="open"][data-id="alpha"]'); await click('#sharing-tab'); await click('#peers-tab');
  await page.waitForFunction(() => !document.getElementById('leave-group').hidden);
  const help = await page.locator('#leave-group').locator('..').locator('.field-help').first().textContent();
  assert.match(help, /removes your copy of this world from this PC/);
  assert.doesNotMatch(help, /relay|SeedHost\b/i);
  await click('#leave-group');
  const confirm = await page.locator('#leave-confirm').textContent();
  assert.match(confirm, /deleted from this PC/);
  assert.doesNotMatch(confirm, /relay|SeedHost\b/i);
  await click('#leave-confirm-yes');
  await page.waitForFunction(() => /couldn\u2019t confirm|could not/i.test(document.querySelector('#disband-feedback').textContent));
  assert.doesNotMatch(await page.locator('#disband-feedback').textContent(), /relay|SeedHost\b|publish/i);
});

test('Share/Copy install link copies a ready-to-paste /join invite message', async () => {
  await reset();
  await signIn('pugsy');
  await click('#friends-tab');
  await page.locator('#friends-share-link').waitFor({ state: 'visible' });
  await click('#friends-share-link');
  await page.waitForFunction(() => document.querySelector('#account-friends-feedback').textContent.includes('Copied install link'));
  const friendsCopy = await page.evaluate(() => window.dashboardFixture.clipboardText());
  assert.match(friendsCopy, /https:\/\/seedhost\.org\/join\b/);
  assert.match(friendsCopy, /@pugsy/);

  await withGroup();
  await click('#home-tab');
  await openGroupPage();
  await page.locator('#hosting-share-link').waitFor({ state: 'visible' });
  await click('#hosting-share-link');
  await page.waitForFunction(() => document.querySelector('#hosting-friend-feedback').textContent.includes('Copied install link'));
  const groupCopy = await page.evaluate(() => window.dashboardFixture.clipboardText());
  assert.match(groupCopy, /https:\/\/seedhost\.org\/join\?world=Mossy%20Hollow/);
  assert.match(groupCopy, /@pugsy/);
  assert.deepEqual(errors, []);
});
