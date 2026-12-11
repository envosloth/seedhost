import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { validateCall } from '../dist/src/core/ipc-policy.js';
import { validateServerIcon, readServerIconDataUrl, writeServerIcon } from '../dist/src/core/server-icon.js';

function makePng(width, height, rgba = [62, 207, 142, 255]) {
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0, 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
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

const fixture = path.resolve('tools/fake-java-server.mjs');
const id = 'a'.repeat(32);

test('validateServerIcon accepts only exact 64x64 PNGs and rejects wrong sizes, non-PNGs, and corrupted bytes', () => {
  const good = makePng(64, 64);
  assert.deepEqual(validateServerIcon(good), { type: 'png', width: 64, height: 64 });
  assert.throws(() => validateServerIcon(makePng(32, 32)), /64/);
  assert.throws(() => validateServerIcon(makePng(128, 128)), /64/);
  assert.throws(() => validateServerIcon(Buffer.from('not a png at all 1234567890')), /PNG/i);
  const trailing = Buffer.concat([good, Buffer.from([1, 2, 3])]);
  assert.throws(() => validateServerIcon(trailing));
});

test('IPC policy validates setServerIcon payload strictly', () => {
  const url = 'file:///seedhost/index.html';
  const ctx = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
  const b64 = makePng(64, 64).toString('base64');
  assert.deepEqual(validateCall('setServerIcon', { id, data: b64 }, url, url, ctx), { id, data: b64 });
  assert.deepEqual(validateCall('setServerIcon', { id, data: null }, url, url, ctx), { id, data: null });
  assert.throws(() => validateCall('setServerIcon', { id: 'bad', data: null }, url, url, ctx));
  assert.throws(() => validateCall('setServerIcon', { id, data: 'not base64!!!' }, url, url, ctx));
  assert.throws(() => validateCall('setServerIcon', { id, data: null, extra: 1 }, url, url, ctx));
});

test('setServerIcon writes 64x64 server-icon.png, exposes data URL in getState, removes it, and refuses while running', { timeout: 60_000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'seed-icon-core-'));
  const app = new SeedHostApplication(path.join(root, 'profile'), await createIdentity());
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), 'world');
  await app.open();
  await app.importExisting(source, true);
  await app.saveProfile({ executable: process.execPath, args: [fixture, '--lifetime-ms=20000'], stopTimeoutSeconds: 5 });
  const s0 = await app.getState();
  assert.equal(s0.server.icon, null);
  assert.equal(s0.servers[0].icon, null);

  const png = makePng(64, 64, [24, 180, 120, 255]);
  const saved = await app.setServerIcon(s0.server.id, png.toString('base64'));
  assert.ok(saved.icon?.startsWith('data:image/png;base64,'));
  const onDisk = await readFile(path.join(s0.server.serverDir, 'server-icon.png'));
  assert.deepEqual(onDisk, png);
  const s1 = await app.getState();
  assert.equal(s1.server.icon, saved.icon);
  assert.equal(s1.servers[0].icon, saved.icon);
  assert.equal(await readServerIconDataUrl(s0.server.serverDir), saved.icon);

  // Refuses while running.
  await app.startServer(true);
  await assert.rejects(app.setServerIcon(s0.server.id, null), /stop/i);
  await app.stopServer();

  // Remove clears file and state icon.
  const removed = await app.setServerIcon(s0.server.id, null);
  assert.equal(removed.icon, null);
  await assert.rejects(readFile(path.join(s0.server.serverDir, 'server-icon.png')), /ENOENT/);
  assert.equal((await app.getState()).server.icon, null);

  // writeServerIcon rejects wrong size directly.
  await assert.rejects(writeServerIcon(s0.server.serverDir, makePng(48, 48)), /64/);
});

test('group world server photo travels with the world to another member', { timeout: 60_000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'seed-icon-group-'));
  const relayId = await createIdentity();
  const ownerId = await createIdentity();
  const memberId = await createIdentity();
  const relay = new RelayNode(path.join(root, 'relay'), relayId);
  const owner = new SeedHostApplication(path.join(root, 'owner'), ownerId, { resolveGroupLaunchProfile: async (_d, l) => l });
  const member = new SeedHostApplication(path.join(root, 'member'), memberId, { resolveGroupLaunchProfile: async (_d, l) => l });
  t.after(async () => { await owner.close(); await member.close(); await relay.close(); await rm(root, { recursive: true, force: true }); });
  await relay.open(); await relay.listen();
  await relay.trust('Owner', ownerId.fingerprint);
  await relay.trust('Member', memberId.fingerprint);
  await relay.setOwner(ownerId.fingerprint);

  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), 'v1');
  await owner.open();
  await owner.importExisting(source, true);
  await owner.saveProfile({ executable: process.execPath, args: [fixture, '--lifetime-ms=20000'], stopTimeoutSeconds: 5 });
  await owner.addPeer({ name: 'Group Relay', fingerprint: relayId.fingerprint, ...relay.endpoint });
  await owner.saveRelay({ fingerprint: relayId.fingerprint, parkOnStop: true });
  const ownerInv = await relay.createInvite({ minutes: 5, recipient: ownerId.fingerprint, persistAdvertise: false, advertise: { host: '127.0.0.1', port: relay.endpoint.port } });
  const ownerServerId = (await owner.getState()).server.id;
  await owner.joinHostingGroup({ code: ownerInv.code, name: 'Owner', serverId: ownerServerId });
  // Initial publish so the relay has the world.
  await owner.startGroup(relayId.fingerprint, true);
  await owner.stopServer();

  // Owner uploads a 64x64 photo while stopped (auto-claims, saves, hands back to group).
  const png = makePng(64, 64, [200, 90, 40, 255]);
  await owner.setServerIcon(ownerServerId, png.toString('base64'));

  // Member joins and claims the world -> gets the exact server-icon.png!
  await member.open();
  const memberInv = await relay.createInvite({ minutes: 5, recipient: memberId.fingerprint, persistAdvertise: false, advertise: { host: '127.0.0.1', port: relay.endpoint.port } });
  await member.joinHostingGroup({ code: memberInv.code, name: 'Member' });
  await member.claimPendingGroup(relayId.fingerprint);
  const memberState = await member.getState();
  assert.equal(memberState.server.icon, 'data:image/png;base64,' + png.toString('base64'));
  assert.deepEqual(await readFile(path.join(memberState.server.serverDir, 'server-icon.png')), png);
});
