// Stale hosting invitations: a friend saw two invitations from the same owner, both named "<owner>’s group".
// The older one was for a group the owner had since disbanded, the directory listed it first, and accepting it was
// refused by the disbanded relay with no way to tell the two apart or clear the dead one. These tests use an
// in-process AccountService directory, real SeedHostApplication instances, a real always-on helper (the same
// AlwaysOnHost the desktop app runs, including its disband → create replacement), real loopback TLS and port 0.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { AccountIntegration } from '../dist/src/core/account-integration.js';
import { AccountService, AccountClient } from '../dist/src/core/accounts.js';
import { AlwaysOnHost } from '../dist/src/core/always-on.js';
import { GroupHelpers } from '../dist/apps/desktop/group-helpers.js';
import { loadIdentity } from '../dist/src/core/identity-store.js';
import { encodeInvite } from '../dist/src/core/invites.js';

const vault = { encrypt: value => Buffer.from(value), decrypt: value => value.toString() };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const roleOptions = { host: '127.0.0.1', port: 0, gamePorts: [0], discoveryPort: 0, loadGroupIdentity: root => loadIdentity(root, vault) };

// ---------------------------------------------------------------- directory protocol (synthetic envelopes)

async function directory(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'stale-directory-'));
  const ids = Object.fromEntries(await Promise.all(['alice', 'bob', 'charlie', 'dave'].map(async name => [name, await createIdentity()])));
  const di = await createIdentity();
  const service = new AccountService(path.join(root, 'directory'), di); await service.listen();
  t.after(async () => { await service.close(); await rm(root, { recursive: true, force: true }); });
  const endpoint = { ...service.endpoint, fingerprint: di.fingerprint };
  const clients = {}, tokens = {};
  for (const [name, identity] of Object.entries(ids)) {
    clients[name] = new AccountClient(identity, endpoint);
    tokens[name] = (await clients[name].call('register', { username: name, password: randomBytes(8).toString('hex') })).token;
  }
  const call = (name, op, payload = {}) => clients[name].call(op, { token: tokens[name], ...payload });
  // Hosting invitations are friends-only.
  for (const [sender, recipient] of [['alice', 'bob'], ['charlie', 'bob'], ['alice', 'dave']]) {
    const { id } = await call(sender, 'friend-send', { username: recipient });
    await call(recipient, 'friend-accept', { id });
  }
  // Synthetic invitation envelopes: these tests verify directory storage, not relay redemption.
  const code = (pin, hours = 1) => encodeInvite({ relayFingerprint: pin, relayName: 'Fixture group', host: '127.0.0.1', port: 8443,
    token: randomBytes(16), expiresAt: Math.floor(Date.now() / 1000) + Math.round(hours * 3600) });
  const send = (sender, invitation, recipient = 'bob') => call(sender, 'send', { username: recipient, fingerprint: ids[recipient].fingerprint, code: invitation });
  const inbox = async (name = 'bob') => (await call(name, 'inbox')).requests;
  return { root, service, endpoint, ids, clients, tokens, call, code, send, inbox };
}

test('(c) the directory inbox lists the newest invitation first', async t => {
  const f = await directory(t);
  const oldest = await f.send('alice', f.code('a'.repeat(64), 1));
  const newest = await f.send('alice', f.code('b'.repeat(64), 3));
  const middle = await f.send('charlie', f.code('c'.repeat(64), 2));
  assert.deepEqual((await f.inbox()).map(r => r.id), [newest.id, middle.id, oldest.id]);
});

test('(d) retract withdraws only the signed-in sender’s invitations for that exact group, for every recipient', async t => {
  const f = await directory(t);
  const A = 'a'.repeat(64), B = 'b'.repeat(64);
  const aliceA = await f.send('alice', f.code(A)), aliceB = await f.send('alice', f.code(B)), charlieA = await f.send('charlie', f.code(A));
  await f.send('alice', f.code(A), 'dave');
  // Another sender (charlie) can withdraw only charlie's own invitation, even for the same group fingerprint.
  assert.deepEqual(await f.call('charlie', 'retract', { relayFingerprint: A }), { retracted: 1 });
  assert.deepEqual(new Set((await f.inbox()).map(r => r.id)), new Set([aliceA.id, aliceB.id]));
  assert.equal((await f.inbox()).some(r => r.id === charlieA.id), false);
  assert.deepEqual(await f.call('charlie', 'retract', { relayFingerprint: A }), { retracted: 0 });
  assert.equal((await f.inbox()).some(r => r.id === aliceA.id), true, 'another sender cannot delete alice’s request');
  // A recipient cannot use retract to delete what it received.
  assert.deepEqual(await f.call('bob', 'retract', { relayFingerprint: A }), { retracted: 0 });
  assert.equal((await f.inbox()).some(r => r.id === aliceA.id), true);
  // The sender withdraws every recipient's invitation for that group and nothing for its other groups.
  assert.deepEqual(await f.call('alice', 'retract', { relayFingerprint: A }), { retracted: 2 });
  assert.deepEqual((await f.inbox()).map(r => r.id), [aliceB.id]);
  assert.deepEqual(await f.inbox('dave'), []);
});

test('(d) retract validates its payload strictly, requires a live device session and is rate limited', async t => {
  const f = await directory(t);
  const A = 'a'.repeat(64);
  await f.send('alice', f.code(A));
  for (const payload of [{}, { relayFingerprint: 'A'.repeat(64) }, { relayFingerprint: 'a'.repeat(63) }, { relayFingerprint: 42 }, { relayFingerprint: A, id: 'x' }]) {
    await assert.rejects(f.call('alice', 'retract', payload), /Invalid account request/, JSON.stringify(payload));
  }
  await assert.rejects(f.clients.alice.call('retract', { token: 'f'.repeat(64), relayFingerprint: A }), /Sign in again/);
  // The session is device-bound: bob's device cannot present alice's token.
  await assert.rejects(f.clients.bob.call('retract', { token: f.tokens.alice, relayFingerprint: A }), /Sign in again/);
  assert.equal((await f.inbox()).length, 1, 'refused requests deleted nothing');
  for (let i = 0; i < 30; i++) await f.call('charlie', 'retract', { relayFingerprint: 'c'.repeat(64) });
  await assert.rejects(f.call('charlie', 'retract', { relayFingerprint: 'c'.repeat(64) }), /Too many requests/);
});

test('(c) the app lists the newest invitation first even when an older directory sends oldest first', async t => {
  const f = await directory(t);
  const perform = f.service.perform.bind(f.service);
  f.service.perform = async (op, ...rest) => {
    const reply = await perform(op, ...rest);
    if (op === 'inbox') reply.requests.sort((a, b) => a.expiresAt - b.expiresAt); // v0.7.2 directory: ORDER BY expires
    return reply;
  };
  // bob's app on the same device that registered: its encrypted local session holds that device-bound token.
  const bob = new AccountIntegration(path.join(f.root, 'bob-app'), f.ids.bob, vault, {}, f.endpoint);
  await bob.store({ username: 'bob', token: f.tokens.bob, expiresAt: Date.now() + 3600_000, service: f.endpoint });
  const first = await f.send('alice', f.code('a'.repeat(64), 1));
  const third = await f.send('alice', f.code('b'.repeat(64), 3));
  const second = await f.send('charlie', f.code('c'.repeat(64), 2));
  assert.deepEqual((await f.inbox()).map(r => r.id), [first.id, second.id, third.id], 'fixture: the old directory order');
  assert.deepEqual((await bob.requests()).map(r => r.id), [third.id, second.id, first.id]);
  // Only the fixed 24 h username-invitation lifetime tells when one was sent; a longer expiry is not guessed.
  const long = await f.send('charlie', f.code('d'.repeat(64), 240));
  const previews = await bob.requests();
  assert.equal(previews[0].id, long.id);
  assert.equal(previews[0].sentAt, null);
  assert.equal(previews[1].sentAt, previews[1].expiresAt - 24 * 3600_000);
});

// ---------------------------------------------------------------- real owner and friend apps

async function hosting(t, { retract = true } = {}) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'stale-invites-'));
  const [di, ai, bi] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const directoryService = new AccountService(path.join(root, 'directory'), di);
  const a = new SeedHostApplication(path.join(root, 'a'), ai), b = new SeedHostApplication(path.join(root, 'b'), bi);
  // The owner's always-on helper, exactly as Multi-host "Create group" runs it (group control only).
  const baseRoot = path.join(root, 'a', 'always-on');
  const host = new AlwaysOnHost(baseRoot, await loadIdentity(baseRoot, vault), roleOptions);
  t.after(async () => { await a.close(); await b.close(); await host.close(); await directoryService.close(); await rm(root, { recursive: true, force: true }); });
  await directoryService.listen(); await a.open(); await b.open();
  const perform = directoryService.perform.bind(directoryService);
  const older = { retract: !retract };
  directoryService.perform = async (op, ...rest) => {
    if (op === 'retract' && older.retract) throw new Error('Unsupported account operation'); // a directory from before `retract`
    return perform(op, ...rest);
  };
  const endpoint = { ...directoryService.endpoint, fingerprint: di.fingerprint };
  const alice = new AccountIntegration(path.join(root, 'a'), ai, vault, a, endpoint);
  const bob = new AccountIntegration(path.join(root, 'b'), bi, vault, b, endpoint);
  await alice.authenticate('register', { username: 'alice', password: 'fixture-alice-password' });
  await bob.authenticate('register', { username: 'bob', password: 'fixture-bob-password' });
  await bob.socialAccept((await alice.socialSend('bob')).id); // hosting invitations are friends-only
  const source = path.join(root, 'world'); await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n'); await writeFile(path.join(source, 'world.dat'), 'world');
  await a.importExisting(source, true);
  const serverId = (await a.getState()).server.id;
  // "alice’s group" every time, like the real app: the two invitations carry the same group name.
  const createGroup = async () => {
    await host.startGroup('alice’s group', true);
    const fingerprint = (await host.status()).fingerprint;
    await a.joinHostingGroup({ code: (await host.ownerInvite('alice', ai.fingerprint)).code, name: 'alice', serverId, parkOnStop: false, adoptable: true });
    return fingerprint;
  };
  return { root, a, b, alice, bob, host, baseRoot, directory: directoryService, older, endpoint, serverId, createGroup, ai };
}

test('(a) disbanding a group withdraws its delivered invitations, so the friend sees only the new group', async t => {
  const f = await hosting(t);
  const A = await f.createGroup();
  await f.alice.send('bob', { fingerprint: A, serverId: f.serverId });
  assert.equal((await f.bob.requests()).length, 1);
  assert.deepEqual(await f.alice.disbandGroup(f.serverId, A), { disbanded: true, serverId: f.serverId, fingerprint: A });
  assert.deepEqual(await f.bob.requests(), [], 'the closed group’s invitation left the friend’s inbox');
  const B = await f.createGroup();
  assert.notEqual(B, A, 'the replacement group has a new relay identity');
  await f.alice.send('bob', { fingerprint: B, serverId: f.serverId });
  const inbox = await f.bob.requests();
  assert.equal(inbox.length, 1, 'only the new group’s invitation is waiting');
  const joined = await f.bob.accept(inbox[0].id);
  assert.equal(joined.fingerprint, B);
  assert.deepEqual(await f.bob.requests(), []);
});

test('(b) with a directory that has no retract, disband still succeeds and a refused stale invitation is removed with a clear message', async t => {
  const f = await hosting(t, { retract: false });
  const A = await f.createGroup();
  await f.alice.send('bob', { fingerprint: A, serverId: f.serverId });
  const [stale] = await f.bob.requests();
  assert.deepEqual(await f.alice.disbandGroup(f.serverId, A), { disbanded: true, serverId: f.serverId, fingerprint: A },
    '“Unsupported account operation” never blocks the disband');
  assert.deepEqual((await f.bob.requests()).map(r => r.id), [stale.id], 'an older directory keeps the closed group’s invitation');
  await sleep(1100); // the replacement invitation is issued in a later second, as in the reported case (hours later)
  const B = await f.createGroup();
  await f.alice.send('bob', { fingerprint: B, serverId: f.serverId });
  const inbox = await f.bob.requests();
  assert.equal(inbox.length, 2);
  assert.notEqual(inbox[0].id, stale.id, 'newest invitation first');
  assert.equal(inbox[0].group, inbox[1].group, 'both invitations carry the same group name');
  await assert.rejects(f.bob.accept(stale.id), { message: 'That invitation was for a group @alice has since closed, so it was removed. Accept the newer invitation from @alice.' });
  assert.deepEqual((await f.bob.requests()).map(r => r.id), [inbox[0].id], 'only the refused invitation was removed');
  const state = await f.b.getState();
  assert.deepEqual(state.pendingGroups, [], 'a refusal enrolls nothing');
  const joined = await f.bob.accept(inbox[0].id);
  assert.equal(joined.fingerprint, B);
  assert.deepEqual(await f.bob.requests(), []);
});

test('(b) a refused invitation with nothing newer from that friend asks for a new invitation', async t => {
  const f = await hosting(t, { retract: false });
  const A = await f.createGroup();
  await f.alice.send('bob', { fingerprint: A, serverId: f.serverId });
  const [stale] = await f.bob.requests();
  await f.alice.disbandGroup(f.serverId, A);
  await assert.rejects(f.bob.accept(stale.id), { message: 'That invitation was for a group @alice has since closed, so it was removed. Ask @alice to send a new invitation.' });
  assert.deepEqual(await f.bob.requests(), []);
});

test('a refused invitation that cannot be removed keeps the original guidance and stays in the inbox', async t => {
  const f = await hosting(t, { retract: false });
  const A = await f.createGroup();
  await f.alice.send('bob', { fingerprint: A, serverId: f.serverId });
  const [stale] = await f.bob.requests();
  await f.alice.disbandGroup(f.serverId, A);
  const call = f.bob.client.call.bind(f.bob.client);
  f.bob.client.call = async (op, payload) => { if (op === 'dismiss') throw Object.assign(new Error('fixture refused'), { code: 'ECONNREFUSED' }); return call(op, payload); };
  await assert.rejects(f.bob.accept(stale.id), /refused this invitation/);
  f.bob.client.call = call;
  assert.deepEqual((await f.bob.requests()).map(r => r.id), [stale.id]);
});

test('a disband completes when the directory is not configured, never answers the withdrawal, or cannot be reached', async t => {
  const f = await hosting(t);
  const unconfigured = new AccountIntegration(path.join(f.root, 'a'), f.ai, vault, f.a);
  const first = await f.createGroup();
  assert.deepEqual(await unconfigured.disbandGroup(f.serverId, first), { disbanded: true, serverId: f.serverId, fingerprint: first });
  const second = await f.createGroup();
  const perform = f.directory.perform;
  f.directory.perform = async (op, ...rest) => op === 'retract' ? new Promise(() => {}) : perform(op, ...rest);
  f.alice.retractWaitMs = 250;
  const started = Date.now();
  assert.deepEqual(await f.alice.disbandGroup(f.serverId, second), { disbanded: true, serverId: f.serverId, fingerprint: second });
  assert.ok(Date.now() - started < 4000, 'a withdrawal that never answers does not hold the disband');
  f.directory.perform = perform;
  const third = await f.createGroup();
  await f.directory.close();
  assert.deepEqual(await f.alice.disbandGroup(f.serverId, third), { disbanded: true, serverId: f.serverId, fingerprint: third });
});

test('invitation previews say when each one was sent, from the relay’s fixed username-invitation lifetime', async t => {
  const f = await hosting(t);
  const A = await f.createGroup();
  const before = Date.now();
  await f.alice.send('bob', { fingerprint: A, serverId: f.serverId });
  const after = Date.now();
  const [request] = await f.bob.requests();
  assert.equal(typeof request.sentAt, 'number');
  assert.ok(request.sentAt >= before - 1000 && request.sentAt <= after, JSON.stringify({ before, after, sentAt: request.sentAt }));
  assert.equal('code' in request, false);
});

test('app start withdraws invitations for every group disbanded on this PC, once, and skips what is already withdrawn', async t => {
  const f = await hosting(t, { retract: false });
  const A = await f.createGroup();
  await f.alice.send('bob', { fingerprint: A, serverId: f.serverId });
  await f.alice.disbandGroup(f.serverId, A); // older directory: nothing withdrawn
  await sleep(1100);
  const B = await f.createGroup();
  await f.alice.send('bob', { fingerprint: B, serverId: f.serverId });
  await f.alice.disbandGroup(f.serverId, B);
  await sleep(1100);
  const C = await f.createGroup();
  await f.alice.send('bob', { fingerprint: C, serverId: f.serverId });
  assert.equal((await f.bob.requests()).length, 3);
  // The directory is updated; the owner's app starts again and finds both closed groups on disk (including the
  // nested replacement generation) without loading or creating any identity key.
  f.older.retract = false;
  const helpers = new GroupHelpers(f.baseRoot, { loadIdentity: () => { throw new Error('the sweep must not load identities'); }, role: () => ({}) });
  const closed = await helpers.disbandedGroupFingerprints();
  assert.deepEqual(new Set(closed), new Set([A, B]));
  const calls = [];
  const call = f.alice.client.call.bind(f.alice.client);
  f.alice.client.call = async (op, payload) => { calls.push(op); return call(op, payload); };
  const result = await f.alice.retractClosedGroups(closed);
  assert.deepEqual(new Set(result.map(r => r.fingerprint)), new Set([A, B]));
  assert.ok(result.every(r => r.retracted === 1), JSON.stringify(result));
  const inbox = await f.bob.requests();
  assert.equal(inbox.length, 1);
  assert.equal((await f.bob.accept(inbox[0].id)).fingerprint, C);
  calls.length = 0;
  await f.alice.retractClosedGroups(closed);
  assert.deepEqual(calls, [], 'a group already withdrawn in this run is not withdrawn again');
});

test('the closed-group sweep stops at an older directory and never throws', async t => {
  const f = await hosting(t, { retract: false });
  const calls = [];
  const call = f.alice.client.call.bind(f.alice.client);
  f.alice.client.call = async (op, payload) => { calls.push(op); return call(op, payload); };
  const result = await f.alice.retractClosedGroups(['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)]);
  assert.deepEqual(calls, ['retract'], 'one “Unsupported account operation” ends the sweep');
  assert.equal(result.length, 3);
  assert.ok(result.every(r => r.retracted === null));
  assert.deepEqual(await f.alice.retractClosedGroups(['not-a-fingerprint']), []);
  const signedOut = new AccountIntegration(path.join(f.root, 'nobody'), f.ai, vault, f.a, f.endpoint);
  assert.deepEqual(await signedOut.retractClosedGroups(['a'.repeat(64)]), []);
});

test('the app-start sweep remembers withdrawn groups across restarts, so groups past the per-sweep cap are reached and none is withdrawn twice', async t => {
  const f = await hosting(t);
  // 25 closed groups on this PC: more than one sweep withdraws (20, the directory allows 30 withdrawals a minute).
  const closed = Array.from({ length: 25 }, (_, index) => index.toString(16).padStart(2, '0').repeat(32));
  const restart = () => {
    const app = new AccountIntegration(path.join(f.root, 'a'), f.ai, vault, f.a, f.endpoint);
    const calls = [];
    const call = app.client.call.bind(app.client);
    app.client.call = async (op, payload) => { if (op === 'retract') calls.push(payload.relayFingerprint); return call(op, payload); };
    return { app, calls };
  };
  const first = restart();
  const firstResult = await first.app.retractClosedGroups(closed);
  assert.equal(first.calls.length, 20, 'one sweep is capped');
  assert.ok(firstResult.every(r => r.retracted === 0), JSON.stringify(firstResult));
  const second = restart();
  await second.app.retractClosedGroups(closed);
  assert.deepEqual(second.calls, closed.filter(fp => !first.calls.includes(fp)), 'the next start withdraws only the groups not yet withdrawn');
  const third = restart();
  assert.deepEqual(await third.app.retractClosedGroups(closed), []);
  assert.deepEqual(third.calls, [], 'every closed group was withdrawn once; later starts send nothing');
});

test('a verified disband still withdraws its invitations when deleting the group’s saved playit credential fails afterwards', async t => {
  const f = await hosting(t);
  const A = await f.createGroup();
  await f.alice.send('bob', { fingerprint: A, serverId: f.serverId });
  // TEST-ONLY seam: local cleanup after the relay confirmed the disband fails (a locked file on Windows).
  f.a.purgeGroupAddress = async () => { throw Object.assign(new Error('EBUSY: resource busy or locked (fixture)'), { code: 'EBUSY' }); };
  assert.deepEqual(await f.alice.disbandGroup(f.serverId, A), { disbanded: true, serverId: f.serverId, fingerprint: A });
  assert.deepEqual(await f.bob.requests(), [], 'the closed group’s invitation was still withdrawn');
});
