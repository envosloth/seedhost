import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { encodeInvite } from '../dist/src/core/invites.js';
import { parseGroupJoinLink, buildGroupJoinWebUrl, buildGroupDeepLinkUrl, extractProtocolUrlFromArgv } from '../dist/src/core/deep-link.js';
import { validateCall } from '../dist/src/core/ipc-policy.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { launch, context } from '../tools/desktop-feature-qa-check.mjs';

function sampleCode(overrides = {}) {
  return encodeInvite({
    relayFingerprint: 'a'.repeat(64),
    host: '198.51.100.12',
    port: 49152,
    token: Buffer.alloc(16, 7),
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    relayName: 'Mossy Hollow Group',
    ...overrides,
  });
}

test('deep-link builder puts invite token only in URL fragment and parser accepts web, protocol, share text, and raw code', () => {
  const code = sampleCode();
  const webUrl = buildGroupJoinWebUrl({ code, world: 'Mossy Hollow', from: 'pugsy' });
  const parsedUrl = new URL(webUrl);
  assert.equal(parsedUrl.origin + parsedUrl.pathname, 'https://seedhost.org/join');
  assert.equal(parsedUrl.searchParams.get('world'), 'Mossy Hollow');
  assert.equal(parsedUrl.searchParams.get('from'), 'pugsy');
  assert.equal(parsedUrl.searchParams.get('code'), null, 'bearer invite code must NEVER be in the HTTP query string');
  assert.match(parsedUrl.hash, /^#code=SEEDHOST-/);

  const deepUrl = buildGroupDeepLinkUrl({ code, world: 'Mossy Hollow', from: 'pugsy' });
  assert.match(deepUrl, /^seedhost:\/\/join\?/);

  for (const input of [
    webUrl,
    deepUrl,
    `Take turns hosting "Mossy Hollow" with me in SeedHost: ${webUrl} — open the link to join!`,
    code,
  ]) {
    const parsed = parseGroupJoinLink(input);
    assert.ok(parsed, `should parse: ${input.slice(0, 40)}`);
    assert.equal(parsed.code, code);
    assert.equal(parsed.relayFingerprint, 'a'.repeat(64));
    assert.equal(parsed.relayName, 'Mossy Hollow Group');
    assert.equal(parsed.expired, false);
    if (input !== code) {
      assert.equal(parsed.world, 'Mossy Hollow');
      assert.equal(parsed.from, 'pugsy');
    }
  }

  // Tampered or unrelated inputs are rejected cleanly.
  assert.equal(parseGroupJoinLink('hello world'), null);
  assert.equal(parseGroupJoinLink('https://seedhost.org/join?world=Test'), null);
  assert.equal(parseGroupJoinLink('seedhost://join?code=SEEDHOST-invalid'), null);
  assert.equal(parseGroupJoinLink(code.slice(0, -1) + (code.endsWith('A') ? 'B' : 'A')), null);
  assert.equal(parseGroupJoinLink('https://evil.example/join#code=' + code), null);

  assert.equal(extractProtocolUrlFromArgv(['SeedHost.exe', '--minimized']), null);
  assert.equal(extractProtocolUrlFromArgv(['SeedHost.exe', deepUrl]), deepUrl);
  assert.equal(extractProtocolUrlFromArgv(['SeedHost.exe', `--deep-link=${deepUrl}`]), deepUrl);
});

test('ipc-policy validates group deep-link IPC methods strictly', () => {
  const ctx = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
  const url = 'file:///app/index.html';
  assert.deepEqual(validateCall('pendingGroupInvite', undefined, url, url, ctx), {});
  assert.throws(() => validateCall('pendingGroupInvite', { extra: 1 }, url, url, ctx));

  const fp = 'b'.repeat(64);
  const srv = 'c'.repeat(32);
  assert.deepEqual(validateCall('createGroupInvite', { fingerprint: fp, serverId: srv }, url, url, ctx), { fingerprint: fp, serverId: srv });
  assert.deepEqual(validateCall('createGroupInvite', { fingerprint: fp, serverId: null }, url, url, ctx), { fingerprint: fp, serverId: null });
  assert.throws(() => validateCall('createGroupInvite', { fingerprint: 'bad', serverId: null }, url, url, ctx));

  const tok = '01234567-89ab-4def-8123-456789abcdef';
  assert.deepEqual(validateCall('dismissGroupInvite', { token: tok }, url, url, ctx), { token: tok });
  assert.throws(() => validateCall('dismissGroupInvite', { token: 'nope' }, url, url, ctx));

  assert.deepEqual(validateCall('parseGroupInvite', { input: 'seedhost://join?code=test' }, url, url, ctx), { input: 'seedhost://join?code=test' });
  assert.throws(() => validateCall('parseGroupInvite', { input: '' }, url, url, ctx));

  assert.deepEqual(validateCall('acceptGroupInviteLink', { token: tok, name: 'Alex' }, url, url, ctx), { token: tok, name: 'Alex' });
  assert.throws(() => validateCall('acceptGroupInviteLink', { token: tok, name: '' }, url, url, ctx));
});

test('Application.createGroupInvite creates a joinable group link and isOwnOrJoinedGroup prevents self-prompting', async t => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 'seedhost-deeplink-core-'));
  const relayDir = path.join(root, 'relay');
  const ownerDir = path.join(root, 'owner');
  const friendDir = path.join(root, 'friend');
  const [relayId, ownerId, friendId] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const relay = new RelayNode(relayDir, relayId, { host: '127.0.0.1', port: 0, name: 'Pine Valley Group' });
  await relay.open();
  await relay.trust('owner', ownerId.fingerprint);
  await relay.setOwner(ownerId.fingerprint);
  await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(async () => { await relay.close(); });
  const ownerApp = new SeedHostApplication(ownerDir, ownerId);
  const friendApp = new SeedHostApplication(friendDir, friendId);
  await ownerApp.open();
  await friendApp.open();
  t.after(async () => { await ownerApp.close(); await friendApp.close(); await rm(root, { recursive: true, force: true }).catch(() => {}); });

  const ownerInvite = await relay.createInvite({ recipient: ownerId.fingerprint, advertise: relay.endpoint });
  await ownerApp.joinHostingGroup({ code: ownerInvite.code, name: 'owner', serverId: null, adoptable: true });
  assert.equal(ownerApp.isOwnOrJoinedGroup(relayId.fingerprint), true);
  assert.equal(friendApp.isOwnOrJoinedGroup(relayId.fingerprint), false);

  const created = await ownerApp.createGroupInvite(relayId.fingerprint, null);
  const link = buildGroupJoinWebUrl({ code: created.code, world: 'Pine Valley', from: 'owner' });
  const parsed = parseGroupJoinLink(link);
  assert.ok(parsed);
  assert.equal(parsed.relayFingerprint, relayId.fingerprint);
  assert.equal(parsed.world, 'Pine Valley');
  assert.equal(parsed.from, 'owner');

  const joined = await friendApp.joinHostingGroup({ code: parsed.code, name: 'friend', serverId: null, adoptable: true });
  assert.equal(joined.fingerprint, relayId.fingerprint);
  assert.equal(joined.pending, true);
  assert.equal(friendApp.isOwnOrJoinedGroup(relayId.fingerprint), true);
});

test('UI copies group hosting link with #code fragment and prompts friend to join on deep link or post-install clipboard', async t => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 'seedhost-deeplink-ui-'));
  const { app, page, errors } = await launch(root);
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }).catch(() => {}); assert.deepEqual(errors, []); });

  const qa = context({ app, page, root, size: [1240, 820], theme: 'dark' });
  const code = sampleCode();
  const token = '11111111-2222-4333-8444-555555555555';

  // 1. Owner copies group hosting link on Sharing -> Group.
  const pin = 'c'.repeat(64);
  await qa.reset(f => {
    f.state.server.name = 'Mossy Hollow';
    f.state.servers[0].name = 'Mossy Hollow';
    f.state.relay = { name: 'Mossy Hollow Group', fingerprint: pin, parkOnStop: true };
    f.state.server.group = { name: 'Mossy Hollow Group', fingerprint: pin, parkOnStop: true };
    f.state.servers[0].group = { fingerprint: pin, parkOnStop: true };
    f.accountStatus = { configured: true, signedIn: true, online: true, username: 'pugsy', detail: 'Signed in as @pugsy' };
    f.responses = {
      createGroupInvite: { value: { code, expiresAt: Date.now() + 86400000, relayName: 'Mossy Hollow Group', worldName: 'Mossy Hollow' } },
      pendingGroupInvite: { value: null },
    };
  });
  await page.locator('#server-list [data-action="open"]').first().click();
  await page.locator('#sharing-tab').click();
  await page.locator('#peers-tab').click();
  await page.locator('#hosting-share-link').waitFor({ state: 'visible' });
  await page.locator('#hosting-share-link').click();
  await page.waitForFunction(() => document.querySelector('#hosting-friend-feedback').textContent.includes('Copied install link'));
  const copied = await page.evaluate(() => window.dashboardFixture.clipboardText());
  assert.match(copied, /https:\/\/seedhost\.org\/join\?world=Mossy%20Hollow&from=pugsy#code=SEEDHOST-/);

  // 2. Friend launches SeedHost with a pending invite (e.g. from protocol link or copied on /join before download).
  await qa.reset(f => {
    f.accountStatus = { configured: true, signedIn: true, online: true, username: 'alex', detail: 'Signed in as @alex' };
    f.responses = {
      pendingGroupInvite: {
        value: {
          token,
          source: 'clipboard',
          relayName: 'Mossy Hollow Group',
          world: 'Mossy Hollow',
          from: 'pugsy',
          host: '198.51.100.12',
          port: 49152,
          relayFingerprint: 'a'.repeat(64),
          expiresAt: Date.now() + 86400000,
          expired: false,
        },
      },
      dismissGroupInvite: { value: { dismissed: true } },
      acceptGroupInviteLink: { value: { relayName: 'Mossy Hollow Group', fingerprint: 'a'.repeat(64), serverId: null, pending: true } },
      parseGroupInvite: {
        value: {
          token,
          source: 'paste',
          relayName: 'Mossy Hollow Group',
          world: 'Mossy Hollow',
          from: 'pugsy',
          host: '198.51.100.12',
          port: 49152,
          relayFingerprint: 'a'.repeat(64),
          expiresAt: Date.now() + 86400000,
          expired: false,
        },
      },
    };
  });
  // Trigger focus/check so the pending invite prompt appears cleanly.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('#group-invite-link-dialog[open]').waitFor({ state: 'visible' });
  const summary = await page.locator('#group-invite-link-summary').textContent();
  assert.match(summary, /Mossy Hollow/);
  assert.match(summary, /@pugsy/);
  assert.equal(await page.locator('#group-invite-link-name').inputValue(), 'alex');

  // Dismissing calls dismissGroupInvite and does not join.
  await page.locator('#group-invite-link-dismiss').click();
  await page.waitForFunction(() => !document.querySelector('#group-invite-link-dialog').open);
  let calls = await qa.calls('dismissGroupInvite');
  assert.equal(calls.length, 1);
  assert.equal((await qa.calls('acceptGroupInviteLink')).length, 0);

  // Pasting an invite link manually from Friends -> Join with link… -> confirms and joins.
  await page.locator('#friends-tab').click();
  await page.locator('#friends-paste-invite').click();
  await page.locator('#group-invite-paste-input').fill(`https://seedhost.org/join?world=Mossy%20Hollow#code=${code}`);
  await page.locator('#group-invite-paste-submit').click();
  await page.locator('#group-invite-link-accept').waitFor({ state: 'visible' });
  await page.locator('#group-invite-link-accept').click();
  await page.waitForFunction(() => !document.querySelector('#group-invite-link-dialog').open);
  const accepts = await qa.calls('acceptGroupInviteLink');
  assert.equal(accepts.length, 1);
  assert.deepEqual(accepts[0].payload, { token, name: 'alex' });
});
