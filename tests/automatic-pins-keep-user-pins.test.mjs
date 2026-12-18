import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { readHostingPrefs } from '../dist/src/core/hosting-prefs.js';

// Pinned backups are promised to survive clean-up. The automatic "Before resetting world" / "Before optimizing" /
// "Before switching to…" backups may replace an older automatic pin, but never a backup the person pinned.
async function world(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'sh-pins-'));
  const profile = path.join(root, 'profile');
  const app = new SeedHostApplication(profile, await createIdentity());
  t.after(async () => { await app.close().catch(() => undefined); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await app.open();
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'level-name=world\nlevel-seed=1\n');
  await writeFile(path.join(source, 'world.dat'), 'v1');
  await app.importExisting(source, true);
  const server = (await app.getState()).server;
  let n = 1;
  const pinNewBackup = async () => {
    await writeFile(path.join(server.serverDir, 'world.dat'), `v${++n}`);
    await app.createSnapshot();
    const id = (await app.getState()).server.snapshotId;
    await app.pinSnapshot(server.id, id, true);
    return id;
  };
  const pins = async () => (await readHostingPrefs(profile)).servers[server.id].pinnedSnapshots;
  return { app, server, pinNewBackup, pins };
}

test('resetting the world never unpins backups the person pinned', async (t) => {
  const { app, server, pinNewBackup, pins } = await world(t);
  const mine = [await pinNewBackup(), await pinNewBackup()];
  await app.resetWorld(server.id, { seedMode: 'random' });
  assert.deepEqual((await pins()).sort(), [...mine].sort());
  // And the next ordinary backup's clean-up keeps them.
  await app.createSnapshot();
  const rows = await app.listSnapshots();
  for (const id of mine) assert.ok(rows.some((row) => row.id === id), 'pinned backup survived clean-up');
  assert.ok((await app.getState()).logs.some((line) => /kept your 2 pinned backups/i.test(line)), 'the log says the automatic backup was not pinned');
});

test('a newer automatic backup replaces the older automatic pin, not the person\'s own pin', async (t) => {
  const { app, server, pinNewBackup, pins } = await world(t);
  const mine = await pinNewBackup();
  await app.resetWorld(server.id, { seedMode: 'random' });
  const firstAutomatic = (await pins()).find((id) => id !== mine);
  assert.ok(firstAutomatic, 'the first automatic backup was pinned in the free slot');
  await app.resetWorld(server.id, { seedMode: 'random' });
  const now = await pins();
  assert.ok(now.includes(mine), 'the person\'s pin is kept');
  assert.ok(!now.includes(firstAutomatic), 'the older automatic pin made room');
  assert.equal(now.length, 2);
});
