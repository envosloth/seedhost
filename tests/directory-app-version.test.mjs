import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { AccountService, AccountClient } from '../dist/src/core/accounts.js';
import { AccountIntegration } from '../dist/src/core/account-integration.js';
import { encodeInvite } from '../dist/src/core/invites.js';

// A friend's Seed Hosting can be too old to join a hosting group from another network (0.7.1 and older have no
// route through the account directory at all). The directory now remembers which version each signed-in PC runs, so
// the owner is told when inviting, and the friend sees the owner's version when an acceptance fails.
function vault() { const key = randomBytes(32); return { encrypt(v) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); return Buffer.concat([iv, c.update(v), c.final(), c.getAuthTag()]); }, decrypt(v) { const c = createDecipheriv('aes-256-gcm', key, v.subarray(0, 12)); c.setAuthTag(v.subarray(-16)); return c.update(v.subarray(12, -16), undefined, 'utf8') + c.final('utf8'); } }; }
const GROUP = 'c'.repeat(64);
// The owner's app only needs to mint a real invitation code for the directory to accept and deliver.
const fakeApp = { createInviteForGroup: async () => ({ code: encodeInvite({ relayFingerprint: GROUP, host: '192.0.2.1', port: 47626, token: randomBytes(16), expiresAt: Math.floor(Date.now() / 1000) + 24 * 3600, relayName: 'Alice’s group' }), expiresAt: 0 }) };

async function fixture(t, patch) {
  const scratch = process.env.TMPDIR;
  assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
  const root = await mkdtemp(path.join(scratch, 'seed-dir-version-'));
  const directoryId = await createIdentity();
  const service = new AccountService(path.join(root, 'directory'), directoryId);
  await patch?.(service, root);
  await service.listen({ host: '127.0.0.1', port: 0 });
  t.after(async () => { await service.close(); await rm(root, { recursive: true, force: true }); });
  const endpoint = { ...service.endpoint, fingerprint: directoryId.fingerprint };
  const person = async (name, appVersion) => {
    const identity = await createIdentity();
    const integration = new AccountIntegration(path.join(root, name), identity, vault(), fakeApp, endpoint, appVersion === undefined ? undefined : { appVersion });
    await integration.authenticate('register', { username: name, password: 'fixture-' + name + '-password' });
    return { identity, integration };
  };
  return { root, service, endpoint, person };
}
const befriend = async (a, b, bName) => { await b.integration.socialAccept((await a.integration.socialSend(bName)).id); };

test('the directory remembers each PC’s Seed Hosting version: the owner sees the friend’s, the friend sees the owner’s', async t => {
  const { person } = await fixture(t);
  const alice = await person('alice', '0.9.0'), bob = await person('bob', '0.9.2-test.1');
  await befriend(alice, bob, 'bob');
  const sent = await alice.integration.send('bob', { fingerprint: GROUP, serverId: null });
  assert.equal(sent.username, 'bob');
  assert.equal(sent.friendVersion, '0.9.2-test.1', 'the inviting owner learns which version the friend runs');
  assert.equal(sent.versionWarning, null, 'a new enough friend gets no warning');
  const [request] = await bob.integration.requests();
  assert.equal(request.fromVersion, '0.9.0', 'the friend learns which version the owner runs');
});

test('an owner inviting a friend whose Seed Hosting is too old to join is told so, in plain words', async t => {
  const { person, endpoint } = await fixture(t);
  const alice = await person('alice', '0.9.0');
  // An old app (0.8.1 and before) never reports its version: the directory knows it only as "older than the group minimum" (0.9.0 since keep-this-group-online).
  const oldId = await createIdentity(), old = new AccountClient(oldId, endpoint);
  const login = await old.call('register', { username: 'pugsyfixture', password: 'fixture-old-password' });
  const request = await alice.integration.socialSend('pugsyfixture');
  await old.call('friend-accept', { token: login.token, id: request.id });
  const sent = await alice.integration.send('pugsyfixture', { fingerprint: GROUP, serverId: null });
  assert.equal(sent.friendVersion, null);
  assert.match(sent.versionWarning, /@pugsyfixture’s Seed Hosting is older than 0\.9\.0/);
  assert.match(sent.versionWarning, /update/i);
  assert.doesNotMatch(sent.versionWarning, /relay|fingerprint|TLS|directory|rendezvous/i, 'no jargon');
});

test('a directory that predates version reporting changes nothing: sign-in works and versions stay unknown', async t => {
  const { person } = await fixture(t, service => {
    const perform = service.perform.bind(service);
    service.perform = async (op, payload, ...rest) => {
      if (op === 'client-version') throw new Error('Unsupported account operation');
      const reply = await perform(op, payload, ...rest);
      if (op === 'lookup') delete reply.versions;
      if (op === 'inbox') for (const r of reply.requests) delete r.fromVersion;
      return reply;
    };
  });
  const alice = await person('alice', '0.9.0'), bob = await person('bob', '0.9.0');
  assert.equal((await bob.integration.status()).signedIn, true);
  await befriend(alice, bob, 'bob');
  const sent = await alice.integration.send('bob', { fingerprint: GROUP, serverId: null });
  assert.equal(sent.friendVersion, null);
  assert.equal(sent.versionWarning, null, 'unknown is not the same as too old: no warning without version support');
  const [request] = await bob.integration.requests();
  assert.equal(request.fromVersion, undefined);
});

test('the directory refuses a malformed version and upgrades an existing database without losing sessions', async t => {
  const { endpoint } = await fixture(t, (service, root) => {
    // A database written by the directory before version reporting existed.
    const dir = path.join(root, 'directory');
    return mkdir(dir, { recursive: true }).then(() => {
      const db = new DatabaseSync(path.join(dir, 'accounts.sqlite'));
      db.exec(`CREATE TABLE accounts(username TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL);
        CREATE TABLE sessions(digest TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES accounts(username), fingerprint TEXT NOT NULL, expires INTEGER NOT NULL);
        CREATE TABLE requests(id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, fingerprint TEXT NOT NULL, code TEXT NOT NULL, expires INTEGER NOT NULL);`);
      db.close();
    });
  });
  const id = await createIdentity(), client = new AccountClient(id, endpoint);
  const login = await client.call('register', { username: 'carol', password: 'fixture-carol-password' });
  await assert.rejects(client.call('client-version', { token: login.token, version: 'v1; DROP TABLE' }), /Invalid account request/);
  await assert.rejects(client.call('client-version', { token: login.token, version: '1.2.3', extra: 1 }), /Invalid account request/);
  assert.deepEqual(await client.call('client-version', { token: login.token, version: '1.2.3-alpha' }), { version: '1.2.3-alpha' });
  assert.deepEqual(await client.call('me', { token: login.token }), { username: 'carol' });
});
