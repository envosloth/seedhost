import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { createSnapshot, materializeSnapshot, pruneBackupHistory, readSnapshot } from '../dist/src/core/snapshots.js';

const exec = promisify(execFile);

async function makeTmp(t, name) {
  const base = process.env.TMPDIR || path.resolve('.test-data');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(path.join(base, `seedhost-perf-${name}-`));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('warm Windows probe validates roots and reads live process metrics quickly and fails closed on junctions', { skip: process.platform !== 'win32', timeout: 30000 }, async (t) => {
  const probe = await import('../dist/src/core/windows-probe.js');
  t.after(() => probe.closeWindowsProbe());
  const root = await makeTmp(t, 'winprobe');
  const clean = path.join(root, 'clean');
  await mkdir(path.join(clean, 'world'), { recursive: true });
  await writeFile(path.join(clean, 'world', 'level.dat'), 'ok');

  // First call boots worker; subsequent warm calls must be fast.
  await probe.checkWindowsRoots([clean]);
  const t0 = performance.now();
  await probe.checkWindowsRoots([clean]);
  const warmRootsMs = performance.now() - t0;
  assert.ok(warmRootsMs < 150, `expected warm checkWindowsRoots < 150ms, got ${warmRootsMs.toFixed(1)}ms`);

  // Junction must be rejected fail-closed.
  const target = path.join(root, 'target');
  const linkDir = path.join(clean, 'linked');
  await mkdir(target);
  await symlink(target, linkDir, 'junction');
  await assert.rejects(probe.checkWindowsRoots([clean]), /reparse|safety/i);

  // Live process metrics via warm worker.
  await probe.readWindowsProcess(process.pid);
  const t1 = performance.now();
  const reading = await probe.readWindowsProcess(process.pid);
  const warmProcMs = performance.now() - t1;
  assert.equal(reading.pid, process.pid);
  assert.ok(reading.memoryBytes > 0);
  assert.ok(reading.cpuSeconds >= 0);
  assert.ok(reading.identity.length > 0);
  assert.ok(warmProcMs < 100, `expected warm readWindowsProcess < 100ms, got ${warmProcMs.toFixed(1)}ms`);
  await assert.rejects(probe.readWindowsProcess(0), /invalid|pid/i);
});

test('ephemeral and oversized server logs are excluded from managed snapshots while small logs and worlds are preserved', async (t) => {
  const snapshots = await import('../dist/src/core/snapshots.js');
  assert.equal(typeof snapshots.isEphemeralServerFile, 'function', 'isEphemeralServerFile must be exported');
  assert.equal(snapshots.isEphemeralServerFile('logs/2026-12-04-1.log.gz', 100), true);
  assert.equal(snapshots.isEphemeralServerFile('logs/latest.log', 2 * 1024 * 1024), true);
  assert.equal(snapshots.isEphemeralServerFile('logs/latest.log', 512), false);
  assert.equal(snapshots.isEphemeralServerFile('crash-reports/crash-1.txt', 200), true);
  assert.equal(snapshots.isEphemeralServerFile('debug/profile.txt', 200), true);
  assert.equal(snapshots.isEphemeralServerFile('world/level.dat', 5 * 1024 * 1024), false);

  const root = await makeTmp(t, 'ephemeral');
  const source = path.join(root, 'source');
  const store = path.join(root, 'store');
  const dest = path.join(root, 'dest');
  await mkdir(path.join(source, 'logs'), { recursive: true });
  await mkdir(path.join(source, 'crash-reports'), { recursive: true });
  await mkdir(path.join(source, 'world'), { recursive: true });
  await writeFile(path.join(source, 'world', 'level.dat'), 'world-bytes');
  await writeFile(path.join(source, 'logs', 'latest.log'), Buffer.alloc(2 * 1024 * 1024, 'L'));
  await writeFile(path.join(source, 'logs', '2026-12-04-1.log.gz'), 'gz-archive');
  await writeFile(path.join(source, 'logs', 'small.log'), 'tiny-log');
  await writeFile(path.join(source, 'crash-reports', 'crash.txt'), 'stacktrace');

  const manifest = await createSnapshot(source, store, null, { exclude: snapshots.isEphemeralServerFile });
  const paths = manifest.files.map((f) => f.path);
  assert.deepEqual(paths, ['logs/small.log', 'world/level.dat']);
  await materializeSnapshot(store, manifest.id, dest);
  assert.equal(await readFile(path.join(dest, 'world', 'level.dat'), 'utf8'), 'world-bytes');
  assert.equal(await readFile(path.join(dest, 'logs', 'small.log'), 'utf8'), 'tiny-log');
  await assert.rejects(stat(path.join(dest, 'logs', 'latest.log')), { code: 'ENOENT' });
});

test('guardOversizedServerLog trims multi-megabyte latest.log into a bounded tail file before launch', async (t) => {
  const snapshots = await import('../dist/src/core/snapshots.js');
  assert.equal(typeof snapshots.guardOversizedServerLog, 'function', 'guardOversizedServerLog must be exported');
  const root = await makeTmp(t, 'log-guard');
  const logsDir = path.join(root, 'logs');
  await mkdir(logsDir, { recursive: true });
  const latest = path.join(logsDir, 'latest.log');

  // Small log stays untouched.
  await writeFile(latest, 'hello world\n');
  const small = await snapshots.guardOversizedServerLog(root, { maxBytes: 1024 * 1024, tailBytes: 64 * 1024 });
  assert.equal(small.rotated, false);
  assert.equal(await readFile(latest, 'utf8'), 'hello world\n');

  // Oversized log is rotated and last tailBytes preserved.
  const prefix = Buffer.alloc(2 * 1024 * 1024, 'A');
  const marker = Buffer.from('\nEND-MARKER-LINE\n');
  await writeFile(latest, Buffer.concat([prefix, marker]));
  const big = await snapshots.guardOversizedServerLog(root, { maxBytes: 1024 * 1024, tailBytes: 64 * 1024 });
  assert.equal(big.rotated, true);
  await assert.rejects(stat(latest), { code: 'ENOENT' });
  const tail = await readFile(path.join(logsDir, 'latest-truncated-tail.log'), 'utf8');
  assert.ok(tail.endsWith('END-MARKER-LINE\n'));
  assert.ok(Buffer.byteLength(tail) <= 64 * 1024);
});

test('pruneBackupHistory detects object corruption in parallel verification and stays fast across multi-revision chains', async (t) => {
  const root = await makeTmp(t, 'prune-fast');
  const source = path.join(root, 'source');
  const store = path.join(root, 'store');
  await mkdir(source);
  for (let i = 0; i < 24; i++) await writeFile(path.join(source, `chunk-${i}.bin`), Buffer.alloc(4096, i));
  let head = null;
  for (let r = 0; r < 5; r++) {
    await writeFile(path.join(source, 'chunk-0.bin'), `rev-${r}`);
    head = (await createSnapshot(source, store, head)).id;
  }
  const t0 = performance.now();
  const pruned = await pruneBackupHistory(store, head, []);
  const elapsedMs = performance.now() - t0;
  assert.equal(pruned.snapshotsRemoved, 4);
  assert.ok(elapsedMs < 3000, `expected pruneBackupHistory < 3000ms, got ${elapsedMs.toFixed(1)}ms`);

  // Verify integrity check still fails closed on a corrupted object whose older copy pruning would delete.
  await writeFile(path.join(source, 'chunk-0.bin'), 'rev-next');
  head = (await createSnapshot(source, store, head)).id;
  const latest = await readSnapshot(store, head);
  const targetHash = latest.files.find((file) => file.path === 'chunk-0.bin').hash;
  await writeFile(path.join(store, 'objects', targetHash), 'CORRUPTED');
  await assert.rejects(pruneBackupHistory(store, head, []), /integrity|mismatch/i);
});

test('Group Start fast-paths when this PC already holds matching local ownership', { timeout: 30000 }, async (t) => {
  const root = await makeTmp(t, 'group-fast-start');
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Fast Group' });
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), {
    resolveGroupLaunchProfile: async () => ({ executable: process.execPath, args: [path.resolve('tools/fake-java-server.mjs'), '--lifetime-ms=30000'] }),
  });
  t.after(async () => { await owner.close(); await relay.close(); });
  await relay.open(); await relay.listen(); await owner.open();
  await relay.trust('Owner', owner.identity.fingerprint);
  await relay.setOwner(owner.identity.fingerprint);
  await owner.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), 'fast-start-world');
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'server-port=0\n');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  await owner.parkAtRelay();
  await owner.claimFromRelay();
  await relay.settled();

  const beforeDir = (await owner.getState()).server.serverDir;
  const beforeGen = (await owner.getState()).server.ownership.generation;
  await owner.startGroup(relay.identity.fingerprint, true);
  const running = (await owner.getState()).server;
  assert.equal(running.state, 'running');
  assert.equal(running.serverDir, beforeDir, 'local owner fast-path should reuse existing serverDir without full re-download/copy');
  assert.equal(running.ownership.generation, beforeGen, 'local owner fast-path should not unnecessarily bump generation via park+claim');
  await owner.stopServer();
});

test('O(1) per-server log ring buffer preserves last 1000 lines per server and emits push events', async (t) => {
  const root = await makeTmp(t, 'ring-buffer');
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity());
  t.after(() => app.close());
  await app.open();
  const events = [];
  const unsub = app.onEvent((ev) => events.push(ev));
  for (let i = 0; i < 1250; i++) app.log(`line-${i}`, 'srv-a');
  app.log('isolated-b', 'srv-b');
  unsub();
  app.log('after-unsub', 'srv-a');
  const logsA = app.serverLogs('srv-a');
  const logsB = app.serverLogs('srv-b');
  assert.equal(logsA.length, 1000);
  assert.equal(logsA[0], 'line-251');
  assert.equal(logsA[999], 'after-unsub');
  assert.deepEqual(logsB, ['isolated-b']);
  assert.equal(events.filter((e) => e.type === 'log' && e.serverId === 'srv-a').length, 1250);
  assert.equal(events.filter((e) => e.type === 'log' && e.serverId === 'srv-b').length, 1);
});

test('resolveJavaAotArgs skips non-Java executables and manages Java 25 AOT cache lifecycle', async (t) => {
  const { resolveJavaAotArgs } = await import('../dist/src/core/java-aot.js');
  const root = await makeTmp(t, 'aot');
  const serverDir = path.join(root, 'server');
  const cacheRoot = path.join(root, 'aot-cache');
  await mkdir(path.join(serverDir, 'mods'), { recursive: true });
  await writeFile(path.join(serverDir, 'server.jar'), 'fake-jar-content');

  // Non-Java executable (e.g. node test fixtures) must never get JVM AOT flags.
  const nodePlan = await resolveJavaAotArgs({ cacheRoot, serverDir, executable: process.execPath, args: ['-jar', 'server.jar', 'nogui'] });
  assert.equal(nodePlan.mode, 'none');
  assert.deepEqual(nodePlan.args, ['-jar', 'server.jar', 'nogui']);

  // If a real Java 25+ runtime is present on this host, verify: never record -> use an existing cache -> mod change.
  const java25 = process.env.SEEDHOST_JAVA25 || (process.env.APPDATA ? path.join(process.env.APPDATA, 'SeedHost', 'runtimes', 'java-runtime-epsilon', 'bin', 'java.exe') : '');
  const hasJava25 = Boolean(java25) && await stat(java25).then(() => true, () => false);
  if (hasJava25) {
    // Recording a cache makes Java write it at exit, which made that Stop 5-19 s slower: launches never record one.
    const first = await resolveJavaAotArgs({ cacheRoot, serverDir, executable: java25, args: ['-Xmx1G', '-jar', 'server.jar', 'nogui'] });
    assert.equal(first.mode, 'none');
    assert.deepEqual(first.args, ['-Xmx1G', '-jar', 'server.jar', 'nogui']);
    assert.ok(first.aotPath && first.aotPath.startsWith(cacheRoot));
    assert.ok(!first.args.some((arg) => /AOTCacheOutput|AOTMode=record|AOTConfiguration/.test(arg)));

    // A cache that already exists (made by an earlier version) is still used: AOTMode=auto + AOTCache.
    await mkdir(cacheRoot, { recursive: true });
    await writeFile(first.aotPath, 'cached-bytes');
    const second = await resolveJavaAotArgs({ cacheRoot, serverDir, executable: java25, args: ['-Xmx1G', '-jar', 'server.jar', 'nogui'] });
    assert.equal(second.mode, 'use');
    assert.equal(second.aotPath, first.aotPath);
    assert.ok(second.args.includes('-XX:AOTMode=auto'));
    assert.ok(second.args.includes(`-XX:AOTCache=${first.aotPath}`));

    // Adding a mod changes the cache fingerprint so stale classes are never loaded (and nothing new is recorded).
    await writeFile(path.join(serverDir, 'mods', 'lithium.jar'), 'mod-v1');
    const third = await resolveJavaAotArgs({ cacheRoot, serverDir, executable: java25, args: ['-Xmx1G', '-jar', 'server.jar', 'nogui'] });
    assert.equal(third.mode, 'none');
    assert.notEqual(third.aotPath, first.aotPath);
    assert.deepEqual(third.args, ['-Xmx1G', '-jar', 'server.jar', 'nogui']);
  }
});

test('Windows probe keeps event loop alive during active request and releases cleanly on idle', async (t) => {
  if (process.platform !== 'win32') return;
  const { spawn } = await import('node:child_process');
  const root = await makeTmp(t, 'probe-ref');
  await writeFile(path.join(root, 'a.txt'), 'ok');
  const script = `import { checkWindowsRoots } from './dist/src/core/windows-probe.js'; await checkWindowsRoots([${JSON.stringify(root)}]); console.log('PROBE_OK');`;
  const res = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => { child.kill(); reject(new Error('probe subprocess hung on idle')); }, 20_000);
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
  assert.equal(res.code, 0, `expected exit 0, got ${res.code}: ${res.err}`);
  assert.match(res.out, /PROBE_OK/);
});
