import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { connect as tcpConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { AccountService, AccountClient } from '../dist/src/core/accounts.js';

const scratch = process.env.TMPDIR || process.env.TEMP || path.resolve('.test-data');
async function workspace(t, prefix) {
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(path.join(scratch, prefix));
  // Hooks run in registration order: the service (and its SQLite handle) must close before the folder goes.
  t.after(async () => { await t.service?.close(); await rm(root, { recursive: true, force: true }); });
  return root;
}

/** One raw account request, optionally preceded by a PROXY v1 header, exactly as Tailscale Funnel forwards it. */
async function rawRequest(port, identity, header, op, payload) {
  const raw = tcpConnect({ host: '127.0.0.1', port });
  await new Promise((resolve, reject) => { raw.once('connect', resolve); raw.once('error', reject); });
  if (header) raw.write(header);
  const socket = tlsConnect({ socket: raw, key: identity.keyPem, cert: identity.certPem, rejectUnauthorized: false, minVersion: 'TLSv1.2' });
  socket.on('error', () => {});
  let buffered = Buffer.alloc(0);
  const read = (bytes) => new Promise((resolve, reject) => {
    const check = () => { if (buffered.length >= bytes) { const out = buffered.subarray(0, bytes); buffered = buffered.subarray(bytes); socket.off('data', onData); resolve(out); } };
    const onData = (chunk) => { buffered = Buffer.concat([buffered, chunk]); check(); };
    socket.on('data', onData); socket.once('close', () => reject(new Error('closed'))); check();
  });
  try {
    assert.equal((await read(11)).toString('ascii'), 'SeedHost/1\n');
    const body = Buffer.from(JSON.stringify({ type: 'account', version: 1, op, payload }));
    const packet = Buffer.alloc(4 + body.length); packet.writeUInt32BE(body.length, 0); body.copy(packet, 4);
    socket.write(packet);
    const length = (await read(4)).readUInt32BE(0);
    return JSON.parse((await read(length)).toString('utf8'));
  } finally { socket.destroy(); }
}

test('behind a trusted PROXY forwarder, per-IP limits use the real client address; untrusted headers are not honoured', async (t) => {
  const root = await workspace(t, 'proxy-protocol-');
  const directory = await createIdentity();
  const service = new AccountService(path.join(root, 'directory'), directory);
  await service.listen({ host: '127.0.0.1', proxyProtocolFrom: ['127.0.0.1'] });
  t.service = service;
  const port = service.endpoint.port, device = await createIdentity();
  const attempt = (ip, username = 'nobody') => rawRequest(port, device, `PROXY TCP4 ${ip} 127.0.0.1 40000 ${port}\r\n`, 'login', { username, password: 'wrong-password' });

  // Ten auth attempts per minute per client IP: an attacker at one address cannot lock out everyone else.
  for (let i = 0; i < 10; i++) assert.match((await attempt('203.0.113.7')).message, /incorrect/);
  assert.match((await attempt('203.0.113.7')).message, /Too many requests/);
  assert.match((await attempt('198.51.100.9', 'someone_else')).message, /incorrect/, 'a different real client is not throttled');
  assert.match((await attempt('198.51.100.10')).message, /Too many requests/, 'the targeted account is throttled across source IPs');

  // Direct TLS from the trusted local forwarder without a header still works (local health checks).
  const client = new AccountClient(device, { ...service.endpoint, fingerprint: directory.fingerprint });
  const registered = await client.call('register', { username: 'proxied', password: 'fixture-password' });
  assert.equal(registered.username, 'proxied');

  // Malformed headers are refused rather than guessed.
  await assert.rejects(rawRequest(port, device, 'PROXY TCP4 not-an-ip 127.0.0.1 1 2\r\n', 'me', { token: 'x' }));
});

test('without PROXY support configured, a header is never trusted', async (t) => {
  const root = await workspace(t, 'proxy-off-');
  const directory = await createIdentity();
  const service = new AccountService(path.join(root, 'directory'), directory);
  await service.listen({ host: '127.0.0.1' });
  t.service = service;
  await assert.rejects(rawRequest(service.endpoint.port, await createIdentity(), 'PROXY TCP4 203.0.113.7 127.0.0.1 1 2\r\n', 'me', { token: 'x' }));
});
