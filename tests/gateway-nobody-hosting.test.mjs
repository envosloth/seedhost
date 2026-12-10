import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { RelayNode } from '../dist/src/core/relay.js';

// With "Keep this group online" on, the group's address always answers: when nobody hosts, the always-on PC itself
// tells players so in the server list and when they try to join, instead of a silent timeout.
// Raw Minecraft handshake/status/login bytes only (no real Minecraft client or server).
const varint = (value) => { const out = []; do { let byte = value & 0x7f; value >>>= 7; if (value) byte |= 0x80; out.push(byte); } while (value); return Buffer.from(out); };
const str = (text) => { const data = Buffer.from(text, 'utf8'); return Buffer.concat([varint(data.length), data]); };
const packet = (id, ...parts) => { const body = Buffer.concat([varint(id), ...parts]); return Buffer.concat([varint(body.length), body]); };
const handshake = (next) => packet(0, varint(770), str('friends.example'), Buffer.from([0x63, 0xdd]), varint(next));
function readVarint(buffer, offset) { let value = 0, shift = 0, byte; do { byte = buffer[offset++]; value |= (byte & 0x7f) << shift; shift += 7; } while (byte & 0x80); return [value, offset]; }
async function exchange(port, bytes) {
  const socket = net.connect(port, '127.0.0.1');
  const chunks = [];
  socket.on('data', (chunk) => chunks.push(chunk));
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  socket.write(bytes);
  await new Promise((resolve) => { socket.once('close', resolve); setTimeout(() => { socket.destroy(); resolve(); }, 3000); });
  const data = Buffer.concat(chunks);
  if (!data.length) return null;
  let [length, at] = readVarint(data, 0); const end = at + length;
  let id; [id, at] = readVarint(data, at);
  let size; [size, at] = readVarint(data, at);
  return { id, text: data.subarray(at, Math.min(at + size, end)).toString('utf8') };
}

async function gateway(t, mode) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'gateway-idle-'));
  const relay = new RelayNode(root, await createIdentity(), { log() {}, name: 'Friends' });
  const owner = await createIdentity();
  await relay.open(); await relay.listen();
  await relay.trust('Angel', owner.fingerprint); await relay.setOwner(owner.fingerprint);
  if (mode) await relay.setAlwaysOn(owner.fingerprint, mode);
  await relay.listenGame();
  t.after(async () => { await relay.close(); await rm(root, { recursive: true, force: true }); });
  return relay.gameEndpoint.port;
}

test('nobody hosting: the server list says so, and joining explains what to do', async (t) => {
  const port = await gateway(t, 'address');
  const status = await exchange(port, Buffer.concat([handshake(1), packet(0)]));
  assert.equal(status.id, 0);
  const json = JSON.parse(status.text);
  assert.match(JSON.stringify(json.description), /Nobody is hosting/);
  assert.equal(json.players.online, 0);
  const login = await exchange(port, Buffer.concat([handshake(2), packet(0, str('Steve'), Buffer.alloc(16))]));
  assert.equal(login.id, 0, 'login disconnect');
  assert.match(login.text, /Nobody is hosting right now\. Ask someone in the group to press Start/);
});

test('in "Address + server" the always-on PC says the world is starting on it', async (t) => {
  const port = await gateway(t, 'server');
  const login = await exchange(port, Buffer.concat([handshake(2), packet(0, str('Steve'), Buffer.alloc(16))]));
  assert.match(login.text, /starting on the always-on PC/);
});

test('garbage is still just disconnected', async (t) => {
  const port = await gateway(t, 'address');
  assert.equal(await exchange(port, Buffer.from('GET / HTTP/1.1\r\n\r\n')), null);
});
