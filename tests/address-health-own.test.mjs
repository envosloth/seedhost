// This PC's own addresses: SeedHost watches them (one tunnel-list call per agent), a deleted tunnel or agent is
// replaced by one press ("Set up a new address"), and once a world uses its group's one address the world's old
// address can be removed (its tunnel, plus this PC's agent only when no other world here uses it).
// Fake playit API only: nothing here reaches playit.gg or touches a real playit account.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, access } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { PerServerPublicAddresses } from '../dist/src/core/public-address.js';
import { AddressHealthMonitor, OldAddressChoices } from '../dist/src/core/address-health.js';
import { PlayitApiRefusal } from '../dist/src/core/playit-network.js';

const OLD = { key: 'a'.repeat(64), agent: '11111111-1111-4111-8111-111111111111' };
const NEW = { key: 'b'.repeat(64), agent: '22222222-2222-4222-8222-222222222222' };
const recordFile = (root, id) => path.join(root, 'public-servers', createHash('sha256').update(id).digest('hex'), 'public-address', 'playit.json');
const exists = (file) => access(file).then(() => true, () => false);

async function harness(t, servers) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'address-health-own-'));
  const playit = { live: new Set([OLD.key]), tunnels: [], created: 0, approvals: 0, deletes: [], lists: 0, offline: false };
  const deps = {
    vault: { encrypt: (v) => Buffer.from('encrypted:' + v), decrypt: (v) => v.toString().slice(10) }, externalAgent: true, createVisibleMs: 30, pollMs: 5,
    adoptKey: async () => { playit.approvals++; return playit.approvals === 1 ? OLD.key : NEW.key; },
    claim: async () => { throw new Error('unexpected claim'); }, probe: async () => true,
    api: async (key, route, payload) => {
      if (playit.offline) throw new Error('playit request failed. The result may be uncertain');
      if (!playit.live.has(key)) throw new PlayitApiRefusal('playit no longer has this agent', 'InvalidAgentKey');
      const agent = key === OLD.key ? OLD.agent : NEW.agent;
      if (route === '/v1/agents/rundata') return { agent_id: agent };
      if (route === '/v1/tunnels/list') { playit.lists++; return { tunnels: playit.tunnels.filter((entry) => entry.origin.details.agent_id === agent) }; }
      if (route === '/tunnels/create') {
        const n = playit.created++;
        playit.tunnels.push({ id: randomUUID(), name: payload.name, tunnel_type: 'minecraft-java', origin: { type: 'agent', details: { agent_id: agent, config_data: { fields: [{ name: 'local_ip', value: payload.origin.data.local_ip }, { name: 'local_port', value: String(payload.origin.data.local_port) }] } } }, connect_addresses: [{ value: { address: `world-${n}.tun.ply.gg` } }] });
        return {};
      }
      if (route === '/tunnels/delete') {
        playit.deletes.push(payload.tunnel_id);
        const index = playit.tunnels.findIndex((entry) => entry.id === payload.tunnel_id);
        if (index < 0) throw new PlayitApiRefusal('missing', 'TunnelNotFound');
        playit.tunnels.splice(index, 1); return null;
      }
      throw new Error(route);
    },
  };
  deps.servers = async () => servers;
  const manager = new PerServerPublicAddresses(root, deps);
  t.after(async () => { await manager.close(); await rm(root, { recursive: true, force: true }); });
  const settle = async (server) => { for (let i = 0; i < 300; i++) { const s = manager.status(server); if (['reachable', 'reserved', 'error'].includes(s.state) && !s.approveUrl) return s; await new Promise((r) => setTimeout(r, 5)); } return manager.status(server); };
  return { root, playit, manager, settle };
}

test('this PC’s addresses are health targets: one per world with an address of its own, none for a group-address world', async (t) => {
  const alpha = { id: 'alpha', playerPort: 25570, state: 'running' }, bravo = { id: 'bravo', playerPort: 25571, state: 'offline' };
  const servers = [alpha, bravo];
  const { manager, playit, settle } = await harness(t, servers);
  await manager.enable(alpha, servers); await settle(alpha);
  await manager.enable(bravo, servers); await settle(bravo);
  const targets = await manager.healthTargets(servers);
  assert.deepEqual(targets.map((target) => target.id).sort(), ['own:alpha', 'own:bravo']);
  playit.lists = 0;
  const verdicts = await Promise.all(targets.map((target) => target.check()));
  assert.deepEqual(verdicts, [{ state: 'ok' }, { state: 'ok' }]);
  assert.equal(playit.lists, 1, 'one tunnel-list call for the PC’s one agent, however many worlds');
  // A group world using the group's one address is not this PC's address to watch.
  const grouped = [{ ...alpha, group: {}, sharedGroupAddress: true }, bravo];
  assert.deepEqual((await manager.healthTargets(grouped)).map((target) => target.id), ['own:bravo']);
});

test('a world’s tunnel deleted on playit.gg is confirmed by a second check, and one press gives it a new address from the same agent', async (t) => {
  const alpha = { id: 'alpha', playerPort: 25570, state: 'running' };
  const servers = [alpha];
  const { root, manager, playit, settle } = await harness(t, servers);
  await manager.enable(alpha, servers);
  assert.equal((await settle(alpha)).address, 'world-0.tun.ply.gg');
  let now = 0;
  const monitor = new AddressHealthMonitor({ targets: () => manager.healthTargets(servers), timers: false, now: () => now, confirmMs: 10, intervalMs: 100 });
  playit.tunnels.length = 0; // the user deleted the tunnel on playit.gg
  await monitor.tick();
  assert.equal(monitor.isDeleted('own:alpha'), false, 'not after one look');
  now += 10; await monitor.tick();
  assert.deepEqual(monitor.deleted(), [{ id: 'own:alpha', what: 'tunnel' }]);
  const before = JSON.parse(await readFile(recordFile(root, 'alpha'), 'utf8'));
  await manager.replaceDeleted(alpha, servers);
  const fixed = await settle(alpha);
  assert.equal(fixed.address, 'world-1.tun.ply.gg', 'a new address');
  assert.equal(playit.approvals, 1, 'no new approval: this PC’s agent still works');
  const after = JSON.parse(await readFile(recordFile(root, 'alpha'), 'utf8'));
  assert.notEqual(after.tunnelId, before.tunnelId, 'the dead tunnel’s record was replaced');
  assert.equal(after.agentId, OLD.agent);
  monitor.forget('own:alpha'); now += 100; await monitor.tick(); now += 10; await monitor.tick();
  assert.equal(monitor.isDeleted('own:alpha'), false);
});

test('this PC’s agent deleted on playit.gg: one press forgets the dead key and approves a new agent', async (t) => {
  const alpha = { id: 'alpha', playerPort: 25570, state: 'running' };
  const servers = [alpha];
  const { root, manager, playit, settle } = await harness(t, servers);
  await manager.enable(alpha, servers); await settle(alpha);
  const [target] = await manager.healthTargets(servers);
  playit.live.delete(OLD.key); playit.tunnels.length = 0;
  assert.deepEqual(await target.check(), { state: 'missing', what: 'agent' });
  playit.live.add(NEW.key);
  await manager.replaceDeleted(alpha, servers);
  await manager.connected();
  const fixed = await settle(alpha);
  assert.equal(fixed.address, 'world-1.tun.ply.gg');
  assert.equal(playit.approvals, 2, 'one new approval');
  assert.equal(JSON.parse(await readFile(recordFile(root, 'alpha'), 'utf8')).agentId, NEW.agent);
  assert.equal(JSON.parse(await readFile(path.join(root, 'public-address', 'playit.json'), 'utf8')).agentId, NEW.agent, 'the dead key is gone');
});

test('Set up a new address changes nothing while playit still has the address, or can’t be reached', async (t) => {
  const alpha = { id: 'alpha', playerPort: 25570, state: 'running' };
  const servers = [alpha];
  const { root, manager, playit, settle } = await harness(t, servers);
  await manager.enable(alpha, servers); await settle(alpha);
  const saved = await readFile(recordFile(root, 'alpha'), 'utf8');
  await assert.rejects(manager.replaceDeleted(alpha, servers), /still has this world’s address/);
  playit.offline = true;
  await assert.rejects(manager.replaceDeleted(alpha, servers), /uncertain|reach/);
  assert.equal(await readFile(recordFile(root, 'alpha'), 'utf8'), saved, 'nothing forgotten on a guess');
  assert.equal(playit.created, 1);
});

test('a group-address world’s old address is found (with its name), and removing it keeps this PC’s agent while another world uses it', async (t) => {
  const alpha = { id: 'alpha', playerPort: 25570, state: 'offline' }, bravo = { id: 'bravo', playerPort: 25571, state: 'offline' };
  let servers = [alpha, bravo];
  const { root, manager, playit, settle } = await harness(t, servers);
  await manager.enable(alpha, servers); await settle(alpha);
  await manager.enable(bravo, servers); await settle(bravo);
  assert.equal(await manager.leftoverAddress(alpha), null, 'a world still using its own address has no leftover');
  // The group's address now works: alpha switches to it (its own tunnel is stopped but still on playit).
  const grouped = { ...alpha, group: {}, sharedGroupAddress: true };
  servers = [grouped, bravo];
  await manager.enable(grouped, servers);
  const leftover = await manager.leftoverAddress(grouped);
  assert.equal(leftover.address, 'world-0.tun.ply.gg');
  const released = await manager.release('alpha');
  assert.equal(released.released, true);
  assert.equal(playit.tunnels.some((entry) => entry.connect_addresses[0].value.address === 'world-0.tun.ply.gg'), false, 'the old tunnel is gone from playit');
  assert.equal(await manager.leftoverAddress(grouped), null);
  const retired = await manager.retireAgentIfUnused(servers.filter((entry) => !entry.sharedGroupAddress).map((entry) => entry.id));
  assert.equal(retired.retired, false, 'bravo still uses this PC’s agent');
  assert.equal(await exists(path.join(root, 'public-address', 'playit.json')), true);
  assert.equal(playit.tunnels.length, 1, 'bravo’s address is untouched');
});

test('removing the last old address also retires this PC’s agent (no other world here uses it)', async (t) => {
  const alpha = { id: 'alpha', playerPort: 25570, state: 'offline' };
  let servers = [alpha];
  const { root, manager, settle } = await harness(t, servers);
  await manager.enable(alpha, servers); await settle(alpha);
  const grouped = { ...alpha, group: {}, sharedGroupAddress: true };
  servers = [grouped];
  await manager.enable(grouped, servers);
  assert.equal((await manager.release('alpha')).released, true);
  const retired = await manager.retireAgentIfUnused(servers.filter((entry) => !entry.sharedGroupAddress).map((entry) => entry.id));
  assert.equal(retired.retired, true);
  assert.equal(await exists(path.join(root, 'public-address', 'playit.json')), false, 'its key is forgotten here');
});

test('playit unreachable while removing the old address: it stays listed and is remembered for a retry', async (t) => {
  const alpha = { id: 'alpha', playerPort: 25570, state: 'offline' };
  let servers = [alpha];
  const { root, manager, playit, settle } = await harness(t, servers);
  await manager.enable(alpha, servers); await settle(alpha);
  servers = [{ ...alpha, group: {}, sharedGroupAddress: true }];
  await manager.enable(servers[0], servers);
  const choices = new OldAddressChoices(root);
  await choices.removing('alpha');
  playit.offline = true;
  await assert.rejects(manager.release('alpha'));
  assert.ok(await manager.leftoverAddress(servers[0]), 'still there to retry');
  assert.deepEqual((await choices.read()).removing, ['alpha'], 'the retry survives a restart');
  playit.offline = false;
  assert.equal((await manager.release('alpha')).released, true);
  await choices.done('alpha');
  assert.deepEqual(await choices.read(), { version: 1, kept: [], removing: [] });
});

test('Keep is remembered per world, so the offer is asked once', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'address-choices-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const choices = new OldAddressChoices(root);
  assert.deepEqual(await choices.read(), { version: 1, kept: [], removing: [] });
  await choices.keep('alpha'); await choices.keep('alpha');
  assert.deepEqual((await new OldAddressChoices(root).read()).kept, ['alpha'], 'saved, once');
  assert.throws(() => choices.keep('../evil'), /Invalid server id/);
});

test('the checks know when a playit approval or an address setup is under way on this PC (and wait for it)', async (t) => {
  const alpha = { id: 'alpha', playerPort: 25570, state: 'running' };
  const servers = [alpha];
  const { manager, settle } = await harness(t, servers);
  assert.equal(manager.approving(), false);
  await manager.enable(alpha, servers);
  assert.equal(manager.approving(), true, 'an address is being set up');
  await settle(alpha);
  for (let i = 0; i < 100 && manager.approving(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(manager.approving(), false, 'done');
});
