import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity, connectPeer, listenPeer, readFrame, writeFrame, setPeerRouteFallback } from '../dist/src/core/peer-transport.js';
import { AccountService } from '../dist/src/core/accounts.js';
import { DirectoryRelayHost, directoryRouteFallback } from '../dist/src/core/directory-relay.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';

// A friend whose PC cannot open a connection to the group's host PC (different home network, no shared VPN) must
// still be able to accept the invitation, download the world and host it. The SeedHost account directory both PCs
// already use splices the pinned, end-to-end TLS group connection; it never sees plaintext.
// 192.0.2.1 is TEST-NET-1: guaranteed unroutable, like a friend's Tailscale/LAN address seen from another network.
const UNREACHABLE = '192.0.2.1';

async function scratchRoot(prefix) {
  const scratch = process.env.TMPDIR;
  assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
  return mkdtemp(path.join(scratch, prefix));
}
async function directory(root) {
  const id = await createIdentity();
  const service = new AccountService(path.join(root, 'directory'), id);
  await service.listen({ host: '127.0.0.1', port: 0 });
  return { service, endpoint: { ...service.endpoint, fingerprint: id.fingerprint } };
}
const waitFor = async (check, ms = 8000) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) throw new Error('timed out waiting'); await new Promise(r => setTimeout(r, 50)); } };

test('an unreachable group host is reached through the directory with the pinned TLS handshake end to end', { timeout: 60000 }, async t => {
  const root = await scratchRoot('seed-dir-relay-');
  const { service, endpoint } = await directory(root);
  const [groupId, memberId, strangerId] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  // The group's helper: trusts only the member, echoes one frame per connection.
  const listener = await listenPeer(groupId, [memberId.fingerprint], async (socket) => {
    try { const frame = await readFrame(socket); await writeFrame(socket, { echo: frame, relayed: true }); } catch { /* a destroyed probe connection */ } finally { socket.end(); }
  });
  const host = new DirectoryRelayHost(groupId, endpoint, socket => listener.inject(socket), { pingMs: 1000 });
  t.after(async () => { setPeerRouteFallback(undefined); await host.stop(); await listener.close(); await service.close(); await rm(root, { recursive: true, force: true }); });
  host.start();
  await waitFor(() => host.status().state === 'online');
  assert.equal(service.rendezvous.stats().hosts, 1);

  setPeerRouteFallback(directoryRouteFallback(endpoint));
  const started = Date.now();
  const socket = await connectPeer(memberId, groupId.fingerprint, UNREACHABLE, listener.port);
  await writeFrame(socket, { hello: 'friend' });
  assert.deepEqual(await readFrame(socket), { echo: { hello: 'friend' }, relayed: true });
  socket.destroy();
  assert.ok(Date.now() - started >= 4000, 'the direct route was tried first');
  // The next connection goes straight through the directory instead of paying the direct timeout again.
  const quick = Date.now();
  const again = await connectPeer(memberId, groupId.fingerprint, UNREACHABLE, listener.port);
  assert.ok(Date.now() - quick < 3000, `remembered relayed route was not reused (${Date.now() - quick} ms)`);
  again.destroy();
  await waitFor(() => service.rendezvous.stats().splices === 0 && service.rendezvous.stats().pending === 0);

  // A refusal travels through the splice unchanged: it is definitive, never retried another way.
  await assert.rejects(connectPeer(strangerId, groupId.fingerprint, UNREACHABLE, listener.port), error => error.code === 'PEER_AUTHORIZATION_DENIED');
  // The directory cannot impersonate the group: a different pin fails the end-to-end handshake.
  await assert.rejects(connectPeer(memberId, (await createIdentity()).fingerprint, UNREACHABLE, listener.port), /reach the other PC/i);

  // Host PC offline: a clear, retryable reason instead of a silent timeout.
  await host.stop();
  await waitFor(() => service.rendezvous.stats().hosts === 0);
  await assert.rejects(connectPeer(memberId, groupId.fingerprint, UNREACHABLE, listener.port), error => /host PC is offline/.test(error.message) && error.code === 'PEER_DISCONNECTED');

  // It comes back by itself once the host PC reconnects.
  host.start();
  await waitFor(() => host.status().state === 'online');
  const back = await connectPeer(memberId, groupId.fingerprint, UNREACHABLE, listener.port);
  await writeFrame(back, { hello: 'again' });
  assert.deepEqual(await readFrame(back), { echo: { hello: 'again' }, relayed: true });
  back.destroy();
});

test('the host reconnects by itself after the directory restarts', { timeout: 60000 }, async t => {
  const root = await scratchRoot('seed-dir-relay-restart-');
  const directoryId = await createIdentity();
  let service = new AccountService(path.join(root, 'directory'), directoryId);
  await service.listen({ host: '127.0.0.1', port: 0 });
  const port = service.endpoint.port;
  const endpoint = { host: '127.0.0.1', port, fingerprint: directoryId.fingerprint };
  const [groupId, memberId] = await Promise.all([createIdentity(), createIdentity()]);
  const listener = await listenPeer(groupId, [memberId.fingerprint], async (socket) => { try { await writeFrame(socket, await readFrame(socket)); } catch { /* probe */ } finally { socket.end(); } });
  const host = new DirectoryRelayHost(groupId, endpoint, socket => listener.inject(socket), { pingMs: 500, retryMaxMs: 500 });
  t.after(async () => { setPeerRouteFallback(undefined); await host.stop(); await listener.close(); await service.close(); await rm(root, { recursive: true, force: true }); });
  host.start();
  await waitFor(() => host.status().state === 'online');
  await service.close();
  await waitFor(() => host.status().state !== 'online');
  service = new AccountService(path.join(root, 'directory'), directoryId);
  await service.listen({ host: '127.0.0.1', port });
  await waitFor(() => host.status().state === 'online', 15000);
  setPeerRouteFallback(directoryRouteFallback(endpoint));
  const socket = await connectPeer(memberId, groupId.fingerprint, UNREACHABLE, listener.port);
  await writeFrame(socket, { n: 1 }); assert.deepEqual(await readFrame(socket), { n: 1 }); socket.destroy();
});

// Synthetic fixture bytes and process only; pinned TLS is real, and the member can ONLY reach the group through the directory.
const fakeProcess = path.resolve('tools/fake-java-server.mjs');
async function bytes(app) {
  const dir = (await app.getState()).server.serverDir;
  return Promise.all(['world.bin', 'mods/example.jar', 'config/example.toml', 'server.properties'].map(name => readFile(path.join(dir, name), 'utf8')));
}
async function editStopped(app, revision) {
  const dir = (await app.getState()).server.serverDir;
  await mkdir(path.join(dir, 'mods'), { recursive: true }); await mkdir(path.join(dir, 'config'), { recursive: true });
  for (const [name, value] of [['world.bin', `world-${revision}`], ['mods/example.jar', `synthetic-mod-${revision}`], ['config/example.toml', `setting="${revision}"`], ['server.properties', `motd=${revision}\nserver-port=0\n`]]) await writeFile(path.join(dir, name), value);
}

test('a friend on another network joins through the directory, downloads the world, hosts it and hands it back', { timeout: 120000 }, async t => {
  const root = await scratchRoot('seed-dir-relay-group-');
  const { service, endpoint } = await directory(root);
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Shared world' });
  const launch = async () => ({ executable: process.execPath, args: [fakeProcess, '--lifetime-ms=30000'] });
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), { resolveGroupLaunchProfile: launch });
  const member = new SeedHostApplication(path.join(root, 'member'), await createIdentity(), { resolveGroupLaunchProfile: launch });
  let host;
  t.after(async () => {
    setPeerRouteFallback(undefined);
    await member.close(); await owner.close(); await host?.stop(); await relay.close(); await service.close();
    await rm(root, { recursive: true, force: true });
  });
  await relay.open(); await relay.listen({ host: '127.0.0.1', port: 0 }); await owner.open(); await member.open();
  host = new DirectoryRelayHost(relay.identity, endpoint, socket => relay.injectConnection(socket), { pingMs: 1000 });
  host.start();
  await waitFor(() => host.status().state === 'online');
  // The invitation names a route the friend's PC cannot reach (the owner's Tailscale/LAN address, seen from elsewhere).
  await relay.setAdvertisedControlRoute({ host: UNREACHABLE, port: relay.endpoint.port });
  await relay.trust('Owner', owner.identity.fingerprint); await relay.setOwner(owner.identity.fingerprint);
  await owner.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), 'initial'); await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  setPeerRouteFallback(directoryRouteFallback(endpoint));
  const code = (await owner.createInvite()).code;
  assert.match(JSON.stringify((await import('../dist/src/core/invites.js')).decodeInvite(code)), new RegExp(UNREACHABLE.replaceAll('.', '\\.')));

  await member.joinHostingGroup({ code, name: 'Member' });
  const pin = relay.identity.fingerprint;
  assert.ok((await member.getState()).pendingGroups.some(group => group.fingerprint === pin), 'the friend is enrolled');

  await editStopped(owner, 'A'); const expected = await bytes(owner);
  await owner.parkAtRelay(); await relay.settled();
  await member.startGroup(pin, true);
  assert.equal((await member.getState()).server.state, 'running', 'the friend hosts the shared world');
  assert.deepEqual(await bytes(member), expected, 'the complete latest world arrived through the directory');
  await editStopped(member, 'B'); const after = await bytes(member);
  await member.stopServer(); await relay.settled();
  assert.equal((await relay.custody()).state, 'owned', 'Stop published the world back through the directory');
  await owner.saveProfile({ executable: process.execPath, args: [fakeProcess, '--lifetime-ms=30000'] });
  await owner.startServer(true);
  assert.deepEqual(await bytes(owner), after, 'the owner gets the friend’s latest world back');
  await owner.stopServer();
  assert.ok(service.rendezvous.stats().hosts >= 1);
});
