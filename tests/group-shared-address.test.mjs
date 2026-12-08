import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { PerServerPublicAddresses } from '../dist/src/core/public-address.js';
import * as client from '../dist/src/core/relay-client.js';

// One public playit.gg address per hosting group: the group owner approves ONE dedicated agent, the worlds born
// from that group address are the same everywhere, and the agent itself runs only on the PC that currently holds
// the hosting lease. Fake playit API and fake agent binaries; nothing here touches a real playit account.
const KEY = 'e'.repeat(64);
const AGENT = '9f1b0f18-1f2e-4a5c-9a1f-3f0c8f0d77aa';
const TUNNEL = '493875ca-042a-49ea-87ce-0734209d40f8';
const ADDRESS = 'shared-world.tun.ply.gg';
const PORT = 25577;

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
    creates: 0, adopted: 0, routes: [], approvals: 0, memberApprovals: 0, updates: [],
  };
}

/** A real (fake) playit agent binary: it records every start/stop so overlapping agents are provable. */
async function agentFor(root, label, marker) {
  const script = `#!/bin/sh\nprintf '%s start %s\\n' '${label}' "$$" >> '${marker}'\ntrap 'printf "%s stop %s\\n" "${label}" "$$" >> "${marker}"; exit 0' TERM INT\nwhile :; do sleep 0.2; done\n`;
  await mkdir(path.join(root, 'fake-agent'), { recursive: true });
  const file = `agent-${label}.sh`;
  return { url: `https://github.com/playit-cloud/playit-agent/releases/download/v1.0.10/${file}`, sha256: createHash('sha256').update(script).digest('hex'), file, script };
}

function playitDeps(state, binary, root, { approves = false } = {}) {
  return {
    vault: vault(),
    binary: { url: binary.url, sha256: binary.sha256, file: binary.file },
    fetchBinary: async () => Buffer.from(binary.script),
    // Only the owner approves the group's dedicated agent (stands in for playit's claim page). A member never
    // approves anything and never signs in to playit: it must run the group's agent with the group's key.
    adoptKey: async () => { if (!approves) { state.memberApprovals++; throw new Error('a member was asked to approve a playit agent'); } state.approvals++; return KEY; },
    claim: async () => { state.memberApprovals++; throw new Error('no browser approval expected in this test'); },
    openBrowser: async () => { state.memberApprovals++; throw new Error('no browser approval expected in this test'); },
    probe: async () => true,
    pollMs: 20,
    createVisibleMs: 2000,
    api: async (key, route, payload) => {
      assert.equal(typeof key, 'string');
      state.routes.push(route);
      if (route === '/v1/agents/rundata') return { agent_id: AGENT };
      if (route === '/v1/tunnels/list') return { tunnels: state.tunnels };
      if (route === '/tunnels/create') {
        state.creates++;
        return { id: TUNNEL };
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

function running(marker) {
  return readFile(marker, 'utf8').catch(() => '').then((text) => {
    const up = new Set();
    const log = [];
    for (const line of text.split('\n')) {
      const [, label, , pid] = /^(\S+) (start|stop) (\S+)$/.exec(line.trim()) ?? [];
      if (!label) continue;
      if (line.includes(' start ')) { assert.equal(up.size, 0, `two playit agents ran at once: ${[...up].join(', ')} and ${label}`); up.add(label); log.push(label); }
      else up.delete(label);
    }
    return { up: [...up], log };
  });
}

async function fixture(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'group-address-'));
  const marker = path.join(root, 'agents.log');
  const state = provider();
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { name: 'Owner group', log: () => {}, vault: vault() });
  const ownerBinary = await agentFor(path.join(root, 'owner'), 'owner', marker);
  const memberBinary = await agentFor(path.join(root, 'member'), 'member', marker);
  const ownerDeps = playitDeps(state, ownerBinary, path.join(root, 'owner'), { approves: true });
  const memberDeps = playitDeps(state, memberBinary, path.join(root, 'member'));
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), {
    groupAddress: ownerDeps,
    resolveGroupLaunchProfile: async () => ({ executable: process.execPath, args: [path.resolve('tools/fake-java-server.mjs'), '--lifetime-ms=60000'] }),
  });
  const member = new SeedHostApplication(path.join(root, 'member'), await createIdentity(), {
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
  return { root, relay, owner, member, peer, state, marker };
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
  const { owner, member, relay, peer, marker, state } = await fixture(t);
  await owner.setUpGroupAddress();
  // Setting the address up approves the agent once; it must not stay running while nothing hosts.
  assert.deepEqual((await running(marker)).up, []);
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member', serverId: null });
  await member.claimPendingGroup(peer.fingerprint); await relay.settled();
  await member.parkAtRelay(); await relay.settled();

  await owner.startGroup(peer.fingerprint, true);
  assert.deepEqual((await running(marker)).up, ['owner']);
  assert.equal((await member.groupAddressStatus()).hosting, true);
  await owner.stopServer(); await relay.settled();
  assert.deepEqual((await running(marker)).up, []);

  await member.startGroup(peer.fingerprint, true);
  assert.deepEqual((await running(marker)).up, ['member']);
  assert.equal((await owner.groupAddressStatus()).hosting, true, 'the address follows whoever hosts');
  await member.stopServer(); await relay.settled();
  assert.deepEqual((await running(marker)).up, []);

  await owner.startGroup(peer.fingerprint, true);
  assert.deepEqual((await running(marker)).up, ['owner']);
  await owner.stopServer(); await relay.settled();
  assert.deepEqual((await running(marker)).up, []);
  assert.ok((await running(marker)).log.length >= 4, 'the agent really moved between PCs');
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

test('a group world never gets a second, per-PC playit address of its own', async (t) => {
  const { root, owner, member, relay, peer, state } = await fixture(t);
  await owner.setUpGroupAddress();
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member', serverId: null });
  await member.claimPendingGroup(peer.fingerprint); await relay.settled();
  const entry = (await member.getState()).servers[0];
  assert.ok(entry.group, 'the world is bound to the group');
  const perServer = new PerServerPublicAddresses(path.join(root, 'member-per-server'), {
    vault: vault(), binary: { url: 'https://github.com/playit-cloud/playit-agent/releases/download/v1.0.10/x.sh', sha256: 'a'.repeat(64), file: 'x.sh' },
    fetchBinary: async () => Buffer.from('#!/bin/sh\n'), claim: async () => { throw new Error('no approval'); }, probe: async () => true,
    api: async () => { throw new Error('no provider call is expected for a group world'); },
  });
  t.after(() => perServer.close());
  await assert.rejects(() => perServer.enable(entry, [entry]), /shared public address/i);
  assert.equal(perServer.status(entry).address, null);
  await perServer.restore([entry]);
  assert.equal(state.creates, 1, 'no per-PC tunnel was ever created');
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

async function joinedMember(t) {
  const context = await fixture(t);
  const { owner, member, relay, peer } = context;
  await owner.setUpGroupAddress();
  await owner.parkAtRelay(); await relay.settled();
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'Member', serverId: null });
  await member.claimPendingGroup(peer.fingerprint); await relay.settled();
  return context;
}

test('the group key stays on a PC only while it hosts: after Stop (and after the owner publishes it) it is gone', async (t) => {
  const { root, owner, member, relay, peer, marker } = await joinedMember(t);
  assert.deepEqual(await keyFiles(path.join(root, 'owner', 'group-address')), [], 'once the group holds the key, the owner PC keeps no copy of its own');
  await member.startGroup(peer.fingerprint, true);
  assert.deepEqual((await running(marker)).up, ['member']);
  assert.ok((await keyFiles(path.join(root, 'member', 'group-address'))).length, 'the hosting PC holds the vault-encrypted key while it hosts');
  await member.stopServer(); await relay.settled();
  assert.deepEqual((await running(marker)).up, []);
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
  const { member, relay, peer, marker, state } = await joinedMember(t);
  const memberDir = (await member.getState()).server.serverDir;
  const properties = path.join(memberDir, 'server.properties');
  await writeFile(properties, (await readFile(properties, 'utf8')).replace(`server-port=${PORT}`, `server-port=${PORT + 7}`));
  await member.startGroup(peer.fingerprint, true);
  assert.deepEqual((await running(marker)).up, ['member'], 'the address still answers from the hosting PC');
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
  await assert.rejects(() => member.renameServer(memberId, 'Member Rename'), /owner/i, 'only the group owner names the group’s server');
  assert.equal((await member.getState()).server.name, 'Renamed World');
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
});
