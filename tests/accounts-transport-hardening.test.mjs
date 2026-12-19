import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { deflateSync, crc32 } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import {
  createIdentity,
  listenPeer,
  connectPeer,
  connectPeerDirect,
  connectPeerOver,
  peerClientAddress,
  writeFrame,
  readFrame,
  writeBinaryFrame,
  readBinaryFrame,
  PeerTransportError,
  isRetryablePeerError,
} from '../dist/src/core/peer-transport.js';
import { AccountService, AccountClient } from '../dist/src/core/accounts.js';
import { AccountIntegration } from '../dist/src/core/account-integration.js';
import { validateProfilePhoto } from '../dist/src/core/account-profile.js';
import {
  RelayRendezvous,
  DirectoryRelayHost,
  directoryRouteFallback,
  HOST_OFFLINE_MESSAGE,
} from '../dist/src/core/directory-relay.js';

const SCRATCH = process.env.TMPDIR || process.env.TEMP;

function makeVault() {
  const key = randomBytes(32);
  let decrypts = 0;
  let encrypts = 0;
  return {
    get decrypts() { return decrypts; },
    get encrypts() { return encrypts; },
    encrypt(v) {
      encrypts++;
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, c.update(v), c.final(), c.getAuthTag()]);
    },
    decrypt(v) {
      decrypts++;
      const c = createDecipheriv('aes-256-gcm', key, v.subarray(0, 12));
      c.setAuthTag(v.subarray(-16));
      return c.update(v.subarray(12, -16), undefined, 'utf8') + c.final('utf8');
    },
  };
}

function pngChunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0, 0);
  return Buffer.concat([head, body, crc]);
}

function makePng(w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h, 0x33);
  for (let y = 0; y < h; y++) raw[y * (w * 4 + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function rawProxyRpc(port, identity, clientIp, op, payload) {
  const raw = net.connect({ host: '127.0.0.1', port });
  await once(raw, 'connect');
  if (clientIp) raw.write(`PROXY TCP4 ${clientIp} 127.0.0.1 45000 ${port}\r\n`);
  const socket = tls.connect({
    socket: raw,
    key: identity.keyPem,
    cert: identity.certPem,
    rejectUnauthorized: false,
    minVersion: 'TLSv1.2',
  });
  socket.on('error', () => {});
  let buf = Buffer.alloc(0);
  const readExact = (n) => new Promise((resolve, reject) => {
    const check = () => {
      if (buf.length >= n) {
        const out = buf.subarray(0, n);
        buf = buf.subarray(n);
        socket.off('data', onData);
        socket.off('close', onClose);
        resolve(out);
      }
    };
    const onData = (chunk) => { buf = Buffer.concat([buf, chunk]); check(); };
    const onClose = () => reject(new Error('socket closed'));
    socket.on('data', onData);
    socket.once('close', onClose);
    check();
  });
  try {
    assert.equal((await readExact(11)).toString('ascii'), 'SeedHost/1\n');
    const body = Buffer.from(JSON.stringify({ type: 'account', version: 1, op, payload }));
    const pkt = Buffer.alloc(4 + body.length);
    pkt.writeUInt32BE(body.length, 0);
    body.copy(pkt, 4);
    socket.write(pkt);
    const len = (await readExact(4)).readUInt32BE(0);
    return JSON.parse((await readExact(len)).toString('utf8'));
  } finally {
    socket.destroy();
  }
}

const waitFor = async (check, ms = 8000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise(r => setTimeout(r, 20));
  }
};

// ---------------------------------------------------------------------------
// 1. accounts.ts hardening
// ---------------------------------------------------------------------------

test('rate-limit maps are category-isolated with bounded LRU eviction and never poison new IPs/users', { timeout: 30000 }, async (t) => {
  const root = await mkdtemp(path.join(SCRATCH, 'hard-rate-iso-'));
  const [dirId, userId] = await Promise.all([createIdentity(), createIdentity()]);
  const service = new AccountService(path.join(root, 'dir'), dirId, { maxRateEntries: 8 });
  await service.listen({ host: '127.0.0.1', port: 0, proxyProtocolFrom: ['127.0.0.1'] });
  t.after(async () => { await service.close(); await rm(root, { recursive: true, force: true }); });
  const port = service.endpoint.port;

  // Hit IP 203.0.113.1 ten times on login -> exhausts its auth:203.0.113.1 budget.
  for (let i = 0; i < 10; i++) {
    const r = await rawProxyRpc(port, userId, '203.0.113.1', 'login', { username: `victim_${i}`, password: 'wrong-password' });
    assert.equal(r.type, 'account-error');
    assert.match(r.message, /incorrect/);
  }
  const blocked = await rawProxyRpc(port, userId, '203.0.113.1', 'login', { username: 'victim_extra', password: 'wrong-password' });
  assert.match(blocked.message, /Too many requests/);

  // Flood the 'account' category with > maxRateEntries distinct usernames from distinct IPs.
  // With bounded LRU eviction, new users must NEVER hit 'Service is busy' due to map size!
  for (let i = 0; i < 16; i++) {
    const ip = `198.51.100.${i + 1}`;
    const r = await rawProxyRpc(port, userId, ip, 'login', { username: `flooduser_${i}`, password: 'wrong-password' });
    assert.equal(r.type, 'account-error');
    assert.match(r.message, /incorrect/, `request ${i} should not fail with rate-map busy: ${r.message}`);
  }
  // Verify category maps stay bounded at <= 8 entries each.
  assert.ok(service.rateMaps, 'rateMaps split by category must exist');
  for (const [cat, map] of Object.entries(service.rateMaps)) {
    assert.ok(map.size <= 8, `category ${cat} exceeded maxRateEntries: ${map.size}`);
  }
  // Compatibility: service.rates.clear() must clear all categories.
  service.rates.clear();
  assert.equal(service.rates.size, 0);
});

test('relay-host enforces per-IP rate limits (120/min) even when rotating certificates', { timeout: 60000 }, async (t) => {
  const root = await mkdtemp(path.join(SCRATCH, 'hard-relay-ip-rl-'));
  const [dirId, id1, id2, id3] = await Promise.all([createIdentity(), createIdentity(), createIdentity(), createIdentity()]);
  const service = new AccountService(path.join(root, 'dir'), dirId);
  await service.listen({ host: '127.0.0.1', port: 0 });
  const endpoint = { ...service.endpoint, fingerprint: dirId.fingerprint };
  t.after(async () => { await service.close(); await rm(root, { recursive: true, force: true }); });

  const tryRelayHost = async (identity) => {
    const sock = await connectPeerDirect(identity, endpoint.fingerprint, endpoint.host, endpoint.port);
    try {
      await writeFrame(sock, { type: 'account', version: 1, op: 'relay-host', payload: {} });
      return await readFrame(sock, 4096, 5000);
    } finally {
      sock.destroy();
    }
  };

  // 3 distinct fingerprints, 40 attempts each = 120 total from 127.0.0.1 (each fp < 60/min limit).
  for (const id of [id1, id2, id3]) {
    for (let i = 0; i < 40; i++) {
      const reply = await tryRelayHost(id);
      assert.equal(reply.type, 'account-result', `expected hosting ok before 120/min IP limit (got ${JSON.stringify(reply)})`);
    }
  }
  // 121st attempt from id3 (only 41st for id3 < 60/min fp limit, but 121st for 127.0.0.1 > 120/min IP limit).
  const over = await tryRelayHost(id3);
  assert.equal(over.type, 'account-error');
  assert.match(over.message, /Too many requests/);
});

test('scrypt auth uses a bounded FIFO queue with higher concurrency and per-IP max 2 isolation', { timeout: 30000 }, async (t) => {
  const root = await mkdtemp(path.join(SCRATCH, 'hard-scrypt-q-'));
  const [dirId, u1, u2, u3, u4] = await Promise.all(Array.from({ length: 5 }, () => createIdentity()));
  const service = new AccountService(path.join(root, 'dir'), dirId, {
    hashConcurrency: 2,
    hashQueueMax: 2,
    hashPerIpMax: 2,
  });
  await service.listen({ host: '127.0.0.1', port: 0, proxyProtocolFrom: ['127.0.0.1'] });
  t.after(async () => { await service.close(); await rm(root, { recursive: true, force: true }); });
  const port = service.endpoint.port;

  // Fire 4 concurrent login requests from 4 DIFFERENT IPs (2 active + 2 queued): ALL 4 must succeed via FIFO queue!
  const multiIp = await Promise.all([
    rawProxyRpc(port, u1, '203.0.113.10', 'login', { username: 'user_a', password: 'wrong-password' }),
    rawProxyRpc(port, u2, '203.0.113.11', 'login', { username: 'user_b', password: 'wrong-password' }),
    rawProxyRpc(port, u3, '203.0.113.12', 'login', { username: 'user_c', password: 'wrong-password' }),
    rawProxyRpc(port, u4, '203.0.113.13', 'login', { username: 'user_d', password: 'wrong-password' }),
  ]);
  for (const r of multiIp) {
    assert.equal(r.type, 'account-error');
    assert.match(r.message, /incorrect/, `expected queued scrypt completion, not busy: ${r.message}`);
  }

  // Fire 3 concurrent requests from ONE IP: per-IP cap (2) must reject the 3rd with busy!
  const sameIp = await Promise.all([
    rawProxyRpc(port, u1, '203.0.113.20', 'login', { username: 'same_1', password: 'wrong-password' }),
    rawProxyRpc(port, u2, '203.0.113.20', 'login', { username: 'same_2', password: 'wrong-password' }),
    rawProxyRpc(port, u3, '203.0.113.20', 'login', { username: 'same_3', password: 'wrong-password' }),
  ]);
  assert.ok(sameIp.some(r => /busy/i.test(r.message)), `expected 3rd concurrent request from same IP to hit per-IP cap: ${JSON.stringify(sameIp)}`);
});

test('SQLite creates all 5 performance indexes, caches statements, batches profile-get, and prunes/renames presence', { timeout: 30000 }, async (t) => {
  const root = await mkdtemp(path.join(SCRATCH, 'hard-sql-batch-'));
  const [dirId, aliceId, bobId, carolId, daveId] = await Promise.all(Array.from({ length: 5 }, () => createIdentity()));
  const service = new AccountService(path.join(root, 'dir'), dirId, { presenceMs: 120 });
  await service.listen({ host: '127.0.0.1', port: 0 });
  const endpoint = { ...service.endpoint, fingerprint: dirId.fingerprint };
  const db = new DatabaseSync(path.join(root, 'dir', 'accounts.sqlite'));
  t.after(async () => { db.close(); await service.close(); await rm(root, { recursive: true, force: true }); });

  // Verify the 5 new indexes exist on the expected tables/columns.
  const indexDefs = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL").all();
  const sqlList = indexDefs.map(r => String(r.sql).replace(/\s+/g, ' ').toLowerCase());
  assert.ok(sqlList.some(s => s.includes('on requests(sender, expires)')), `missing requests(sender, expires): ${sqlList}`);
  assert.ok(sqlList.some(s => s.includes('on requests(expires)')), `missing requests(expires): ${sqlList}`);
  assert.ok(sqlList.some(s => s.includes('on friend_requests(expires)')), `missing friend_requests(expires): ${sqlList}`);
  assert.ok(sqlList.some(s => s.includes('on sessions(expires)')), `missing sessions(expires): ${sqlList}`);
  assert.ok(sqlList.some(s => s.includes('on account_friends(friend)')), `missing account_friends(friend): ${sqlList}`);

  const alice = new AccountClient(aliceId, endpoint);
  const bob = new AccountClient(bobId, endpoint);
  const carol = new AccountClient(carolId, endpoint);
  const dave = new AccountClient(daveId, endpoint);
  t.after(() => { alice.close(); bob.close(); carol.close(); dave.close(); });
  const pw = 'fixture-strong-password';
  const a = await alice.call('register', { username: 'alice', password: pw });
  const b = await bob.call('register', { username: 'bob', password: pw });
  const c = await carol.call('register', { username: 'carol', password: pw });
  const d = await dave.call('register', { username: 'dave', password: pw });

  // alice & bob are friends; carol sent alice a friend request; dave is a stranger.
  const fr1 = await alice.call('friend-send', { token: a.token, username: 'bob' });
  await bob.call('friend-accept', { token: b.token, id: fr1.id });
  await carol.call('friend-send', { token: c.token, username: 'alice' });
  await bob.call('profile-set', { token: b.token, color: 'ocean', bio: 'hi bob' });
  await carol.call('profile-set', { token: c.token, color: 'gold', bio: 'hi carol' });
  await dave.call('profile-set', { token: d.token, color: 'berry', bio: 'stranger' });

  // Spy on db.prepare and stmt execution count during profile-get.
  let rawPrepares = 0;
  let stmtCalls = 0;
  const origPrepare = service.db.prepare.bind(service.db);
  service.db.prepare = (sql) => { rawPrepares++; return origPrepare(sql); };
  const origStmt = service.stmt.bind(service);
  service.stmt = (sql) => {
    stmtCalls++;
    return origStmt(sql);
  };

  // Warm once so statement is cached, then measure second call.
  const first = await alice.call('profile-get', { token: a.token, usernames: ['bob', 'carol', 'dave', 'alice', 'nobody_99'] });
  assert.deepEqual(first.profiles.map(p => p.username), ['bob', 'carol', 'alice']);
  assert.equal(first.profiles[0].color, 'ocean');
  assert.equal(first.profiles[1].color, 'gold');

  rawPrepares = 0;
  stmtCalls = 0;
  const second = await alice.call('profile-get', { token: a.token, usernames: ['bob', 'carol', 'dave', 'alice', 'nobody_99'] });
  assert.deepEqual(second.profiles.map(p => p.username), ['bob', 'carol', 'alice']);
  assert.equal(rawPrepares, 0, 'cached profile-get must invoke 0 raw db.prepare() calls');
  // 1 statement for session() + 1 batched statement for profile-get = 2 total (NOT 1 + 15 = 16!).
  assert.ok(stmtCalls <= 3, `expected batched profile-get (<=3 stmt calls incl. session, got ${stmtCalls})`);

  // Presence pruning & rename cleanup.
  await bob.call('me', { token: b.token });
  assert.ok(service.seen.has('bob'));
  await new Promise(r => setTimeout(r, 160));
  await alice.call('me', { token: a.token });
  assert.equal(service.seen.has('bob'), false, 'expired presence entry must be pruned');

  await alice.call('update-profile', { token: a.token, username: 'alice_new', currentPassword: pw });
  assert.equal(service.seen.has('alice'), false, 'renamed account must remove old username from seen map');
  assert.equal(service.seen.has('alice_new'), true, 'renamed account must keep presence under new username');
});

test('AccountClient does not double-connect on non-connect keepalive errors and rejects half-ended pooled sockets', { timeout: 20000 }, async (t) => {
  const root = await mkdtemp(path.join(SCRATCH, 'hard-client-ka-'));
  const [dirId, userId] = await Promise.all([createIdentity(), createIdentity()]);
  let connections = 0;
  const listener = await listenPeer(dirId, [], async (socket) => {
    connections++;
    try {
      const req = await readFrame(socket, 4096, 5000);
      if (req.op === 'keepalive') {
        await writeFrame(socket, { type: 'account-error', message: 'Too many requests; try again in a minute' });
      }
    } catch { /* ignore */ } finally { socket.destroy(); }
  }, { authorizeCertificate: async () => 'trusted' });
  t.after(async () => { await listener.close(); await rm(root, { recursive: true, force: true }); });

  const client = new AccountClient(userId, { host: listener.host, port: listener.port, fingerprint: dirId.fingerprint });
  t.after(() => client.close());
  await assert.rejects(client.call('me', { token: 'a'.repeat(64) }), /Too many requests/);
  assert.equal(connections, 1, 'non-unsupported keepalive error must NOT fall through to a second connectPeer()');
});

// ---------------------------------------------------------------------------
// 2. directory-relay.ts hardening
// ---------------------------------------------------------------------------

test('RelayRendezvous enforces maxHosts, maxHostsPerIp, standbyPerIp, O(1) counts, and splice idle timeout', { timeout: 30000 }, async (t) => {
  const root = await mkdtemp(path.join(SCRATCH, 'hard-rdv-caps-'));
  const [dirId, h1, h2, h3, h4, h5, clientId] = await Promise.all(Array.from({ length: 7 }, () => createIdentity()));
  const service = new AccountService(path.join(root, 'dir'), dirId, {
    rendezvous: {
      maxHosts: 3,
      maxHostsPerIp: 2,
      standbyPerHost: 3,
      standbyPerIp: 2,
      standbyTotal: 10,
      perHost: 2,
      perClient: 2,
      spliceIdleMs: 180,
    },
  });
  await service.listen({ host: '127.0.0.1', port: 0, proxyProtocolFrom: ['127.0.0.1'] });
  const port = service.endpoint.port;
  t.after(async () => { await service.close(); await rm(root, { recursive: true, force: true }); });

  const openProxyTls = async (identity, ip) => {
    const raw = net.connect({ host: '127.0.0.1', port });
    await once(raw, 'connect');
    raw.write(`PROXY TCP4 ${ip} 127.0.0.1 46000 ${port}\r\n`);
    const sock = await connectPeerOver(identity, dirId.fingerprint, raw);
    return sock;
  };

  const hostOpen = async (identity, ip) => {
    const sock = await openProxyTls(identity, ip);
    await writeFrame(sock, { type: 'account', version: 1, op: 'relay-host', payload: {} });
    const reply = await readFrame(sock, 4096, 5000);
    return { sock, reply };
  };

  // maxHostsPerIp = 2
  const r1 = await hostOpen(h1, '203.0.113.1');
  assert.equal(r1.reply.data?.hosting, true);
  const r2 = await hostOpen(h2, '203.0.113.1');
  assert.equal(r2.reply.data?.hosting, true);
  const r3 = await hostOpen(h3, '203.0.113.1');
  assert.equal(r3.reply.type, 'account-error', '3rd host from same IP must be refused by maxHostsPerIp=2');
  r3.sock.destroy();

  // maxHosts = 3
  const r4 = await hostOpen(h4, '203.0.113.2');
  assert.equal(r4.reply.data?.hosting, true);
  const r5 = await hostOpen(h5, '203.0.113.3');
  assert.equal(r5.reply.type, 'account-error', '4th host must be refused by maxHosts=3');
  r5.sock.destroy();

  // standbyPerIp = 2 (across h1 and h2 on IP 203.0.113.1)
  const openStandby = async (identity, ip) => {
    const sock = await openProxyTls(identity, ip);
    await writeFrame(sock, { type: 'account', version: 1, op: 'relay-standby', payload: {} });
    const reply = await readFrame(sock, 4096, 5000);
    return { sock, reply };
  };
  const s1 = await openStandby(h1, '203.0.113.1');
  assert.equal(s1.reply.data?.standby, true);
  const s2 = await openStandby(h2, '203.0.113.1');
  assert.equal(s2.reply.data?.standby, true);
  const s3 = await openStandby(h1, '203.0.113.1');
  assert.equal(s3.reply.type, 'account-error', '3rd standby from same IP must be refused by standbyPerIp=2');
  s3.sock.destroy();

  // Splice via standby s1, leave silent -> must auto-reap via spliceIdleMs (180 ms)!
  const friend = await openProxyTls(clientId, '198.51.100.7');
  await writeFrame(friend, { type: 'account', version: 1, op: 'relay-connect', payload: { fingerprint: h1.fingerprint } });
  const [fReply, hReply] = await Promise.all([readFrame(friend, 4096, 5000), readFrame(s1.sock, 4096, 5000)]);
  assert.equal(fReply.data?.spliced, true);
  assert.equal(hReply.data?.spliced, true);
  assert.equal(service.rendezvous.stats().splices, 1);

  await waitFor(() => service.rendezvous.stats().splices === 0, 2000);
  // Cleanup remaining sockets
  for (const x of [r1.sock, r2.sock, r4.sock, s1.sock, s2.sock, friend]) x.destroy();
  await waitFor(() => service.rendezvous.stats().hosts === 0 && service.rendezvous.stats().standby === 0, 2000);
});

test('directoryRouteFallback marks HOST_OFFLINE as PEER_HOST_OFFLINE (non-retryable) with zero internal retries', { timeout: 20000 }, async (t) => {
  const root = await mkdtemp(path.join(SCRATCH, 'hard-offline-nr-'));
  const [dirId, groupId, memberId] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const service = new AccountService(path.join(root, 'dir'), dirId);
  await service.listen({ host: '127.0.0.1', port: 0 });
  const endpoint = { ...service.endpoint, fingerprint: dirId.fingerprint };
  t.after(async () => { await service.close(); await rm(root, { recursive: true, force: true }); });

  let connectAttempts = 0;
  const origHandle = service.rendezvous.handle.bind(service.rendezvous);
  service.rendezvous.handle = (socket, op, payload, fp, ip) => {
    if (op === 'relay-connect') connectAttempts++;
    return origHandle(socket, op, payload, fp, ip);
  };

  const fallback = directoryRouteFallback(endpoint);
  await assert.rejects(fallback(memberId, groupId.fingerprint), (err) => {
    assert.ok(err instanceof PeerTransportError);
    assert.equal(err.code, 'PEER_HOST_OFFLINE');
    assert.equal(err.message, HOST_OFFLINE_MESSAGE);
    assert.equal(isRetryablePeerError(err), false);
    return true;
  });
  assert.equal(connectAttempts, 1, 'HOST_OFFLINE must NOT be retried internally');
});

test('DirectoryRelayHost.stop() destroys in-flight acceptSession sockets and clears retry timers', { timeout: 20000 }, async (t) => {
  const root = await mkdtemp(path.join(SCRATCH, 'hard-host-stop-'));
  const [dirId, groupId, memberId] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const service = new AccountService(path.join(root, 'dir'), dirId);
  await service.listen({ host: '127.0.0.1', port: 0 });
  const endpoint = { ...service.endpoint, fingerprint: dirId.fingerprint };
  const host = new DirectoryRelayHost(groupId, endpoint, (s) => s.destroy(), { pingMs: 2000 });
  t.after(async () => { await host.stop(); await service.close(); await rm(root, { recursive: true, force: true }); });

  host.start();
  await waitFor(() => host.status().state === 'online');
  // Stall relay-accept at directory so acceptSession sits in flight, then call stop().
  const origHandle = service.rendezvous.handle.bind(service.rendezvous);
  let acceptStarted;
  const acceptSeen = new Promise(r => { acceptStarted = r; });
  service.rendezvous.handle = async (socket, op, payload, fp, ip) => {
    if (op === 'relay-accept') {
      acceptStarted();
      await new Promise(r => setTimeout(r, 15000));
    }
    return origHandle(socket, op, payload, fp, ip);
  };
  const friend = await connectPeerDirect(memberId, endpoint.fingerprint, endpoint.host, endpoint.port);
  t.after(() => friend.destroy());
  await writeFrame(friend, { type: 'account', version: 1, op: 'relay-connect', payload: { fingerprint: groupId.fingerprint } });
  await acceptSeen;
  await host.stop();
  assert.equal(host.status().state, 'off');
});

// ---------------------------------------------------------------------------
// 3. account-integration.ts & account-profile.ts hardening
// ---------------------------------------------------------------------------

test('AccountIntegration caches decrypted session, tolerates inbox clock skew, and caps profileCache with LRU', { timeout: 30000 }, async (t) => {
  const root = await mkdtemp(path.join(SCRATCH, 'hard-int-cache-'));
  const [dirId, aliceId] = await Promise.all([createIdentity(), createIdentity()]);
  const service = new AccountService(path.join(root, 'dir'), dirId);
  await service.listen({ host: '127.0.0.1', port: 0 });
  const endpoint = { ...service.endpoint, fingerprint: dirId.fingerprint };
  t.after(async () => { await service.close(); await rm(root, { recursive: true, force: true }); });

  const vault = makeVault();
  const integration = new AccountIntegration(path.join(root, 'profile'), aliceId, vault, {}, endpoint);
  t.after(() => integration.close());

  await integration.authenticate('register', { username: 'alice', password: 'fixture-strong-password' });
  const afterRegisterDecrypts = vault.decrypts;

  // Multiple RPCs must reuse the cached decrypted session without invoking vault.decrypt again!
  for (let i = 0; i < 6; i++) {
    const st = await integration.status();
    assert.equal(st.signedIn, true);
    await integration.socialFriends();
  }
  assert.equal(vault.decrypts, afterRegisterDecrypts, `expected 0 extra vault.decrypt() calls across 12 RPCs, saw ${vault.decrypts - afterRegisterDecrypts}`);

  // Update profile invalidates cache cleanly and re-decrypts once.
  await integration.updateProfile({ username: 'alice_cached', currentPassword: 'fixture-strong-password' });
  assert.equal((await integration.status()).username, 'alice_cached');
  const afterRenameDecrypts = vault.decrypts;
  await integration.socialFriends();
  assert.equal(vault.decrypts, afterRenameDecrypts, 'cache should stay warm after rename');

  // Clock-skew tolerance in socialInbox(): entry 5s behind local clock must NOT crash the inbox read!
  const origPerform = service.perform.bind(service);
  const reqId = '11111111-2222-3333-4444-555555555555';
  service.perform = async (op, p, ...rest) => {
    if (op === 'friend-inbox') {
      return {
        requests: [{ id: reqId, from: 'bob', expiresAt: Date.now() - 5000 }],
        sent: [],
      };
    }
    return origPerform(op, p, ...rest);
  };
  const inbox = await integration.socialRequests();
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].id, reqId);

  // Way-expired entry (> 24h behind local clock) must still fail closed.
  service.perform = async (op, p, ...rest) => {
    if (op === 'friend-inbox') {
      return {
        requests: [{ id: reqId, from: 'bob', expiresAt: Date.now() - 48 * 3600 * 1000 }],
        sent: [],
      };
    }
    return origPerform(op, p, ...rest);
  };
  await assert.rejects(integration.socialRequests(), /Invalid friendship inbox/);
  service.perform = origPerform;

  // profileCache LRU cap (<= 256 entries)
  for (let batch = 0; batch < 4; batch++) {
    const names = Array.from({ length: 90 }, (_, i) => `u_${batch}_${i}`);
    await integration.profiles(names);
  }
  assert.ok(integration.profileCache.size <= 256, `profileCache should be capped at 256, got ${integration.profileCache.size}`);

  // setProfilePhoto works cleanly for valid PNG and validates dimensions/bytes.
  const img = makePng(64, 64);
  assert.deepEqual(validateProfilePhoto(img), { type: 'png', width: 64, height: 64 });
  const saved = await integration.setProfilePhoto(img.toString('base64'));
  assert.match(saved.profile.photo, /^data:image\/png;base64,/);

  // logout invalidates session cache cleanly
  await integration.logout();
  assert.equal((await integration.status()).signedIn, false);
});

// ---------------------------------------------------------------------------
// 4. peer-transport.ts hardening
// ---------------------------------------------------------------------------

test('readProxyHeader releases maxHandshakes immediately on TCP RST and cleans up clientAddresses on close', { timeout: 20000 }, async (t) => {
  const [serverId, clientId] = await Promise.all([createIdentity(), createIdentity()]);
  const seenAddresses = [];
  const listener = await listenPeer(serverId, [clientId.fingerprint], (socket) => {
    seenAddresses.push(peerClientAddress(socket));
    socket.end();
  }, { proxyProtocolFrom: ['127.0.0.1'], maxHandshakes: 1 });
  t.after(() => listener.close());

  // 1. Send partial PROXY header then immediately RST/destroy: maxHandshakes=1 slot must release immediately (not 5s!).
  const aborted = net.connect(listener.port, listener.host);
  await once(aborted, 'connect');
  aborted.write('PRO');
  await new Promise(r => setTimeout(r, 20));
  aborted.destroy();

  const started = Date.now();
  const s1 = await connectPeer(clientId, serverId.fingerprint, listener.host, listener.port);
  s1.destroy();
  assert.ok(Date.now() - started < 2000, `expected immediate maxHandshakes release on RST, took ${Date.now() - started} ms`);

  // 2. Send full PROXY header with spoofed IP then abort BEFORE TLS handshake -> direct TLS must see 127.0.0.1, never the aborted IP.
  const aborted2 = net.connect(listener.port, listener.host);
  await once(aborted2, 'connect');
  aborted2.write(`PROXY TCP4 203.0.113.99 127.0.0.1 49999 ${listener.port}\r\n`);
  await new Promise(r => setTimeout(r, 30));
  aborted2.destroy();
  await new Promise(r => setTimeout(r, 50));

  const s2 = await connectPeer(clientId, serverId.fingerprint, listener.host, listener.port);
  s2.destroy();
  await waitFor(() => seenAddresses.length >= 2, 2000);
  assert.deepEqual(seenAddresses, ['127.0.0.1', '127.0.0.1']);
});

test('unauthorized peer ignoring FIN after REFUSED is force-destroyed within ~1s', { timeout: 10000 }, async (t) => {
  const [serverId, attackerId] = await Promise.all([createIdentity(), createIdentity()]);
  const listener = await listenPeer(serverId, [], () => {}, {
    authorizeCertificate: async () => false,
  });
  t.after(() => listener.close());

  const sock = tls.connect({
    host: listener.host,
    port: listener.port,
    key: attackerId.keyPem,
    cert: attackerId.certPem,
    rejectUnauthorized: false,
    minVersion: 'TLSv1.2',
  });
  sock.on('error', () => {});
  t.after(() => sock.destroy());
  await once(sock, 'secureConnect');
  // Deliberately pause and never end() to simulate an attacker ignoring FIN after REFUSED.
  sock.pause();
  const started = Date.now();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not force-destroy REFUSED peer')), 3500);
    sock.once('close', () => { clearTimeout(timer); resolve(); });
  });
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 700 && elapsed < 3000, `expected ~1s force-destroy after REFUSED, took ${elapsed} ms`);
});

test('gracefulStream destroys carrier immediately on error and cleans up listeners', { timeout: 10000 }, async () => {
  const [clientId, serverId] = await Promise.all([createIdentity(), createIdentity()]);
  const carrier = new PassThrough();
  // Fail TLS handshake by destroying the outer connectPeerOver via wrong pin or carrier error:
  // Feed garbage TLS bytes to cause an immediate TLS error inside connectPeerOver.
  const started = Date.now();
  const pending = connectPeerOver(clientId, serverId.fingerprint, carrier);
  carrier.write(Buffer.from('NOT_A_TLS_RECORD_AT_ALL_1234567890'));
  await assert.rejects(pending);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1000, `expected immediate carrier destroy on error (no 10s wait), took ${elapsed} ms`);
  assert.equal(carrier.destroyed, true, 'carrier must be destroyed immediately on error');
  await new Promise(r => setImmediate(r));
  assert.equal(carrier.listenerCount('data'), 0, 'carrier data listeners must be cleaned up');
  assert.equal(carrier.listenerCount('end'), 0, 'carrier end listeners must be cleaned up');
});

test('writeBinaryFrame uses zero-copy cork/header+payload/uncork and hoisted TextDecoder recovers after invalid UTF-8', { timeout: 15000 }, async (t) => {
  const [serverId, clientId] = await Promise.all([createIdentity(), createIdentity()]);
  let serverSocket;
  let serverReady;
  const gotServer = new Promise(r => { serverReady = r; });
  const listener = await listenPeer(serverId, [clientId.fingerprint], (s) => {
    serverSocket = s;
    serverReady(s);
  });
  t.after(() => listener.close());

  const clientSocket = await connectPeer(clientId, serverId.fingerprint, listener.host, listener.port);
  await gotServer;
  t.after(() => { clientSocket.destroy(); serverSocket.destroy(); });

  const payload = randomBytes(256 * 1024);
  let corks = 0;
  let uncorks = 0;
  const writtenChunks = [];
  const origCork = clientSocket.cork.bind(clientSocket);
  const origUncork = clientSocket.uncork.bind(clientSocket);
  const origWrite = clientSocket.write.bind(clientSocket);
  clientSocket.cork = () => { corks++; return origCork(); };
  clientSocket.uncork = () => { uncorks++; return origUncork(); };
  clientSocket.write = (chunk, ...args) => { writtenChunks.push(chunk); return origWrite(chunk, ...args); };

  const reading = readBinaryFrame(serverSocket, 1048576, 5000);
  await writeBinaryFrame(clientSocket, payload, 5000);
  const received = await reading;

  assert.equal(Buffer.compare(received, payload), 0, 'binary payload must arrive byte-exact');
  assert.equal(corks, 1, 'writeBinaryFrame must cork the socket');
  assert.equal(uncorks, 1, 'writeBinaryFrame must uncork the socket');
  assert.equal(writtenChunks.length, 2, 'writeBinaryFrame must write 4-byte header + payload separately');
  assert.equal(writtenChunks[0].length, 4);
  assert.equal(writtenChunks[1], payload, 'payload buffer must be written zero-copy without allocating a full copy');

  // Verify PEER_HOST_OFFLINE is non-retryable.
  assert.equal(isRetryablePeerError(new PeerTransportError('PEER_HOST_OFFLINE', HOST_OFFLINE_MESSAGE)), false);
  assert.equal(isRetryablePeerError(new PeerTransportError('PEER_DISCONNECTED', 'drop')), true);

  // Hoisted TextDecoder recovers cleanly after invalid UTF-8 frame.
  const badHeader = Buffer.alloc(4);
  badHeader.writeUInt32BE(1, 0);
  const [sId2, cId2] = await Promise.all([createIdentity(), createIdentity()]);
  const badListener = await listenPeer(sId2, [cId2.fingerprint], (s) => {
    s.end(Buffer.concat([badHeader, Buffer.from([0xff])]));
  });
  t.after(() => badListener.close());
  const badClient = await connectPeer(cId2, sId2.fingerprint, badListener.host, badListener.port);
  await assert.rejects(readFrame(badClient), /UTF-8|decoded|invalid/i);
  badClient.destroy();

  // Subsequent valid multibyte UTF-8 JSON frame still decodes cleanly.
  const validRead = readFrame(serverSocket);
  await writeFrame(clientSocket, { ok: '🌱 SeedHost 世界' });
  assert.deepEqual(await validRead, { ok: '🌱 SeedHost 世界' });
});
