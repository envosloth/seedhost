import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { GroupHelpers } from '../dist/apps/desktop/group-helpers.js';
import { loadIdentity } from '../dist/src/core/identity-store.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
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
    const service = new KeepOnlineService({ app, helpers, publicAddress, vault, javaProblem: async () => java === 'ok' ? null : 'No Java runtime is installed on this PC.' });
    closers.push(async () => service.stop());
    return { app, helpers, publicAddress, service };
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
  return { owner, mini, pin: helper.fingerprint };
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
