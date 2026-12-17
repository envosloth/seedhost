import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { OwnershipLedger } from '../dist/src/core/ownership.js';
// "A backup failed" is on the user's list of important notifications: an automatic (scheduled) backup that fails is
// pushed to the window as its own event, so it reaches the notification system even when nobody is looking.
async function fixture(t) {
  const scratch = process.env.TMPDIR || path.resolve('.test-data');
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(path.join(scratch, 'seedhost-backup-failed-'));
  const source = path.join(root, 'source');
  await mkdir(source, { recursive: true });
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'motd=My world\nserver-port=25565\n');
  const identity = await createIdentity();
  const app = new SeedHostApplication(path.join(root, 'profile'), identity);
  await app.open();
  await app.importExisting(source, true);
  const server = (await app.getState()).server;
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  return { app, server, identity, root };
}

test('a disconnected backup drive reports a partial failure and the new local snapshot can be copied on retry', async t => {
  const { app, server, root } = await fixture(t);
  const mirror = path.join(root, 'external');
  await mkdir(mirror);
  await app.setBackupMirrorDir(server.id, mirror);
  await rm(mirror, { recursive: true });
  const events = [];
  app.onEvent(event => { if (event.type === 'backup-failed') events.push(event); });
  const [job] = await app.saveServerSchedule(server.id, { name: 'Nightly', action: 'backup', intervalMinutes: 1, enabled: true });
  await writeFile(path.join(server.serverDir, 'progress.txt'), 'latest save');
  await app.tickServerSchedules(job.nextRunAt + 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].serverId, server.id);
  assert.match(events[0].message, /external.*local|local.*external/i);
  assert.ok(!events[0].message.includes(root));
  const row = (await app.getServerDashboard(server.id)).schedules.find(item => item.id === job.id);
  assert.match(row.lastOutcome, /external.*failed|external.*incomplete/i);
  const revision = (await app.getState()).server.snapshotId;
  assert.notEqual(revision, server.snapshotId);
  await mkdir(mirror);
  const result = await app.mirrorLatestBackup(server.id);
  const { readZip } = await import('../dist/src/core/zip.js');
  const files = await readZip(result.archivePath);
  assert.equal(files.find(file => file.name === 'progress.txt').data.toString(), 'latest save');
  assert.equal((await app.getState()).server.snapshotId, revision);
  assert.equal(events.length, 1);
});

test('a scheduled backup that fails pushes one backup-failed event for that world', async t => {
  const { app, server, identity } = await fixture(t);
  const events = [];
  app.onEvent(event => { if (event.type === 'backup-failed') events.push(event); });
  const [job] = await app.saveServerSchedule(server.id, { name: 'Nightly', action: 'backup', intervalMinutes: 1, enabled: true });
  await new OwnershipLedger(server.ledgerFile, identity.fingerprint).markUncertain();
  await app.tickServerSchedules(job.nextRunAt + 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].serverId, server.id);
  assert.match(events[0].message, /ownership/i);
  assert.doesNotMatch(events[0].message, /^Failed:/, 'plain message, no status prefix');
});

test('Run now shows its own error, so it is not announced again; other scheduled actions are not backups', async t => {
  const { app, server, identity } = await fixture(t);
  const events = [];
  app.onEvent(event => { if (event.type === 'backup-failed') events.push(event); });
  const [backup] = await app.saveServerSchedule(server.id, { name: 'Backup', action: 'backup', intervalMinutes: 120, enabled: true });
  const command = (await app.saveServerSchedule(server.id, { name: 'Say', action: 'command', command: 'say hi', intervalMinutes: 1, enabled: true })).find(j => j.action === 'command');
  await new OwnershipLedger(server.ledgerFile, identity.fingerprint).markUncertain();
  await assert.rejects(app.runServerSchedule(server.id, backup.id), /ownership/i);
  await app.tickServerSchedules(command.nextRunAt + 1);
  assert.deepEqual(events, []);
});
