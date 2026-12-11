import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {PerServerPublicAddresses} from '../dist/src/core/public-address.js';
import {PlayitApiRefusal} from '../dist/src/core/playit-network.js';
import {playitCleanupNotice} from '../dist/src/core/playit-cleanup.js';

// "When the user deletes a server it should also delete the playit.gg agent and tunnel." The user's rule: "Its tunnel.
// The PC's agent too once no other world on this PC uses it." playit's API has no route that deletes an agent, so the
// agent is stopped and forgotten on this PC (its key and files) and the user removes it at playit.gg/account/agents.
// Fake playit API only: nothing here talks to playit.gg.

const KEY = 'c'.repeat(64), AGENT = '239a25b9-9377-4d34-be26-94f11ec1813e';
const vault = {encrypt: v => Buffer.from('encrypted:' + v), decrypt: v => v.toString().slice(10)};
const IDS = ['493875ca-042a-49ea-87ce-0734209d40f8', '593875ca-042a-49ea-87ce-0734209d40f8', '693875ca-042a-49ea-87ce-0734209d40f8'];

function account() {
  const tunnels = [], deletes = [];
  let n = 0, servers = [];
  const state = {tunnels, deletes, agentGone: false, offline: false, setServers: value => { servers = value; }};
  state.deps = {vault, externalAgent: true, adoptKey: async () => KEY, claim: async () => { throw Error('claim'); }, probe: async () => true,
    pollMs: 5, createVisibleMs: 200, servers: async () => servers,
    api: async (key, route, payload) => {
      if (state.offline) throw new Error('getaddrinfo ENOTFOUND api.playit.gg');
      // The user deleted this PC's agent on playit.gg: its key is refused and its tunnels went with it.
      if (state.agentGone && route !== '/v1/agents/rundata') throw new PlayitApiRefusal('playit no longer accepts this PC’s agent (InvalidAgentKey)', 'InvalidAgentKey');
      if (route === '/v1/agents/rundata') return {agent_id: AGENT};
      if (route === '/v1/tunnels/list') return {tunnels: tunnels.map(t => structuredClone(t))};
      if (route === '/tunnels/create') {
        const id = IDS[n++];
        tunnels.push({id, name: payload.name, tunnel_type: 'minecraft-java', user_enabled: true,
          origin: {type: 'agent', details: {agent_id: AGENT, config_data: {fields: [{name: 'local_ip', value: '127.0.0.1'}, {name: 'local_port', value: String(payload.origin.data.local_port)}]}}},
          connect_addresses: [{value: {address: `server-${n}.tun.ply.gg`}}]});
        return {id};
      }
      if (route === '/tunnels/delete') {
        deletes.push(payload.tunnel_id);
        const index = tunnels.findIndex(t => t.id === payload.tunnel_id);
        if (index < 0) throw new PlayitApiRefusal('missing', 'TunnelNotFound');
        tunnels.splice(index, 1); return null;
      }
      throw Error(route);
    }};
  return state;
}
async function waitAddress(manager, server) {
  for (let i = 0; i < 400 && !manager.status(server).address && manager.status(server).state !== 'error'; i++) await new Promise(r => setTimeout(r, 5));
  return manager.status(server);
}
async function twoWorlds(t, prefix) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, prefix));
  const playit = account();
  const a = {id: 'world-a', playerPort: 25570, state: 'offline'}, b = {id: 'world-b', playerPort: 25571, state: 'offline'};
  playit.setServers([a, b]);
  const managers = [new PerServerPublicAddresses(root, playit.deps)];
  t.after(async () => { for (const manager of managers) await manager.close(); await rm(root, {recursive: true, force: true}); });
  await managers[0].enable(a, [a, b]); assert.ok((await waitAddress(managers[0], a)).address);
  await managers[0].enable(b, [a, b]); assert.ok((await waitAddress(managers[0], b)).address);
  const reopen = () => { const next = new PerServerPublicAddresses(root, playit.deps); managers.push(next); return next; };
  return {root, playit, a, b, manager: managers[0], reopen};
}
const agentFile = root => path.join(root, 'public-address', 'playit.json');
const exists = file => readFile(file).then(() => true, () => false);

test('deleting one of two worlds removes only its tunnel; this PC’s agent stays for the other world', async t => {
  const {root, playit, a, b, manager} = await twoWorlds(t, 'cleanup-other-');
  const kept = playit.tunnels.find(tunnel => tunnel.origin.details.config_data.fields[1].value === '25571').id;
  playit.setServers([b]);
  assert.equal((await manager.release(a.id)).released, true);
  const retire = await manager.retireAgentIfUnused([b.id]);
  assert.equal(retire.retired, false);
  assert.deepEqual(playit.tunnels.map(tunnel => tunnel.id), [kept], 'the other world’s tunnel is untouched');
  assert.equal(await exists(agentFile(root)), true, 'this PC’s agent is kept while another world uses it');
  assert.ok((await waitAddress(manager, b)).address);
});

test('deleting the last world removes its tunnel and stops and forgets this PC’s agent', async t => {
  const {root, playit, a, b, manager} = await twoWorlds(t, 'cleanup-last-');
  playit.setServers([b]);
  await manager.release(a.id);
  playit.setServers([]);
  assert.equal((await manager.release(b.id)).released, true);
  const retire = await manager.retireAgentIfUnused([]);
  assert.equal(retire.retired, true);
  assert.equal(retire.agentId, AGENT, 'the agent to remove at playit.gg is named');
  assert.equal(playit.tunnels.length, 0);
  assert.equal(await exists(agentFile(root)), false, 'its key is no longer kept on this PC');
  assert.equal(await manager.agentApproved(), false);
  assert.deepEqual((await readdir(path.join(root, 'public-address')).catch(() => [])).filter(name => name !== 'bin'), [], 'no agent files are left');
});

test('a world whose tunnel could not be removed keeps this PC’s agent until the removal is confirmed', async t => {
  const {root, playit, a, b, manager} = await twoWorlds(t, 'cleanup-wait-');
  playit.setServers([]);
  await manager.release(a.id);
  playit.offline = true;
  await assert.rejects(manager.release(b.id), /ENOTFOUND/);
  assert.equal((await manager.retireAgentIfUnused([])).retired, false, 'the key is still needed to remove the tunnel later');
  assert.equal(await exists(agentFile(root)), true);
});

test('playit unreachable during delete: the removal is retried after a restart, then the agent is forgotten', async t => {
  const {root, playit, a, b, manager, reopen} = await twoWorlds(t, 'cleanup-restart-');
  playit.setServers([]);
  playit.offline = true;
  await assert.rejects(manager.release(a.id));
  await assert.rejects(manager.release(b.id));
  await manager.close();
  // The app opens again later with playit reachable.
  playit.offline = false;
  const next = reopen();
  const results = await next.releaseOrphans([]);
  assert.deepEqual(results.map(result => [result.serverId, result.released]).sort(), [[a.id, true], [b.id, true]]);
  assert.equal(playit.tunnels.length, 0);
  assert.equal((await next.retireAgentIfUnused([])).retired, true);
  assert.equal(await exists(agentFile(root)), false);
});

test('a tunnel whose agent was already deleted on playit.gg counts as removed (it went with the agent)', async t => {
  const {root, playit, a, b, manager} = await twoWorlds(t, 'cleanup-gone-');
  playit.setServers([b]);
  playit.agentGone = true;
  const result = await manager.release(a.id);
  assert.equal(result.released, true, result.detail);
  playit.setServers([]);
  assert.equal((await manager.release(b.id)).released, true);
  assert.equal((await manager.retireAgentIfUnused([])).retired, true);
  assert.equal(await exists(agentFile(root)), false);
});

test('a “Keep this group online” address on this PC’s agent keeps the agent', async t => {
  const {root, playit, a, b, manager} = await twoWorlds(t, 'cleanup-gateway-');
  await manager.enableGroupGateway('f'.repeat(64), 25590);
  for (let i = 0; i < 400 && !manager.groupGatewayStatus('f'.repeat(64)).address; i++) await new Promise(r => setTimeout(r, 5));
  playit.setServers([]);
  await manager.release(a.id); await manager.release(b.id);
  assert.equal((await manager.retireAgentIfUnused([])).retired, false);
  assert.equal(await exists(agentFile(root)), true);
});

// What the app tells the user afterwards: short, plain, and a Manage agents on playit.gg button whenever something is
// left for them to remove there (playit's API can't delete agents).
test('the notice after a delete or a closed group says what is left on playit.gg, in plain words', () => {
  const deleted = '“Alpha” was deleted.';
  assert.equal(playitCleanupNotice(deleted, {tunnel: 'removed'}), null, 'nothing to add when everything is gone');
  assert.deepEqual(playitCleanupNotice(deleted, {tunnel: 'removed', agentRetired: true}),
    {text: '“Alpha” was deleted. This PC’s playit agent is no longer used: remove it on playit.gg.', agents: true});
  assert.deepEqual(playitCleanupNotice(deleted, {tunnel: 'later'}),
    {text: '“Alpha” was deleted. Its playit.gg address is removed once playit can be reached.', agents: false});
  assert.deepEqual(playitCleanupNotice('The group was closed.', {groupAddress: 'removed'}),
    {text: 'The group was closed. Its playit.gg address was removed; remove the group’s agent on playit.gg.', agents: true});
  assert.deepEqual(playitCleanupNotice('The group was closed.', {groupAddress: 'pending'}),
    {text: 'The group was closed. Its playit.gg address is removed once playit can be reached; remove the group’s agent on playit.gg.', agents: true});
  assert.deepEqual(playitCleanupNotice(deleted, {tunnel: 'removed', groupAddress: 'unknown'}),
    {text: '“Alpha” was deleted. The group’s playit.gg address couldn’t be removed: remove the group’s agent on playit.gg.', agents: true});
  for (const notice of [playitCleanupNotice(deleted, {tunnel: 'later', agentRetired: true, groupAddress: 'pending'})]) {
    assert.doesNotMatch(notice.text, /relay|lease|peer|fingerprint|ledger|park|tunnel/i, 'no internal words');
  }
});
