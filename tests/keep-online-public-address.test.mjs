import test from 'node:test';
import assert from 'node:assert/strict';
import * as publicModule from '../dist/src/core/public-address.js';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';

const KEY = 'c'.repeat(64), AGENT = '239a25b9-9377-4d34-be26-94f11ec1813e';
// A scripted playit API (the same shape public-address-per-server.test.mjs uses); no network.
async function fixture(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'group-gateway-address-')); t.after(() => rm(root, { recursive: true, force: true }));
  const tunnels = [], creates = [];
  const deps = { vault: { encrypt: v => Buffer.from('encrypted:' + v), decrypt: v => v.toString().slice(10) }, externalAgent: true, adoptKey: async () => KEY, createVisibleMs: 30, pollMs: 5,
    claim: async () => { throw Error('unexpected claim'); }, probe: async () => true,
    api: async (key, route, payload) => {
      assert.equal(key, KEY);
      if (route === '/v1/agents/rundata') return { agent_id: AGENT };
      if (route === '/v1/tunnels/list') return { tunnels };
      if (route === '/tunnels/create') {
        creates.push(payload); const n = creates.length - 1;
        tunnels.push({ id: `493875ca-042a-49ea-87ce-0734209d40f${n}`, name: payload.name, tunnel_type: 'minecraft-java', origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: payload.origin.data.local_ip }, { name: 'local_port', value: String(payload.origin.data.local_port) }] } } }, connect_addresses: [{ value: { address: `group-${n}.tun.ply.gg` } }] });
        return {};
      }
      throw Error(route);
    } };
  return { root, deps, creates };
}

// The group's one address is a tunnel on the always-on PC's OWN approved playit agent, pointed at its loopback player
// port: no extra agent (so playit's agent limit is never hit), and it survives restarts and orphan cleanup.
test('the group address is one more tunnel on this PC\'s own agent, kept across restarts and never treated as an orphan', async (t) => {
  const f = await fixture(t);
  let approvals = 0;
  const deps = { ...f.deps, adoptKey: async () => { approvals++; return 'c'.repeat(64); }, servers: async () => [{ id: 'world-a', playerPort: 25565, state: 'stopped' }] };
  let manager = new publicModule.PerServerPublicAddresses(f.root, deps); t.after(() => manager.close());
  const group = 'a'.repeat(64);
  await manager.enableGroupGateway(group, 25599);
  const settle = async () => { for (let i = 0; i < 200; i++) { const s = manager.groupGatewayStatus(group); if (['reachable', 'reserved', 'error'].includes(s.state)) return s; await new Promise(r => setTimeout(r, 5)); } return manager.groupGatewayStatus(group); };
  const first = await settle();
  assert.ok(first.address, JSON.stringify(first));
  assert.deepEqual(f.creates.map(c => c.origin.data.local_port), [25599]);
  assert.equal(approvals, 1, 'the same agent as this PC\'s own worlds');
  // Orphan cleanup at start-up only knows library worlds: the group address is not one of them and stays.
  assert.deepEqual(await manager.releaseOrphans(['world-a']), []);
  await manager.close();
  manager = new publicModule.PerServerPublicAddresses(f.root, deps);
  await manager.enableGroupGateway(group, 25599);
  assert.equal((await settle()).address, first.address, 'same address after a restart');
  assert.equal(f.creates.length, 1, 'no second tunnel');
  // A local world can never take the group address's port.
  await assert.rejects(manager.assertCanStart({ id: 'world-a', playerPort: 25599 }), /reserved/);
});

test('a group gateway tunnel that starts pending (hostname assigned later) recovers to online via refreshGroupGateway', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'group-gateway-pending-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tunnels = [];
  let assigned = false;
  const deps = {
    vault: { encrypt: v => Buffer.from('encrypted:' + v), decrypt: v => v.toString().slice(10) },
    externalAgent: true, adoptKey: async () => KEY, createVisibleMs: 30, pollMs: 5,
    claim: async () => { throw Error('unexpected claim'); }, probe: async () => true,
    api: async (key, route, payload) => {
      assert.equal(key, KEY);
      if (route === '/v1/agents/rundata') return { agent_id: AGENT };
      if (route === '/v1/tunnels/list') {
        return {
          tunnels: tunnels.map(tn => assigned ? { ...tn, connect_addresses: [{ value: { address: 'delayed-group.tun.ply.gg' } }], offline_reasons: [] } : tn),
        };
      }
      if (route === '/tunnels/create') {
        tunnels.push({
          id: '493875ca-042a-49ea-87ce-0734209d40f9',
          name: payload.name,
          tunnel_type: 'minecraft-java',
          origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: payload.origin.data.local_ip }, { name: 'local_port', value: String(payload.origin.data.local_port) }] } } },
          connect_addresses: [],
          offline_reasons: ['agent-not-connected'],
        });
        return {};
      }
      throw Error(route);
    },
  };
  const manager = new publicModule.PerServerPublicAddresses(root, deps);
  t.after(() => manager.close());
  const group = 'b'.repeat(64);
  await manager.enableGroupGateway(group, 25598);
  // Wait for initial enable() background work to settle in 'pending'
  for (let i = 0; i < 100; i++) {
    const s = manager.groupGatewayStatus(group);
    if (s.state === 'pending') break;
    await new Promise(r => setTimeout(r, 10));
  }
  assert.equal(manager.groupGatewayStatus(group).state, 'pending', 'starts pending while playit assigns address');
  // Now playit finishes assigning the address and brings the agent online
  assigned = true;
  assert.equal(typeof manager.refreshGroupGateway, 'function', 'PerServerPublicAddresses must expose refreshGroupGateway');
  const refreshed = await manager.refreshGroupGateway(group, true);
  assert.equal(refreshed.address, 'delayed-group.tun.ply.gg');
  assert.ok(['reachable', 'reserved'].includes(refreshed.state), `expected online state, got ${refreshed.state}`);
});
