import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { PassThrough } from 'node:stream';
import { createIdentity, connectPeer, listenPeer, readFrame, writeFrame, setPeerRouteFallback, registerLocalPeer } from '../dist/src/core/peer-transport.js';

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

// Live two-PC run: on the PC that keeps the group online, the app reached the group running in its OWN process through
// the internet directory (its saved route was the old PC's address), and a hand-back failed when that detour hiccuped.
// A group served on this PC is reached directly on this PC, whatever route the app saved.
test('a group served on this PC is reached locally, never through the directory', async (t) => {
  const me = await createIdentity(), group = await createIdentity();
  let asked = 0;
  setPeerRouteFallback(async () => { asked++; return null; });
  const listener = await listenPeer(group, [me.fingerprint], async (socket) => { try { await writeFrame(socket, { echo: await readFrame(socket) }); } catch {} finally { socket.end(); } });
  const unregister = registerLocalPeer(group.fingerprint, { host: '127.0.0.1', port: listener.port });
  t.after(async () => { setPeerRouteFallback(undefined); unregister(); await listener.close(); });
  const started = Date.now();
  const socket = await connectPeer(me, group.fingerprint, '192.0.2.1', 47625);
  await writeFrame(socket, { hi: 1 });
  assert.deepEqual(await readFrame(socket), { echo: { hi: 1 } });
  socket.destroy();
  assert.ok(Date.now() - started < 3000, 'no direct timeout on the saved (unreachable) route');
  assert.equal(asked, 0, 'the directory was never asked');
  unregister();
  await assert.rejects(connectPeer(me, group.fingerprint, '192.0.2.1', 47625));
  assert.equal(asked, 1, 'once the group no longer runs here, the usual routes are used again');
});
