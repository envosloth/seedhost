import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { loadIdentity } from '../dist/src/core/identity-store.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';
import net from 'node:net';
import { existsSync } from 'node:fs';
import { MOVE_CONFIRM_MS } from '../dist/src/core/relay.js';
import { relayAlwaysOnStatus, relayKeepOnlineRequest, relayKeepOnlineApprove, receiveGroupHome, finishHomeMove, readPendingHome } from '../dist/src/core/keep-online.js';

// "Keep this group online" on a member's PC moves the group's authority there (docs/always-on.md): the same group
// identity, members, ledger and stored world, so nobody re-joins and the world is never forked or lost.
// Synthetic server processes only (NOT Java, NOT Minecraft); pinned loopback TLS relays and ledgers are real.
const fakeServer = path.resolve('tools/fake-java-server.mjs');
const healthy = { executable: process.execPath, args: [fakeServer, '--lifetime-ms=30000'] };
// A test stand-in for the OS key store (DPAPI / Secret Service): reversible, never plain text on disk.
const vault = { encrypt: v => Buffer.from([...Buffer.from(v)].map(b => b ^ 0x5a)), decrypt: v => Buffer.from([...v].map(b => b ^ 0x5a)).toString() };

async function fixture(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'keep-online-move-'));
  const relayIdentity = await loadIdentity(path.join(root, 'old-home'), vault);
  const relay = new RelayNode(path.join(root, 'old-home'), relayIdentity, { log() {}, name: 'Friends' });
  const apps = [];
  const make = async (name) => { const app = new SeedHostApplication(path.join(root, name), await createIdentity(), { resolveGroupLaunchProfile: async () => healthy, groupHandbackCheckMs: 0 }); apps.push(app); await app.open(); return app; };
  const owner = await make('owner'), mini = await make('mini'), friend = await make('friend');
  const relays = [relay];
  t.after(async () => {
    for (const app of apps) await app.close().catch(() => {});
    for (const node of relays) await node.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  await relay.open(); await relay.listen();
  await relay.trust('Angel', owner.identity.fingerprint); await relay.setOwner(owner.identity.fingerprint);
  await owner.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), 'the owner built a castle');
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'server-port=0\n');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  await mini.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Mini PC' });
  await friend.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'pugsy' });
  await owner.parkAtRelay(); await relay.settled();
  const peer = { fingerprint: relay.identity.fingerprint, ...relay.endpoint };
  return { root, relay, relays, owner, mini, friend, peer };
}

/** Start serving a received group folder the way the app does, and route every member there (the directory's job). */
async function serve(f, groupRoot) {
  const node = new RelayNode(groupRoot, await loadIdentity(groupRoot, vault), { log() {}, name: 'Friends' });
  f.relays.push(node);
  // Members find the group by its identity (the account directory's job in the app); here, at the same loopback port.
  await node.open(); await node.listen({ port: f.peer.port });
  return node;
}

test('the mini PC keeps the group online: owner allows, the group moves, members carry on with the same world', async (t) => {
  const f = await fixture(t);
  await relayKeepOnlineRequest(f.mini.identity, f.peer, 'address');
  await assert.rejects(receiveGroupHome(f.mini.identity, f.peer, path.join(f.root, 'mini-home'), vault), /hasn’t allowed/);
  await relayKeepOnlineApprove(f.owner.identity, f.peer, f.mini.identity.fingerprint, true);
  let movedAway = 0; f.relay.onMovedAway = () => { movedAway++; };
  const received = await receiveGroupHome(f.mini.identity, f.peer, path.join(f.root, 'mini-home'), vault);
  assert.equal(received.fingerprint, f.relay.identity.fingerprint, 'the same group identity moved');
  assert.equal((await readPendingHome(received.root)).committed, true);
  const stored = JSON.parse(await readFile(path.join(received.root, 'identity.json'), 'utf8'));
  assert.equal(typeof stored.encryptedKey, 'string');
  assert.doesNotMatch(await readFile(path.join(received.root, 'identity.json'), 'utf8'), /PRIVATE KEY/, 'the key is never stored in plain text');
  assert.equal(await finishHomeMove(f.mini.identity, received.root), 'serving');
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(movedAway, 1, 'the old PC was told to stop serving the group');
  assert.equal(f.relay.movedAway, true);
  // The old PC refuses everything for good, naming where the group went.
  await assert.rejects(relayAlwaysOnStatus(f.friend.identity, f.peer), /now runs on Mini PC’s PC/);
  await f.relay.close();
  const home = await serve(f, received.root);
  const view = await relayAlwaysOnStatus(f.friend.identity, { ...f.peer, ...home.endpoint });
  assert.deepEqual({ mode: view.alwaysOn.mode, by: view.alwaysOn.deviceName }, { mode: 'address', by: 'Mini PC' });
  // The friend starts with the owner's PC switched off and gets the owner's latest world, then hands it back.
  await f.owner.close();
  await f.friend.startGroup(f.peer.fingerprint, true);
  const dir = (await f.friend.getState()).server.serverDir;
  assert.equal(await readFile(path.join(dir, 'world.bin'), 'utf8'), 'the owner built a castle');
  await writeFile(path.join(dir, 'world.bin'), 'pugsy added a moat');
  await f.friend.stopServer(); await home.settled();
  assert.equal((await home.custody()).state, 'owned', 'the world rests on the mini PC again');
});

test('a move that never commits changes nothing: the group stays on the old PC, the copy is discarded', async (t) => {
  const f = await fixture(t);
  await relayKeepOnlineRequest(f.mini.identity, f.peer, 'address');
  await relayKeepOnlineApprove(f.owner.identity, f.peer, f.mini.identity.fingerprint, true);
  // The old PC dies mid-copy: simulated by closing it while the snapshot streams.
  const target = path.join(f.root, 'mini-home');
  const moving = receiveGroupHome(f.mini.identity, f.peer, target, vault);
  await assert.rejects(Promise.all([moving, (async () => { await new Promise(r => setTimeout(r, 5)); await f.relay.close(); })()]));
  await assert.rejects(access(target), 'no half-received group is left behind');
  // It reopens: the cancelled move left no trace and members work as before.
  await f.relay.open(); await f.relay.listen({ port: f.peer.port });
  const peer = f.peer;
  assert.equal(f.relay.movedAway, false);
  assert.equal((await relayAlwaysOnStatus(f.friend.identity, peer)).moving, false);
  await f.friend.startGroup(f.peer.fingerprint, true);
  await f.friend.stopServer(); await f.relay.settled();
});

test('a move request still in flight when the old PC closes never starts a move after it reopens', async (t) => {
  // Regression (Windows CI): the request was read before close(), but its handler reached the move only after the
  // relay had reopened. The orphaned handler marked the group as moving, so members were refused for a moment.
  const f = await fixture(t);
  await relayKeepOnlineRequest(f.mini.identity, f.peer, 'address');
  await relayKeepOnlineApprove(f.owner.identity, f.peer, f.mini.identity.fingerprint, true);
  let reached, release, handled;
  const atTouch = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const touch = f.relay.touchDevice.bind(f.relay);
  let armed = true;
  f.relay.touchDevice = async (source) => {
    if (armed && source === f.mini.identity.fingerprint) { armed = false; reached(); await gate; }
    return touch(source);
  };
  const handle = f.relay.handle.bind(f.relay);
  f.relay.handle = (socket, source) => { const run = handle(socket, source); if (source === f.mini.identity.fingerprint && !handled) handled = run; return run; };
  // If the orphaned handler does reach the copy, hold it there while a member asks for the group's status.
  let copying, letCopy;
  const atCopy = new Promise(resolve => { copying = resolve; });
  const copyGate = new Promise(resolve => { letCopy = resolve; });
  const ledger = f.relay.ledger.bind(f.relay);
  f.relay.ledger = () => {
    const opened = ledger(), copyTo = opened.copyTo.bind(opened);
    opened.copyTo = async (...args) => { copying(); await copyGate; return copyTo(...args); };
    return opened;
  };
  const moving = receiveGroupHome(f.mini.identity, f.peer, path.join(f.root, 'mini-home'), vault).then(() => null, error => error);
  await atTouch;
  await f.relay.close();
  assert.ok(await moving instanceof Error, 'the closed relay sent no group');
  await f.relay.open(); await f.relay.listen({ port: f.peer.port });
  release();
  const finished = Promise.resolve(handled).then(() => 'done');
  if (await Promise.race([finished, atCopy.then(() => 'copying')]) === 'copying') {
    const view = await relayAlwaysOnStatus(f.friend.identity, f.peer).catch(error => error);
    letCopy();
    await finished;
    assert.fail(`a closed connection started a move after the relay reopened (${view instanceof Error ? view.message : 'moving=' + view.moving})`);
  }
  letCopy();
  assert.equal((await relayAlwaysOnStatus(f.friend.identity, f.peer)).moving, false);
  assert.equal(f.relay.movedAway, false);
});

test('the move waits while someone hosts', async (t) => {
  const f = await fixture(t);
  await relayKeepOnlineRequest(f.mini.identity, f.peer, 'server');
  await relayKeepOnlineApprove(f.owner.identity, f.peer, f.mini.identity.fingerprint, true);
  await f.friend.startGroup(f.peer.fingerprint, true);
  await assert.rejects(receiveGroupHome(f.mini.identity, f.peer, path.join(f.root, 'mini-home'), vault), /hosting|with pugsy/);
  await f.friend.stopServer(); await f.relay.settled();
  const received = await receiveGroupHome(f.mini.identity, f.peer, path.join(f.root, 'mini-home'), vault);
  assert.equal(await finishHomeMove(f.mini.identity, received.root), 'serving');
});

// ---------------------------------------------------------------- the move's failure table (docs/always-on.md)

/** A loopback stand-in for the network to the old PC: every connection passes unless `offline()` says otherwise. */
async function network(t, target, offline) {
  const server = net.createServer(client => {
    client.on('error', () => {});
    if (offline()) { client.destroy(); return; }
    const upstream = net.connect(target.port, target.host);
    upstream.on('error', () => {});
    client.on('close', () => upstream.destroy()); upstream.on('close', () => client.destroy());
    client.pipe(upstream); upstream.pipe(client);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(() => resolve())));
  return { ...target, port: server.address().port };
}

test('failure table: a lost commit reply is recovered by asking again; the old PC answers committed', async (t) => {
  const f = await fixture(t);
  await relayKeepOnlineRequest(f.mini.identity, f.peer, 'address');
  await relayKeepOnlineApprove(f.owner.identity, f.peer, f.mini.identity.fingerprint, true);
  const received = await receiveGroupHome(f.mini.identity, f.peer, path.join(f.root, 'mini-home'), vault);
  // Exactly what the folder holds when the old PC committed but its answer was lost: an unconfirmed marker.
  const marker = path.join(received.root, 'home-pending.json');
  await writeFile(marker, JSON.stringify({ ...JSON.parse(await readFile(marker, 'utf8')), committed: false }));
  assert.equal(f.relay.movedAway, true);
  assert.equal(await finishHomeMove(f.mini.identity, received.root), 'serving');
  assert.equal(await readPendingHome(received.root), null);
});

test('failure table: a confirmation that arrives after MOVE_CONFIRM_MS is refused as stale; the copy is deleted and the old PC keeps the group', async (t) => {
  const f = await fixture(t);
  await relayKeepOnlineRequest(f.mini.identity, f.peer, 'address');
  await relayKeepOnlineApprove(f.owner.identity, f.peer, f.mini.identity.fingerprint, true);
  const target = path.join(f.root, 'mini-home');
  // The confirmation never reaches the old PC (the link drops right after the copy arrived).
  let blocked = true;
  const peer = await network(t, f.peer, () => blocked && existsSync(target));
  const moved = await receiveGroupHome(f.mini.identity, peer, target, vault);
  assert.equal((await readPendingHome(moved.root)).committed, false);
  // ...and only comes back after the old PC's wait expired; members could have changed the world meanwhile.
  blocked = false;
  const realNow = Date.now;
  Date.now = () => realNow() + MOVE_CONFIRM_MS + 1000;
  let result;
  try { result = await finishHomeMove(f.mini.identity, moved.root); } finally { Date.now = realNow; }
  assert.equal(result, 'cancelled');
  await assert.rejects(access(target), 'the stale copy is deleted');
  assert.equal(f.relay.movedAway, false);
  assert.equal((await relayAlwaysOnStatus(f.friend.identity, f.peer)).moving, false, 'the old PC still runs the group');
  await f.friend.startGroup(f.peer.fingerprint, true);
  await f.friend.stopServer(); await f.relay.settled();
});
