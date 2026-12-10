import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

// UI-2 (multi-host audit): a shared world held by another PC, or resting on the always-on PC, must never offer
// "Get my address" / "Disconnect locally" here — that reserved a second, misleading address for the same world.
const RELAY = 'r'.repeat(64), ME = 'm'.repeat(64), PEER = 'p'.repeat(64);
async function card(server, status = {state: 'off', address: null, detail: '', approveUrl: null}, extraState = {}) {
  const source = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('  let publicStatus ='), source.indexOf('  async function refreshAlwaysOn()'));
  const elements = new Map();
  const get = id => { if (!elements.has(id)) elements.set(id, {hidden: false, disabled: false, textContent: '', dataset: {}, handlers: {}, classList: {toggle() {}}, addEventListener(k, v) { this.handlers[k] = v; }, querySelectorAll() { return []; }}); return elements.get(id); };
  const ctx = {state: {deviceId: ME, relay: {fingerprint: RELAY, name: 'Always-on'}, server, ...extraState}, bridgeReady: true, isBusy: () => false, $: get,
    formatEndpoint: (host, port) => `${host}:${port}`,
    setInterval: () => 1, clearInterval() {}, setTimeout() {}, window: {seedhost: {call: async () => status}}, navigator: {clipboard: {writeText: async () => {}}}};
  vm.createContext(ctx); vm.runInContext(block, ctx); await vm.runInContext('refreshPublicAddress()', ctx);
  return get;
}
const world = ownership => ({id: 'a'.repeat(32), playerPort: 25565, state: 'offline', group: {fingerprint: RELAY}, ownership});

test('a shared world hosted by another PC offers no "Get my address" or "Disconnect locally"', async () => {
  const get = await card(world({state: 'transferred', owner: PEER}));
  assert.equal(get('public-title').textContent, 'Hosted on another PC');
  assert.equal(get('public-go').hidden, true);
  assert.equal(get('public-off').hidden, true);
});

test('a shared world resting on the always-on PC explains that Start hosts it here', async () => {
  const get = await card(world({state: 'transferred', owner: RELAY}));
  // Redesign 6/7: the card says it in the group's words (same as Home and Sharing → Group), not "always-on PC".
  assert.equal(get('public-title').textContent, 'Resting with the group');
  assert.match(get('public-detail').textContent, /Press Start server to host it from this PC/);
  assert.equal(get('public-go').hidden, true);
});

// A world pointed at a new group while another group's always-on PC still held it (0.7.3 test builds) is not
// "hosted on another PC": say which group stores it and how to bring it back.
test('a world stored on another group’s always-on PC says so and how to get it back', async () => {
  const OLD = 'o'.repeat(64);
  const get = await card(world({state: 'transferred', owner: OLD}), undefined, {peers: [{name: 'envo_sloth’s group', fingerprint: OLD, host: '127.0.0.1', port: 47627}]});
  assert.equal(get('public-title').textContent, 'Stored with another group');
  assert.match(get('public-detail').textContent, /another hosting group \(envo_sloth’s group · 127\.0\.0\.1:47627\)/);
  // Redesign 7/7: Settings → Relay is gone, so the card names the step that really reconnects the world.
  assert.match(get('public-detail').textContent, /PC that keeps that group online is on.*quit and reopen Seed Hosting here/);
  assert.doesNotMatch(get('public-detail').textContent, /Settings → Relay|relay/i);
  assert.equal(get('public-go').hidden, true);
});

test('a shared world held by this PC keeps the normal address flow', async () => {
  const get = await card(world({state: 'owned', owner: ME}));
  assert.equal(get('public-go').hidden, false);
});

test('the main process refuses to reserve an address for a shared world this PC does not hold', async () => {
  const source = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  const begin = source.indexOf("case 'publicAddressStatus':"), end = source.indexOf("case 'pairAlwaysOn':", begin);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const run = new AsyncFunction('method', 'p', 'backend', 'helpers', 'publicAddress', 'shell', `const syncHolderEndpoint=()=>{};let publicSelectionEpoch=0;switch(method){${source.slice(begin, end)}}`);
  const server = {id: 'a', playerPort: 25565, group: {fingerprint: RELAY}, ownership: {state: 'transferred', owner: PEER}};
  let enables = 0;
  const backend = {getState: async () => ({deviceId: ME, server, servers: [server]})};
  await assert.rejects(run('publicAddressEnable', {id: 'a'}, backend, {runningGamePorts: async () => []}, {enable: async () => { enables++; }}, {}), /not held by this PC/);
  assert.equal(enables, 0);
});
