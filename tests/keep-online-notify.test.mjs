import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { GroupHelpers } from '../dist/apps/desktop/group-helpers.js';
import { loadIdentity } from '../dist/src/core/identity-store.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { KeepOnlineService } from '../dist/src/core/keep-online-service.js';
import { relaySetSharedAddress } from '../dist/src/core/relay-client.js';

// "Keep this group online", 0.9.2 round: the address never says "Setting up" forever (it is set up from the group's
// existing address, or the PC is asked to set one up, and any setup times out into a fix), and requests to keep the
// group online are listed for the whole app (owner: who asks for which world; the asking PC: whom it waits for).

// Each PC has its own OS key store: what one PC encrypted, the other can't read (as with Windows and Linux PCs).
const vaultOwner = { encrypt: (v) => Buffer.from(v, 'utf8').reverse(), decrypt: (b) => Buffer.from(b).reverse().toString('utf8') };
const vaultMini = { encrypt: (v) => Buffer.from(Buffer.from(v, 'utf8').map(x => x ^ 0x5a)), decrypt: (b) => Buffer.from(Buffer.from(b).map(x => x ^ 0x5a)).toString('utf8') };
const fakeServer = path.resolve('tools/fake-java-server.mjs');
const healthy = { executable: process.execPath, args: [fakeServer, '--lifetime-ms=60000'] };
const KEY = 'ab'.repeat(32);
const RECORD = { agentId: '9fbfa262-2339-4730-a16a-f98747f13f9d', tunnelId: '97da76a7-0540-438d-b6ea-637d61976c73', tunnelName: 'Seed Hosting b387aef8-0600-4069-bbd2-b197d816b1cd', address: 'lr-praying.tun.ply.gg', port: 25567 };

/** This PC's own playit agent and the keep-online tunnel on it. `approved` false: no agent was ever approved here. */
function fakePublic({ approved = true, gatewayState = 'reserved' } = {}) {
  const enabled = new Map(), calls = { connect: 0, disabled: [] };
  let agent = approved, state = gatewayState;
  return {
    enabled, calls,
    approve() { agent = true; }, setGatewayState(next) { state = next; },
    agentApproved: async () => agent,
    connectAgent: async () => { calls.connect++; return { state: 'awaiting-approval', address: null, detail: 'Waiting for you to approve playit.gg.' }; },
    agentStatus: () => agent ? { state: 'reachable', address: null, detail: 'Approved' } : { state: calls.connect ? 'awaiting-approval' : 'off', address: null, detail: calls.connect ? 'Waiting for you to approve playit.gg.' : 'Not approved' },
    enableGroupGateway: async (fp, port) => { enabled.set(fp, port); return { state, address: null }; },
    disableGroupGateway: async (fp) => { calls.disabled.push(fp); enabled.delete(fp); },
    groupGatewayStatus: (fp) => enabled.has(fp)
      ? { state, address: ['reserved', 'reachable'].includes(state) ? 'own-gateway.tun.ply.gg' : null, detail: state === 'error' ? 'playit refused the tunnel.' : 'ready' }
      : { state: 'off', address: null, detail: 'The group address is off on this PC.' },
  };
}
/** The group's own playit agent, run on the PC that keeps the group online and pointed at its player port. */
function fakeGroupAgent() {
  const runs = new Map(), log = [];
  return { runs, log,
    start: async (fp, record, key, port) => { log.push('start'); runs.set(fp, { address: record.address, key, port }); },
    stop: async (fp) => { if (runs.delete(fp)) log.push('stop'); } };
}

async function pcs(t, { miniApproved = true } = {}) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'keep-online-notify-'));
  const closers = [];
  t.after(async () => { for (const c of closers.reverse()) await c().catch(() => {}); await rm(root, { recursive: true, force: true }); });
  const pc = async (name, vault, approved) => {
    const app = new SeedHostApplication(path.join(root, name), await createIdentity(), { resolveGroupLaunchProfile: async () => healthy, groupHandbackCheckMs: 0 });
    await app.open(); closers.push(() => app.close());
    const helperOptions = { loadIdentity: (r) => loadIdentity(r, vault), vault, localDevice: () => app.identity.fingerprint, role: () => ({ host: '127.0.0.1', port: 0, gamePorts: [0], discoveryPort: 0 }) };
    const helpers = new GroupHelpers(path.join(root, name, 'always-on'), helperOptions);
    await helpers.restoreAll(() => true); closers.push(() => helpers.closeAll());
    const publicAddress = fakePublic({ approved }), groupAgent = fakeGroupAgent();
    const makeService = (extra = {}) => {
      const made = new KeepOnlineService({ app, helpers, publicAddress, groupAgent, vault, javaProblem: async () => null, ...(process.env.KON_DEBUG ? { log: (line) => console.log(`[${name}] ${line}`) } : {}), ...extra });
      closers.push(async () => made.stop());
      return made;
    };
    return { app, helpers, publicAddress, groupAgent, service: makeService(), makeService };
  };
  const owner = await pc('owner', vaultOwner, true), mini = await pc('mini', vaultMini, miniApproved);
  const helper = await owner.helpers.create();
  await helper.host.startGroup('Angel’s group', true);
  const invite = await helper.host.ownerInvite('Angel', owner.app.identity.fingerprint);
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n'); await writeFile(path.join(source, 'world.bin'), 'castle'); await writeFile(path.join(source, 'server.properties'), 'server-port=0\n');
  await owner.app.importExisting(source, true);
  await owner.app.joinHostingGroup({ code: invite.code, name: 'Angel', serverId: (await owner.app.getState()).server.id, parkOnStop: true, adoptable: true });
  await owner.app.parkAtRelay();
  await mini.app.joinHostingGroup({ code: (await owner.app.createInvite()).code, name: 'Mini PC' });
  const pin = helper.fingerprint;
  const share = async () => {
    const peer = (await owner.app.getState()).peers.find(entry => entry.fingerprint === pin);
    await relaySetSharedAddress(owner.app.identity, peer, RECORD, KEY);
  };
  return { root, owner, mini, helper, pin, share, relay: () => helper.host.forGroupFingerprint(pin).groupRelay };
}

async function moveToMini(f) {
  await f.owner.service.restore();
  assert.equal((await f.mini.service.set(f.pin, 'address')).waitingForOwner, true);
  await f.owner.service.approve(f.pin, f.mini.app.identity.fingerprint, true);
  assert.equal(await f.mini.service.tick(), 'moved');
}

// ---------------------------------------------------------------- the address status

// Live 0.9.1-beta: the mini PC kept the group online with no playit agent of its own. Its keep-online tunnel was never
// started (state "off"), and the card said "Setting up the address" for ever.
test('kept online on a PC with no playit approval and no group address: it asks to set one up, never "setting up"', async (t) => {
  const f = await pcs(t, { miniApproved: false });
  await moveToMini(f);
  const status = await f.mini.service.status(f.pin);
  assert.equal(status.keptByThisPc, true);
  assert.equal(status.addressPhase, 'needs-setup');
  assert.equal(status.addressAction, 'approve');
  assert.equal(status.address, null);
  assert.equal(f.mini.publicAddress.calls.connect, 0, 'no playit window opens by itself');
  // Pressing "Set up the group's address" starts this PC's one playit approval; once approved, the address follows.
  const asked = await f.mini.service.setUpAddress(f.pin);
  assert.equal(f.mini.publicAddress.calls.connect, 1);
  assert.equal(asked.addressPhase, 'setup');
  f.mini.publicAddress.approve();
  await f.mini.service.tick();
  const done = await f.mini.service.status(f.pin);
  assert.equal(done.addressPhase, 'online');
  assert.equal(done.address, 'own-gateway.tun.ply.gg');
});

test('turning it on where the group runs reuses the group\'s existing address automatically', async (t) => {
  const f = await pcs(t);
  await f.share();
  const on = await f.owner.service.set(f.pin, 'address');
  assert.equal(on.addressSource, 'group');
  assert.equal(on.address, RECORD.address, 'the address friends already use');
  assert.equal(on.addressPhase, 'online');
  const run = f.owner.groupAgent.runs.get(f.pin);
  assert.equal(run.key, KEY);
  assert.ok(run.port > 0, 'pointed at this PC\'s player port for the group');
  assert.equal(f.owner.publicAddress.enabled.has(f.pin), false, 'no second address on this PC\'s own agent');
  // Off again: the group's agent stops here, so whoever hosts next runs it from their own PC as before.
  await f.owner.service.set(f.pin, 'off');
  assert.equal(f.owner.groupAgent.runs.has(f.pin), false);
});

test('turning it on with no group address and this PC approved: one address on this PC\'s agent, no prompt', async (t) => {
  const f = await pcs(t);
  const on = await f.owner.service.set(f.pin, 'address');
  assert.equal(on.addressSource, 'this-pc');
  assert.equal(on.addressAction, null);
  assert.equal(on.addressPhase, 'online', 'a reserved address is a working address');
  assert.equal(on.address, 'own-gateway.tun.ply.gg');
});

test('the group\'s address moves with the group: the new PC can use it although its key store differs', async (t) => {
  const f = await pcs(t, { miniApproved: false });
  await f.share();
  await moveToMini(f);
  const status = await f.mini.service.status(f.pin);
  assert.equal(status.addressSource, 'group');
  assert.equal(status.address, RECORD.address);
  assert.equal(status.addressPhase, 'online');
  assert.equal(f.mini.groupAgent.runs.get(f.pin)?.key, KEY, 'the key was re-protected with the mini PC\'s own key store');
  assert.equal(f.mini.publicAddress.calls.connect, 0, 'no approval needed');
});

// Live 0.9.1-beta: the group moved to the mini PC with its address key still locked to the owner's PC.
test('a group that moved with an older version gets its address key from the owner\'s PC once', async (t) => {
  const f = await pcs(t, { miniApproved: false });
  await f.share();
  await moveToMini(f);
  // What 0.9.1 left behind: the moved key is still the owner PC's ciphertext.
  const mini = [...f.mini.helpers.list()].map(entry => entry.host.forGroupFingerprint(f.pin)?.groupRelay).find(Boolean);
  const file = path.join(mini.root, 'relay.json');
  const config = JSON.parse(await readFile(file, 'utf8'));
  config.sharedAddress.keyEncrypted = vaultOwner.encrypt(KEY).toString('base64');
  await writeFile(file, JSON.stringify(config));
  // The mini PC then updates to this version (a fresh app run).
  f.mini.service.stop(); f.mini.groupAgent.runs.clear();
  const updated = f.mini.makeService();
  await updated.restore();
  const stuck = await updated.status(f.pin);
  assert.notEqual(stuck.addressPhase, 'setup', 'an unreadable key is never "setting up"');
  assert.deepEqual([stuck.addressPhase, stuck.addressAction], ['needs-setup', 'owner']);
  assert.match(stuck.addressDetail, /Angel’s PC/);
  assert.equal(f.mini.groupAgent.runs.has(f.pin), false);
  await f.owner.service.tick();
  await updated.tick();
  const fixed = await updated.status(f.pin);
  assert.equal(fixed.addressPhase, 'online');
  assert.equal(f.mini.groupAgent.runs.get(f.pin)?.key, KEY);
});

test('a setup that never finishes turns into a clear problem with Try again', async (t) => {
  const f = await pcs(t);
  f.owner.publicAddress.setGatewayState('starting');
  const service = f.owner.makeService({ setupTimeoutMs: 60 });
  await service.set(f.pin, 'address');
  assert.equal((await service.status(f.pin)).addressPhase, 'setup');
  await new Promise(resolve => setTimeout(resolve, 120));
  const late = await service.status(f.pin);
  assert.equal(late.addressPhase, 'error');
  assert.equal(late.addressAction, 'retry');
  assert.match(late.addressDetail, /took too long/);
  // Try again restarts the clock.
  assert.equal((await service.setUpAddress(f.pin)).addressPhase, 'setup');
  // A playit refusal is a problem at once, also with Try again.
  f.owner.publicAddress.setGatewayState('error');
  const refused = await service.status(f.pin);
  assert.deepEqual([refused.addressPhase, refused.addressAction], ['error', 'retry']);
});

// ---------------------------------------------------------------- requests, app-wide

test('requests: the owner sees who asks for which world, the asking PC whom it waits for; both clear when answered', async (t) => {
  const f = await pcs(t);
  await f.owner.service.restore();
  assert.deepEqual(await f.owner.service.requests(), []);
  await f.mini.service.set(f.pin, 'server');
  const world = (await f.owner.app.getState()).server;
  const [ask] = await f.owner.service.requests();
  assert.deepEqual({ role: ask.role, fingerprint: ask.fingerprint, serverId: ask.serverId, world: ask.world, device: ask.device, deviceName: ask.deviceName, mode: ask.mode },
    { role: 'owner', fingerprint: f.pin, serverId: world.id, world: world.name, device: f.mini.app.identity.fingerprint, deviceName: 'Mini PC', mode: 'server' });
  assert.ok(Number.isSafeInteger(ask.at));
  const [wait] = await f.mini.service.requests();
  assert.deepEqual({ role: wait.role, fingerprint: wait.fingerprint, ownerName: wait.ownerName, mode: wait.mode }, { role: 'requester', fingerprint: f.pin, ownerName: 'Angel', mode: 'server' });
  // Still there after the owner's app restarts: requests live with the group, not in the app's memory.
  assert.equal((await f.owner.makeService().requests()).length, 1);
  await f.owner.service.approve(f.pin, f.mini.app.identity.fingerprint, false);
  assert.deepEqual(await f.owner.service.requests(), []);
  assert.deepEqual(await f.mini.service.requests(), []);
});

test('requests: a PC that turns its switch off withdraws its request', async (t) => {
  const f = await pcs(t);
  await f.owner.service.restore();
  await f.mini.service.set(f.pin, 'address');
  assert.equal((await f.owner.service.requests()).length, 1);
  const off = await f.mini.service.set(f.pin, 'off');
  assert.equal(off.waitingForOwner, false);
  assert.deepEqual(await f.owner.service.requests(), []);
  assert.equal((await f.owner.service.status(f.pin)).request, null);
});

test('requests: an unanswered request expires after a week', async (t) => {
  const f = await pcs(t);
  await f.owner.service.restore();
  await f.mini.service.set(f.pin, 'address');
  const file = path.join(f.relay().root, 'relay.json');
  const config = JSON.parse(await readFile(file, 'utf8'));
  config.keepOnline.at = Date.now() - 8 * 24 * 3600_000;
  await writeFile(file, JSON.stringify(config));
  assert.deepEqual(await f.owner.service.requests(), []);
  assert.equal((await f.owner.service.status(f.pin)).request, null);
  await assert.rejects(f.owner.service.approve(f.pin, f.mini.app.identity.fingerprint, true), /not asking/);
});

test('a PC that asked, then restarted, still takes the group over once the owner allows it', async (t) => {
  const f = await pcs(t);
  await f.owner.service.restore();
  await f.mini.service.set(f.pin, 'address');
  f.mini.service.stop();
  const restarted = f.mini.makeService();
  assert.equal((await restarted.requests())[0]?.role, 'requester', 'the waiting request is found again after the restart');
  await f.owner.service.approve(f.pin, f.mini.app.identity.fingerprint, true);
  assert.equal(await restarted.tick(), 'moved');
  assert.equal((await restarted.status(f.pin)).keptByThisPc, true);
});

test('turning Keep this group online off disables this PC\'s keep-online playit gateway too', async (t) => {
  const f = await pcs(t);
  const on = await f.owner.service.set(f.pin, 'address');
  assert.equal(on.addressSource, 'this-pc');
  assert.equal(f.owner.publicAddress.enabled.has(f.pin), true);
  await f.owner.service.set(f.pin, 'off');
  assert.equal(f.owner.publicAddress.enabled.has(f.pin), false, 'keep-online gateway disabled when turned off');
  assert.ok(f.owner.publicAddress.calls.disabled.includes(f.pin), 'disableGroupGateway called');
});

test('a pending keep-online gateway refreshes automatically and Try again recovers a stuck pending gateway', async (t) => {
  const f = await pcs(t);
  let refreshes = 0, ready = false;
  f.owner.publicAddress.setGatewayState('pending');
  f.owner.publicAddress.refreshGroupGateway = async (fp) => {
    refreshes++;
    if (ready) f.owner.publicAddress.setGatewayState('reachable');
    return f.owner.publicAddress.groupGatewayStatus(fp);
  };
  await f.owner.service.set(f.pin, 'address');
  assert.equal((await f.owner.service.status(f.pin)).addressPhase, 'setup');
  ready = true;
  await f.owner.service.tick();
  const afterTick = await f.owner.service.status(f.pin);
  assert.ok(refreshes >= 1, 'refreshGroupGateway must be polled for pending gateways');
  assert.equal(afterTick.addressPhase, 'online');
  assert.equal(afterTick.address, 'own-gateway.tun.ply.gg');
});

test('other group members see the real keep-online address, live status, and sharedGroupAddress without duplicate personal tunnels', async (t) => {
  const f = await pcs(t, { miniApproved: true });
  await moveToMini(f);
  const miniLocal = await f.mini.service.status(f.pin);
  assert.equal(miniLocal.address, 'own-gateway.tun.ply.gg');
  assert.equal(miniLocal.addressPhase, 'online');
  // Now owner (not the keeper!) asks for keepOnline status and groupAddressStatus: must see Mini PC's real address!
  const miniRelay = [...f.mini.helpers.list()].map(e => e.host.forGroupFingerprint(f.pin)?.groupRelay).find(Boolean);
  assert.ok(miniRelay?.endpoint?.port > 0);
  const { registerLocalPeer } = await import('../dist/src/core/peer-transport.js');
  const unregister = registerLocalPeer(f.pin, miniRelay.endpoint);
  t.after(unregister);
  const remoteView = await f.owner.service.status(f.pin);
  assert.equal(remoteView.keptByThisPc, false);
  assert.equal(remoteView.keptBy, 'Mini PC');
  assert.equal(remoteView.address, 'own-gateway.tun.ply.gg', 'remote member sees the keep-online address');
  assert.equal(remoteView.addressPhase, 'online', 'remote member sees real address phase');
  // Application groupAddressStatus + sharedGroupAddress also know the keep-online address (no duplicate personal tunnel!)
  const ownerWorld = (await f.owner.app.getState()).server;
  const grpAddr = await f.owner.app.groupAddressStatus(ownerWorld.id);
  assert.equal(grpAddr.configured, true);
  assert.equal(grpAddr.address, 'own-gateway.tun.ply.gg');
  const ownerState = await f.owner.app.getState();
  assert.equal(ownerState.server.sharedGroupAddress, true, 'Keep-Online group world marks sharedGroupAddress=true so Start never creates a second personal tunnel');
});
