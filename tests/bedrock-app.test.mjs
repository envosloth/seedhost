import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { preferredBedrockPort } from '../dist/src/core/bedrock.js';
import { validateCall } from '../dist/src/core/ipc-policy.js';
import { geyserFixture, modrinthFixture, GEYSER_JARS } from './bedrock-fixtures.mjs';

// Fixture downloads (loopback GeyserMC/Modrinth stand-ins), a fake playit API and fake agent/"Java" processes.
// Nothing here is a real Minecraft, Geyser or playit run, and no real UDP port is claimed (the port probe is faked).
const fakeProcess = path.resolve('tools/fake-java-server.mjs');
const KEY = 'c'.repeat(64);
const AGENT = '9f1b0f18-1f2e-4a5c-9a1f-3f0c8f0d77aa';
const TUNNEL = '493875ca-042a-49ea-87ce-0734209d40f8';
const PORT = 25578;
// Each world's own Bedrock port follows its Java port (19132 for 25565): 19145 for this test world.
const BEDROCK = preferredBedrockPort(PORT);
const UNSUPPORTED = 'Bedrock players need a Paper, Purpur, Fabric or NeoForge server.';
const freePorts = (busy = []) => async (port) => !busy.includes(port);
const ipc = { senderId: 1, expectedSenderId: 1, isMainFrame: true }, url = 'file:///trusted/index.html';
const call = (method, payload) => validateCall(method, payload, url, url, ipc);

function vault() {
  const key = randomBytes(32);
  return {
    encrypt(text) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); return Buffer.concat([iv, c.update(text), c.final(), c.getAuthTag()]); },
    decrypt(data) { const c = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12)); c.setAuthTag(data.subarray(-16)); return c.update(data.subarray(12, -16), undefined, 'utf8') + c.final('utf8'); },
  };
}

async function scratchRoot(t, label) {
  const scratch = process.env.TMPDIR;
  assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
  const root = await mkdtemp(path.join(scratch, label));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function worldSource(root, name = 'source') {
  const source = path.join(root, name);
  await mkdir(source);
  await writeFile(path.join(source, 'server.properties'), `server-port=${PORT}\nonline-mode=true\nmotd=Bedrock test\n`);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), 'initial');
  return source;
}
const plugins = async (app) => { const dir = path.join((await app.getState()).server.serverDir, 'plugins'); return existsSync(dir) ? (await readdir(dir)).sort() : []; };

test('one switch: a Paper server installs Geyser and Floodgate, runs with a Bedrock UDP port, and removes both when turned off', async (t) => {
  const root = await scratchRoot(t, 'seedhost-bedrock-app-');
  const geyser = await geyserFixture(t), modrinth = await modrinthFixture(t);
  const app = new SeedHostApplication(path.join(root, 'profile'), await createIdentity(), { geyser: geyser.client, modrinth: modrinth.client, bedrockPortFree: freePorts([BEDROCK]) });
  t.after(() => app.close());
  await app.open();
  await app.importExisting(await worldSource(root), true);
  await app.saveProfile({ executable: process.execPath, args: [fakeProcess, '--lifetime-ms=30000'] });
  await app.saveModTarget({ loader: 'paper', gameVersion: '1.21.1' });
  const id = (await app.getState()).server.id;
  assert.deepEqual((await app.getState()).server.bedrock, { supported: true, reason: null, enabled: false, platform: null, port: null, groupAddress: null }, 'off by default');

  assert.deepEqual(call('setBedrock', { id, enabled: true }), { id, enabled: true });
  assert.throws(() => call('setBedrock', { id, enabled: 'yes' }), /Invalid Bedrock setting/);
  assert.throws(() => call('setBedrock', { id, enabled: true, extra: 1 }), /Invalid Bedrock setting/);
  const on = await app.setBedrock(id, true);
  assert.equal(on.enabled, true);
  assert.deepEqual(await plugins(app), ['Geyser-Spigot.jar', 'floodgate-spigot.jar']);
  assert.equal((await app.getState()).server.bedrock.enabled, true);
  assert.match(await readFile(path.join((await app.getState()).server.serverDir, 'server.properties'), 'utf8'), /^online-mode=true$/m);

  await app.startServer(true);
  const running = (await app.getState()).server;
  assert.equal(running.bedrock.port, 19132, 'the world’s own port is taken on this PC, so Geyser gets the next free UDP port');
  assert.ok((await app.getState()).logs.some((line) => /Bedrock players can join on UDP port 19132 \(19145 is in use on this PC\)/.test(line)));
  await assert.rejects(app.setBedrock(id, false), /stop/i, 'the switch only changes while the server is stopped');
  await app.stopServer();
  assert.equal((await app.getState()).server.bedrock.port, null);

  const off = await app.setBedrock(id, false);
  assert.equal(off.enabled, false);
  assert.deepEqual(await plugins(app), []);
  assert.equal((await app.getState()).server.bedrock.enabled, false);
});

test('server types Geyser cannot run on show the switch disabled with a plain reason, and turning it on is refused', async (t) => {
  const root = await scratchRoot(t, 'seedhost-bedrock-app-');
  const geyser = await geyserFixture(t), modrinth = await modrinthFixture(t);
  const app = new SeedHostApplication(path.join(root, 'profile'), await createIdentity(), { geyser: geyser.client, modrinth: modrinth.client, bedrockPortFree: freePorts() });
  t.after(() => app.close());
  await app.open();
  await app.importExisting(await worldSource(root), true);
  const id = (await app.getState()).server.id;
  assert.deepEqual((await app.getState()).server.bedrock, { supported: false, reason: UNSUPPORTED, enabled: false, platform: null, port: null, groupAddress: null }, 'a vanilla world');
  await app.saveModTarget({ loader: 'forge', gameVersion: '1.21.1' });
  assert.equal((await app.getState()).server.bedrock.reason, UNSUPPORTED);
  await assert.rejects(app.setBedrock(id, true), { message: UNSUPPORTED });
  assert.deepEqual([...geyser.requests, ...modrinth.requests], []);
});

// ---------------------------------------------------------------- group: switch syncs, group agent carries Bedrock

function provider() {
  return {
    tunnels: [{
      id: TUNNEL, name: 'Group shared address', tunnel_type: 'minecraft-java', user_enabled: true, offline_reasons: null,
      origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: String(PORT) }] } } },
      connect_addresses: [{ value: { address: 'shared-world.tun.ply.gg' } }],
    }],
    creates: [], updates: [], deletes: [], approvals: 0, next: 0,
  };
}
const PID_LOG = path.join(process.env.TMPDIR ?? '.', `bedrock-agents-${randomUUID()}.log`);
let agentBytes;
async function agentFor(label) {
  agentBytes ??= process.platform === 'win32'
    ? (await import('./windows-agent-fixture.mjs')).windowsAgentFixture({ pidLog: PID_LOG })
    : Promise.resolve(Buffer.from(`#!/bin/sh\nk=c; while [ \${#k} -lt 64 ]; do k="\${k}c"; done\n[ "$(cat "$2")" = "$k" ] || exit 3\nprintf '%s\\t%s\\n' "$2" "$$" >> '${PID_LOG}'\nexec sleep 100000\n`));
  const bytes = await agentBytes;
  const file = process.platform === 'win32' ? `agent-${label}.exe` : `agent-${label}.sh`;
  return { url: `https://github.com/playit-cloud/playit-agent/releases/download/v1.0.10/${file}`, sha256: createHash('sha256').update(bytes).digest('hex'), file, bytes };
}
function playitDeps(state, binary, approves) {
  return {
    vault: vault(), binary: { url: binary.url, sha256: binary.sha256, file: binary.file }, fetchBinary: async () => binary.bytes,
    adoptKey: async () => { if (!approves) throw new Error('a member was asked to approve a playit agent'); state.approvals++; return KEY; },
    claim: async () => { throw new Error('no browser approval expected'); }, openBrowser: async () => { throw new Error('no browser approval expected'); },
    probe: async () => true, pollMs: 5, createVisibleMs: 2000,
    api: async (key, route, payload) => {
      assert.equal(key, KEY);
      if (route === '/v1/agents/rundata') return { agent_id: AGENT };
      if (route === '/v1/tunnels/list') return { tunnels: structuredClone(state.tunnels) };
      if (route === '/tunnels/create') {
        state.creates.push(payload);
        if (payload.tunnel_type === 'minecraft-java') return { id: TUNNEL };
        const id = `b${String(++state.next).padStart(7, '0')}-042a-49ea-87ce-0734209d40f8`;
        state.tunnels.push({ id, name: payload.name, tunnel_type: payload.tunnel_type, user_enabled: true,
          origin: { type: 'agent', details: { agent_id: payload.origin.data.agent_id, config_data: { fields: [{ name: 'local_ip', value: payload.origin.data.local_ip }, { name: 'local_port', value: String(payload.origin.data.local_port) }] } } },
          connect_addresses: [{ type: 'auto', value: { address: 'group-bedrock.gl.at.ply.gg', default_port: 41234 } }] });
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
    },
  };
}
const bedrockTunnels = (state) => state.tunnels.filter((tunnel) => tunnel.tunnel_type === 'minecraft-bedrock');

test('group: the switch syncs to every member, and the shared group agent carries (then drops) the Bedrock tunnel', async (t) => {
  const root = await scratchRoot(t, 'seedhost-bedrock-group-');
  const state = provider();
  const geyser = await geyserFixture(t), modrinth = await modrinthFixture(t);
  const launch = async () => ({ executable: process.execPath, args: [fakeProcess, '--lifetime-ms=60000'] });
  const common = { geyser: geyser.client, modrinth: modrinth.client, bedrockPortFree: freePorts(), resolveGroupLaunchProfile: launch };
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { name: 'Owner group', log: () => {}, vault: vault() });
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), { ...common, groupAddress: playitDeps(state, await agentFor('owner'), true) });
  const member = new SeedHostApplication(path.join(root, 'member'), await createIdentity(), { ...common, groupAddress: playitDeps(state, await agentFor('member'), false) });
  t.after(async () => { await member.close().catch(() => undefined); await owner.close().catch(() => undefined); await relay.close(); });
  await relay.open(); await relay.listen({ host: '127.0.0.1', port: 0 }); await owner.open(); await member.open();
  await relay.trust('Owner', owner.identity.fingerprint); await relay.setOwner(owner.identity.fingerprint);
  const peer = { fingerprint: relay.identity.fingerprint, ...relay.endpoint };
  await owner.addPeer({ name: 'group relay', ...peer });
  await owner.importExisting(await worldSource(root), true);
  await owner.saveModTarget({ loader: 'paper', gameVersion: '1.21.1' });
  await owner.saveRelay({ fingerprint: peer.fingerprint, parkOnStop: false });
  await owner.setUpGroupAddress();
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member', serverId: null });
  await member.claimPendingGroup(peer.fingerprint); await member.parkAtRelay(); await relay.settled();

  // The owner turns Bedrock on; it is the group's newest revision, and the member's copy picks it up.
  await owner.setBedrock((await owner.getState()).server.id, true);
  assert.equal((await relay.custody()).state, 'owned', 'the edit was shared and the world parked again');
  assert.equal((await member.syncGroupWorld()).updated, true);
  assert.equal((await member.getState()).server.bedrock.enabled, true);
  assert.deepEqual(await plugins(member), ['Geyser-Spigot.jar', 'floodgate-spigot.jar']);
  assert.deepEqual(await readFile(path.join((await member.getState()).server.serverDir, 'plugins', 'Geyser-Spigot.jar')), GEYSER_JARS.spigot[1]);

  // Whoever hosts runs the group's agent, which now also carries one Bedrock UDP tunnel to its Geyser port.
  await member.startGroup(peer.fingerprint, true);
  assert.equal(bedrockTunnels(state).length, 1);
  assert.equal(state.creates.filter((c) => c.tunnel_type === 'minecraft-bedrock' && c.port_type === 'udp' && c.origin.data.agent_id === AGENT).length, 1);
  assert.equal(bedrockTunnels(state)[0].origin.details.config_data.fields.find((f) => f.name === 'local_port').value, String(BEDROCK));
  assert.deepEqual((await member.getState()).server.bedrock.groupAddress, { address: 'group-bedrock.gl.at.ply.gg', port: 41234 });
  assert.equal((await member.getState()).server.bedrock.port, BEDROCK);
  await member.stopServer(); await relay.settled();

  // The owner hosts next: same Bedrock tunnel, never a second one; every member sees the same Bedrock address.
  await owner.startGroup(peer.fingerprint, true);
  assert.equal(state.creates.filter((c) => c.tunnel_type === 'minecraft-bedrock').length, 1);
  assert.deepEqual((await owner.getState()).server.bedrock.groupAddress, { address: 'group-bedrock.gl.at.ply.gg', port: 41234 });
  await owner.stopServer(); await relay.settled();
  await member.syncGroupWorld();
  assert.deepEqual((await member.getState()).server.bedrock.groupAddress, { address: 'group-bedrock.gl.at.ply.gg', port: 41234 }, 'a member that is not hosting sees the last published Bedrock address');

  // A member turns it off for everyone; the next host removes Geyser, Floodgate and the group's Bedrock tunnel.
  await member.setBedrock((await member.getState()).server.id, false);
  assert.equal((await owner.syncGroupWorld()).updated, true);
  assert.equal((await owner.getState()).server.bedrock.enabled, false);
  assert.deepEqual(await plugins(owner), []);
  await owner.startGroup(peer.fingerprint, true);
  assert.deepEqual(bedrockTunnels(state), [], 'the Bedrock tunnel is gone');
  assert.ok(state.tunnels.some((tunnel) => tunnel.id === TUNNEL), 'the Java tunnel stays');
  assert.equal((await owner.getState()).server.bedrock.groupAddress, null);
  await owner.stopServer(); await relay.settled();
});

test('a world switched to a server type Geyser cannot run on never starts with a Bedrock port or claims Bedrock players can join', async (t) => {
  const root = await scratchRoot(t, 'seedhost-bedrock-app-');
  const geyser = await geyserFixture(t), modrinth = await modrinthFixture(t);
  const app = new SeedHostApplication(path.join(root, 'profile'), await createIdentity(), { geyser: geyser.client, modrinth: modrinth.client, bedrockPortFree: freePorts() });
  t.after(() => app.close());
  await app.open();
  await app.importExisting(await worldSource(root), true);
  await app.saveProfile({ executable: process.execPath, args: [fakeProcess, '--lifetime-ms=30000'] });
  await app.saveModTarget({ loader: 'paper', gameVersion: '1.21.1' });
  const id = (await app.getState()).server.id;
  await app.setBedrock(id, true);
  await app.saveModTarget({ loader: 'forge', gameVersion: '1.21.1' });
  const before = (await app.getState()).server.bedrock;
  assert.equal(before.supported, false);
  await app.startServer(true);
  const state = await app.getState();
  assert.equal(state.server.bedrock.port, null, 'no Bedrock port on a server type Geyser cannot run on');
  assert.equal(state.logs.some((line) => /Bedrock players can join on UDP port/.test(String(line?.text ?? line))), false, 'never claims Bedrock players can join');
  assert.equal(state.logs.some((line) => /Geyser can’t run on this server type/.test(String(line?.text ?? line))), true, 'says why Bedrock players can’t join');
  assert.equal(state.logs.some((line) => /geyserUdpPort/.test(String(line?.text ?? line))), false, 'Java is not given the Geyser port');
  await app.stopServer();
});

test('group: a Bedrock address that could not be published again is not left showing as the group’s address', async (t) => {
  const root = await scratchRoot(t, 'seedhost-bedrock-group-');
  const state = provider();
  const geyser = await geyserFixture(t), modrinth = await modrinthFixture(t);
  const launch = async () => ({ executable: process.execPath, args: [fakeProcess, '--lifetime-ms=60000'] });
  const common = { geyser: geyser.client, modrinth: modrinth.client, bedrockPortFree: freePorts(), resolveGroupLaunchProfile: launch };
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { name: 'Owner group', log: () => {}, vault: vault() });
  const deps = playitDeps(state, await agentFor('owner'), true);
  let refuseBedrock = false;
  const api = deps.api;
  deps.api = async (key, route, payload) => { if (refuseBedrock && route === '/tunnels/create' && payload?.tunnel_type === 'minecraft-bedrock') throw new Error('Tunnel quota reached'); return api(key, route, payload); };
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), { ...common, groupAddress: deps });
  t.after(async () => { await owner.close().catch(() => undefined); await relay.close(); });
  await relay.open(); await relay.listen({ host: '127.0.0.1', port: 0 }); await owner.open();
  await relay.trust('Owner', owner.identity.fingerprint); await relay.setOwner(owner.identity.fingerprint);
  const peer = { fingerprint: relay.identity.fingerprint, ...relay.endpoint };
  await owner.addPeer({ name: 'group relay', ...peer });
  await owner.importExisting(await worldSource(root), true);
  await owner.saveModTarget({ loader: 'paper', gameVersion: '1.21.1' });
  await owner.saveRelay({ fingerprint: peer.fingerprint, parkOnStop: false });
  await owner.setUpGroupAddress();
  await owner.setBedrock((await owner.getState()).server.id, true);
  await owner.startGroup(peer.fingerprint, true);
  assert.deepEqual((await owner.getState()).server.bedrock.groupAddress, { address: 'group-bedrock.gl.at.ply.gg', port: 41234 });
  await owner.stopServer(); await relay.settled();
  // Someone deletes the Bedrock tunnel in the playit account, and playit refuses a new one.
  state.tunnels = state.tunnels.filter((tunnel) => tunnel.tunnel_type !== 'minecraft-bedrock');
  refuseBedrock = true;
  await owner.startGroup(peer.fingerprint, true);
  assert.equal((await owner.getState()).server.bedrock.groupAddress, null, 'the old Bedrock address is not shown as current');
  await owner.stopServer(); await relay.settled();
  assert.equal((await owner.getState()).server.bedrock.groupAddress, null, 'and members are not handed it in the world either');
});

test('two worlds on one PC never share a Bedrock port, so one world’s Bedrock address never leads into the other', async (t) => {
  const root = await scratchRoot(t, 'seedhost-bedrock-app-');
  const geyser = await geyserFixture(t), modrinth = await modrinthFixture(t);
  const app = new SeedHostApplication(path.join(root, 'profile'), await createIdentity(), { geyser: geyser.client, modrinth: modrinth.client, bedrockPortFree: freePorts() });
  t.after(() => app.close());
  await app.open();
  const ports = [];
  for (const [name, javaPort] of [['first', 25570], ['second', 25571]]) {
    const source = await worldSource(root, name);
    await writeFile(path.join(source, 'server.properties'), `server-port=${javaPort}\nonline-mode=true\n`);
    await app.importExisting(source, true);
    await app.saveProfile({ executable: process.execPath, args: [fakeProcess, '--lifetime-ms=30000'] });
    await app.saveModTarget({ loader: 'paper', gameVersion: '1.21.1' });
    await app.setBedrock((await app.getState()).server.id, true);
  }
  for (const entry of (await app.getState()).servers) {
    await app.selectServer(entry.id);
    await app.startServer(true);
    ports.push((await app.getState()).server.bedrock.port);
    await app.stopServer();
  }
  assert.equal(new Set(ports).size, 2, `each world keeps its own Bedrock port (got ${ports})`);
  // The same world always gets the same port, so its public Bedrock tunnel keeps pointing at it.
  await app.startServer(true);
  assert.equal((await app.getState()).server.bedrock.port, ports[1]);
  await app.stopServer();
});
