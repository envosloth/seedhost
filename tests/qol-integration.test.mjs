import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { validateCall } from '../dist/src/core/ipc-policy.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { readZip } from '../dist/src/core/zip.js';

const scratch = process.env.TMPDIR;
assert.ok(scratch, 'Tests require TMPDIR');

const url = 'file:///seedhost/index.html';
const context = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
const invoke = (method, payload) => validateCall(method, payload, url, url, context);
const id = 'a'.repeat(32);
const snapHash = 'c'.repeat(64);

async function mainHarness(backend, confirm) {
  const source = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  const start = source.indexOf("ipcMain.handle('seedhost:call',");
  const end = source.indexOf('tray = new Tray(', start);
  assert.ok(start >= 0 && end > start, 'real main IPC registration is present');
  const mainFrame = { url }, window = { webContents: { id: 1, mainFrame } };
  let handler;
  new Function('ipcMain', 'validateCall', 'backend', 'confirm', 'window', 'rendererUrl', source.slice(start, end))(
    { handle(_channel, callback) { handler = callback; } },
    validateCall,
    backend,
    confirm,
    window,
    url,
  );
  return (method, payload) => handler({ sender: { id: 1 }, senderFrame: mainFrame }, method, payload);
}

/** Distinct ports that are free right now on every interface (the server's own preflight binds 0.0.0.0). */
async function freePorts(count) {
  const servers = [];
  try {
    for (let i = 0; i < count; i++) {
      const server = createServer();
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '0.0.0.0', resolve); });
      servers.push(server);
    }
    return servers.map(server => server.address().port);
  } finally {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(() => resolve()))));
  }
}

async function createAppFixture(t) {
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(path.join(scratch, 'seedhost-qol-int-'));
  const sourceA = path.join(root, 'source-a');
  const sourceB = path.join(root, 'source-b');
  await mkdir(path.join(sourceA, 'logs'), { recursive: true });
  await mkdir(path.join(sourceB, 'logs'), { recursive: true });
  await writeFile(path.join(sourceA, 'eula.txt'), 'eula=true\n');
  // Ports the OS hands out as free: other suites run in parallel and use the default 25565, and a random pick can
  // land in a range Windows reserves (listen then fails with EACCES).
  const [portA, portB] = await freePorts(2);
  await writeFile(path.join(sourceA, 'server.properties'), `motd=World A\nserver-port=${portA}\n`);
  await writeFile(path.join(sourceA, 'world.txt'), 'initial-world-data');
  await writeFile(path.join(sourceB, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(sourceB, 'server.properties'), `motd=World B\nserver-port=${portB}\n`);
  const identity = await createIdentity();
  const profileDir = path.join(root, 'profile');
  const app = new SeedHostApplication(profileDir, identity);
  await app.open();
  await app.importExisting(sourceA, true);
  const serverA = (await app.getState()).server;
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  return { root, profileDir, sourceA, sourceB, identity, app, serverA };
}

test('ipc-policy validates all 15 new Wave 4 methods, 6 server loaders, and preload allowlist', async () => {
  const preload = await readFile(new URL('../apps/desktop/preload.cts', import.meta.url), 'utf8');
  const validCalls = [
    ['saveAppHostingPrefs', { startMinimizedToTray: true }],
    ['saveServerHostingPrefs', { id, autoStart: true, autoRestartOnCrash: true, backupRetentionCount: 3 }],
    ['pickBackupMirrorDir', { id }],
    ['mirrorLatestBackup', { id }],
    ['pinSnapshot', { id, snapshotId: snapHash, pinned: true }],
    ['listCrashReports', { id }],
    ['readCrashReport', { id, filename: 'crash-2026-12-07-server.txt' }],
    ['manageOperator', { id, action: 'op', name: 'TrustedHost' }],
    ['probeTickHealth', { id }],
    ['searchModpacks', { query: 'cobblemon', offset: 0, loader: 'fabric', gameVersion: '1.21.1', sort: 'downloads' }],
    ['pickMrpack', undefined],
    ['createServerFromMrpack', { name: 'Pack World', javaExecutable: '', memoryMiB: 4096, eulaAccepted: true, source: 'modrinth', projectId: 'fabulously-optimized' }],
    ['createServerFromMrpack', { name: 'Local Pack', javaExecutable: '', memoryMiB: 4096, eulaAccepted: true, source: 'local', token: randomUUID() }],
    ['exportClientMrpack', undefined],
    ['previewServerUpgrade', { id, targetGameVersion: '1.21.4', targetLoader: 'paper' }],
    ['upgradeServer', { id, targetGameVersion: '1.21.4', targetLoader: 'purpur', updateMods: true }],
  ];
  for (const [method, payload] of validCalls) {
    assert.ok(preload.includes(`'${method}'`), `${method} must be allowlisted in preload.cts`);
    invoke(method, payload);
  }

  // All 6 server loaders accepted in createServer; unsupported loader rejected
  for (const loader of ['vanilla', 'fabric', 'paper', 'purpur', 'neoforge', 'forge']) {
    const out = invoke('createServer', { name: 'World', loader, gameVersion: '1.21.1', javaExecutable: '', memoryMiB: 2048, eulaAccepted: true });
    assert.equal(out.loader, loader);
  }
  assert.throws(() => invoke('createServer', { name: 'World', loader: 'bukkit', gameVersion: '1.21.1', javaExecutable: '', memoryMiB: 2048, eulaAccepted: true }));

  // Negative boundary checks
  assert.throws(() => invoke('saveServerHostingPrefs', { id })); // needs at least one field
  assert.throws(() => invoke('saveServerHostingPrefs', { id, backupRetentionCount: 0 }));
  assert.throws(() => invoke('saveServerHostingPrefs', { id, backupRetentionCount: 4 }), /retention/i); // hard 3-backup cap
  assert.throws(() => invoke('saveServerHostingPrefs', { id, backupRetention: 2 })); // wrong key is refused, not ignored
  assert.throws(() => invoke('saveServerHostingPrefs', { id, protectManualBackups: true })); // retired option
  assert.throws(() => invoke('saveServerHostingPrefs', { id, backupMirrorDir: 'C:/sneaky' })); // mirror path never accepted from renderer
  assert.throws(() => invoke('readCrashReport', { id, filename: '../eula.txt' }));
  assert.throws(() => invoke('manageOperator', { id, action: 'ban', name: 'Alex' }));
  assert.throws(() => invoke('managePlayer', { id, action: 'op', name: 'Alex' }));
  assert.throws(() => invoke('managePlayer', { id, action: 'deop', name: 'Alex' }));
  assert.throws(() => invoke('pickMrpack', { path: 'C:/secret.mrpack' }));
  assert.throws(() => invoke('exportClientMrpack', { path: 'C:/out.mrpack' }));
  assert.throws(() => invoke('createServerFromMrpack', { name: 'Local', javaExecutable: '', memoryMiB: 2048, eulaAccepted: true, source: 'local', token: 'not-a-uuid' }));
  assert.throws(() => invoke('previewServerUpgrade', { id, targetGameVersion: '../bad' }));
});

test('main IPC: manageOperator stays a separate channel with a selected-server guard and no native popup; routine managePlayer never confirms', async () => {
  const calls = [];
  const confirms = [];
  let selected = id;
  const backend = new Proxy(
    { getState: async () => ({ server: { id: selected, name: 'QA World' } }) },
    { get(target, key) { return target[key] || (async (...args) => { calls.push({ key, args }); return 'ok'; }); } },
  );
  const call = await mainHarness(backend, async (...args) => { confirms.push(args); return false; });

  // The renderer already asked in-app; main forwards exactly once without a native dialog.
  assert.equal(await call('manageOperator', { id, action: 'op', name: 'TrustedHost' }), 'ok');
  assert.equal(await call('manageOperator', { id, action: 'deop', name: 'TrustedHost' }), 'ok');
  assert.equal(confirms.length, 0, 'no native popup for OP');
  assert.deepEqual(calls, [
    { key: 'manageOperator', args: [id, 'op', 'TrustedHost'] },
    { key: 'manageOperator', args: [id, 'deop', 'TrustedHost'] },
  ]);

  // A stale renderer cannot grant OP on a server that is no longer selected.
  selected = 'b'.repeat(32);
  await assert.rejects(call('manageOperator', { id, action: 'op', name: 'TrustedHost' }), /selected server changed/i);
  assert.equal(calls.length, 2);
  selected = id;

  // Routine player actions never trigger confirm() and can never carry op/deop.
  calls.length = 0;
  for (const [action, name] of [
    ['ban', 'Griefer'],
    ['pardon', 'Griefer'],
    ['whitelist-on', ''],
    ['whitelist-off', ''],
    ['gamemode-spectator', 'Observer'],
  ]) {
    await call('managePlayer', { id, action, name });
  }
  assert.equal(confirms.length, 0);
  assert.equal(calls.length, 5);
  await assert.rejects(call('managePlayer', { id, action: 'op', name: 'Alex' }));
});

test('application hosting prefs persist startMinimizedToTray and enforce single-server autoStart exclusivity', async (t) => {
  const { profileDir, sourceB, identity, app, serverA } = await createAppFixture(t);
  await app.importExisting(sourceB, true);
  const serverB = (await app.getState()).server;
  assert.notEqual(serverA.id, serverB.id);

  await app.saveAppHostingPrefs({ startMinimizedToTray: true });
  await app.saveServerHostingPrefs(serverA.id, { autoStart: true, autoRestartOnCrash: true });
  let state = await app.getState();
  assert.equal(state.appPrefs.startMinimizedToTray, true);
  assert.equal(state.servers.find((s) => s.id === serverA.id).autoStart, true);
  assert.equal(state.servers.find((s) => s.id === serverB.id).autoStart, false);

  // Enabling autoStart on B must clear A
  await app.saveServerHostingPrefs(serverB.id, { autoStart: true });
  state = await app.getState();
  assert.equal(state.servers.find((s) => s.id === serverA.id).autoStart, false);
  assert.equal(state.servers.find((s) => s.id === serverB.id).autoStart, true);

  // Reopen application and verify persistence
  await app.close();
  const reopened = new SeedHostApplication(profileDir, identity);
  await reopened.open();
  t.after(() => reopened.close());
  const reloadedState = await reopened.getState();
  assert.equal(reloadedState.appPrefs.startMinimizedToTray, true);
  assert.equal(reloadedState.servers.find((s) => s.id === serverB.id).autoStart, true);
});

test('backups are capped at 3 per server, pins count toward the cap and stay listed, and off-PC ZIP mirroring works', async (t) => {
  const { root, app, serverA } = await createAppFixture(t);
  const mirrorDir = path.join(root, 'external-drive-mirror');
  await mkdir(mirrorDir);
  await assert.rejects(app.saveServerHostingPrefs(serverA.id, { backupRetentionCount: 4 }), /retention/i);
  await app.saveServerHostingPrefs(serverA.id, { backupRetentionCount: 3 });
  await app.setBackupMirrorDir(serverA.id, mirrorDir);

  const snap = async (label) => {
    await writeFile(path.join(serverA.serverDir, 'world.txt'), label);
    await app.createSnapshot();
    return (await app.getState()).server.snapshotId;
  };
  const ids = [];
  for (let i = 1; i <= 5; i++) ids.push(await snap(`rev-${i}`));
  let snaps = await app.listSnapshots();
  assert.equal(snaps.length, 3, 'never more than 3 backups');
  assert.deepEqual(snaps.map((s) => s.id), [ids[4], ids[3], ids[2]]);
  assert.ok(snaps.every((s) => s.manual), 'manual backups are labelled');

  // Pin the oldest surviving backup, then keep backing up: the pin survives, total stays at 3.
  await app.pinSnapshot(serverA.id, ids[2], true);
  for (let i = 6; i <= 8; i++) ids.push(await snap(`rev-${i}`));
  snaps = await app.listSnapshots();
  assert.equal(snaps.length, 3);
  assert.ok(snaps.some((s) => s.id === ids[2] && s.pinned), 'pinned backup is still listed even after its descendants were pruned');
  assert.equal(snaps[0].id, ids[7]);

  // Two pins + latest fills the cap; a third pin is refused with a plain message.
  await app.pinSnapshot(serverA.id, ids[6], true);
  await assert.rejects(app.pinSnapshot(serverA.id, ids[7], true), /up to 2/);
  for (let i = 9; i <= 10; i++) ids.push(await snap(`rev-${i}`));
  snaps = await app.listSnapshots();
  assert.equal(snaps.length, 3);
  assert.deepEqual(new Set(snaps.map((s) => s.id)), new Set([ids[9], ids[6], ids[2]]));

  // Dropping to "latest only" keeps latest + pins (still 3), and unpinning lets cleanup reclaim the slot.
  await app.saveServerHostingPrefs(serverA.id, { backupRetentionCount: 1 });
  await app.pinSnapshot(serverA.id, ids[6], false);
  ids.push(await snap('rev-11'));
  snaps = await app.listSnapshots();
  assert.deepEqual(new Set(snaps.map((s) => s.id)), new Set([ids[10], ids[2]]));

  // A pinned backup that is no longer on the parent chain can still be restored.
  await app.restoreSnapshot(ids[2]);
  const restoredDir = (await app.getState()).server.serverDir;
  assert.equal(await readFile(path.join(restoredDir, 'world.txt'), 'utf8'), 'rev-3');

  // Mirror latest backup and verify valid ZIP contents
  const mirrorRes = await app.mirrorLatestBackup(serverA.id);
  assert.ok(mirrorRes.bytes > 0 && mirrorRes.fileCount >= 2);
  const zipEntries = await readZip(mirrorRes.archivePath);
  assert.ok(zipEntries.find((e) => e.name === 'world.txt'));
});

test('live fake server supports expanded player admin, manageOperator, tick health, crash reports, and restart schedules', async (t) => {
  const { app, serverA } = await createAppFixture(t);
  await mkdir(path.join(serverA.serverDir, 'crash-reports'), { recursive: true });
  await writeFile(
    path.join(serverA.serverDir, 'crash-reports', 'crash-2026-12-07_11.00.00-server.txt'),
    '---- Minecraft Crash Report ----\njava.lang.OutOfMemoryError: Java heap space\n',
  );
  await writeFile(path.join(serverA.serverDir, 'ops.json'), JSON.stringify([{ uuid: 'u-op', name: 'HostPlayer', level: 4 }]));
  await writeFile(path.join(serverA.serverDir, 'whitelist.json'), JSON.stringify([{ uuid: 'u-wl', name: 'FriendOne' }]));

  await app.saveProfile({ executable: process.execPath, args: [path.resolve('tools/fake-java-server.mjs'), '--lifetime-ms=30000'] });
  await app.startServer(true);
  try {
    await app.managePlayer(serverA.id, 'whitelist-on', '');
    await app.managePlayer(serverA.id, 'gamemode-creative', 'FriendOne');
    await app.manageOperator(serverA.id, 'op', 'HostPlayer');
    app.sendCommand('say Average time per tick: 18.5ms');
    await app.probeTickHealth(serverA.id);

    for (let i = 0; i < 30; i++) {
      const logs = (await app.getState()).logs;
      if (logs.some((l) => l.includes('console:op HostPlayer')) && logs.some((l) => l.includes('Average time per tick: 18.5ms'))) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const dash = await app.getServerDashboard(serverA.id);
    assert.equal(dash.playerLists.ops[0].name, 'HostPlayer');
    assert.equal(dash.playerLists.whitelist[0].name, 'FriendOne');
    assert.equal(dash.tickHealth.status, 'healthy');
    assert.equal(dash.tickHealth.mspt, 18.5);
    assert.equal(dash.tickHealth.tps1m, 20);

    const reports = await app.listCrashReports(serverA.id);
    assert.equal(reports.length, 1);
    assert.equal(reports[0].category, 'oom');
    const reportDetail = await app.readCrashReport(serverA.id, reports[0].filename);
    assert.match(reportDetail.text, /OutOfMemoryError/);

    // Save a scheduled restart with dailyTime and 0s warning so runServerSchedule executes fast
    const saved = await app.saveServerSchedule(serverA.id, {
      name: 'Nightly restart',
      action: 'restart',
      intervalMinutes: 1440,
      dailyTime: '04:00',
      warnSeconds: 0,
      enabled: true,
    });
    const job = saved.find((s) => s.name === 'Nightly restart');
    assert.ok(job);
    assert.equal(job.action, 'restart');
    assert.equal(job.dailyTime, '04:00');
    await app.runServerSchedule(serverA.id, job.id);
    const afterRestart = await app.getState();
    assert.equal(afterRestart.server.state, 'running');
  } finally {
    await app.stopServer();
  }
});


test('unexpected crash is diagnosed, pushed to the UI, and auto-restarts by default (bounded backoff); opting out stops it', async (t) => {
  const { app, serverA } = await createAppFixture(t);
  const fake = path.resolve('tools/fake-java-server.mjs');
  const events = [];
  const off = app.onEvent((event) => { if (event.type === 'crash') events.push(event); });
  t.after(() => off());

  const waitFor = async (predicate, ms, label) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) { if (await predicate()) return; await new Promise((r) => setTimeout(r, 100)); }
    assert.fail('timed out waiting for ' + label);
  };

  // 1) Default (on): the crash is diagnosed and exactly one restart is scheduled with a 5s backoff.
  assert.equal((await app.getServerDashboard(serverA.id)).crashAutoRestart.enabled, true, 'auto-restart is on by default');
  await app.saveProfile({ executable: process.execPath, args: [fake, '--lifetime-ms=700', '--exit-code=1'] });
  await app.startServer(true);
  await waitFor(() => events.length >= 1, 8000, 'first crash event');
  assert.equal(events[0].serverId, serverA.id);
  assert.ok(events[0].diagnosis.headline.length > 0);
  await waitFor(async () => (await app.getServerDashboard(serverA.id)).crashAutoRestart.pendingAt != null, 5000, 'pending auto-restart');
  let dash = await app.getServerDashboard(serverA.id);
  assert.ok(dash.lastCrash, 'dashboard exposes the last crash');
  assert.equal(dash.crashAutoRestart.maxAttempts, 3);
  const delay = dash.crashAutoRestart.pendingAt - Date.now();
  assert.ok(delay > 0 && delay <= 5000, 'first backoff is at most 5 seconds, got ' + delay);

  // Make the restarted process healthy so the test does not crash-loop, then let the timer fire.
  await app.saveProfile({ executable: process.execPath, args: [fake, '--lifetime-ms=30000'] });
  await waitFor(async () => (await app.getState()).server.state === 'running', 15000, 'auto-restarted server running');
  dash = await app.getServerDashboard(serverA.id);
  assert.equal(dash.crashAutoRestart.recentAttempts, 1);
  assert.equal(dash.crashAutoRestart.pendingAt, null);
  assert.ok((await app.getState()).logs.some((l) => l.includes('Auto-restart succeeded')));

  // 2) A graceful Stop is never treated as a crash.
  await app.stopServer();
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(events.length, 1, 'graceful stop emits no crash event');
  assert.equal((await app.getServerDashboard(serverA.id)).crashAutoRestart.pendingAt, null);

  // 3) Opted out: the crash is still diagnosed and reported, but nothing restarts on its own.
  await app.saveServerHostingPrefs(serverA.id, { autoRestartOnCrash: false });
  await app.saveProfile({ executable: process.execPath, args: [fake, '--lifetime-ms=700', '--exit-code=1'] });
  await app.startServer(true);
  await waitFor(() => events.length >= 2, 8000, 'second crash event');
  await new Promise((r) => setTimeout(r, 300));
  dash = await app.getServerDashboard(serverA.id);
  assert.equal(dash.crashAutoRestart.enabled, false);
  assert.equal(dash.crashAutoRestart.pendingAt, null, 'no restart is scheduled after opting out');
});
