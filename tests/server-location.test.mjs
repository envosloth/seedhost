import test from 'node:test';
import assert from 'node:assert/strict';
import { access, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { createSnapshot as createStoreSnapshot, readSnapshot } from '../dist/src/core/snapshots.js';

// Where a server's files and per-server backups live on this PC: a chosen folder for a shared (group) world, and
// moving a server's files + per-server backups from the Files tab. Runs in Hermes scratch with synthetic worlds.
const LOCATION = 'Seed Hosting servers';
const BACKUPS = 'backups';
const fakeJava = { executable: process.execPath, args: [path.resolve('tools/fake-java-server.mjs'), '--lifetime-ms=30000'] };
const legacy = { groupHandbackCheckMs: 0, groupHandbackWaitMs: 300 };
const exists = async (file) => { try { await access(file); return true; } catch { return false; } };
const same = (a, b) => process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);

async function scratchRoot(t, prefix) {
  const scratch = process.env.TMPDIR;
  assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
  return mkdtemp(path.join(scratch, prefix));
}

async function setup(t, options = {}) {
  const root = await scratchRoot(t, 'seedhost-location-');
  const profile = path.join(root, 'profile');
  const identity = await createIdentity();
  const apps = [];
  const make = async (extra = {}) => {
    const app = new SeedHostApplication(profile, identity, { ...options, ...extra });
    await app.open(); apps.push(app); return app;
  };
  const app = await make();
  t.after(async () => {
    for (const entry of apps.reverse()) await entry.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  });
  return { root, profile, identity, app, make };
}

async function source(root, name) {
  const dir = path.join(root, name);
  await mkdir(path.join(dir, 'world', 'region'), { recursive: true });
  await mkdir(path.join(dir, 'config', 'deep'), { recursive: true });
  await writeFile(path.join(dir, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(dir, 'server.properties'), 'motd=' + name + '\nserver-port=0\n');
  await writeFile(path.join(dir, 'world', 'level.dat'), randomBytes(2048));
  await writeFile(path.join(dir, 'world', 'region', 'r.0.0.mca'), randomBytes(300 * 1024));
  await writeFile(path.join(dir, 'config', 'deep', 'setting.toml'), 'value = "' + name + '"\n');
  return dir;
}

async function inventory(dir) {
  const out = {};
  async function walk(current, prefix) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const relative = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isDirectory()) { out[relative + '/'] = 'dir'; await walk(path.join(current, entry.name), relative); }
      else out[relative] = createHash('sha256').update(await readFile(path.join(current, entry.name))).digest('hex');
    }
  }
  await walk(dir, '');
  return out;
}

async function fileInventory(dir) {
  const all = await inventory(dir);
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== 'dir'));
}

async function imported(t, options) {
  const f = await setup(t, options);
  await f.app.importExisting(await source(f.root, 'alpha'), true);
  const server = (await f.app.getState()).server;
  // Folders the snapshot does not carry (an empty one) are part of the user's files too.
  await mkdir(path.join(server.serverDir, 'empty-folder'));
  return { ...f, server };
}

test('a stopped server’s files and per-server backups move to the chosen folder byte for byte, the old copies go, and it still opens, restores, and starts', async t => {
  const f = await imported(t);
  // Keep 3 backups and create a second pinned revision so history moves with the server.
  await f.app.saveServerHostingPrefs(f.server.id, { backupRetentionCount: 3 });
  const firstSnap = f.server.snapshotId;
  await f.app.pinSnapshot(f.server.id, firstSnap, true);
  await writeFile(path.join(f.server.serverDir, 'world', 'level.dat'), randomBytes(2048));
  await f.app.createSnapshot();
  const secondSnap = (await f.app.getState()).server.snapshotId;
  assert.notEqual(secondSnap, firstSnap);
  const snapsBefore = await f.app.listSnapshots();
  assert.equal(snapsBefore.length, 2);

  const before = await inventory(f.server.serverDir);
  const target = path.join(f.root, 'Games');
  await mkdir(target);
  const result = await f.app.moveServerFiles(f.server.id, target);
  const state = await f.app.getState();

  assert.ok(same(path.dirname(state.server.serverDir), path.join(target, LOCATION)), state.server.serverDir);
  assert.ok(same(path.dirname(state.server.storeDir), path.join(target, LOCATION, BACKUPS)), 'per-server backups move with the server: ' + state.server.storeDir);
  assert.ok(same(result.serverDir, state.server.serverDir));
  assert.ok(same(result.storeDir, state.server.storeDir));
  assert.equal(result.oldFolderRemoved, true);
  assert.equal(result.snapshots, 2);
  assert.deepEqual(await inventory(state.server.serverDir), before, 'every file and folder arrives unchanged');
  assert.equal(await exists(f.server.serverDir), false, 'the old working copy is deleted only after the new one is in place');
  // AppData shared store has this server's moved snapshots freed when no other server uses them.
  assert.equal(await exists(path.join(f.profile, 'managed', 'store', 'snapshots', `${firstSnap}.json`)), false, 'moved snapshot freed from AppData store');
  assert.equal(await exists(path.join(f.profile, 'managed', 'store', 'snapshots', `${secondSnap}.json`)), false, 'moved snapshot freed from AppData store');
  // Every snapshot is intact and readable in the moved per-server store.
  assert.deepEqual(await f.app.listSnapshots(), snapsBefore);
  await readSnapshot(state.server.storeDir, firstSnap);
  await readSnapshot(state.server.storeDir, secondSnap);
  assert.deepEqual(state.server.location, { folder: state.server.serverDir, storeFolder: state.server.storeDir, chosenFolder: path.resolve(target), isDefault: false });
  assert.equal(state.serverMove, null, 'no move is reported once it finished');
  assert.equal(await exists(path.join(f.profile, 'server-move.json')), false, 'the move journal is cleared');
  // The Files tab follows the new folder.
  assert.ok(same(await f.app.resolveServerFolder(f.server.id), state.server.serverDir));
  assert.ok((await f.app.listServerFiles(f.server.id, '')).entries.some(entry => entry.name === 'world'));
  assert.match((await f.app.readServerFile(f.server.id, 'server.properties')).text, /motd=alpha/);
  // Reopen app: serverDir and storeDir persist; backups, restore, and start all follow.
  await f.app.close();
  const reopened = await f.make();
  assert.ok(same((await reopened.getState()).server.serverDir, state.server.serverDir));
  assert.ok(same((await reopened.getState()).server.storeDir, state.server.storeDir));
  assert.equal((await reopened.listSnapshots()).length, 2);
  await reopened.saveProfile(fakeJava);
  await reopened.startServer(true);
  try {
    const running = await reopened.getState();
    assert.equal(running.server.state, 'running');
    assert.ok(running.logs.some(line => line.includes(JSON.stringify(state.server.serverDir).slice(1, -1))), 'the server process runs in the moved folder');
  } finally { await reopened.stopServer(); }
  const afterStop = (await reopened.getState()).server;
  assert.equal(afterStop.ownership.state, 'owned');
  assert.ok(same(afterStop.storeDir, state.server.storeDir), 'final stop snapshot stays in the moved store');
  await readSnapshot(afterStop.storeDir, afterStop.snapshotId);
  // Restoring an older backup puts the restored working copy next to the moved server.
  await reopened.restoreSnapshot(firstSnap);
  const afterRestore = (await reopened.getState()).server;
  assert.ok(same(path.dirname(afterRestore.serverDir), path.join(target, LOCATION)));
  assert.ok(same(afterRestore.storeDir, state.server.storeDir));
});

test('moving one server out of the shared AppData store preserves another server’s backups; deleting the moved server removes its dedicated store', async t => {
  const f = await imported(t);
  await f.app.importExisting(await source(f.root, 'bravo'), true);
  const bravo = (await f.app.getState()).server;
  await f.app.selectServer(f.server.id);
  const target = path.join(f.root, 'Games');
  await mkdir(target);
  await f.app.moveServerFiles(f.server.id, target);
  const movedAlpha = (await f.app.getState()).server;
  assert.ok(same(path.dirname(movedAlpha.storeDir), path.join(target, LOCATION, BACKUPS)));
  // Bravo's backups remain untouched in AppData's shared store.
  await readSnapshot(bravo.storeDir, bravo.snapshotId);
  assert.equal(await exists(path.join(f.profile, 'managed', 'store', 'snapshots', `${f.server.snapshotId}.json`)), false, 'alpha snapshot pruned from shared AppData store');
  assert.equal(await exists(path.join(f.profile, 'managed', 'store', 'snapshots', `${bravo.snapshotId}.json`)), true, 'bravo snapshot kept in shared AppData store');
  // Deleting alpha removes its moved files, its dedicated backup store, and tidies the empty folder.
  await f.app.deleteServer(movedAlpha.id);
  assert.equal(await exists(movedAlpha.serverDir), false);
  assert.equal(await exists(movedAlpha.storeDir), false);
  assert.equal(await exists(path.join(target, LOCATION)), false, 'emptied Seed Hosting servers folder is tidied');
  // Bravo still works and can clean up cleanly.
  await f.app.selectServer(bravo.id);
  assert.equal((await f.app.listSnapshots()).length, 1);
  await f.app.cleanUp();
});

test('moving one server out of the shared AppData store never deletes backups there that aren’t its own', async t => {
  const f = await imported(t);
  await f.app.importExisting(await source(f.root, 'bravo'), true);
  const bravo = (await f.app.getState()).server;
  await f.app.saveServerHostingPrefs(bravo.id, { backupRetentionCount: 3 });
  for (let i = 0; i < 2; i++) {
    await writeFile(path.join(bravo.serverDir, 'world', 'level.dat'), randomBytes(2048));
    await f.app.createSnapshot();
  }
  // Restoring an older backup leaves the newer revisions on their own branch: they are bravo's history too.
  await f.app.restoreSnapshot(bravo.snapshotId);
  await writeFile(path.join((await f.app.getState()).server.serverDir, 'world', 'level.dat'), randomBytes(2048));
  await f.app.createSnapshot();
  await f.app.createSnapshot().catch(() => undefined);
  const storeSnaps = path.join(f.profile, 'managed', 'store', 'snapshots');
  const bravoIds = (await readdir(storeSnaps)).map(name => name.replace(/\.json$/, '')).filter(id => id !== f.server.snapshotId);
  assert.ok(bravoIds.length >= 3, 'bravo has several backups before the move: ' + bravoIds.length);
  // A verified copy received from a friend and kept without being activated lives in the same store; it is not alpha's.
  const replica = await createStoreSnapshot(await source(f.root, 'received'), path.join(f.profile, 'managed', 'store'));
  bravoIds.push(replica.id);
  await f.app.selectServer(f.server.id);
  const target = path.join(f.root, 'Games');
  await mkdir(target);
  await f.app.moveServerFiles(f.server.id, target);
  for (const id of bravoIds) await readSnapshot(bravo.storeDir, id);
  await f.app.selectServer(bravo.id);
  assert.equal((await f.app.listSnapshots())[0].id, (await f.app.getState()).server.snapshotId);
});

test('a folder another Seed Hosting profile already keeps servers in is refused, so neither can delete the other’s worlds', async t => {
  const f = await imported(t);
  const shared = path.join(f.root, 'Shared games');
  await mkdir(shared);
  await f.app.moveServerFiles(f.server.id, shared);
  const mine = (await f.app.getState()).server;
  const mineFiles = await inventory(mine.serverDir);
  const otherRoot = await scratchRoot(t, 'seedhost-location-other-');
  const other = new SeedHostApplication(path.join(otherRoot, 'profile'), await createIdentity(), {});
  t.after(async () => { await other.close().catch(() => undefined); await rm(otherRoot, { recursive: true, force: true }); });
  await other.open();
  await other.importExisting(await source(otherRoot, 'charlie'), true);
  const theirs = (await other.getState()).server;
  await assert.rejects(other.moveServerFiles(theirs.id, shared), /another copy of Seed Hosting/i);
  assert.match((await other.inspectServerLocation(shared)).problem ?? '', /another copy of Seed Hosting/i);
  assert.ok(same((await other.getState()).server.serverDir, theirs.serverDir), 'nothing moved');
  await other.cleanUp();
  assert.deepEqual(await inventory(mine.serverDir), mineFiles, 'the first profile’s world is untouched');
});

test('moving between two drives’ folders and back to Seed Hosting’s own folder moves files and backups cleanly', async t => {
  const f = await imported(t);
  const before = await inventory(f.server.serverDir);
  const driveA = await scratchRoot(t, 'seedhost-location-drive-a-'), driveB = await scratchRoot(t, 'seedhost-location-drive-b-');
  t.after(async () => { await rm(driveA, { recursive: true, force: true }); await rm(driveB, { recursive: true, force: true }); });
  await f.app.moveServerFiles(f.server.id, driveA);
  const first = (await f.app.getState()).server;
  assert.ok(same(path.dirname(first.serverDir), path.join(driveA, LOCATION)));
  assert.ok(same(path.dirname(first.storeDir), path.join(driveA, LOCATION, BACKUPS)));
  await f.app.moveServerFiles(f.server.id, driveB);
  const second = (await f.app.getState()).server;
  assert.ok(same(path.dirname(second.serverDir), path.join(driveB, LOCATION)));
  assert.ok(same(path.dirname(second.storeDir), path.join(driveB, LOCATION, BACKUPS)));
  assert.deepEqual(await inventory(second.serverDir), before);
  await readSnapshot(second.storeDir, second.snapshotId);
  assert.equal(await exists(path.join(driveA, LOCATION)), false, 'an emptied Seed Hosting servers folder (and its backups subfolder) is tidied away');
  // null = Seed Hosting's own folder (the default).
  await f.app.moveServerFiles(f.server.id, null);
  const back = (await f.app.getState()).server;
  assert.ok(same(path.dirname(back.serverDir), path.join(f.profile, 'managed', 'servers')));
  assert.ok(same(path.dirname(back.storeDir), path.join(f.profile, 'managed', 'stores')));
  assert.deepEqual(back.location, { folder: back.serverDir, storeFolder: back.storeDir, chosenFolder: null, isDefault: true });
  assert.deepEqual(await inventory(back.serverDir), before);
  await readSnapshot(back.storeDir, back.snapshotId);
  assert.equal(await exists(path.join(driveB, LOCATION)), false);
});

test('an app that quits while copying keeps the server and backups where they were; the next start removes the half-made copies', async t => {
  let reached, release;
  const atCopy = new Promise(resolve => { reached = resolve; }), gate = new Promise((_, reject) => { release = reject; });
  gate.catch(() => {});
  const f = await imported(t, { serverMoveHooks: { afterCopy: async () => { reached(); await gate; } } });
  const before = await inventory(f.server.serverDir);
  const target = path.join(f.root, 'Interrupted');
  await mkdir(target);
  const moving = f.app.moveServerFiles(f.server.id, target);
  moving.catch(() => {});
  await atCopy;
  assert.equal(await exists(path.join(f.profile, 'server-move.json')), true, 'the move is journalled before anything is copied');
  assert.ok((await readdir(path.join(target, LOCATION))).length >= 1, 'the staging copy exists while the app is “gone”');
  // A fresh app over the same profile stands in for the next launch after a crash.
  const next = await f.make({ serverMoveHooks: undefined });
  const state = await next.getState();
  assert.ok(same(state.server.serverDir, f.server.serverDir), 'the library still points at the original folder');
  assert.ok(same(state.server.storeDir, f.server.storeDir), 'the library still points at the original backup store');
  assert.deepEqual(await inventory(state.server.serverDir), before, 'the original files are untouched');
  await readSnapshot(state.server.storeDir, state.server.snapshotId);
  assert.equal(await exists(path.join(target, LOCATION)), false, 'the half-made copy and staged backups are removed');
  assert.equal(await exists(path.join(f.profile, 'server-move.json')), false, 'the journal is cleared');
  assert.ok(state.logs.some(line => /move.*interrupted|interrupted.*move/i.test(line)), 'the user is told what happened');
  release(new Error('simulated crash'));
  await assert.rejects(moving, /simulated crash/);
});

test('an app that quits right after switching finishes the move (including cleaning old backups) on the next start', async t => {
  let reached, release;
  const atSwitch = new Promise(resolve => { reached = resolve; }), gate = new Promise(resolve => { release = resolve; });
  const f = await imported(t, { serverMoveHooks: { afterSwitch: async () => { reached(); await gate; } } });
  const before = await inventory(f.server.serverDir);
  const target = path.join(f.root, 'Switched');
  await mkdir(target);
  const moving = f.app.moveServerFiles(f.server.id, target);
  await atSwitch;
  const next = await f.make({ serverMoveHooks: undefined });
  const state = await next.getState();
  assert.ok(same(path.dirname(state.server.serverDir), path.join(target, LOCATION)), 'the switched library is kept');
  assert.ok(same(path.dirname(state.server.storeDir), path.join(target, LOCATION, BACKUPS)), 'the switched store is kept');
  assert.deepEqual(await inventory(state.server.serverDir), before);
  await readSnapshot(state.server.storeDir, state.server.snapshotId);
  assert.equal(await exists(f.server.serverDir), false, 'the old copy is removed on the next start');
  assert.equal(await exists(path.join(f.profile, 'server-move.json')), false);
  release();
  await moving;
});

test('unsafe targets, backup mirror conflict, and a running server are refused before anything is copied', async t => {
  const f = await imported(t);
  const other = path.join(f.root, 'other');
  await f.app.importExisting(await source(f.root, 'bravo'), true);
  const bravo = (await f.app.getState()).server;
  await f.app.selectServer(f.server.id);
  const mirror = path.join(f.root, 'Mirror'); await mkdir(mirror);
  await f.app.setBackupMirrorDir(f.server.id, mirror);
  const before = await inventory(f.server.serverDir);
  const real = path.join(f.root, 'real'); await mkdir(real);
  const link = path.join(f.root, 'link'); await symlink(real, link, process.platform === 'win32' ? 'junction' : 'dir');
  const blocked = path.join(f.root, 'blocked'); await mkdir(blocked); await writeFile(path.join(blocked, LOCATION), 'a file, not a folder');
  const cases = [
    ['relative', /full folder path|absolute/i],
    [other, /doesn’t exist|could not be found|no longer exists/i],
    [f.profile, /Seed Hosting’s own data/i],
    [path.join(f.profile, 'managed'), /Seed Hosting’s own data/i],
    [bravo.serverDir, /another server’s folder|server’s files/i],
    [path.join(f.server.serverDir, 'world'), /another server’s folder|server’s files/i],
    [mirror, /backup mirror/i],
    [link, /shortcut|link|junction/i],
    [blocked, /can’t write|can’t create|not writable/i],
  ];
  for (const [target, expected] of cases) {
    await assert.rejects(f.app.moveServerFiles(f.server.id, target), expected, String(target));
  }
  // Already there: the default folder for a server that is in the default folder.
  await assert.rejects(f.app.moveServerFiles(f.server.id, null), /already/i);
  // A full drive.
  await f.app.close();
  const full = await f.make({ serverMoveReserveBytes: Number.MAX_SAFE_INTEGER - 1 });
  await assert.rejects(full.moveServerFiles(f.server.id, real), /free space|enough space/i);
  // A running server is never moved.
  await full.saveProfile(fakeJava);
  await full.startServer(true);
  try { await assert.rejects(full.moveServerFiles(f.server.id, real), /Stop the server/i); }
  finally { await full.stopServer(); }
  const state = await full.getState();
  assert.ok(same(state.server.serverDir, f.server.serverDir));
  assert.ok(same(state.server.storeDir, f.server.storeDir));
  const after = await inventory(state.server.serverDir);
  for (const key of Object.keys(before)) if (!key.startsWith('logs')) assert.equal(after[key], before[key], key);
  assert.deepEqual(await readdir(real), [], 'nothing was copied anywhere');
  assert.equal(await exists(path.join(f.profile, 'server-move.json')), false);
});

test('a folder whose files would exceed Windows’ path limit is refused with a plain reason', { skip: process.platform !== 'win32' }, async t => {
  const f = await imported(t);
  let deep = path.join(f.root, 'deep');
  while (deep.length < 200) deep = path.join(deep, 'a-long-folder-name');
  await mkdir(deep, { recursive: true });
  await assert.rejects(f.app.moveServerFiles(f.server.id, deep), /too long/i);
  assert.ok(same((await f.app.getState()).server.serverDir, f.server.serverDir));
});

async function groupFixture(t, memberOptions = {}) {
  const root = await scratchRoot(t, 'seedhost-location-group-');
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Shared world' });
  const options = { ...legacy, resolveGroupLaunchProfile: async () => fakeJava };
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), options);
  const member = new SeedHostApplication(path.join(root, 'member'), await createIdentity(), { ...options, ...memberOptions });
  t.after(async () => {
    await member.close().catch(() => undefined); await owner.close().catch(() => undefined); await relay.close();
    await rm(root, { recursive: true, force: true });
  });
  await relay.open(); await relay.listen(); await owner.open(); await member.open();
  await relay.trust('Owner', owner.identity.fingerprint);
  await relay.setOwner(owner.identity.fingerprint);
  await owner.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  await owner.importExisting(await source(root, 'shared'), true);
  await owner.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member' });
  return { root, owner, member, relay, pin: relay.identity.fingerprint };
}

test('a shared world reports world size + drive free space, downloads files and backups into the chosen folder, runs there and hands back on stop', async t => {
  const { root, owner, member, relay, pin } = await groupFixture(t);
  const expectedFiles = await fileInventory((await owner.getState()).server.serverDir);
  await owner.parkAtRelay(); await relay.settled();
  const chosen = path.join(root, 'Member games');
  await mkdir(chosen);
  const preInfo = await member.sharedInstallLocationInfo(pin);
  assert.ok(Number.isSafeInteger(preInfo.worldBytes) && preInfo.worldBytes > 300 * 1024, 'relay reports world size before downloading: ' + preInfo.worldBytes);
  assert.ok(Number.isSafeInteger(preInfo.defaultFreeBytes) && preInfo.defaultFreeBytes > 0);
  const offered = await member.inspectServerLocation(chosen);
  assert.ok(same(offered.folder, chosen));
  assert.equal(offered.problem, null);
  assert.ok(Number.isSafeInteger(offered.freeBytes) && offered.freeBytes > 0, 'free space on the chosen drive is shown before downloading');
  await member.startGroup(pin, true, { location: chosen });
  const state = await member.getState();
  assert.equal(state.server.state, 'running');
  assert.ok(same(path.dirname(state.server.serverDir), path.join(chosen, LOCATION)), state.server.serverDir);
  assert.ok(same(path.dirname(state.server.storeDir), path.join(chosen, LOCATION, BACKUPS)), 'shared world backups land in chosen folder too: ' + state.server.storeDir);
  assert.deepEqual(state.server.location, { folder: state.server.serverDir, storeFolder: state.server.storeDir, chosenFolder: path.resolve(chosen), isDefault: false });
  const got = await fileInventory(state.server.serverDir);
  for (const [key, value] of Object.entries(expectedFiles)) assert.equal(got[key], value, key);
  const remembered = await member.serverLocationDefaults();
  assert.ok(same(remembered.last.folder, chosen), 'the choice is remembered for next time');
  assert.ok(same(remembered.defaultFolder, path.join(root, 'member', 'managed', 'servers')));
  await member.stopServer(); await relay.settled();
  assert.equal((await relay.custody()).state, 'owned', 'Stop still hands the world back to the always-on PC');
  assert.equal((await member.getState()).server.ownership.state, 'transferred');
  assert.ok(same((await member.getState()).server.storeDir, state.server.storeDir));
});

test('claimPendingGroup (member-download workflow) downloads files and backups into the chosen folder and refuses insufficient free space before claiming', async t => {
  const { root, owner, member, relay, pin } = await groupFixture(t, { serverMoveReserveBytes: Number.MAX_SAFE_INTEGER - 1 });
  await owner.parkAtRelay(); await relay.settled();
  const chosen = path.join(root, 'Full drive'); await mkdir(chosen);
  const custodyBefore = await relay.custody();
  await assert.rejects(member.claimPendingGroup(pin, { location: chosen }), /free space|enough space/i);
  assert.deepEqual(await relay.custody(), custodyBefore, 'insufficient free space refuses before claiming custody');
  assert.equal((await member.getState()).servers.length, 0);
  // Now with normal reserve, claimPendingGroup succeeds into chosen folder.
  const okFixture = await groupFixture(t);
  await okFixture.owner.parkAtRelay(); await okFixture.relay.settled();
  const okChosen = path.join(okFixture.root, 'Member downloads'); await mkdir(okChosen);
  await okFixture.member.claimPendingGroup(okFixture.pin, { location: okChosen }); await okFixture.relay.settled();
  const server = (await okFixture.member.getState()).server;
  assert.ok(same(path.dirname(server.serverDir), path.join(okChosen, LOCATION)));
  assert.ok(same(path.dirname(server.storeDir), path.join(okChosen, LOCATION, BACKUPS)));
});

test('“Use default” for a shared world keeps the download’s own space checks: the up-front reserve applies to a chosen folder only', async t => {
  // A reserve no drive can meet: a chosen folder is refused up front, the default folder is not (as before this feature,
  // the transfer and the install still check the world's size plus their own reserve on that drive).
  const { root, owner, member, relay, pin } = await groupFixture(t, { serverMoveReserveBytes: Number.MAX_SAFE_INTEGER - 1 });
  await owner.parkAtRelay(); await relay.settled();
  const chosen = path.join(root, 'Chosen'); await mkdir(chosen);
  await assert.rejects(member.claimPendingGroup(pin, { location: chosen }), /enough free space on that drive/);
  assert.equal((await relay.custody()).state, 'owned', 'refused before claiming');
  await member.claimPendingGroup(pin, { location: null }); await relay.settled();
  const server = (await member.getState()).server;
  assert.ok(same(path.dirname(server.serverDir), path.join(root, 'member', 'managed', 'servers')), server.serverDir);
  assert.equal(server.location.isDefault, true);
});

test('Clean up removes a backup folder an interrupted shared download left in the chosen folder, and keeps the live one', async t => {
  const { root, owner, member, relay, pin } = await groupFixture(t);
  await owner.parkAtRelay(); await relay.settled();
  const chosen = path.join(root, 'Games'); await mkdir(chosen);
  await member.claimPendingGroup(pin, { location: chosen }); await relay.settled();
  const live = (await member.getState()).server.storeDir;
  const backups = path.join(chosen, LOCATION, BACKUPS);
  const abandoned = path.join(backups, '0123456789abcdef'), fresh = path.join(backups, 'fedcba9876543210');
  for (const dir of [abandoned, fresh]) { await mkdir(path.join(dir, 'objects'), { recursive: true }); await writeFile(path.join(dir, 'objects', 'part'), 'x'); }
  const old = new Date(Date.now() - 20 * 60 * 1000);
  await utimes(abandoned, old, old);
  await member.cleanUp();
  assert.equal(await exists(abandoned), false, 'an abandoned download’s backup folder goes');
  assert.equal(await exists(fresh), true, 'a folder touched in the last few minutes is left alone');
  assert.equal(await exists(path.join(live, 'snapshots')), true, 'the server’s own backups stay');
});

test('Clean up also clears an interrupted download from the folder chosen last time, even when no server lives there', async t => {
  const { root, owner, member, relay, pin } = await groupFixture(t, { serverMoveReserveBytes: Number.MAX_SAFE_INTEGER - 1 });
  await owner.parkAtRelay(); await relay.settled();
  const other = path.join(root, 'Other drive'); await mkdir(other);
  // The folder is set up and remembered, then this download stops (here: refused for space; in real life the app closed).
  await assert.rejects(member.claimPendingGroup(pin, { location: other }), /enough free space/);
  assert.ok(same((await member.serverLocationDefaults()).last.folder, other));
  const orphan = path.join(other, LOCATION, BACKUPS, 'aaaaaaaaaaaaaaaa');
  await mkdir(path.join(orphan, 'objects'), { recursive: true }); await writeFile(path.join(orphan, 'objects', 'part'), 'x');
  const old = new Date(Date.now() - 20 * 60 * 1000);
  await utimes(orphan, old, old);
  await member.importExisting(await source(root, 'local'), true);
  await member.cleanUp();
  assert.equal(await exists(path.join(other, LOCATION)), false, 'the abandoned download and its emptied folder go');
  assert.equal(await exists(other), true, 'the user’s own folder stays');
});

test('an unusable location for a shared world is refused before anything is downloaded', async t => {
  const { root, owner, member, relay, pin } = await groupFixture(t);
  await owner.parkAtRelay(); await relay.settled();
  const custody = await relay.custody();
  const pending = (await member.getState()).pendingGroups;
  for (const location of [path.join(root, 'member'), path.join(root, 'missing'), 'relative']) {
    await assert.rejects(member.startGroup(pin, true, { location }), /Seed Hosting’s own data|doesn’t exist|could not be found|full folder path|absolute/i);
  }
  assert.deepEqual(await relay.custody(), custody, 'the world was not taken from the group');
  assert.deepEqual((await member.getState()).pendingGroups, pending);
  assert.equal((await member.getState()).servers.length, 0);
});

test('a parked group world’s files and backups can be moved; the next Start claims into the moved folder and store, and Stop hands it back', async t => {
  const { root, owner, relay, pin } = await groupFixture(t);
  await owner.parkAtRelay(); await relay.settled();
  const parked = (await owner.getState()).server;
  assert.equal(parked.ownership.state, 'transferred');
  const target = path.join(root, 'Owner games');
  await mkdir(target);
  await owner.moveServerFiles(parked.id, target);
  const moved = (await owner.getState()).server;
  assert.equal(moved.ownership.state, 'transferred', 'moving this PC’s copy never changes who holds the world');
  assert.ok(same(path.dirname(moved.storeDir), path.join(target, LOCATION, BACKUPS)));
  await owner.startGroup(pin, true);
  const running = await owner.getState();
  assert.equal(running.server.state, 'running');
  assert.ok(same(path.dirname(running.server.serverDir), path.join(target, LOCATION)), 'a fresh copy from the group lands in the chosen folder too');
  assert.ok(same(running.server.storeDir, moved.storeDir), 'the claimed revision uses the moved backup store, not AppData');
  await owner.stopServer(); await relay.settled();
  assert.equal((await relay.custody()).state, 'owned');
  assert.equal((await owner.getState()).server.ownership.state, 'transferred');
});

test('server folders in a chosen location are accepted by the Files tab, other folders are not', async t => {
  const { resolveServerPath } = await import('../dist/src/core/server-files.js');
  const root = await scratchRoot(t, 'seedhost-location-files-');
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = path.join(root, 'profile'); await mkdir(profile);
  const id = '12345678-1234-4234-8234-123456789abc';
  const good = path.join(root, 'Games', LOCATION, id); await mkdir(good, { recursive: true });
  const bad = path.join(root, 'Games', 'Something else', id); await mkdir(bad, { recursive: true });
  assert.ok(same(await resolveServerPath(profile, good, '', true), good));
  await assert.rejects(resolveServerPath(profile, bad, '', true), /managed server copy|Seed Hosting servers/);
  const linked = path.join(root, 'Linked'); await symlink(path.join(root, 'Games'), linked, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(resolveServerPath(profile, path.join(linked, LOCATION, id), '', true), /links|junctions/i);
  assert.equal((await lstat(good)).isDirectory(), true);
  assert.ok((await stat(good)).isDirectory());
});
