import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';

// The person pressed Stop and Java needed longer than the stop timeout. When Java finally exits, that is the end of
// their Stop: never a crash report, never an automatic restart of a server they just stopped.
test('a Stop that outlives the stop timeout is not reported as a crash or restarted when Java exits later', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'sh-late-stop-'));
  const app = new SeedHostApplication(path.join(root, 'profile'), await createIdentity());
  t.after(async () => {
    if (app.process?.pid) await app.process.forceStop().catch(() => undefined);
    await app.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), 'last verified');
  await app.open();
  await app.importExisting(source, true);
  const fixture = path.resolve('tools/fake-java-server.mjs');
  // Ignores "stop", then exits by itself 7 s after starting: a slow save.
  await app.saveProfile({ executable: process.execPath, args: [fixture, '--ignore-stop', '--lifetime-ms=7000'], stopTimeoutSeconds: 5 });
  const events = [];
  app.onEvent((event) => events.push(event.type));
  await app.startServer(true);
  await assert.rejects(app.stopServer(), /timed out/i);
  const exited = Date.now() + 15_000;
  while (app.process?.pid && Date.now() < exited) await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(app.process?.pid, undefined, 'Java exited on its own');
  // Give a crash handler and the 5 s auto-restart delay time to act if they were (wrongly) triggered.
  await new Promise((resolve) => setTimeout(resolve, 7000));
  const state = await app.getState();
  assert.deepEqual(events.filter((type) => type === 'crash'), [], 'no crash was announced');
  assert.equal(app.process?.pid, undefined, 'the stopped server was not started again');
  assert.equal(state.server.state, 'offline');
  assert.equal(state.server.ownership.state, 'uncertain', 'the unverified save still needs Confirm stopped & recover');
  assert.equal(state.server.stopRecovery ?? null, null, 'Force stop is no longer offered for a process that has exited');
  assert.ok(!state.logs.some((line) => /auto-restart|stopped unexpectedly/i.test(line)), state.logs.slice(-6).join(' | '));
  assert.ok(state.logs.some((line) => /finished stopping after the stop timeout/i.test(line)), 'the log says what happened');
});
