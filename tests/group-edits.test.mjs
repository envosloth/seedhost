import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { crc32, deflateSync, gzipSync } from 'node:zlib';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { validateCall } from '../dist/src/core/ipc-policy.js';

function makePng64(width, height, rgba = [62, 207, 142, 255]) {
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0, 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const row = Buffer.alloc(1 + width * 4);
  row[0] = 0;
  for (let x = 0; x < width; x++) {
    row[1 + x * 4] = rgba[0]; row[2 + x * 4] = rgba[1]; row[3 + x * 4] = rgba[2]; row[4 + x * 4] = rgba[3];
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const scratch = process.env.TMPDIR;
assert.ok(scratch, 'TMPDIR required');
const fakeServer = path.resolve('tools/fake-java-server.mjs');

/** Build a tiny valid gzipped Minecraft level.dat NBT containing Data.RandomSeed = seedBigInt. */
function makeLevelDat(seedBigInt) {
  const parts = [];
  const u8 = (v) => parts.push(Buffer.from([v]));
  const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v, 0); parts.push(b); };
  const str = (s) => { const b = Buffer.from(s, 'utf8'); u16(b.length); parts.push(b); };
  const i64 = (v) => { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(v), 0); parts.push(b); };
  u8(10); str(''); // root TAG_Compound
  u8(10); str('Data'); // TAG_Compound Data
  u8(4); str('RandomSeed'); i64(seedBigInt); // TAG_Long RandomSeed
  u8(0); // end Data
  u8(0); // end root
  return gzipSync(Buffer.concat(parts));
}

async function exists(p) {
  try { await stat(p); return true; } catch { return false; }
}

async function createGroupFixture(t) {
  const root = await mkdtemp(path.join(scratch, 'group-edits-core-'));
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { name: 'Edits Group', log() {} });
  const launch = async () => ({ executable: process.execPath, args: [fakeServer, '--lifetime-ms=30000'] });
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), { resolveGroupLaunchProfile: launch });
  const member = new SeedHostApplication(path.join(root, 'member'), await createIdentity(), { resolveGroupLaunchProfile: launch });
  t.after(async () => {
    await member.close().catch(() => undefined);
    await owner.close().catch(() => undefined);
    await relay.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  });
  await relay.open(); await relay.listen({ host: '127.0.0.1', port: 0 });
  await owner.open(); await member.open();
  await relay.trust('Owner', owner.identity.fingerprint);
  await relay.setOwner(owner.identity.fingerprint);
  const peer = { fingerprint: relay.identity.fingerprint, ...relay.endpoint };
  await owner.addPeer({ name: 'Edits Group', ...peer });

  const src = path.join(root, 'src');
  await mkdir(path.join(src, 'world', 'region'), { recursive: true });
  await mkdir(path.join(src, 'world_nether'), { recursive: true });
  await mkdir(path.join(src, 'world_the_end'), { recursive: true });
  await mkdir(path.join(src, 'mods'), { recursive: true });
  await writeFile(path.join(src, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(src, 'server.jar'), 'fake jar');
  await writeFile(path.join(src, 'server.properties'), 'server-port=0\nmotd=Keep Me\nlevel-name=world\nlevel-seed=\nmax-players=12\n');
  await writeFile(path.join(src, 'world', 'level.dat'), makeLevelDat(123456789012345n));
  await writeFile(path.join(src, 'world', 'region', 'old.mca'), 'old-overworld');
  await writeFile(path.join(src, 'world_nether', 'old-nether.dat'), 'old-nether');
  await writeFile(path.join(src, 'world_the_end', 'old-end.dat'), 'old-end');
  await writeFile(path.join(src, 'mods', 'keep-mod.jar'), 'keep-mod');
  await writeFile(path.join(src, 'ops.json'), '[{"name":"Angel"}]');
  await writeFile(path.join(src, 'whitelist.json'), '[{"name":"Bob"}]');
  await writeFile(path.join(src, 'banned-players.json'), '[{"name":"Griefer"}]');

  await owner.importExisting(src, true);
  await owner.saveRelay({ fingerprint: peer.fingerprint, parkOnStop: true });
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member', serverId: null });
  await member.claimPendingGroup(peer.fingerprint); await relay.settled();
  await member.parkAtRelay(); await relay.settled();
  return { root, relay, owner, member, peer };
}

test('any group member can rename the server and set/remove its photo, syncing cleanly with last-write-wins', async (t) => {
  const { owner, member, relay } = await createGroupFixture(t);
  const ownerId = (await owner.getState()).server.id;
  const memberId = (await member.getState()).server.id;

  // Non-owner member renames the world; owner picks up the new name.
  await member.renameServer(memberId, 'Member Named World');
  assert.equal((await member.getState()).server.name, 'Member Named World');
  await owner.groupAddressStatus(ownerId, 0);
  assert.equal((await owner.getState()).server.name, 'Member Named World');

  // Concurrent renames both succeed cleanly; last write wins.
  await Promise.all([
    owner.renameServer(ownerId, 'Owner Race Title'),
    member.renameServer(memberId, 'Member Race Title'),
  ]);
  await owner.groupAddressStatus(ownerId, 0);
  await member.groupAddressStatus(memberId, 0);
  const finalOwnerName = (await owner.getState()).server.name;
  const finalMemberName = (await member.getState()).server.name;
  assert.ok(['Owner Race Title', 'Member Race Title'].includes(finalOwnerName));
  assert.equal(finalMemberName, finalOwnerName, 'both members converge on the same last-write-wins name');

  // Non-owner member changes and removes server photo; owner syncs both.
  const png64 = makePng64(64, 64).toString('base64');
  await member.setServerIcon(memberId, png64);
  await relay.settled();
  await owner.syncGroupWorld();
  assert.ok((await owner.getState()).server.icon?.startsWith('data:image/png;base64,'), 'member photo reached owner');

  await member.setServerIcon(memberId, null);
  await relay.settled();
  await owner.syncGroupWorld();
  assert.equal((await owner.getState()).server.icon, null, 'member photo removal reached owner');
});

test('resetWorld: solo world supports random/same/custom seeds, creates pinned backup first, removes only world folders, refuses while running', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'group-edits-solo-reset-'));
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity());
  t.after(async () => { await app.close().catch(() => undefined); await rm(root, { recursive: true, force: true }).catch(() => undefined); });
  await app.open();

  const src = path.join(root, 'src');
  await mkdir(path.join(src, 'world', 'region'), { recursive: true });
  await mkdir(path.join(src, 'world_nether'), { recursive: true });
  await mkdir(path.join(src, 'world_the_end'), { recursive: true });
  await mkdir(path.join(src, 'mods'), { recursive: true });
  await writeFile(path.join(src, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(src, 'server.properties'), 'server-port=0\nmotd=Solo Keep\nlevel-name=world\nlevel-seed=\n');
  await writeFile(path.join(src, 'world', 'level.dat'), makeLevelDat(98765432109876n));
  await writeFile(path.join(src, 'world', 'region', 'r.0.0.mca'), 'chunkdata');
  await writeFile(path.join(src, 'world_nether', 'dim.dat'), 'nether');
  await writeFile(path.join(src, 'world_the_end', 'end.dat'), 'end');
  await writeFile(path.join(src, 'mods', 'lithium.jar'), 'mod');
  await writeFile(path.join(src, 'ops.json'), '[{"name":"Angel"}]');
  await writeFile(path.join(src, 'whitelist.json'), '[{"name":"Angel"}]');
  await writeFile(path.join(src, 'banned-players.json'), '[{"name":"Bad"}]');

  await app.importExisting(src, true);
  await app.saveProfile({ executable: process.execPath, args: [fakeServer, '--lifetime-ms=30000'] });
  const server = (await app.getState()).server;

  // Refuses while running.
  await app.startServer(true);
  try {
    await assert.rejects(() => app.resetWorld(server.id, { seedMode: 'random' }), /stop/i);
  } finally {
    await app.stopServer();
  }

  // 1. Same seed (extracts seed from level.dat when level-seed was empty!).
  const sameRes = await app.resetWorld(server.id, { seedMode: 'same' });
  assert.ok(sameRes.backupSnapshotId, 'backup created before reset');
  assert.equal(await exists(path.join(server.serverDir, 'world')), false, 'world folder removed');
  assert.equal(await exists(path.join(server.serverDir, 'world_nether')), false, 'world_nether removed');
  assert.equal(await exists(path.join(server.serverDir, 'world_the_end')), false, 'world_the_end removed');
  assert.equal(await exists(path.join(server.serverDir, 'mods', 'lithium.jar')), true, 'mods kept');
  assert.equal(await exists(path.join(server.serverDir, 'ops.json')), true, 'ops kept');
  assert.equal(await exists(path.join(server.serverDir, 'whitelist.json')), true, 'whitelist kept');
  assert.equal(await exists(path.join(server.serverDir, 'banned-players.json')), true, 'bans kept');
  const propsAfterSame = await readFile(path.join(server.serverDir, 'server.properties'), 'utf8');
  assert.match(propsAfterSame, /motd=Solo Keep/, 'other server.properties kept');
  assert.match(propsAfterSame, /level-seed=98765432109876/, 'same seed preserved from level.dat');

  // Named pinned backup exists in Backups and can restore the old world!
  const snaps = await app.listSnapshots();
  const backup = snaps.find((s) => s.id === sameRes.backupSnapshotId);
  assert.ok(backup, 'backup listed in Backups');
  assert.equal(backup.pinned, true, 'reset backup is pinned');
  assert.match(backup.note ?? '', /Before resetting world/i);

  // 2. Custom seed.
  await mkdir(path.join(server.serverDir, 'world'), { recursive: true });
  await writeFile(path.join(server.serverDir, 'world', 'marker.txt'), 'v2');
  await app.resetWorld(server.id, { seedMode: 'custom', customSeed: 'my-custom-seed-77' });
  assert.equal(await exists(path.join(server.serverDir, 'world')), false);
  assert.match(await readFile(path.join(server.serverDir, 'server.properties'), 'utf8'), /level-seed=my-custom-seed-77/);

  // 3. Random seed clears level-seed.
  await app.resetWorld(server.id, { seedMode: 'random' });
  assert.match(await readFile(path.join(server.serverDir, 'server.properties'), 'utf8'), /^level-seed=\s*$/m);
});

test('group resetWorld: owner-only by default, toggleable via Members can reset the world, refused while hosted, and syncs to group', async (t) => {
  const { owner, member, peer, relay } = await createGroupFixture(t);
  const ownerId = (await owner.getState()).server.id;
  const memberId = (await member.getState()).server.id;

  // By default, non-owner member cannot reset or toggle the setting.
  await assert.rejects(() => member.resetWorld(memberId, { seedMode: 'random' }), /owner/i);
  await assert.rejects(() => member.setGroupMembersCanReset(peer.fingerprint, true), /owner/i);

  // Owner enables "Members can reset the world".
  const updated = await owner.setGroupMembersCanReset(peer.fingerprint, true);
  assert.equal(updated.membersCanResetWorld, true);

  // While owner is hosting, member reset is refused.
  await owner.startGroup(peer.fingerprint, true);
  try {
    await assert.rejects(() => member.resetWorld(memberId, { seedMode: 'random' }), /hosting|stop/i);
  } finally {
    await owner.stopServer();
    await relay.settled();
  }

  // Once stopped, member resets with custom seed and change syncs to owner!
  const reset = await member.resetWorld(memberId, { seedMode: 'custom', customSeed: 'group-fresh-seed' });
  await relay.settled();
  assert.ok(reset.backupSnapshotId);

  await owner.syncGroupWorld();
  const ownerDir = (await owner.getState()).server.serverDir;
  assert.equal(await exists(path.join(ownerDir, 'world', 'region', 'old.mca')), false, 'owner got the reset world without old chunks');
  assert.equal(await exists(path.join(ownerDir, 'mods', 'keep-mod.jar')), true, 'mods preserved across group reset');
  assert.equal(await exists(path.join(ownerDir, 'ops.json')), true, 'ops preserved across group reset');
  assert.match(await readFile(path.join(ownerDir, 'server.properties'), 'utf8'), /level-seed=group-fresh-seed/);
});

test('IPC policy validates resetWorld and setGroupMembersCanReset strictly', () => {
  const url = 'file:///seedhost/index.html';
  const ctx = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
  const id = 'a'.repeat(32), fp = 'b'.repeat(64);
  assert.deepEqual(validateCall('resetWorld', { id, seedMode: 'random' }, url, url, ctx), { id, seedMode: 'random' });
  assert.deepEqual(validateCall('resetWorld', { id, seedMode: 'same' }, url, url, ctx), { id, seedMode: 'same' });
  assert.deepEqual(validateCall('resetWorld', { id, seedMode: 'custom', customSeed: '12345' }, url, url, ctx), { id, seedMode: 'custom', customSeed: '12345' });
  assert.deepEqual(validateCall('setGroupMembersCanReset', { fingerprint: fp, enabled: true }, url, url, ctx), { fingerprint: fp, enabled: true });
  for (const bad of [
    ['resetWorld', { id, seedMode: 'invalid' }],
    ['resetWorld', { id, seedMode: 'custom', customSeed: '' }],
    ['resetWorld', { id, seedMode: 'custom', customSeed: 'x'.repeat(129) }],
    ['resetWorld', { id, seedMode: 'random', extra: 1 }],
    ['setGroupMembersCanReset', { fingerprint: 'bad', enabled: true }],
    ['setGroupMembersCanReset', { fingerprint: fp, enabled: 'yes' }],
  ]) {
    assert.throws(() => validateCall(bad[0], bad[1], url, url, ctx));
  }
});

// ---- Renderer UI tests ----
let app, page;
const errors = [];
const PIN = 'c'.repeat(64), OTHER = 'd'.repeat(64);

before(async () => {
  const root = await mkdtemp(path.join(scratch, 'seed-group-edits-ui-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(e.message));
});
after(async () => {
  if (app) { app.process().kill(); await app.close().catch(() => {}); }
  assert.deepEqual(errors, []);
});

test('UI: member can rename and open photo dialog, Reset world enforces group setting and seed dialog, and properties autosave without Save button', async () => {
  // 1. Non-owner member on stopped parked group world with membersCanResetWorld=false.
  await page.evaluate(() => window.dashboardFixture.reset());
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.evaluate(({ pin, other }) => {
    const f = window.dashboardFixture.read();
    f.state.relay = { name: 'Friends SMP', fingerprint: pin, parkOnStop: true };
    f.state.server.group = { name: 'Friends SMP', fingerprint: pin, parkOnStop: true };
    f.state.servers[0].group = { fingerprint: pin, parkOnStop: true };
    f.state.server.ownership = { state: 'transferred', owner: other };
    window.dashboardFixture.set({
      state: f.state,
      friends: {
        members: [{ name: 'Owner', fingerprint: other, you: false }, { name: 'Member', fingerprint: f.state.deviceId, you: true }],
        canManage: false, owner: other, custody: 'parked', holder: null, membersCanResetWorld: false,
      },
      responses: {
        checkRelay: { value: { owner: pin, state: 'owned', generation: 4, snapshotId: 'snap', pendingTarget: null, ownerName: null, pendingName: null, hosting: null, pendingStart: false, holderEndpoint: null, stuckHosting: null } },
        resetWorld: { value: { serverId: 'alpha', backupSnapshotId: 'b1', backupName: 'Before resetting world', seedMode: 'random', removedFolders: ['world'] } },
      },
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, { pin: PIN, other: OTHER });
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.waitForTimeout(250);

  // Member CAN click rename and open the rename form, and CAN click photo button!
  await page.locator('#server-name').click();
  assert.equal(await page.locator('#rename-server-form').isVisible(), true, 'any group member can open inline rename');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#server-photo-trigger').isEnabled(), true, 'any group member can change world photo when stopped');

  // Open World Settings: Reset world button is disabled for member when membersCanResetWorld is false, with hover reason.
  await page.locator('#world-settings-tab').click();
  await page.locator('#server-settings-tab').click();
  await page.waitForFunction(() => !document.querySelector('#property-motd').disabled);
  assert.equal(await page.locator('#reset-world-btn').isVisible(), true);
  assert.equal(await page.locator('#reset-world-btn').isDisabled(), true, 'member cannot reset when group setting is off');
  assert.match((await page.locator('#reset-world-btn').getAttribute('data-hint')) || '', /owner/i);

  // Properties autosave: Save properties button is GONE!
  assert.equal(await page.locator('#properties-save').count(), 0, 'Save properties button must be removed');

  // Invalid numeric property shows inline error and does NOT call saveServerSettings.
  await page.locator('#property-max-players').fill('9999');
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => window.dashboardFixture.read().calls.some((c) => c.method === 'saveServerSettings')), false, 'invalid value must not autosave');
  assert.equal(await page.locator('#property-max-players').getAttribute('aria-invalid'), 'true');
  assert.match((await page.locator('#properties-form').textContent()) || '', /1.*500|whole number/i);

  // Valid edit debounces and autosaves with "Saved" indicator.
  await page.locator('#property-max-players').fill('16');
  await page.locator('#property-motd').fill('Autosaved MOTD');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some((c) => c.method === 'saveServerSettings'), { timeout: 3000 });
  await page.waitForFunction(() => /Saved/i.test(document.querySelector('#properties-status')?.textContent || ''));

  // 2. Owner enables Members can reset the world -> Group settings toggle & Reset world dialog work.
  await page.evaluate(({ pin }) => {
    const f = window.dashboardFixture.read();
    f.state.server.ownership = { state: 'owned', owner: f.state.deviceId };
    window.dashboardFixture.set({
      state: f.state,
      friends: {
        members: [{ name: 'Owner', fingerprint: f.state.deviceId, you: true }],
        canManage: true, owner: f.state.deviceId, custody: 'parked', holder: null, membersCanResetWorld: false,
      },
      responses: {
        ...f.responses,
        getHostingControlRoute: { value: { fingerprint: pin, listener: { host: '127.0.0.1', port: 47627 }, advertised: { host: '127.0.0.1', port: 47627 }, reachability: 'unverified', memberInvites: false, membersCanResetWorld: false } },
        setGroupMembersCanReset: { value: { fingerprint: pin, membersCanResetWorld: true } },
        resetWorld: { value: { serverId: 'alpha', backupSnapshotId: 'b2', backupName: 'Before resetting world', seedMode: 'custom', removedFolders: ['world'] } },
      },
    });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('seedhost-group-settings-changed'));
  }, { pin: PIN });
  await page.waitForFunction(() => !document.querySelector('#reset-world-btn').disabled);

  // Open Reset world dialog: default is random, custom shows input, confirm calls resetWorld.
  await page.locator('#reset-world-btn').click();
  await page.locator('#reset-world-dialog').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#reset-world-seed-random').isChecked(), true, 'New random seed is default');
  assert.equal(await page.locator('#reset-world-custom-seed').isVisible(), false);
  await page.locator('#reset-world-seed-custom').check();
  assert.equal(await page.locator('#reset-world-custom-seed').isVisible(), true);
  await page.locator('#reset-world-custom-seed').fill('seed-123');
  await page.locator('#reset-world-confirm').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some((c) => c.method === 'resetWorld'));
  const resetCall = await page.evaluate(() => window.dashboardFixture.read().calls.find((c) => c.method === 'resetWorld').payload);
  assert.deepEqual(resetCall, { id: 'alpha', seedMode: 'custom', customSeed: 'seed-123' });

  // Group settings sheet has "Members can reset the world" switch.
  await page.locator('#sharing-tab').click();
  await page.locator('#peers-tab').click();
  await page.locator('#group-settings-open').click();
  await page.locator('#hosting-route-dialog').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !document.querySelector('#hosting-members-reset').disabled);
  await page.locator('#hosting-members-reset').check();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some((c) => c.method === 'setGroupMembersCanReset'));
  await page.locator('#hosting-route-close').click();

  // Running server shows "Applies next start" note on properties card.
  await page.evaluate(() => {
    const f = window.dashboardFixture.read();
    f.state.server.state = 'running';
    f.state.server.ownership = { state: 'hosting', owner: f.state.deviceId };
    window.dashboardFixture.set({ state: f.state });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.locator('#world-settings-tab').click();
  await page.locator('#server-settings-tab').click();
  await page.waitForFunction(() => /applies next start|apply on next start/i.test(document.querySelector('#properties-help')?.textContent || ''));
});
