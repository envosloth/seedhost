// The group-address setup's own error line showed Electron's wrapper ("Error invoking remote method 'seedhost:call':
// Error: …") in front of the reason. Only the reason belongs on screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

test('a failed group-address setup shows only the reason, not Electron’s wrapper', async () => {
  const source = await readFile(new URL('../apps/desktop/playit.js', import.meta.url), 'utf8');
  const elements = new Map();
  const get = (id) => { if (!elements.has(id)) elements.set(id, { hidden: false, disabled: false, textContent: '', dataset: { groupOwner: 'true' }, handlers: {}, addEventListener(kind, handler) { this.handlers[kind] = handler; } }); return elements.get(id); };
  const reason = 'The playit window was closed before the approval finished. Press the button again to reopen it.';
  const state = { servers: [{ id: 'a'.repeat(32), active: true, group: { fingerprint: 'r'.repeat(64) } }] };
  const call = async (method) => {
    if (method === 'groupAddressSetup') throw new Error(`Error invoking remote method 'seedhost:call': Error: ${reason}`);
    if (method === 'getState') return state;
    return { connected: false, detail: '' };
  };
  const ctx = { document: { getElementById: get }, window: { seedhost: { call }, addEventListener() {} }, navigator: {}, setInterval: () => 1, String, Array, Boolean };
  vm.createContext(ctx); vm.runInContext(source, ctx);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await get('group-address-setup').handlers.click();
  assert.equal(get('group-address-status').textContent, reason);
});

test('the recovery line on the server page shows only the reason too', async () => {
  const source = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('  async function refreshGroupRecovery()'), source.indexOf('  // Another PC is live-hosting this stopped group world right now'));
  assert.match(block, /recoveryNotice = \(typeof errorMessage === 'function' \? errorMessage\(error\)/);
});

// "The group address feature doesn't do anything visually": the working line was overwritten by the next state read
// within a second, and success only changed one grey line. Progress now stays until the setup ends, and the result
// is shown (Done + the address + a toast).
test('the group-address setup shows progress until it ends, then Done with the address', async () => {
  const source = await readFile(new URL('../apps/desktop/playit.js', import.meta.url), 'utf8');
  const elements = new Map(), listeners = {}, toasts = [];
  const get = (id) => { if (!elements.has(id)) elements.set(id, { hidden: false, disabled: false, textContent: id === 'group-address-setup' ? 'Set up the group’s address…' : '', dataset: { groupOwner: 'true' }, handlers: {}, addEventListener(kind, handler) { this.handlers[kind] = handler; } }); return elements.get(id); };
  const state = { servers: [{ id: 'a'.repeat(32), active: true, group: { fingerprint: 'r'.repeat(64) } }] };
  let finish;
  const call = async (method) => {
    if (method === 'groupAddressSetup') return new Promise((resolve) => { finish = resolve; });
    if (method === 'getState') return state;
    return { connected: false, detail: '' };
  };
  const ctx = { document: { getElementById: get }, navigator: {}, setInterval: () => 1, String, Array, Boolean,
    window: { seedhost: { call }, addEventListener(kind, handler) { listeners[kind] = handler; }, seedToast: (text, kind) => toasts.push([kind, text]), seedLoading: { begin: () => () => {} } } };
  vm.createContext(ctx); vm.runInContext(source, ctx);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const clicked = get('group-address-setup').handlers.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(get('group-address-setup').textContent, 'Waiting for playit…');
  assert.equal(get('group-address-setup').disabled, true);
  assert.match(get('group-address-status').textContent, /sign in, then press Create agent/);
  await listeners['seedhost-state-read']({ detail: state }); // a state read while the setup runs
  assert.match(get('group-address-status').textContent, /sign in, then press Create agent/, 'progress is not overwritten');
  finish({ address: 'group-world.tun.ply.gg', configured: true });
  await clicked;
  assert.match(get('group-address-status').textContent, /^Done: group-world\.tun\.ply\.gg is now the group’s address/);
  assert.equal(get('group-address-value').textContent, 'group-world.tun.ply.gg');
  assert.equal(get('group-address-value').hidden, false);
  assert.deepEqual(toasts.map(([kind]) => kind), ['success']);
  assert.equal(get('group-address-setup').textContent, 'Set up the group’s address…');
});

// "If playit reports the over-limit case again, show the over-limit message with a Manage agents on playit.gg button."
test('an over-limit group-address setup shows a Manage agents on playit.gg button that opens playit’s agents page', async () => {
  const source = await readFile(new URL('../apps/desktop/playit.js', import.meta.url), 'utf8');
  const { GROUP_AGENT_OVER_LIMIT } = await import('../dist/src/core/group-address.js');
  const elements = new Map(), calls = [];
  const get = (id) => { if (!elements.has(id)) elements.set(id, { hidden: id === 'group-address-agents', disabled: false, textContent: '', dataset: { groupOwner: 'true' }, handlers: {}, addEventListener(kind, handler) { this.handlers[kind] = handler; } }); return elements.get(id); };
  const state = { servers: [{ id: 'a'.repeat(32), active: true, group: { fingerprint: 'r'.repeat(64) } }] };
  let failure = GROUP_AGENT_OVER_LIMIT;
  const call = async (method, payload) => {
    calls.push([method, payload]);
    if (method === 'groupAddressSetup') throw new Error(`Error invoking remote method 'seedhost:call': Error: ${failure}`);
    if (method === 'getState') return state;
    return { connected: false, detail: '' };
  };
  const ctx = { document: { getElementById: get }, window: { seedhost: { call }, addEventListener() {} }, navigator: {}, setInterval: () => 1, String, Array, Boolean };
  vm.createContext(ctx); vm.runInContext(source, ctx);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(get('group-address-agents').hidden, true, 'hidden until playit reports the agent limit');
  await get('group-address-setup').handlers.click();
  assert.equal(get('group-address-status').textContent, GROUP_AGENT_OVER_LIMIT);
  assert.equal(get('group-address-agents').hidden, false, 'the button shows with the over-limit message');
  const html = await readFile(new URL('../apps/desktop/index.html', import.meta.url), 'utf8');
  assert.match(html, /<button id="group-address-agents" type="button" class="button" hidden>Manage agents on playit\.gg<\/button>/);
  await get('group-address-agents').handlers.click();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), ['openSetupLink', { page: 'playit-agents' }]);
  failure = 'The playit window was closed before the approval finished. Press the button again to reopen it.';
  await get('group-address-setup').handlers.click();
  assert.equal(get('group-address-agents').hidden, true, 'another failure does not show it');
});

// "The same self-healing applies when a dead key is discovered while hosting starts": the group's agent was deleted on
// playit.gg, so its saved address can never answer. The owner gets the setup button back ("again"); a member sees why.
test('a group address deleted on playit.gg offers the owner “Set up the group’s address again…” and tells a member why', async () => {
  const source = await readFile(new URL('../apps/desktop/playit.js', import.meta.url), 'utf8');
  const detail = 'The group’s address stopped working: its playit agent or tunnel was deleted on playit.gg. The group owner can set it up again.';
  for (const owner of [true, false]) {
    const elements = new Map(), listeners = {};
    const get = (id) => { if (!elements.has(id)) elements.set(id, { hidden: false, disabled: false, textContent: '', dataset: { groupOwner: String(owner) }, handlers: {}, addEventListener(kind, handler) { this.handlers[kind] = handler; } }); return elements.get(id); };
    const state = { servers: [{ id: 'a'.repeat(32), active: true, state: 'running', group: { fingerprint: 'r'.repeat(64) },
      publicJoinAddress: { address: 'group-world.tun.ply.gg', shared: true, hosting: true, reachability: 'unverified', needsSetup: true, detail } }] };
    const call = async (method) => method === 'getState' ? state : { connected: false, detail: '' };
    const ctx = { document: { getElementById: get }, navigator: {}, setInterval: () => 1, String, Array, Boolean,
      window: { seedhost: { call }, addEventListener(kind, handler) { listeners[kind] = handler; } } };
    vm.createContext(ctx); vm.runInContext(source, ctx);
    await listeners['seedhost-state-read']({ detail: state });
    assert.equal(get('group-address-status').textContent, detail);
    assert.equal(get('group-address-value').hidden, true, 'the dead address is not shown as the group’s address');
    assert.equal(get('group-address-setup').hidden, !owner, owner ? 'the owner can set it up again' : 'a member has no setup button');
    if (owner) assert.equal(get('group-address-setup').textContent, 'Set up the group’s address again…');
  }
});
