import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
import { GroupHelpers } from '../dist/apps/desktop/group-helpers.js';
import { loadIdentity } from '../dist/src/core/identity-store.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { relayKeepOnlineRequest, relayKeepOnlineApprove, receiveGroupHome, finishHomeMove } from '../dist/src/core/keep-online.js';

// Desktop wiring of "keep this group online": each PC's group helpers open the group address listener only on the
// PC that keeps the group online (loopback only, same port across restarts), take over a group that moved here,
// and never serve a group that moved away.
const vault = { encrypt: (v) => Buffer.from(v, 'utf8').reverse(), decrypt: (b) => Buffer.from(b).reverse().toString('utf8') };
const deps = () => ({ loadIdentity: (root) => loadIdentity(root, vault), vault, role: () => ({ host: '127.0.0.1', port: 0, gamePorts: [0], discoveryPort: 0 }) });

async function owned(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'keep-online-helpers-'));
  const apps = [], helpers = [];
  t.after(async () => { for (const h of helpers) await h.closeAll(); for (const a of apps) await a.close().catch(() => {}); await rm(root, { recursive: true, force: true }); });
  const app = async (name) => { const a = new SeedHostApplication(path.join(root, name), await createIdentity(), { groupHandbackCheckMs: 0 }); apps.push(a); await a.open(); return a; };
  const owner = await app('owner'), mini = await app('mini');
  const ownerHelpers = new GroupHelpers(path.join(root, 'owner-always-on'), deps()); helpers.push(ownerHelpers);
  await ownerHelpers.restoreAll(() => true);
  const helper = await ownerHelpers.create();
  await helper.host.startGroup('Angel’s group', true);
  const invite = await helper.host.ownerInvite('Angel', owner.identity.fingerprint);
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n'); await writeFile(path.join(source, 'world.bin'), 'castle');
  await owner.importExisting(source, true);
  await owner.joinHostingGroup({ code: invite.code, name: 'Angel', serverId: (await owner.getState()).server.id, parkOnStop: true, adoptable: true });
  const pin = helper.fingerprint, peer = (await owner.getState()).peers.find(entry => entry.fingerprint === pin);
  await owner.parkAtRelay();
  await mini.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Mini PC' });
  return { root, owner, mini, ownerHelpers, helper, pin, peer, helpers };
}

test('only the PC that keeps the group online listens for players, on loopback, on the same port after a restart', async (t) => {
  const f = await owned(t);
  const relay = f.helper.host.forGroupFingerprint(f.pin).groupRelay;
  assert.equal(await f.helper.host.forGroupFingerprint(f.pin).ensureKeepOnlineListener(), null, 'off: no player port');
  await relay.setAlwaysOn(f.owner.identity.fingerprint, 'address');
  const port = await f.helper.host.forGroupFingerprint(f.pin).ensureKeepOnlineListener();
  assert.ok(port > 0);
  assert.equal(relay.gameEndpoint.host, '127.0.0.1', 'only the local playit agent reaches it');
  await f.ownerHelpers.closeAll();
  const again = new GroupHelpers(path.join(f.root, 'owner-always-on'), deps()); f.helpers.push(again);
  await again.restoreAll(() => true);
  assert.equal(await again.forFingerprint(f.pin).host.forGroupFingerprint(f.pin).ensureKeepOnlineListener(), port);
});

test('a group that moved to the mini PC is served there after a restart, and never again on the old PC', async (t) => {
  const f = await owned(t);
  await relayKeepOnlineRequest(f.mini.identity, f.peer, 'address');
  await relayKeepOnlineApprove(f.owner.identity, f.peer, f.mini.identity.fingerprint, true);
  const miniHelpers = new GroupHelpers(path.join(f.root, 'mini-always-on'), deps()); f.helpers.push(miniHelpers);
  await miniHelpers.restoreAll(() => false);
  const received = await receiveGroupHome(f.mini.identity, f.peer, path.join(miniHelpers.groupsDir, 'moved-in'), vault);
  // Not serving until the old PC confirmed: a restart in between does not start it.
  await miniHelpers.closeAll();
  let restarted = new GroupHelpers(path.join(f.root, 'mini-always-on'), deps()); f.helpers.push(restarted);
  await restarted.restoreAll(() => true);
  assert.equal(restarted.forFingerprint(f.pin), undefined, 'a received group waits for the old PC\'s confirmation');
  assert.equal(await finishHomeMove(f.mini.identity, received.root), 'serving');
  const adopted = await restarted.adopt(received.root);
  assert.equal(adopted.fingerprint, f.pin);
  assert.equal((await adopted.host.status()).port > 0, true);
  // The old PC dropped the group: after its restart it does not listen for it at all.
  await new Promise(resolve => setTimeout(resolve, 100));
  await f.ownerHelpers.closeAll();
  const old = new GroupHelpers(path.join(f.root, 'owner-always-on'), deps()); f.helpers.push(old);
  await old.restoreAll(() => true);
  const stale = old.forFingerprint(f.pin);
  assert.ok(!stale || (await stale.host.status()).port === null, 'the old PC never serves the moved group again');
  void net; void readdir;
});

test('a group moved from owner to mini PC and later moved BACK to owner is served immediately and survives restart', async (t) => {
  const f = await owned(t);
  // 1. Move Owner -> Mini PC
  await relayKeepOnlineRequest(f.mini.identity, f.peer, 'address');
  await relayKeepOnlineApprove(f.owner.identity, f.peer, f.mini.identity.fingerprint, true);
  const miniHelpers = new GroupHelpers(path.join(f.root, 'mini-always-on'), deps()); f.helpers.push(miniHelpers);
  await miniHelpers.restoreAll(() => false);
  const movedToMini = await receiveGroupHome(f.mini.identity, f.peer, path.join(miniHelpers.groupsDir, 'on-mini'), vault);
  assert.equal(await finishHomeMove(f.mini.identity, movedToMini.root), 'serving');
  const miniAdopted = await miniHelpers.adopt(movedToMini.root);
  const miniPort = (await miniAdopted.host.status()).port;
  assert.ok(miniPort > 0, 'mini PC serves the group');
  await new Promise(resolve => setTimeout(resolve, 100));

  // 2. Move Mini PC -> BACK to Owner (Owner still has its old moved-away primary/group folder!)
  const miniPeer = { fingerprint: f.pin, host: '127.0.0.1', port: miniPort };
  const ownerReq = await relayKeepOnlineRequest(f.owner.identity, miniPeer, 'address');
  assert.equal(ownerReq.request?.approved, true, 'owner request is auto-approved');
  const backRoot = path.join(f.ownerHelpers.groupsDir, 'back-on-owner');
  await receiveGroupHome(f.owner.identity, miniPeer, backRoot, vault);
  assert.equal(await finishHomeMove(f.owner.identity, backRoot), 'serving');
  const backAdopted = await f.ownerHelpers.adopt(backRoot);
  const backStatus = await backAdopted.host.status();
  assert.ok(backStatus.port > 0, 'owner immediately serves the moved-back group instead of returning dead old helper');
  assert.equal(backAdopted.host.forGroupFingerprint(f.pin)?.groupRelay?.movedAway, false);

  // 3. Restart Owner's GroupHelpers: the newly adopted live folder must be restored, NOT shadowed by the old moved-away folder!
  await f.ownerHelpers.closeAll();
  const ownerRestarted = new GroupHelpers(path.join(f.root, 'owner-always-on'), deps()); f.helpers.push(ownerRestarted);
  await ownerRestarted.restoreAll(pin => pin === f.pin);
  const live = ownerRestarted.forFingerprint(f.pin);
  assert.ok(live, 'restarted owner still finds the moved-back group');
  assert.ok((await live.host.status()).port > 0, 'restarted owner listens for the moved-back group');
});
