// After this PC's playit agent was deleted on playit.gg and the user pressed "Approve a new playit agent", the orange
// banner kept saying "Bedrock players can join on this network, but their public address could not be set up:
// playit no longer accepts this PC…" even though the new agent worked. The Bedrock address now follows the agent: it
// is set up again on the new agent as soon as that is approved (no server restart: the tunnel only points at
// Geyser's port, which keeps running), and the banner is derived from the current Bedrock status, so it goes away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PerServerPublicAddresses } from '../dist/src/core/public-address.js';
import { PlayitApiRefusal } from '../dist/src/core/playit-network.js';

const OLD = { key: 'a'.repeat(64), agent: '11111111-1111-4111-8111-111111111111' };
const NEW = { key: 'b'.repeat(64), agent: '22222222-2222-4222-8222-222222222222' };

function fakePlayit() {
  const state = { live: new Set([OLD.key]), tunnels: [], approvals: 0, created: 0, failCreate: 0 };
  state.deps = {
    vault: { encrypt: (v) => Buffer.from('encrypted:' + v), decrypt: (v) => v.toString().slice(10) }, externalAgent: true, createVisibleMs: 50, pollMs: 2,
    adoptKey: async () => (++state.approvals === 1 ? OLD.key : NEW.key),
    claim: async () => { throw new Error('unexpected claim'); }, probe: async () => true,
    api: async (key, route, payload) => {
      if (!state.live.has(key)) throw new PlayitApiRefusal('playit no longer accepts this PC’s agent (InvalidAgentKey): it was deleted or replaced on playit.gg. Approve a new agent. No existing tunnel was changed.', 'InvalidAgentKey');
      const agent = key === OLD.key ? OLD.agent : NEW.agent;
      if (route === '/v1/agents/rundata') return { agent_id: agent };
      if (route === '/v1/tunnels/list') return { tunnels: structuredClone(state.tunnels.filter((entry) => entry.origin.details.agent_id === agent)) };
      if (route === '/tunnels/create') {
        if (state.failCreate > 0) { state.failCreate--; throw new Error('playit request failed. The result may be uncertain.'); }
        const n = ++state.created, bedrock = payload.tunnel_type === 'minecraft-bedrock';
        const local = payload.origin.data;
        state.tunnels.push({ id: randomUUID(), name: payload.name, tunnel_type: payload.tunnel_type ?? 'minecraft-java', port_type: payload.port_type,
          origin: { type: 'agent', details: { agent_id: agent, config_data: { fields: [{ name: 'local_ip', value: local.local_ip }, { name: 'local_port', value: String(local.local_port) }] } } },
          connect_addresses: bedrock ? [{ type: 'auto', value: { address: `bedrock-${n}.gl.at.ply.gg`, default_port: 40000 + n } }] : [{ value: { address: `server-${n}.tun.ply.gg` } }] });
        return {};
      }
      throw new Error('unexpected playit route ' + route);
    },
  };
  return state;
}
const bedrockNoticeOf = (manager) => (typeof manager.bedrockNotice === 'function' ? manager.bedrockNotice() : 'bedrockNotice() is missing');
async function until(check, what) { for (let i = 0; i < 400; i++) { if (await check()) return; await new Promise((r) => setTimeout(r, 5)); } assert.fail('timed out waiting for ' + what); }

test('replacing a deleted playit agent sets the Bedrock address up again and clears the Bedrock banner', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'bedrock-agent-replaced-'));
  const playit = fakePlayit();
  const server = { id: 'world-a', playerPort: 25570, state: 'running' }, servers = [server];
  const manager = new PerServerPublicAddresses(root, { ...playit.deps, servers: async () => servers });
  // Close first (it waits for background writes), then delete the folder.
  t.after(async () => { await manager.close(); await rm(root, { recursive: true, force: true }); });
  await manager.connectAgent(); await manager.connected();
  assert.equal((await manager.enableBedrock(server, 19132)).state, 'ready');
  assert.equal(bedrockNoticeOf(manager), null, 'a working Bedrock address raises no banner');

  // The user deletes the agent on playit.gg (its tunnels go with it); the next start cannot set Bedrock up.
  playit.live.delete(OLD.key); playit.tunnels.length = 0;
  const failed = await manager.enableBedrock(server, 19132);
  assert.equal(failed.state, 'error');
  assert.match(String(bedrockNoticeOf(manager)), /^Bedrock players can join on this network, but their public address could not be set up: playit no longer accepts/);

  // "Approve a new playit agent": the new agent carries the Bedrock tunnel again without restarting the server.
  playit.live.add(NEW.key);
  await manager.reapprove(server, servers);
  await manager.connected();
  await until(() => manager.bedrockStatus(server.id).state === 'ready', 'the Bedrock address on the new agent');
  const ready = manager.bedrockStatus(server.id);
  assert.match(ready.address, /^bedrock-\d+\.gl\.at\.ply\.gg$/);
  const bedrockTunnels = playit.tunnels.filter((entry) => entry.tunnel_type === 'minecraft-bedrock');
  assert.equal(bedrockTunnels.length, 1);
  assert.equal(bedrockTunnels[0].origin.details.agent_id, NEW.agent, 'carried by the new agent');
  assert.equal(bedrockTunnels[0].origin.details.config_data.fields[1].value, '19132', 'still pointing at Geyser’s port');
  assert.equal(bedrockNoticeOf(manager), null, 'the stale banner is gone');
  const record = JSON.parse(await readFile(path.join(root, 'public-bedrock', (await import('node:crypto')).createHash('sha256').update(server.id).digest('hex') + '.json'), 'utf8'));
  assert.equal(record.agentId, NEW.agent, 'deleting the server later finds the new tunnel');
});

test('while the new agent waits for approval the Bedrock status says so instead of the old failure', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'bedrock-agent-waiting-'));
  const playit = fakePlayit();
  let approve; const approved = new Promise((resolve) => { approve = resolve; });
  const server = { id: 'world-b', playerPort: 25571, state: 'running' }, servers = [server];
  const deps = { ...playit.deps, servers: async () => servers, adoptKey: async () => (++playit.approvals === 1 ? OLD.key : (await approved, NEW.key)) };
  const manager = new PerServerPublicAddresses(root, deps);
  t.after(async () => { approve(); await manager.close(); await rm(root, { recursive: true, force: true }); });
  await manager.connectAgent(); await manager.connected();
  await manager.enableBedrock(server, 19133);
  playit.live.delete(OLD.key); playit.tunnels.length = 0;
  assert.equal((await manager.enableBedrock(server, 19133)).state, 'error');
  playit.live.add(NEW.key);
  await manager.reapprove(server, servers);
  const waiting = manager.bedrockStatus(server.id);
  assert.notEqual(waiting.state, 'error');
  assert.match(waiting.detail, /new playit agent/i);
  assert.equal(bedrockNoticeOf(manager), null);
  approve(); await manager.connected();
  await until(() => manager.bedrockStatus(server.id).state === 'ready', 'the Bedrock address after approval');
});

test('a Bedrock address that failed for a passing reason is retried while the app looks, and its banner clears', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'bedrock-retry-'));
  const playit = fakePlayit();
  const server = { id: 'world-c', playerPort: 25572, state: 'running' }, servers = [server];
  const manager = new PerServerPublicAddresses(root, { ...playit.deps, servers: async () => servers, bedrockRetryMs: 0 });
  t.after(async () => { await manager.close(); await rm(root, { recursive: true, force: true }); });
  await manager.connectAgent(); await manager.connected();
  playit.failCreate = 1;
  assert.equal((await manager.enableBedrock(server, 19134)).state, 'error');
  assert.match(String(bedrockNoticeOf(manager)), /could not be set up/);
  await manager.refresh(server);
  await until(() => manager.bedrockStatus(server.id).state === 'ready', 'the retried Bedrock address');
  assert.equal(bedrockNoticeOf(manager), null);
});

test('the app-wide banner shows the current Bedrock problem, not a message saved at start-up', async () => {
  const source = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  const publish = source.slice(source.indexOf('async function publishBedrock('), source.indexOf('async function publishHolderEndpointNow('));
  assert.ok(publish.length > 0);
  assert.doesNotMatch(publish, /appNotice\s*=/, 'a Bedrock failure is not frozen into the sticky notice');
  const begin = source.indexOf("case 'getState':"), end = source.indexOf("case 'alwaysOnStatus':", begin);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const run = new AsyncFunction('backend', 'helperForSelected', 'helpers', 'onboardingChecks', 'publicAddress', 'app', 'appNotice', 'appNoticeAction', 'incomingHandoff', `const syncHolderEndpoint=()=>{};switch('getState'){${source.slice(begin, end)}}`);
  const state = { servers: [], onboarding: {} };
  const call = (notice, bedrockNotice) => run({ getState: async () => state, groupAddressStatus: async () => null }, async () => ({ status: async () => ({ running: false }) }), { runningGamePorts: async () => [] }, () => ({ ready: 'incomplete' }),
    { agentApproved: async () => true, status: () => ({ state: 'off' }), bedrockNotice: () => bedrockNotice }, { getVersion: () => '0.8.1-alpha' }, notice, null, { status: () => null });
  assert.equal((await call(null, 'Bedrock players can join on this network, but their public address could not be set up: x')).appNotice, 'Bedrock players can join on this network, but their public address could not be set up: x');
  assert.equal((await call(null, null)).appNotice, null, 'once Bedrock works again there is no banner');
  assert.equal((await call('Could not quit safely: x', null)).appNotice, 'Could not quit safely: x', 'other notices are unchanged');
});
