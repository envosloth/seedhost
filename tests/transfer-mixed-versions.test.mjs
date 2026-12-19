import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity, listenPeer, connectPeer, readFrame, writeFrame } from '../dist/src/core/peer-transport.js';
import { receiveSnapshot } from '../dist/src/core/transfers.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { relayStatus, relayTransferVersion } from '../dist/src/core/relay-client.js';

// 1.0.5 PCs and always-on PCs speak transfer protocol 3, and their sender accepts exactly one {type:'need'} answer.
// 1.0.6 added "still checking" heartbeats and batched requests: they may only be sent to a sender that announced
// protocol 4, or every claim/refresh/park of a big world between a 1.0.5 and a 1.0.6 PC fails mid-transfer.

async function scratch(t, prefix) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, prefix));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => undefined));
  return root;
}

/** A manifest of `count` missing objects plus `present` real objects already in the receiver's store. */
async function world(root, count, present) {
  const incoming = path.join(root, 'incoming');
  await mkdir(path.join(incoming, 'objects'), { recursive: true });
  const files = [];
  for (let i = 0; i < present; i++) {
    const body = randomBytes(256 * 1024);
    const hash = createHash('sha256').update(body).digest('hex');
    await writeFile(path.join(incoming, 'objects', hash), body);
    files.push({ path: `have/${String(i).padStart(5, '0')}.bin`, size: body.length, hash });
  }
  for (let i = 0; i < count; i++) {
    const body = `missing-${i}`;
    files.push({ path: `need/${String(i).padStart(5, '0')}.txt`, size: Buffer.byteLength(body), hash: createHash('sha256').update(body).digest('hex') });
  }
  const body = { version: 1, parentId: null, files };
  return { incoming, files, snapshotId: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
}

/** Plays the sender side for one hello `version` and returns the frames the receiver answered with. */
async function answersFor(t, version, { count, present }) {
  const root = await scratch(t, 'sh-mixed-transfer-');
  const { incoming, files, snapshotId } = await world(root, count, present);
  const [sender, receiver] = await Promise.all([createIdentity(), createIdentity()]);
  const listener = await listenPeer(receiver, [sender.fingerprint], (socket, fp) => {
    void receiveSnapshot(socket, fp, incoming, undefined, { reserveBytes: 0, needProgressIntervalMs: 1 }).catch(() => undefined);
  });
  t.after(() => listener.close());
  const socket = await connectPeer(sender, receiver.fingerprint, listener.host, listener.port);
  try {
    await writeFrame(socket, { type: 'snapshot', version, snapshotId, parentId: null, fileCount: files.length, offer: null });
    for (let i = 0; i < files.length; i += 1000) await writeFrame(socket, { type: 'files', files: files.slice(i, i + 1000) });
    const answers = [];
    for (;;) {
      const frame = await readFrame(socket, undefined, 60000);
      answers.push({ type: frame.type, hashes: frame.hashes?.length ?? 0 });
      if (frame.type === 'need') return answers;
    }
  } finally { socket.destroy(); }
}

test('a 1.0.5 sender (protocol 3) gets exactly one need answer: no heartbeats, no batches', { timeout: 120000 }, async (t) => {
  const answers = await answersFor(t, 3, { count: 12500, present: 300 });
  assert.deepEqual(answers, [{ type: 'need', hashes: 12500 }]);
});

test('a protocol 2 sender also gets exactly one need answer', { timeout: 120000 }, async (t) => {
  const answers = await answersFor(t, 2, { count: 12500, present: 300 });
  assert.deepEqual(answers, [{ type: 'need', hashes: 12500 }]);
});

test('a protocol 4 sender gets heartbeats while existing objects are checked, and batched requests', { timeout: 120000 }, async (t) => {
  const answers = await answersFor(t, 4, { count: 12500, present: 300 });
  const requests = answers.filter((a) => a.type !== 'need-progress');
  assert.ok(answers.some((a) => a.type === 'need-progress'), 'heartbeats are sent to a sender that understands them');
  assert.deepEqual(requests, [{ type: 'need-batch', hashes: 12000 }, { type: 'need', hashes: 500 }]);
});

test('a 1.0.6 always-on PC still tells 1.0.5 members "protocol 3", and tells 1.0.6 members it speaks protocol 4', { timeout: 60000 }, async (t) => {
  const root = await scratch(t, 'sh-mixed-relay-');
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {} });
  const member = await createIdentity();
  t.after(() => relay.close().catch(() => undefined));
  await relay.open(); await relay.listen({ host: '127.0.0.1', port: 0 });
  await relay.trust('member', member.fingerprint);
  const pin = relay.identity.fingerprint;
  // What a 1.0.5 member reads: the plain transferVersion field, which it only understands as 3 (or else falls back to 2).
  const socket = await connectPeer(member, pin, relay.endpoint.host, relay.endpoint.port);
  try {
    await writeFrame(socket, { type: 'relay', version: 1, op: 'status' });
    const reply = await readFrame(socket, undefined, 10000);
    assert.equal(reply.type, 'relay-status');
    assert.equal(reply.transferVersion, 3, '1.0.5 members keep using the fast binary protocol 3');
  } finally { socket.destroy(); }
  await relayStatus(member, { fingerprint: pin, ...relay.endpoint });
  assert.equal(relayTransferVersion(pin), 4, 'a 1.0.6 member uses protocol 4 with a 1.0.6 always-on PC');
});
