import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PublicAddress } from '../dist/src/core/public-address.js';

// Windows refuses to replace a file another process briefly holds open (antivirus, the search indexer, a reader).
// A short hold must not break the public address, and a long one must never stop the person from disconnecting or
// quitting.
const windowsOnly = { skip: process.platform !== 'win32' && 'Windows file-sharing semantics' };
const KEY = 'c'.repeat(64), AGENT = '239a25b9-9377-4d34-be26-94f11ec1813e', TUNNEL = '3fa1a54b-3785-41b3-aef4-333d6b6a4a0e';
const vault = { encrypt: (value) => Buffer.from('encrypted:' + value), decrypt: (value) => value.toString().slice(10) };

async function fixture(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'sh-playit-lock-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  await mkdir(path.join(root, 'public-address'), { recursive: true });
  const saved = { version: 1, enabled: true, agentId: AGENT, encryptedKey: vault.encrypt(KEY).toString('base64'),
    target: { host: '127.0.0.1', port: 25566 }, tunnelName: 'Seed Hosting 6ea608d4-c4b1-44c7-b599-2f6406bd4604', tunnelId: TUNNEL };
  const file = path.join(root, 'public-address', 'playit.json');
  await writeFile(file, JSON.stringify(saved));
  const tunnel = { id: TUNNEL, name: saved.tunnelName, tunnel_type: 'minecraft-java', user_enabled: true, offline_reasons: null,
    origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: '25566' }] } } },
    connect_addresses: [{ type: 'auto', value: { address: 'x.tun.ply.gg' } }] };
  const address = new PublicAddress(root, { vault, externalAgent: true, adoptKey: async () => KEY, claim: async () => { throw new Error('claim'); },
    target: () => ({ host: '127.0.0.1', port: 25566 }), pollMs: 5, createVisibleMs: 100, probe: async () => true,
    api: async (key, route) => {
      if (route === '/v1/agents/rundata') return { agent_id: AGENT };
      if (route === '/v1/tunnels/list') return { tunnels: [tunnel] };
      throw new Error(route);
    } });
  t.after(() => address.close().catch(() => undefined));
  return { address, file };
}

test('a brief file lock while the address starts does not turn it into an error', windowsOnly, async (t) => {
  const { address, file } = await fixture(t);
  const reader = await open(file, 'r');
  setTimeout(() => { void reader.close(); }, 60);
  await address.restore();
  await address.settled();
  assert.notEqual(address.status().state, 'error', address.status().detail);
});

test('after a long file lock broke a save, Disconnect and Quit still work', windowsOnly, async (t) => {
  const { address, file } = await fixture(t);
  const reader = await open(file, 'r');
  await address.restore();
  await address.settled();
  await delay(1500);
  await reader.close();
  assert.equal((await address.disable()).state, 'off');
  await address.close();
});
