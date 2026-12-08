import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
// Headed Electron + REAL renderer, TEST-ONLY deterministic bridge. Regression for the hosting invitation that
// flickered and could not be accepted: ordinary state polls (every 1-5 s) rebuilt the invitation card, restarting
// its entry animation and replacing the Accept button between a person's mouse-down and mouse-up.
let app, page, root;
const errors = [];
before(async () => {
  const scratch = process.env.TMPDIR || (process.platform === 'win32' && path.join(process.env.LOCALAPPDATA, 'hermes/cache/scratch'));
  if (!scratch) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-invite-stability-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(8000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } });
async function reset() {
  await page.bringToFront(); await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
}
async function signIn(username = 'friend') {
  await page.evaluate(u => { window.dashboardFixture.set({ accountStatus: { configured: true, signedIn: true, online: true, username: u, detail: 'Signed in' } }); window.dispatchEvent(new Event('seedhost-account-changed')); }, username);
  await page.waitForFunction(u => document.querySelector('#account-heading').textContent === '@' + u, username);
}
const invitation = { id: 'req-stable', from: 'owner', group: 'Owner group', controlEndpoint: { host: '100.64.0.7', port: 47625, privateRoute: true, reachability: 'unverified' } };

test('a hosting invitation stays put across state polls and accepts with a slow, human click', async () => {
  await reset();
  await signIn();
  await page.evaluate(r => { window.dashboardFixture.set({ accountRequests: [r], accountFriends: [{ username: 'owner', since: 1720000000000 }], accountAcceptResult: { joined: true, group: 'Owner group', fingerprint: 'c'.repeat(64), serverId: null, requestId: 'req-stable' }, accountAcceptState: { pendingGroups: [{ fingerprint: 'c'.repeat(64), name: 'Owner group', endpoint: { host: '100.64.0.7', port: 47625 } }], peers: [{ fingerprint: 'c'.repeat(64), name: 'Owner group', host: '100.64.0.7', port: 47625 }] } }); window.dispatchEvent(new Event('seedhost-account-changed')); }, invitation);
  await page.locator('#friends-tab').click();
  const accept = '#hosting-request-list [data-account-accept="req-stable"]';
  await page.waitForSelector(accept);
  // Tag the exact rendered nodes; a rebuild would drop the tags.
  await page.evaluate(sel => { document.querySelector(sel).dataset.testTag = 'original'; document.querySelector(sel).closest('li').dataset.testTag = 'original'; }, accept);
  const polls = () => page.evaluate(() => window.dashboardFixture.read().calls.filter(c => c.method === 'getState').length);
  const before = await polls();
  await page.waitForTimeout(4500);
  assert.ok(await polls() - before >= 2, 'the app kept polling state during the wait');
  assert.equal(await page.locator(accept).getAttribute('data-test-tag'), 'original', 'the Accept button must not be replaced by an unchanged poll');
  assert.equal(await page.locator('#hosting-request-list li[data-hosting-request="req-stable"]').getAttribute('data-test-tag'), 'original', 'the invitation card must not be rebuilt (rebuilds restart its entry animation: flicker)');
  // A person presses, holds briefly while polls land, then releases: the click must still reach Accept.
  const box = await page.locator(accept).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(1600);
  await page.mouse.up();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'accountAccept'));
  await page.waitForFunction(() => /Joined Owner group/.test(document.querySelector('#hosting-request-feedback').textContent));
  assert.deepEqual(errors, []);
});

test('friend invite buttons on Multi-host survive state polls too', async () => {
  await reset();
  await signIn('owner');
  await page.evaluate(() => { window.dashboardFixture.set({ accountFriends: [{ username: 'friend', since: 1720000000000 }] }); window.dispatchEvent(new Event('seedhost-account-changed')); });
  await page.waitForFunction(() => document.querySelector('#hosting-friend-list [data-host-invite="friend"]'));
  await page.evaluate(() => { document.querySelector('#hosting-friend-list [data-host-invite="friend"]').dataset.testTag = 'original'; });
  await page.waitForTimeout(3500);
  assert.equal(await page.locator('#hosting-friend-list [data-host-invite="friend"]').getAttribute('data-test-tag'), 'original');
  assert.deepEqual(errors, []);
});
