import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';

// One fake playit agent per platform, as in group-shared-address.test.mjs: it logs "<secret path>\t<pid>" when it
// accepts the key, then keeps running until it is stopped.
async function agentBytes(pidLog) {
  if (process.platform === 'win32') return (await import('./windows-agent-fixture.mjs')).windowsAgentFixture({ pidLog });
  return Buffer.from(`#!/bin/sh\nk=c; while [ \${#k} -lt 64 ]; do k="\${k}c"; done\n[ "$(cat "$2")" = "$k" ] || exit 3\nprintf '%s\\t%s\\n' "$2" "$$" >> '${pidLog}'\nexec sleep 100000\n`);
}

// A nightly scheduled restart of a group world must bring the group's shared address back with the server; otherwise
// nobody can join until the host notices and restarts it by hand.
const fixture = path.resolve('tools/fake-java-server.mjs');
const KEY = 'c'.repeat(64), AGENT = '9f1b0f18-1f2e-4a5c-9a1f-3f0c8f0d77aa', TUNNEL = '493875ca-042a-49ea-87ce-0734209d40f8', ADDRESS = 'shared-world.tun.ply.gg';
const PORT = 25579;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function vault() {
  const key = randomBytes(32);
  return {
    encrypt(text) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); return Buffer.concat([iv, c.update(text), c.final(), c.getAuthTag()]); },
    decrypt(data) { const c = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12)); c.setAuthTag(data.subarray(-16)); return c.update(data.subarray(12, -16), undefined, 'utf8') + c.final('utf8'); },
  };
}
function provider() {
  return { tunnels: [{ id: TUNNEL, name: 'Group shared address', tunnel_type: 'minecraft-java', user_enabled: true, offline_reasons: null,
    origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: String(PORT) }] } } },
    connect_addresses: [{ value: { address: ADDRESS } }] }], creates: 0, approvals: 0 };
}
function agentFor(bytes) {
  const file = process.platform === 'win32' ? 'agent-owner.exe' : 'agent-owner.sh';
  return { url: `https://github.com/playit-cloud/playit-agent/releases/download/v1.0.10/${file}`, sha256: createHash('sha256').update(bytes).digest('hex'), file, bytes };
}
function playitDeps(state, binary) {
  return {
    vault: vault(), binary: { url: binary.url, sha256: binary.sha256, file: binary.file }, fetchBinary: async () => binary.bytes,
    adoptKey: async () => { state.approvals++; return KEY; },
    claim: async () => { throw new Error('no browser approval expected'); },
    openBrowser: async () => { throw new Error('no browser approval expected'); },
    probe: async () => true, pollMs: 20, createVisibleMs: 2000,
    api: async (key, route, payload) => {
      if (route === '/v1/agents/rundata') return { agent_id: AGENT };
      if (route === '/v1/tunnels/list') return { tunnels: state.tunnels };
      if (route === '/tunnels/create') { state.creates++; return { id: TUNNEL }; }
      if (route === '/tunnels/update') { state.tunnels[0].origin.details.config_data.fields = [{ name: 'local_ip', value: payload.local_ip }, { name: 'local_port', value: String(payload.local_port) }]; return {}; }
      if (route === '/tunnels/delete') return null;
      throw new Error('unexpected playit route ' + route);
    },
  };
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { if (e.code === 'ESRCH') return false; if (e.code === 'EPERM') return true; throw e; } }
function agentsUp(root, PID_LOG) {
  let text = ''; try { text = readFileSync(PID_LOG, 'utf8'); } catch {}
  const started = text.split(/\r?\n/).map(l => l.split('\t')).filter(([s, p]) => s && /^\d+$/.test(p ?? '')).map(([s, p]) => ({ label: path.relative(root, s).split(path.sep)[0], pid: Number(p) }));
  return { log: started.map(a => a.label), up: started.filter(a => alive(a.pid)).map(a => a.label) };
}

test('a scheduled restart of a group world brings the group address back up', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'sh-group-restart-'));
  const PID_LOG = path.join(root, 'agents.log');
  let owner, relay;
  t.after(async () => {
    if (owner?.process?.pid) await owner.process.forceStop().catch(() => undefined);
    await owner?.close().catch(() => undefined);
    await relay?.close().catch(() => undefined);
    await sleep(300);
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
  });
  const state = provider();
  relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { name: 'Owner group', log: () => {}, vault: vault() });
  const ownerDeps = playitDeps(state, agentFor(await agentBytes(PID_LOG)));
  owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), {
    groupAddress: ownerDeps,
    resolveGroupLaunchProfile: async () => ({ executable: process.execPath, args: [fixture, '--lifetime-ms=60000'] }),
  });
  await relay.open(); await relay.listen({ host: '127.0.0.1', port: 0 }); await owner.open();
  await relay.trust('Owner', owner.identity.fingerprint); await relay.setOwner(owner.identity.fingerprint);
  const peer = { fingerprint: relay.identity.fingerprint, ...relay.endpoint };
  await owner.addPeer({ name: 'group relay', ...peer });
  const source = path.join(root, 'The Shared World');
  await mkdir(source);
  await writeFile(path.join(source, 'server.properties'), `server-port=${PORT}\nmax-players=8\nmotd=The Shared World\nonline-mode=true\n`);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: peer.fingerprint, parkOnStop: false });
  await owner.setUpGroupAddress();
  await owner.parkAtRelay(); await relay.settled();
  await owner.claimFromRelay(); await relay.settled();
  await owner.startGroup(peer.fingerprint, true);
  await sleep(500);
  assert.equal(agentsUp(root, PID_LOG).up.length, 1, 'the group address agent runs while hosting');
  const id = (await owner.getState()).server.id;
  const saved = await owner.saveServerSchedule(id, { name: 'Nightly', action: 'restart', intervalMinutes: 1440, dailyTime: '04:00', warnSeconds: 0, enabled: true });
  await owner.runServerSchedule(id, saved.find((job) => job.action === 'restart').id);
  await sleep(800);
  assert.equal((await owner.getState()).server.state, 'running');
  assert.equal(agentsUp(root, PID_LOG).up.length, 1, 'the group address agent is running again after the restart: ' + JSON.stringify(agentsUp(root, PID_LOG)));
});
