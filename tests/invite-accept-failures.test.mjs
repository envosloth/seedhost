import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createIdentity, setPeerRouteFallback, PeerTransportError } from '../dist/src/core/peer-transport.js';
import { AccountService } from '../dist/src/core/accounts.js';
import { AccountIntegration } from '../dist/src/core/account-integration.js';
import { AlwaysOnHost } from '../dist/src/core/always-on.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { directoryRouteFallback, DirectoryRelayHost } from '../dist/src/core/directory-relay.js';

// A friend on another network accepts a hosting invitation. Whatever goes wrong, he must see one specific reason in
// plain words, and be able to copy the details for the owner, instead of a wall of addresses and protocol words.
const UNREACHABLE = '192.0.2.1', UNREACHABLE_LAN = '198.51.100.7';
const JARGON = /relay|fingerprint|TLS|pinned|rendezvous|token|ingress|handshake|ECONN|admission/i;
function vault() { const key = randomBytes(32); return { encrypt(v) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); return Buffer.concat([iv, c.update(v), c.final(), c.getAuthTag()]); }, decrypt(v) { const c = createDecipheriv('aes-256-gcm', key, v.subarray(0, 12)); c.setAuthTag(v.subarray(-16)); return c.update(v.subarray(12, -16), undefined, 'utf8') + c.final('utf8'); } }; }
const waitFor = async (check, ms = 8000) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) throw new Error('timed out waiting'); await new Promise(r => setTimeout(r, 50)); } };

/** Owner + always-on helper (its address unreachable for the friend), friend, and the account directory between them. */
async function world(t, { twoRoutes = false } = {}) {
  const scratch = process.env.TMPDIR;
  assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
  const root = await mkdtemp(path.join(scratch, 'seed-accept-fail-'));
  const [directoryId, ownerId, friendId, groupId] = await Promise.all([createIdentity(), createIdentity(), createIdentity(), createIdentity()]);
  const service = new AccountService(path.join(root, 'directory'), directoryId);
  await service.listen({ host: '127.0.0.1', port: 0 });
  const endpoint = { ...service.endpoint, fingerprint: directoryId.fingerprint };
  const owner = new SeedHostApplication(path.join(root, 'owner'), ownerId), friend = new SeedHostApplication(path.join(root, 'friend'), friendId);
  let helper, relay, directoryHost;
  t.after(async () => { setPeerRouteFallback(undefined); await friend.close(); await owner.close(); await helper?.close(); await directoryHost?.stop(); await relay?.close(); await service.close(); await rm(root, { recursive: true, force: true }); });
  await owner.open(); await friend.open();
  let fingerprint;
  if (!twoRoutes) {
    helper = new AlwaysOnHost(path.join(root, 'owner-helper'), groupId, { host: '127.0.0.1', port: 0, gamePorts: [0], discoveryPort: 0, directory: endpoint });
    const status = await helper.startGroup('Alice’s group', true);
    fingerprint = status.fingerprint;
    await helper.setControlRoute({ host: UNREACHABLE, port: status.port });
    await waitFor(() => helper.directoryStatus()?.state === 'online');
    await owner.joinHostingGroup({ code: (await helper.ownerInvite('owner', ownerId.fingerprint)).code, name: 'owner' });
  } else {
    // Exactly how the desktop helper advertises itself: an inferred Tailscale address plus the LAN address as a
    // second route. Neither is reachable from the friend's network.
    relay = new RelayNode(path.join(root, 'owner-relay'), groupId, { log: () => undefined });
    await relay.open(); await relay.setName('Alice’s group');
    await relay.listen({ host: '127.0.0.1', port: 0, advertiseHost: UNREACHABLE, alternateHosts: () => [UNREACHABLE_LAN] });
    await relay.trust('owner', ownerId.fingerprint); await relay.setOwner(ownerId.fingerprint);
    directoryHost = new DirectoryRelayHost(groupId, endpoint, socket => relay.injectConnection(socket));
    directoryHost.start();
    await waitFor(() => directoryHost.status().state === 'online');
    const own = await relay.createInvite({ minutes: 5, recipient: ownerId.fingerprint, persistAdvertise: false, advertise: { host: '127.0.0.1', port: relay.endpoint.port } });
    await owner.joinHostingGroup({ code: own.code, name: 'owner' });
    fingerprint = groupId.fingerprint;
  }
  setPeerRouteFallback(directoryRouteFallback(endpoint));
  const v = vault();
  const alice = new AccountIntegration(path.join(root, 'owner'), ownerId, v, owner, endpoint, { appVersion: '0.9.0', platform: 'win32' });
  const bob = new AccountIntegration(path.join(root, 'friend'), friendId, v, friend, endpoint, { appVersion: '0.9.0', platform: 'linux' });
  await alice.authenticate('register', { username: 'alice', password: 'fixture-alice-password' });
  await bob.authenticate('register', { username: 'bob', password: 'fixture-bob-password' });
  await bob.socialAccept((await alice.socialSend('bob')).id);
  return { root, alice, bob, owner, friend, helper, fingerprint, invite: () => alice.send('bob', { fingerprint, serverId: null }) };
}

test('a friend reaching the owner only through the directory accepts a two-route invitation and joins', { timeout: 90000 }, async t => {
  const w = await world(t, { twoRoutes: true });
  await w.invite();
  const [request] = await w.bob.requests();
  assert.equal(request.controlEndpoint.host, UNREACHABLE);
  assert.equal(request.controlEndpoint.alternateHost, UNREACHABLE_LAN, 'the invitation names two addresses the friend cannot reach');
  const joined = await w.bob.accept(request.id);
  assert.equal(joined.joined, true);
  assert.equal(joined.fingerprint, w.fingerprint);
  assert.deepEqual(await w.bob.requests(), []);
  assert.ok((await w.friend.listFriends()).members.some(m => m.you && m.name === 'bob'), 'the friend is a confirmed member');
});

test('when the group’s always-on PC is offline the friend is told so plainly, with details to copy', { timeout: 90000 }, async t => {
  const w = await world(t);
  await w.invite();
  const [request] = await w.bob.requests();
  await w.helper.close(); // Seed Hosting closed on the owner's PC.
  const failure = await w.bob.accept(request.id).then(() => assert.fail('accepted'), e => e);
  assert.equal(failure.acceptFailure?.kind, 'owner-offline');
  assert.match(failure.message, /always-on PC isn’t reachable from the internet right now/);
  assert.match(failure.message, /@alice/);
  assert.doesNotMatch(failure.message, JARGON, 'no jargon in what the friend reads');
  const details = failure.acceptFailure.details;
  for (const part of ['@alice', 'Alice’s group', '0.9.0', 'linux', `${UNREACHABLE}:`, 'owner-offline']) assert.ok(details.includes(part), `details name ${part}`);
  assert.match(details, /offline/i, 'the technical cause is kept for the owner');
  assert.equal((await w.bob.requests()).length, 1, 'a failed acceptance keeps the invitation to retry');
});

test('accepting an invitation that was replaced by a newer one says so', { timeout: 90000 }, async t => {
  const w = await world(t);
  await w.invite();
  const [first] = await w.bob.requests();
  await w.invite(); // A second invitation for the same group replaces the first in the friend's inbox.
  const failure = await w.bob.accept(first.id).then(() => assert.fail('accepted'), e => e);
  assert.equal(failure.acceptFailure?.kind, 'replaced');
  assert.match(failure.message, /replaced by a newer one/);
  assert.doesNotMatch(failure.message, JARGON);
});

test('a friend can accept while his own server is running on his PC', { timeout: 90000 }, async t => {
  const w = await world(t);
  await w.invite();
  const [request] = await w.bob.requests();
  // Joining only records membership: nothing is downloaded, started or replaced, so his own running world is fine.
  w.friend.process = { pid: 4242, state: 'running' };
  try {
    const joined = await w.bob.accept(request.id);
    assert.equal(joined.joined, true);
  } finally { delete w.friend.process; }
});

test('every way an acceptance can fail has its own plain reason', async () => {
  const { explainAcceptFailure } = await import('../dist/src/core/accept-failure.js');
  const ctx = { from: 'alice', group: 'Alice’s group', appVersion: '0.9.0', platform: 'win32', endpoint: { host: '100.64.1.2', port: 47626 } };
  const relayed = (relay) => new PeerTransportError('PEER_DISCONNECTED', `Couldn’t reach the other PC directly (Peer handshake timed out) or through the SeedHost directory (${relay}).`);
  const cases = [
    [new Error('Could not complete invitation acceptance', { cause: relayed('The group’s host PC is offline right now (Seed Hosting is closed there, or it has no internet). Ask them to open Seed Hosting, then try again.') }), 'owner-offline', /isn’t reachable from the internet right now/],
    [relayed('The group’s host PC did not answer in time. Try again in a moment.'), 'owner-offline', /isn’t reachable from the internet right now/],
    [relayed('connect ECONNREFUSED 1.2.3.4:10000'), 'unreachable', /couldn’t connect to @alice’s group/i],
    [relayed('the SeedHost directory cannot relay group connections yet'), 'directory-unsupported', /can’t connect PCs on different networks yet/],
    [new Error('Relay refused: Unsupported relay request; both ends must run the same SeedHost alpha'), 'version-mismatch', /both need 0\.8\.2 or newer/],
    [new Error('Relay refused: Invite has expired'), 'expired', /expired/],
    [new Error('Relay refused: Invite already used or not valid'), 'replaced', /replaced by a newer one or already used/],
    [new Error('Relay refused: Invite already used'), 'used', /already used on another PC/],
    [new Error('Relay refused: Only the intended friend can accept this invitation'), 'other-device', /another PC/],
    [new Error('Relay refused: Invite has been revoked'), 'withdrawn', /withdrew/],
    [new Error('Relay refused: Relay friend limit reached'), 'group-full', /full/],
    [new Error('An operation is already in progress'), 'busy', /busy/],
    [new Error('Stop the server before this operation'), 'server-running', /Stop the server/],
    [new Error('Something nobody expected'), 'unknown', /Copy details/],
  ];
  for (const [error, kind, text] of cases) {
    const failure = explainAcceptFailure(error, ctx);
    assert.equal(failure.kind, kind, String(error.message));
    assert.match(failure.message, text, kind);
    assert.doesNotMatch(failure.message, JARGON, kind);
    assert.ok(failure.details.includes(error.message.slice(0, 40)), `${kind}: details keep the technical text`);
  }
  // The owner's version, when the directory knows it, is part of the reason.
  const old = explainAcceptFailure(new Error('Relay refused: Unsupported relay request; both ends must run the same SeedHost alpha'), { ...ctx, fromVersion: null });
  assert.match(old.message, /@alice’s Seed Hosting is older than yours — both need 0\.8\.2 or newer/);
  const offlineOld = explainAcceptFailure(relayed('The group’s host PC is offline right now'), { ...ctx, fromVersion: null });
  assert.match(offlineOld.message, /older than 0\.8\.2/);
  assert.match(offlineOld.details, /@alice’s Seed Hosting: older than 0\.8\.2/);
});

// The desktop app hands a failed acceptance to the screen as data, so the reason and its details survive the IPC hop
// (Electron keeps only an error's message). Other errors still reject as before.
test('the desktop app returns a failed acceptance as a plain reason plus details', async () => {
  const main = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  const begin = main.indexOf("case 'accountAccept':"), end = main.indexOf("case 'accountDecline':", begin);
  assert.ok(begin >= 0 && end > begin, 'accountAccept IPC case');
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const run = new AsyncFunction('accounts', 'p', `switch('accountAccept'){${main.slice(begin, end)}}`);
  const failure = { kind: 'owner-offline', message: 'The group’s always-on PC isn’t reachable from the internet right now.', details: 'Reason code: owner-offline' };
  assert.deepEqual(await run({ accept: async () => { throw Object.assign(new Error(failure.message), { acceptFailure: failure }); } }, { id: 'x' }), { joined: false, failure });
  await assert.rejects(run({ accept: async () => { throw new Error('Sign in first'); } }, { id: 'x' }), /Sign in first/);
  assert.deepEqual(await run({ accept: async id => ({ joined: true, requestId: id }) }, { id: 'x' }), { joined: true, requestId: 'x' });
});
