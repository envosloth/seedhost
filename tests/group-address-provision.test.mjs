// The group's shared (persistent) playit address, set up end to end against a fake playit modelled on the real API
// and on the open-source playit agent (github.com/playit-cloud/playit-agent):
//
// - playit learns an agent's version only when the RUNNING agent registers itself (agent_core: proto_register with
//   get_version(), sent after its first ping to a tunnel server, a few seconds after it starts). Until then
//   /tunnels/create answers {status:'fail', data:'AgentVersionTooOld'}. That is what the user's first attempt hit
//   ~80 ms after approving the group's brand-new agent.
// - A freshly created tunnel is listed straight away with no connect_addresses and offline_reasons
//   ['PublicAllocationPending'] until playit assigns its address. The user's second attempt gave up on the very first
//   list ("playit has not assigned the group's address yet").
// - A retry after either failure must reuse the agent the owner already approved (and the tunnel already created),
//   not approve another agent and leak the first one on the owner's playit account.
//
// Fake playit API and a native fake agent binary; nothing here touches a real playit account or a real port.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { GroupSharedAddress } from '../dist/src/core/group-address.js';
import { PlayitApiRefusal } from '../dist/src/core/playit-network.js';
import { PublicAddress } from '../dist/src/core/public-address.js';

const KEY = 'c'.repeat(64); // the only key the fake agent accepts
const FINGERPRINT = 'b'.repeat(64);
const PORT = 25581;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const PID_LOG = path.join(process.env.TMPDIR, `group-address-provision-${randomUUID()}.log`);

function vault() {
  const key = randomBytes(32);
  return {
    encrypt(text) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); return Buffer.concat([iv, c.update(text), c.final(), c.getAuthTag()]); },
    decrypt(data) { const c = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12)); c.setAuthTag(data.subarray(-16)); return c.update(data.subarray(12, -16), undefined, 'utf8') + c.final('utf8'); },
  };
}

let agentBytes;
async function agentBinary() {
  agentBytes ??= process.platform === 'win32'
    ? (await import('./windows-agent-fixture.mjs')).windowsAgentFixture({ pidLog: PID_LOG })
    : Promise.resolve(Buffer.from(`#!/bin/sh\nk=c; while [ \${#k} -lt 64 ]; do k="\${k}c"; done\n[ "$(cat "$2")" = "$k" ] || exit 3\nprintf '%s\\t%s\\n' "$2" "$$" >> '${PID_LOG}'\nexec sleep 100000\n`));
  const bytes = await agentBytes;
  const file = process.platform === 'win32' ? 'agent-provision.exe' : 'agent-provision.sh';
  return { url: `https://github.com/playit-cloud/playit-agent/releases/download/v1.0.10/${file}`, sha256: createHash('sha256').update(bytes).digest('hex'), file, bytes };
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; if (error.code === 'EPERM') return true; throw error; }
}

/** Agent processes under `root` that the OS still runs (each fake agent logs "<secret path>\t<pid>" on start). */
function runningAgents(root) {
  let text = '';
  try { text = readFileSync(PID_LOG, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return text.split(/\r?\n/).map((line) => line.split('\t')).filter(([secret, pid]) => secret && /^\d+$/.test(pid ?? '') &&
    !path.relative(root, secret).startsWith('..')).map(([, pid]) => Number(pid)).filter(alive);
}

const refuse = (code) => new PlayitApiRefusal(`playit refused the request (${code}). No existing tunnel was changed.`, code);

/**
 * The owner's playit account. Every approval makes a NEW agent (as playit's claim flow does). An agent counts as
 * checked in (its version known to playit) only once its process has been running for `checkInMs`; a new tunnel's
 * address is assigned only after `assignAfterLists` further looks at the tunnel list.
 */
function playit(root, { checkInMs = 0, assignAfterLists = 0 } = {}) {
  const account = { agents: [], tunnels: [], approvals: 0, refusals: 0, routes: [], checkInMs, assignAfterLists, onlineSince: null, registeredAlive: [] };
  const current = () => account.agents[account.agents.length - 1];
  const agentOnline = () => {
    const up = runningAgents(root).length > 0;
    if (!up) { account.onlineSince = null; return false; }
    account.onlineSince ??= Date.now();
    return Date.now() - account.onlineSince >= account.checkInMs;
  };
  const api = async (key, route, payload) => {
    assert.equal(key, KEY);
    account.routes.push(route);
    const agent = current();
    if (!agent || agent.deleted) throw new PlayitApiRefusal('playit no longer accepts this PC’s agent (InvalidAgentKey): it was deleted or replaced on playit.gg. Approve a new agent. No existing tunnel was changed.', 'InvalidAgentKey');
    if (agentOnline()) agent.registered = true;
    if (route === '/v1/agents/rundata') return { agent_id: agent.id, tunnels: [], pending: [], notices: [], permissions: {} };
    if (route === '/v1/tunnels/list') {
      for (const tunnel of account.tunnels) if (!tunnel.connect_addresses.length && tunnel.listsUntilAssigned-- <= 0) {
        tunnel.connect_addresses = [{ type: 'domain', value: { address: tunnel.assigned } }];
        tunnel.offline_reasons = null;
      }
      return { tunnels: account.tunnels.map(({ listsUntilAssigned, assigned, ...visible }) => structuredClone(visible)) };
    }
    if (route === '/tunnels/create') {
      if (!agent.registered) { account.refusals++; throw refuse('AgentVersionTooOld'); }
      assert.equal(payload.origin.data.agent_id, agent.id, 'the tunnel is made for the group’s own agent');
      const id = randomUUID();
      account.tunnels.push({
        id, name: payload.name, tunnel_type: 'minecraft-java', user_enabled: true, offline_reasons: ['PublicAllocationPending'],
        origin: { type: 'agent', details: { agent_id: agent.id, config_data: { fields: [{ name: 'local_ip', value: payload.origin.data.local_ip }, { name: 'local_port', value: String(payload.origin.data.local_port) }] } } },
        connect_addresses: [], listsUntilAssigned: account.assignAfterLists, assigned: `group-${account.tunnels.length + 1}.tun.ply.gg`,
      });
      account.registeredAlive.push(runningAgents(root).length);
      return { id };
    }
    throw new Error('unexpected playit route ' + route);
  };
  return { account, api, approve: () => { account.approvals++; account.agents.push({ id: randomUUID(), registered: false, deleted: false }); return KEY; } };
}

async function owner(t, options = {}, deps = {}) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'group-provision-'));
  const binary = await agentBinary();
  const fake = playit(root, options);
  const lines = [];
  const address = new GroupSharedAddress(root, FINGERPRINT, {
    vault: vault(), binary: { url: binary.url, sha256: binary.sha256, file: binary.file }, fetchBinary: async () => binary.bytes,
    adoptKey: async () => fake.approve(),
    claim: async () => { throw new Error('the fake approves through adoptKey'); },
    openBrowser: async () => { throw new Error('no browser in this test'); },
    probe: async () => true, api: fake.api, trace: (line) => lines.push(line),
    pollMs: 20, createVisibleMs: 3000, agentReadyMs: 8000, addressReadyMs: 6000, ...deps,
  });
  t.after(async () => { await address.purge().catch(() => undefined); await rm(root, { recursive: true, force: true }); });
  return { root, address, ...fake, lines };
}

test('playit refuses the tunnel until the group’s new agent has checked in: the setup waits for it instead of failing', async (t) => {
  // The user's first attempt: AgentVersionTooOld within ~80 ms of approving the group's brand-new agent.
  const { root, address, account, lines } = await owner(t, { checkInMs: 2500 });
  const { record } = await address.provision(PORT);
  assert.match(record.address, /^group-1\.tun\.ply\.gg$/);
  assert.ok(account.refusals >= 1, 'playit really did refuse while the agent had not checked in yet');
  assert.equal(account.approvals, 1, 'one agent, approved once');
  assert.equal(account.tunnels.length, 1, 'one tunnel');
  assert.deepEqual(account.registeredAlive, [1], 'the group’s agent was running when playit accepted the tunnel');
  assert.match(lines.join('\n'), /waiting for playit to see the group’s agent/i);
  assert.deepEqual(runningAgents(root), [], 'the agent is stopped again after the setup');
});

test('the group’s address appears only after several looks at the tunnel list: the setup keeps checking', async (t) => {
  // The user's second attempt: the tunnel was listed with no address yet, and the setup gave up on the first look.
  const { address, account, lines } = await owner(t, { assignAfterLists: 5 });
  const { record } = await address.provision(PORT);
  assert.equal(record.address, 'group-1.tun.ply.gg');
  assert.equal(account.tunnels.length, 1);
  assert.match(lines.join('\n'), /assigning the group’s address/i);
  assert.match(lines.join('\n'), /tunnel ready: group-1\.tun\.ply\.gg/);
});

test('a retry after a partial failure reuses the approved agent and its tunnel: no second approval, no second tunnel', async (t) => {
  const { address, account } = await owner(t, { assignAfterLists: 1e9 }, { addressReadyMs: 400 });
  const first = await address.provision(PORT).then(() => null, (error) => error);
  assert.ok(first, 'the first attempt failed (playit never assigned the address in time)');
  assert.match(first.message, /press .*again/i, 'the error says what to do next');
  assert.match(first.message, /no new approval|won’t need to approve|without approving/i, 'and that the approval is kept');
  assert.equal(account.tunnels.length, 1);
  // The owner hosts and stops a world in between: that must not throw the approved agent away.
  await address.stopHosting();
  account.tunnels[0].listsUntilAssigned = 2;
  const { record } = await address.provision(PORT);
  assert.equal(record.address, 'group-1.tun.ply.gg', 'the same tunnel, so the same address');
  assert.equal(record.tunnelId, account.tunnels[0].id);
  assert.equal(account.approvals, 1, 'the retry did not approve a second agent');
  assert.equal(account.tunnels.length, 1, 'the retry did not create a second tunnel');
});

test('a retry after playit never saw the agent come online reuses the same approval', async (t) => {
  const { address, account } = await owner(t, { checkInMs: 1e9 }, { agentReadyMs: 400 });
  const first = await address.provision(PORT).then(() => null, (error) => error);
  assert.ok(first);
  assert.doesNotMatch(first.message, /update seed hosting/i, 'not blamed on an old app version');
  assert.match(first.message, /internet/i);
  assert.match(first.message, /press .*again/i);
  assert.equal(account.tunnels.length, 0);
  account.checkInMs = 300;
  const { record } = await address.provision(PORT);
  assert.equal(record.address, 'group-1.tun.ply.gg');
  assert.equal(account.approvals, 1, 'the same agent was used again');
});

test('an approved agent that was deleted on playit.gg before the retry is replaced by exactly one new approval', async (t) => {
  const { address, account } = await owner(t, { assignAfterLists: 1e9 }, { addressReadyMs: 300 });
  await assert.rejects(address.provision(PORT));
  account.agents[0].deleted = true;
  account.assignAfterLists = 0;
  const { record } = await address.provision(PORT);
  assert.equal(account.approvals, 2, 'one new agent replaced the deleted one');
  assert.equal(record.agentId, account.agents[1].id);
  assert.equal(account.tunnels.filter((tunnel) => tunnel.origin.details.agent_id === account.agents[1].id).length, 1);
});

test('the setup shows what it is waiting for while it runs', async (t) => {
  const { address } = await owner(t, { checkInMs: 1500, assignAfterLists: 20 });
  const seen = new Set();
  const provision = address.provision(PORT);
  let done = false; void provision.finally(() => { done = true; }).catch(() => undefined);
  while (!done) { const detail = address.setupStatus()?.detail; if (detail) seen.add(detail); await sleep(5); }
  await provision;
  const text = [...seen].join('\n');
  assert.match(text, /waiting for playit to see the group’s agent/i);
  assert.match(text, /assigning the group’s address/i);
  assert.equal(address.setupStatus(), null, 'nothing is shown once the setup ended');
});

test('this PC’s own address also waits for its new agent to check in instead of failing with “too old”', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'own-provision-'));
  const binary = await agentBinary();
  const fake = playit(root, { checkInMs: 2000 });
  const pa = new PublicAddress(root, {
    vault: vault(), target: () => ({ host: '127.0.0.1', port: PORT }),
    binary: { url: binary.url, sha256: binary.sha256, file: binary.file }, fetchBinary: async () => binary.bytes,
    adoptKey: async () => fake.approve(), claim: async () => { throw new Error('adoptKey only'); },
    api: fake.api, probe: async () => true, pollMs: 20, createVisibleMs: 3000, agentReadyMs: 8000,
  });
  t.after(async () => { await pa.close(); await rm(root, { recursive: true, force: true }); });
  await pa.enable();
  for (let i = 0; i < 1000 && !['reachable', 'error'].includes(pa.status().state); i++) await sleep(10);
  assert.equal(pa.status().state, 'reachable', pa.status().detail);
  assert.ok(fake.account.refusals >= 1);
  assert.equal(fake.account.tunnels.length, 1);
});

test('playit turned the group’s new agent off for being over the account’s agent limit: the setup stops at once and says so', async (t) => {
  // The user's real attempt: the agent log said "agent disabled because the account is over the agent limit" every
  // 30 s while /tunnels/create kept answering AgentVersionTooOld; the setup waited 90 s and blamed the internet.
  const { groupAddressDir, GROUP_AGENT_OVER_LIMIT } = await import('../dist/src/core/group-address.js');
  const log = (root) => path.join(groupAddressDir(root, FINGERPRINT), 'setup', 'public-address', 'agent.log');
  let fakeApi, logRoot;
  const api = async (key, route, payload) => {
    if (route === '/v1/agents/rundata') {
      const now = Date.now(), at = (ms) => new Date(ms).toISOString();
      await mkdir(path.dirname(log(logRoot)), { recursive: true });
      await writeFile(log(logRoot), [`${at(now - 2000)}  INFO playitd::daemon: Starting playitd version=1.0.10`,
        `${at(now - 500)}  ERROR playit_agent_core::agent_control: failed to sign and register error=Fail(AgentDisabledOverLimit)`,
        `${at(now - 500)}  WARN playitd::daemon: agent disabled because the account is over the agent limit error=ApiFail("\\"AgentDisabledOverLimit\\"")`].join('\r\n') + '\r\n');
    }
    return fakeApi(key, route, payload);
  };
  const { root, address, account, api: playitApi } = await owner(t, { checkInMs: 1e9 }, { agentReadyMs: 30_000, api });
  fakeApi = playitApi; // owner() spreads the fake's own api; the address uses the wrapper above
  logRoot = root;
  const begun = Date.now();
  const error = await address.provision(PORT).then(() => null, (failure) => failure);
  assert.ok(error, 'the setup failed');
  assert.equal(error.message, GROUP_AGENT_OVER_LIMIT);
  assert.ok(Date.now() - begun < 15_000, 'it did not wait out the 30 s check-in time');
  assert.ok(account.refusals >= 1, 'it did try to make the address first');
  assert.equal(account.tunnels.length, 0, 'nothing was created');
  assert.equal(account.approvals, 1, 'the approval is kept for the retry');
});

/**
 * The user's real sequence (0.9.0-test.4, playit-approval.log): press 1 → playit turned the group's new agent off
 * (over the account's agent limit); the user deleted agents on playit.gg; press 2 → "reusing the agent approved
 * earlier" → "playit knows the new agent" (playit's rundata still answered for the deleted agent) → the tunnel create
 * failed AgentNotFound; press 3 → InvalidAgentKey. Every press reused the dead key and never reopened the approval.
 */
function deadKeySequence(t, extra = {}) {
  let fakeApi, logRoot, overLimit = true;
  const logFile = async () => path.join((await import('../dist/src/core/group-address.js')).groupAddressDir(logRoot, FINGERPRINT), 'setup', 'public-address', 'agent.log');
  const api = async (key, route, payload) => {
    if (route === '/v1/agents/rundata' && overLimit) {
      const now = Date.now(), at = (ms) => new Date(ms).toISOString(), file = await logFile();
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, [`${at(now - 2000)}  INFO playitd::daemon: Starting playitd version=1.0.10`,
        `${at(now - 500)}  WARN playitd::daemon: agent disabled because the account is over the agent limit error=ApiFail("\\"AgentDisabledOverLimit\\"")`].join('\r\n') + '\r\n');
    }
    return fakeApi(key, route, payload);
  };
  return owner(t, { checkInMs: 1e9 }, { agentReadyMs: 30_000, api, ...extra }).then((fixture) => {
    fakeApi = async (key, route, payload) => {
      const agent = fixture.account.agents[fixture.account.agents.length - 1];
      // A deleted agent: playit's rundata still answers for it for a while, but nothing can be made with it.
      if (agent?.gone) {
        fixture.account.routes.push(route);
        if (route === '/v1/agents/rundata') return { agent_id: agent.id, tunnels: [], pending: [], notices: [], permissions: {} };
        if (route === '/v1/tunnels/list') return { tunnels: [] };
        throw refuse('AgentNotFound');
      }
      return fixture.api(key, route, payload);
    };
    logRoot = fixture.root;
    return { ...fixture, stopOverLimit: () => { overLimit = false; } };
  });
}

test('a saved group key playit no longer knows is thrown away and the approval reopens in the SAME press, ending with a working address', async (t) => {
  const { GROUP_AGENT_OVER_LIMIT } = await import('../dist/src/core/group-address.js');
  const { address, account, lines, stopOverLimit } = await deadKeySequence(t);
  const first = await address.provision(PORT).then(() => null, (failure) => failure);
  assert.equal(first?.message, GROUP_AGENT_OVER_LIMIT, 'press 1: over the agent limit');
  // The user deletes agents on playit.gg, the group's new one included.
  account.agents[0].gone = true;
  stopOverLimit();
  account.checkInMs = 0;
  const { record } = await address.provision(PORT); // press 2: no third press needed
  assert.equal(account.approvals, 2, 'exactly one new approval replaced the deleted agent');
  assert.equal(record.agentId, account.agents[1].id);
  assert.equal(record.address, 'group-1.tun.ply.gg');
  assert.match(lines.join('\n'), /no longer knows the agent approved earlier; approving a new one/);
});

test('a dead group key is replaced at most once per press: no approval loop', async (t) => {
  const { address, account, stopOverLimit } = await deadKeySequence(t, { agentReadyMs: 400 });
  stopOverLimit();
  await assert.rejects(address.provision(PORT)); // the agent never checks in (over limit gone, checkInMs huge)
  account.agents[0].gone = true;
  const approve = account.agents.push.bind(account.agents);
  account.agents.push = (agent) => approve({ ...agent, gone: true }); // every new agent is dead too
  const error = await address.provision(PORT).then(() => null, (failure) => failure);
  assert.ok(error, 'the press ends with an error instead of looping');
  assert.equal(account.approvals, 2, 'one automatic re-approval, never more');
  assert.match(error.message, /AgentNotFound|approve/i);
});

test('a re-approved group agent that playit turns off again shows the over-limit message', async (t) => {
  const { GROUP_AGENT_OVER_LIMIT } = await import('../dist/src/core/group-address.js');
  const { address, account } = await deadKeySequence(t);
  await assert.rejects(address.provision(PORT));
  account.agents[0].gone = true; // still over the limit: the new agent is turned off as well
  const error = await address.provision(PORT).then(() => null, (failure) => failure);
  assert.equal(error?.message, GROUP_AGENT_OVER_LIMIT);
  assert.equal(account.approvals, 2);
});
