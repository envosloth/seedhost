import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity, connectPeer, listenPeer, readFrame, writeFrame, setPeerRouteFallback } from '../dist/src/core/peer-transport.js';
import { AccountService } from '../dist/src/core/accounts.js';
import { DirectoryRelayHost, directoryRouteFallback } from '../dist/src/core/directory-relay.js';

// Live two-PC run: a friend's Start failed once with "The group's host PC did not answer in time" right after the
// always-on PC had been busy. The host answers a friend by opening ONE new connection to the directory; if that one
// connection fails (a dropped handshake), the friend waits 15 s for nothing. The host now tries again at once.
// Socket fixtures only (no Minecraft). 192.0.2.1 is TEST-NET-1 (unroutable).
test('the host PC answers a friend even when its first answering connection to the directory drops', { timeout: 60000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'seed-dir-accept-retry-'));
  const dirId = await createIdentity();
  const service = new AccountService(path.join(root, 'directory'), dirId);
  await service.listen({ host: '127.0.0.1', port: 0 });
  // The host reaches the directory through this proxy, which drops the host's 2nd connection (its first answer).
  let hostConnections = 0;
  const proxy = net.createServer((inbound) => {
    hostConnections++;
    if (hostConnections === 2) { inbound.destroy(); return; }
    const outbound = net.connect(service.endpoint.port, '127.0.0.1');
    inbound.pipe(outbound); outbound.pipe(inbound);
    inbound.on('error', () => outbound.destroy()); outbound.on('error', () => inbound.destroy());
    inbound.on('close', () => outbound.destroy()); outbound.on('close', () => inbound.destroy());
  });
  await new Promise(r => proxy.listen(0, '127.0.0.1', r));
  const [groupId, memberId] = await Promise.all([createIdentity(), createIdentity()]);
  const listener = await listenPeer(groupId, [memberId.fingerprint], async (socket) => {
    try { const frame = await readFrame(socket); await writeFrame(socket, { echo: frame }); } catch {} finally { socket.end(); }
  });
  const host = new DirectoryRelayHost(groupId, { host: '127.0.0.1', port: proxy.address().port, fingerprint: dirId.fingerprint }, socket => listener.inject(socket), { pingMs: 1000 });
  t.after(async () => { setPeerRouteFallback(undefined); await host.stop(); await listener.close(); await new Promise(r => proxy.close(r)); await service.close(); await rm(root, { recursive: true, force: true }); });
  host.start();
  for (let i = 0; i < 160 && host.status().state !== 'online'; i++) await new Promise(r => setTimeout(r, 50));
  assert.equal(host.status().state, 'online');
  setPeerRouteFallback(directoryRouteFallback({ ...service.endpoint, fingerprint: dirId.fingerprint }));
  const socket = await connectPeer(memberId, groupId.fingerprint, '192.0.2.1', listener.port);
  await writeFrame(socket, { hello: 'friend' });
  assert.deepEqual(await readFrame(socket), { echo: { hello: 'friend' } });
  socket.destroy();
  assert.ok(hostConnections >= 3, 'the host answered with a second connection');
});
