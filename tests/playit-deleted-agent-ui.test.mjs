// A deleted playit agent (the user removed every agent on playit.gg) left the address card at "That didn't work …
// Press the button to try again", and Try again kept using the dead key. The card now says what happened and its
// button approves a new agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

async function card(status) {
  const source = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('  let publicStatus ='), source.indexOf('  async function refreshAlwaysOn()'));
  const elements = new Map(), calls = [];
  const get = (id) => { if (!elements.has(id)) elements.set(id, { hidden: false, disabled: false, textContent: '', dataset: {}, handlers: {}, classList: { toggle() {} }, addEventListener(kind, handler) { this.handlers[kind] = handler; }, querySelectorAll: () => [], focus() {} }); return elements.get(id); };
  const ctx = { state: { deviceId: 'm'.repeat(64), relay: null, server: { id: 'a'.repeat(32), playerPort: 25570, state: 'running', group: null, ownership: { state: 'hosting', owner: 'm'.repeat(64) } } },
    bridgeReady: true, isBusy: () => false, $: get, busyLabels: {}, formatEndpoint: (h, p) => `${h}:${p}`,
    setInterval: () => 1, clearInterval() {}, setTimeout() {}, navigator: { clipboard: { writeText: async () => {} } },
    window: { seedhost: { call: async (method, payload) => { calls.push(method); return status; } } } };
  vm.createContext(ctx); vm.runInContext(block, ctx); await vm.runInContext('refreshPublicAddress()', ctx);
  return { get, calls };
}

test('a deleted playit agent is named, and the card’s button approves a new one', async () => {
  const { get, calls } = await card({ state: 'error', address: null, approveUrl: null, readiness: 'agent-failure', repairAction: 'approve-new-agent', detail: 'playit reports the approved agent is missing.' });
  assert.equal(get('public-title').textContent, 'playit no longer has this PC’s agent');
  assert.match(get('public-detail').textContent, /deleted on playit\.gg.*Approve a new playit agent/);
  assert.equal(get('public-go').hidden, false);
  assert.equal(get('public-go').textContent, 'Approve a new playit agent');
  await get('public-go').handlers.click();
  assert.equal(calls.at(-1), 'publicAddressReapprove');
});

test('any other error keeps Try again', async () => {
  const { get, calls } = await card({ state: 'error', address: null, approveUrl: null, detail: 'playit request failed.' });
  assert.equal(get('public-go').textContent, 'Try again');
  await get('public-go').handlers.click();
  assert.equal(calls.at(-1), 'publicAddressEnable');
});

test('the main process and preload allow the new-agent action', async () => {
  const [main, preload, policy] = await Promise.all(['../apps/desktop/main.ts', '../apps/desktop/preload.cts', '../src/core/ipc-policy.ts'].map((file) => readFile(new URL(file, import.meta.url), 'utf8')));
  assert.match(main, /if\(method==='publicAddressReapprove'\)\{[\s\S]*?await publicAddress\.reapprove\(selected,latest\.servers\)/);
  assert.match(preload, /'publicAddressReapprove'/);
  assert.match(policy, /case 'publicAddressReapprove':/);
});
