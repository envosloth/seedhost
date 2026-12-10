import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { loadIdentity } from '../dist/src/core/identity-store.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';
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
