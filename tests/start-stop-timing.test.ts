import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SeedHostApplication } from '../src/core/application.js';
import { createIdentity } from '../src/core/peer-transport.js';
import { PhaseTimer } from '../src/core/phase-timer.js';
import { RelayNode } from '../src/core/relay.js';

const fixture = path.resolve('tools/fake-java-server.mjs');

test('a phase timer reports the total and every phase in plain words', async () => {
  let now = 0;
  const timer = new PhaseTimer(() => now);
  await timer.phase('Minecraft saved in', async () => { now += 2100; });
  await timer.phase('safety copy', async () => { now += 6800; });
  now += 500; // unlabelled time still counts toward the total
  assert.equal(timer.summary('Stopped'), 'Stopped in 9.4 s: Minecraft saved in 2.1 s, safety copy 6.8 s, other steps 0.5 s.');
});

test('a phase that fails is still timed, and the failure passes through unchanged', async () => {
  let now = 0;
  const timer = new PhaseTimer(() => now);
  await assert.rejects(timer.phase('safety copy', async () => { now += 1200; throw new Error('disk full'); }), /disk full/);
  assert.equal(timer.summary('Stop failed'), 'Stop failed in 1.2 s: safety copy 1.2 s.');
});

test('repeated phases add up under one name', async () => {
  let now = 0;
  const timer = new PhaseTimer(() => now);
  await timer.phase('checks', async () => { now += 300; });
  await timer.phase('checks', async () => { now += 200; });
  assert.equal(timer.summary('Started'), 'Started in 0.5 s: checks 0.5 s.');
});

test('Start and Stop log how long each step took', { timeout: 60_000 }, async (t) => {
  await mkdir('.test-data', { recursive: true });
  const root = await mkdtemp(path.resolve('.test-data/start-stop-timing-'));
  const app = new SeedHostApplication(path.join(root, 'profile'), await createIdentity());
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  const lines: string[] = [];
  app.onEvent((event) => { if (event.type === 'log') lines.push(event.line); });
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), 'world');
  await app.open();
  await app.importExisting(source, true);
  await app.saveProfile({ executable: process.execPath, args: [fixture, '--lifetime-ms=20000'], stopTimeoutSeconds: 5 });
  await app.startServer(true);
  const started = lines.find((line) => line.startsWith('Started in '));
  assert.match(started ?? '', /^Started in \d+\.\d s: checks \d+\.\d s, Minecraft loaded in \d+\.\d s(, .*)?\.$/);
  await app.stopServer();
  const stopped = lines.find((line) => line.startsWith('Stopped in '));
  assert.match(stopped ?? '', /^Stopped in \d+\.\d s: (public address \d+\.\d s, )?Minecraft saved in \d+\.\d s, safety copy \d+\.\d s, .*tidying old backups \d+\.\d s.*\.$/);
});

test('Stop gets the file-safety checker ready while Minecraft is still saving, so the safety copy never waits for it', { timeout: 60_000 }, async (t) => {
  await mkdir('.test-data', { recursive: true });
  const root = await mkdtemp(path.resolve('.test-data/start-stop-warm-'));
  const warmed: Array<{ busy: string | null; javaRunning: boolean }> = [];
  // eslint-disable-next-line prefer-const
  let app: SeedHostApplication;
  app = new SeedHostApplication(path.join(root, 'profile'), await createIdentity(), {
    warmFileChecks: () => {
      const inner = app as unknown as { busy: string | null; process?: { pid?: number } };
      warmed.push({ busy: inner.busy, javaRunning: inner.process?.pid !== undefined });
    },
  });
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), 'world');
  await app.open();
  await app.importExisting(source, true);
  await app.saveProfile({ executable: process.execPath, args: [fixture, '--lifetime-ms=20000'], stopTimeoutSeconds: 5 });
  await app.startServer(true);
  warmed.length = 0;
  await app.stopServer();
  assert.ok(warmed.some((call) => call.busy?.startsWith('stopServer') && call.javaRunning),
    `the checker is started during Stop before the server has exited (calls: ${JSON.stringify(warmed)})`);
});

test('group Stop reuses the just-taken safety copy instead of snapshotting twice, and only reports Stopped after hand-off completes', { timeout: 60_000 }, async (t) => {
  await mkdir('.test-data', { recursive: true });
  const root = await mkdtemp(path.resolve('.test-data/start-stop-group-reuse-'));
  const relayId = await createIdentity();
  const ownerId = await createIdentity();
  const relay = new RelayNode(path.join(root, 'relay'), relayId);
  const app = new SeedHostApplication(path.join(root, 'profile'), ownerId, {
    resolveGroupLaunchProfile: async (_dir, local) => local,
  });
  t.after(async () => { await app.close(); await relay.close(); await rm(root, { recursive: true, force: true }); });
  await relay.open();
  await relay.listen();
  const endpoint = relay.endpoint!;
  await relay.trust('Owner', ownerId.fingerprint);
  await relay.setOwner(ownerId.fingerprint);
  const lines: string[] = [];
  app.onEvent((event) => { if (event.type === 'log') lines.push(event.line); });
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), 'world-v1');
  await app.open();
  await app.importExisting(source, true);
  await app.saveProfile({ executable: process.execPath, args: [fixture, '--lifetime-ms=20000'], stopTimeoutSeconds: 5 });
  await app.addPeer({ name: 'Group Relay', fingerprint: relay.identity.fingerprint, ...endpoint });
  await app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: true });
  const invite = await relay.createInvite({ minutes: 5, recipient: ownerId.fingerprint, persistAdvertise: false, advertise: { host: '127.0.0.1', port: endpoint.port } });
  await app.joinHostingGroup({ code: invite.code, name: 'Owner', serverId: (await app.getState()).server!.id });
  const group = (await app.getState()).server!.group!.fingerprint;
  await app.startGroup(group, true);
  lines.length = 0;
  await app.stopServer();
  const parkedIdx = lines.findIndex((line) => line.startsWith('Parked ') && line.includes('on the relay'));
  const stoppedIdx = lines.findIndex((line) => line.startsWith('Stopped in '));
  assert.ok(parkedIdx >= 0, `expected relay hand-off log (got: ${lines.join(' | ')})`);
  assert.ok(stoppedIdx > parkedIdx, `Stopped must only be logged after the group copy finishes (parked=${parkedIdx}, stopped=${stoppedIdx})`);
  const stoppedLine = lines[stoppedIdx] ?? '';
  assert.doesNotMatch(stoppedLine, /group copy check/, `group Stop must not take a second snapshot right after safety copy: ${stoppedLine}`);
  assert.match(stoppedLine, /safety copy \d+\.\d s.*group copy \d+\.\d s/);
});
