// The user deleted every agent in their playit.gg account. playit then answers this PC's saved key with HTTP 401
// {"status":"error","data":{"type":"auth","message":"InvalidAgentKey"}}; the app called that "playit request failed.
// The result may be uncertain…" and offered only Try again, which kept using the dead key. The answer is now a
// definitive "agent is gone", and "Approve a new playit agent" forgets the dead key, approves a new agent and gives
// the server a new address.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { PerServerPublicAddresses } from '../dist/src/core/public-address.js';
import { playitApi, PlayitApiRefusal } from '../dist/src/core/playit-network.js';

const OLD = { key: 'a'.repeat(64), agent: '11111111-1111-4111-8111-111111111111' };
const NEW = { key: 'b'.repeat(64), agent: '22222222-2222-4222-8222-222222222222' };

test('playit answering 401 InvalidAgentKey is a definitive "this agent is gone"', async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async () => new Response(JSON.stringify({ status: 'error', data: { type: 'auth', message: 'InvalidAgentKey' } }), { status: 401 });
  const error = await playitApi(OLD.key, '/v1/agents/rundata').then(() => null, (failure) => failure);
  assert.ok(error instanceof PlayitApiRefusal, 'a refusal, not an uncertain failure');
  assert.equal(error.code, 'InvalidAgentKey');
  assert.match(error.message, /deleted|no longer/i);
  assert.doesNotMatch(error.message, /uncertain/);
});

test('Approve a new playit agent replaces a deleted agent and gives the server a new address', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'reapprove-agent-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const live = new Set([OLD.key]); // agents playit still knows
  const tunnels = [];
  let approvals = 0, created = 0;
  const deps = {
    vault: { encrypt: (v) => Buffer.from('encrypted:' + v), decrypt: (v) => v.toString().slice(10) }, externalAgent: true, createVisibleMs: 30, pollMs: 5,
    // The first approval is the old agent; approving again (after the user deleted it) gives a new one.
    adoptKey: async () => { approvals++; return approvals === 1 ? OLD.key : NEW.key; },
    claim: async () => { throw new Error('unexpected claim'); }, probe: async () => true,
    api: async (key, route, payload) => {
      if (!live.has(key)) throw new PlayitApiRefusal('playit no longer has this agent', 'InvalidAgentKey');
      const agent = key === OLD.key ? OLD.agent : NEW.agent;
      if (route === '/v1/agents/rundata') return { agent_id: agent };
      if (route === '/v1/tunnels/list') return { tunnels: tunnels.filter((entry) => entry.origin.details.agent_id === agent) };
      if (route === '/tunnels/create') {
        const n = created++;
        tunnels.push({ id: randomUUID(), name: payload.name, tunnel_type: 'minecraft-java', origin: { type: 'agent', details: { agent_id: agent, config_data: { fields: [{ name: 'local_ip', value: payload.origin.data.local_ip }, { name: 'local_port', value: String(payload.origin.data.local_port) }] } } }, connect_addresses: [{ value: { address: `server-${n}.tun.ply.gg` } }] });
        return {};
      }
      throw new Error(route);
    },
  };
  const server = { id: 'world-a', playerPort: 25570, state: 'running' }, servers = [server];
  deps.servers = async () => servers; // as in the app: the library, read when the approval completes
  const manager = new PerServerPublicAddresses(root, deps);
  t.after(() => manager.close());
  const settle = async () => { for (let i = 0; i < 200; i++) { const s = manager.status(server); if (['reachable', 'reserved', 'error'].includes(s.state) && !s.approveUrl) return s; await new Promise((r) => setTimeout(r, 5)); } return manager.status(server); };
  await manager.enable(server, servers);
  const first = await settle();
  assert.equal(first.address, 'server-0.tun.ply.gg');

  // The user deletes every agent on playit.gg (its tunnels go with it).
  live.delete(OLD.key); tunnels.length = 0;
  await manager.refresh(server, true);
  const broken = await settle();
  assert.equal(broken.state, 'error');
  assert.equal(broken.repairAction, 'approve-new-agent', 'the card can offer the one action that helps');

  live.add(NEW.key); // the agent the user approves next
  await manager.reapprove(server, servers);
  await manager.connected();
  const fixed = await settle();
  assert.equal(fixed.address, 'server-1.tun.ply.gg', 'a new address from the new agent');
  const record = JSON.parse(await readFile(path.join(root, 'public-servers', createHash('sha256').update(server.id).digest('hex'), 'public-address', 'playit.json'), 'utf8'));
  assert.equal(record.agentId, NEW.agent);
  const owner = JSON.parse(await readFile(path.join(root, 'public-address', 'playit.json'), 'utf8'));
  assert.equal(owner.agentId, NEW.agent, 'this PC remembers the new agent, not the deleted one');
});

test('Approve a new playit agent changes nothing while playit still has the agent', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'reapprove-agent-alive-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const deps = {
    vault: { encrypt: (v) => Buffer.from('encrypted:' + v), decrypt: (v) => v.toString().slice(10) }, externalAgent: true, createVisibleMs: 30, pollMs: 5,
    adoptKey: async () => OLD.key, claim: async () => { throw new Error('unexpected claim'); }, probe: async () => true,
    api: async (_key, route, payload) => route === '/v1/agents/rundata' ? { agent_id: OLD.agent } : route === '/v1/tunnels/list' ? { tunnels: [] } : (() => { throw new Error('playit is down'); })(),
  };
  const server = { id: 'world-b', playerPort: 25571, state: 'stopped' };
  const manager = new PerServerPublicAddresses(root, deps);
  t.after(() => manager.close());
  await manager.connectAgent(); await manager.connected();
  await assert.rejects(manager.reapprove(server, [server]), /still has this PC’s agent/);
  const owner = JSON.parse(await readFile(path.join(root, 'public-address', 'playit.json'), 'utf8'));
  assert.equal(owner.agentId, OLD.agent);
});

/**
 * A key playit no longer accepts (agent deleted on playit.gg) found when the user turns the address on: the press
 * itself throws the dead key away, opens the approval again and finishes with an address. playit's rundata can still
 * answer for a deleted agent for a while; only the tunnel calls refuse it (as in the user's playit-approval.log).
 */
function staleAccount() {
  const keys = [OLD, NEW, { key: 'd'.repeat(64), agent: '33333333-3333-4333-8333-333333333333' }];
  const dead = new Set(), tunnels = [];
  let approvals = 0, created = 0, opened = 0;
  const deps = {
    vault: { encrypt: (v) => Buffer.from('encrypted:' + v), decrypt: (v) => v.toString().slice(10) }, externalAgent: true, createVisibleMs: 30, pollMs: 5,
    adoptKey: async () => keys[approvals++].key, openBrowser: async () => { opened++; },
    claim: async () => { throw new Error('unexpected claim'); }, probe: async () => true,
    api: async (key, route, payload) => {
      const agent = keys.find((entry) => entry.key === key).agent;
      if (route === '/v1/agents/rundata') return { agent_id: agent }; // stale: still answers for a deleted agent
      if (dead.has(key)) throw new PlayitApiRefusal('playit no longer accepts this PC’s agent (InvalidAgentKey)', 'InvalidAgentKey');
      if (route === '/v1/tunnels/list') return { tunnels: tunnels.filter((entry) => entry.origin.details.agent_id === agent) };
      if (route === '/tunnels/create') {
        const n = created++;
        tunnels.push({ id: randomUUID(), name: payload.name, tunnel_type: 'minecraft-java', origin: { type: 'agent', details: { agent_id: agent, config_data: { fields: [{ name: 'local_ip', value: payload.origin.data.local_ip }, { name: 'local_port', value: String(payload.origin.data.local_port) }] } } }, connect_addresses: [{ value: { address: `server-${n}.tun.ply.gg` } }] });
        return {};
      }
      throw new Error(route);
    },
  };
  return { deps, dead, keys, approvals: () => approvals, opened: () => opened };
}

test('turning the address on with a deleted agent re-approves by itself in the same press and ends with an address', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'self-heal-agent-'));
  const fake = staleAccount();
  const a = { id: 'world-a', playerPort: 25570, state: 'running' }, b = { id: 'world-b', playerPort: 25571, state: 'running' };
  const servers = [a, b];
  const manager = new PerServerPublicAddresses(root, { ...fake.deps, servers: async () => servers });
  t.after(async () => { await manager.close(); await rm(root, { recursive: true, force: true }); });
  const settle = async (server) => { for (let i = 0; i < 400; i++) { await manager.connected(); const s = manager.status(server); if (['reachable', 'reserved', 'error'].includes(s.state) && !s.approveUrl) return s; await new Promise((r) => setTimeout(r, 5)); } return manager.status(server); };
  await manager.enable(a, servers);
  assert.equal((await settle(a)).address, 'server-0.tun.ply.gg');
  fake.dead.add(OLD.key); // the user deletes this PC's agent on playit.gg
  await manager.enable(b, servers, { heal: true }); // one press of "Turn on" for another world
  const healed = await settle(b);
  assert.equal(fake.approvals(), 2, 'exactly one new approval');
  assert.equal(healed.address, 'server-1.tun.ply.gg', healed.detail);
  const owner = JSON.parse(await readFile(path.join(root, 'public-address', 'playit.json'), 'utf8'));
  assert.equal(owner.agentId, NEW.agent, 'the dead key was replaced');
});

test('the self-healing press re-approves at most once: a second dead agent ends with the explicit action, not a loop', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'self-heal-once-'));
  const fake = staleAccount();
  const a = { id: 'world-a', playerPort: 25570, state: 'running' };
  const manager = new PerServerPublicAddresses(root, { ...fake.deps, servers: async () => [a] });
  t.after(async () => { await manager.close(); await rm(root, { recursive: true, force: true }); });
  await manager.connectAgent(); await manager.connected();
  fake.dead.add(OLD.key); fake.dead.add(NEW.key); fake.dead.add(fake.keys[2].key);
  await manager.enable(a, [a], { heal: true });
  let status;
  for (let i = 0; i < 400; i++) { await manager.connected(); status = manager.status(a); if (status.state === 'error' && fake.approvals() >= 2) break; await new Promise((r) => setTimeout(r, 5)); }
  await new Promise((r) => setTimeout(r, 200)); await manager.connected();
  assert.equal(fake.approvals(), 2, 'one automatic re-approval, never more');
  assert.equal(manager.status(a).repairAction, 'approve-new-agent', 'the explicit action is offered');
});
