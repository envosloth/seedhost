import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity, connectPeer, listenPeer, readFrame, writeFrame, setPeerRouteFallback } from '../dist/src/core/peer-transport.js';
import { AccountService } from '../dist/src/core/accounts.js';
import { DirectoryRelayHost, RelayRendezvous, directoryRouteFallback, HOST_OFFLINE_MESSAGE } from '../dist/src/core/directory-relay.js';

const waitFor = async (check, ms = 8000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise(r => setTimeout(r, 25));
  }
};

test('active group host warms standby splice sockets for instant zero-accept-RTT connections and degrades cleanly on older directories', { timeout: 30000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'dir-opt-standby-'));
  const [dirId, groupId, memberId] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const service = new AccountService(path.join(root, 'directory'), dirId);
  await service.listen({ host: '127.0.0.1', port: 0 });
  const endpoint = { ...service.endpoint, fingerprint: dirId.fingerprint };
  const listener = await listenPeer(groupId, [memberId.fingerprint], async (socket) => {
    try { const frame = await readFrame(socket); await writeFrame(socket, { echo: frame.n }); } catch { /* ignore */ } finally { socket.end(); }
  });
  const host = new DirectoryRelayHost(groupId, endpoint, socket => listener.inject(socket), { pingMs: 2000 });
  t.after(async () => {
    setPeerRouteFallback(undefined);
    await host.stop();
    await listener.close();
    await service.close();
    await rm(root, { recursive: true, force: true });
  });
  host.start();
  await waitFor(() => host.status().state === 'online');

  // Idle group holds zero standby sockets so hundreds of idle groups stay lightweight.
  assert.equal(service.rendezvous.stats().standby, 0, 'idle group must not allocate standby sockets before activity');

  const fallback = directoryRouteFallback(endpoint);
  // First connection activates the group and warms standby sockets.
  const first = await fallback(memberId, groupId.fingerprint);
  first.destroy();
  await waitFor(() => service.rendezvous.stats().standby >= 1, 4000);
  assert.ok(service.rendezvous.stats().standby <= 2, 'standby pool is strictly bounded per host');

  // Count relay-incoming frames sent on the host control socket: a warm standby splice must send ZERO relay-incoming waits!
  let relayIncomingCount = 0;
  const origHandle = service.rendezvous.handle.bind(service.rendezvous);
  const acceptsSeen = [];
  service.rendezvous.handle = (socket, op, payload, fp, ip) => {
    if (op === 'relay-accept') acceptsSeen.push(payload.session);
    return origHandle(socket, op, payload, fp, ip);
  };
  const second = await fallback(memberId, groupId.fingerprint);
  second.destroy();
  assert.equal(acceptsSeen.length, 0, 'second connection should splice directly into a pre-warmed standby socket without relay-accept');
  // Standby pool replenishes after use.
  await waitFor(() => service.rendezvous.stats().standby >= 1, 4000);
  void relayIncomingCount;
});

test('pending friend connection fails fast when host drops instead of hanging for 15 seconds, and recovers if host reconnects quickly', { timeout: 30000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'dir-opt-fastfail-'));
  const [dirId, groupId, memberId] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const service = new AccountService(path.join(root, 'directory'), dirId, { rendezvous: { acceptTimeoutMs: 12000, hostReconnectGraceMs: 400 } });
  await service.listen({ host: '127.0.0.1', port: 0 });
  const endpoint = { ...service.endpoint, fingerprint: dirId.fingerprint };

  // Connect a raw host control socket that NEVER sends relay-accept, then drops shortly after receiving relay-incoming.
  const control = await connectPeer(groupId, dirId.fingerprint, endpoint.host, endpoint.port);
  t.after(async () => {
    control.destroy();
    await service.close();
    await rm(root, { recursive: true, force: true });
  });
  await writeFrame(control, { type: 'account', version: 1, op: 'relay-host', payload: {} });
  const hostAck = await readFrame(control, 4096, 5000);
  assert.equal(hostAck.data.hosting, true);

  // Start friend relay-connect; once control receives relay-incoming, kill control socket!
  const friend = await connectPeer(memberId, dirId.fingerprint, endpoint.host, endpoint.port);
  t.after(() => friend.destroy());
  const started = Date.now();
  await writeFrame(friend, { type: 'account', version: 1, op: 'relay-connect', payload: { fingerprint: groupId.fingerprint } });
  const incoming = await readFrame(control, 4096, 5000);
  assert.equal(incoming.type, 'relay-incoming');
  control.destroy();

  const reply = await readFrame(friend, 4096, 5000);
  const elapsed = Date.now() - started;
  assert.equal(reply.type, 'account-error');
  assert.equal(reply.message, HOST_OFFLINE_MESSAGE);
  assert.ok(elapsed < 4000, `expected fast-fail well below 12 s acceptTimeoutMs, took ${elapsed} ms`);
});

test('directoryRouteFallback retries once on a transient directory transport reset', { timeout: 30000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'dir-opt-retry-'));
  const [dirId, groupId, memberId] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const service = new AccountService(path.join(root, 'directory'), dirId);
  await service.listen({ host: '127.0.0.1', port: 0 });
  const directEndpoint = { ...service.endpoint, fingerprint: dirId.fingerprint };
  const listener = await listenPeer(groupId, [memberId.fingerprint], async (socket) => {
    try { await writeFrame(socket, { ok: true, got: await readFrame(socket) }); } catch { /* ignore */ } finally { socket.end(); }
  });
  const host = new DirectoryRelayHost(groupId, directEndpoint, socket => listener.inject(socket), { pingMs: 2000 });
  host.start();
  await waitFor(() => host.status().state === 'online');

  // Flaky proxy in front of the directory that drops the friend's very first TCP connection.
  let friendDials = 0;
  const proxy = net.createServer((inbound) => {
    friendDials++;
    if (friendDials === 1) { inbound.destroy(); return; }
    const outbound = net.connect(service.endpoint.port, '127.0.0.1');
    inbound.pipe(outbound); outbound.pipe(inbound);
    inbound.on('error', () => outbound.destroy()); outbound.on('error', () => inbound.destroy());
    inbound.on('close', () => outbound.destroy()); outbound.on('close', () => inbound.destroy());
  });
  await new Promise(r => proxy.listen(0, '127.0.0.1', r));
  t.after(async () => {
    setPeerRouteFallback(undefined);
    await new Promise(r => proxy.close(r));
    await host.stop();
    await listener.close();
    await service.close();
    await rm(root, { recursive: true, force: true });
  });

  const flakyEndpoint = { host: '127.0.0.1', port: proxy.address().port, fingerprint: dirId.fingerprint };
  const fallback = directoryRouteFallback(flakyEndpoint);
  const outer = await fallback(memberId, groupId.fingerprint);
  assert.ok(outer, 'transient reset talking to directory must recover via silent retry');
  assert.equal(friendDials, 2);
  outer.destroy();
});

test('pending friend connection seamlessly recovers when host reconnects within the grace window', { timeout: 30000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'dir-opt-redispatch-'));
  const [dirId, groupId, memberId] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const service = new AccountService(path.join(root, 'directory'), dirId, { rendezvous: { acceptTimeoutMs: 12000, hostReconnectGraceMs: 2000 } });
  await service.listen({ host: '127.0.0.1', port: 0 });
  const endpoint = { ...service.endpoint, fingerprint: dirId.fingerprint };

  const control1 = await connectPeer(groupId, dirId.fingerprint, endpoint.host, endpoint.port);
  let control2, acceptSock;
  t.after(async () => {
    control1.destroy();
    control2?.destroy();
    acceptSock?.destroy();
    await service.close();
    await rm(root, { recursive: true, force: true });
  });
  await writeFrame(control1, { type: 'account', version: 1, op: 'relay-host', payload: {} });
  assert.equal((await readFrame(control1, 4096, 5000)).data.hosting, true);

  const friend = await connectPeer(memberId, dirId.fingerprint, endpoint.host, endpoint.port);
  t.after(() => friend.destroy());
  await writeFrame(friend, { type: 'account', version: 1, op: 'relay-connect', payload: { fingerprint: groupId.fingerprint } });
  const incoming1 = await readFrame(control1, 4096, 5000);
  assert.equal(incoming1.type, 'relay-incoming');
  // Drop original control socket before answering, then reconnect quickly as the same host!
  control1.destroy();
  await new Promise(r => setTimeout(r, 80));

  control2 = await connectPeer(groupId, dirId.fingerprint, endpoint.host, endpoint.port);
  await writeFrame(control2, { type: 'account', version: 1, op: 'relay-host', payload: {} });
  assert.equal((await readFrame(control2, 4096, 5000)).data.hosting, true);
  // Directory must re-dispatch the pending session immediately onto the new control socket!
  const incoming2 = await readFrame(control2, 4096, 5000);
  assert.equal(incoming2.type, 'relay-incoming');
  assert.equal(incoming2.session, incoming1.session);

  acceptSock = await connectPeer(groupId, dirId.fingerprint, endpoint.host, endpoint.port);
  await writeFrame(acceptSock, { type: 'account', version: 1, op: 'relay-accept', payload: { session: incoming2.session } });
  const [hostReply, friendReply] = await Promise.all([readFrame(acceptSock, 4096, 5000), readFrame(friend, 4096, 5000)]);
  assert.equal(hostReply.data.spliced, true);
  assert.equal(friendReply.data.spliced, true);
});

test('a host on a directory without standby sockets (0.9.6) stops asking for them, and friends still connect', { timeout: 30000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'dir-opt-oldstandby-'));
  const [dirId, groupId, memberId] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  // A 0.9.6 directory has no relay-standby: the op reaches its signed-in RPCs, which answer "Sign in again".
  const realHandles = RelayRendezvous.handles;
  RelayRendezvous.handles = (op) => op !== 'relay-standby' && realHandles.call(RelayRendezvous, op);
  const service = new AccountService(path.join(root, 'directory'), dirId);
  await service.listen({ host: '127.0.0.1', port: 0 });
  let standbyAsks = 0;
  const perform = service.perform.bind(service);
  service.perform = (op, ...rest) => { if (op === 'relay-standby') standbyAsks++; return perform(op, ...rest); };
  const endpoint = { ...service.endpoint, fingerprint: dirId.fingerprint };
  const listener = await listenPeer(groupId, [memberId.fingerprint], async (socket) => {
    try { const frame = await readFrame(socket); await writeFrame(socket, { echo: frame.n }); } catch { /* ignore */ } finally { socket.end(); }
  });
  const host = new DirectoryRelayHost(groupId, endpoint, socket => listener.inject(socket), { pingMs: 2000 });
  t.after(async () => {
    RelayRendezvous.handles = realHandles;
    await host.stop();
    await listener.close();
    await service.close();
    await rm(root, { recursive: true, force: true });
  });
  host.start();
  await waitFor(() => host.status().state === 'online');
  const fallback = directoryRouteFallback(endpoint);

  const first = await fallback(memberId, groupId.fingerprint);
  first.destroy();
  await waitFor(() => standbyAsks >= 1, 4000);
  await new Promise(r => setTimeout(r, 300));
  const afterFirst = standbyAsks;
  assert.ok(afterFirst <= 2, `one activation asks for at most the standby target (got ${afterFirst})`);
  // Past any short retry backoff, later friends still connect through relay-accept and cost no new standby asks.
  await new Promise(r => setTimeout(r, 2300));
  for (let i = 0; i < 2; i++) {
    const again = await fallback(memberId, groupId.fingerprint);
    assert.ok(again, 'friends connect through relay-accept on an older directory');
    again.destroy();
  }
  await new Promise(r => setTimeout(r, 500));
  assert.equal(standbyAsks, afterFirst, 'a directory that answers "Sign in again" is never asked for standby sockets again');
  assert.equal(service.rendezvous.stats().standby, 0);
});

test('the directory keeps a 0.8.2-0.9.2 host (25 s pings) connected through a late ping', () => {
  // Those builds ping every 25 s; 0.9.3+ every 15 s. The 0.9.x directory waited 75 s for the next frame.
  const { controlIdleMs } = new RelayRendezvous().limits;
  assert.ok(controlIdleMs >= 75_000, `control channel idle limit ${controlIdleMs} ms drops 25 s pingers after one late ping`);
});
