import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';

// Joining a friend's group without downloading its world yet leaves a "pending group": it has no local backups, so it
// must not switch off automatic backup clean-up for every world on this PC.
test('a joined group whose world is not downloaded yet does not stop backup clean-up', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'sh-pending-retention-'));
  const app = new SeedHostApplication(path.join(root, 'profile'), await createIdentity());
  t.after(async () => { await app.close().catch(() => undefined); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await app.open();
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.dat'), 'v0');
  await app.importExisting(source, true);
  const server = (await app.getState()).server;
  app.saved.pendingGroups.push({ fingerprint: 'a'.repeat(64), parkOnStop: false, adoptable: false, relayName: 'Buddy', since: Date.now() });
  for (let n = 1; n <= 4; n++) { await writeFile(path.join(server.serverDir, 'world.dat'), 'v' + n); await app.createSnapshot(); }
  const manifests = (await readdir(path.join(server.storeDir, 'snapshots'))).filter((name) => name.endsWith('.json'));
  assert.ok(manifests.length <= 2, `clean-up ran (default keeps 1 plus the latest's predecessor at most): ${manifests.length} kept`);
  const scan = await app.scanStorage({ scope: 'world' });
  const old = scan.categories.find((category) => category.id === 'old-backups');
  assert.ok(!old || !/pending|recovery/i.test(JSON.stringify(old)), JSON.stringify(old));
});

test('an interrupted claim still keeps every backup for its recovery', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'sh-activation-retention-'));
  const app = new SeedHostApplication(path.join(root, 'profile'), await createIdentity());
  t.after(async () => { await app.close().catch(() => undefined); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await app.open();
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.dat'), 'v0');
  await app.importExisting(source, true);
  const server = (await app.getState()).server;
  app.saved.activation = { serverId: 'b'.repeat(32), pending: null, previousActiveServerId: server.id };
  for (let n = 1; n <= 3; n++) { await writeFile(path.join(server.serverDir, 'world.dat'), 'v' + n); await app.createSnapshot(); }
  const manifests = (await readdir(path.join(server.storeDir, 'snapshots'))).filter((name) => name.endsWith('.json'));
  assert.equal(manifests.length, 4, 'nothing was pruned while the claim is unresolved');
  app.saved.activation = null;
});
