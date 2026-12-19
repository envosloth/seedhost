import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity, listenPeer, connectPeer, writeFrame, readFrame, writeBinaryFrame, readBinaryFrame } from '../dist/src/core/peer-transport.js';
import { createSnapshot, readSnapshot, materializeSnapshot } from '../dist/src/core/snapshots.js';
import { sendSnapshotToPeer, receiveSnapshot } from '../dist/src/core/transfers.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { relayStatus, relayTransferVersion } from '../dist/src/core/relay-client.js';
import { SeedHostApplication } from '../dist/src/core/application.js';

const fakeProcess = path.resolve('tools/fake-java-server.mjs');

test('binary v3 transfer is byte-exact, eliminates base64 wire bloat, and preserves delta semantics', { timeout: 60000 }, async (t) => {
  assert.equal(typeof writeBinaryFrame, 'function', 'writeBinaryFrame must exist');
  assert.equal(typeof readBinaryFrame, 'function', 'readBinaryFrame must exist');
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'transfer-v3-wire-'));
  const source = path.join(root, 'source');
  const store = path.join(root, 'store');
  const incomingV2 = path.join(root, 'in-v2');
  const incomingV3 = path.join(root, 'in-v3');
  await mkdir(path.join(source, 'region'), { recursive: true });
  const payload = randomBytes(1536 * 1024 + 37); // ~1.5 MiB
  await writeFile(path.join(source, 'region', 'r.0.0.mca'), payload);
  await writeFile(path.join(source, 'empty.dat'), '');
  await writeFile(path.join(source, 'server.properties'), 'motd=v3-test\n');
  const snap = await createSnapshot(source, store);
  const [sender, receiver] = await Promise.all([createIdentity(), createIdentity()]);
  t.after(() => rm(root, { recursive: true, force: true }));

  async function measure(incomingDir, protocolVersion) {
    let rawBytesSent = 0;
    let done;
    const completion = new Promise(r => { done = r; });
    const listener = await listenPeer(receiver, [sender.fingerprint], (socket, fp) => {
      void receiveSnapshot(socket, fp, incomingDir).then(() => done(undefined), done);
    });
    // Transparent TCP meter counts actual TLS wire bytes without switching the TLS socket into flowing mode.
    const meter = net.createServer((inbound) => {
      const outbound = net.connect(listener.port, listener.host);
      inbound.on('data', (buf) => { rawBytesSent += buf.length; });
      inbound.pipe(outbound); outbound.pipe(inbound);
      inbound.on('error', () => outbound.destroy()); outbound.on('error', () => inbound.destroy());
      inbound.on('close', () => outbound.destroy()); outbound.on('close', () => inbound.destroy());
    });
    await new Promise(r => meter.listen(0, '127.0.0.1', r));
    try {
      const result = await sendSnapshotToPeer(sender, { host: '127.0.0.1', port: meter.address().port, fingerprint: receiver.fingerprint }, store, snap.id, undefined, { protocolVersion });
      assert.equal(await completion, undefined);
      return { result, rawBytesReceived: rawBytesSent };
    } finally {
      await new Promise(r => meter.close(r));
      await listener.close();
    }
  }

  const v2 = await measure(incomingV2, 2);
  const v3 = await measure(incomingV3, 3);
  assert.equal(v3.result.filesSent, v2.result.filesSent);
  assert.equal(v3.result.bytesSent, v2.result.bytesSent);
  assert.ok(v2.rawBytesReceived > payload.length * 1.30, `v2 expected base64 overhead (>1.30x), got ${v2.rawBytesReceived}`);
  assert.ok(v3.rawBytesReceived < payload.length * 1.05, `v3 must avoid base64 inflation (<1.05x), got ${v3.rawBytesReceived} vs payload ${payload.length}`);

  // Byte-exact verification & materialize check.
  assert.deepEqual(await readSnapshot(incomingV3, snap.id), snap);
  const out = path.join(root, 'materialized');
  await materializeSnapshot(incomingV3, snap.id, out);
  assert.deepEqual(await readFile(path.join(out, 'region', 'r.0.0.mca')), payload);
  assert.deepEqual(await readFile(path.join(out, 'empty.dat')), Buffer.alloc(0));
  assert.equal(await readFile(path.join(out, 'server.properties'), 'utf8'), 'motd=v3-test\n');

  // Delta retry sends 0 objects in v3.
  const retry = await measure(incomingV3, 3);
  assert.equal(retry.result.filesSent, 0);
  assert.equal(retry.result.bytesSent, 0);
});

test('security: v3 rejects tampered bytes, oversized binary chunks, and truncated EOF cleanly', { timeout: 30000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'transfer-v3-sec-'));
  const source = path.join(root, 'source'), store = path.join(root, 'store'), incoming = path.join(root, 'incoming');
  await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), Buffer.from([10, 20, 30, 40]));
  const snap = await createSnapshot(source, store);
  const file = snap.files[0];
  const [sender, receiver] = await Promise.all([createIdentity(), createIdentity()]);
  t.after(() => rm(root, { recursive: true, force: true }));

  for (const mode of ['tampered', 'oversized-chunk', 'excess-bytes', 'truncated-eof']) {
    let done;
    const completion = new Promise(r => { done = r; });
    const listener = await listenPeer(receiver, [sender.fingerprint], (socket, fp) => {
      void receiveSnapshot(socket, fp, incoming).then(() => done(undefined), done);
    });
    const socket = await connectPeer(sender, receiver.fingerprint, listener.host, listener.port);
    try {
      await writeFrame(socket, { type: 'snapshot', version: 3, snapshotId: snap.id, parentId: snap.parentId, fileCount: 1, offer: null });
      await writeFrame(socket, { type: 'files', files: snap.files });
      assert.deepEqual(await readFrame(socket), { type: 'need', hashes: [file.hash] });
      await writeFrame(socket, { type: 'object', hash: file.hash, size: file.size });
      if (mode === 'tampered') {
        await writeBinaryFrame(socket, Buffer.from([10, 20, 30, 99]));
        await writeFrame(socket, { type: 'object-end', hash: file.hash });
        assert.equal((await readFrame(socket)).type, 'error');
      } else if (mode === 'oversized-chunk') {
        await writeBinaryFrame(socket, Buffer.alloc(262145, 1)).catch(() => {});
      } else if (mode === 'excess-bytes') {
        await writeBinaryFrame(socket, Buffer.from([10, 20, 30, 40, 50]));
        assert.equal((await readFrame(socket)).type, 'error');
      } else {
        await writeBinaryFrame(socket, Buffer.from([10, 20]));
        socket.end();
      }
      const err = await completion;
      assert.ok(err instanceof Error, `${mode} must fail receiver`);
      await assert.rejects(readSnapshot(incoming, snap.id), /ENOENT/);
      const leftover = (await readdir(incoming).catch(() => [])).filter(n => n.startsWith('.transfer-'));
      assert.deepEqual(leftover, [], `${mode} must clean staging`);
    } finally {
      socket.destroy();
      await listener.close();
    }
  }
});

test('RelayNode + SeedHostApplication negotiate binary v3 automatically and stay compatible with v2 relays', { timeout: 60000 }, async (t) => {
  assert.equal(typeof relayTransferVersion, 'function', 'relayTransferVersion must exist');
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'transfer-v3-relay-'));
  const [ownerId, memberId] = await Promise.all([createIdentity(), createIdentity()]);
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'V3Group' });
  await relay.open();
  await relay.trust('Owner', ownerId.fingerprint);
  await relay.trust('Member', memberId.fingerprint);
  await relay.setOwner(ownerId.fingerprint);
  await relay.listen({ host: '127.0.0.1', port: 0 });
  const peer = { ...relay.endpoint, fingerprint: relay.identity.fingerprint };

  const launch = async () => ({ executable: process.execPath, args: [fakeProcess, '--lifetime-ms=20000'] });
  const owner = new SeedHostApplication(path.join(root, 'owner'), ownerId, { resolveGroupLaunchProfile: launch });
  const member = new SeedHostApplication(path.join(root, 'member'), memberId, { resolveGroupLaunchProfile: launch });
  await owner.open();
  await member.open();
  t.after(async () => {
    await member.close();
    await owner.close();
    await relay.close();
    await rm(root, { recursive: true, force: true });
  });

  // Checking relayStatus advertises the newest transfer version (4 since 1.0.6; 1.0.5 members still read 3) even before any world is parked.
  assert.equal(await relayStatus(ownerId, peer), null);
  assert.equal(relayTransferVersion(peer.fingerprint), 4);

  await owner.addPeer({ name: 'Relay', ...peer });
  await member.addPeer({ name: 'Relay', ...peer });
  const source = path.join(root, 'source');
  await mkdir(source);
  const worldData = randomBytes(512 * 1024 + 19);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), worldData);
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: peer.fingerprint, parkOnStop: false });
  const invite = await owner.createInvite();
  await member.joinHostingGroup({ code: invite.code, name: 'Member' });

  await owner.parkAtRelay();
  await relay.settled();
  await member.startGroup(peer.fingerprint, true);
  assert.equal((await member.getState()).server.state, 'running');
  const memberDir = (await member.getState()).server.serverDir;
  assert.deepEqual(await readFile(path.join(memberDir, 'world.bin')), worldData);
  await member.stopServer();
  await relay.settled();
  assert.equal((await relay.custody()).state, 'owned');
});
