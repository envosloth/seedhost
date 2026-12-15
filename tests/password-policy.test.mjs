import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { connect as tcpConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, scrypt, scryptSync } from 'node:crypto';
import { promisify } from 'node:util';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { AccountClient, AccountService, accountPassword, accountSignInPassword } from '../dist/src/core/accounts.js';
import { validateCall } from '../dist/src/core/ipc-policy.js';

const renderer = 'file:///fixture/index.html';
const trusted = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
const password = 'fixture-current-password';
const replacement = 'fixture-replacement-password';
async function directory(t, listen = {}) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'password-policy-'));
  const [server, device] = await Promise.all([createIdentity(), createIdentity()]);
  const service = new AccountService(root, server);
  await service.listen({ host: '127.0.0.1', ...listen });
  t.after(async () => { await service.close(); await rm(root, { recursive: true, force: true }); });
  return { root, service, device, endpoint: { ...service.endpoint, fingerprint: server.fingerprint } };
}

/** One raw account request, optionally preceded by a PROXY v1 header, for per-account limit checks across source IPs. */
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

test('new passwords require 12 characters through the same desktop and service policy', async t => {
  const { device, endpoint } = await directory(t);
  const client = new AccountClient(device, endpoint);
  await assert.rejects(client.call('register', { username: 'alice', password: 'abcd' }), /12–128/);
  const credentials = { username: 'alice', password };
  const registered = await client.call('register', credentials);
  assert.equal(registered.username, 'alice');
  assert.equal((await client.call('login', credentials)).username, 'alice');
  assert.deepEqual(validateCall('accountRegister', credentials, renderer, renderer, trusted), credentials);
  assert.throws(() => validateCall('accountRegister', { username: 'alice', password: 'abcd' }, renderer, renderer, trusted), /12–128/);
  // Existing accounts created under the old 4-character policy can still sign in.
  assert.deepEqual(validateCall('accountLogin', { username: 'alice', password: 'abcd' }, renderer, renderer, trusted), { username: 'alice', password: 'abcd' });
  const html = await readFile(new URL('../apps/desktop/index.html', import.meta.url), 'utf8');
  const newPassword = /<input\b[^>]*id="profile-new-password"[^>]*>/.exec(html)?.[0];
  const confirmPassword = /<input\b[^>]*id="profile-confirm-password"[^>]*>/.exec(html)?.[0];
  assert.match(newPassword, /minlength="12"/);
  assert.match(confirmPassword, /minlength="12"/);
  const input = /<input\b[^>]*id="account-password"[^>]*>/.exec(html)?.[0];
  assert.match(input, /maxlength="128"/);
  const help = /<p\b[^>]*id="account-password-help"[^>]*>([^<]*)<\/p>/.exec(html)?.[1];
  assert.match(help, /12/);
  assert.match(help, /weak/i, 'minimum-length passwords must carry a weakness warning');
});

test('password policy rejects short, overlong and all control-character credentials consistently', async t => {
  const { device, endpoint } = await directory(t);
  for (const invalid of ['abc', 'abcd', 'elevenchars', 'x'.repeat(129), 'a\0bc', 'a\nbc', 'a\tbc', 'a\u007fbcd', 'a\u0085bcdefgh', 1234]) {
    assert.throws(() => accountPassword(invalid), /12–128|control/);
    assert.throws(() => validateCall('accountRegister', { username: 'alice', password: invalid }, renderer, renderer, trusted), /12–128|control/);
  }
  assert.equal(accountPassword('x'.repeat(128)), 'x'.repeat(128));
  assert.equal(accountPassword(' café-password '), ' café-password ', 'do not trim or normalize passwords');
  assert.equal(accountSignInPassword('abcd'), 'abcd', 'existing short passwords may still be presented at login');
  for (const invalid of ['abc', 'x'.repeat(129), 'a\nbc', 1234]) assert.throws(() => accountSignInPassword(invalid), /4–128|control/);
  const client = new AccountClient(device, endpoint);
  await assert.rejects(client.call('register', { username: 'alice', password: 'a\nbcdefghijk' }), /control/);
});

test('the native password form rejects control characters without changing password contents', async () => {
  const html = await readFile(new URL('../apps/desktop/index.html', import.meta.url), 'utf8');
  const input = /<input\b[^>]*id="account-password"[^>]*>/.exec(html)?.[0];
  const pattern = /\bpattern="([^"]*)"/.exec(input)?.[1];
  assert.equal(typeof pattern, 'string', 'HTML needs the same controls rejection as IPC and the service');
  const allowed = new RegExp(`^(?:${pattern})$`, 'v');
  for (const invalid of ['a\tbc', 'a\u007fbc', 'a\u0085bc']) assert.equal(allowed.test(invalid), false);
  for (const valid of ['abcd', ' café-password ', 'x'.repeat(128)]) assert.equal(allowed.test(valid), true);
});

test('new password credentials retain salted scrypt parameters and hashed device-bound sessions', async t => {
  const { root, device, endpoint } = await directory(t);
  const client = new AccountClient(device, endpoint);
  const session = await client.call('register', { username: 'alice', password });
  const db = new DatabaseSync(path.join(root, 'accounts.sqlite'), { readOnly: true });
  try {
    const row = db.prepare('SELECT salt, hash FROM accounts WHERE username=?').get('alice');
    assert.match(row.salt, /^[a-f0-9]{64}$/);
    const expected = await promisify(scrypt)(password, row.salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    assert.equal(row.hash, expected.toString('hex'), 'do not reduce scrypt work or derived-key length');
    const stored = db.prepare('SELECT digest, fingerprint FROM sessions WHERE username=?').get('alice');
    assert.equal(stored.digest, createHash('sha256').update(session.token).digest('hex'));
    assert.notEqual(stored.digest, session.token);
    assert.equal(stored.fingerprint, device.fingerprint);
  } finally { db.close(); }
  const attacker = new AccountClient(await createIdentity(), endpoint);
  await assert.rejects(attacker.call('me', { token: session.token }), /Sign in again/);
  assert.equal((await client.call('me', { token: session.token })).username, 'alice');
  assert.ok(!(await readFile(path.join(root, 'accounts.sqlite'))).includes(Buffer.from(password)));
  assert.equal((await client.call('register', { username: 'longsecret', password: 'x'.repeat(128) })).username, 'longsecret');
});

test('existing accounts with pre-policy short passwords can still sign in, but new passwords must meet the policy', async t => {
  const { root, device, endpoint } = await directory(t);
  const db = new DatabaseSync(path.join(root, 'accounts.sqlite'));
  try {
    const salt = randomBytes(32).toString('hex');
    const hash = scryptSync('abcd', salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
    db.prepare('INSERT INTO accounts VALUES(?,?,?)').run('legacy', salt, hash);
  } finally { db.close(); }
  const client = new AccountClient(device, endpoint);
  const session = await client.call('login', { username: 'legacy', password: 'abcd' });
  assert.equal(session.username, 'legacy');
  await assert.rejects(client.call('update-profile', { token: session.token, username: 'legacy', currentPassword: 'abcd', newPassword: '1234' }), /12–128/);
  assert.deepEqual(await client.call('update-profile', { token: session.token, username: 'legacy', currentPassword: 'abcd', newPassword: replacement }), { username: 'legacy' });
  await assert.rejects(client.call('login', { username: 'legacy', password: 'abcd' }), /incorrect/);
  assert.equal((await client.call('login', { username: 'legacy', password: replacement })).username, 'legacy');
});

test('repeated failed logins for one account are throttled across distinct source IP values', async t => {
  const { service, device } = await directory(t, { proxyProtocolFrom: ['127.0.0.1'] });
  const client = new AccountClient(device, { ...service.endpoint, fingerprint: service.identity.fingerprint });
  await client.call('register', { username: 'alice', password });
  const port = service.endpoint.port;
  const attempt = (ip, username, secret) => rawRequest(port, device, `PROXY TCP4 ${ip} 127.0.0.1 40000 ${port}\r\n`, 'login', { username, password: secret });
  let last;
  for (let i = 0; i < 10; i++) {
    last = await attempt(`203.0.113.${i + 1}`, 'alice', replacement);
    assert.match(last.message, /incorrect/, `attempt ${i + 1} should be evaluated, got ${JSON.stringify(last)}`);
  }
  last = await attempt('198.51.100.77', 'alice', replacement);
  assert.match(last.message, /Too many requests/, 'per-account limit must bind across source IPs');
  last = await attempt('198.51.100.78', 'nobody', replacement);
  assert.match(last.message, /incorrect/, 'a different account is not throttled');
});

test('short passwords do not bypass the ten-authentication-attempt IP limit', async t => {
  const { device, endpoint } = await directory(t);
  const client = new AccountClient(device, endpoint);
  await client.call('register', { username: 'alice', password });
  for (let i = 0; i < 9; i++) {
    await assert.rejects(client.call('login', { username: 'alice', password: replacement }), /Username or password is incorrect/);
  }
  await assert.rejects(client.call('login', { username: 'alice', password }), /Too many requests/);
});

test('account request abuse limiting still caps a bound session at 120 requests per IP per minute', async t => {
  const { device, endpoint } = await directory(t);
  const client = new AccountClient(device, endpoint);
  const session = await client.call('register', { username: 'alice', password });
  for (let i = 0; i < 119; i++) assert.equal((await client.call('me', { token: session.token })).username, 'alice');
  // The 121st request in the minute is refused; a tear-down may surface as a reset instead of the message.
  for (let attempt = 0; attempt < 3; attempt++) {
    await assert.rejects(client.call('me', { token: session.token }), /Too many requests|reset|closed|disconnect|timed out/i);
  }
});
