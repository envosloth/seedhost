// The group's playit approval window (Set up the group's address…) must belong to the group setup, not to this PC's
// own public address. A shared approval-window watcher keyed on the personal address closed the group's window
// within a second, and the setup then waited up to 15 minutes ("Working: setUpGroupAddress") for an approval that
// could no longer happen.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { GroupSharedAddress } from '../dist/src/core/group-address.js';

const FINGERPRINT = 'a'.repeat(64);
const BYTES = Buffer.from('fake playit agent');
const BINARY = { url: 'https://github.com/playit-cloud/playit-agent/releases/download/v1.0.10/agent-test.exe', sha256: createHash('sha256').update(BYTES).digest('hex'), file: 'agent-test.exe' };
const vault = () => ({ encrypt: (value) => Buffer.from('enc:' + value), decrypt: (value) => value.toString().slice(4) });

async function setup(t, { approve = false, accepted = null, trace = undefined } = {}) {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 'group-approval-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const seen = { opened: [], closed: [], onClosed: null };
  const deps = {
    vault: vault(), binary: BINARY, fetchBinary: async () => BYTES, pollMs: 10, createVisibleMs: 200, probe: async () => true,
    // playit's claim page: pending until the user approves (never, unless `approve`).
    claim: async (route) => route === '/claim/setup'
      ? { status: 'success', data: (accepted ? accepted() : approve) ? 'UserAccepted' : 'WaitingForUserVisit' }
      : { status: 'success', data: { secret_key: randomBytes(32).toString('hex') } },
    api: async (_key, route) => { throw new Error('playit api stopped here on purpose: ' + route); },
    openBrowser: async (url, onClosed) => { seen.opened.push(url); seen.onClosed = onClosed ?? null; },
    closeBrowser: (url) => { seen.closed.push(url); },
    ...(trace ? { trace } : {}),
  };
  return { address: new GroupSharedAddress(root, FINGERPRINT, deps), seen };
}

test('closing the group approval window ends the setup at once with a clear message (no 15-minute wait)', async (t) => {
  const { address, seen } = await setup(t);
  const started = Date.now();
  const provision = address.provision(25565);
  for (let i = 0; i < 200 && !seen.opened.length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(seen.opened.length, 1, 'the approval window opened');
  assert.match(seen.opened[0], /^https:\/\/playit\.gg\/claim\/[a-f0-9]{10}$/);
  assert.equal(typeof seen.onClosed, 'function', 'the group setup is told when its window closes');
  seen.onClosed();
  await assert.rejects(provision, /window was closed/i);
  assert.ok(Date.now() - started < 5000, 'the setup ended promptly');
});

// The user's case: they press Create agent on playit and playit's page closes its own window straight away, before
// the app's next look at the claim. playit has accepted, so the setup must carry on instead of giving up.
test('the setup carries on when playit closes its own window right after the approval', async (t) => {
  let approvedAt = null;
  const { address, seen } = await setup(t, { accepted: () => approvedAt !== null && Date.now() - approvedAt > 30 });
  const provision = address.provision(25565);
  for (let i = 0; i < 200 && !seen.onClosed; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  approvedAt = Date.now(); // playit records the approval (its claim answer lags slightly behind)…
  seen.onClosed();         // …and its page closes the window at once
  await assert.rejects(provision, /stopped here on purpose: \/v1\/agents\/rundata/, 'the approved key was used, not discarded');
});

test('the group setup closes its own approval window once playit has approved', async (t) => {
  const { address, seen } = await setup(t, { approve: true });
  await assert.rejects(address.provision(25565), /stopped here on purpose/);
  assert.equal(seen.opened.length, 1);
  assert.deepEqual(seen.closed, seen.opened, 'the window it opened is closed when the approval step ends');
});

test('the desktop app gives the group setup its own approval window, not the personal address watcher', async () => {
  const main = await readFile(new URL('../apps/desktop/main.ts', import.meta.url), 'utf8');
  const group = /groupAddress:\{vault:[\s\S]*?\}\}\);/.exec(main)?.[0] ?? '';
  assert.ok(group, 'found the group address wiring');
  assert.match(group, /openBrowser:async\s*\(url,onClosed\)=>showPlayitApproval\(url,\{onClosed\}\)/, 'the group window reports its own close');
  assert.match(group, /closeBrowser:url=>closePlayitApproval\(url\)/, 'the group setup closes its own window');
  const show = /function showPlayitApproval\([\s\S]*?\n\}/.exec(main)?.[0] ?? '';
  assert.match(show, /if\(!options\.onClosed\)/, 'only the personal flow is closed by the personal address watcher');
});

// The second time the user tried, the group setup failed again with "window was closed". Another approval request
// (this PC's own address) reused the single approval window and told the group setup its window was gone. Every
// approval now has its own window, so one flow can never close or take over another flow's window.
test('each playit approval gets its own window: one flow can never take over or close another flow’s window', async () => {
  const main = await readFile(new URL('../apps/desktop/main.ts', import.meta.url), 'utf8');
  const show = /function showPlayitApproval\([\s\S]*?\n\}/.exec(main)?.[0] ?? '';
  assert.match(main, /const playitWindows=new Map<string,/, 'windows are kept per approval URL');
  assert.doesNotMatch(show, /superseded/, 'no flow is told its window closed because another flow wanted it');
  assert.match(show, /playitWindows\.get\(url\)/);
  assert.match(main, /function closePlayitApproval\(url:string\):void\{[\s\S]*?playitWindows\.get\(url\)/);
  assert.match(show, /traceApproval\(/, 'window events are written to the approval trace');
});

test('the group setup writes each approval step to a trace (no secrets), so a failure can be explained', async (t) => {
  const lines = [];
  const { address, seen } = await setup(t, { approve: true, trace: (line) => lines.push(line) });
  await assert.rejects(address.provision(25565), /stopped here on purpose/);
  assert.ok(seen.opened.length === 1);
  const text = lines.join('\n');
  assert.match(text, /approval window opened/);
  assert.match(text, /playit: UserAccepted/);
  assert.match(text, /playit handed over the key/);
  assert.match(text, /group address: failed: .*stopped here on purpose/, 'the step that failed is named');
  assert.doesNotMatch(text, /[a-f0-9]{32,}/, 'no keys or full claim codes in the trace');
});
