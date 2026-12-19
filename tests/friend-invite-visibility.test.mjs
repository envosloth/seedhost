import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { relayInviteFor } from '../dist/src/core/relay-client.js';

const scratch = process.env.TMPDIR;
assert.ok(scratch, 'Tests require TMPDIR');

test('RelayNode refuses recipient-pinned invite when recipient is already a member, and allows again after they leave', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'relay-invite-member-'));
  const [relayId, ownerId, friendId] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const relay = new RelayNode(root, relayId, { host: '127.0.0.1', port: 0, name: 'Test Group' });
  await relay.open();
  await relay.trust('owner', ownerId.fingerprint);
  await relay.setOwner(ownerId.fingerprint);
  await relay.trust('alex', friendId.fingerprint);
  await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(async () => { await relay.close(); await rm(root, { recursive: true, force: true }); });

  const peer = { fingerprint: relayId.fingerprint, ...relay.endpoint };
  await assert.rejects(
    relayInviteFor(ownerId, peer, friendId.fingerprint),
    /already in this hosting group/i,
    'must not invite someone who is already a member',
  );

  // Once the member leaves, inviting them again must succeed.
  await relay.untrust(friendId.fingerprint);
  const invited = await relayInviteFor(ownerId, peer, friendId.fingerprint);
  assert.match(invited.code, /^SEEDHOST-/);
});

let browser, page;
const OWNER_FP = 'a'.repeat(64);
const GROUP_FP = 'c'.repeat(64);
const ALEX_FP = 'b'.repeat(64);

before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

async function openApp(initialMembers = []) {
  await page?.close();
  page = await browser.newPage({ viewport: { width: 1200, height: 860 } });
  page.setDefaultTimeout(6000);
  await page.addInitScript(({ ownerFp, groupFp, initialMembers }) => {
    const server = {
      id: 'alpha', name: 'Mossy Hollow', state: 'offline',
      profile: { executable: 'java', args: ['server.jar'] },
      ownership: { state: 'owned', owner: ownerFp },
      group: { name: 'Mossy Hollow', fingerprint: groupFp, parkOnStop: true },
      mods: { server: [], client: [] },
    };
    const groupEntry = {
      fingerprint: groupFp, name: 'Mossy Hollow', serverId: 'alpha', serverName: 'Mossy Hollow',
      pending: false, localAuthority: true, closed: false,
    };
    const f = window.fixture = {
      calls: [],
      accountStatus: { configured: true, signedIn: true, online: true, username: 'pugsy', detail: 'Signed in' },
      accountFriends: [{ username: 'alex', since: 1720000000000 }, { username: 'sam', since: 1720000000000 }],
      accountFriendRequests: [],
      accountRequests: [],
      presence: { supported: true, online: ['alex', 'sam'] },
      groups: [groupEntry],
      members: initialMembers,
      state: {
        deviceId: ownerFp,
        server,
        servers: [{ id: server.id, name: server.name, active: true, state: 'offline', group: server.group, ownership: server.ownership }],
        peers: [],
        pendingGroups: [],
        settings: {},
        logs: [],
        relay: { name: 'Mossy Hollow', fingerprint: groupFp, parkOnStop: true },
        onboarding: { version: 1, step: 'friends', dismissed: true, completed: false, skipped: [], draft: { name: 'Mossy Hollow', loader: 'vanilla', gameVersion: '1.21.4', memoryMiB: 2048 } },
        gateway: { enabled: false },
      },
    };
    const clone = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
    window.seedhost = {
      onEvent: () => () => {},
      call: async (method, payload) => {
        f.calls.push({ method, payload: clone(payload) });
        switch (method) {
          case 'getState': return clone(f.state);
          case 'listHostingGroups': return clone(f.groups);
          case 'checkHostingGroups':
            return [{
              ...clone(groupEntry),
              reachable: true,
              members: [
                { name: 'pugsy', you: true, owner: true },
                ...f.members.map((m) => ({ name: m.name, you: false, owner: false })),
              ],
            }];
          case 'listFriends':
            return {
              members: [
                { name: 'pugsy', fingerprint: ownerFp, you: true },
                ...f.members.map((m) => ({ name: m.name, fingerprint: m.fingerprint, you: false })),
              ],
              canManage: true,
              owner: ownerFp,
              custody: 'parked',
              holder: null,
            };
          case 'accountStatus': return clone(f.accountStatus);
          case 'accountFriends': return clone(f.accountFriends);
          case 'accountFriendRequests': return clone(f.accountFriendRequests);
          case 'accountRequests': return clone(f.accountRequests);
          case 'accountFriendPresence': return clone(f.presence);
          case 'accountSend': return { username: payload.username, group: payload.fingerprint, versionWarning: null };
          case 'friendAlerts': return { count: 0, notified: false };
          case 'notify': return { level: 'important', duplicate: false, shown: false, sound: false };
          case 'listSnapshots': return [];
          case 'keepOnlineStatus': return { fingerprint: groupFp, mode: 'off', keptBy: null, keptByThisPc: false, waitingForOwner: false, request: null, myRequest: null, youOwn: true, ownerName: 'pugsy', address: null, addressState: null, addressDetail: null, addressPhase: null, addressAction: null, addressSource: null, problem: null, migrated: false, online: true, lastSeenAt: Date.now(), offlineDetail: null };
          case 'keepOnlineRequests': return [];
          case 'saveOnboarding': {
            f.state.onboarding = { ...f.state.onboarding, ...payload };
            return clone(f.state.onboarding);
          }
          default: return undefined;
        }
      },
    };
  }, { ownerFp: OWNER_FP, groupFp: GROUP_FP, initialMembers });
  await page.goto('file:///' + path.resolve('apps/desktop/index.html').replaceAll('\\', '/'));
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.waitForFunction(() => document.querySelector('#account-heading').textContent === '@pugsy');
}

test('invite option disappears when a friend joins and reappears when they leave across Friends, Sharing -> Group, and Setup Guide', async () => {
  await openApp([]);

  // 1. Friends tab: both @alex and @sam have "Invite to “Mossy Hollow”" in their menu initially.
  await page.locator('#friends-tab').click();
  await page.waitForFunction(() => !document.querySelector('#friends-panel').hidden);
  await page.locator('#account-friends-list [data-friend-username="alex"] .card-menu > summary').click();
  assert.equal(await page.locator(`#account-friends-list [data-friend-username="alex"] [data-friend-invite="${GROUP_FP}"]`).count(), 1);
  await page.keyboard.press('Escape');

  // 2. Sharing -> Group: both @alex and @sam have Invite buttons initially.
  await page.locator('#home-tab').click();
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.locator('#sharing-tab').click();
  await page.locator('#peers-tab').click();
  await page.locator('#hosting-friend-list [data-host-invite="alex"]').waitFor();
  assert.equal(await page.locator('#hosting-friend-list [data-host-invite="sam"]').count(), 1);

  // 3. Setup Guide -> Multi-host group: invite @alex (sets localStorage 'sent'), then @alex joins!
  await page.locator('#nav-setup').click();
  await page.locator('#setup-dialog[open]').waitFor();
  await page.locator('[data-setup-step="friends"]').click();
  await page.locator('#setup-invites button').first().waitFor();
  const alexSetupBtn = page.locator('#setup-invites li', { hasText: '@alex' }).locator('button');
  await alexSetupBtn.click();
  await page.waitForFunction(() => [...document.querySelectorAll('#setup-invites li')].find((li) => li.textContent.includes('@alex'))?.querySelector('button')?.textContent === 'Invited');
  await page.locator('#setup-save-close').click();
  await page.locator('#setup-dialog[open]').waitFor({ state: 'detached' });

  // Simulate @alex joining the hosting group and refresh members on Sharing -> Group.
  await page.evaluate((alexFp) => {
    window.fixture.members = [{ name: 'alex', fingerprint: alexFp }];
  }, ALEX_FP);
  await page.locator('#refresh-friends').click();
  await page.waitForFunction(() => document.querySelector('#friend-list').textContent.includes('alex'));

  // Sharing -> Group: @alex's invite option MUST disappear; @sam stays invitable.
  await page.waitForFunction(() => !document.querySelector('#hosting-friend-list [data-host-invite="alex"]'));
  assert.equal(await page.locator('#hosting-friend-list [data-host-invite="alex"]').count(), 0, 'Sharing -> Group hides invite once friend joins');
  assert.equal(await page.locator('#hosting-friend-list [data-host-invite="sam"]').count(), 1, 'non-member friend remains invitable');

  // Friends tab: @alex's menu MUST NOT offer "Invite to “Mossy Hollow”"; @sam still does.
  await page.locator('#friends-tab').click();
  await page.locator('#friend-requests-refresh').click();
  await page.waitForFunction(() => document.querySelector('#hosting-group-list').textContent.includes('alex'));
  await page.locator('#account-friends-list [data-friend-username="alex"] .card-menu > summary').click();
  assert.equal(await page.locator(`#account-friends-list [data-friend-username="alex"] [data-friend-invite="${GROUP_FP}"]`).count(), 0, 'Friends menu hides group invite once friend joins');
  await page.keyboard.press('Escape');
  await page.locator('#account-friends-list [data-friend-username="sam"] .card-menu > summary').click();
  assert.equal(await page.locator(`#account-friends-list [data-friend-username="sam"] [data-friend-invite="${GROUP_FP}"]`).count(), 1, 'Friends menu keeps group invite for non-member');
  await page.keyboard.press('Escape');

  // Setup Guide: @alex MUST NOT have an Invite button while in the group.
  await page.locator('#nav-setup').click();
  await page.locator('#setup-dialog[open]').waitFor();
  await page.locator('[data-setup-step="friends"]').click();
  await page.waitForFunction(() => !document.querySelector('#setup-invites button[data-setup-invite="alex"]') && ![...document.querySelectorAll('#setup-invites li')].some((li) => li.textContent.includes('@alex') && li.querySelector('button')));
  assert.equal(await page.locator('#setup-invites li', { hasText: '@alex' }).locator('button').count(), 0, 'Setup Guide removes invite button once friend joins');
  await page.locator('#setup-save-close').click();
  await page.locator('#setup-dialog[open]').waitFor({ state: 'detached' });

  // Now simulate @alex LEAVING the hosting group!
  await page.evaluate(() => { window.fixture.members = []; });
  await page.locator('#home-tab').click();
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.locator('#sharing-tab').click();
  await page.locator('#peers-tab').click();
  await page.locator('#refresh-friends').click();
  await page.waitForFunction(() => !document.querySelector('#friend-list').textContent.includes('alex'));

  // Sharing -> Group: @alex's Invite button MUST reappear!
  await page.locator('#hosting-friend-list [data-host-invite="alex"]').waitFor();
  assert.equal(await page.locator('#hosting-friend-list [data-host-invite="alex"]').isEnabled(), true, 'Sharing -> Group restores Invite after member leaves');

  // Setup Guide: @alex's Invite button MUST reappear enabled as "Invite" (not stuck disabled as "Invited"!).
  await page.locator('#nav-setup').click();
  await page.locator('#setup-dialog[open]').waitFor();
  await page.locator('[data-setup-step="friends"]').click();
  const alexBtnAfterLeave = page.locator('#setup-invites li', { hasText: '@alex' }).locator('button');
  await alexBtnAfterLeave.waitFor();
  assert.equal(await alexBtnAfterLeave.textContent(), 'Invite', 'Setup Guide restores Invite label after member leaves');
  assert.equal(await alexBtnAfterLeave.isEnabled(), true, 'Setup Guide restores enabled Invite button after member leaves');
  await page.locator('#setup-save-close').click();
  await page.locator('#setup-dialog[open]').waitFor({ state: 'detached' });

  // Friends tab: @alex's "Invite to “Mossy Hollow”" menu item MUST reappear!
  await page.locator('#friends-tab').click();
  await page.locator('#account-friends-list [data-friend-username="alex"] .card-menu > summary').click();
  assert.equal(await page.locator(`#account-friends-list [data-friend-username="alex"] [data-friend-invite="${GROUP_FP}"]`).count(), 1, 'Friends menu restores group invite after member leaves');
});
