import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { createIdentity, connectPeer, writeFrame, readFrame } from '../dist/src/core/peer-transport.js';
import { AccountService, AccountClient } from '../dist/src/core/accounts.js';
import { AccountIntegration } from '../dist/src/core/account-integration.js';
import { encodeInvite } from '../dist/src/core/invites.js';
import { validateCall } from '../dist/src/core/ipc-policy.js';
import { validateProfilePhoto, PROFILE_COLORS, MAX_PROFILE_PHOTO_BYTES } from '../dist/src/core/account-profile.js';

// Profile look (colour, bio, photo) lives on the account directory so friends and group members can see it.
// Privacy rule under test: a profile is readable by its owner, their friends, the recipient of a pending friend
// request from them, either side of a pending hosting invitation, and accounts linked to the same hosting group
// through an invitation. Everyone else gets nothing (not even whether a photo exists).
const password = 'fixture-only-password';
function chunk(type, data) {
  const head = Buffer.alloc(4); head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([head, body, crc]);
}
export function png(w, h, { noise = false } = {}) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = noise ? randomBytes((w * 4 + 1) * h) : Buffer.alloc((w * 4 + 1) * h, 0x40);
  for (let y = 0; y < h; y++) raw[y * (w * 4 + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: noise ? 0 : 9 })), chunk('IEND', Buffer.alloc(0))]);
}
function webpLossless(w, h) {
  const bits = ((w - 1) | ((h - 1) << 14)) >>> 0;
  const data = Buffer.concat([Buffer.from([0x2f]), Buffer.from([bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, (bits >>> 24) & 255]), Buffer.alloc(11, 0)]);
  const vp8l = Buffer.concat([Buffer.from('VP8L'), Buffer.from(new Uint32Array([data.length]).buffer), data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
  const size = Buffer.alloc(4); size.writeUInt32LE(4 + vp8l.length);
  return Buffer.concat([Buffer.from('RIFF'), size, Buffer.from('WEBP'), vp8l]);
}

async function fixture(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'profile-look-'));
  const identities = await Promise.all(Array.from({ length: 5 }, () => createIdentity()));
  let service = new AccountService(path.join(root, 'directory'), identities[0]); await service.listen({ host: '127.0.0.1' });
  const endpoint = () => ({ ...service.endpoint, fingerprint: identities[0].fingerprint });
  const users = {};
  for (const [n, username] of ['alice', 'bob', 'carol', 'dave'].entries()) {
    const client = new AccountClient(identities[n + 1], endpoint());
    const { token } = await client.call('register', { username, password });
    users[username] = { client, token, identity: identities[n + 1] };
  }
  const db = new DatabaseSync(path.join(root, 'directory', 'accounts.sqlite'));
  t.after(async () => { db.close(); await service.close(); await rm(root, { recursive: true, force: true }); });
  return { root, identities, users, db, endpoint, get service() { return service; },
    async restart() { await service.close(); service = new AccountService(path.join(root, 'directory'), identities[0]); await service.listen({ host: '127.0.0.1' }); for (const u of Object.values(users)) u.client = new AccountClient(u.identity, endpoint()); } };
}
const call = (u, op, p = {}) => u.client.call(op, { token: u.token, ...p });
async function befriend(a, b, bName) { const { id } = await call(a, 'friend-send', { username: bName }); await call(b, 'friend-accept', { id }); }
const groupInvite = (f, relay, host = '127.0.0.1') => encodeInvite({ relayFingerprint: relay, host, port: 4567, token: randomBytes(16), expiresAt: Math.floor(Date.now() / 1000) + 3600, relayName: 'Fixture group' });
const upload = (u, bytes) => u.client.call('profile-photo-set', { token: u.token, size: bytes.length }, bytes);

test('the directory announces profile support without a session; capabilities are an explicit protocol version', async t => {
  const f = await fixture(t);
  const anonymous = new AccountClient(f.identities[4], f.endpoint());
  assert.deepEqual(await anonymous.call('capabilities', {}), { protocol: 2, features: ['profiles', 'presence'] });
  await assert.rejects(anonymous.call('capabilities', { token: 'x' }), /Invalid account request/);
});

test('profile colour and bio are validated, owned by the session and readable back', async t => {
  const f = await fixture(t), { alice } = f.users;
  assert.ok(PROFILE_COLORS.length >= 6);
  const saved = await call(alice, 'profile-set', { color: 'ocean', bio: '  Building a castle  ' });
  assert.deepEqual(saved, { username: 'alice', color: 'ocean', bio: 'Building a castle', photo: null });
  const { profiles } = await call(alice, 'profile-get', { usernames: ['alice'] });
  assert.deepEqual(profiles, [{ username: 'alice', color: 'ocean', bio: 'Building a castle', photo: null }]);
  for (const [p, rx] of [
    [{ color: '#ff0000', bio: '' }, /colour/i],
    [{ color: 'ocean', bio: 'x'.repeat(81) }, /80 characters/],
    [{ color: 'ocean', bio: 'line\nbreak' }, /plain text/],
    [{ color: 'ocean', bio: 'spoof\u202Eevil' }, /plain text/],
    [{ color: 'ocean', bio: 5 }, /plain text/],
  ]) await assert.rejects(call(alice, 'profile-set', p), rx);
  // Nobody can name the account they write: the only target is the session's own account.
  await assert.rejects(call(alice, 'profile-set', { color: 'ocean', bio: '', username: 'bob' }), /Invalid account request/);
  // A token works only from the device it was issued to (stolen token from another PC).
  await assert.rejects(f.users.bob.client.call('profile-set', { token: alice.token, color: 'berry', bio: 'hacked' }), /Sign in again/);
  await assert.rejects(f.users.bob.client.call('profile-set', { color: 'berry', bio: 'x' }), /Sign in again/);
  assert.equal((await call(alice, 'profile-get', { usernames: ['alice'] })).profiles[0].color, 'ocean');
});

test('photo upload: validated by magic bytes, dimensions and size; stored by content hash; removable', async t => {
  const f = await fixture(t), { alice } = f.users;
  const good = png(128, 128);
  assert.deepEqual(validateProfilePhoto(good), { type: 'png', width: 128, height: 128 });
  const { photo } = await upload(alice, good);
  assert.match(photo, /^[a-f0-9]{64}$/);
  const read = await call(alice, 'profile-photo', { username: 'alice' });
  assert.deepEqual(Object.keys(read).sort(), ['data', 'photo', 'username']);
  assert.equal(read.photo, photo); assert.deepEqual(Buffer.from(read.data, 'base64'), good);
  assert.equal((await call(alice, 'profile-get', { usernames: ['alice'] })).profiles[0].photo, photo);
  // A lossless WebP of the right size is accepted too.
  assert.match((await upload(alice, webpLossless(256, 256))).photo, /^[a-f0-9]{64}$/);
  const jpegHeader = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(500)]);
  const pngWithJpegName = Buffer.concat([Buffer.from('GIF89a'), good.subarray(6)]);
  const corrupt = Buffer.from(good); corrupt[corrupt.length - 20] ^= 0xff;
  for (const [bytes, rx] of [
    [jpegHeader, /PNG or WebP/],
    [pngWithJpegName, /PNG or WebP/],
    [corrupt, /PNG or WebP/],
    [Buffer.concat([good, Buffer.from('trailing')]), /PNG or WebP/],
    [png(512, 512), /256 × 256/],
    [png(300, 300), /256 × 256/],
    [png(200, 100), /square/],
    [webpLossless(1024, 1024), /256 × 256/],
    [png(256, 256, { noise: true }), /128 KB/],
  ]) await assert.rejects(upload(alice, bytes), rx);
  assert.ok(png(256, 256, { noise: true }).length > MAX_PROFILE_PHOTO_BYTES);
  // The declared size must match what arrives: nothing is trusted from the client's description.
  await assert.rejects(alice.client.call('profile-photo-set', { token: alice.token, size: good.length + 1 }, good), /PNG or WebP|size/i);
  assert.deepEqual(await call(alice, 'profile-photo-remove'), { photo: null });
  assert.equal((await call(alice, 'profile-get', { usernames: ['alice'] })).profiles[0].photo, null);
  await assert.rejects(call(alice, 'profile-photo', { username: 'alice' }), /Profile photo not found/);
});

test('an unauthenticated upload is refused before any photo bytes are accepted', async t => {
  const f = await fixture(t);
  const socket = await connectPeer(f.identities[4], f.identities[0].fingerprint, '127.0.0.1', f.service.endpoint.port);
  try {
    await writeFrame(socket, { type: 'account', version: 1, op: 'profile-photo-set', payload: { token: 'a'.repeat(64), size: 1000 } });
    const reply = await readFrame(socket, 262144, 5000);
    assert.deepEqual(reply, { type: 'account-error', message: 'Sign in again' });
  } finally { socket.destroy(); }
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM profiles').get().n, 0);
});

test('friends see each other; strangers see nothing; a friend request shows the sender to its recipient only', async t => {
  const f = await fixture(t), { alice, bob, carol, dave } = f.users;
  await call(alice, 'profile-set', { color: 'berry', bio: 'Hi' }); await upload(alice, png(64, 64));
  await call(bob, 'profile-set', { color: 'teal', bio: 'Bob here' });
  await befriend(alice, bob, 'bob');
  const seen = (await call(bob, 'profile-get', { usernames: ['alice', 'carol', 'nobody_here'] })).profiles;
  assert.deepEqual(seen.map(p => p.username), ['alice']);
  assert.equal(seen[0].color, 'berry');
  assert.equal((await call(bob, 'profile-photo', { username: 'alice' })).photo, seen[0].photo);
  // Carol is a stranger: nothing at all, and the photo cannot be fetched either.
  assert.deepEqual((await call(carol, 'profile-get', { usernames: ['alice', 'bob'] })).profiles, []);
  await assert.rejects(call(carol, 'profile-photo', { username: 'alice' }), /Profile photo not found/);
  // Dave asks Alice to be friends: Alice may see who is asking, Dave still cannot see Alice.
  await call(dave, 'profile-set', { color: 'gold', bio: 'Dave' });
  await call(dave, 'friend-send', { username: 'alice' });
  assert.deepEqual((await call(alice, 'profile-get', { usernames: ['dave'] })).profiles.map(p => p.username), ['dave']);
  assert.deepEqual((await call(dave, 'profile-get', { usernames: ['alice'] })).profiles, []);
  // Removing the friendship ends visibility.
  await call(alice, 'friend-remove', { username: 'bob' });
  assert.deepEqual((await call(bob, 'profile-get', { usernames: ['alice'] })).profiles, []);
  await assert.rejects(call(bob, 'profile-get', { usernames: Array.from({ length: 101 }, (_, i) => 'user_' + i) }), /Invalid account request/);
});

test('members invited to the same hosting group see each other even when they are not friends', async t => {
  const f = await fixture(t), { alice, bob, carol, dave } = f.users;
  await befriend(alice, bob, 'bob'); await befriend(alice, carol, 'carol');
  for (const u of [bob, carol, dave]) await call(u, 'profile-set', { color: 'violet', bio: '' });
  const relay = 'b'.repeat(64);
  await call(alice, 'send', { username: 'bob', fingerprint: bob.identity.fingerprint, code: groupInvite(f, relay) });
  await call(alice, 'send', { username: 'carol', fingerprint: carol.identity.fingerprint, code: groupInvite(f, relay) });
  assert.deepEqual((await call(bob, 'profile-get', { usernames: ['carol', 'dave'] })).profiles.map(p => p.username), ['carol']);
  assert.deepEqual((await call(carol, 'profile-get', { usernames: ['bob'] })).profiles.map(p => p.username), ['bob']);
  // The link outlives the accepted (dismissed) invitation: group members keep seeing each other.
  const [inv] = (await call(bob, 'inbox')).requests; await call(bob, 'dismiss', { id: inv.id });
  assert.deepEqual((await call(bob, 'profile-get', { usernames: ['carol'] })).profiles.map(p => p.username), ['carol']);
});

test('a rename carries the profile and photo; old-app replies keep exactly their previous shapes', async t => {
  const f = await fixture(t), { alice, bob } = f.users;
  await befriend(alice, bob, 'bob');
  await call(alice, 'profile-set', { color: 'ember', bio: 'Renamed soon' }); const { photo } = await upload(alice, png(32, 32));
  await call(alice, 'update-profile', { username: 'alice_two', currentPassword: password });
  const [p] = (await call(bob, 'profile-get', { usernames: ['alice_two'] })).profiles;
  assert.deepEqual(p, { username: 'alice_two', color: 'ember', bio: 'Renamed soon', photo });
  // 0.8.x apps validate these with exact key lists: profile data must never leak into them.
  assert.deepEqual(Object.keys(await call(bob, 'me')), ['username']);
  assert.deepEqual((await call(bob, 'friend-list')).friends.map(r => Object.keys(r).sort().join(',')), ['since,username']);
  assert.deepEqual(Object.keys(await call(bob, 'friend-inbox')).sort(), ['requests', 'sent']);
  assert.deepEqual(Object.keys(await call(bob, 'inbox')), ['requests']);
});

test('a directory database from before profiles gains the new tables on restart and keeps every existing row', async t => {
  const f = await fixture(t), { alice, bob } = f.users;
  await befriend(alice, bob, 'bob');
  const tables = ['accounts', 'sessions', 'account_friends'];
  const before = tables.map(table => f.db.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all());
  f.db.exec('DROP TABLE profiles; DROP TABLE group_links;');
  await f.restart();
  assert.deepEqual(tables.map(table => f.db.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all()), before);
  assert.deepEqual((await call(bob, 'profile-get', { usernames: ['alice'] })).profiles, [{ username: 'alice', color: null, bio: '', photo: null }]);
});

// ---- The app side ----------------------------------------------------------------------------------------------
const vault = { encrypt: v => Buffer.from(v), decrypt: v => v.toString() };
const noApp = new Proxy({}, { get() { return () => { throw new Error('Profiles must not call the hosting application'); }; } });
async function apps(t) {
  const f = await fixture(t);
  // Friends first: signing the integration in on the same PC replaces the fixture's own session token.
  await befriend(f.users.alice, f.users.bob, 'bob');
  const make = async (n, username) => { const a = new AccountIntegration(path.join(f.root, 'app-' + username), f.identities[n + 1], vault, noApp, f.endpoint()); await a.authenticate('login', { username, password }); return a; };
  return { f, alice: await make(0, 'alice'), bob: await make(1, 'bob') };
}

test('the app saves its look and photo, and friends get validated photos as data URLs with caching', async t => {
  const { f, alice, bob } = await apps(t);
  const own = await alice.saveProfileLook({ color: 'moss', bio: 'Hello friends' });
  assert.deepEqual(own, { supported: true, profile: { username: 'alice', color: 'moss', bio: 'Hello friends', photo: null } });
  const set = await alice.setProfilePhoto(png(96, 96).toString('base64'));
  assert.match(set.profile.photo, /^data:image\/png;base64,/);
  const perform = f.service.perform.bind(f.service); let photoReads = 0;
  f.service.perform = (op, ...args) => { if (op === 'profile-photo') photoReads++; return perform(op, ...args); };
  const first = await bob.profiles(['alice', 'carol', 'Not A Name!']);
  assert.equal(first.supported, true);
  assert.deepEqual(first.profiles.map(p => p.username), ['alice']);
  assert.equal(first.profiles[0].photo, set.profile.photo);
  await bob.profiles(['alice']);
  assert.equal(photoReads, 1, 'an unchanged photo is fetched once and then served from the cache');
  // A directory that answers with bytes that are not a valid avatar gets no image shown, only the colour.
  f.service.perform = async (op, ...args) => { const r = await perform(op, ...args); if (op === 'profile-photo') return { ...r, data: Buffer.from('<svg onload=alert(1)>').toString('base64') }; return r; };
  await alice.setProfilePhoto(png(64, 64).toString('base64'));
  const bad = await bob.profiles(['alice'], { fresh: true });
  assert.equal(bad.profiles[0].photo, null);
  assert.equal(bad.profiles[0].color, 'moss');
  assert.deepEqual((await alice.setProfilePhoto(null)).profile.photo, null);
  await assert.rejects(alice.setProfilePhoto(Buffer.from('not an image').toString('base64')), /PNG or WebP/);
});

test('a viewer with more than 64 photo-owning friends gets every photo, fetched a few at a time and once per photo', async t => {
  const f = await fixture(t), { alice } = f.users;
  // Setup only: the per-account write limit would slow 70 registrations and uploads; the reads under test keep it.
  const limit = f.service.limit; f.service.limit = () => {};
  const names = [];
  for (let i = 0; i < 70; i++) {
    const client = new AccountClient(await createIdentity(), f.endpoint()), username = 'friend_' + i;
    const { token } = await client.call('register', { username, password });
    const { id } = await call(alice, 'friend-send', { username });
    await client.call('friend-accept', { token, id });
    // Friends 60-69 share one picture: the same photo is fetched only once even when asked for together.
    const bytes = i >= 60 ? png(20, 20) : png(24 + i, 24 + i);
    await client.call('profile-photo-set', { token, size: bytes.length }, bytes);
    names.push(username);
  }
  f.service.limit = limit;
  const viewer = new AccountIntegration(path.join(f.root, 'app-alice'), f.identities[1], vault, noApp, f.endpoint());
  await viewer.authenticate('login', { username: 'alice', password });
  const perform = f.service.perform.bind(f.service); let inFlight = 0, most = 0, reads = 0;
  f.service.perform = async (op, ...args) => {
    if (op !== 'profile-photo') return perform(op, ...args);
    reads++; most = Math.max(most, ++inFlight);
    try { await new Promise(r => setTimeout(r, 5)); return await perform(op, ...args); } finally { inFlight--; }
  };
  const { profiles } = await viewer.profiles(names);
  assert.equal(profiles.length, 70);
  assert.equal(profiles.filter(p => p.photo?.startsWith('data:image/png;base64,')).length, 70, 'every friend shows their photo');
  assert.ok(most <= 4, `at most 4 photo downloads at once (saw ${most})`);
  assert.equal(reads, 61, `each distinct photo is downloaded once (saw ${reads})`);
});

test('new app + older directory: profile features report unsupported plainly; sign-in and friends keep working', async t => {
  const { f, alice } = await apps(t);
  // Simulate a 0.8.x directory exactly: it has no capabilities op, so a token-less request gets "Sign in again"
  // and any unknown signed-in op gets "Unsupported account operation".
  const perform = f.service.perform.bind(f.service);
  f.service.perform = (op, p, ...args) => {
    if (op === 'capabilities') throw new Error('Sign in again');
    if (op.startsWith('profile-')) throw new Error('Unsupported account operation');
    return perform(op, p, ...args);
  };
  const view = await alice.profiles(['bob']);
  assert.deepEqual(view, { supported: false, profiles: [] });
  await assert.rejects(alice.saveProfileLook({ color: 'moss', bio: '' }), /account directory has not been updated/i);
  assert.equal((await alice.status()).signedIn, true);
  assert.deepEqual((await alice.socialFriends()).map(r => r.username), ['bob']);
});

test('profile IPC calls are checked before they reach the account code', () => {
  const ctx = { senderId: 1, expectedSenderId: 1, isMainFrame: true }, v = (m, p) => validateCall(m, p, 'file:///app', 'file:///app', ctx);
  assert.deepEqual(v('accountProfiles', { usernames: ['Alice', 'bob'] }), { usernames: ['alice', 'bob'], fresh: false });
  assert.deepEqual(v('accountProfiles', { usernames: ['alice'], fresh: true }), { usernames: ['alice'], fresh: true });
  assert.deepEqual(v('accountProfileSave', { color: 'ocean', bio: ' Hi ' }), { color: 'ocean', bio: 'Hi' });
  assert.deepEqual(v('accountProfileSave', { color: null, bio: '' }), { color: null, bio: '' });
  assert.deepEqual(v('accountProfilePhoto', { data: null }), { data: null });
  const b64 = png(32, 32).toString('base64');
  assert.deepEqual(v('accountProfilePhoto', { data: b64 }), { data: b64 });
  for (const [m, p] of [
    ['accountProfiles', { usernames: Array(101).fill('alice') }], ['accountProfiles', { usernames: [] }], ['accountProfiles', { usernames: ['no spaces'] }],
    ['accountProfiles', { usernames: ['alice'], extra: 1 }], ['accountProfiles', { usernames: ['alice'], fresh: 'yes' }],
    ['accountProfileSave', { color: 'red', bio: '' }], ['accountProfileSave', { color: 'ocean', bio: 'a\nb' }], ['accountProfileSave', { color: 'ocean' }],
    ['accountProfilePhoto', { data: 'not base64!' }], ['accountProfilePhoto', { data: 'A'.repeat(200000) }], ['accountProfilePhoto', {}],
  ]) assert.throws(() => v(m, p), undefined, m + ' ' + JSON.stringify(p).slice(0, 60));
});
