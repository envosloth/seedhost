import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { PublicAddress, PerServerPublicAddresses } from '../dist/src/core/public-address.js';
import { GroupSharedAddress } from '../dist/src/core/group-address.js';
import { PlayitApiRefusal } from '../dist/src/core/playit-network.js';

const scratch = process.env.TMPDIR;
assert.ok(scratch, 'Tests require TMPDIR');

const KEY = 'c'.repeat(64);
const AGENT = '239a25b9-9377-4d34-be26-94f11ec1813e';
const TUNNEL = '493875ca-042a-49ea-87ce-0734209d40f8';
const GROUP_FP = 'a'.repeat(64);

const agentScript = process.platform === 'win32'
  ? await (await import('./windows-agent-fixture.mjs')).windowsAgentFixture()
  : Buffer.from(`#!${process.execPath}
const fs = require('fs'); const a = process.argv;
fs.writeFileSync(a[a.indexOf('-l') + 1], 'mock agent started\\n');
setInterval(() => {}, 1000);
`);

function makeVault() {
  const key = randomBytes(32);
  return {
    encrypt(text) {
      const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, c.update(text), c.final(), c.getAuthTag()]);
    },
    decrypt(data) {
      const c = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      c.setAuthTag(data.subarray(-16));
      return c.update(data.subarray(12, -16), undefined, 'utf8') + c.final('utf8');
    },
  };
}

const binarySpec = {
  url: 'https://github.com/fixture/playit',
  sha256: createHash('sha256').update(agentScript).digest('hex'),
  file: process.platform === 'win32' ? 'playit-fixture.exe' : 'playit-fixture',
};

test('prefetchBinary caches into shared binaryDir and avoids duplicate downloads across owner and GroupSharedAddress', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'playit-speed-bin-'));
  let downloads = 0;
  let rundataCalls = 0;
  const tunnels = [];
  const sharedBinDir = path.join(root, 'public-address', 'bin');

  const manager = new PerServerPublicAddresses(root, {
    vault: makeVault(),
    binary: binarySpec,
    fetchBinary: async () => { downloads++; return agentScript; },
    adoptKey: async () => KEY,
    claim: async () => { throw new Error('unexpected claim'); },
    probe: async () => true,
    pollMs: 5,
    api: async (_key, route, payload) => {
      if (route === '/v1/agents/rundata') { rundataCalls++; return { agent_id: AGENT }; }
      if (route === '/v1/tunnels/list') return { tunnels };
      if (route === '/tunnels/create') {
        tunnels.push({
          id: TUNNEL, name: payload.name, tunnel_type: 'minecraft-java', user_enabled: true, offline_reasons: null,
          origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: String(payload.origin.data.local_port) }] } } },
          connect_addresses: [{ value: { address: 'fast-world.joinmc.link' } }],
        });
        return { id: TUNNEL };
      }
      throw new Error('unexpected ' + route);
    },
  });
  let groupAddr;
  t.after(async () => {
    await groupAddr?.purge();
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  // Concurrent prefetch + connectAgent must download only once.
  await Promise.all([manager.prefetchBinary(), manager.prefetchBinary()]);
  assert.equal(downloads, 1, 'prefetchBinary should download once and deduplicate concurrent calls');

  await manager.connectAgent();
  await manager.connected();
  assert.equal(downloads, 1, 'connectAgent reuses prefetched binary without re-downloading');

  // GroupSharedAddress configured with the same shared binaryDir also avoids re-downloading.
  const groupTunnels = [];
  groupAddr = new GroupSharedAddress(path.join(root, 'group-addr'), GROUP_FP, {
    vault: makeVault(),
    binary: binarySpec,
    binaryDir: sharedBinDir,
    fetchBinary: async () => { downloads++; return agentScript; },
    adoptKey: async () => KEY,
    claim: async () => { throw new Error('unexpected claim'); },
    probe: async () => true,
    pollMs: 5,
    api: async (_key, route, payload) => {
      if (route === '/v1/agents/rundata') { rundataCalls++; return { agent_id: AGENT }; }
      if (route === '/v1/tunnels/list') return { tunnels: groupTunnels };
      if (route === '/tunnels/create') {
        groupTunnels.push({
          id: TUNNEL, name: payload.name, tunnel_type: 'minecraft-java', user_enabled: true, offline_reasons: null,
          origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: String(payload.origin.data.local_port) }] } } },
          connect_addresses: [{ value: { address: 'fast-group.joinmc.link' } }],
        });
        return { id: TUNNEL };
      }
      throw new Error('unexpected ' + route);
    },
  });
  const provisioned = await groupAddr.provision(25565);
  assert.equal(provisioned.record.address, 'fast-group.joinmc.link');
  assert.equal(downloads, 1, 'GroupSharedAddress reuses shared binaryDir with zero extra downloads');
});

test('first-time setup on a stopped world publishes address immediately without blocking on slow Minecraft probe and skips redundant API calls', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'playit-speed-stopped-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const server = { id: 'w-stopped', playerPort: 25565, state: 'offline' };
  const tunnels = [];
  let probeCalls = 0;
  let approvedNotified = 0;
  const agentEvents = [];
  const serverEvents = [];

  const manager = new PerServerPublicAddresses(root, {
    vault: makeVault(),
    externalAgent: true,
    adoptKey: async () => KEY,
    claim: async () => { throw new Error('unexpected claim'); },
    servers: async () => [server],
    onAgentStatusChange: (s) => agentEvents.push(s.state),
    onAgentApproved: () => { approvedNotified++; },
    onServerStatusChange: (_id, s) => serverEvents.push({ state: s.state, address: s.address }),
    probe: async () => {
      probeCalls++;
      // Simulate slow 5s timeout against a stopped server (or real check once running).
      if (server.state !== 'running') {
        await new Promise((r) => setTimeout(r, 5000));
        return false;
      }
      return true;
    },
    pollMs: 5,
    api: async (_key, route, payload) => {
      calls.push(route);
      if (route === '/v1/agents/rundata') return { agent_id: AGENT };
      if (route === '/v1/tunnels/list') return { tunnels };
      if (route === '/tunnels/create') {
        tunnels.push({
          id: TUNNEL, name: payload.name, tunnel_type: 'minecraft-java', user_enabled: true, offline_reasons: null,
          origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: '25565' }] } } },
          connect_addresses: [{ value: { address: 'instant-world.joinmc.link' } }],
        });
        return { id: TUNNEL };
      }
      throw new Error('unexpected ' + route);
    },
  });
  let groupAddr;
  t.after(async () => {
    await groupAddr?.purge();
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const startedAt = Date.now();
  await manager.markPending(server.id);
  await manager.connectAgent();
  await manager.connected();
  for (let i = 0; i < 200 && !manager.status(server).address; i++) await new Promise((r) => setTimeout(r, 10));
  const elapsed = Date.now() - startedAt;

  const status = manager.status(server);
  assert.equal(status.state, 'reserved');
  assert.equal(status.address, 'instant-world.joinmc.link');
  assert.ok(elapsed < 1500, `stopped server must not wait for 5s probe; took ${elapsed}ms`);
  assert.equal(probeCalls, 0, 'probe() must not run while server is stopped');
  assert.equal(calls.filter((c) => c === '/v1/agents/rundata').length, 1, 'knownAgentId avoids duplicate /v1/agents/rundata');
  assert.equal(approvedNotified, 1, 'onAgentApproved fires immediately upon approval');
  assert.ok(agentEvents.length > 0, 'onAgentStatusChange emits agent progress transitions');
  assert.ok(serverEvents.some((e) => e.address === 'instant-world.joinmc.link'), 'onServerStatusChange pushes newly assigned address');

  // Once the server starts running, probeNow runs probe() and transitions to reachable.
  server.state = 'running';
  const live = await manager.probeNow(server);
  assert.equal(probeCalls, 1);
  assert.equal(live.state, 'reachable');
  assert.equal(live.address, 'instant-world.joinmc.link');
});

test('progressive fast polling resolves AgentVersionTooOld + offline warmup quickly with default pollMs', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'playit-speed-poll-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let createCalls = 0;
  let listCalls = 0;
  const tunnels = [];
  const emitted = [];

  // Intentionally omit pollMs so default progressive schedule is exercised!
  const pa = new PublicAddress(root, {
    vault: makeVault(),
    externalAgent: true,
    adoptKey: async () => KEY,
    claim: async () => { throw new Error('unexpected claim'); },
    target: () => ({ host: '127.0.0.1', port: 25565 }),
    onStatusChange: (s) => emitted.push({ state: s.state, address: s.address }),
    probe: async () => {
      // Simulate a 400ms probe to prove address is emitted BEFORE probe settles.
      await new Promise((r) => setTimeout(r, 400));
      return true;
    },
    api: async (_key, route, payload) => {
      if (route === '/v1/agents/rundata') return { agent_id: AGENT };
      if (route === '/tunnels/create') {
        createCalls++;
        if (createCalls === 1) throw new PlayitApiRefusal('agent checking in', 'AgentVersionTooOld');
        tunnels.push({
          id: TUNNEL, name: payload.name, tunnel_type: 'minecraft-java', user_enabled: true,
          origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: '25565' }] } } },
          connect_addresses: [{ value: { address: 'fast-poll.joinmc.link' } }],
        });
        return { id: TUNNEL };
      }
      if (route === '/v1/tunnels/list') {
        listCalls++;
        // First list call returns empty (lagging list), second returns tunnel with address.
        return { tunnels: listCalls === 1 ? [] : tunnels };
      }
      throw new Error('unexpected ' + route);
    },
  });
  t.after(() => pa.close());

  const startedAt = Date.now();
  await pa.enable();
  await pa.settled();
  const elapsed = Date.now() - startedAt;

  assert.equal(pa.status().state, 'reachable');
  assert.equal(pa.status().address, 'fast-poll.joinmc.link');
  // Previously: 2000ms (AgentVersionTooOld) + 2000ms (awaitCreated) + 400ms (probe) = >4400ms!
  // With progressive polling: 300ms + 300ms + 400ms = ~1000ms.
  assert.ok(elapsed < 2200, `expected progressive fast polling (<2200ms), took ${elapsed}ms`);
  // Address must be emitted in a pending event BEFORE the 400ms probe finishes with reachable.
  const firstWithAddress = emitted.find((e) => e.address === 'fast-poll.joinmc.link');
  assert.ok(firstWithAddress, 'address should be pushed via onStatusChange');
  assert.equal(firstWithAddress.state, 'pending', 'address must be pushed immediately before probe finishes');
});
