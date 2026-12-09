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
