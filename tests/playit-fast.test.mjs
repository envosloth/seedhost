import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { PublicAddress, PerServerPublicAddresses } from '../dist/src/core/public-address.js';
import { GroupSharedAddress } from '../dist/src/core/group-address.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { readFile } from 'node:fs/promises';
import { windowsAgentFixture } from './windows-agent-fixture.mjs';

const scratch = process.env.TMPDIR;
assert.ok(scratch, 'TMPDIR required');

const KEY = 'c'.repeat(64);
const AGENT = '239a25b9-9377-4d34-be26-94f11ec1813e';
const TUNNEL = '493875ca-042a-49ea-87ce-0734209d40f8';
const TUNNEL_NAME = 'Seed Hosting 01234567-0123-4123-8123-0123456789ab';
const ADDRESS = 'fast-world.tun.ply.gg';
const PIN = 'a'.repeat(64);

const agentBin = process.platform === 'win32'
  ? await windowsAgentFixture()
  : Buffer.from(`#!${process.execPath}
const fs = require('fs');
const a = process.argv;
fs.writeFileSync(a[a.indexOf('-l') + 1], 'Starting playitd\\nplayit connected; tunnels loaded\\n');
setInterval(() => {}, 1000);
`);
const agentSha = createHash('sha256').update(agentBin).digest('hex');

function makeVault() {
  const key = randomBytes(32);
  return {
    encrypt(text) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, c.update(text), c.final(), c.getAuthTag()]);
    },
    decrypt(data) {
      const c = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      c.setAuthTag(data.subarray(-16));
      return c.update(data.subarray(12, -16), undefined, 'utf8') + c.final('utf8');
    },
  };
}

function makeTunnel(port = 25565) {
  return {
    id: TUNNEL,
    name: TUNNEL_NAME,
    tunnel_type: 'minecraft-java',
    user_enabled: true,
    disabled_by_admin: false,
    origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: String(port) }] } } },
    connect_addresses: [{ type: 'hostname', value: { address: ADDRESS } }],
  };
}

test('PublicAddress: no 1500ms fixed sleep, reuses existing tunnel with 1 tunnels/list call, and fast-probes to Online only after reachability', async t => {
  const root = await mkdtemp(path.join(scratch, 'playit-fast-pa-'));
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => undefined));
  const vault = makeVault();

  // Pre-seed saved agent + tunnel (typical second start of an already-set-up server).
  const paDir = path.join(root, 'public-address');
  await mkdir(path.join(paDir, 'bin'), { recursive: true });
  await writeFile(path.join(paDir, 'bin', 'mock-agent.exe'), agentBin, { mode: 0o755 });
  await writeFile(path.join(paDir, 'playit.json'), JSON.stringify({
    version: 1,
    enabled: true,
    agentId: AGENT,
    encryptedKey: vault.encrypt(KEY).toString('base64'),
    tunnelId: TUNNEL,
    tunnelName: TUNNEL_NAME,
    target: { host: '127.0.0.1', port: 25565 },
  }));

  const routes = [];
  let probeAttempts = 0;
  let reachable = false;
  const states = [];
  const pa = new PublicAddress(root, {
    vault,
    target: () => ({ host: '127.0.0.1', port: 25565 }),
    binary: { url: 'https://github.com/playit-cloud/playit-agent/releases/download/v1.0.10/mock-agent.exe', sha256: agentSha, file: 'mock-agent.exe' },
    fetchBinary: async () => agentBin,
    claim: async () => { throw new Error('must not claim when saved'); },
    api: async (_key, route) => {
      routes.push(route);
      if (route === '/v1/tunnels/list') return { tunnels: [makeTunnel(25565)] };
      if (route === '/v1/agents/rundata') return { agent_id: AGENT };
      throw new Error('unexpected route ' + route);
    },
    probe: async () => {
      probeAttempts++;
      if (probeAttempts >= 3) reachable = true;
      return reachable;
    },
    onStatusChange: (status) => { states.push(status.state); },
  });
  t.after(() => pa.close());

  const t0 = performance.now();
  await pa.enable();
  await pa.settled();
  const enableMs = performance.now() - t0;

  assert.ok(enableMs < 1300, `enable() + settled() took ${Math.round(enableMs)}ms (expected < 1300ms with no 1500ms fixed sleep)`);
  assert.equal(routes.filter(r => r === '/v1/tunnels/list').length, 1, `expected 1 /v1/tunnels/list call when reusing existing tunnel, got ${JSON.stringify(routes)}`);
  assert.equal(routes.filter(r => r === '/tunnels/create').length, 0, 'existing tunnel must be reused');
  assert.notEqual(pa.status().state, 'reachable', 'never Online before probe succeeds');

  // Fast reachability retry brings it to Online within ~2s without waiting for a 10s-30s poll.
  const deadline = Date.now() + 2500;
  while (pa.status().state !== 'reachable' && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 60));
  }
  assert.equal(pa.status().state, 'reachable', `expected automatic fast transition to Online once probe answers (probes=${probeAttempts}, state=${pa.status().state})`);
  assert.ok(pa.status().verifiedAt > 0);
  assert.ok(states.includes('reachable'), 'onStatusChange notified when address became Online');
});

test('GroupSharedAddress.startHosting skips duplicate API calls and 1500ms fixed sleep', async t => {
  const root = await mkdtemp(path.join(scratch, 'playit-fast-group-'));
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => undefined));
  const vault = makeVault();
  const routes = [];
  const ga = new GroupSharedAddress(root, PIN, {
    vault,
    binary: { url: 'https://github.com/playit-cloud/playit-agent/releases/download/v1.0.10/mock-agent.exe', sha256: agentSha, file: 'mock-agent.exe' },
    fetchBinary: async () => agentBin,
    claim: async () => { throw new Error('unused'); },
    probe: async () => true,
    api: async (_key, route) => {
      routes.push(route);
      if (route === '/v1/agents/rundata') return { agent_id: AGENT };
      if (route === '/v1/tunnels/list') return { tunnels: [makeTunnel(25565)] };
      throw new Error('unexpected route ' + route);
    },
  });
  t.after(() => ga.stopHosting().catch(() => undefined));

  const record = { version: 1, agentId: AGENT, tunnelId: TUNNEL, tunnelName: 'Seed Hosting fast-test', address: ADDRESS, port: 25565 };
  const t0 = performance.now();
  await ga.startHosting(record, KEY, 25565, null);
  const elapsed = performance.now() - t0;

  assert.ok(elapsed < 1300, `startHosting took ${Math.round(elapsed)}ms (expected < 1300ms with no 1500ms fixed sleep)`);
  assert.equal(routes.filter(r => r === '/v1/tunnels/list').length, 1, `expected 1 /v1/tunnels/list call (no extra Bedrock list), got ${JSON.stringify(routes)}`);
  assert.equal(routes.filter(r => r === '/v1/agents/rundata').length, 1, `expected 1 /v1/agents/rundata call (not duplicated inside PublicAddress.run), got ${JSON.stringify(routes)}`);
});

test('startServerWithApproval triggers onServerSpawned BEFORE Minecraft prints Done (parallel playit start)', async t => {
  const root = await mkdtemp(path.join(scratch, 'playit-fast-parallel-'));
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => undefined));
  const srcDir = path.join(root, 'src-server');
  await mkdir(srcDir, { recursive: true });
  await writeFile(path.join(srcDir, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(srcDir, 'server.properties'), 'server-port=0\n');
  const slowServer = path.join(root, 'slow-server.mjs');
  await writeFile(slowServer, `
    console.log('[12:00:00] [Server thread/INFO]: Loading Minecraft...');
    setTimeout(() => { console.log('[12:00:01] [Server thread/INFO]: Done (0.800s)! For help, type "help"'); }, 800);
    process.stdin.on('data', d => { if (String(d).includes('stop')) process.exit(0); });
  `);

  let spawnedAt = null;
  let doneAt = null;
  const app = new SeedHostApplication(path.join(root, 'profile'), await createIdentity(), {
    onServerSpawned: () => { spawnedAt = performance.now(); },
  });
  await app.open();
  t.after(() => app.close());
  await app.importExisting(srcDir, true);
  await app.saveProfile({ executable: process.execPath, args: [slowServer] });

  await app.startServerWithApproval(async () => true);
  doneAt = performance.now();

  assert.ok(spawnedAt !== null, 'onServerSpawned must fire when Minecraft process launches');
  assert.ok(doneAt - spawnedAt >= 450, `playit must start in parallel BEFORE Minecraft Done (gap was ${Math.round(doneAt - spawnedAt)}ms)`);
  await app.stopServer();
});

test('startGroupWithApproval runs group playit in parallel with Minecraft load and transitions to Online fast once reachable', async t => {
  const root = await mkdtemp(path.join(scratch, 'playit-fast-group-parallel-'));
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => undefined));
  const vault = makeVault();
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { name: 'Fast Group', log: () => {}, vault });
  await relay.open();
  await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => relay.close().catch(() => undefined));

  const slowServer = path.join(root, 'slow-group-server.mjs');
  await writeFile(slowServer, `
    console.log('[12:00:00] [Server thread/INFO]: Loading group world...');
    setTimeout(() => { console.log('[12:00:01] [Server thread/INFO]: Done (0.900s)! For help, type "help"'); }, 900);
    process.stdin.on('data', d => { if (String(d).includes('stop')) process.exit(0); });
  `);

  let playitApiStartedAt = null;
  let probeCalls = 0;
  let reachable = false;
  const app = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), {
    resolveGroupLaunchProfile: async () => ({ executable: process.execPath, args: [slowServer] }),
    groupAddress: {
      vault,
      binary: { url: 'https://github.com/playit-cloud/playit-agent/releases/download/v1.0.10/mock-agent.exe', sha256: agentSha, file: 'mock-agent.exe' },
      fetchBinary: async () => agentBin,
      adoptKey: async () => KEY,
      claim: async () => { throw new Error('unused'); },
      probe: async () => {
        probeCalls++;
        if (probeCalls >= 3) reachable = true;
        return reachable;
      },
      pollMs: 20,
      createVisibleMs: 2000,
      api: async (_key, route) => {
        if (playitApiStartedAt === null && route === '/v1/agents/rundata') playitApiStartedAt = performance.now();
        if (route === '/v1/agents/rundata') return { agent_id: AGENT };
        if (route === '/v1/tunnels/list') return { tunnels: [makeTunnel(25565)] };
        if (route === '/tunnels/create') return { id: TUNNEL };
        throw new Error('unexpected route ' + route);
      },
    },
  });
  await app.open();
  t.after(() => app.close().catch(() => undefined));

  await relay.trust('Owner', app.identity.fingerprint);
  await relay.setOwner(app.identity.fingerprint);
  const peer = { fingerprint: relay.identity.fingerprint, ...relay.endpoint };
  await app.addPeer({ name: 'Fast Group', ...peer });
  const srcDir = path.join(root, 'src-group-world');
  await mkdir(srcDir, { recursive: true });
  await writeFile(path.join(srcDir, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(srcDir, 'server.properties'), 'server-port=25565\n');
  await writeFile(path.join(srcDir, 'server.jar'), 'fake');
  await app.importExisting(srcDir, true);
  await app.saveRelay({ fingerprint: peer.fingerprint, parkOnStop: false });
  await app.setUpGroupAddress();

  // Reset markers right before Start so we measure the actual Start path.
  playitApiStartedAt = null;
  probeCalls = 0;
  reachable = false;

  await app.startServerWithApproval(async () => true);
  const doneAt = performance.now();

  assert.ok(playitApiStartedAt !== null, 'group playit startup must run during Start');
  assert.ok(doneAt - playitApiStartedAt >= 350, `group playit must start in parallel BEFORE Minecraft Done (gap was ${Math.round(doneAt - playitApiStartedAt)}ms)`);

  // Fast reachability watch should flip verifiedAt within ~2.5s once probe answers (no 15s/30s wait).
  const serverId = (await app.getState()).server.id;
  const deadline = Date.now() + 3000;
  while (!(app.cachedGroupAddressStatus(serverId)?.verifiedAt > 0) && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 60));
  }
  assert.ok(app.cachedGroupAddressStatus(serverId)?.verifiedAt > 0, `group address should flip verified fast (probes=${probeCalls})`);
  await app.stopServer();
});

test('renderer polls unverified running group worlds quickly and handles pushed public-status events', async () => {
  const renderer = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  assert.match(renderer, /waitingForOnline\s*=\s*running\s*&&\s*\(\(own\s*&&\s*!live\)\s*\|\|\s*\(groupShared\s*&&\s*!sharedVerified\)\)/);
  assert.match(renderer, /working\s*\|\|\s*waitingForOnline\s*\?\s*1500\s*:\s*30000/);
  assert.match(renderer, /msg\.type\s*===\s*'public-status'/);
});
