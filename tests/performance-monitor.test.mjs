import test from 'node:test';
import assert from 'node:assert/strict';
import * as hostStats from '../dist/src/core/host-stats.js';
import * as metrics from '../dist/src/core/server-metrics.js';
import * as tickHealth from '../dist/src/core/tick-health.js';
import { readFile } from 'node:fs/promises';
import { validateCall } from '../dist/src/core/ipc-policy.js';
const { TickHealthTracker } = tickHealth;
const isTickProbeLine = line => { assert.equal(typeof tickHealth.isTickProbeLine, 'function', 'isTickProbeLine is exported'); return tickHealth.isTickProbeLine(line); };

// Performance monitor accuracy: the math and the compact live-stats record shared by local and remote hosting.
// Pure functions with fake samples only; tests/performance-monitor-live.test.mjs runs two real apps through a relay.

test('server CPU is the process tree’s share of the whole PC: per-core percent ÷ logical cores, 0..100', () => {
  const { serverCpuShare } = hostStats;
  assert.equal(typeof serverCpuShare, 'function');
  assert.equal(serverCpuShare(200, 8), 25, 'two busy cores of eight is a quarter of the PC');
  assert.equal(serverCpuShare(50, 1), 50);
  assert.equal(serverCpuShare(1600, 16), 100);
  assert.equal(serverCpuShare(1700, 16), 100, 'clamped: a sampling hiccup never reads over 100 %');
  assert.equal(serverCpuShare(12.345, 4), 3.1, 'one decimal');
  for (const bad of [null, -1, Number.NaN]) assert.equal(serverCpuShare(bad, 8), null);
  for (const cores of [0, -2, Number.NaN, 1.5]) assert.equal(serverCpuShare(100, cores), null, `cores ${cores}`);
});

test('the configured maximum memory comes from the launch -Xmx, in MiB', () => {
  const { parseMaxHeapMiB } = hostStats;
  assert.equal(typeof parseMaxHeapMiB, 'function');
  assert.equal(parseMaxHeapMiB(['-Xms1G', '-Xmx4G', '-jar', 'server.jar', 'nogui']), 4096);
  assert.equal(parseMaxHeapMiB(['-Xmx6144M', '-jar', 'server.jar']), 6144);
  assert.equal(parseMaxHeapMiB(['-Xmx3072m', '@libraries/net/neoforged/win_args.txt']), 3072);
  assert.equal(parseMaxHeapMiB(['-Xmx2097152k']), 2048);
  assert.equal(parseMaxHeapMiB(['-Xmx1073741824']), 1024, 'plain bytes');
  assert.equal(parseMaxHeapMiB(['-Xmx2G', '-Xmx3G', '-jar', 's.jar']), 3072, 'the JVM uses the last one');
  assert.equal(parseMaxHeapMiB(['-jar', 'server.jar', '-Xmx9G']), null, 'after -jar it is a Minecraft argument, not a JVM limit');
  assert.equal(parseMaxHeapMiB(['-jar', 'server.jar']), null);
  assert.equal(parseMaxHeapMiB(['-Xmxlots']), null);
  assert.equal(parseMaxHeapMiB(undefined), null);
});

test('process-tree CPU: sums every member’s CPU over the window; exits, new children and PID reuse are honest', () => {
  const { treeCpuPercent } = metrics;
  assert.equal(typeof treeCpuPercent, 'function');
  const java = (cpuSeconds, uptimeSeconds = 100) => ({ pid: 10, identity: 'java@1', cpuSeconds, uptimeSeconds, memoryBytes: 1 });
  const child = (cpuSeconds, uptimeSeconds, identity = 'child@1') => ({ pid: 11, identity, cpuSeconds, uptimeSeconds, memoryBytes: 1 });
  // 2 s window: java used 3 CPU-seconds and its child 1 → 4 CPU-seconds / 2 s = 200 % of one core.
  assert.equal(treeCpuPercent([java(10), child(5, 50)], [java(13), child(6, 52)], 2000), 200);
  // The child exited during the window: only what we can measure for the members still present.
  assert.equal(treeCpuPercent([java(10), child(5, 50)], [java(12)], 2000), 100);
  // A child born inside the window counts all of its CPU time.
  assert.equal(treeCpuPercent([java(10)], [java(11), child(0.5, 1)], 2000), 75);
  // A member first seen but older than the window has no baseline: it is left out rather than over-counted.
  assert.equal(treeCpuPercent([java(10)], [java(11), child(40, 500)], 2000), 50);
  // Same PID, different process (identity changed): never a delta across two processes.
  assert.equal(treeCpuPercent([java(10), child(5, 50)], [java(11), child(1, 1.5, 'child@2')], 2000), 100);
  // A different root (the server restarted) or no elapsed time: no measurement.
  assert.equal(treeCpuPercent([java(10)], [{ ...java(1), identity: 'java@2' }], 2000), null);
  assert.equal(treeCpuPercent([java(10)], [java(11)], 0), null);
  assert.equal(treeCpuPercent([], [java(11)], 1000), null);
});

test('ServerMetrics samples the whole process tree: memory is the sum, CPU the tree delta, uptime the server’s own', async () => {
  let clock = 0;
  const trees = [
    [{ pid: 4242, identity: 'root', cpuSeconds: 10, memoryBytes: 2048 * 1048576, uptimeSeconds: 60 }, { pid: 4243, identity: 'helper', cpuSeconds: 1, memoryBytes: 64 * 1048576, uptimeSeconds: 59 }],
    [{ pid: 4242, identity: 'root', cpuSeconds: 12, memoryBytes: 2100 * 1048576, uptimeSeconds: 62 }, { pid: 4243, identity: 'helper', cpuSeconds: 2, memoryBytes: 64 * 1048576, uptimeSeconds: 61 }],
  ];
  let call = 0;
  const sampler = new metrics.ServerMetrics({ testOnly: { readProcessTree: async pid => { assert.equal(pid, 4242); return trees[Math.min(call++, trees.length - 1)]; }, monotonicNow: () => clock } });
  const first = await sampler.sample(4242);
  assert.equal(first.memoryMiB, 2112, 'java plus its child');
  assert.equal(first.processCount, 2);
  assert.equal(first.uptimeSeconds, 60, 'the server’s own start, not a child’s');
  assert.equal(first.cpuPercent, null);
  clock += 2000;
  const second = await sampler.sample(4242);
  assert.equal(second.cpuPercent, 150, '3 CPU-seconds over 2 s');
  assert.equal(second.memoryMiB, 2164);
});

test('ServerMetrics re-reads at a one-second cadence: a sample is reused for at most half a second', async () => {
  let clock = 0, reads = 0;
  const sampler = new metrics.ServerMetrics({ testOnly: { readProcess: async pid => { reads++; return { pid, cpuSeconds: reads, memoryBytes: 1048576, uptimeSeconds: 5, identity: 'x' }; }, monotonicNow: () => clock } });
  await sampler.sample(77); clock += 300; await sampler.sample(77);
  assert.equal(reads, 1, 'two viewers in the same instant share one read');
  clock += 700; const next = await sampler.sample(77);
  assert.equal(reads, 2, 'a 1 s refresh gets a fresh reading');
  assert.equal(next.cpuPercent, 100);
});

test('on this OS a real server process’s child is measured with it (two-level process tree)', { timeout: 30_000 }, async t => {
  const { spawn } = await import('node:child_process');
  // A "server" that starts a helper process holding ~64 MiB; neither is Java or Minecraft.
  const helper = 'const b = Buffer.alloc(64 * 1048576, 1); setInterval(() => b[0]++, 1000);';
  const server = `const { spawn } = require('node:child_process'); const c = spawn(process.execPath, ['-e', ${JSON.stringify(helper)}], { stdio: 'ignore' }); console.log('child ' + c.pid); setInterval(() => {}, 1000);`;
  const root = spawn(process.execPath, ['-e', server], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  let childPid = null;
  t.after(() => { try { if (childPid) process.kill(childPid); } catch {} try { root.kill(); } catch {} });
  childPid = await new Promise((resolve, reject) => { root.stdout.on('data', d => { const m = /child (\d+)/.exec(String(d)); if (m) resolve(Number(m[1])); }); root.once('exit', () => reject(new Error('fixture exited'))); });
  await new Promise(r => setTimeout(r, 1500));
  const sampler = new metrics.ServerMetrics();
  const tree = await sampler.sample(root.pid);
  assert.equal(tree.error, null);
  assert.equal(tree.pid, root.pid);
  assert.equal(tree.processCount, 2, 'the server and its helper');
  const alone = await new metrics.ServerMetrics().sample(childPid);
  assert.ok(tree.memoryMiB >= alone.memoryMiB + 10, `tree ${tree.memoryMiB} MiB includes the helper’s ${alone.memoryMiB} MiB`);
});

test('live stats: one exact record for local and remote, with server CPU, the -Xmx scale, TPS and MSPT', () => {
  const { LIVE_STATS_KEYS, validLiveStats, liveStatsRecord, encodeLiveStats, decodeLiveStats, legacyHostStats, liveFromLegacy, validHostStats } = hostStats;
  assert.ok(Array.isArray(LIVE_STATS_KEYS));
  const live = liveStatsRecord({ cpuPercent: 34.56, memoryUsedMiB: 12000.4, memoryTotalMiB: 32000, serverMemoryMiB: 3100.7, playersOnline: 3, playersMax: 20, uptimeSeconds: 3600.9,
    serverCpuPercent: 12.34, serverMemoryMaxMiB: 6144, tps: 19.87, mspt: 23.456 });
  assert.deepEqual(live, { cpuPercent: 34.6, memoryUsedMiB: 12000, memoryTotalMiB: 32000, serverMemoryMiB: 3101, playersOnline: 3, playersMax: 20, uptimeSeconds: 3601,
    serverCpuPercent: 12.3, serverMemoryMaxMiB: 6144, tps: 19.9, mspt: 23.5 });
  assert.equal(validLiveStats(live), true);
  assert.equal(validLiveStats({ ...live, tps: 25 }), false, 'a server never ticks faster than 20 TPS');
  assert.equal(validLiveStats({ ...live, serverCpuPercent: 140 }), false, 'server CPU is a share of the whole PC');
  assert.equal(validLiveStats({ ...live, hostname: 'bob-pc' }), false, 'numbers only, exact keys');
  // A compact positional frame: much smaller than the keyed JSON.
  const frame = encodeLiveStats(live);
  assert.ok(Array.isArray(frame) && frame.length === LIVE_STATS_KEYS.length);
  assert.ok(JSON.stringify(frame).length < JSON.stringify(live).length / 2, `compact frame ${JSON.stringify(frame)}`);
  assert.deepEqual(decodeLiveStats(frame), live);
  for (const bad of [null, [], [1, 2], 'x', [...frame, 1], frame.map(() => 'a')]) assert.equal(decodeLiveStats(bad), null, JSON.stringify(bad));
  // Older apps still read and send the original seven numbers.
  const legacy = legacyHostStats(live);
  assert.equal(validHostStats(legacy), true);
  assert.deepEqual(liveFromLegacy(legacy), { ...legacy, serverCpuPercent: null, serverMemoryMaxMiB: null, tps: null, mspt: null });
});

test('cadence: the host publishes about every second while someone watches, and stops soon after they leave', () => {
  assert.ok(hostStats.HOST_STATS_INTERVAL_MS >= 1000 && hostStats.HOST_STATS_INTERVAL_MS <= 2000, `interval ${hostStats.HOST_STATS_INTERVAL_MS}`);
  assert.ok(hostStats.HOST_STATS_DEMAND_MS <= 10000 && hostStats.HOST_STATS_DEMAND_MS >= 3 * hostStats.HOST_STATS_SIGNAL_MS, `demand ${hostStats.HOST_STATS_DEMAND_MS}`);
  assert.ok(hostStats.HOST_STATS_MIN_ASK_MS > 0 && hostStats.HOST_STATS_MIN_ASK_MS < 1000, 'each viewer is rate-limited below its own refresh rate');
  assert.ok(hostStats.TICK_PROBE_INTERVAL_MS >= 5000 && hostStats.TICK_PROBE_INTERVAL_MS <= 15000, 'TPS is asked for at a sane cadence');
});

test('TPS / MSPT: vanilla tick query, Forge and NeoForge tps are parsed; their lines are recognised for hiding', () => {
  const tick = new TickHealthTracker();
  const vanilla = ['[12:00:00] [Server thread/INFO]: The game is running normally', '[12:00:00] [Server thread/INFO]: Target tick rate: 20.0 per second.', 'Average time per tick: 23.4ms (Target: 50.0ms)',
    '[12:00:00] [Server thread/INFO]: Percentiles: P50: 20.1ms P95: 30.2ms P99: 41.0ms, sample: 100'];
  for (const line of vanilla) { tick.ingestLine(line, 1000); assert.equal(isTickProbeLine(line), true, line); }
  assert.equal(tick.snapshot(true).mspt, 23.4); assert.equal(tick.snapshot(true).tps1m, 20);
  const lagging = new TickHealthTracker();
  lagging.ingestLine('Average time per tick: 80.0ms (Target: 50.0ms)', 1); assert.equal(lagging.snapshot(true).tps1m, 12.5);
  const forge = new TickHealthTracker();
  forge.ingestLine('[12:00:00] [Server thread/INFO] [minecraft/MinecraftServer]: Overall: Mean tick time: 12.500 ms. Mean TPS: 20.000', 5);
  assert.equal(forge.snapshot(true).mspt, 12.5); assert.equal(forge.snapshot(true).tps1m, 20);
  const neo = new TickHealthTracker();
  neo.ingestLine('[12:00:00] [Server thread/INFO] [minecraft/MinecraftServer]: Overall: 18.2 TPS (54.9 ms/tick)', 5);
  assert.equal(neo.snapshot(true).tps1m, 18.2); assert.equal(neo.snapshot(true).mspt, 54.9);
  assert.equal(isTickProbeLine('[12:00:00] [Server thread/INFO] [minecraft/MinecraftServer]: Dim minecraft:overworld (minecraft:overworld): Mean tick time: 3.1 ms. Mean TPS: 20.000'), true);
  assert.equal(isTickProbeLine('[12:00:00] [Server thread/INFO]: §6TPS from last 1m, 5m, 15m: §a20.0, §a20.0, §a20.0'), true);
  assert.equal(isTickProbeLine('[12:00:00] [Server thread/INFO]: Unknown or incomplete command, see below for error'), true);
  assert.equal(isTickProbeLine('[12:00:00] [Server thread/INFO]: tick query<--[HERE]'), true);
  for (const line of ['[12:00:00] [Server thread/INFO]: Steve joined the game', '[12:00:00] [Server thread/WARN]: Can\'t keep up! Is the server overloaded? Running 2500ms or 50 ticks behind', '<Steve> tick query please']) {
    assert.equal(isTickProbeLine(line), false, line);
  }
});

test('IPC: the Performance tab’s one-second reading takes exactly one server id and is forwarded by preload and main', async () => {
  const url = 'file:///seedhost/index.html', ctx = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
  const call = (method, payload) => validateCall(method, payload, url, url, ctx);
  assert.deepEqual(call('getServerPerformance', { id: 'a'.repeat(32) }), { id: 'a'.repeat(32) });
  for (const bad of [undefined, {}, { id: '../x' }, { id: 'a'.repeat(32), extra: 1 }]) assert.throws(() => call('getServerPerformance', bad));
  const preload = await readFile(new URL('../apps/desktop/preload.cts', import.meta.url), 'utf8');
  const main = await readFile(new URL('../apps/desktop/main.ts', import.meta.url), 'utf8');
  assert.match(preload, /'getServerPerformance'/);
  assert.match(main, /case 'getServerPerformance':return backend\.getServerPerformance\(p\.id\);/);
});
