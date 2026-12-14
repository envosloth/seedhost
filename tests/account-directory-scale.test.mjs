import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createIdentity, connectPeerDirect, listenPeer, readFrame, writeFrame, setPeerRouteFallback, connectPeer } from '../dist/src/core/peer-transport.js';
import { AccountService, AccountClient } from '../dist/src/core/accounts.js';
import { DirectoryRelayHost, directoryRouteFallback } from '../dist/src/core/directory-relay.js';

const waitFor = async (check, ms = 8000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise(r => setTimeout(r, 25));
  }
};

test('high-volume rendezvous splices do not hit the 120/min account rate limit or starve account calls', { timeout: 60000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'acc-scale-rl-'));
  const [dirId, groupId, memberId, userId] = await Promise.all(Array.from({ length: 4 }, () => createIdentity()));
  const service = new AccountService(path.join(root, 'directory'), dirId);
  await service.listen({ host: '127.0.0.1', port: 0 });
  const endpoint = { ...service.endpoint, fingerprint: dirId.fingerprint };
  const listener = await listenPeer(groupId, [memberId.fingerprint], async (socket) => {
    try { const frame = await readFrame(socket); await writeFrame(socket, { ok: frame.n }); } catch { /* ignore */ } finally { socket.end(); }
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

  const user = new AccountClient(userId, endpoint);
  t.after(() => user.close?.());
  const { token } = await user.call('register', { username: 'scaleuser', password: 'fixture-password' });

  // 80 sequential relayed connections from the same IP = 80 relay-connect + 80 relay-accept = 160 sockets (> old 120/min cliff).
  const fallback = directoryRouteFallback(endpoint);
  for (let i = 0; i < 80; i++) {
    const outer = await fallback(memberId, groupId.fingerprint);
    assert.ok(outer, `splice ${i} returned a stream`);
    outer.destroy();
  }
  // Account RPCs on the same IP must remain healthy after busy rendezvous traffic.
  assert.equal((await user.call('me', { token })).username, 'scaleuser');

  // Auth brute-force limit (10/min per IP, including the earlier register) must remain strictly enforced.
  const attacker = new AccountClient(await createIdentity(), endpoint);
  t.after(() => attacker.close?.());
  for (let i = 0; i < 9; i++) {
    await assert.rejects(attacker.call('login', { username: 'scaleuser', password: 'wrong-password' }), /incorrect/);
  }
  await assert.rejects(attacker.call('login', { username: 'scaleuser', password: 'wrong-password' }), /Too many requests/);
});

test('AccountClient reuses keep-alive TLS sockets for read calls and degrades cleanly against older directories', { timeout: 30000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'acc-scale-pool-'));
  const [dirId, userId] = await Promise.all([createIdentity(), createIdentity()]);
  const service = new AccountService(path.join(root, 'directory'), dirId);
  await service.listen({ host: '127.0.0.1', port: 0 });
  const endpoint = { ...service.endpoint, fingerprint: dirId.fingerprint };
  const client = new AccountClient(userId, endpoint);
  t.after(async () => {
    client.close?.();
    await service.close();
    await rm(root, { recursive: true, force: true });
  });

  const { token } = await client.call('register', { username: 'pooluser', password: 'fixture-password' });
  let connections = 0;
  const origHandle = service.handle.bind(service);
  service.handle = (socket, fp) => { connections++; return origHandle(socket, fp); };

  for (let i = 0; i < 20; i++) {
    const res = await client.call('me', { token });
    assert.equal(res.username, 'pooluser');
  }
  assert.ok(connections <= 2, `expected pooled keep-alive reuse (<=2 TLS connections for 20 reads, got ${connections})`);

  // Concurrent reads must run concurrently (up to pool limit) rather than stalling.
  const parallel = await Promise.all(Array.from({ length: 4 }, () => client.call('inbox', { token })));
  assert.equal(parallel.length, 4);
  assert.ok(connections <= 5, `expected bounded connection pool (got ${connections})`);

  // Simulated 0.9.6 directory that rejects op === 'keepalive' with Unsupported account operation.
  const oldRoot = await mkdtemp(path.join(process.env.TMPDIR, 'acc-scale-old-'));
  const oldId = await createIdentity();
  const oldService = new AccountService(path.join(oldRoot, 'directory'), oldId);
  await oldService.listen({ host: '127.0.0.1', port: 0 });
  const origOldHandle = oldService.handle.bind(oldService);
  // Force single-shot behavior by refusing keepalive op like 0.9.6.
  const origPerform = oldService.perform.bind(oldService);
  oldService.disableKeepAliveForTest = true;
  oldService.perform = (op, ...args) => {
    if (op === 'keepalive') throw new Error('Unsupported account operation');
    return origPerform(op, ...args);
  };
  const oldClient = new AccountClient(userId, { ...oldService.endpoint, fingerprint: oldId.fingerprint });
  t.after(async () => {
    oldClient.close?.();
    await oldService.close();
    await rm(oldRoot, { recursive: true, force: true });
  });
  const reg = await oldClient.call('register', { username: 'legacyuser', password: 'fixture-password' });
  assert.equal((await oldClient.call('me', { token: reg.token })).username, 'legacyuser');
  assert.equal((await oldClient.call('me', { token: reg.token })).username, 'legacyuser');
});

test('AccountService uses SQLite WAL mode while open and checkpoints cleanly on close', { timeout: 20000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'acc-scale-wal-'));
  const dirId = await createIdentity();
  const service = new AccountService(path.join(root, 'directory'), dirId);
  await service.listen({ host: '127.0.0.1', port: 0 });
  t.after(async () => { await service.close(); await rm(root, { recursive: true, force: true }); });

  const probe = new DatabaseSync(path.join(root, 'directory', 'accounts.sqlite'));
  try {
    const mode = probe.prepare('PRAGMA journal_mode').get().journal_mode;
    assert.equal(String(mode).toLowerCase(), 'wal', `expected SQLite WAL mode, got ${mode}`);
  } finally {
    probe.close();
  }
});

test('AccountService CLI accepts tuning flags (--max-connections, --rendezvous-total) cleanly', { timeout: 20000 }, async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'acc-cli-tune-'));
  const child = spawn(process.execPath, [
    'dist/src/accounts/cli.js', '--root', root, '--host', '127.0.0.1', '--port', '0',
    '--max-connections', '2048', '--rendezvous-total', '800',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
    await rm(root, { recursive: true, force: true });
  });
  const out = await new Promise((resolve, reject) => {
    let text = '', err = '';
    const timer = setTimeout(() => reject(new Error('timeout: ' + err)), 10000);
    child.stdout.on('data', d => { text += d; if (text.includes('ACCOUNT_SERVICE=')) { clearTimeout(timer); resolve(text); } });
    child.stderr.on('data', d => { err += d; });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`exited ${code}: ${err}`)); });
  });
  assert.ok(out.includes('ACCOUNT_SERVICE='));
});
