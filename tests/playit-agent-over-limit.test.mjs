// playit turns a newly started agent off when the playit.gg account already has more agents than its plan allows.
// The agent's own log says so every 30 s ("failed to sign and register error=Fail(AgentDisabledOverLimit)" /
// "agent disabled because the account is over the agent limit") while playit's API keeps answering
// AgentVersionTooOld ("not online yet"). The user's group-address setup waited the full minute and a half and then
// blamed the internet connection. Seed Hosting now reads the agent's log while it waits and stops at once with the
// real reason and what to do about it.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { agentLogRefusal, createOnceAgentCheckedIn, AGENT_OVER_LIMIT_HELP } from '../dist/src/core/public-address.js';
import { PlayitApiRefusal } from '../dist/src/core/playit-network.js';

const OVER_LIMIT = [
  'ERROR playit_agent_core::agent_control: failed to sign and register error=Fail(AgentDisabledOverLimit)',
  'WARN playitd::daemon: agent disabled because the account is over the agent limit error=ApiFail("\\"AgentDisabledOverLimit\\"")',
];
const stamp = (ms) => new Date(ms).toISOString().replace('Z', '123Z');
const line = (ms, text) => `${stamp(ms)}  ${text}`;
const start = (ms) => line(ms, 'INFO playitd::daemon: Starting playitd socket_path=Some("x") secret=<hidden> version=1.0.10');

async function logFile(t, lines) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'agent-limit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'agent.log');
  if (lines) await writeFile(file, lines.join('\r\n') + '\r\n');
  return file;
}

test('a recent "over the agent limit" line in the agent log is a definitive refusal with the way out', async (t) => {
  const now = Date.now();
  const file = await logFile(t, [start(now - 40_000), line(now - 35_000, 'ERROR address_selector: failed to ping tunnel server'),
    ...OVER_LIMIT.map((text) => line(now - 30_000, text)), ...OVER_LIMIT.map((text) => line(now - 1_000, text))]);
  const refusal = await agentLogRefusal(file, 'GROUP MESSAGE', now);
  assert.ok(refusal instanceof PlayitApiRefusal);
  assert.equal(refusal.code, 'AgentDisabledOverLimit');
  assert.equal(refusal.message, 'GROUP MESSAGE');
});

test('the agent log is ignored when it has no such line, is missing, or the line is old or from before a restart', async (t) => {
  const now = Date.now();
  assert.equal(await agentLogRefusal(await logFile(t, [start(now - 5_000), line(now - 1_000, 'INFO all good')]), 'x', now), null);
  assert.equal(await agentLogRefusal(await logFile(t, null), 'x', now), null, 'no log yet');
  assert.equal(await agentLogRefusal(await logFile(t, [start(now - 600_000), ...OVER_LIMIT.map((text) => line(now - 300_000, text))]), 'x', now), null,
    'a refusal from minutes ago (the user has since deleted agents) no longer counts');
  assert.equal(await agentLogRefusal(await logFile(t, [start(now - 120_000), ...OVER_LIMIT.map((text) => line(now - 20_000, text)), start(now - 5_000)]), 'x', now), null,
    'only the lines since the agent last started count');
});

test('the plain-English help says what happened and where to fix it', () => {
  assert.match(AGENT_OVER_LIMIT_HELP, /more agents than/i);
  assert.match(AGENT_OVER_LIMIT_HELP, /playit\.gg\/account\/agents/);
  assert.doesNotMatch(AGENT_OVER_LIMIT_HELP, /internet/i, 'not blamed on the internet connection');
});

test('waiting for a new agent to come online stops at once when the agent was turned off for being over the limit', async () => {
  let creates = 0, checks = 0;
  const begun = Date.now();
  const refusal = new PlayitApiRefusal('OVER LIMIT', 'AgentDisabledOverLimit');
  await assert.rejects(createOnceAgentCheckedIn(async () => { creates++; throw new PlayitApiRefusal('not yet', 'AgentVersionTooOld'); }, {
    waitMs: 60_000, pollMs: 20, message: 'internet message',
    refusal: async () => (++checks >= 3 ? refusal : null),
  }), (error) => error === refusal);
  assert.ok(Date.now() - begun < 5_000, 'did not wait out the full minute');
  assert.ok(creates >= 3, 'kept asking until the log showed the refusal');
});

// The end-to-end group setup (real fake-agent process, fake playit API) is in group-address-provision.test.mjs.
