import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { validateProfilePhoto, MAX_PROFILE_PHOTO_BYTES } from '../dist/src/core/account-profile.js';

// The Profile page: a live preview of how friends see you, colour + bio + photo, and every account option in its
// "Account settings" section. Friends, invitations and group members show each other's photo and colour.
let browser, page;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });
const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAF0lEQVR4nGP8z8Dwn4EIwESMolGF1FMIAD2cAR8x4z6EAAAAAElFTkSuQmCC';
async function reset({ supported = true, profiles = {} } = {}) {
  await page?.close(); page = await browser.newPage({ viewport: { width: 1000, height: 700 } }); page.setDefaultTimeout(6000);
  await page.addInitScript(({ supported, profiles }) => {
    const server = { id: 'alpha', name: 'Mossy Hollow', state: 'offline', profile: { executable: 'java', args: ['server.jar'] }, ownership: { state: 'owned', owner: 'a'.repeat(64) }, mods: { server: [], client: [] } };
    const f = window.fixture = { calls: [], supported, profiles, accountStatus: { configured: true, signedIn: true, online: true, username: 'alice', detail: 'Signed in' },
      accountFriends: [{ username: 'bob', since: 1720000000000 }, { username: 'carol', since: 1720000000000 }], accountFriendRequests: [{ id: '11111111-2222-4333-8444-555555555555', from: 'dave', expiresAt: Date.now() + 1e8 }],
      accountRequests: [{ id: '66666666-7777-4888-9999-000000000000', from: 'bob', group: 'Shared world', expiresAt: Date.now() + 1e8, sentAt: Date.now(), controlEndpoint: { host: '192.168.1.5', port: 8443 } }],
      state: { deviceId: 'a'.repeat(64), server, servers: [{ id: server.id, name: server.name, active: true, state: 'offline' }], peers: [], settings: {}, logs: [], relay: null, onboarding: { version: 1, step: 'ready', dismissed: true, completed: true, skipped: [], draft: {} }, gateway: { enabled: false } } };
    window.seedhost = { onEvent: () => () => {}, call: async (method, payload) => {
      f.calls.push({ method, payload });
      if (f.hold === method) await new Promise(resolve => { f.release = resolve; });
      if (method === 'getState') return structuredClone(f.state);
      if (method === 'accountStatus') return structuredClone(f.accountStatus);
      if (['accountFriends', 'accountFriendRequests', 'accountRequests'].includes(method)) return structuredClone(f[method]);
      if (method === 'listHostingGroups') return [];
      if (method === 'accountLogout') return f.accountStatus = { configured: true, signedIn: false, online: true, username: null, detail: 'Signed out' };
      if (method === 'accountProfiles') return f.supported ? { supported: true, profiles: payload.usernames.filter(n => f.profiles[n]).map(n => structuredClone(f.profiles[n])) } : { supported: false, profiles: [] };
      if (method === 'accountProfileSave') { if (!f.supported) throw new Error('Your account directory has not been updated for profiles yet.'); f.profiles.alice = { username: 'alice', photo: null, ...f.profiles.alice, ...payload }; return { supported: true, profile: structuredClone(f.profiles.alice) }; }
      if (method === 'accountProfilePhoto') { f.profiles.alice = { username: 'alice', color: null, bio: '', ...f.profiles.alice, photo: payload.data ? 'data:image/webp;base64,' + payload.data : null }; return { supported: true, profile: structuredClone(f.profiles.alice) }; }
      if (method === 'listSnapshots') return [];
      if (method === 'listFriends') return { members: [], custody: 'unknown', holder: null };
      return undefined;
    } };
  }, { supported, profiles });
  await page.goto('file:///' + path.resolve('apps/desktop/index.html').replaceAll('\\', '/'));
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.waitForFunction(() => document.querySelector('#account-heading').textContent === '@alice');
}
const calls = method => page.evaluate(m => window.fixture.calls.filter(c => c.method === m).map(c => c.payload), method);
async function openProfile() { await page.locator('#profile-open').click(); await page.locator('#profile-dialog').waitFor({ state: 'visible' }); }

test('Profile shows a live preview, saves colour and bio, and holds every account option under Account settings', async () => {
  await reset({ profiles: { alice: { username: 'alice', color: 'ocean', bio: 'Builder', photo: null } } });
  await openProfile();
  await page.waitForFunction(() => document.querySelector('#profile-card').dataset.profileColor === 'ocean');
  assert.equal(await page.locator('#profile-card-name').textContent(), '@alice');
  assert.equal(await page.locator('#profile-card-bio').textContent(), 'Builder');
  assert.equal(await page.locator('#profile-card-avatar').getAttribute('data-initial'), 'A');
  // Everything the old dialog had now lives in Account settings, and only there (moved, not duplicated).
  for (const id of ['account-profile-form', 'profile-username', 'profile-current-password', 'profile-new-password', 'profile-confirm-password', 'profile-save', 'account-signout', 'profile-signin', 'profile-status'])
    assert.equal(await page.locator(`#profile-account #${id}`).count(), 1, id + ' is in Account settings');
  assert.equal(await page.locator('#friends-panel #account-signout').count(), 0, 'Sign out moved out of the Friends page');
  assert.equal(await page.locator('#profile-account-heading').textContent(), 'Account settings');
  assert.equal(await page.locator('#account-signout').isVisible(), true);
  // Live preview before saving.
  await page.locator('#profile-colors [data-color="berry"]').click();
  assert.equal(await page.locator('#profile-colors [data-color="berry"]').getAttribute('aria-checked'), 'true');
  assert.equal(await page.locator('#profile-card').getAttribute('data-profile-color'), 'berry');
  await page.locator('#profile-bio').fill('Hosting Saturdays');
  assert.equal(await page.locator('#profile-card-bio').textContent(), 'Hosting Saturdays');
  assert.equal(await page.locator('#profile-bio-count').textContent(), '17/80');
  assert.equal(await page.locator('#profile-bio').getAttribute('maxlength'), '80');
  await page.locator('#profile-look-save').click();
  await page.waitForFunction(() => /Saved/.test(document.querySelector('#profile-look-feedback').textContent));
  assert.deepEqual(await calls('accountProfileSave'), [{ color: 'berry', bio: 'Hosting Saturdays' }]);
  // The sidebar chip picks up the saved look.
  await page.waitForFunction(() => document.querySelector('#profile-avatar').dataset.profileColor === 'berry');
  // Sign out works from Account settings exactly as before.
  await page.locator('#account-signout').click();
  await page.waitForFunction(() => document.querySelector('#account-signout').hidden);
  assert.equal((await calls('accountLogout')).length, 1);
  assert.equal(await page.locator('#profile-look').isVisible(), false, 'signed out: nothing to customise');
});

test('a photo is cropped square, shrunk to 256 px and re-encoded under 128 KB before upload; it can be removed', async () => {
  await reset();
  await openProfile();
  // A large, noisy JPEG straight from a "camera": not square, far over the size cap.
  const jpeg = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 1600; c.height = 1000; const x = c.getContext('2d');
    const img = x.createImageData(1600, 1000); for (let i = 0; i < img.data.length; i++) img.data[i] = (i % 4 === 3) ? 255 : Math.random() * 255; x.putImageData(img, 0, 0);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.95)); const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s);
  });
  assert.ok(Buffer.from(jpeg, 'base64').length > 1024 * 1024);
  await page.locator('#profile-photo-file').setInputFiles({ name: 'camera.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg, 'base64') });
  await page.locator('#profile-cropper').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#profile-crop-canvas').evaluate(n => getComputedStyle(n).borderRadius), '50%', 'circular preview');
  await page.locator('#profile-crop-zoom').fill('2');
  await page.locator('#profile-crop-save').click();
  await page.waitForFunction(() => /photo/i.test(document.querySelector('#profile-look-feedback').textContent) && document.querySelector('#profile-cropper').hidden);
  const [{ data }] = await calls('accountProfilePhoto');
  const bytes = Buffer.from(data, 'base64');
  assert.ok(bytes.length <= MAX_PROFILE_PHOTO_BYTES, `${bytes.length} bytes`);
  const checked = validateProfilePhoto(bytes);
  assert.equal(checked.width, 256); assert.equal(checked.height, 256);
  await page.waitForFunction(() => document.querySelector('#profile-card-avatar').dataset.profilePhoto === 'true');
  assert.equal(await page.locator('#profile-photo-remove').isVisible(), true);
  await page.locator('#profile-photo-remove').click();
  await page.waitForFunction(() => document.querySelector('#profile-card-avatar').dataset.profilePhoto !== 'true');
  assert.deepEqual((await calls('accountProfilePhoto')).at(-1), { data: null });
  // A file that is not a picture is refused in plain words, and nothing is uploaded.
  await page.locator('#profile-photo-file').setInputFiles({ name: 'notes.png', mimeType: 'image/png', buffer: Buffer.from('not really an image') });
  await page.waitForFunction(() => /PNG, JPEG or WebP/.test(document.querySelector('#profile-look-feedback').textContent));
  assert.equal((await calls('accountProfilePhoto')).length, 2);
});

test('an older account directory: look controls are disabled with a plain note; account settings keep working', async () => {
  await reset({ supported: false });
  await openProfile();
  await page.waitForFunction(() => !document.querySelector('#profile-look-note').hidden);
  assert.match(await page.locator('#profile-look-note').textContent(), /hasn’t been updated/);
  for (const id of ['profile-bio', 'profile-look-save', 'profile-photo-choose']) assert.equal(await page.locator('#' + id).isDisabled(), true, id);
  assert.equal(await page.locator('#profile-colors button').first().isDisabled(), true);
  assert.equal(await page.locator('#profile-username').isEnabled(), true);
  assert.equal(await page.locator('#account-signout').isEnabled(), true);
  assert.equal((await calls('accountProfileSave')).length, 0);
});

test('friends, requests and invitations show each other’s photo and colour, and fall back to the initial', async () => {
  await reset({ profiles: { bob: { username: 'bob', color: 'teal', bio: 'Hi', photo: PHOTO }, dave: { username: 'dave', color: 'gold', bio: '', photo: 'javascript:alert(1)' } } });
  await page.locator('#friends-tab').click();
  const bob = '#account-friends-list [data-friend-username="bob"]';
  await page.waitForFunction(s => document.querySelector(s)?.dataset.profileColor === 'teal', bob);
  assert.equal(await page.locator(bob).getAttribute('data-profile-photo'), 'true');
  assert.match(await page.locator(bob).evaluate(n => n.style.getPropertyValue('--profile-photo')), /^url\("data:image\/png;base64,/);
  // The photo really paints (the app's CSP allows data: images; no inline markup is involved).
  assert.match(await page.locator(bob).evaluate(n => getComputedStyle(n, '::before').backgroundImage), /^url\("data:image\/png/);
  const carol = '#account-friends-list [data-friend-username="carol"]';
  assert.equal(await page.locator(carol).getAttribute('data-profile-color'), null, 'no profile: initial on the default colour');
  assert.equal(await page.locator(carol).getAttribute('data-initial'), 'C');
  await page.waitForFunction(() => document.querySelector('#friend-request-list [data-friend-request]')?.dataset.profileColor === 'gold');
  await page.waitForFunction(() => document.querySelector('#hosting-request-list [data-hosting-request]')?.dataset.profileColor === 'teal');
  assert.equal(await page.locator('#friend-request-list [data-friend-request]').getAttribute('data-profile-photo'), null, 'only data:image PNG/WebP URLs are ever painted');
  // Text stays exactly as before: avatars are drawn by CSS, not added to the names people read.
  assert.equal(await page.locator(bob + ' .friend-name').textContent(), '@bob');
  // One batched read for everyone on screen, not one per row.
  const reads = await calls('accountProfiles');
  assert.ok(reads.length <= 3, JSON.stringify(reads));
  assert.ok(reads.some(r => ['bob', 'carol', 'dave'].every(n => r.usernames.includes(n))));
});
