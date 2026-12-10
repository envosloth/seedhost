import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity, connectPeer, readFrame, writeFrame, setPeerRouteFallback } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { AccountService } from '../dist/src/core/accounts.js';
import { DirectoryRelayHost, directoryRouteFallback } from '../dist/src/core/directory-relay.js';
import { relayRequest, relayHostStats, openRelayHostSession } from '../dist/src/core/relay-client.js';
import { validHostStats, validLiveStats, MachineCpu, HOST_STATS_KEYS } from '../dist/src/core/host-stats.js';

// Live host stats travel host PC -> group relay -> members over the group's pinned TLS channel. Every socket below is
// real pinned TLS (loopback, or the account directory's splice); the "Minecraft server" is tools/fake-java-server.mjs.
const fakeProcess = path.resolve('tools/fake-java-server.mjs');
const waitFor = async (check, ms = 10000) => { const end = Date.now() + ms; let value; while (!(value = await check())) { if (Date.now() > end) throw new Error('timed out waiting'); await new Promise(r => setTimeout(r, 100)); } return value; };
async function scratchRoot(prefix) {
  const scratch = process.env.TMPDIR;
  assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
  return mkdtemp(path.join(scratch, prefix));
}

async function hostingMember(t) {
  const root = await scratchRoot('seedhost-hoststats-');
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Shared world' });
  const launch = async () => ({ executable: process.execPath, args: [fakeProcess, '--lifetime-ms=60000'] });
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), { resolveGroupLaunchProfile: launch });
  // Shorter sampling/demand windows than the 5 s / 20 s defaults keep this test fast; the logic is the same.
  const member = new SeedHostApplication(path.join(root, 'member'), await createIdentity(), { resolveGroupLaunchProfile: launch, hostStatsTiming: { intervalMs: 500, demandMs: 2000 } });
  t.after(async () => { await member.close(); await owner.close(); await relay.close(); await rm(root, { recursive: true, force: true }); });
  await relay.open(); await relay.listen(); await owner.open(); await member.open();
  await relay.trust('Owner', owner.identity.fingerprint); await relay.setOwner(owner.identity.fingerprint);
  await owner.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  const source = path.join(root, 'source');
  await mkdir(source); await writeFile(path.join(source, 'world.bin'), 'initial'); await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Bob' });
  const pin = relay.identity.fingerprint;
  await owner.parkAtRelay(); await member.claimPendingGroup(pin); await relay.settled();
  await member.saveProfile({ executable: process.execPath, args: [fakeProcess, '--lifetime-ms=60000'] });
  await member.startGroup(pin, true);
  const recovery = await member.groupRecoveryStatus();
  const ownerServerId = (await owner.getState()).server.id;
  return { root, owner, member, relay, pin, ownerServerId, revision: recovery.admission.revision,
    remote: { fingerprint: pin, host: relay.endpoint.host, port: relay.endpoint.port } };
}

test('validHostStats accepts only the exact small numeric shape', () => {
  const good = { cpuPercent: 12.5, memoryUsedMiB: 6000, memoryTotalMiB: 16000, serverMemoryMiB: 2048, playersOnline: 2, playersMax: 20, uptimeSeconds: 360 };
  assert.deepEqual([...HOST_STATS_KEYS].sort(), Object.keys(good).sort());
  assert.equal(validHostStats(good), true);
  assert.equal(validHostStats({ ...good, cpuPercent: null, serverMemoryMiB: null, playersOnline: null, playersMax: null, uptimeSeconds: null }), true);
  for (const bad of [null, [], 'x', { ...good, extra: 1 }, { ...good, cpuPercent: 101 }, { ...good, cpuPercent: -1 }, { ...good, memoryUsedMiB: Number.NaN },
    { ...good, playersOnline: 1.5 }, { ...good, uptimeSeconds: '5' }, { ...good, memoryTotalMiB: 1e12 }, { ...good, hostname: 'alice-pc' }]) {
    assert.equal(validHostStats(bad), false, JSON.stringify(bad));
  }
  const cpu = new MachineCpu();
  assert.equal(cpu.sample(), null, 'the first machine CPU reading has no delta yet');
  const second = cpu.sample();
  assert.ok(second === null || (second >= 0 && second <= 100), 'later readings are a whole-machine percentage');
});

test('a viewer’s request asks the host for stats; the host publishes them through the relay and stops when nobody looks', { timeout: 90000 }, async t => {
  const { owner, member, relay, ownerServerId, remote } = await hostingMember(t);
  // Not viewed: the host publishes nothing on its own.
  await new Promise(r => setTimeout(r, 1500));
  const first = await relayHostStats(owner.identity, remote);
  assert.equal(first.hosting, true);
  assert.equal(first.holder, member.identity.fingerprint);
  assert.equal(first.holderName, 'Bob');
  assert.ok(Number.isSafeInteger(first.hostingForMs) && first.hostingForMs >= 1000, 'how long the session has been hosting, on the relay’s clock');
  assert.equal(first.stats, null, 'no stats were published before anyone viewed');
  assert.equal(first.statsAgeMs, null);
  // The viewing request itself asked the host; its stats arrive within one sampling round.
  const live = await waitFor(async () => { const r = await relayHostStats(owner.identity, remote); return r.stats ? r : null; }, 8000);
  assert.equal(validHostStats(live.stats), true);
  assert.ok(live.stats.memoryTotalMiB > 0 && live.stats.memoryUsedMiB > 0 && live.stats.memoryUsedMiB <= live.stats.memoryTotalMiB);
  assert.ok(live.stats.serverMemoryMiB > 0, 'the hosted server process memory is measured on the host');
  assert.ok(Number.isSafeInteger(live.stats.uptimeSeconds) && live.stats.uptimeSeconds >= 0);
  // The fixture server answers status without a player limit; like the dashboard, that is "unavailable", not 0 players.
  assert.equal(live.stats.playersOnline, null); assert.equal(live.stats.playersMax, null);
  assert.ok(live.statsAgeMs >= 0 && live.statsAgeMs < 6000);
  assert.ok(Buffer.byteLength(JSON.stringify(live.stats)) < 256, 'small payload');
  // The member app’s own API (what the renderer calls) returns the same picture for the owner viewing Bob.
  const view = await owner.groupHostStats(ownerServerId);
  assert.equal(view.serverId, ownerServerId);
  assert.equal(view.hosting, true); assert.equal(view.holderName, 'Bob'); assert.equal(view.holderIsThisPc, false);
  assert.equal(validLiveStats(view.stats), true, 'the app returns the full live record: server CPU share, -Xmx, TPS and MSPT on top of the seven numbers');
  // Nobody looks any more: after the demand window the host stops publishing, so the stats only age.
  const counter = member.hostStatsPublished();
  await new Promise(r => setTimeout(r, member.hostStatsTiming().demandMs + member.hostStatsTiming().intervalMs + 500));
  const settled = member.hostStatsPublished();
  await new Promise(r => setTimeout(r, member.hostStatsTiming().intervalMs * 2));
  assert.equal(member.hostStatsPublished(), settled, 'no publishing while nobody is viewing');
  assert.ok(settled >= counter);
  // Overview for Home: hosted elsewhere, by whom.
  const overview = await owner.groupHostingOverview();
  assert.deepEqual(overview.map(e => [e.serverId, e.hosting, e.holderName, e.holderIsThisPc]), [[ownerServerId, true, 'Bob', false]]);
  void relay;
});

test('stats disappear with the host session; a stopped group reports not hosting', { timeout: 90000 }, async t => {
  const { owner, member, ownerServerId, remote } = await hostingMember(t);
  await waitFor(async () => (await relayHostStats(owner.identity, remote)).stats, 8000);
  await member.stopServer();
  const stopped = await relayHostStats(owner.identity, remote);
  assert.equal(stopped.hosting, null);
  assert.equal(stopped.stats, null, 'a closed session exposes no stats');
  assert.equal(stopped.hostingForMs, null);
  const overview = await owner.groupHostingOverview();
  assert.equal(overview[0].hosting, false, 'the relay answered: nobody hosts');
  await assert.rejects(owner.groupHostStats('f'.repeat(32)), /no longer in the library|not shared/i);
});

test('malformed stats frames are ignored and a stats frame never replaces the join address', { timeout: 90000 }, async t => {
  const { owner, member, pin, remote, revision } = await hostingMember(t);
  const socket = await connectPeer(member.identity, pin, remote.host, remote.port);
  socket.on('error', () => {}); t.after(() => socket.destroy());
  await writeFrame(socket, { ...relayRequest('host-running'), ...revision });
  assert.equal((await readFrame(socket)).type, 'relay-host-accepted');
  const good = { cpuPercent: 40, memoryUsedMiB: 4000, memoryTotalMiB: 8000, serverMemoryMiB: 1500, playersOnline: 3, playersMax: 10, uptimeSeconds: 99 };
  await writeFrame(socket, { type: 'host-endpoint', address: 'bob-world.tun.ply.gg', verifiedAt: 77 });
  await writeFrame(socket, { type: 'host-stats', stats: good });
  await writeFrame(socket, { type: 'host-stats', stats: { ...good, cpuPercent: 500 } });
  await writeFrame(socket, { type: 'host-stats', stats: { ...good, username: 'bob' } });
  await writeFrame(socket, { type: 'host-stats', stats: good, extra: true });
  await new Promise(r => setTimeout(r, 100));
  const read = await relayHostStats(owner.identity, remote);
  assert.deepEqual(read.stats, good, 'only the exact valid frame was stored');
  assert.deepEqual(read.endpoint, { address: 'bob-world.tun.ply.gg', verifiedAt: 77 });
  // The raw session also received the relay's demand signal for this request.
  const wanted = await readFrame(socket);
  assert.deepEqual(wanted, { type: 'stats-wanted' });
});

test('openRelayHostSession reports demand at most once per throttle window and sendStats validates', { timeout: 90000 }, async t => {
  const { owner, member, remote, revision } = await hostingMember(t);
  let wanted = 0;
  const session = await openRelayHostSession(member.identity, remote, revision, { onStatsWanted: () => { wanted++; } });
  t.after(() => session.close());
  await assert.rejects(session.sendStats({ cpuPercent: 'high' }), /invalid/i);
  await Promise.all([relayHostStats(owner.identity, remote), relayHostStats(owner.identity, remote), relayHostStats(owner.identity, remote)]);
  await waitFor(() => wanted >= 1, 3000);
  await new Promise(r => setTimeout(r, 300));
  assert.equal(wanted, 1, 'three viewers at once produce one demand signal');
  await session.sendStats({ cpuPercent: null, memoryUsedMiB: 1, memoryTotalMiB: 2, serverMemoryMiB: null, playersOnline: null, playersMax: null, uptimeSeconds: null });
  await waitFor(async () => (await relayHostStats(owner.identity, remote)).stats?.memoryTotalMiB === 2, 3000);
});

// 192.0.2.1 is TEST-NET-1: unroutable, like a friend's Tailscale/LAN address seen from another network.
const UNREACHABLE = '192.0.2.1';
test('stats reach a friend through the account directory route, with the host session also spliced', { timeout: 150000 }, async t => {
  const root = await scratchRoot('seedhost-hoststats-dir-');
  const directoryId = await createIdentity();
  const service = new AccountService(path.join(root, 'directory'), directoryId);
  await service.listen({ host: '127.0.0.1', port: 0 });
  const endpoint = { ...service.endpoint, fingerprint: directoryId.fingerprint };
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Shared world' });
  const launch = async () => ({ executable: process.execPath, args: [fakeProcess, '--lifetime-ms=60000'] });
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), { resolveGroupLaunchProfile: launch });
  const member = new SeedHostApplication(path.join(root, 'member'), await createIdentity(), { resolveGroupLaunchProfile: launch });
  let host;
  t.after(async () => { setPeerRouteFallback(undefined); await member.close(); await owner.close(); await host?.stop(); await relay.close(); await service.close(); await rm(root, { recursive: true, force: true }); });
  await relay.open(); await relay.listen({ host: '127.0.0.1', port: 0 }); await owner.open(); await member.open();
  host = new DirectoryRelayHost(relay.identity, endpoint, socket => relay.injectConnection(socket), { pingMs: 1000 });
  host.start();
  await waitFor(() => host.status().state === 'online');
  await relay.setAdvertisedControlRoute({ host: UNREACHABLE, port: relay.endpoint.port });
  await relay.trust('Owner', owner.identity.fingerprint); await relay.setOwner(owner.identity.fingerprint);
  await owner.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), 'initial'); await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  setPeerRouteFallback(directoryRouteFallback(endpoint));
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Bob' });
  const pin = relay.identity.fingerprint;
  await owner.parkAtRelay(); await relay.settled();
  const splicesBefore = service.rendezvous.stats();
  await member.startGroup(pin, true);
  assert.equal((await member.getState()).server.state, 'running', 'the friend hosts through the directory');
  assert.ok(service.rendezvous.stats().splices >= 1, `the host session is a directory splice (${JSON.stringify(splicesBefore)})`);
  // A second friend on another network views the stats: also only reachable through the directory.
  const viewer = { fingerprint: pin, host: UNREACHABLE, port: relay.endpoint.port };
  const live = await waitFor(async () => { const r = await relayHostStats(owner.identity, viewer); return r.stats ? r : null; }, 30000);
  assert.equal(live.holderName, 'Bob');
  assert.equal(validHostStats(live.stats), true);
  await member.stopServer();
});

test('the first CPU reading after a long pause is never an hours-long average shown as live', async () => {
  const { MachineCpu } = await import('../dist/src/core/host-stats.js');
  let clock = 1_000_000, idle = 0, busy = 0;
  const cpu = new MachineCpu(() => [{ times: { idle, user: busy } }], () => clock);
  assert.equal(cpu.sample(), null, 'one reading gives no delta');
  // Nobody looked for half an hour while the PC idled; then 5 s at 80 % busy.
  clock += 30 * 60_000; idle += 30 * 60_000;
  clock += 5000; idle += 1000; busy += 4000;
  assert.equal(cpu.sample(), null, 'a reading after a long gap only starts a new measurement');
  clock += 5000; idle += 1000; busy += 4000;
  assert.equal(cpu.sample(), 80, 'the next one measures just the last few seconds');
});
