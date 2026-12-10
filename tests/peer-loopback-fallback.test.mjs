import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { PassThrough } from 'node:stream';
import { createIdentity, connectPeer, setPeerRouteFallback } from '../dist/src/core/peer-transport.js';

// A PC's own app reaches the group it runs on 127.0.0.1. When that group moved to another PC ("keep this group
// online" on the mini PC), nothing listens there any more: the app must then find the group through the directory
// (by its fingerprint) instead of failing with "connection refused". Socket fixtures only.
async function closedPort() { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const { port } = s.address(); await new Promise(r => s.close(r)); return port; }

test('a loopback route that refuses falls back to the directory (the group moved off this PC)', async (t) => {
  const me = await createIdentity(), group = await createIdentity();
  const asked = [];
  setPeerRouteFallback(async (identity, fingerprint) => { asked.push(fingerprint); const stream = new PassThrough(); setImmediate(() => stream.destroy(Object.assign(new Error('fixture: directory reached'), { code: 'FIXTURE_REACHED' }))); return stream; });
  t.after(() => setPeerRouteFallback(undefined));
  const port = await closedPort();
  await assert.rejects(connectPeer(me, group.fingerprint, '127.0.0.1', port));
  assert.deepEqual(asked, [group.fingerprint], 'the directory was asked for the group after the loopback route refused');
});
