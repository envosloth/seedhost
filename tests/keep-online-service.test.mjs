import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { GroupHelpers } from '../dist/apps/desktop/group-helpers.js';
import { loadIdentity } from '../dist/src/core/identity-store.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity, registerLocalPeer } from '../dist/src/core/peer-transport.js';
import { KeepOnlineService } from '../dist/src/core/keep-online-service.js';

// The one switch, end to end inside each PC's app: upgrade decision, turning it on where the group runs, the
// Address + server Java check, and turning it on from another member's PC (owner allows, the group moves there).
const vault = { encrypt: (v) => Buffer.from(v, 'utf8').reverse(), decrypt: (b) => Buffer.from(b).reverse().toString('utf8') };
const fakeServer = path.resolve('tools/fake-java-server.mjs');
const healthy = { executable: process.execPath, args: [fakeServer, '--lifetime-ms=60000'] };

function fakePublic() {
  const enabled = new Map();
  return { enabled, agentApproved: async () => true, enableGroupGateway: async (fp, port) => { enabled.set(fp, port); return { state: 'reserved', address: 'group.tun.ply.gg' }; },
    groupGatewayStatus: (fp) => enabled.has(fp) ? { state: 'reserved', address: 'group.tun.ply.gg', detail: 'ready' } : { state: 'off', address: null, detail: 'off' } };
}

async function pcs(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'keep-online-service-'));
  const closers = [];
  t.after(async () => { for (const c of closers.reverse()) await c().catch(() => {}); await rm(root, { recursive: true, force: true }); });
  const pc = async (name, java = 'ok') => {
    const app = new SeedHostApplication(path.join(root, name), await createIdentity(), { resolveGroupLaunchProfile: async () => healthy, groupHandbackCheckMs: 0 });
    await app.open(); closers.push(() => app.close());
    const helpers = new GroupHelpers(path.join(root, name, 'always-on'), { loadIdentity: (r) => loadIdentity(r, vault), vault, localDevice: () => app.identity.fingerprint, role: () => ({ host: '127.0.0.1', port: 0, gamePorts: [0], discoveryPort: 0 }) });
    await helpers.restoreAll(() => true); closers.push(() => helpers.closeAll());
    const publicAddress = fakePublic();
    const makeService = (extra = {}, groupHelpers = helpers) => {
      const made = new KeepOnlineService({ app, helpers: groupHelpers, publicAddress, vault, javaProblem: async () => java === 'ok' ? null : 'No Java runtime is installed on this PC.', ...extra });
      closers.push(async () => made.stop());
      return made;
    };
    const service = makeService();
    const reopenHelpers = async () => {
      const next = new GroupHelpers(path.join(root, name, 'always-on'), { loadIdentity: (r) => loadIdentity(r, vault), vault, localDevice: () => app.identity.fingerprint, role: () => ({ host: '127.0.0.1', port: 0, gamePorts: [0], discoveryPort: 0 }) });
      await next.restoreAll(() => true); closers.push(() => next.closeAll());
      return next;
    };
    return { app, helpers, publicAddress, service, makeService, reopenHelpers };
  };
  const owner = await pc('owner'), mini = await pc('mini', 'missing');
  const helper = await owner.helpers.create();
  await helper.host.startGroup('Angel’s group', true);
  const invite = await helper.host.ownerInvite('Angel', owner.app.identity.fingerprint);
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n'); await writeFile(path.join(source, 'world.bin'), 'castle'); await writeFile(path.join(source, 'server.properties'), 'server-port=0\n');
  await owner.app.importExisting(source, true);
  await owner.app.joinHostingGroup({ code: invite.code, name: 'Angel', serverId: (await owner.app.getState()).server.id, parkOnStop: true, adoptable: true });
  await owner.app.parkAtRelay();
  await mini.app.joinHostingGroup({ code: (await owner.app.createInvite()).code, name: 'Mini PC' });
  return { root, closers, owner, mini, helper, pin: helper.fingerprint };
}

test('upgrade: the group becomes "Address + hand-offs" on the PC that runs it, with its address on that PC', async (t) => {
  const f = await pcs(t);
  await f.owner.service.restore();
  const status = await f.owner.service.status(f.pin);
  assert.equal(status.mode, 'address');
  assert.equal(status.keptByThisPc, true);
  assert.ok(f.owner.publicAddress.enabled.get(f.pin) > 0, 'one tunnel on this PC\'s own agent, to its loopback player port');
  assert.equal(status.address, 'group.tun.ply.gg');
  const seen = await f.mini.service.status(f.pin);
  assert.deepEqual({ mode: seen.mode, by: seen.keptBy, here: seen.keptByThisPc }, { mode: 'address', by: 'Angel', here: false });
  // Always-on 2/2: the switch tells an upgraded user it was turned on for them, on every PC of the group.
  assert.equal(status.migrated, true, 'the PC that keeps it online knows the setting came from the upgrade');
  assert.equal(seen.migrated, true, 'members see it too');
  // A setting someone chose is not a migration.
  const chosen = await f.owner.service.set(f.pin, 'address');
  assert.equal(chosen.migrated, false);
});

test('the mini PC flips the switch: it waits for the owner, then the group moves there by itself', async (t) => {
  const f = await pcs(t);
  await f.owner.service.restore();
  // Address + server needs Java on the PC that would run the world: said plainly, nothing changes.
  await assert.rejects(f.mini.service.set(f.pin, 'server'), /Address \+ server needs Java on this PC: No Java runtime is installed on this PC\./);
  const asked = await f.mini.service.set(f.pin, 'address');
  assert.equal(asked.waitingForOwner, true);
  const ownerView = await f.owner.service.status(f.pin);
  assert.equal(ownerView.request.deviceName, 'Mini PC');
  await f.owner.service.approve(f.pin, ownerView.request.device, true);
  assert.equal(await f.mini.service.tick(), 'moved');
  const after = await f.mini.service.status(f.pin);
  assert.deepEqual({ mode: after.mode, here: after.keptByThisPc }, { mode: 'address', here: true });
  assert.ok(f.mini.publicAddress.enabled.get(f.pin) > 0, 'the address now lives on the mini PC\'s own agent');
});

// Live run, 0.9 work in progress: the switch turned "Address + server" on through the service, the always-on PC ran the
// world, but a member's Start was refused with "Seed Hosting isn't open on the always-on PC": the service's runner
// was not the one answering the member's request.
test('Address + server through the switch: a member\'s Start moves hosting to the member', async (t) => {
  const f = await pcs(t);
  await f.owner.service.restore();
  // The mini PC is a member here (Java missing there doesn't matter); the owner's PC keeps the group online.
  const on = await f.owner.service.set(f.pin, 'server');
  assert.equal(on.mode, 'server');
  for (let i = 0; i < 40 && (await f.owner.app.getState()).server.state !== 'running'; i++) await new Promise(r => setTimeout(r, 250));
  assert.equal((await f.owner.app.getState()).server.state, 'running', 'the always-on PC runs the world when nobody else does');
  await f.mini.app.startGroup(f.pin, true);
  assert.equal((await f.mini.app.getState()).server.state, 'running', 'hosting moved to the member who pressed Start');
  assert.notEqual((await f.owner.app.getState()).server.state, 'running');
  await f.mini.app.stopServer();
});

// Live run: after switching back from "Address + server" to "Address + hand-offs", the always-on PC kept running the
// world it had started by itself. Hand-offs mode never runs Minecraft there, so it stops (and stores) that world.
test('switching Address + server off stops the world the always-on PC was running by itself', async (t) => {
  const f = await pcs(t);
  await f.owner.service.restore();
  await f.owner.service.set(f.pin, 'server');
  for (let i = 0; i < 40 && (await f.owner.app.getState()).server.state !== 'running'; i++) await new Promise(r => setTimeout(r, 250));
  assert.equal((await f.owner.app.getState()).server.state, 'running');
  const back = await f.owner.service.set(f.pin, 'address');
  assert.equal(back.mode, 'address');
  for (let i = 0; i < 40 && (await f.owner.app.getState()).server.state === 'running'; i++) await new Promise(r => setTimeout(r, 250));
  assert.notEqual((await f.owner.app.getState()).server.state, 'running', 'the world the always-on PC started by itself stopped');
  // The world is stored on the group, so a member can start it.
  await f.mini.app.startGroup(f.pin, true);
  assert.equal((await f.mini.app.getState()).server.state, 'running');
  await f.mini.app.stopServer();
});

// ---------------------------------------------------------------- the move's failure table (docs/always-on.md)

/**
 * A loopback TCP stand-in for the network between the mini PC and the PC that runs the group. `rule()` is asked for
 * every new connection: 'pass', 'offline' (the PC is unreachable) or 'lose-reply' (the request arrives and is acted
 * on, but the answer never comes back: the TLS handshake passes, then everything the group sends is dropped).
 */
async function network(t, target, rule) {
  const server = net.createServer(client => {
    const mode = rule();
    client.on('error', () => {});
    if (mode === 'offline') { client.destroy(); return; }
    const upstream = net.connect(target.port, target.host);
    upstream.on('error', () => {});
    client.on('close', () => upstream.destroy()); upstream.on('close', () => client.destroy());
    if (mode !== 'lose-reply') { client.pipe(upstream); upstream.pipe(client); return; }
    // Client flights: the TLS hello, the TLS finish (the group then admits it), then the request. Everything the group
    // sends after the request is dropped, and the link dies a moment later, as when it fails right after the request.
    let flights = 0, last = 'none';
    client.on('data', chunk => { if (last !== 'client') flights++; last = 'client'; upstream.write(chunk); if (flights >= 3) setTimeout(() => client.destroy(), 1500).unref(); });
    upstream.on('data', chunk => { last = 'group'; if (flights < 3) client.write(chunk); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(() => resolve())));
  return server.address().port;
}

/**
 * Route the mini PC to the group through `network`. Both PCs share this test process, where a group served by a
 * helper is reached through the in-process route (registerLocalPeer) before the saved one; pointing both at `network`
 * puts the faulty link between them. The mini PC's own registration replaces it once the group serves there.
 */
async function throughNetwork(t, f, rule) {
  const peer = (await f.mini.app.getState()).peers.find(entry => entry.fingerprint === f.pin);
  const port = await network(t, oldRelay(f).endpoint, rule);
  assert.ok(peer);
  await f.mini.app.addPeer({ ...peer, host: '127.0.0.1', port });
  t.after(registerLocalPeer(f.pin, { host: '127.0.0.1', port }));
}

/** The received (not yet serving) group folder on the mini PC, if any: its marker's contents. */
function pendingMarker(f) {
  for (const name of (() => { try { return readdirSync(f.mini.helpers.groupsDir); } catch { return []; } })()) {
    if (name.endsWith('.staging')) continue;
    try { return JSON.parse(readFileSync(path.join(f.mini.helpers.groupsDir, name, 'home-pending.json'), 'utf8')); } catch {}
  }
  return null;
}

async function allowMini(f, service = f.mini.service) {
  await f.owner.service.restore();
  assert.equal((await service.set(f.pin, 'address')).waitingForOwner, true);
  await f.owner.service.approve(f.pin, f.mini.app.identity.fingerprint, true);
}

const oldRelay = (f) => f.helper.host.forGroupFingerprint(f.pin).groupRelay;

async function servedHere(f, service) {
  const status = await service.status(f.pin);
  assert.deepEqual({ mode: status.mode, here: status.keptByThisPc }, { mode: 'address', here: true }, 'the mini PC now runs the group');
  assert.equal(pendingMarker(f), null, 'no half-moved group folder is left behind');
  assert.deepEqual((await readdir(f.mini.helpers.groupsDir)).filter(name => name.endsWith('.staging')), []);
}

test('failure table: the commit reply is lost; the next background step commits and the mini PC serves', async (t) => {
  const f = await pcs(t);
  let armed = true, lost = false;
  await throughNetwork(t, f, () => {
    if (!armed || !pendingMarker(f)) return 'pass';
    if (!lost) { lost = true; return 'lose-reply'; }
    return 'offline';
  });
  await allowMini(f);
  const relay = oldRelay(f);
  await f.mini.service.tick();
  assert.equal(relay.movedAway, true, 'the old PC committed the move');
  assert.equal(pendingMarker(f)?.committed, false, 'but its answer never arrived');
  armed = false;
  await f.mini.service.tick();
  await servedHere(f, f.mini.service);
});

test('failure table: the old PC goes offline right after the commit; the mini PC serves after the give-up age, in the same run', async (t) => {
  const f = await pcs(t);
  f.mini.service.stop();
  const service = f.mini.makeService({ giveUpAfterMs: 300 });
  await throughNetwork(t, f, () => pendingMarker(f)?.committed ? 'offline' : 'pass');
  await allowMini(f, service);
  await service.tick();
  assert.equal(pendingMarker(f)?.committed, true, 'the move committed, then the old PC vanished');
  await new Promise(resolve => setTimeout(resolve, 400));
  await service.tick();
  await servedHere(f, service);
});

test('failure table: the mini PC restarts after the commit; start-up finishes the move and serves', async (t) => {
  const f = await pcs(t);
  let offline = true;
  await throughNetwork(t, f, () => offline && pendingMarker(f)?.committed ? 'offline' : 'pass');
  await allowMini(f);
  await f.mini.service.tick();
  assert.equal(pendingMarker(f)?.committed, true);
  // The app quits and starts again; the old PC is reachable again.
  f.mini.service.stop(); await f.mini.helpers.closeAll();
  offline = false;
  const helpers = await f.mini.reopenHelpers();
  const service = f.mini.makeService({}, helpers);
  await service.restore();
  const status = await service.status(f.pin);
  assert.deepEqual({ mode: status.mode, here: status.keptByThisPc }, { mode: 'address', here: true });
  assert.equal(pendingMarker(f), null);
});

test('the group home PC can turn Keep this group online back on when the owner is another PC', async (t) => {
  const f = await pcs(t);
  await allowMini(f);
  assert.equal(await f.mini.service.tick(), 'moved');
  const turnedOff = await f.mini.service.set(f.pin, 'off');
  assert.deepEqual({ mode: turnedOff.mode, here: turnedOff.keptByThisPc, keptBy: turnedOff.keptBy }, { mode: 'off', here: false, keptBy: null });
  const turnedBackOn = await f.mini.service.set(f.pin, 'address');
  assert.deepEqual(
    { mode: turnedBackOn.mode, here: turnedBackOn.keptByThisPc, waiting: turnedBackOn.waitingForOwner, youOwn: turnedBackOn.youOwn },
    { mode: 'address', here: true, waiting: false, youOwn: false },
  );
  assert.ok(f.mini.publicAddress.enabled.get(f.pin) > 0, 'the group home PC re-enables its own gateway address');
});
