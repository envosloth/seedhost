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
