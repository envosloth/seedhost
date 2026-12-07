import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { AlwaysOnHost } from '../dist/src/core/always-on.js';
import { relayInvite } from '../dist/src/core/relay-client.js';
import { validateCall } from '../dist/src/core/ipc-policy.js';

const scratch = process.env.TMPDIR || process.env.TEMP || path.resolve('.test-data');
async function workspace(t, prefix) {
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(path.join(scratch, prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('new groups are owner-invite-only until the owner opts members in; opting out revokes member invites', async (t) => {
  const root = await workspace(t, 'member-invites-');
  const relay = new RelayNode(root, await createIdentity(), { log() {}, name: 'Opt-in group' });
  await relay.open(); await relay.listen({ host: '127.0.0.1' });
  t.after(() => relay.close());
  const owner = await createIdentity(), member = await createIdentity();
  await relay.trust('Owner', owner.fingerprint); await relay.setOwner(owner.fingerprint);
  await relay.trust('Member', member.fingerprint);
  const peer = { name: 'Opt-in group', fingerprint: relay.identity.fingerprint, host: relay.endpoint.host, port: relay.endpoint.port };

  await assert.rejects(relayInvite(member, peer), /owner/i, 'members cannot invite by default');
  assert.ok((await relayInvite(owner, peer)).code.startsWith('SEEDHOST-'), 'the owner always can');

  await relay.setMemberInvites(true);
  assert.ok((await relayInvite(member, peer)).code.startsWith('SEEDHOST-'), 'opted in: members can invite');
  await relay.setMemberInvites(false);
  await assert.rejects(relayInvite(member, peer), /owner/i);
});

test('the helper exposes the setting with labeled route suggestions, and IPC accepts only an exact boolean payload', async (t) => {
  const root = await workspace(t, 'member-invites-helper-');
  const host = new AlwaysOnHost(root, await createIdentity(), { host: '127.0.0.1', port: 0, gamePorts: [0], discoveryPort: 0 });
  t.after(() => host.close());
  await host.startGroup('Helper group');
  const before = await host.controlRoute();
  assert.equal(before.memberInvites, false);
  assert.ok(Array.isArray(before.suggestions));
  assert.equal((await host.setMemberInvites(true)).memberInvites, true);
  assert.equal((await host.controlRoute()).memberInvites, true);

  const url = 'file:///fixture/index.html', trusted = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
  const fingerprint = 'a'.repeat(64);
  assert.deepEqual(validateCall('setGroupMemberInvites', { fingerprint, enabled: true }, url, url, trusted), { fingerprint, enabled: true });
  for (const bad of [{ fingerprint, enabled: 'yes' }, { fingerprint }, { fingerprint, enabled: false, extra: 1 }, { fingerprint: 'A'.repeat(64), enabled: true }]) {
    assert.throws(() => validateCall('setGroupMemberInvites', bad, url, url, trusted));
  }
});
