import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createIdentity, setPeerRouteFallback } from '../dist/src/core/peer-transport.js';
import { AccountService } from '../dist/src/core/accounts.js';
import { AccountIntegration } from '../dist/src/core/account-integration.js';
import { AlwaysOnHost } from '../dist/src/core/always-on.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { directoryRouteFallback } from '../dist/src/core/directory-relay.js';
import { decodeInvite } from '../dist/src/core/invites.js';

// The reported failure, end to end with the production wiring: the owner's group helper advertises an address the
// friend's PC cannot reach (its Tailscale IP, seen from another home network). Accepting must still work, because the
// helper registers with the account directory and the friend's app falls back to the directory's encrypted splice.
const UNREACHABLE = '192.0.2.1';
function vault() { const key = randomBytes(32); return { encrypt(v) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); return Buffer.concat([iv, c.update(v), c.final(), c.getAuthTag()]); }, decrypt(v) { const c = createDecipheriv('aes-256-gcm', key, v.subarray(0, 12)); c.setAuthTag(v.subarray(-16)); return c.update(v.subarray(12, -16), undefined, 'utf8') + c.final('utf8'); } }; }
const waitFor = async (check, ms = 8000) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) throw new Error('timed out waiting'); await new Promise(r => setTimeout(r, 50)); } };

test('a friend on another network accepts a hosting invitation through the account directory', { timeout: 90000 }, async t => {
  const scratch = process.env.TMPDIR;
  assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
  const root = await mkdtemp(path.join(scratch, 'seed-dir-invite-'));
  const [directoryId, ownerId, friendId] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const service = new AccountService(path.join(root, 'directory'), directoryId);
  await service.listen({ host: '127.0.0.1', port: 0 });
  const endpoint = { ...service.endpoint, fingerprint: directoryId.fingerprint };
  const owner = new SeedHostApplication(path.join(root, 'owner'), ownerId), friend = new SeedHostApplication(path.join(root, 'friend'), friendId);
  const helper = new AlwaysOnHost(path.join(root, 'owner-helper'), await createIdentity(), { host: '127.0.0.1', port: 0, gamePorts: [0], discoveryPort: 0, directory: endpoint });
  t.after(async () => { setPeerRouteFallback(undefined); await friend.close(); await owner.close(); await helper.close(); await service.close(); await rm(root, { recursive: true, force: true }); });
  await owner.open(); await friend.open();
  await helper.startGroup('Owner group', true);
  const status = await helper.status();
  await helper.setControlRoute({ host: UNREACHABLE, port: status.port });
  await waitFor(() => helper.directoryStatus()?.state === 'online');
  assert.equal((await helper.controlRoute()).directory.state, 'online', 'the owner can see the group is reachable from anywhere');
  // The owner enrolls on its own PC (loopback), exactly as the desktop app does.
  await owner.joinHostingGroup({ code: (await helper.ownerInvite('owner', ownerId.fingerprint)).code, name: 'owner' });
  setPeerRouteFallback(directoryRouteFallback(endpoint));
  const v = vault();
  const alice = new AccountIntegration(path.join(root, 'owner'), ownerId, v, owner, endpoint);
  const bob = new AccountIntegration(path.join(root, 'friend'), friendId, v, friend, endpoint);
  await alice.authenticate('register', { username: 'alice', password: 'fixture-alice-password' });
  await bob.authenticate('register', { username: 'bob', password: 'fixture-bob-password' });
  await bob.socialAccept((await alice.socialSend('bob')).id);
  await alice.send('bob', { fingerprint: status.fingerprint, serverId: null });
  const [request] = await bob.requests();
  assert.equal(request.controlEndpoint.host, UNREACHABLE, 'the invitation names the address the friend cannot reach');
  const started = Date.now();
  const joined = await bob.accept(request.id);
  assert.equal(joined.joined, true);
  assert.equal(joined.fingerprint, status.fingerprint);
  assert.ok(Date.now() - started < 30000, 'acceptance completes promptly');
  assert.deepEqual(await bob.requests(), [], 'the invitation is dismissed only after the relay confirmed membership');
  const members = (await friend.listFriends()).members;
  assert.ok(members.some(m => m.you), 'the friend is a confirmed member of the owner’s group');
  assert.ok(members.length >= 2);
  void decodeInvite;
});
