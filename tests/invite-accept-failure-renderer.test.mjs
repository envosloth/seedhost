import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
// Headed Electron + REAL renderer, TEST-ONLY deterministic bridge. A friend on another network presses Accept on a
// hosting invitation: a failure must read as one plain reason with a Copy details button, and the owner who invites
// a friend running an old Seed Hosting is told so.
let app, page, root;
const errors = [];
before(async () => {
  const scratch = process.env.TMPDIR || (process.platform === 'win32' && path.join(process.env.LOCALAPPDATA, 'hermes/cache/scratch'));
  if (!scratch) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-accept-failure-ui-'));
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
async function signIn(username) {
  await page.evaluate(u => { window.dashboardFixture.set({ accountStatus: { configured: true, signedIn: true, online: true, username: u, detail: 'Signed in' } }); window.dispatchEvent(new Event('seedhost-account-changed')); }, username);
  await page.waitForFunction(u => document.querySelector('#account-heading').textContent === '@' + u, username);
}
const invitation = { id: 'req-public', from: 'owner', group: 'Owner group', controlEndpoint: { host: '100.64.0.7', port: 47626, privateRoute: true, reachability: 'unverified', alternateHost: '192.168.1.20' } };
const OFFLINE = 'The group’s always-on PC isn’t reachable from the internet right now. Ask @owner to open Seed Hosting on the PC that runs the group and keep it online, then press Accept again.';
const DETAILS = 'Seed Hosting: accepting a hosting invitation failed\nWhat happened: ' + OFFLINE + '\nReason code: owner-offline\nTechnical details: The group’s host PC is offline right now';

test('a failed acceptance shows one plain reason and copies the details for the owner', async () => {
  await reset();
  await signIn('friend');
  await page.evaluate(({ r, failure }) => { window.dashboardFixture.set({ accountRequests: [r], accountFriends: [{ username: 'owner', since: 1720000000000 }], responses: { accountAccept: { value: { joined: false, failure } } } }); window.dispatchEvent(new Event('seedhost-account-changed')); },
    { r: invitation, failure: { kind: 'owner-offline', message: OFFLINE, details: DETAILS } });
  await page.locator('#friends-tab').click();
  await page.locator('#hosting-request-list [data-account-accept="req-public"]').click();
  await page.waitForFunction(() => /isn’t reachable from the internet/.test(document.querySelector('#hosting-request-feedback').textContent));
  assert.equal((await page.locator('#hosting-request-feedback').textContent()).trim().startsWith(OFFLINE), true);
  const copy = page.locator('#hosting-request-feedback [data-copy-accept-details]');
  assert.equal(await copy.textContent(), 'Copy details');
  await copy.click();
  await page.waitForFunction(() => /Copied/.test(document.querySelector('#hosting-request-feedback [data-copy-accept-details]').textContent));
  // Windows' clipboard hands text back with CRLF line breaks.
  assert.equal((await page.evaluate(() => window.dashboardFixture.clipboardText())).replaceAll('\r\n', '\n'), DETAILS, 'the details reach the clipboard exactly');
  assert.equal(await page.locator('#hosting-request-list [data-account-accept="req-public"]').count(), 1, 'the invitation stays to retry');
  assert.deepEqual(errors, []);
});

test('joining through the invitation’s second address is confirmed, not reported as unverified', async () => {
  await reset();
  await signIn('friend');
  const pin = 'c'.repeat(64);
  await page.evaluate(({ r, pin }) => { window.dashboardFixture.set({ accountRequests: [r], accountFriends: [{ username: 'owner', since: 1720000000000 }],
    accountAcceptResult: { joined: true, group: 'Owner group', fingerprint: pin, serverId: null, requestId: r.id },
    accountAcceptState: { pendingGroups: [{ fingerprint: pin, name: 'Owner group' }], peers: [{ fingerprint: pin, name: 'Owner group', host: '192.168.1.20', port: 47626 }] } });
    window.dispatchEvent(new Event('seedhost-account-changed')); }, { r: invitation, pin });
  await page.locator('#friends-tab').click();
  await page.locator('#hosting-request-list [data-account-accept="req-public"]').click();
  await page.waitForFunction(() => /Joined Owner group|could not be confirmed/.test(document.querySelector('#hosting-request-feedback').textContent));
  assert.match(await page.locator('#hosting-request-feedback').textContent(), /Joined Owner group/);
  assert.deepEqual(errors, []);
});

test('the owner is told when the invited friend’s Seed Hosting is too old', async () => {
  await reset();
  await signIn('owner');
  const warning = '@friend’s Seed Hosting is older than 0.8.2. Older versions may not be able to accept your invitation or host with your group. Ask them to update Seed Hosting (Settings → App → Updates), then accept.';
  const pin = 'd'.repeat(64);
  await page.evaluate(({ w, pin }) => {
    const state = window.dashboardFixture.read().state;
    state.relay = { name: 'Owner group', fingerprint: pin, parkOnStop: false };
    state.server = { ...state.server, group: { fingerprint: pin, parkOnStop: false } };
    window.dashboardFixture.set({ state, accountFriends: [{ username: 'friend', since: 1720000000000 }], responses: { accountSend: { value: { username: 'friend', group: pin, friendVersion: null, versionWarning: w } } } });
    window.dispatchEvent(new Event('seedhost-account-changed'));
  }, { w: warning, pin });
  await page.locator('#server-list [data-action="open"]').first().click();
  await page.locator('#sharing-tab').click(); await page.locator('#peers-tab').click();
  await page.waitForFunction(() => document.querySelector('#hosting-friend-list [data-host-invite="friend"]'));
  await page.locator('#hosting-friend-list [data-host-invite="friend"]').click();
  await page.waitForFunction(() => /sent to @friend/.test(document.querySelector('#hosting-friend-feedback').textContent));
  const text = await page.locator('#hosting-friend-feedback').textContent();
  assert.ok(text.includes(warning), 'the version warning is shown with the confirmation');
  assert.deepEqual(errors, []);
});
