import test from 'node:test';
import assert from 'node:assert/strict';
import * as publicModule from '../dist/src/core/public-address.js';
import { fixture } from './public-address-per-server.test.mjs';

const KEY = 'c'.repeat(64);

// The one-time playit approval happens once per PC (setup guide); servers created before it get their address
// as soon as it completes, and later servers need no approval at all.
test('one approval per PC publishes servers created while waiting, and never asks again', async t => {
  const f = await fixture(t);
  const a = { id: 'world-a', playerPort: 25565, state: 'stopped' }, servers = [a];
  const opened = [], claims = [];
  let approved = false;
  const deps = { ...f.deps, adoptKey: undefined, pollMs: 5, servers: async () => servers,
    openBrowser: async url => { opened.push(url); },
    claim: async (route, payload) => {
      claims.push(route);
      if (route === '/claim/setup') return { status: 'success', data: approved ? 'UserAccepted' : 'WaitingForUser' };
      return approved ? { status: 'success', data: { secret_key: KEY } } : { status: 'fail', data: 'NotAccepted' };
    } };
  const manager = new publicModule.PerServerPublicAddresses(f.root, deps); t.after(() => manager.close());
  assert.equal(await manager.agentApproved(), false);

  await manager.markPending(a.id); await manager.markPending(a.id);
  assert.deepEqual(await manager.pendingServers(), ['world-a'], 'pending is a set');
  assert.equal(manager.status(a).state, 'off', 'creating a server never starts approval by itself');
  assert.equal(opened.length, 0);

  await manager.connectAgent();
  for (let i = 0; i < 200 && manager.agentStatus().state !== 'approve'; i++) await new Promise(r => setTimeout(r, 5));
  const waiting = manager.agentStatus();
  assert.equal(waiting.state, 'approve');
  assert.match(waiting.approveUrl, /^https:\/\/playit\.gg\/claim\/[a-f0-9]{10}$/);
  assert.deepEqual(opened, [waiting.approveUrl], 'the approval page is opened exactly once');
  assert.equal(f.creates.length, 0, 'no tunnel before approval');

  approved = true;
  await manager.connected();
  assert.equal(await manager.agentApproved(), true);
  for (let i = 0; i < 200 && !manager.status(a).address; i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(manager.status(a).address, 'the waiting server got its address');
  assert.deepEqual(f.creates.map(c => c.origin.data.local_port), [25565]);
  assert.deepEqual(await manager.pendingServers(), []);

  // A later server: published straight away with the saved agent, no second approval.
  const b = { id: 'world-b', playerPort: 25567, state: 'stopped' }; servers.push(b);
  const before = claims.length;
  await manager.enable(b, servers);
  for (let i = 0; i < 200 && !manager.status(b).address; i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(manager.status(b).address);
  assert.notEqual(manager.status(b).address, manager.status(a).address);
  assert.equal(claims.length, before, 'no new claim for later servers');
  assert.equal(opened.length, 1);
  await manager.connectAgent();
  assert.equal(opened.length, 1, 'connecting again after approval opens nothing');
});

test('regional joinmc.link addresses (e.g. *.gl.joinmc.link) are accepted and unsafe hosts are rejected', async t => {
  const f = await fixture(t);
  const api = async (key, route, payload) => {
    const result = await f.deps.api(key, route, payload);
    if (route === '/v1/tunnels/list' && f.tunnels.length) {
      return { tunnels: f.tunnels.map(item => ({ ...item, connect_addresses: [{ value: { address: 'evil.example' } }, { value: { address: 'bad..joinmc.link' } }, { value: { address: 'mossy-hollow.gl.joinmc.link' } }] })) };
    }
    return result;
  };
  const server = { id: 'world-gl', playerPort: 25569, state: 'running' };
  const manager = new publicModule.PerServerPublicAddresses(f.root, { ...f.deps, api });
  t.after(() => manager.close());
  await manager.enable(server, [server]);
  for (let i = 0; i < 200 && manager.status(server).state !== 'reachable'; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(manager.status(server).address, 'mossy-hollow.gl.joinmc.link');
  assert.equal(manager.status(server).joinAddress, 'mossy-hollow.gl.joinmc.link');
});
