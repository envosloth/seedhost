import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, utimes, access, stat } from 'node:fs/promises';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { OwnershipLedger } from '../dist/src/core/ownership.js';
import { materializeSnapshot } from '../dist/src/core/snapshots.js';
import { validateCall } from '../dist/src/core/ipc-policy.js';

const renderer = 'file:///app/index.html';
const trusted = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
const HOUR_AGO = new Date(Date.now() - 3600_000);
const exists = file => access(file).then(() => true, () => false);
const old = async file => { await utimes(file, HOUR_AGO, HOUR_AGO); return file; };
async function put(file, bytes, { aged = true } = {}) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, typeof bytes === 'number' ? Buffer.alloc(bytes, 7) : bytes);
  if (aged) await old(file);
  return file;
}
const category = (scan, id) => scan.categories.find(entry => entry.id === id);

async function fixture(t, { appVersion = '0.9.1-beta', worlds = 1 } = {}) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'storage-clean-'));
  const profile = path.join(root, 'profile');
  const app = new SeedHostApplication(profile, await createIdentity(), { appVersion });
  await app.open();
  for (let i = 0; i < worlds; i++) {
    const source = path.join(root, 'world-' + i);
    await mkdir(source);
    await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
    await writeFile(path.join(source, 'shared.bin'), Buffer.alloc(40_000, 1 + i));
    await writeFile(path.join(source, 'level.dat'), 'v0-' + i);
    await app.importExisting(source, true);
  }
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  return { app, root, profile };
}

/** Saves `count` backups whose history automatic retention keeps (recovery evidence defers it), then lifts that. */
async function history(app, count, unique = 10_000) {
  app.saved.pendingGroups.push({ fingerprint: 'a'.repeat(64), parkOnStop: false, adoptable: false, relayName: 'x', since: 1 });
  for (let i = 1; i <= count; i++) {
    const server = (await app.getState()).server;
    await writeFile(path.join(server.serverDir, 'level.dat'), `v${i}`);
    await writeFile(path.join(server.serverDir, 'unique.bin'), Buffer.alloc(unique, i));
    await app.createSnapshot();
  }
  app.saved.pendingGroups.length = 0;
  return app.listSnapshots();
}

test('deleting a backup removes only that backup, frees only the files nothing else uses, and reports both sizes', async t => {
  const { app } = await fixture(t);
  const rows = await history(app, 3);
  assert.equal(rows.length, 4);
  const server = (await app.getState()).server;
  const target = rows[2];
  const result = await app.deleteSnapshot(server.id, target.id);
  // Its own unique.bin (10 000 bytes) and its level.dat ("v1", 2 bytes) go; shared.bin and eula.txt are kept for the others.
  assert.equal(result.freedBytes, 10_002);
  assert.equal(result.backupBytes, target.bytes);
  assert.ok(result.freedBytes < result.backupBytes, 'shared files are not counted as freed');
  const after = await app.listSnapshots();
  assert.deepEqual(after.map(row => row.id), rows.filter(row => row.id !== target.id).map(row => row.id), 'older backups stay listed after a middle one is deleted');
  assert.equal(await exists(path.join(server.storeDir, 'snapshots', target.id + '.json')), false);
  for (const row of after) await materializeSnapshot(server.storeDir, row.id, path.join(server.storeDir, '..', 'verify-' + row.id.slice(0, 8)));
  // The oldest one is still restorable through the normal path.
  await app.restoreSnapshot(rows[3].id);
  assert.equal(await readFile(path.join((await app.getState()).server.serverDir, 'level.dat'), 'utf8'), 'v0-0');
});

test('delete refuses the current backup, pinned ones, ones the ownership record or another world needs, and unknown ones', async t => {
  const { app } = await fixture(t);
  const rows = await history(app, 3);
  const server = (await app.getState()).server;
  await assert.rejects(app.deleteSnapshot(server.id, rows[0].id), /current/i);
  await app.pinSnapshot(server.id, rows[1].id, true);
  await assert.rejects(app.deleteSnapshot(server.id, rows[1].id), /pinned.*unpin/i);
  const listed = await app.listSnapshots();
  assert.equal(listed.find(row => row.id === rows[0].id).deleteBlock, 'current');
  assert.equal(listed.find(row => row.id === rows[1].id).deleteBlock, 'pinned');
  assert.equal(listed.find(row => row.id === rows[2].id).deleteBlock, null);
  await assert.rejects(app.deleteSnapshot(server.id, 'f'.repeat(64)), /list/i);
  await assert.rejects(app.deleteSnapshot('0'.repeat(32), rows[2].id), /world/i);
  // The ownership record points at an older revision (as while the group holds it): that one is needed.
  const ledger = new OwnershipLedger(server.ledgerFile, app.identity.fingerprint);
  await ledger.updateSnapshot(rows[2].id);
  assert.equal((await app.listSnapshots()).find(row => row.id === rows[2].id).deleteBlock, 'group');
  await assert.rejects(app.deleteSnapshot(server.id, rows[2].id), /group still needs/i);
  await ledger.updateSnapshot(server.snapshotId);
  // Another world sharing the store uses this revision as its current one.
  const saved = app.saved.servers[0];
  app.saved.servers.push({ ...saved, id: 'b'.repeat(32), name: 'Other', snapshotId: rows[3].id });
  await assert.rejects(app.deleteSnapshot(server.id, rows[3].id), /another world/i);
  app.saved.servers.pop();
  // Running: nothing is deleted.
  await app.saveProfile({ executable: process.execPath, args: [path.resolve('tools/fake-java-server.mjs'), '--lifetime-ms=30000'] });
  await app.startServer(true);
  await assert.rejects(app.deleteSnapshot(server.id, rows[2].id), /stop/i);
  assert.ok((await app.listSnapshots()).some(row => row.id === rows[2].id), 'a refused delete deletes nothing');
  await app.stopServer();
});

test('free up space scans every category with exact sizes and protects what is in use', async t => {
  const { app, profile } = await fixture(t);
  const rows = await history(app, 3);
  const server = (await app.getState()).server;
  await app.pinSnapshot(server.id, rows[2].id, true);
  const store = server.storeDir;
  // Store data no backup uses: an old orphan object counts, a fresh one (a transfer may be writing it) does not.
  await put(path.join(store, 'objects', 'e'.repeat(64)), 5_000);
  await put(path.join(store, 'objects', 'd'.repeat(64)), 7_000, { aged: false });
  // Leftover old server copies: an unused managed folder; anything not ours stays.
  await put(path.join(profile, 'managed', 'servers', '12345678-1234-1234-1234-123456789abc', 'world', 'region.mca'), 30_000);
  await old(path.join(profile, 'managed', 'servers', '12345678-1234-1234-1234-123456789abc'));
  await put(path.join(profile, 'managed', 'servers', 'notes', 'keep.txt'), 100);
  // Unfinished downloads and staging.
  await put(path.join(store, '.staging-11111111-1111-1111-1111-111111111111', 'part'), 1_000);
  await old(path.join(store, '.staging-11111111-1111-1111-1111-111111111111'));
  await put(path.join(store, '.staging-22222222-2222-2222-2222-222222222222', 'part'), 1_000, { aged: false });
  await put(path.join(profile, 'managed', 'servers', '.seedhost-staging-abc', 'x'), 2_000);
  await old(path.join(profile, 'managed', 'servers', '.seedhost-staging-abc'));
  await put(path.join(profile, 'zip-import-abc', 'server.zip'), 3_000);
  await old(path.join(profile, 'zip-import-abc'));
  // Mod download leftovers.
  await put(path.join(profile, 'mod-downloads', 'mods-xyz', 'a.jar'), 4_000);
  await old(path.join(profile, 'mod-downloads', 'mods-xyz'));
  // Java runtimes: one the world uses, one nobody uses.
  const java = await put(path.join(profile, 'runtimes', 'java-runtime-delta', 'bin', 'java.exe'), 500);
  await put(path.join(profile, 'runtimes', 'java-runtime-gamma', 'bin', 'java.exe'), 6_000);
  await app.saveProfile({ executable: java, args: ['-jar', 'server.jar', 'nogui'] });
  // Update downloads: an old one goes, a newer one waiting to install stays.
  await put(path.join(profile, 'updates', 'v0.9.0-beta', 'SeedHost.zip'), 8_000);
  await put(path.join(profile, 'updates', 'v0.9.2-beta', 'SeedHost.zip'), 9_000);
  // Old logs and crash reports; latest.log and the newest crash report stay.
  await put(path.join(server.serverDir, 'logs', '2026-01-01-1.log.gz'), 1_100);
  await put(path.join(server.serverDir, 'logs', 'latest.log'), 900);
  await put(path.join(server.serverDir, 'crash-reports', 'crash-2026-01-01.txt'), 1_200);
  await put(path.join(server.serverDir, 'crash-reports', 'crash-2026-02-02.txt'), 1_300, { aged: false });
  // Startup cache.
  await put(path.join(profile, 'aot-cache', 'mc-0123456789abcdef01234567.aot'), 12_000);

  const scan = await app.scanStorage({ scope: 'world' });
  assert.deepEqual(scan.categories.map(entry => entry.id), ['old-backups', 'unused-store', 'old-server-copies', 'unfinished', 'mod-downloads', 'java-runtimes', 'old-updates', 'old-logs', 'startup-cache']);
  // Retention keeps 1; rows[2] is pinned, so rows[1] and rows[3] are beyond it. rows[1]'s unique.bin+level.dat go;
  // rows[3] (the import) shares everything except its level.dat with others? it has no unique.bin: 4 bytes ("v0-0").
  assert.equal(category(scan, 'old-backups').items, 2);
  assert.equal(category(scan, 'old-backups').bytes, 10_002 + 4);
  assert.equal(category(scan, 'unused-store').bytes, 5_000);
  assert.equal(category(scan, 'old-server-copies').bytes, 30_000);
  assert.equal(category(scan, 'old-server-copies').items, 1);
  assert.equal(category(scan, 'unfinished').bytes, 1_000 + 2_000 + 3_000);
  assert.equal(category(scan, 'mod-downloads').bytes, 4_000);
  assert.equal(category(scan, 'java-runtimes').bytes, 6_000);
  assert.equal(category(scan, 'java-runtimes').selected, false, 'Java is downloaded again only when needed, so it is not ticked by default');
  assert.equal(category(scan, 'old-updates').bytes, 8_000);
  assert.equal(category(scan, 'old-logs').bytes, 1_100 + 1_200);
  assert.equal(category(scan, 'startup-cache').bytes, 12_000);
  assert.equal(scan.totalBytes, scan.categories.reduce((sum, entry) => sum + entry.bytes, 0));

  const all = scan.categories.map(entry => entry.id);
  const result = await app.freeUpSpace({ scope: 'world', categories: all });
  assert.equal(result.freedBytes, scan.totalBytes);
  for (const entry of scan.categories) assert.equal(result.categories.find(c => c.id === entry.id).freedBytes, entry.bytes, entry.id);
  // Protected things are all still here.
  const listed = await app.listSnapshots();
  assert.deepEqual(listed.map(row => row.id).sort(), [rows[0].id, rows[2].id].sort());
  await materializeSnapshot(store, rows[0].id, path.join(profile, '..', 'verify-current'));
  await materializeSnapshot(store, rows[2].id, path.join(profile, '..', 'verify-pinned'));
  assert.equal(await exists(path.join(store, 'objects', 'd'.repeat(64))), true);
  assert.equal(await exists(path.join(store, '.staging-22222222-2222-2222-2222-222222222222')), true);
  assert.equal(await exists(path.join(profile, 'managed', 'servers', 'notes', 'keep.txt')), true);
  assert.equal(await readFile(path.join(server.serverDir, 'level.dat'), 'utf8'), 'v3');
  assert.equal(await exists(java), true);
  assert.equal(await exists(path.join(profile, 'updates', 'v0.9.2-beta', 'SeedHost.zip')), true);
  assert.equal(await exists(path.join(server.serverDir, 'logs', 'latest.log')), true);
  assert.equal(await exists(path.join(server.serverDir, 'crash-reports', 'crash-2026-02-02.txt')), true);
  // Everything that was freed is gone.
  assert.equal(await exists(path.join(profile, 'runtimes', 'java-runtime-gamma')), false);
  assert.equal(await exists(path.join(profile, 'aot-cache', 'mc-0123456789abcdef01234567.aot')), false);
  assert.equal(await exists(path.join(profile, 'zip-import-abc')), false);
  // A second scan finds nothing left in what was cleared.
  const again = await app.scanStorage({ scope: 'world' });
  assert.equal(again.totalBytes, 0);
});

test('free up space clears only the ticked categories', async t => {
  const { app, profile } = await fixture(t);
  await history(app, 2);
  await put(path.join(profile, 'aot-cache', 'mc-0123456789abcdef01234567.aot'), 12_000);
  await put(path.join(profile, 'mod-downloads', 'mods-xyz', 'a.jar'), 4_000);
  await old(path.join(profile, 'mod-downloads', 'mods-xyz'));
  const before = await app.scanStorage({ scope: 'world' });
  const result = await app.freeUpSpace({ scope: 'world', categories: ['startup-cache'] });
  assert.equal(result.freedBytes, 12_000);
  assert.deepEqual(result.categories.map(entry => entry.id), ['startup-cache']);
  const after = await app.scanStorage({ scope: 'world' });
  assert.equal(category(after, 'old-backups').bytes, category(before, 'old-backups').bytes);
  assert.equal(category(after, 'mod-downloads').bytes, 4_000);
  assert.equal(category(after, 'startup-cache').bytes, 0);
});

test('old backups are found in a shared store without touching another world’s history', async t => {
  const { app } = await fixture(t, { worlds: 2 });
  const state = await app.getState();
  const [first, second] = state.servers;
  // Give the second world (the active one) extra history, then switch to the first.
  const secondRows = await history(app, 2, 3_000);
  assert.equal(secondRows.length, 3);
  await app.selectServer(first.id);
  const scan = await app.scanStorage({ scope: 'world' });
  assert.equal(category(scan, 'old-backups').items, 0, 'the other world’s old backups are not this world’s to clear');
  const appWide = await app.scanStorage({ scope: 'app' });
  assert.equal(category(appWide, 'old-backups').items, 2);
  await app.freeUpSpace({ scope: 'world', categories: ['old-backups', 'unused-store'] });
  await app.selectServer(second.id);
  assert.equal((await app.listSnapshots()).length, 3);
  await app.freeUpSpace({ scope: 'app', categories: ['old-backups'] });
  assert.equal((await app.listSnapshots()).length, 1);
  await app.selectServer(first.id);
  assert.equal((await app.listSnapshots()).length, 1);
});

test('app-wide scope also covers other worlds’ old logs; a world scope does not', async t => {
  const { app } = await fixture(t, { worlds: 2 });
  const [first, second] = (await app.getState()).servers;
  const firstDir = app.saved.servers.find(entry => entry.id === first.id).serverDir;
  await put(path.join(firstDir, 'logs', '2026-01-01-1.log.gz'), 700);
  const world = await app.scanStorage({ scope: 'world' });
  assert.equal((await app.getState()).server.id, second.id);
  assert.equal(category(world, 'old-logs').bytes, 0);
  const appWide = await app.scanStorage({ scope: 'app' });
  assert.equal(category(appWide, 'old-logs').bytes, 700);
});

test('nothing to free reports zero, and a running server blocks scanning and clearing', async t => {
  const { app } = await fixture(t);
  const scan = await app.scanStorage({ scope: 'world' });
  assert.equal(scan.totalBytes, 0);
  assert.equal((await app.freeUpSpace({ scope: 'world', categories: ['old-backups'] })).freedBytes, 0);
  await app.saveProfile({ executable: process.execPath, args: [path.resolve('tools/fake-java-server.mjs'), '--lifetime-ms=30000'] });
  await app.startServer(true);
  await assert.rejects(app.scanStorage({ scope: 'app' }), /stop/i);
  await assert.rejects(app.freeUpSpace({ scope: 'app', categories: ['startup-cache'] }), /stop/i);
  await app.stopServer();
});

test('IPC validation for deleting backups and freeing space', () => {
  const call = (method, payload) => validateCall(method, payload, renderer, renderer, trusted);
  assert.deepEqual(call('scanStorage', { scope: 'world' }), { scope: 'world' });
  assert.deepEqual(call('scanStorage', { scope: 'app' }), { scope: 'app' });
  assert.throws(() => call('scanStorage', { scope: 'disk' }), /scope/i);
  assert.deepEqual(call('freeUpSpace', { scope: 'app', categories: ['startup-cache', 'old-logs'] }), { scope: 'app', categories: ['startup-cache', 'old-logs'] });
  assert.throws(() => call('freeUpSpace', { scope: 'app', categories: ['everything'] }), /categor/i);
  assert.throws(() => call('freeUpSpace', { scope: 'app', categories: 'startup-cache' }), /categor/i);
  assert.throws(() => call('freeUpSpace', { scope: 'app', categories: ['old-logs', 'old-logs'] }), /categor/i);
  assert.deepEqual(call('deleteSnapshot', { id: 'a'.repeat(32), snapshotId: 'b'.repeat(64) }), { id: 'a'.repeat(32), snapshotId: 'b'.repeat(64) });
  assert.throws(() => call('deleteSnapshot', { id: 'a'.repeat(32), snapshotId: '../x' }), /backup|snapshot/i);
  assert.throws(() => call('deleteSnapshot', { id: 'nope', snapshotId: 'b'.repeat(64) }), /server|world/i);
});
