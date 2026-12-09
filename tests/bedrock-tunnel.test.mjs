import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { ensureBedrockTunnel, removeBedrockTunnels, bedrockEndpoint } from '../dist/src/core/bedrock-tunnel.js';
import { PerServerPublicAddresses } from '../dist/src/core/public-address.js';

// A fake playit API (an in-memory tunnel list). Nothing here talks to playit.gg or uses a real agent key.
const KEY = 'c'.repeat(64), AGENT = '239a25b9-9377-4d34-be26-94f11ec1813e', OTHER_AGENT = '339a25b9-9377-4d34-be26-94f11ec1813e';
const JAVA = { id: '493875ca-042a-49ea-87ce-0734209d40f8', name: 'Seed Hosting java', tunnel_type: 'minecraft-java', origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: '25600' }] } } }, connect_addresses: [{ type: 'auto', value: { address: 'java-world.joinmc.link' } }] };

function fakePlayit({ existing = [JAVA] } = {}) {
  const state = { tunnels: existing.map((tunnel) => structuredClone(tunnel)), creates: [], updates: [], deletes: [], routes: [], next: 0 };
  state.api = async (key, route, payload) => {
    assert.equal(key, KEY);
    state.routes.push(route);
    if (route === '/v1/agents/rundata') return { agent_id: AGENT };
    if (route === '/v1/tunnels/list') return { tunnels: structuredClone(state.tunnels) };
    if (route === '/tunnels/create') {
      state.creates.push(payload);
      const id = `a${String(++state.next).padStart(7, '0')}-042a-49ea-87ce-0734209d40f8`;
      state.tunnels.push({ id, name: payload.name, tunnel_type: payload.tunnel_type, port_type: payload.port_type, user_enabled: true,
        origin: { type: 'agent', details: { agent_id: payload.origin.data.agent_id, config_data: { fields: [{ name: 'local_ip', value: payload.origin.data.local_ip }, { name: 'local_port', value: String(payload.origin.data.local_port) }] } } },
        connect_addresses: [{ type: 'auto', value: { address: `bedrock-${state.next}.gl.at.ply.gg`, default_port: 40000 + state.next } }, { type: 'addr4', value: { address: `147.185.221.${state.next}:${40000 + state.next}` } }] });
      return { id };
    }
    if (route === '/tunnels/update') {
      state.updates.push(payload);
      const tunnel = state.tunnels.find((entry) => entry.id === payload.tunnel_id);
      tunnel.origin.details.config_data.fields = [{ name: 'local_ip', value: payload.local_ip }, { name: 'local_port', value: String(payload.local_port) }];
      return {};
    }
    if (route === '/tunnels/delete') { state.deletes.push(payload.tunnel_id); state.tunnels = state.tunnels.filter((entry) => entry.id !== payload.tunnel_id); return {}; }
    throw new Error('unexpected playit route ' + route);
  };
  return state;
}

test('a Bedrock UDP tunnel is created next to the Java tunnel, reused, and re-pointed when the local port changes', async () => {
  const playit = fakePlayit();
  const first = await ensureBedrockTunnel(playit.api, KEY, { agentId: AGENT, name: 'Seed Hosting Bedrock world-a', localPort: 19132, pollMs: 1, createVisibleMs: 200 });
  assert.equal(playit.creates.length, 1);
  assert.deepEqual(playit.creates[0], { name: 'Seed Hosting Bedrock world-a', tunnel_type: 'minecraft-bedrock', port_type: 'udp', port_count: 1,
    origin: { type: 'agent', data: { agent_id: AGENT, local_ip: '127.0.0.1', local_port: 19132 } }, enabled: true,
    alloc: { type: 'region', details: { region: 'global' } }, firewall_id: null, proxy_protocol: null });
  assert.deepEqual(first.endpoint, { address: 'bedrock-1.gl.at.ply.gg', port: 40001 }, 'Bedrock needs the address and the port');
  assert.ok(playit.tunnels.some((tunnel) => tunnel.id === JAVA.id), 'the Java tunnel is untouched');

  const again = await ensureBedrockTunnel(playit.api, KEY, { agentId: AGENT, name: 'Seed Hosting Bedrock world-a', localPort: 19132, pollMs: 1 });
  assert.equal(playit.creates.length, 1, 'never a second tunnel');
  assert.equal(again.tunnelId, first.tunnelId);

  const moved = await ensureBedrockTunnel(playit.api, KEY, { agentId: AGENT, name: 'Seed Hosting Bedrock world-a', localPort: 19133, pollMs: 1 });
  assert.equal(playit.creates.length, 1);
  assert.deepEqual(playit.updates, [{ tunnel_id: first.tunnelId, local_ip: '127.0.0.1', local_port: 19133, agent_id: AGENT, enabled: true }]);
  assert.deepEqual(moved.endpoint, first.endpoint, 'same tunnel, same Bedrock address and port');
});

test('removing the Bedrock tunnel deletes only that UDP tunnel of this agent', async () => {
  const foreign = { ...structuredClone(JAVA), id: '593875ca-042a-49ea-87ce-0734209d40f8', name: 'Seed Hosting Bedrock world-a', tunnel_type: 'minecraft-bedrock' };
  foreign.origin.details.agent_id = OTHER_AGENT;
  const playit = fakePlayit({ existing: [JAVA, foreign] });
  await ensureBedrockTunnel(playit.api, KEY, { agentId: AGENT, name: 'Seed Hosting Bedrock world-a', localPort: 19132, pollMs: 1, createVisibleMs: 200 });
  assert.equal(await removeBedrockTunnels(playit.api, KEY, { agentId: AGENT, name: 'Seed Hosting Bedrock world-a', pollMs: 1 }), 1);
  assert.deepEqual(playit.tunnels.map((tunnel) => tunnel.id).sort(), [JAVA.id, foreign.id].sort());
  assert.equal(await removeBedrockTunnels(playit.api, KEY, { agentId: AGENT, name: 'Seed Hosting Bedrock world-a', pollMs: 1 }), 0, 'nothing left to remove');
});

test('Bedrock endpoints are read from playit\'s connect addresses; a name without a port is not enough', () => {
  assert.deepEqual(bedrockEndpoint({ connect_addresses: [{ type: 'auto', value: { address: 'x.gl.at.ply.gg', default_port: 41234 } }] }), { address: 'x.gl.at.ply.gg', port: 41234 });
  assert.deepEqual(bedrockEndpoint({ connect_addresses: [{ type: 'domain', value: { address: 'x.gl.at.ply.gg:41234' } }] }), { address: 'x.gl.at.ply.gg', port: 41234 });
  assert.deepEqual(bedrockEndpoint({ connect_addresses: [{ type: 'addr4', value: { address: '147.185.221.9:41234' } }] }), { address: '147.185.221.9', port: 41234 });
  assert.equal(bedrockEndpoint({ connect_addresses: [{ type: 'domain', value: { address: 'x.gl.at.ply.gg' } }] }), null);
  assert.equal(bedrockEndpoint({ connect_addresses: [{ type: 'auto', value: { address: 'evil.example.com', default_port: 41234 } }] }), null);
  assert.equal(bedrockEndpoint({ connect_addresses: [{ type: 'addr4', value: { address: '10.0.0.1:41234' } }] }), null, 'private addresses are never shown as public');
});

test('the real playit client allows re-pointing a tunnel (/tunnels/update); other routes stay refused', async () => {
  const { playitApi } = await import('../dist/src/core/playit-network.js');
  const original = globalThis.fetch, seen = [];
  try {
    globalThis.fetch = async (url, init) => { seen.push([String(url), JSON.parse(init.body)]); return new Response(JSON.stringify({ status: 'success', data: {} }), { status: 200 }); };
    await playitApi(KEY, '/tunnels/update', { tunnel_id: JAVA.id, local_ip: '127.0.0.1', local_port: 19133, agent_id: AGENT, enabled: true });
    assert.deepEqual(seen, [['https://api.playit.gg/tunnels/update', { tunnel_id: JAVA.id, local_ip: '127.0.0.1', local_port: 19133, agent_id: AGENT, enabled: true }]]);
    await assert.rejects(playitApi(KEY, '/account/delete', {}), /Invalid playit route/);
  } finally { globalThis.fetch = original; }
});

test('per-server: the approved playit agent carries a Bedrock tunnel for a server, and turning Bedrock off deletes it', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'bedrock-public-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const playit = fakePlayit();
  const deps = { vault: { encrypt: (v) => Buffer.from('encrypted:' + v), decrypt: (v) => v.toString().slice(10) }, externalAgent: true, adoptKey: async () => KEY,
    createVisibleMs: 200, pollMs: 1, claim: async () => { throw new Error('unexpected claim'); }, probe: async () => true, api: playit.api };
  const manager = new PerServerPublicAddresses(root, deps);
  t.after(() => manager.close());
  const server = { id: 'world-a', playerPort: 25600, state: 'running' };
  assert.equal(manager.bedrockStatus(server.id).state, 'off');
  await manager.connectAgent(); await manager.connected();

  const on = await manager.enableBedrock(server, 19132);
  assert.equal(on.state, 'ready');
  assert.equal(on.address, 'bedrock-1.gl.at.ply.gg');
  assert.equal(on.port, 40001);
  assert.equal(playit.creates.filter((c) => c.tunnel_type === 'minecraft-bedrock').length, 1);
  assert.equal(playit.creates[0].origin.data.local_port, 19132);
  // A restart remembers it: the next start reuses the same tunnel instead of creating another.
  await manager.close();
  const reopened = new PerServerPublicAddresses(root, deps);
  t.after(() => reopened.close());
  await reopened.connectAgent(); await reopened.connected();
  assert.equal((await reopened.enableBedrock(server, 19132)).address, 'bedrock-1.gl.at.ply.gg');
  assert.equal(playit.creates.length, 1);

  const off = await reopened.disableBedrock(server.id);
  assert.equal(off.state, 'off');
  assert.deepEqual(playit.tunnels.map((tunnel) => tunnel.tunnel_type), ['minecraft-java'], 'only the Bedrock tunnel was deleted');
  // Deleting the server also removes a Bedrock tunnel it still had.
  await reopened.enableBedrock(server, 19132);
  assert.equal(playit.tunnels.filter((tunnel) => tunnel.tunnel_type === 'minecraft-bedrock').length, 1);
  await reopened.release(server.id);
  assert.equal(playit.tunnels.filter((tunnel) => tunnel.tunnel_type === 'minecraft-bedrock').length, 0);
});

test('per-server: a group world with a shared address never gets a Bedrock tunnel of its own (the group agent carries it)', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'bedrock-public-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const playit = fakePlayit();
  const manager = new PerServerPublicAddresses(root, { vault: { encrypt: (v) => Buffer.from('encrypted:' + v), decrypt: (v) => v.toString().slice(10) }, externalAgent: true, adoptKey: async () => KEY, pollMs: 1, claim: async () => { throw new Error('x'); }, probe: async () => true, api: playit.api });
  t.after(() => manager.close());
  await assert.rejects(manager.enableBedrock({ id: 'g', playerPort: 25600, state: 'running', group: { fingerprint: 'f'.repeat(64) }, sharedGroupAddress: true }, 19132), /group/);
  assert.equal(playit.creates.length, 0);
});

test('per-server: when a group gets its shared address, this PC’s own Bedrock tunnel for that world is removed too', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'bedrock-public-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const playit = fakePlayit();
  const manager = new PerServerPublicAddresses(root, { vault: { encrypt: (v) => Buffer.from('encrypted:' + v), decrypt: (v) => v.toString().slice(10) }, externalAgent: true, adoptKey: async () => KEY,
    createVisibleMs: 200, pollMs: 1, claim: async () => { throw new Error('x'); }, probe: async () => true, api: playit.api });
  t.after(() => manager.close());
  await manager.connectAgent(); await manager.connected();
  const world = { id: 'g', playerPort: 25600, state: 'running', group: { fingerprint: 'f'.repeat(64) }, sharedGroupAddress: false };
  // Before the group had its shared address (an upgraded v0.7.2 group world), this PC carried its Bedrock tunnel.
  assert.equal((await manager.enableBedrock(world, 19132)).state, 'ready');
  assert.equal(playit.tunnels.filter((tunnel) => tunnel.tunnel_type === 'minecraft-bedrock').length, 1);
  // The owner set up the group's address: the group's own agent carries Bedrock from now on, so this PC's goes.
  await manager.enable({ ...world, sharedGroupAddress: true }, [{ ...world, sharedGroupAddress: true }]);
  assert.equal(playit.tunnels.filter((tunnel) => tunnel.tunnel_type === 'minecraft-bedrock').length, 0, 'no second Bedrock address for the world');
  assert.equal(manager.bedrockStatus(world.id).state, 'off');
});

test('per-server: a server whose Bedrock tunnel could not be deleted is not reported released, and is retried later', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'bedrock-public-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const playit = fakePlayit();
  let refuse = false;
  const api = async (key, route, payload) => { if (refuse && route === '/tunnels/delete') throw new Error('playit is unreachable'); return playit.api(key, route, payload); };
  const manager = new PerServerPublicAddresses(root, { vault: { encrypt: (v) => Buffer.from('encrypted:' + v), decrypt: (v) => v.toString().slice(10) }, externalAgent: true, adoptKey: async () => KEY,
    createVisibleMs: 200, pollMs: 1, claim: async () => { throw new Error('x'); }, probe: async () => true, api });
  t.after(() => manager.close());
  await manager.connectAgent(); await manager.connected();
  await manager.enableBedrock({ id: 'gone', playerPort: 25601, state: 'running' }, 19132);
  refuse = true;
  const result = await manager.release('gone');
  assert.equal(result.released, false, 'the user is not told the address was removed');
  assert.equal(playit.tunnels.filter((tunnel) => tunnel.tunnel_type === 'minecraft-bedrock').length, 1);
  refuse = false;
  // Next launch: leftovers of deleted servers are cleaned up, the Bedrock tunnel included.
  const results = await manager.releaseOrphans([]);
  assert.deepEqual(results.map((entry) => [entry.serverId, entry.released]), [['gone', true]]);
  assert.equal(playit.tunnels.filter((tunnel) => tunnel.tunnel_type === 'minecraft-bedrock').length, 0);
});
