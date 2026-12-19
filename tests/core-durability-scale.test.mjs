import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fsp, { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { createIdentity, listenPeer, connectPeer, readFrame, writeFrame } from '../dist/src/core/peer-transport.js';
import { createSnapshot, materializeSnapshot, pruneStore, readSnapshot } from '../dist/src/core/snapshots.js';
import { sendSnapshotToPeer, receiveSnapshot } from '../dist/src/core/transfers.js';
import { scanServerStore, ServerLocationError } from '../dist/src/core/server-location.js';
import { rebaseProfilePaths } from '../dist/src/core/profile-relocation.js';
import { ServerProcess } from '../dist/src/core/launcher.js';
import { OwnershipLedger } from '../dist/src/core/ownership.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { readSchedules } from '../dist/src/core/server-scheduler.js';
import { readBackupNotes, saveBackupNote } from '../dist/src/core/backup-notes.js';
import { readAdmission } from '../dist/src/core/recovery-journal.js';

const fakeServer = path.resolve('tools/fake-java-server.mjs');

async function scratchDir(t, prefix) {
  const base = process.env.TMPDIR || path.resolve('.test-data');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(path.join(base, prefix));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => undefined));
  return root;
}

function spyFsOpen(t, keep) {
  const calls = [];
  const original = fsp.open;
  fsp.open = function (target, ...rest) {
    if (typeof target === 'string' && keep(path.resolve(target))) calls.push(path.resolve(target));
    return original.call(this, target, ...rest);
  };
  syncBuiltinESMExports();
  t.after(() => { fsp.open = original; syncBuiltinESMExports(); });
  return calls;
}

test('transfers: sendSnapshotToPeer defaults to protocol v3 while preserving explicit v2', { timeout: 30000 }, async (t) => {
  const root = await scratchDir(t, 'cds-v3-default-');
  const source = path.join(root, 'source');
  const store = path.join(root, 'store');
  await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), 'hello-v3');
  const snap = await createSnapshot(source, store);
  const [sender, receiver] = await Promise.all([createIdentity(), createIdentity()]);

  async function captureVersion(options) {
    let seenVersion = null;
    const listener = await listenPeer(receiver, [sender.fingerprint], (socket) => {
      void (async () => {
        const hello = await readFrame(socket);
        seenVersion = hello.version;
        for (let count = 0; count < hello.fileCount;) count += (await readFrame(socket)).files.length;
        await writeFrame(socket, { type: 'need', hashes: [] });
        const complete = await readFrame(socket);
        await writeFrame(socket, { type: 'ack', snapshotId: complete.snapshotId, filesSent: 0, bytesSent: 0, ownershipAccepted: false });
        socket.end();
      })().catch(() => socket.destroy());
    });
    try {
      await sendSnapshotToPeer(sender, { ...listener, fingerprint: receiver.fingerprint }, store, snap.id, undefined, options);
      return seenVersion;
    } finally {
      await listener.close();
    }
  }

  assert.equal(await captureVersion(undefined), 3, 'direct transfer must default to Protocol v3');
  assert.equal(await captureVersion({ protocolVersion: 2 }), 2, 'explicit protocolVersion: 2 must remain supported');
});

test('transfers: batched need (>12,000 hashes) transfers >15,651 objects without exceeding 1 MiB frame cap', { timeout: 120000 }, async (t) => {
  const root = await scratchDir(t, 'cds-batched-need-');
  const store = path.join(root, 'store');
  const incoming = path.join(root, 'incoming');
  await mkdir(path.join(store, 'objects'), { recursive: true });
  await mkdir(path.join(store, 'snapshots'), { recursive: true });

  // Build a valid manifest with 16,000 unique hashes (>15,651 single-frame 1 MiB JSON cliff).
  const count = 16000;
  const files = [];
  for (let i = 0; i < count; i++) {
    const content = `f-${i}`;
    const hash = createHash('sha256').update(content).digest('hex');
    files.push({ path: `d/${String(i).padStart(5, '0')}.txt`, size: Buffer.byteLength(content), hash });
  }
  const manifestBody = { version: 1, parentId: null, files };
  const snapshotId = createHash('sha256').update(JSON.stringify(manifestBody)).digest('hex');
  const manifest = { ...manifestBody, id: snapshotId };
  await writeFile(path.join(store, 'snapshots', `${snapshotId}.json`), JSON.stringify(manifest));

  const [sender, receiver] = await Promise.all([createIdentity(), createIdentity()]);

  // 1) Verify receiver emits need-batch + final need frames when >12,000 objects are missing (no 1 MiB frame overflow).
  {
    let done;
    const completion = new Promise((r) => { done = r; });
    const listener = await listenPeer(receiver, [sender.fingerprint], (socket, fp) => {
      void receiveSnapshot(socket, fp, incoming, undefined, { reserveBytes: 0 }).then(() => done(undefined), done);
    });
    const socket = await connectPeer(sender, receiver.fingerprint, listener.host, listener.port);
    try {
      await writeFrame(socket, { type: 'snapshot', version: 3, snapshotId, parentId: null, fileCount: files.length, offer: null });
      // Send manifest entries in bounded batches of 1000.
      for (let i = 0; i < files.length; i += 1000) {
        await writeFrame(socket, { type: 'files', files: files.slice(i, i + 1000) });
      }
      const receivedHashes = [];
      const frameTypes = [];
      for (;;) {
        const msg = await readFrame(socket, undefined, 30000);
        if (msg.type === 'need-progress') continue;
        frameTypes.push(msg.type);
        assert.ok(Array.isArray(msg.hashes));
        assert.ok(msg.hashes.length <= 12000, `each need batch must stay bounded (got ${msg.hashes.length})`);
        receivedHashes.push(...msg.hashes);
        if (msg.type === 'need') break;
        assert.equal(msg.type, 'need-batch');
      }
      assert.deepEqual(frameTypes, ['need-batch', 'need'], '16,000 missing hashes must emit need-batch followed by need');
      assert.equal(receivedHashes.length, count);
      assert.equal(new Set(receivedHashes).size, count);
      socket.destroy();
      await completion;
    } finally {
      socket.destroy();
      await listener.close();
    }
  }

  // 2) Verify sender accepts multiple need-batch frames + need-progress heartbeats + final need frame.
  {
    // Populate 3 real objects to actually transfer across two need-batch frames + final need.
    const subset = [files[0], files[6000], files[15999]];
    for (const f of subset) {
      const idx = Number(f.path.slice(2, 7));
      await writeFile(path.join(store, 'objects', f.hash), `f-${idx}`);
    }
    let scriptErr;
    const listener = await listenPeer(receiver, [sender.fingerprint], (socket) => {
      void (async () => {
        const hello = await readFrame(socket);
        assert.equal(hello.version, 3);
        for (let got = 0; got < hello.fileCount;) got += (await readFrame(socket)).files.length;
        await writeFrame(socket, { type: 'need-progress' });
        await writeFrame(socket, { type: 'need-batch', hashes: [subset[0].hash] });
        await writeFrame(socket, { type: 'need-progress' });
        await writeFrame(socket, { type: 'need-batch', hashes: [subset[1].hash] });
        await writeFrame(socket, { type: 'need', hashes: [subset[2].hash] });
        let totalBytes = 0;
        for (const f of subset) {
          const obj = await readFrame(socket);
          assert.equal(obj.type, 'object');
          assert.equal(obj.hash, f.hash);
          // Read binary chunk frame (4-byte length + raw payload)
          const rawLen = await new Promise((resolve, reject) => {
            const readN = (n) => {
              const chunks = [];
              let have = 0;
              const onReadable = () => {
                while (have < n) {
                  const buf = socket.read(n - have);
                  if (!buf) break;
                  chunks.push(buf);
                  have += buf.length;
                }
                if (have === n) {
                  socket.off('readable', onReadable);
                  resolve(Buffer.concat(chunks, n));
                }
              };
              socket.on('readable', onReadable);
              socket.once('error', reject);
              onReadable();
            };
            readN(4);
          });
          const len = rawLen.readUInt32BE(0);
          const payload = await new Promise((resolve, reject) => {
            const chunks = [];
            let have = 0;
            const onReadable = () => {
              while (have < len) {
                const buf = socket.read(len - have);
                if (!buf) break;
                chunks.push(buf);
                have += buf.length;
              }
              if (have === len) {
                socket.off('readable', onReadable);
                resolve(Buffer.concat(chunks, len));
              }
            };
            socket.on('readable', onReadable);
            socket.once('error', reject);
            onReadable();
          });
          totalBytes += payload.length;
          const end = await readFrame(socket);
          assert.equal(end.type, 'object-end');
          assert.equal(end.hash, f.hash);
        }
        const complete = await readFrame(socket);
        assert.equal(complete.type, 'complete');
        assert.equal(complete.filesSent, 3);
        assert.equal(complete.bytesSent, totalBytes);
        await writeFrame(socket, { type: 'ack', snapshotId, filesSent: 3, bytesSent: totalBytes, ownershipAccepted: false });
        socket.end();
      })().catch((e) => { scriptErr = e; socket.destroy(); });
    });
    try {
      const result = await sendSnapshotToPeer(sender, { ...listener, fingerprint: receiver.fingerprint }, store, snapshotId);
      assert.equal(scriptErr, undefined);
      assert.equal(result.filesSent, 3);
    } finally {
      await listener.close();
    }
  }
});

test('snapshots: materializeSnapshot seeds stat-cache so immediate createSnapshot avoids re-reading unchanged files, and pruneStore removes orphaned stat-cache files', { timeout: 30000 }, async (t) => {
  const root = await scratchDir(t, 'cds-stat-cache-seed-');
  const source = path.join(root, 'source');
  const store = path.join(root, 'store');
  const dest = path.join(root, 'materialized');
  await mkdir(path.join(source, 'region'), { recursive: true });
  await writeFile(path.join(source, 'region', 'r.0.0.mca'), randomBytes(64 * 1024));
  await writeFile(path.join(source, 'level.dat'), 'world-level-data');
  await writeFile(path.join(source, 'server.properties'), 'motd=cached\n');

  const first = await createSnapshot(source, store);
  await materializeSnapshot(store, first.id, dest);

  // Subsequent createSnapshot immediately after materializeSnapshot must hit stat-cache and open 0 files in dest.
  const opened = spyFsOpen(t, (target) => target.startsWith(path.resolve(dest) + path.sep));
  const second = await createSnapshot(dest, store, first.id);
  assert.deepEqual(opened, [], `expected 0 file reads in materialized folder after stat-cache seed, saw: ${opened.join(', ')}`);
  assert.deepEqual(second.files, first.files);

  // Editing a single file immediately after materializeSnapshot MUST still be detected and re-hashed.
  await writeFile(path.join(dest, 'level.dat'), 'world-level-edit');
  const third = await createSnapshot(dest, store, second.id);
  const editedEntry = third.files.find((f) => f.path === 'level.dat');
  assert.equal(editedEntry.hash, createHash('sha256').update('world-level-edit').digest('hex'));

  // Deleting source & dest folders and running pruneStore cleans up their orphaned stat-cache/*.json entries.
  const statCacheDir = path.join(store, 'stat-cache');
  const cachesBefore = (await readdir(statCacheDir)).filter((n) => n.endsWith('.json'));
  assert.ok(cachesBefore.length >= 2, 'stat-cache files should exist for source and dest');
  await rm(dest, { recursive: true, force: true });
  await pruneStore(store, { keep: [third.id] });
  const cachesAfter = (await readdir(statCacheDir)).filter((n) => n.endsWith('.json'));
  assert.equal(cachesAfter.length, cachesBefore.length - 1, 'orphaned stat-cache for deleted dest must be removed during pruneStore');
});

test('server-location: scanServerStore refuses missing root snapshot instead of silently succeeding', { timeout: 20000 }, async (t) => {
  const root = await scratchDir(t, 'cds-missing-root-');
  const source = path.join(root, 'source');
  const store = path.join(root, 'store');
  await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), 'ok');
  await createSnapshot(source, store);

  const missingId = 'a'.repeat(64);
  await assert.rejects(
    scanServerStore(store, [missingId], false),
    (err) => err instanceof ServerLocationError && /missing/i.test(err.message),
    'missing root snapshot must throw ServerLocationError',
  );
});

test('profile-relocation: rebaseProfilePaths rewrites nested profile JSON while skipping excluded directories', { timeout: 20000 }, async (t) => {
  const root = await scratchDir(t, 'cds-rebase-nested-');
  const oldRoot = path.join(root, 'old-profile');
  const newRoot = path.join(root, 'new-profile');
  await mkdir(path.join(newRoot, 'admissions'), { recursive: true });
  await mkdir(path.join(newRoot, 'managed', 'servers', 's1'), { recursive: true });
  await mkdir(path.join(newRoot, 'Cache'), { recursive: true });

  const oldPath = path.join(oldRoot, 'runtimes', 'java21', 'bin', 'java');
  const expectedNewPath = path.join(newRoot, 'runtimes', 'java21', 'bin', 'java');
  await writeFile(path.join(newRoot, 'admissions', 'srv1.json'), JSON.stringify({ executable: oldPath }));
  await writeFile(path.join(newRoot, 'managed', 'servers', 's1', 'config.json'), JSON.stringify({ executable: oldPath }));
  await writeFile(path.join(newRoot, 'Cache', 'cached.json'), JSON.stringify({ executable: oldPath }));

  const rewritten = await rebaseProfilePaths(newRoot, oldRoot);
  assert.ok(rewritten.some((entry) => entry.replaceAll('\\', '/') === 'admissions/srv1.json'), `expected nested admissions/srv1.json to be rebased: ${rewritten}`);
  assert.equal(JSON.parse(await readFile(path.join(newRoot, 'admissions', 'srv1.json'), 'utf8')).executable, expectedNewPath);
  assert.equal(JSON.parse(await readFile(path.join(newRoot, 'managed', 'servers', 's1', 'config.json'), 'utf8')).executable, oldPath, 'managed/ must never be touched');
  assert.equal(JSON.parse(await readFile(path.join(newRoot, 'Cache', 'cached.json'), 'utf8')).executable, oldPath, 'Cache/ must never be touched');
});

test('launcher: enforces 32 KiB per-line byte cap on overlong and CR-only output without OOM', { timeout: 20000 }, async (t) => {
  const cwd = await scratchDir(t, 'cds-launcher-cap-');
  const script = `
    process.stdout.write('A'.repeat(256 * 1024) + '\\n');
    process.stdout.write('step 1\\rstep 2\\rDone (fixture)!\\n');
    process.stdin.resume();
    process.stdin.on('data', (d) => { if (d.toString().includes('stop')) process.exit(0); });
  `;
  const proc = new ServerProcess({
    executable: process.execPath,
    args: ['-e', script],
    cwd,
    readyPattern: 'Done (fixture)!',
    startTimeoutMs: 5000,
    stopTimeoutMs: 2000,
  });
  const lines = [];
  proc.on('line', (line) => lines.push(line));
  t.after(() => proc.forceStop().catch(() => undefined));

  await proc.start();
  assert.equal(proc.state, 'running');
  assert.ok(lines.includes('step 1'), 'CR-only progress output must be split into lines');
  assert.ok(lines.includes('step 2'));
  assert.ok(lines.includes('Done (fixture)!'));
  for (const line of lines) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 32 * 1024, `emitted line exceeded 32 KiB cap (${Buffer.byteLength(line, 'utf8')} bytes)`);
  }
  await proc.stop();
});

test('launcher: failStartup kills detached grandchild holding stdio and always settles start()', { timeout: 20000 }, async (t) => {
  const cwd = await scratchDir(t, 'cds-launcher-tree-');
  const grandchildScript = "console.log('GRANDCHILD_UP'); setInterval(() => {}, 1000);";
  const parentScript = `
    const { spawn } = require('node:child_process');
    const g = spawn(process.execPath, ['-e', ${JSON.stringify(grandchildScript)}], {
      stdio: ['ignore', 'inherit', 'inherit'],
      detached: true,
    });
    console.log('GPID=' + g.pid);
    setInterval(() => {}, 1000);
  `;
  const proc = new ServerProcess({
    executable: process.execPath,
    args: ['-e', parentScript],
    cwd,
    readyPattern: 'NEVER_READY',
    startTimeoutMs: 600,
    stopTimeoutMs: 1000,
  });
  let gpid = null;
  proc.on('line', (line) => {
    const m = /^GPID=(\d+)$/.exec(line.trim());
    if (m) gpid = Number(m[1]);
  });
  t.after(() => {
    if (gpid) { try { process.kill(gpid, 'SIGKILL'); } catch {} }
    return proc.forceStop().catch(() => undefined);
  });

  const startedAt = Date.now();
  await assert.rejects(proc.start(), /stdout readiness timed out/i);
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 10000, `failStartup must settle promptly instead of hanging (took ${elapsed}ms)`);
  assert.equal(proc.state, 'failed');
  assert.equal(proc.pid, undefined);
  assert.ok(gpid && gpid > 0, 'grandchild should have spawned');
  // Give the OS a brief moment to reap the terminated grandchild.
  await new Promise((r) => setTimeout(r, 200));
  assert.throws(() => process.kill(gpid, 0), /ESRCH/, 'detached grandchild must not be orphaned after failStartup');
});

test('launcher: shutdownError in close handler transitions directly to failed without flickering offline', { timeout: 20000 }, async (t) => {
  const cwd = await scratchDir(t, 'cds-launcher-shutdown-err-');
  const script = `
    console.log('Done (fixture)!');
    process.stdin.on('data', (d) => {
      if (d.toString().includes('stop')) {
        console.log('[Server thread/ERROR]: Exception stopping the server');
        process.exit(0);
      }
    });
  `;
  const proc = new ServerProcess({
    executable: process.execPath,
    args: ['-e', script],
    cwd,
    readyPattern: 'Done (fixture)!',
    startTimeoutMs: 5000,
    stopTimeoutMs: 3000,
  });
  const states = [];
  proc.on('state', (s) => states.push(s));
  t.after(() => proc.forceStop().catch(() => undefined));

  await proc.start();
  await assert.rejects(proc.stop(), /Exception stopping the server/i);
  assert.equal(proc.state, 'failed');
  assert.ok(!states.includes('offline'), `must not flicker offline before failed; saw states: ${states.join(' -> ')}`);
});

test('application: deleteServer cleans up server schedules, backup notes, and in-memory state', { timeout: 30000 }, async (t) => {
  const root = await scratchDir(t, 'cds-app-delete-');
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'motd=DeleteMe\nserver-port=25571\n');
  const profile = path.join(root, 'profile');
  const app = new SeedHostApplication(profile, await createIdentity());
  await app.open();
  t.after(() => app.close().catch(() => undefined));

  await app.importExisting(source, true);
  const server = (await app.getState()).server;
  await app.saveServerSchedule(server.id, { name: 'Hourly backup', action: 'backup', intervalMinutes: 60, enabled: true });
  await saveBackupNote(profile, server.id, server.snapshotId, 'Important backup');
  assert.equal((await readSchedules(profile)).length, 1);
  assert.ok((await readBackupNotes(profile))[server.id]);

  await app.deleteServer(server.id);
  assert.deepEqual(await readSchedules(profile), [], 'deleted server schedules must be removed from schedules.json');
  assert.equal((await readBackupNotes(profile))[server.id], undefined, 'deleted server backup notes must be removed');
});

test('application: open() reconciles owned snapshotId mismatch across ALL library servers including non-active ones', { timeout: 30000 }, async (t) => {
  const root = await scratchDir(t, 'cds-app-reconcile-');
  const profile = path.join(root, 'profile');
  const identity = await createIdentity();
  const s1 = path.join(root, 's1');
  const s2 = path.join(root, 's2');
  for (const [dir, port] of [[s1, 25572], [s2, 25573]]) {
    await mkdir(dir);
    await writeFile(path.join(dir, 'eula.txt'), 'eula=true\n');
    await writeFile(path.join(dir, 'server.properties'), `server-port=${port}\n`);
  }

  const app = new SeedHostApplication(profile, identity);
  await app.open();
  await app.importExisting(s1, true);
  const first = (await app.getState()).server;
  await writeFile(path.join(first.serverDir, 'extra.txt'), 'new-version');
  const newerSnap = await createSnapshot(first.serverDir, first.storeDir, first.snapshotId);
  // Advance SQLite ledger to newerSnap while leaving state.json pointing at old snapshotId (simulating crash between SQLite & state.json).
  await new OwnershipLedger(first.ledgerFile, identity.fingerprint).updateSnapshot(newerSnap.id);

  // Import a second server so `first` is NOT the active server when reopening!
  await app.importExisting(s2, true);
  const second = (await app.getState()).server;
  assert.notEqual(second.id, first.id);
  await app.close();

  // Reopen: open() must reconcile non-active `first.snapshotId` to `newerSnap.id` and persist state.json.
  const reopened = new SeedHostApplication(profile, identity);
  await reopened.open();
  t.after(() => reopened.close().catch(() => undefined));

  const savedOnDisk = JSON.parse(await readFile(path.join(profile, 'state.json'), 'utf8'));
  const firstOnDisk = savedOnDisk.servers.find((s) => s.id === first.id);
  assert.equal(firstOnDisk.snapshotId, newerSnap.id, 'open() must reconcile owned non-active server snapshotId and persist');

  // Verify the reconciled server can now select and start/snapshot cleanly without mismatch errors.
  await reopened.selectServer(first.id);
  await reopened.createSnapshot();
});

test('application: decoupled restart countdown does not block sendCommand or stopServer and cancels cleanly', { timeout: 30000 }, async (t) => {
  const root = await scratchDir(t, 'cds-app-countdown-');
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'server-port=0\nmotd=CountdownTest\n');
  const app = new SeedHostApplication(path.join(root, 'profile'), await createIdentity());
  await app.open();
  t.after(() => app.close().catch(() => undefined));

  await app.importExisting(source, true);
  await app.saveProfile({ executable: process.execPath, args: [fakeServer, '--lifetime-ms=30000'] });
  const server = (await app.getState()).server;
  await app.startServer(true);

  const [job] = await app.saveServerSchedule(server.id, {
    name: 'Restart with 5s warning',
    action: 'restart',
    intervalMinutes: 60,
    warnSeconds: 5,
    enabled: true,
  });

  // Start the scheduled restart (enters 5-second warning countdown).
  const runPromise = app.runServerSchedule(server.id, job.id);

  // Wait until the first warning is sent (countdown is actively running).
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if ((await app.getState()).logs.some((line) => /Scheduled restart warning sent/i.test(line))) break;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.ok((await app.getState()).logs.some((line) => /Scheduled restart warning sent/i.test(line)), 'warning countdown should be active');

  // During the countdown, busy must be null and sendCommand must succeed (not blocked by global operation lock!).
  assert.equal((await app.getState()).busy, null, 'warning countdown must NOT hold global operation lock');
  assert.doesNotThrow(() => app.sendCommand('say admin-during-countdown'));

  // Calling stopServer during the countdown must also succeed immediately and cancel the pending restart!
  await app.stopServer();
  await runPromise;

  const after = await app.getState();
  assert.equal(after.server.state, 'offline', 'manually stopping during countdown must keep server offline and cancel restart');
});

test('app-store: AdmissionWriteQueue serializes concurrent writes per serverId so stale writes never overwrite later phases', { timeout: 20000 }, async (t) => {
  const { AdmissionWriteQueue } = await import('../dist/src/core/app-store.js');
  const root = await scratchDir(t, 'cds-admission-queue-');
  const serverId = 'a'.repeat(32);
  const deviceId = 'b'.repeat(64);
  const relayFingerprint = 'c'.repeat(64);
  const baseJournal = {
    version: 1,
    serverId,
    deviceId,
    relayFingerprint,
    revision: { generation: 1, snapshotId: 'd'.repeat(64), lineage: 'lin-1', reservation: randomUUID() },
    attempted: true,
    acknowledged: true,
    stopped: false,
    recoverySnapshot: null,
    phase: 'acknowledged',
  };

  // Inject an intentionally slow first write followed by a fast second write to prove strict FIFO ordering.
  const order = [];
  let releaseFirst;
  const firstGate = new Promise((r) => { releaseFirst = r; });
  const queue = new AdmissionWriteQueue(async (r, journal) => {
    if (journal.phase === 'acknowledged') {
      order.push('start-ack');
      await firstGate;
      order.push('end-ack');
    } else {
      order.push('start-' + journal.phase);
    }
    const { saveAdmission } = await import('../dist/src/core/recovery-journal.js');
    await saveAdmission(r, journal);
  });

  const p1 = queue.enqueue(root, { ...baseJournal, pid: 12345, phase: 'acknowledged' });
  const p2 = queue.enqueue(root, { ...baseJournal, pid: 12345, stopped: true, recoverySnapshot: 'e'.repeat(64), phase: 'snapshot-retained' });

  // Give p1 a tick to enter the writer; p2 MUST wait behind p1!
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(order, ['start-ack'], 'second write must wait for first write to complete');

  releaseFirst();
  await Promise.all([p1, p2]);
  await queue.flush(serverId);

  assert.deepEqual(order, ['start-ack', 'end-ack', 'start-snapshot-retained']);
  const onDisk = await readAdmission(root, serverId);
  assert.equal(onDisk.phase, 'snapshot-retained', 'later phase must win on disk');
  assert.equal(onDisk.pid, 12345);
});
