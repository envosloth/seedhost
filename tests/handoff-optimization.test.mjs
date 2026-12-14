import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fsPromises from 'node:fs/promises';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { relayFriends, relayStatus } from '../dist/src/core/relay-client.js';
import { SeedHostApplication } from '../dist/src/core/application.js';

const fakeProcess = path.resolve('tools/fake-java-server.mjs');

test('idempotent relay read calls retry once on transient disconnect, while authorization refusal never retries', { timeout: 20000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'handoff-opt-retry-'));
  const [ownerId, strangerId] = await Promise.all([createIdentity(), createIdentity()]);
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'RetryGroup' });
  await relay.open();
  await relay.trust('Owner', ownerId.fingerprint);
  await relay.setOwner(ownerId.fingerprint);
  await relay.listen({ host: '127.0.0.1', port: 0 });

  let dials = 0;
  let dropNext = true;
  const proxy = net.createServer((inbound) => {
    dials++;
    if (dropNext) { dropNext = false; inbound.destroy(); return; }
    const outbound = net.connect(relay.endpoint.port, '127.0.0.1');
    inbound.pipe(outbound); outbound.pipe(inbound);
    inbound.on('error', () => outbound.destroy()); outbound.on('error', () => inbound.destroy());
    inbound.on('close', () => outbound.destroy()); outbound.on('close', () => inbound.destroy());
  });
  await new Promise(r => proxy.listen(0, '127.0.0.1', r));
  t.after(async () => {
    await new Promise(r => proxy.close(r));
    await relay.close();
    await rm(root, { recursive: true, force: true });
  });

  const peer = { host: '127.0.0.1', port: proxy.address().port, fingerprint: relay.identity.fingerprint };
  assert.equal(await relayStatus(ownerId, peer), null, 'relayStatus recovers transparently from single drop');
  assert.equal(dials, 2);

  dropNext = true;
  const friends = await relayFriends(ownerId, peer);
  assert.equal(friends.members.length, 1, 'relayFriends recovers transparently from single drop');
  assert.equal(dials, 4);

  // Stranger refusal is definitive and must NOT retry.
  const beforeStranger = dials;
  await assert.rejects(relayStatus(strangerId, peer), err => err.code === 'PEER_AUTHORIZATION_DENIED');
  assert.equal(dials - beforeStranger, 1, 'authorization denial must not retry');
});

test('owner Stop/park skips redundant server-metadata round trips when server name is unchanged', { timeout: 60000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'handoff-opt-name-'));
  const ownerId = await createIdentity();
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'OptGroup' });
  await relay.open();
  await relay.trust('Owner', ownerId.fingerprint);
  await relay.setOwner(ownerId.fingerprint);
  await relay.listen({ host: '127.0.0.1', port: 0 });
  const peer = { ...relay.endpoint, fingerprint: relay.identity.fingerprint };

  const owner = new SeedHostApplication(path.join(root, 'owner'), ownerId, {
    resolveGroupLaunchProfile: async () => ({ executable: process.execPath, args: [fakeProcess, '--lifetime-ms=20000'] }),
  });
  await owner.open();
  await owner.addPeer({ name: 'Relay', ...peer });
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), 'initial');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: peer.fingerprint, parkOnStop: false });
  t.after(async () => {
    await owner.close();
    await relay.close();
    await rm(root, { recursive: true, force: true });
  });

  // First park sets the canonical server metadata name.
  await owner.parkAtRelay();
  await relay.settled();
  await owner.claimFromRelay();
  await relay.settled();

  // Spy on relay.json mutations during second park with UNCHANGED name: server-metadata must NOT be rewritten.
  const origMutate = relay.mutate.bind(relay);
  let metadataWrites = 0;
  relay.mutate = async (work) => origMutate(async (config) => {
    const before = config.serverMetadata?.name;
    const res = await work(config);
    if (config.serverMetadata?.name !== undefined && config.serverMetadata.name === before) metadataWrites++;
    return res;
  });

  // Also count total connections to relay during second park.
  let parkConnections = 0;
  const origHandle = relay.handle.bind(relay);
  relay.handle = (socket, src) => { parkConnections++; return origHandle(socket, src); };

  await owner.parkAtRelay();
  await relay.settled();
  assert.equal(metadataWrites, 0, 'unchanged canonical server name must not trigger redundant server-metadata writes');
  // Without redundant relaySetServerName (3 connections), park only needs status + friends + park = 3 connections!
  assert.ok(parkConnections <= 3, `expected <=3 connections for unchanged-name park (got ${parkConnections})`);
});

test('RelayNode.reload caches unchanged relay.json by stat while immediately observing out-of-process edits', { timeout: 20000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'handoff-opt-cache-'));
  const ownerId = await createIdentity();
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'CacheGroup' });
  await relay.open();
  await relay.trust('Owner', ownerId.fingerprint);
  await relay.listen({ host: '127.0.0.1', port: 0 });
  const peer = { ...relay.endpoint, fingerprint: relay.identity.fingerprint };
  t.after(async () => {
    await relay.close();
    await rm(root, { recursive: true, force: true });
  });

  // Prime cache once.
  await relayStatus(ownerId, peer);

  let relayJsonReads = 0;
  const realReadFile = fsPromises.readFile;
  const spy = t.mock.method(fsPromises, 'readFile', async (file, ...args) => {
    if (String(file).endsWith('relay.json')) relayJsonReads++;
    return realReadFile(file, ...args);
  });
  syncBuiltinESMExports();
  try {
    for (let i = 0; i < 6; i++) await relayStatus(ownerId, peer);
    assert.equal(relayJsonReads, 0, `unchanged relay.json should not be re-read on every status call (saw ${relayJsonReads} reads)`);

    // Out-of-process edit must still be observed immediately on the next reload/request!
    const relayFile = path.join(root, 'relay', 'relay.json');
    const disk = JSON.parse(await realReadFile(relayFile, 'utf8'));
    disk.name = 'EditedOutOfProcess';
    await writeFile(relayFile, JSON.stringify(disk));
    await relay.reload();
    assert.equal(relay.name, 'EditedOutOfProcess');
  } finally {
    spy.mock.restore();
    syncBuiltinESMExports();
  }
});

test('a member removed by another process right after its TLS admission is refused at the request gate', { timeout: 20000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'handoff-opt-gate-'));
  const [ownerId, memberId] = await Promise.all([createIdentity(), createIdentity()]);
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'GateGroup' });
  await relay.open();
  await relay.trust('Owner', ownerId.fingerprint);
  await relay.trust('Member', memberId.fingerprint);
  await relay.setOwner(ownerId.fingerprint);
  await relay.listen({ host: '127.0.0.1', port: 0 });
  const peer = { ...relay.endpoint, fingerprint: relay.identity.fingerprint };
  t.after(async () => {
    await relay.close();
    await rm(root, { recursive: true, force: true });
  });
  assert.equal((await relayFriends(memberId, peer)).members.length, 2);

  // The TLS authorizer re-reads relay.json and admits the member; another process (keep-online move, relay CLI)
  // then removes that member before the request is served. The gate must see the removal, not a cached config.
  const relayFile = path.join(root, 'relay', 'relay.json');
  const reload = relay.reload.bind(relay);
  let armed = true;
  relay.reload = async () => {
    const result = await reload();
    if (armed) {
      armed = false;
      const disk = JSON.parse(await readFile(relayFile, 'utf8'));
      disk.trusted = disk.trusted.filter((member) => member.fingerprint !== memberId.fingerprint);
      await writeFile(relayFile + '.next', JSON.stringify(disk));
      await fsPromises.rename(relayFile + '.next', relayFile);
    }
    return result;
  };
  await assert.rejects(relayFriends(memberId, peer), /untrusted|Invite required|denied/i);
  assert.equal(armed, false);
});
