import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { relayAlwaysOnStatus, relayKeepOnlineRequest, relayKeepOnlineApprove, migrateAlwaysOn } from '../dist/src/core/keep-online.js';

// "Keep this group online": one setting on the group's authority, readable by every member, changed only by the PC
// that keeps it online (on the authority's own PC) or, from another member's PC, with the owner's approval.
const scratch = process.env.TMPDIR;
async function group(t) {
  const root = await mkdtemp(path.join(scratch, 'keep-online-'));
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Friends' });
  const owner = await createIdentity(), member = await createIdentity(), stranger = await createIdentity();
  await relay.open(); await relay.listen();
  await relay.trust('Angel', owner.fingerprint); await relay.setOwner(owner.fingerprint);
  await relay.trust('Mini PC', member.fingerprint);
  t.after(async () => { await relay.close(); await rm(root, { recursive: true, force: true }); });
  const peer = { fingerprint: relay.identity.fingerprint, ...relay.endpoint };
  return { root, relay, owner, member, stranger, peer };
}

test('off by default; the PC that runs the group turns it on and every member sees who keeps it online', async (t) => {
  const g = await group(t);
  // Every member also learns the owner's name (0.9.2: "Waiting for <owner>").
  assert.deepEqual(await relayAlwaysOnStatus(g.member, g.peer), { alwaysOn: null, request: null, moving: false, youKeepItOnline: false, youOwn: false, ownerName: 'Angel' });
  await g.relay.setAlwaysOn(g.owner.fingerprint, 'address');
  const seen = await relayAlwaysOnStatus(g.member, g.peer);
  assert.equal(seen.alwaysOn.mode, 'address');
  assert.equal(seen.alwaysOn.deviceName, 'Angel');
  assert.equal(seen.youKeepItOnline, false);
  assert.equal((await relayAlwaysOnStatus(g.owner, g.peer)).youKeepItOnline, true);
  await g.relay.setAlwaysOn(g.owner.fingerprint, null);
  assert.equal((await relayAlwaysOnStatus(g.member, g.peer)).alwaysOn, null);
  await assert.rejects(g.relay.setAlwaysOn(g.stranger.fingerprint, 'address'), /untrusted/);
  await assert.rejects(g.relay.setAlwaysOn(g.owner.fingerprint, 'everything'), /mode/i);
});

test('another member asks to keep the group online; only the owner can allow it', async (t) => {
  const g = await group(t);
  const asked = await relayKeepOnlineRequest(g.member, g.peer, 'server');
  assert.deepEqual(asked.request && { device: asked.request.deviceName, mode: asked.request.mode, approved: asked.request.approved }, { device: 'Mini PC', mode: 'server', approved: false });
  await assert.rejects(relayKeepOnlineApprove(g.member, g.peer, g.member.fingerprint, true), /owner/);
  const allowed = await relayKeepOnlineApprove(g.owner, g.peer, g.member.fingerprint, true);
  assert.equal(allowed.request.approved, true);
  // The owner's own request needs no approval; a decline clears the request.
  const own = await relayKeepOnlineRequest(g.owner, g.peer, 'address');
  assert.equal(own.request.approved, true);
  const declined = await relayKeepOnlineApprove(g.owner, g.peer, g.owner.fingerprint, false);
  assert.equal(declined.request, null);
  await assert.rejects(relayKeepOnlineRequest(g.stranger, g.peer, 'address'), /refused|untrusted|Invite/i);
});

test('upgrade: an 0.8.2 group becomes "Address + hand-offs" on the PC that runs it, once, without touching the world', async (t) => {
  const g = await group(t);
  assert.equal(await migrateAlwaysOn(g.relay, g.owner.fingerprint), true);
  const after = await relayAlwaysOnStatus(g.member, g.peer);
  assert.equal(after.alwaysOn.mode, 'address');
  assert.equal(after.alwaysOn.deviceName, 'Angel');
  assert.equal(after.alwaysOn.migrated, true);
  // Once: a later explicit "off" is never undone by the migration.
  await g.relay.setAlwaysOn(g.owner.fingerprint, null);
  assert.equal(await migrateAlwaysOn(g.relay, g.owner.fingerprint), false);
  assert.equal((await relayAlwaysOnStatus(g.member, g.peer)).alwaysOn, null);
  // A PC whose app is not a member of the group (an old pairing-code helper) is never turned on.
  const other = await group(t);
  assert.equal(await migrateAlwaysOn(other.relay, other.stranger.fingerprint), false);
});
