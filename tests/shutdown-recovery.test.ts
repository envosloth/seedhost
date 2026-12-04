import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SeedHostApplication } from '../src/core/application.js';
import { createIdentity } from '../src/core/peer-transport.js';
import { materializeSnapshot } from '../src/core/snapshots.js';
import { validateCall } from '../src/core/ipc-policy.js';

const fixture = path.resolve('tools/fake-java-server.mjs');
const trusted = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
const url = 'file:///app/index.html';

for (const hung of [false, true]) {
  test(hung ? 'hung shutdown only force-stops the exact live child after a failed graceful stop' :
    'logged shutdown failure with exit zero never becomes a clean snapshot', { timeout: 30_000 }, async () => {
    await mkdir('.test-data', { recursive: true });
    const root = await mkdtemp(path.resolve('.test-data/shutdown-'));
    const identity = await createIdentity();
    const app = new SeedHostApplication(path.join(root, 'profile'), identity);
    const source = path.join(root, 'source');
    const invalidAttempt = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
    let child: { pid?: number; forceStop(): Promise<void> } | undefined;
    try {
      await mkdir(source);
      await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
      await writeFile(path.join(source, 'world.bin'), 'last verified');
      await app.open();
      await app.importExisting(source, true);
      await app.saveProfile({ executable: process.execPath, args: [fixture, '--shutdown-error', '--lifetime-ms=20000', ...(hung ? ['--ignore-stop'] : [])], stopTimeoutSeconds: 5 });
      await app.startServer(true);
      child = (app as any).process;
      const pid = child!.pid;
      assert.ok(pid);
      const before = (await app.getState()).server!;
      assert.equal(before.stopRecovery, null);
      await assert.rejects(app.forceStopServer(before.id, invalidAttempt), /stale/);
      assert.equal(child!.pid, pid);
      await writeFile(path.join(before.serverDir, 'world.bin'), 'unconfirmed new bytes');
      await assert.rejects(app.stopServer(), hung ? /Minecraft reported.*timed out/ : /Exception stopping the server.*unconfirmed/);
      const failed = (await app.getState()).server!;
      assert.equal(failed.processAlive, hung);
      assert.equal(failed.ownership.state, 'uncertain');
      assert.equal(failed.snapshotId, before.snapshotId);
      if (hung) {
        assert.ok(failed.stopRecovery);
        const payload = { serverId: before.id, attemptId: failed.stopRecovery.attemptId };
        assert.deepEqual(validateCall('forceStopServer', payload, url, url, trusted), payload);
        assert.throws(() => validateCall('forceStopServer', { ...payload, pid }, url, url, trusted), /invalid/i);
        assert.throws(() => validateCall('forceStopServer', payload, url, url, { ...trusted, isMainFrame: false }), /untrusted/i);
        await assert.rejects(app.stopServer(), /did not finish/);
        await assert.rejects(app.forceStopServer('f'.repeat(32), payload.attemptId), /stale/);
        await assert.rejects(app.forceStopServer(before.id, invalidAttempt), /stale/);
        assert.equal(child!.pid, pid);
        await app.forceStopServer(before.id, payload.attemptId);
        await assert.rejects(app.forceStopServer(before.id, payload.attemptId), /stale/);
      } else assert.equal(failed.stopRecovery, null);
      const after = (await app.getState()).server!;
      assert.equal(child!.pid, undefined);
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      assert.equal(after.stopRecovery, null);
      assert.equal(after.ownership.state, 'uncertain');
      assert.equal(after.ownership.snapshotId, before.snapshotId);
      assert.equal(after.snapshotId, before.snapshotId);
      assert.deepEqual((await app.listSnapshots()).map(s => s.id), [before.snapshotId]);
      assert.equal(await readFile(path.join(source, 'world.bin'), 'utf8'), 'last verified');
      assert.equal(await readFile(path.join(after.serverDir, 'world.bin'), 'utf8'), 'unconfirmed new bytes');
      await materializeSnapshot(before.storeDir, before.snapshotId, path.join(root, 'verified-copy'));
      assert.equal(await readFile(path.join(root, 'verified-copy', 'world.bin'), 'utf8'), 'last verified');
      await app.close();
      const reopened = new SeedHostApplication(path.join(root, 'profile'), identity);
      await reopened.open();
      try { assert.equal((await reopened.getState()).server!.ownership.state, 'uncertain'); }
      finally { await reopened.close(); }
    } finally {
      if (child?.pid !== undefined) await child.forceStop();
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}
