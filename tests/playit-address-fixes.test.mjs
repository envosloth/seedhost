import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, writeFile, mkdir, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {PublicAddress, PerServerPublicAddresses, tunnelEndpoints} from '../dist/src/core/public-address.js';
import {playitApi, probeMinecraftDetailed, PlayitApiRefusal} from '../dist/src/core/playit-network.js';

// Regression coverage for "I created a server but never got my playit address":
// - verification used DNS only, so a brand-new name (negatively cached for 5 minutes) hid a working address;
// - playit's HTTP 400 refusals were misread as "uncertain", which could lock a server out of an address forever;
// - a freshly created tunnel that playit had not listed yet failed setup;
// - deleting a server left its tunnel (an account slot) and its port reserved forever.

const KEY = 'c'.repeat(64), AGENT = '239a25b9-9377-4d34-be26-94f11ec1813e';
const TUNNEL = '3fa1a54b-3785-41b3-aef4-333d6b6a4a0e';
const vault = {encrypt: v => Buffer.from('encrypted:' + v), decrypt: v => v.toString().slice(10)};
const realShape = (id, name, port, host = 'mcgraw-pleasures.tun.ply.gg') => ({
  id, name, tunnel_type: 'minecraft-java', user_enabled: true, offline_reasons: null,
  origin: {type: 'agent', details: {agent_id: AGENT, config_data: {fields: [{name: 'local_ip', value: '127.0.0.1'}, {name: 'local_port', value: String(port)}]}}},
  // Exactly the v1 list shape playit returned for the user's tunnel (2026-12-07).
  connect_addresses: [
    {type: 'auto', value: {address: host, source: {resource: 'port-allocation', id: TUNNEL}}},
    {type: 'auto', value: {address: '221.ip.gl.ply.gg:43893', source: {resource: 'port-allocation', id: TUNNEL}}},
    {type: 'addr4', value: {address: '147.185.221.221:43893', source: {resource: 'port-allocation', id: TUNNEL}}},
    {type: 'addr6', value: {address: '[2602:fbaf:800::dd]:43893', source: {resource: 'port-allocation', id: TUNNEL}}},
  ],
});
async function scratch(t, prefix) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, prefix));
  t.after(() => rm(root, {recursive: true, force: true, maxRetries: 10, retryDelay: 100}));
  return root;
}
const settle = async pa => { for (let i = 0; i < 400; i++) { const s = pa.status(); if (['reachable', 'reserved', 'error'].includes(s.state)) return s; await new Promise(r => setTimeout(r, 5)); } return pa.status(); };

test('tunnel endpoints come from the real v1 shape: the name plus the numeric addr4 endpoint', () => {
  const endpoints = tunnelEndpoints(realShape(TUNNEL, 'n', 25566));
  assert.deepEqual(endpoints, {hostname: 'mcgraw-pleasures.tun.ply.gg', direct: {host: '147.185.221.221', port: 43893}});
  assert.deepEqual(tunnelEndpoints({connect_addresses: [{type: 'ip4', value: {address: '147.185.221.9', default_port: 4000}}]}).direct, {host: '147.185.221.9', port: 4000});
  for (const address of ['127.0.0.1:25565', '10.0.0.4:5000', '192.168.1.1:80', '147.185.221.221:0', '147.185.221.221:70000', 'evil'])
    assert.equal(tunnelEndpoints({connect_addresses: [{type: 'addr4', value: {address}}]}).direct, null, address);
});

test('verification probes the direct endpoint and reports whether the new name already resolves', async t => {
  const root = await scratch(t, 'pa-direct-');
  const tunnels = [], probes = [];
  const pa = new PublicAddress(root, {vault, externalAgent: true, adoptKey: async () => KEY, claim: async () => { throw Error('claim'); },
    target: () => ({host: '127.0.0.1', port: 25566}), pollMs: 5, createVisibleMs: 200,
    probe: async endpoint => { probes.push(endpoint); return {ok: true, nameReady: false}; },
    api: async (key, route, payload) => {
      if (route === '/v1/agents/rundata') return {agent_id: AGENT};
      if (route === '/v1/tunnels/list') return {tunnels};
      if (route === '/tunnels/create') { tunnels.push(realShape(TUNNEL, payload.name, 25566)); return {id: TUNNEL}; }
      throw Error(route);
    }});
  t.after(() => pa.close());
  await pa.enable();
  const status = await settle(pa);
  assert.equal(status.state, 'reachable');
  assert.equal(status.joinAddress, 'mcgraw-pleasures.tun.ply.gg');
  assert.equal(status.numericAddress, '147.185.221.221:43893');
  assert.equal(status.nameReady, false);
  assert.deepEqual(probes[0].direct, {host: '147.185.221.221', port: 43893});
  assert.equal(probes[0].serverName, 'mcgraw-pleasures.tun.ply.gg');
});

test('a direct endpoint never targets private addresses; without one the DNS path still applies', async () => {
  assert.deepEqual(await probeMinecraftDetailed({host: 'localhost', serverName: 'localhost', port: 22, direct: {host: '127.0.0.1', port: 25565}}), {ok: false, failure: 'dns-failure'});
  const fakeDns = {resolveSrv: async () => { throw Object.assign(Error('nx'), {code: 'ENOTFOUND'}); }, lookup: async () => { throw Object.assign(Error('nx'), {code: 'ENOTFOUND'}); }};
  assert.deepEqual(await probeMinecraftDetailed({host: 'brand-new.tun.ply.gg', serverName: 'brand-new.tun.ply.gg', port: 25565}, fakeDns), {ok: false, failure: 'dns-failure'});
});

test('playit refusals sent with HTTP 400 are definitive, with a plain-English reason', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({status: 'fail', data: 'RequiresVerifiedAccount'}), {status: 400});
    await assert.rejects(playitApi(KEY, '/tunnels/create', {}), error => {
      assert.equal(error instanceof PlayitApiRefusal, true);
      assert.equal(error.code, 'RequiresVerifiedAccount');
      assert.match(error.message, /verify your playit\.gg account/);
      return true;
    });
    globalThis.fetch = async () => new Response(JSON.stringify({status: 'fail', data: 'TunnelNotFound'}), {status: 400});
    await assert.rejects(playitApi(KEY, '/tunnels/delete', {tunnel_id: TUNNEL}), error => error.code === 'TunnelNotFound');
    // Server-side errors stay "uncertain": nothing may be assumed about the outcome.
    globalThis.fetch = async () => new Response('bad gateway', {status: 502});
    await assert.rejects(playitApi(KEY, '/tunnels/create', {}), error => !(error instanceof PlayitApiRefusal) && /uncertain/.test(error.message));
  } finally { globalThis.fetch = original; }
});

test('a tunnel playit lists only after a short delay still binds, with exactly one create', async t => {
  const root = await scratch(t, 'pa-lag-');
  const tunnels = []; let creates = 0, hidden = 3;
  const pa = new PublicAddress(root, {vault, externalAgent: true, adoptKey: async () => KEY, claim: async () => { throw Error('claim'); },
    target: () => ({host: '127.0.0.1', port: 25566}), pollMs: 5, createVisibleMs: 2000, probe: async () => true,
    api: async (key, route, payload) => {
      if (route === '/v1/agents/rundata') return {agent_id: AGENT};
      if (route === '/v1/tunnels/list') return {tunnels: creates && hidden-- > 0 ? [] : tunnels};
      if (route === '/tunnels/create') { creates++; tunnels.push(realShape(TUNNEL, payload.name, 25566)); return {id: TUNNEL}; }
      throw Error(route);
    }});
  t.after(() => pa.close());
  await pa.enable();
  const status = await settle(pa);
  assert.equal(status.state, 'reachable');
  assert.equal(creates, 1);
  const saved = JSON.parse(await readFile(path.join(root, 'public-address', 'playit.json'), 'utf8'));
  assert.equal(saved.tunnelId, TUNNEL);
});

test('a stale uncertain reservation whose name never appeared is reserved again instead of blocking forever', async t => {
  const root = await scratch(t, 'pa-stale-');
  await mkdir(path.join(root, 'public-address'), {recursive: true});
  // A file left by an older build: create outcome unknown, no reservedAt, and playit never listed the name.
  await writeFile(path.join(root, 'public-address', 'playit.json'), JSON.stringify({version: 1, enabled: true, agentId: AGENT,
    encryptedKey: vault.encrypt(KEY).toString('base64'), target: {host: '127.0.0.1', port: 25566}, tunnelName: 'Seed Hosting 6ea608d4-c4b1-44c7-b599-2f6406bd4604'}));
  const tunnels = []; let creates = 0;
  const pa = new PublicAddress(root, {vault, externalAgent: true, adoptKey: async () => KEY, claim: async () => { throw Error('claim'); },
    target: () => ({host: '127.0.0.1', port: 25566}), pollMs: 5, createVisibleMs: 200, probe: async () => true,
    api: async (key, route, payload) => {
      if (route === '/v1/agents/rundata') return {agent_id: AGENT};
      if (route === '/v1/tunnels/list') return {tunnels};
      if (route === '/tunnels/create') { creates++; tunnels.push(realShape(TUNNEL, payload.name, 25566)); return {id: TUNNEL}; }
      throw Error(route);
    }});
  t.after(() => pa.close());
  await pa.enable();
  assert.equal((await settle(pa)).state, 'reachable');
  assert.equal(creates, 1);
});

test('a reservation renamed or re-routed by someone else is never rebound or duplicated', async t => {
  const root = await scratch(t, 'pa-changed-');
  await mkdir(path.join(root, 'public-address'), {recursive: true});
  const name = 'Seed Hosting 6ea608d4-c4b1-44c7-b599-2f6406bd4604';
  await writeFile(path.join(root, 'public-address', 'playit.json'), JSON.stringify({version: 1, enabled: true, agentId: AGENT,
    encryptedKey: vault.encrypt(KEY).toString('base64'), target: {host: '127.0.0.1', port: 25566}, tunnelName: name}));
  const tunnels = [realShape(TUNNEL, name, 30000)]; let creates = 0;
  const pa = new PublicAddress(root, {vault, externalAgent: true, adoptKey: async () => KEY, claim: async () => { throw Error('claim'); },
    target: () => ({host: '127.0.0.1', port: 25566}), pollMs: 5, createVisibleMs: 50, probe: async () => true,
    api: async (key, route) => { if (route === '/v1/agents/rundata') return {agent_id: AGENT}; if (route === '/v1/tunnels/list') return {tunnels}; if (route === '/tunnels/create') { creates++; return {}; } throw Error(route); }});
  t.after(() => pa.close());
  await pa.enable();
  const status = await settle(pa);
  assert.equal(status.state, 'error');
  assert.equal(status.readiness, 'route-changed');
  assert.equal(creates, 0);
});

function perServerFixture(root, {deleteRefused = false} = {}) {
  const tunnels = [], deletes = [];let n = 0;
  const ids = ['493875ca-042a-49ea-87ce-0734209d40f8', '593875ca-042a-49ea-87ce-0734209d40f8', '693875ca-042a-49ea-87ce-0734209d40f8'];
  let servers = [];
  const deps = {vault, externalAgent: true, adoptKey: async () => KEY, claim: async () => { throw Error('claim'); }, probe: async () => true,
    pollMs: 5, createVisibleMs: 200, servers: async () => servers,
    api: async (key, route, payload) => {
      if (route === '/v1/agents/rundata') return {agent_id: AGENT};
      if (route === '/v1/tunnels/list') return {tunnels: tunnels.map(t => structuredClone(t))};
      if (route === '/tunnels/create') { const id = ids[n++]; tunnels.push(realShape(id, payload.name, payload.origin.data.local_port, `server-${n}.tun.ply.gg`)); return {id}; }
      if (route === '/tunnels/delete') {
        deletes.push(payload.tunnel_id);
        if (deleteRefused) throw new PlayitApiRefusal('refused', 'NotAllowed');
        const index = tunnels.findIndex(t => t.id === payload.tunnel_id);
        if (index < 0) throw new PlayitApiRefusal('missing', 'TunnelNotFound');
        tunnels.splice(index, 1); return null;
      }
      throw Error(route);
    }};
  return {deps, tunnels, deletes, setServers: value => { servers = value; }};
}
async function waitAddress(manager, server) {
  for (let i = 0; i < 2000 && !manager.status(server).address && manager.status(server).state !== 'error'; i++) await new Promise(r => setTimeout(r, 5));
  return manager.status(server);
}

test('deleting a server deletes its playit tunnel and frees its port for the next server', async t => {
  const root = await scratch(t, 'pa-release-');
  const f = perServerFixture(root);
  const manager = new PerServerPublicAddresses(root, f.deps); t.after(() => manager.close());
  const a = {id: 'a', playerPort: 25565, state: 'running'}, b = {id: 'b', playerPort: 25565, state: 'offline'};
  f.setServers([a]);
  await manager.enable(a, [a]);
  assert.ok((await waitAddress(manager, a)).address);
  // The world is deleted: before the fix its route stayed reserved forever.
  f.setServers([b]);
  await assert.rejects(manager.assertCanStart(b), /reserv/i);
  const result = await manager.release('a');
  assert.equal(result.released, true);
  assert.equal(f.tunnels.length, 0);
  assert.deepEqual(f.deletes.length, 1);
  await manager.assertCanStart(b);
  assert.equal(await manager.newServerPort('c', []), 25565);
  const left = await readdir(path.join(root, 'public-servers')).catch(() => []);
  assert.deepEqual(left, []);
});

test('a deletion playit refuses keeps the reservation, so no other world can inherit the route', async t => {
  const root = await scratch(t, 'pa-release-refused-');
  const f = perServerFixture(root, {deleteRefused: true});
  const manager = new PerServerPublicAddresses(root, f.deps); t.after(() => manager.close());
  const a = {id: 'a', playerPort: 25565, state: 'running'}, b = {id: 'b', playerPort: 25565, state: 'offline'};
  f.setServers([a]);
  await manager.enable(a, [a]);
  assert.ok((await waitAddress(manager, a)).address);
  f.setServers([b]);
  await assert.rejects(manager.release('a'), /refused/);
  assert.equal(f.tunnels.length, 1);
  await assert.rejects(manager.assertCanStart(b), /reserv/i);
});

test('startup cleanup removes only addresses whose server no longer exists', async t => {
  const root = await scratch(t, 'pa-orphans-');
  const f = perServerFixture(root);
  let manager = new PerServerPublicAddresses(root, f.deps);
  const keep = {id: 'keep', playerPort: 25566, state: 'offline'}, gone = {id: 'gone', playerPort: 25565, state: 'offline'};
  f.setServers([keep, gone]);
  await manager.enable(gone, [keep, gone]); assert.ok((await waitAddress(manager, gone)).address);
  await manager.enable(keep, [keep, gone]); assert.ok((await waitAddress(manager, keep)).address);
  await manager.close();
  // "gone" was deleted by an older build that never removed its tunnel.
  f.setServers([keep]);
  manager = new PerServerPublicAddresses(root, f.deps); t.after(() => manager.close());
  await manager.restore([keep]);
  const results = await manager.releaseOrphans(['keep']);
  assert.deepEqual(results.map(r => [r.serverId, r.released]), [['gone', true]]);
  assert.deepEqual(f.tunnels.map(t => t.origin.details.config_data.fields[1].value), ['25566']);
  const remaining = await readdir(path.join(root, 'public-servers'));
  assert.deepEqual(remaining, [createHash('sha256').update('keep').digest('hex')]);
  assert.equal(await manager.newServerPort('new', [25566]), 25565);
  // Let the restored binding's background check finish before the scratch root is removed.
  assert.ok((await waitAddress(manager, keep)).address);
  await manager.close();
});
