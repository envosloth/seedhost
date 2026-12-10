import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { totalmem } from 'node:os';
import path from 'node:path';
import { createIdentity, listenPeer, readFrame, writeFrame, connectPeer } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';
import * as relayClient from '../dist/src/core/relay-client.js';
import * as hostStats from '../dist/src/core/host-stats.js';

// Two real SeedHost apps and a real group relay in one process, over pinned loopback TLS. Bob (the member) hosts the
// group world; the owner views it. The "Minecraft server" is tools/fake-java-server.mjs (NOT Java or Minecraft): it
// answers `tick query` like vanilla when started with --tick-reply. Bob's whole-PC CPU and memory are stand-ins (the
// apps share one real PC here), so the viewer can only show them if they really came from Bob.
const fakeProcess = path.resolve('tools/fake-java-server.mjs');
const waitFor = async (check, ms = 10000) => { const end = Date.now() + ms; let value; while (!(value = await check())) { if (Date.now() > end) throw new Error('timed out waiting'); await new Promise(r => setTimeout(r, 100)); } return value; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function scratchRoot(prefix) {
  const scratch = process.env.TMPDIR;
  assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
  return mkdtemp(path.join(scratch, prefix));
}
// Bob's PC: 16 logical cores, 25 % busy overall, 64 GiB with 40 000 MiB in use. Nothing like this test machine.
function bobsMachine() {
  let idle = 0, user = 0;
  return {
    cores: 16,
    cpus: () => { idle += 750; user += 250; return Array.from({ length: 16 }, () => ({ times: { idle: idle / 16, user: user / 16, sys: 0, nice: 0, irq: 0 } })); },
    memory: () => ({ memoryUsedMiB: 40000, memoryTotalMiB: 65536 }),
  };
}

async function hostingMember(t, { memberArgs = ['--tick-reply', '--mspt=12.5'] } = {}) {
  const root = await scratchRoot('seedhost-perf-');
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Shared world' });
  const args = [fakeProcess, '--lifetime-ms=90000', ...memberArgs];
  const launch = async () => ({ executable: process.execPath, args });
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), { resolveGroupLaunchProfile: launch });
  const member = new SeedHostApplication(path.join(root, 'member'), await createIdentity(), { resolveGroupLaunchProfile: launch, hostMachine: bobsMachine() });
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
  await member.saveProfile({ executable: process.execPath, args });
  await member.startGroup(pin, true);
  const recovery = await member.groupRecoveryStatus();
  const ownerServerId = (await owner.getState()).server.id, memberServerId = (await member.getState()).server.id;
  return { root, owner, member, relay, pin, ownerServerId, memberServerId, revision: recovery.admission.revision,
    remote: { fingerprint: pin, host: relay.endpoint.host, port: relay.endpoint.port } };
}

test('the viewer’s Performance numbers are the HOST’s: its PC, its server CPU share, memory, TPS/MSPT and uptime', { timeout: 120000 }, async t => {
  const { owner, member, ownerServerId, memberServerId } = await hostingMember(t);
  assert.equal(typeof member.getServerPerformance, 'function', 'one local performance reading for the Performance tab');
  const asked = Date.now();
  // The viewer polls about once a second, like the open Performance tab.
  let view = null;
  while (Date.now() - asked < 15000) {
    view = await owner.groupHostStats(ownerServerId);
    if (view.stats && view.stats.tps !== null && view.stats.cpuPercent !== null && view.stats.serverCpuPercent !== null) break;
    await sleep(1000);
  }
  assert.ok(view?.stats, 'stats arrived');
  // Bob's PC, not the viewer's own.
  assert.equal(view.stats.memoryTotalMiB, 65536, `Bob's 64 GiB, not this PC's ${Math.round(totalmem() / 1048576)} MiB`);
  assert.equal(view.stats.memoryUsedMiB, 40000);
  assert.equal(view.stats.cpuPercent, 25, 'Bob’s whole-PC CPU');
  // Server CPU is its own number, a share of Bob's whole PC (16 cores), never the PC total under another label.
  assert.equal(typeof view.stats.serverCpuPercent, 'number');
  assert.ok(view.stats.serverCpuPercent >= 0 && view.stats.serverCpuPercent <= 100 / 16 + 0.1, `one fixture process on 16 cores: ${view.stats.serverCpuPercent}%`);
  // The server's own tick speed, from the server.
  assert.equal(view.stats.mspt, 12.5); assert.equal(view.stats.tps, 20);
  // The same reading Bob's own Performance tab shows.
  const local = await member.getServerPerformance(memberServerId);
  assert.equal(local.serverId, memberServerId);
  assert.equal(hostStats.validLiveStats(local.stats), true, JSON.stringify(local.stats));
  assert.equal(local.stats.memoryTotalMiB, 65536); assert.equal(local.stats.mspt, 12.5);
  assert.ok(local.stats.serverMemoryMiB > 0 && Math.abs(view.stats.serverMemoryMiB - local.stats.serverMemoryMiB) <= local.stats.serverMemoryMiB * 0.25,
    `server memory: viewer ${view.stats.serverMemoryMiB} MiB vs host ${local.stats.serverMemoryMiB} MiB`);
  assert.equal(local.stats.serverMemoryMaxMiB, view.stats.serverMemoryMaxMiB, 'the same -Xmx scale on both sides (none for the fixture)');
  // Uptime counts from the server's start on Bob's PC: the viewer's value plus its age matches Bob's.
  const fresh = await owner.groupHostStats(ownerServerId);
  const viewerUptime = fresh.stats.uptimeSeconds + fresh.statsAgeMs / 1000;
  assert.ok(Math.abs(viewerUptime - local.stats.uptimeSeconds) <= 2, `uptime: viewer ${viewerUptime}s vs host ${local.stats.uptimeSeconds}s`);
  // Live: while someone watches, every reading is at most about two seconds old.
  for (let i = 0; i < 5; i++) {
    await sleep(1000);
    const next = await owner.groupHostStats(ownerServerId);
    assert.ok(next.statsAgeMs <= 2500, `reading ${i} is ${next.statsAgeMs} ms old`);
  }
  // The TPS questions never reach Bob's Console.
  const logs = (await member.getState()).logs.join('\n');
  assert.doesNotMatch(logs, /Average time per tick|Target tick rate|Percentiles: P50|The game is running/);
});

test('the host stops publishing (and asking the server for TPS) soon after nobody watches', { timeout: 120000 }, async t => {
  const { owner, member, ownerServerId } = await hostingMember(t);
  await waitFor(async () => (await owner.groupHostStats(ownerServerId)).stats, 8000);
  const { demandMs, intervalMs } = member.hostStatsTiming();
  assert.equal(intervalMs, hostStats.HOST_STATS_INTERVAL_MS); assert.equal(demandMs, hostStats.HOST_STATS_DEMAND_MS);
  await sleep(demandMs + intervalMs + 1500);
  const settled = member.hostStatsPublished(), probes = member.tickProbesSent();
  await sleep(intervalMs * 3);
  assert.equal(member.hostStatsPublished(), settled, 'nothing published while nobody watches');
  assert.equal(member.tickProbesSent(), probes, 'and the server is not asked for its TPS');
  // The viewer sees an aging reading, labelled by its age rather than shown as live.
  const aged = await owner.groupHostStats(ownerServerId);
  assert.ok(aged.statsAgeMs >= intervalMs * 3, `age ${aged.statsAgeMs}`);
});

test('mixed versions: a newer viewer still gets the seven numbers from an older relay; a newer relay accepts an older host', { timeout: 60000 }, async t => {
  assert.equal(typeof relayClient.relayLiveStats, 'function', 'the newer viewer call');
  const legacy = { cpuPercent: 40, memoryUsedMiB: 4000, memoryTotalMiB: 8000, serverMemoryMiB: 1500, playersOnline: 3, playersMax: 10, uptimeSeconds: 99 };
  const viewer = await createIdentity(), oldRelay = await createIdentity();
  const ops = [];
  const server = await listenPeer(oldRelay, [viewer.fingerprint], async socket => {
    socket.on('error', () => {});
    const request = await readFrame(socket);
    ops.push(request.op);
    // What an older relay answers: it does not know the newer op.
    if (request.op !== 'host-stats') { await writeFrame(socket, { type: 'error', message: 'Unsupported relay request; both ends must run the same SeedHost alpha' }); return; }
    await writeFrame(socket, { type: 'relay-host-stats', hosting: true, holder: 'b'.repeat(64), holderName: 'Bob', hostingForMs: 5000, endpoint: null, stats: legacy, statsAgeMs: 700 });
  }, { host: '127.0.0.1', port: 0 });
  t.after(() => server.close());
  const peer = { fingerprint: oldRelay.fingerprint, host: server.host, port: server.port };
  const first = await relayClient.relayLiveStats(viewer, peer);
  assert.deepEqual(first.stats, hostStats.liveFromLegacy(legacy), 'the four newer numbers are unknown, never zero');
  assert.equal(first.holderName, 'Bob'); assert.equal(first.statsAgeMs, 700);
  await relayClient.relayLiveStats(viewer, peer);
  assert.deepEqual(ops, ['host-stats-2', 'host-stats', 'host-stats'], 'the older relay is remembered; no refused request every second');

  // A newer relay and an older host that sends only the seven numbers.
  const { owner, member, remote, revision } = await hostingMember(t);
  const socket = await connectPeer(member.identity, remote.fingerprint, remote.host, remote.port);
  socket.on('error', () => {}); t.after(() => socket.destroy());
  await writeFrame(socket, { ...relayClient.relayRequest('host-running'), ...revision });
  assert.equal((await readFrame(socket)).type, 'relay-host-accepted');
  await writeFrame(socket, { type: 'host-stats', stats: legacy });
  await sleep(150);
  const fromOldHost = await relayClient.relayLiveStats(owner.identity, remote);
  assert.deepEqual(fromOldHost.stats, hostStats.liveFromLegacy(legacy));
  // The newer relay advertises the compact frame right after the ordinary demand signal (older hosts ignore it).
  assert.deepEqual(await readFrame(socket), { type: 'stats-wanted' });
  assert.deepEqual(await readFrame(socket), { type: 'stats-wanted-2' });
  const live = { ...hostStats.liveFromLegacy(legacy), serverCpuPercent: 7.5, serverMemoryMaxMiB: 4096, tps: 19.5, mspt: 31.2 };
  await writeFrame(socket, { type: 'host-stats-2', s: hostStats.encodeLiveStats(live) });
  await writeFrame(socket, { type: 'host-stats-2', s: hostStats.encodeLiveStats({ ...live, tps: 99 }) });
  await sleep(hostStats.HOST_STATS_MIN_ASK_MS + 50);
  const compact = await relayClient.relayLiveStats(owner.identity, remote);
  assert.deepEqual(compact.stats, live, 'only the valid compact frame is kept');
  // Older viewers asking the original op still get exactly the seven numbers.
  const old = await relayClient.relayHostStats(owner.identity, remote);
  assert.deepEqual(old.stats, legacy);
  // Each viewer is rate-limited well below its one-second refresh.
  const burst = await Promise.allSettled([relayClient.relayLiveStats(owner.identity, remote), relayClient.relayLiveStats(owner.identity, remote), relayClient.relayLiveStats(owner.identity, remote)]);
  assert.ok(burst.some(r => r.status === 'rejected' && /too often/i.test(r.reason.message)), 'a burst from one viewer is refused');
  await sleep(hostStats.HOST_STATS_MIN_ASK_MS + 50);
  assert.ok((await relayClient.relayLiveStats(owner.identity, remote)).stats);
});
