import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode, STUCK_HOST_TIMEOUT_MS } from '../dist/src/core/relay.js';
import { PerServerPublicAddresses } from '../dist/src/core/public-address.js';
import * as client from '../dist/src/core/relay-client.js';
import { PlayitApiRefusal } from '../dist/src/core/playit-network.js';
import { AddressHealthMonitor, groupHealthTargets } from '../dist/src/core/address-health.js';

// One public playit.gg address per hosting group: the group owner approves ONE dedicated agent, the worlds born
// from that group address are the same everywhere, and the agent itself runs only on the PC that currently holds
// the hosting lease. Fake playit API and fake agent binaries; nothing here touches a real playit account.
// The key is the synthetic one the native Windows fake agent (tests/windows-agent-fixture.mjs) accepts.
const KEY = 'c'.repeat(64);
const AGENT = '9f1b0f18-1f2e-4a5c-9a1f-3f0c8f0d77aa';
const TUNNEL = '493875ca-042a-49ea-87ce-0734209d40f8';
const ADDRESS = 'shared-world.tun.ply.gg';
const PORT = 25577;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function vault() {
  const key = randomBytes(32);
  return {
    encrypt(text) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); return Buffer.concat([iv, c.update(text), c.final(), c.getAuthTag()]); },
    decrypt(data) { const c = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12)); c.setAuthTag(data.subarray(-16)); return c.update(data.subarray(12, -16), undefined, 'utf8') + c.final('utf8'); },
  };
}

/** The whole group's playit account state, shared by every PC (as playit itself would be). */
function provider() {
  return {
    tunnels: [{
      id: TUNNEL, name: 'Group shared address', tunnel_type: 'minecraft-java', user_enabled: true, offline_reasons: null,
      origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: String(PORT) }] } } },
      connect_addresses: [{ value: { address: ADDRESS } }],
    }],
    creates: 0, adopted: 0, routes: [], approvals: 0, memberApprovals: 0, updates: [], reachable: true, probes: [], deletes: [],
  };
}

/*
 * Every fake agent appends "<its secret path>\t<its pid>" to one log when it accepts the key. Which PC started it
 * comes from the secret path; whether it still runs comes from the operating system (a killed Windows process runs
 * no exit code, so an agent can never log its own stop). One agent binary per platform, built once per file.
 */
const PID_LOG = path.join(process.env.TMPDIR, `group-address-agents-${randomUUID()}.log`);
let agentBytes;
async function agentBinary() {
  agentBytes ??= process.platform === 'win32'
    ? (await import('./windows-agent-fixture.mjs')).windowsAgentFixture({ pidLog: PID_LOG })
    : Promise.resolve(Buffer.from(`#!/bin/sh\nk=c; while [ \${#k} -lt 64 ]; do k="\${k}c"; done\n[ "$(cat "$2")" = "$k" ] || exit 3\nprintf '%s\\t%s\\n' "$2" "$$" >> '${PID_LOG}'\nexec sleep 100000\n`));
  return agentBytes;
}
async function agentFor(label) {
  const bytes = await agentBinary();
  const file = process.platform === 'win32' ? `agent-${label}.exe` : `agent-${label}.sh`;
  return { url: `https://github.com/playit-cloud/playit-agent/releases/download/v1.0.10/${file}`, sha256: createHash('sha256').update(bytes).digest('hex'), file, bytes };
}

function playitDeps(state, binary, { approves = false } = {}) {
  return {
    vault: vault(),
    binary: { url: binary.url, sha256: binary.sha256, file: binary.file },
    fetchBinary: async () => binary.bytes,
    // Only the owner approves the group's dedicated agent (stands in for playit's claim page). A member never
    // approves anything and never signs in to playit: it must run the group's agent with the group's key.
    adoptKey: async () => { if (!approves) { state.memberApprovals++; throw new Error('a member was asked to approve a playit agent'); } state.approvals++; return KEY; },
    claim: async () => { state.memberApprovals++; throw new Error('no browser approval expected in this test'); },
    openBrowser: async () => { state.memberApprovals++; throw new Error('no browser approval expected in this test'); },
    probe: async (target) => { state.probes.push(target); return state.reachable; },
    pollMs: 20,
    createVisibleMs: 2000,
    api: async (key, route, payload) => {
      assert.equal(typeof key, 'string');
      state.routes.push(route);
      if (state.offline) throw new Error('getaddrinfo ENOTFOUND api.playit.gg');
      // The group's agent was deleted on playit.gg (`agentDeletedAt` approvals ago): its key is refused until a new
      // agent is approved. playit's rundata still answers for a deleted agent for a while.
      if (state.agentDeletedAt !== undefined && state.approvals <= state.agentDeletedAt && route !== '/v1/agents/rundata') {
        throw new PlayitApiRefusal('playit no longer accepts this PC’s agent (InvalidAgentKey)', 'InvalidAgentKey');
      }
      if (route === '/v1/agents/rundata') return { agent_id: AGENT };
      if (route === '/v1/tunnels/list') return { tunnels: state.tunnels };
      if (route === '/tunnels/create') {
        state.creates++;
        if (!state.tunnels.some((entry) => entry.id === TUNNEL)) state.tunnels.push({ ...provider().tunnels[0], connect_addresses: [{ value: { address: ADDRESS } }] });
        return { id: TUNNEL };
      }
      if (route === '/tunnels/delete') {
        state.deletes.push(payload?.tunnel_id);
        const index = state.tunnels.findIndex((entry) => entry.id === payload?.tunnel_id);
        if (index < 0) throw new PlayitApiRefusal('missing', 'TunnelNotFound');
        state.tunnels.splice(index, 1);
        return null;
      }
      if (route === '/tunnels/update') {
        assert.equal(key, KEY, 'only the group agent key re-points the group tunnel');
        const tunnel = state.tunnels.find((entry) => entry.id === payload?.tunnel_id);
        assert.ok(tunnel, 'the update names the group tunnel');
        state.updates.push(payload);
        tunnel.origin.details.config_data.fields = [{ name: 'local_ip', value: payload.local_ip }, { name: 'local_port', value: String(payload.local_port) }];
        return {};
      }
      throw new Error('unexpected playit route ' + route);
    },
  };
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; if (error.code === 'EPERM') return true; throw error; }
}

/** The agents this test's PCs started, in start order, and which of them the OS still runs. */
function agentsOf(root) {
  let text = '';
  try { text = readFileSync(PID_LOG, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const started = [];
  for (const line of text.split(/\r?\n/)) {
    const [secret, pid] = line.split('\t');
    if (!secret || !/^\d+$/.test(pid ?? '')) continue;
    const relative = path.relative(root, secret);
    if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
    started.push({ label: relative.split(path.sep)[0], pid: Number(pid) });
  }
  return { started, up: started.filter((agent) => alive(agent.pid)) };
}

/** Which PCs run the group agent right now; `log` lists every agent start, in order. */
async function running(root) {
  const { started, up } = agentsOf(root);
  return { up: up.map((agent) => agent.label), pids: up.map((agent) => agent.pid), log: started.map((agent) => agent.label) };
}

/** Samples the live agents throughout a test: two at once, ever, is a failure. */
function overlapWatch(t, root) {
  const seen = { max: 0, at: null };
  const timer = setInterval(() => {
    const { up } = agentsOf(root);
    if (up.length > seen.max) { seen.max = up.length; seen.at = up.map((agent) => `${agent.label}:${agent.pid}`); }
  }, 10);
  t.after(() => clearInterval(timer));
  return seen;
}

async function until(check, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) assert.fail(`timed out waiting: ${what}`);
    await sleep(20);
  }
}

/** A cuttable network path between one PC and the group's host PC (stands in for a network partition). */
async function partitionable(t, target) {
  const sockets = new Set();
  let cut = false, hang = false;
  const server = net.createServer((inbound) => {
    if (hang) { sockets.add(inbound); inbound.on('close', () => sockets.delete(inbound)); inbound.on('error', () => {}); return; }
    if (cut) { inbound.destroy(); return; }
    const outbound = net.connect(target.port, target.host);
    for (const socket of [inbound, outbound]) { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {}); }
    inbound.pipe(outbound); outbound.pipe(inbound);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { for (const socket of sockets) socket.destroy(); return new Promise((resolve) => server.close(resolve)); });
  return {
    port: server.address().port,
    cut() { cut = true; for (const socket of sockets) socket.destroy(); },
    heal() { cut = false; hang = false; },
    /** Accept connections and never answer: an unreachable PC that does not even refuse. */
    hang() { hang = true; },
  };
}

/** Route one PC's group traffic through a cuttable link (the relay itself stays up for everyone else). */
function routeThrough(app, fingerprint, link) {
  const entry = app.saved.peers.find((peer) => peer.fingerprint === fingerprint);
  assert.ok(entry, 'the PC knows the group host PC');
  entry.host = '127.0.0.1'; entry.port = link.port;
}

async function fixture(t, { memberOptions = {} } = {}) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'group-address-'));
  const state = provider();
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { name: 'Owner group', log: () => {}, vault: vault() });
  const ownerDeps = playitDeps(state, await agentFor('owner'), { approves: true });
  const memberDeps = playitDeps(state, await agentFor('member'));
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), {
    groupAddress: ownerDeps,
    resolveGroupLaunchProfile: async () => ({ executable: process.execPath, args: [path.resolve('tools/fake-java-server.mjs'), '--lifetime-ms=60000'] }),
  });
  const member = new SeedHostApplication(path.join(root, 'member'), await createIdentity(), {
    ...memberOptions,
    groupAddress: memberDeps,
    resolveGroupLaunchProfile: async () => ({ executable: process.execPath, args: [path.resolve('tools/fake-java-server.mjs'), '--lifetime-ms=60000'] }),
  });
  t.after(async () => {
    await member.close().catch(() => undefined); await owner.close().catch(() => undefined);
    await relay.close(); await rm(root, { recursive: true, force: true });
  });
  await relay.open(); await relay.listen({ host: '127.0.0.1', port: 0 }); await owner.open(); await member.open();
  await relay.trust('Owner', owner.identity.fingerprint); await relay.setOwner(owner.identity.fingerprint);
  const peer = { fingerprint: relay.identity.fingerprint, ...relay.endpoint };
  await owner.addPeer({ name: 'group relay', ...peer });
  const source = path.join(root, 'The Shared World');
  await mkdir(source);
  await mkdir(path.join(source, 'mods'));
  await writeFile(path.join(source, 'server.properties'), `server-port=${PORT}\nmax-players=8\nmotd=The Shared World\nonline-mode=true\n`);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.jar'), 'fake jar');
  await writeFile(path.join(source, 'mods', 'shared-mod.jar'), 'the group\'s mod');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: peer.fingerprint, parkOnStop: false });
  const overlap = overlapWatch(t, root);
  return { root, relay, owner, member, peer, state, overlap, ownerDeps };
}

test('the group has one playit address: the owner sets it up once and every member sees the same name and address', async (t) => {
  const { owner, member, relay, peer, state } = await fixture(t);
  const set = await owner.setUpGroupAddress();
  assert.equal(set.address, ADDRESS);
  assert.equal(state.creates, 1, 'one dedicated tunnel, not one per PC');
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member', serverId: null });
  await member.claimPendingGroup(peer.fingerprint); await relay.settled();
  const ownerView = await owner.groupAddressStatus();
  const memberView = await member.groupAddressStatus();
  assert.deepEqual(memberView, { ...ownerView, ...{} , address: ADDRESS, configured: true, port: PORT });
  assert.equal((await member.getState()).server.name, (await owner.getState()).server.name);
});

test('a rename by the owner reaches the member copy while the group address stays the same', async (t) => {
  const { owner, member, relay, peer } = await fixture(t);
  await owner.setUpGroupAddress();
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member', serverId: null });
  await member.claimPendingGroup(peer.fingerprint); await relay.settled();
  await client.relaySetServerName(owner.identity, peer, 'Renamed World');
  await member.parkAtRelay(); await relay.settled(); await member.claimFromRelay(); await relay.settled();
  assert.equal((await member.getState()).server.name, 'Renamed World');
  assert.equal((await member.groupAddressStatus()).address, ADDRESS);
});

test('only the PC holding the hosting lease runs the group agent, and a handoff never overlaps', async (t) => {
  const { root, owner, member, relay, peer, state, overlap } = await fixture(t);
  await owner.setUpGroupAddress();
  // Setting the address up approves the agent once; it must not stay running while nothing hosts.
  assert.deepEqual((await running(root)).up, []);
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member', serverId: null });
  await member.claimPendingGroup(peer.fingerprint); await relay.settled();
  await member.parkAtRelay(); await relay.settled();

  await owner.startGroup(peer.fingerprint, true);
  assert.deepEqual((await running(root)).up, ['owner']);
  assert.equal((await member.groupAddressStatus()).hosting, true);
  await owner.stopServer(); await relay.settled();
  assert.deepEqual((await running(root)).up, []);

  await member.startGroup(peer.fingerprint, true);
  assert.deepEqual((await running(root)).up, ['member']);
  assert.equal((await owner.groupAddressStatus()).hosting, true, 'the address follows whoever hosts');
  await member.stopServer(); await relay.settled();
  assert.deepEqual((await running(root)).up, []);

  await owner.startGroup(peer.fingerprint, true);
  assert.deepEqual((await running(root)).up, ['owner']);
  await owner.stopServer(); await relay.settled();
  assert.deepEqual((await running(root)).up, []);
  // The first entry is the owner's one-time setup run (approving the dedicated agent), stopped right after.
  assert.deepEqual((await running(root)).log, ['owner', 'owner', 'member', 'owner'], 'the agent really moved between PCs');
  assert.ok(overlap.max <= 1, `two PCs ran the group agent at once: ${overlap.at}`);
  assert.equal(state.memberApprovals, 0, 'a member hosts with the group agent and never approves or signs in to playit');
  assert.equal(state.approvals, 1, 'the owner approved exactly one dedicated agent, once');
  assert.equal(state.creates, 1);
});

test('a PC that does not hold the lease never receives the shared agent key', async (t) => {
  const { owner, member, relay, peer } = await fixture(t);
  await owner.setUpGroupAddress();
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member', serverId: null });
  await member.claimPendingGroup(peer.fingerprint); await relay.settled();
  // The member holds the world now, so it may run the group agent; the owner no longer may.
  const memberKey = await client.relaySharedAddressKey(member.identity, peer);
  assert.equal(memberKey.key, KEY);
  assert.equal(memberKey.record.address, ADDRESS);
  await assert.rejects(() => client.relaySharedAddressKey(owner.identity, peer), /lease|hosting/i);
});

test('the shared key is never written in the clear, logged, or put in a snapshot', async (t) => {
  const { owner, relay, peer, root } = await fixture(t);
  await owner.setUpGroupAddress();
  await owner.createSnapshot();
  await owner.startGroup(peer.fingerprint, true);
  const dashboard = await owner.getServerDashboard((await owner.getState()).server.id);
  const state = await owner.getState();
  await owner.stopServer(); await relay.settled();
  const hits = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(target);
      else if (entry.isFile() && (await readFile(target)).includes(KEY)) hits.push(target);
    }
  };
  await walk(root);
  assert.deepEqual(hits, [], 'the plaintext agent key is never written to disk');
  const stored = JSON.parse(await readFile(path.join(root, 'relay', 'relay.json'), 'utf8'));
  assert.equal(stored.sharedAddress.address, ADDRESS);
  assert.equal(stored.sharedAddress.keyEncrypted.includes(KEY), false, 'the relay keeps only the encrypted key');
  const shown = JSON.stringify(state) + JSON.stringify(dashboard);
  assert.equal(shown.includes(KEY), false, 'the agent key never reaches a log or the state shown to the UI');
});

test('leaving the group deletes the shared key from that PC', async (t) => {
  const { owner, member, relay, peer, root } = await fixture(t);
  await owner.setUpGroupAddress();
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member', serverId: null });
  await member.claimPendingGroup(peer.fingerprint); await relay.settled();
  await member.startGroup(peer.fingerprint, true);
  const memberRoot = path.join(root, 'member', 'group-address');
  assert.ok((await keyFiles(memberRoot)).length, 'the member stored the group credential while hosting');
  await member.stopServer(); await relay.settled();
  const files = async (dir) => {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...await files(target)); else out.push(target);
    }
    return out;
  };
  const serverId = (await member.getState()).server.id;
  await member.leaveGroup(serverId, peer.fingerprint);
  assert.deepEqual(await files(memberRoot).catch(() => []), [], 'leaving deletes the member’s only copy of the group key');
  assert.equal((await owner.groupAddressStatus()).address, ADDRESS, 'the group keeps its address');
});

test('a member’s copy is the same server: same settings and mods, with only per-PC launch settings local', async (t) => {
  const { owner, member, relay, peer } = await fixture(t);
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member', serverId: null });
  await member.claimPendingGroup(peer.fingerprint); await relay.settled();
  const ownerDir = (await owner.getState()).server.serverDir, memberDir = (await member.getState()).server.serverDir;
  assert.notEqual(ownerDir, memberDir, 'each PC keeps its own folder');
  assert.equal(await readFile(path.join(memberDir, 'server.properties'), 'utf8'), await readFile(path.join(ownerDir, 'server.properties'), 'utf8'));
  assert.equal(await readFile(path.join(memberDir, 'mods', 'shared-mod.jar'), 'utf8'), 'the group\'s mod');
  const memberState = (await member.getState()).server;
  assert.equal(memberState.profile.executable, '', 'the Java runtime and RAM stay a per-PC setting');
  assert.equal((await member.getServerDashboard(memberState.id)).settings?.name ?? memberState.name, (await owner.getState()).server.name);
});

test('a group world with a shared address never gets a second, per-PC playit address of its own', async (t) => {
  const { root, owner, member, relay, peer, state } = await fixture(t);
  await owner.setUpGroupAddress();
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member', serverId: null });
  await member.claimPendingGroup(peer.fingerprint); await relay.settled();
  await member.groupAddressStatus();
  const entry = (await member.getState()).servers[0];
  assert.ok(entry.group, 'the world is bound to the group');
  assert.equal(entry.sharedGroupAddress, true, 'the app knows this group has its one shared address');
  const perServer = new PerServerPublicAddresses(path.join(root, 'member-per-server'), {
    vault: vault(), binary: { url: 'https://github.com/playit-cloud/playit-agent/releases/download/v1.0.10/x.sh', sha256: 'a'.repeat(64), file: 'x.sh' },
    fetchBinary: async () => Buffer.from('#!/bin/sh\n'), claim: async () => { throw new Error('no approval'); }, probe: async () => true,
    api: async () => { throw new Error('no provider call is expected for a group world with a shared address'); },
  });
  t.after(() => perServer.close());
  const status = await perServer.enable(entry, [entry]);
  assert.equal(status.state, 'off');
  assert.match(status.detail, /shared public address/i);
  assert.equal(perServer.status(entry).address, null);
  await perServer.restore([entry]);
  assert.equal(state.creates, 1, 'no per-PC tunnel was ever created');
});

/** A per-PC playit manager on its own fake account (the PC's personal agent, as v0.7.2 set it up). */
const personalVault = vault();
function personalPlayit(t, root) {
  const account = { tunnels: [], creates: 0 };
  const deps = {
    vault: personalVault, externalAgent: true, adoptKey: async () => KEY, createVisibleMs: 200, pollMs: 5,
    claim: async () => { throw new Error('no approval expected'); }, probe: async () => true,
    api: async (key, route, payload) => {
      if (route === '/v1/agents/rundata') return { agent_id: AGENT };
      if (route === '/v1/tunnels/list') return { tunnels: account.tunnels };
      if (route === '/tunnels/create') {
        const id = `${String(++account.creates).padStart(8, '0')}-1111-4222-8333-444455556666`;
        account.tunnels.push({ id, name: payload.name, tunnel_type: payload.tunnel_type, origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: payload.origin.data.local_ip }, { name: 'local_port', value: String(payload.origin.data.local_port) }] } } },
          connect_addresses: [{ value: payload.tunnel_type === 'minecraft-bedrock' ? { address: `own-bedrock-${account.creates}.ply.gg:19${account.creates}00` } : { address: `own-world-${account.creates}.tun.ply.gg` } }] });
        return { id };
      }
      throw new Error('unexpected playit route ' + route);
    },
  };
  const perServer = new PerServerPublicAddresses(root, deps);
  t.after(() => perServer.close());
  return { perServer, account };
}

async function settled(perServer, entry) {
  for (let i = 0; i < 200; i++) {
    await perServer.refresh(entry, true);
    const status = perServer.status(entry);
    if (['reachable', 'error'].includes(status.state)) return status;
    await sleep(10);
  }
  return perServer.status(entry);
}

test('until the group has a shared address, a group world keeps this PC’s own playit address (the v0.7.2 one)', async (t) => {
  const { root, owner } = await fixture(t);
  // The user's case: a group world from v0.7.2, with no shared address set up yet.
  const entry = (await owner.getState()).servers[0];
  assert.ok(entry.group, 'the world is bound to the group');
  assert.equal(entry.sharedGroupAddress, false, 'no shared address is known for this group');
  const { perServer, account } = personalPlayit(t, path.join(root, 'owner'));
  await perServer.enable({ ...entry, state: 'running' }, [entry]);
  const status = await settled(perServer, { ...entry, state: 'running' });
  assert.equal(status.state, 'reachable', status.detail);
  assert.equal(status.address, 'own-world-1.tun.ply.gg');
  assert.equal(account.creates, 1);
  // After a restart, the saved address of the group world comes back on its own, like every other world's.
  await perServer.close();
  const again = personalPlayit(t, path.join(root, 'owner'));
  again.account.tunnels.push(...account.tunnels); again.account.creates = account.creates;
  await again.perServer.restore([{ ...entry, state: 'running' }]);
  const restored = await settled(again.perServer, { ...entry, state: 'running' });
  assert.equal(restored.address, 'own-world-1.tun.ply.gg', 'the same address after a restart');
  assert.equal(again.account.creates, 1, 'no new tunnel');
  // Bedrock players get this PC's own Bedrock tunnel too, until the group has its shared address.
  const bedrock = await again.perServer.enableBedrock({ ...entry, state: 'running' }, 19132);
  assert.equal(bedrock.state, 'ready', bedrock.detail);
});

test('the shared address is only called verified after Minecraft really answered through it', async (t) => {
  const { owner, peer, relay, state } = await fixture(t);
  await owner.setUpGroupAddress();
  const id = (await owner.getState()).server.id;
  state.reachable = false;
  await owner.startGroup(peer.fingerprint, true);
  const down = await owner.groupAddressStatus(id);
  assert.equal(down.hosting, true);
  assert.equal(down.verifiedAt, null, 'hosting alone is not proof that players can join');
  const { sharedJoinRecord } = await import('../dist/src/core/group-address.js');
  assert.equal(sharedJoinRecord(id, down).reachability, 'unverified');
  state.reachable = true;
  const up = await owner.groupAddressStatus(id);
  assert.ok(Number.isSafeInteger(up.verifiedAt) && up.verifiedAt > 0, 'a real answer through the address verifies it');
  assert.equal(sharedJoinRecord(id, up).reachability, 'verified');
  assert.equal(sharedJoinRecord(id, up, up.verifiedAt + 31_000).reachability, 'unverified', 'an old answer is not a current one');
  assert.equal(sharedJoinRecord(id, up).shared, true, 'the record says it is the group’s one address');
  assert.ok(state.probes.every((target) => target.host === ADDRESS), 'only the group’s own address is probed');
  await owner.stopServer(); await relay.settled();
  const stopped = await owner.groupAddressStatus(id);
  assert.equal(stopped.verifiedAt, null);
});

/** Every file under one PC's group-address folder (the only place the group key may ever live on a PC). */
async function keyFiles(dir) {
  const out = [];
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return out; throw error; }
  for (const entry of entries) {
    const target = path.join(dir, entry.name);
    // The verified playit download (`bin`) holds no secret; everything else counts.
    if (entry.isDirectory()) { if (entry.name !== 'bin') out.push(...await keyFiles(target)); } else out.push(target);
  }
  return out;
}

async function joinedMember(t, options) {
  const context = await fixture(t, options);
  const { owner, member, relay, peer } = context;
  await owner.setUpGroupAddress();
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member', serverId: null });
  await member.claimPendingGroup(peer.fingerprint); await relay.settled();
  return context;
}

test('the group key stays on a PC only while it hosts: after Stop (and after the owner publishes it) it is gone', async (t) => {
  const { root, owner, member, relay, peer } = await joinedMember(t);
  assert.deepEqual(await keyFiles(path.join(root, 'owner', 'group-address')), [], 'once the group holds the key, the owner PC keeps no copy of its own');
  await member.startGroup(peer.fingerprint, true);
  assert.deepEqual((await running(root)).up, ['member']);
  assert.ok((await keyFiles(path.join(root, 'member', 'group-address'))).length, 'the hosting PC holds the vault-encrypted key while it hosts');
  await member.stopServer(); await relay.settled();
  assert.deepEqual((await running(root)).up, []);
  assert.deepEqual(await keyFiles(path.join(root, 'member', 'group-address')), [], 'Stop deletes the key from the PC that hosted');
  assert.equal((await owner.groupAddressStatus()).address, ADDRESS, 'the group keeps its address for the next host');
});

test('setting the group address up again never approves a second agent or creates a second tunnel', async (t) => {
  const { owner, state } = await fixture(t);
  const first = await owner.setUpGroupAddress();
  const again = await owner.setUpGroupAddress();
  assert.equal(again.address, first.address);
  assert.equal(state.approvals, 1);
  assert.equal(state.creates, 1);
});

test('the shared tunnel is re-pointed to the hosting PC’s own Minecraft port when that copy uses a different one', async (t) => {
  const { root, member, relay, peer, state } = await joinedMember(t);
  const memberDir = (await member.getState()).server.serverDir;
  const properties = path.join(memberDir, 'server.properties');
  await writeFile(properties, (await readFile(properties, 'utf8')).replace(`server-port=${PORT}`, `server-port=${PORT + 7}`));
  await member.startGroup(peer.fingerprint, true);
  assert.deepEqual((await running(root)).up, ['member'], 'the address still answers from the hosting PC');
  assert.equal(state.updates.length, 1, 'the group tunnel was re-pointed once, through the playit API');
  assert.equal(state.updates[0].tunnel_id, TUNNEL);
  assert.equal(state.updates[0].local_port, PORT + 7);
  assert.equal(state.updates[0].local_ip, '127.0.0.1');
  assert.equal(state.creates, 1, 'the same tunnel, so the same address: no new tunnel');
  assert.equal((await member.groupAddressStatus()).address, ADDRESS);
  await member.stopServer(); await relay.settled();
});

test('an owner rename reaches every member without anyone re-downloading the world', async (t) => {
  const { owner, member } = await joinedMember(t);
  const ownerId = (await owner.getState()).server.id;
  await owner.renameServer(ownerId, 'Renamed World');
  assert.equal((await owner.getState()).server.name, 'Renamed World');
  // The member just looks at its server page; the group's name is fetched with the group's address.
  await member.groupAddressStatus();
  assert.equal((await member.getState()).server.name, 'Renamed World');
  const memberId = (await member.getState()).server.id;
  await member.renameServer(memberId, 'Member Rename');
  assert.equal((await member.getState()).server.name, 'Member Rename');
  await owner.groupAddressStatus();
  assert.equal((await owner.getState()).server.name, 'Member Rename');
});

test('a PC removed from the group loses any leftover copy of the group key the next time it looks', async (t) => {
  const { root, owner, member, peer } = await joinedMember(t);
  // A leftover from a hosting session that never finished cleanly (for example a power cut while hosting).
  await member.startGroup(peer.fingerprint, true);
  const leftover = await keyFiles(path.join(root, 'member', 'group-address'));
  assert.ok(leftover.length);
  const copies = new Map();
  for (const file of leftover) copies.set(file, await readFile(file));
  await member.stopServer();
  for (const [file, bytes] of copies) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, bytes); }
  await owner.removeFriend(member.identity.fingerprint);
  const view = await member.groupAddressStatus();
  assert.equal(view.address, null, 'a removed PC is shown no group address');
  assert.deepEqual(await keyFiles(path.join(root, 'member', 'group-address')), [], 'removal deletes the leftover key on that PC');
});

test('a PC restarting after an unclean hosting session deletes its leftover group key', async (t) => {
  const { root, member, peer } = await joinedMember(t);
  await member.startGroup(peer.fingerprint, true);
  const leftover = await keyFiles(path.join(root, 'member', 'group-address'));
  const copies = new Map();
  for (const file of leftover) copies.set(file, await readFile(file));
  await member.stopServer();
  for (const [file, bytes] of copies) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, bytes); }
  await member.close();
  const reopened = new SeedHostApplication(path.join(root, 'member'), member.identity, {});
  t.after(() => reopened.close().catch(() => undefined));
  await reopened.open();
  assert.deepEqual(await keyFiles(path.join(root, 'member', 'group-address')), [], 'nothing is hosting after a restart, so no group key stays on disk');
});

test('an always-on PC created by the desktop app can keep the group’s address (its relay gets the app vault)', async (t) => {
  const { AlwaysOnHost } = await import('../dist/src/core/always-on.js');
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'group-address-helper-'));
  const host = new AlwaysOnHost(path.join(root, 'helper'), await createIdentity(), { host: '127.0.0.1', port: 0, gamePorts: [0], discoveryPort: 0, vault: vault() });
  t.after(async () => { await host.close(); await rm(root, { recursive: true, force: true }); });
  await host.enable('Helper group');
  const relay = host.relay;
  const owner = await createIdentity();
  await relay.trust('Owner', owner.fingerprint); await relay.setOwner(owner.fingerprint);
  const peer = { fingerprint: relay.identity.fingerprint, ...relay.endpoint };
  await client.relaySetSharedAddress(owner, peer, { agentId: AGENT, tunnelId: TUNNEL, tunnelName: 'Group', address: ADDRESS, port: PORT }, KEY);
  assert.equal((await client.relaySharedAddress(owner, peer)).address, ADDRESS);
  assert.equal((await readFile(path.join(root, 'helper', 'relay.json'), 'utf8')).includes(KEY), false);
});

test('the desktop app can rename a server through its own window (validated IPC, preload and main wiring)', async () => {
  const { validateCall } = await import('../dist/src/core/ipc-policy.js');
  const url = 'file:///seedhost/index.html', context = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
  const id = 'a'.repeat(32);
  assert.deepEqual(validateCall('renameServer', { id, name: 'Renamed World' }, url, url, context), { id, name: 'Renamed World' });
  for (const bad of [{ id }, { id, name: '' }, { id, name: 'x'.repeat(101) }, { id, name: 'a\u0000b' }, { id: 'nope', name: 'World' }, { id, name: 'World', extra: 1 }]) {
    assert.throws(() => validateCall('renameServer', bad, url, url, context), /name|server id/i);
  }
  const preload = await readFile('apps/desktop/preload.cts', 'utf8');
  assert.match(preload, /'renameServer'/);
  const main = await readFile('apps/desktop/main.ts', 'utf8');
  assert.match(main, /case 'renameServer':return backend\.renameServer\(p\.id,p\.name\)/);
  const renderer = await readFile('apps/desktop/renderer.js', 'utf8');
  assert.match(renderer, /runAction\('renameServer'/);
  assert.doesNotMatch(renderer, /\bprompt\(/, 'renaming uses the app’s own UI, not a native prompt');
  // Confirmed group members (as well as solo owners) can use inline rename; non-members/unconfirmed states are guarded.
  assert.match(renderer, /renameAllowed = Boolean\(renameServer\) && \(!renameServer\.group \|\| memberOfGroup\)/);
  assert.match(renderer, /const memberOfGroup = Boolean\(renameServer\?\.group && context && renameServer\.group\.fingerprint === context && verifiedMember\)/);
});

/** Move only Date.now forward (as tests/relay-stuck-host-recovery.test.mjs does): the relay's ten-minute window. */
function skewClock(t, milliseconds) {
  const realNow = Date.now;
  Date.now = () => realNow() + milliseconds;
  t.after(() => { Date.now = realNow; });
}

test('a hosting PC that loses contact with the group stops the group agent before anyone may take the world over', async (t) => {
  const graceMs = 800;
  const { root, owner, member, relay, peer, overlap } = await joinedMember(t, { memberOptions: { groupLeaseGraceMs: graceMs, groupLeaseCheckMs: 100 } });
  const link = await partitionable(t, relay.endpoint);
  routeThrough(member, peer.fingerprint, link);
  await member.startGroup(peer.fingerprint, true);
  const live = await running(root);
  assert.deepEqual(live.up, ['member']);
  // While contact holds, the lease keeps being confirmed: the agent outlives the grace period many times over.
  await sleep(graceMs * 3);
  assert.deepEqual((await running(root)).pids, live.pids);

  // The member's network to the group's host PC goes away; Minecraft keeps running on it.
  const cutAt = performance.now();
  link.cut();
  await until(async () => (await running(root)).up.length === 0, 15_000, 'the cut-off PC stops the group agent');
  const stoppedAfterMs = performance.now() - cutAt;
  assert.ok(stoppedAfterMs >= graceMs * 0.5, `a brief silence is tolerated (stopped after ${Math.round(stoppedAfterMs)} ms)`);
  assert.ok(stoppedAfterMs < STUCK_HOST_TIMEOUT_MS, 'stopped well before the owner may recover the world');
  // The agent stops first, then the key is deleted.
  await until(async () => (await keyFiles(path.join(root, 'member', 'group-address'))).length === 0, 5_000, 'the cut-off PC deletes the group key');

  // Ten silent minutes later the owner takes the world back and hosts it: only the owner's agent runs.
  skewClock(t, STUCK_HOST_TIMEOUT_MS + 60_000);
  await owner.recoverStuckHosting(true);
  await owner.startGroup(peer.fingerprint, true);
  assert.deepEqual((await running(root)).up, ['owner']);

  // The member's network comes back: the relay names another holder, so the member never restarts the agent.
  link.heal();
  await sleep(1_000);
  assert.deepEqual((await running(root)).up, ['owner']);
  assert.deepEqual((await running(root)).log, ['owner', 'member', 'owner'], 'setup, the cut-off member, then the owner');
  assert.deepEqual(await keyFiles(path.join(root, 'member', 'group-address')), []);
  assert.ok(overlap.max <= 1, `two PCs ran the group agent at once: ${overlap.at}`);
  await owner.stopServer(); await relay.settled();
  assert.deepEqual((await running(root)).up, []);
  // (The cut-off member's own Stop is refused now: its copy is stale, exactly as in relay-stuck-host-recovery.)
});

test('a short network blip keeps the group agent running, and after a longer one it comes back once the lease is confirmed', async (t) => {
  const { root, member, relay, peer, overlap } = await joinedMember(t, { memberOptions: { groupLeaseGraceMs: 1_500, groupLeaseCheckMs: 100 } });
  const link = await partitionable(t, relay.endpoint);
  routeThrough(member, peer.fingerprint, link);
  await member.startGroup(peer.fingerprint, true);
  const first = await running(root);
  assert.deepEqual(first.up, ['member']);
  await sleep(2_000);
  assert.deepEqual((await running(root)).pids, first.pids, 'a confirmed lease keeps the same agent running');

  link.cut(); await sleep(300); link.heal();
  await sleep(2_000);
  assert.deepEqual((await running(root)).pids, first.pids, 'the same agent kept running through a short blip');

  link.cut();
  await until(async () => (await running(root)).up.length === 0, 15_000, 'a long silence stops the agent');
  await until(async () => (await keyFiles(path.join(root, 'member', 'group-address'))).length === 0, 5_000, 'a long silence deletes the key');
  link.heal();
  await until(async () => (await running(root)).up.length === 1, 15_000, 'the agent comes back once this PC holds the lease again');
  const again = await running(root);
  assert.deepEqual(again.up, ['member']);
  assert.notDeepEqual(again.pids, first.pids, 'a fresh agent, started with a freshly fetched key');
  assert.ok(overlap.max <= 1, `two agents ran at once: ${overlap.at}`);
  await member.stopServer(); await relay.settled();
  assert.deepEqual((await running(root)).up, []);
});

test('the lease grace period must stay well inside the relay’s stuck-host window', async () => {
  for (const groupLeaseGraceMs of [0, -1, 1.5, STUCK_HOST_TIMEOUT_MS, STUCK_HOST_TIMEOUT_MS * 2]) {
    assert.throws(() => new SeedHostApplication(path.join(process.env.TMPDIR, 'unused-lease'), {}, { groupLeaseGraceMs }), /grace/i);
  }
});

test('a polling server page never waits on an unreachable group host PC: it shows the last known address at once', async (t) => {
  const { member, relay, peer } = await joinedMember(t);
  const link = await partitionable(t, relay.endpoint);
  routeThrough(member, peer.fingerprint, link);
  const id = (await member.getState()).server.id;
  assert.equal((await member.groupAddressStatus(id)).address, ADDRESS);
  link.hang();
  await sleep(20);
  const started = performance.now();
  const view = await member.groupAddressStatus(id, 10);
  assert.ok(performance.now() - started < 1_000, `the polling read waited ${Math.round(performance.now() - started)} ms on an unreachable PC`);
  assert.equal(view.address, ADDRESS, 'the last known group address stays on the page');
});

test('only the group’s own refusal (removed or disbanded) deletes this PC’s group key, never a network error that mentions “untrusted”', async () => {
  const { groupMembershipRefused } = await import('../dist/src/core/group-address.js');
  assert.equal(groupMembershipRefused('Relay refused: Invite required; untrusted device refused'), true);
  assert.equal(groupMembershipRefused('Relay refused: Invite required; untrusted request refused'), true);
  assert.equal(groupMembershipRefused('Relay refused: This group is permanently disbanded'), true);
  assert.equal(groupMembershipRefused('Relay refused: Invite has been revoked: group disbanded'), true);
  for (const transient of ['self-signed certificate: untrusted root', 'connect ETIMEDOUT 10.0.0.2:47625', 'Server certificate fingerprint does not match the expected pin', 'Invite required (proxy said untrusted)']) {
    assert.equal(groupMembershipRefused(transient), false, transient);
  }
});

test('the group’s address is only reported as hosted for the session that matches the current revision', async (t) => {
  const { owner, relay, peer } = await fixture(t);
  await owner.setUpGroupAddress();
  await owner.startGroup(peer.fingerprint, true);
  assert.equal((await client.relaySharedAddress(owner.identity, peer)).hosting, true);
  // A session left from an earlier revision (for example a host that crashed and is claiming the world again).
  const session = relay.hostSessions.get(owner.identity.fingerprint);
  session.generation -= 1;
  assert.equal((await client.relaySharedAddress(owner.identity, peer)).hosting, false, 'a stale session is not “someone is hosting”');
  session.generation += 1;
  await owner.stopServer(); await relay.settled();
});

test('while the owner sets the group address up, getState says which step it is on; afterwards nothing of the setup is left', async (t) => {
  const { root, owner } = await fixture(t);
  const steps = new Set();
  let done = false;
  const setup = owner.setUpGroupAddress().finally(() => { done = true; });
  while (!done) { const now = (await owner.getState()).groupAddressSetup; if (now?.detail) steps.add(now.detail); await sleep(20); }
  assert.equal((await setup).address, ADDRESS);
  assert.ok([...steps].some((detail) => /playit/i.test(detail)), `a step was shown (${[...steps].join(' / ')})`);
  assert.equal((await owner.getState()).groupAddressSetup, null, 'no step is shown once the setup ended');
  assert.deepEqual(await keyFiles(path.join(root, 'owner', 'group-address')), [], 'the setup’s approved key is gone once the group holds it');
});


// ---- "When the user deletes a server it should also delete the playit.gg agent and tunnel." The user's rule for a
// group: "For a group world I own, the group's address and agent as well". playit's API cannot delete an agent, so the
// group's tunnels are deleted with the group's key and the key is forgotten; a member deleting a copy changes nothing.
const groupTunnelGone = (state) => !state.tunnels.some((entry) => entry.id === TUNNEL);
const cleanupJobs = (root) => readFile(path.join(root, 'owner', 'playit-cleanup.json'), 'utf8').then((text) => JSON.parse(text).jobs, () => []);

test('closing the group (Disband) removes the group’s address from playit.gg and keeps no key for it', async (t) => {
  const { root, owner, relay, peer, state } = await fixture(t);
  await owner.setUpGroupAddress();
  await owner.parkAtRelay(); await relay.settled();
  const result = await owner.disbandGroup((await owner.getState()).server.id, peer.fingerprint);
  assert.equal(result.disbanded, true);
  assert.equal(result.playit?.groupAddress, 'removed');
  assert.ok(groupTunnelGone(state), 'the group’s tunnel was deleted at playit');
  assert.deepEqual(state.deletes, [TUNNEL]);
  assert.deepEqual(await keyFiles(path.join(root, 'owner', 'group-address')).catch(() => []), []);
  assert.deepEqual(await cleanupJobs(root), []);
});

test('playit unreachable while closing the group: the group still closes, and its address is removed after a restart', async (t) => {
  const { root, owner, relay, peer, state, ownerDeps } = await fixture(t);
  await owner.setUpGroupAddress();
  await owner.parkAtRelay(); await relay.settled();
  state.offline = true;
  const result = await owner.disbandGroup((await owner.getState()).server.id, peer.fingerprint);
  assert.equal(result.disbanded, true, 'the group still closes');
  assert.equal(result.playit?.groupAddress, 'pending');
  assert.equal(groupTunnelGone(state), false);
  assert.equal((await cleanupJobs(root)).length, 1, 'the removal is saved for later');
  assert.equal((await readFile(path.join(root, 'owner', 'playit-cleanup.json'), 'utf8')).includes(KEY), false, 'its key is stored encrypted');
  await owner.close();
  // Seed Hosting opens again later, with playit reachable.
  state.offline = false;
  const again = new SeedHostApplication(path.join(root, 'owner'), owner.identity, { groupAddress: ownerDeps });
  try {
    await again.open();
    assert.deepEqual(await again.retryPlayitCleanup(), { removed: 1, waiting: 0 });
    assert.ok(groupTunnelGone(state));
    assert.deepEqual(await cleanupJobs(root), []);
  } finally { await again.close(); }
});

test('a member deleting their copy of a group world never touches the group’s address', async (t) => {
  const { owner, member, relay, peer, state } = await fixture(t);
  await owner.setUpGroupAddress();
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member', serverId: null });
  await member.claimPendingGroup(peer.fingerprint); await relay.settled();
  await member.parkAtRelay(); await relay.settled();
  const before = state.routes.length;
  await member.deleteServer((await member.getState()).server.id);
  assert.equal(state.routes.slice(before).includes('/tunnels/delete'), false);
  assert.equal(groupTunnelGone(state), false);
  assert.equal((await owner.groupAddressStatus()).address, ADDRESS, 'the group keeps its address');
});

test('the owner deleting a group world held on this PC removes the group’s address too', async (t) => {
  const { owner, relay, state } = await fixture(t);
  await owner.setUpGroupAddress();
  await owner.parkAtRelay(); await relay.settled();
  await owner.claimFromRelay(); await relay.settled(); // the world is back on the owner's PC
  assert.equal((await owner.getState()).server.ownership.state, 'owned');
  const result = await owner.deleteServer((await owner.getState()).server.id);
  assert.equal(result?.playit?.groupAddress, 'removed');
  assert.ok(groupTunnelGone(state));
});

test('when the group won’t hand over its address key, deleting the owner’s world says the address was kept', async (t) => {
  const { owner, state } = await fixture(t);
  await owner.setUpGroupAddress();
  // Never handed to the group yet, so the group gives this PC no key for its address: nothing is guessed or removed.
  const result = await owner.deleteServer((await owner.getState()).server.id);
  assert.equal(result?.playit?.groupAddress, 'unknown');
  assert.equal(groupTunnelGone(state), false);
});

// "The same self-healing applies when a dead key is discovered while hosting starts": the group's agent was deleted
// on playit.gg, so the group's saved address can never start again. Before, the owner's Set up button was hidden for
// good (the group "has" an address) and hosting only wrote a log line.
test('the group’s agent deleted on playit.gg: hosting says so, and one owner press sets the address up again and runs it', async (t) => {
  const { root, owner, relay, peer, state } = await fixture(t);
  await owner.setUpGroupAddress();
  await owner.parkAtRelay(); await relay.settled();
  state.agentDeletedAt = state.approvals; state.tunnels.length = 0;
  await owner.startGroup(peer.fingerprint, true);
  t.after(() => owner.stopServer().catch(() => undefined));
  const view = await owner.groupAddressStatus();
  assert.equal(view.needsSetup, true);
  assert.match(view.detail, /deleted on playit\.gg/);
  assert.deepEqual((await running(root)).up, []);
  const set = await owner.setUpGroupAddress();
  assert.equal(state.approvals, 2, 'one new approval');
  assert.equal(set.address, ADDRESS);
  assert.equal(Boolean(set.needsSetup), false);
  assert.deepEqual((await running(root)).up, ['owner'], 'the address runs from the hosting PC again, with no second press');
  await owner.stopServer(); await relay.settled();
});

test('the group’s address deleted on playit.gg while nobody hosts: the PC holding the group notices, owner and member both see it, and one owner press sets it up again', async (t) => {
  const { owner, member, relay, peer, state, ownerDeps } = await fixture(t);
  await owner.setUpGroupAddress();
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member', serverId: null });
  await member.claimPendingGroup(peer.fingerprint); await relay.settled();
  await member.parkAtRelay(); await relay.settled();
  // The PC that holds the group (its relay, normally the owner's PC) watches the group's address with the group's key.
  let now = 0;
  const monitor = new AddressHealthMonitor({ targets: async () => groupHealthTargets([{ fingerprint: relay.identity.fingerprint, holder: relay }], ownerDeps.api), timers: false, now: () => now, confirmMs: 10, intervalMs: 100 });
  await monitor.tick();
  assert.deepEqual(monitor.deleted(), [], 'a working address is left alone');
  state.agentDeletedAt = state.approvals; state.tunnels.length = 0; // the owner deleted the group's agent on playit.gg
  now += 100; await monitor.tick();
  assert.equal((await member.groupAddressStatus()).needsSetup ?? false, false, 'one look is not enough');
  now += 10; await monitor.tick();
  assert.deepEqual(monitor.deleted(), [{ id: 'group:' + relay.identity.fingerprint, what: 'agent' }]);
  const shared = await client.relaySharedAddress(member.identity, peer);
  assert.equal(shared.gone, true, 'the group says its address is gone');
  assert.equal(shared.owner, owner.identity.fingerprint, 'and who can set it up again');
  const ownerView = await owner.groupAddressStatus();
  assert.equal(ownerView.needsSetup, true); assert.equal(ownerView.deleted, true); assert.equal(ownerView.youOwn, true);
  assert.match(ownerView.detail, /deleted on playit\.gg/);
  const memberView = await member.groupAddressStatus();
  assert.equal(memberView.needsSetup, true); assert.equal(memberView.deleted, true); assert.equal(memberView.youOwn, false);
  assert.match(memberView.detail, /owner needs to set it up again/);
  await assert.rejects(member.setUpGroupAddress(), /Only the group owner/);
  // One owner press: a new approval, the group saves it, and everyone sees a working address again.
  const set = await owner.setUpGroupAddress();
  assert.equal(state.approvals, 2, 'one new approval');
  assert.equal(Boolean(set.needsSetup), false);
  assert.equal((await client.relaySharedAddress(member.identity, peer)).gone, false, 'the group’s flag is cleared');
  assert.equal(Boolean((await member.groupAddressStatus()).needsSetup), false);
  now += 100; await monitor.tick();
  assert.deepEqual(monitor.deleted(), []);
});
