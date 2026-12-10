// Redesign 6/7: the world's public address card speaks plainly in every state. It names playit's "too many agents"
// switch-off and links to the page that fixes it, never prints an internal status code, and keeps the old always-on
// and routing words out of the card. The card's block is sliced out of renderer.js and run with stub elements.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const ME = 'm'.repeat(64), RELAY = 'r'.repeat(64), PEER = 'p'.repeat(64);
const OVER_LIMIT = 'playit turned off this PC’s new playit agent because your playit.gg account has more agents than its plan allows. Delete old agents you no longer use at playit.gg/account/agents, then turn the public address on again. Your approval is kept, so you won’t need to approve again.';
const JARGON = /always-on|relay|endpoint|route|binding|rebound|provider|reserved local|helper|Press the button/i;

async function card(status, server = { id: 'a'.repeat(32), playerPort: 25570, state: 'offline', group: null, ownership: { state: 'owned', owner: ME } }, extra = {}) {
  const source = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('  let publicStatus ='), source.indexOf('  async function refreshAlwaysOn()'));
  const elements = new Map(), calls = [];
  const get = id => { if (!elements.has(id)) elements.set(id, { hidden: false, disabled: false, textContent: '', dataset: {}, handlers: {}, classList: { toggle() {} }, addEventListener(kind, handler) { this.handlers[kind] = handler; }, querySelectorAll: () => [], focus() {} }); return elements.get(id); };
  const ctx = { state: { deviceId: ME, relay: { fingerprint: RELAY, name: 'Friends SMP' }, server, ...extra }, bridgeReady: true, isBusy: () => false, $: get, busyLabels: {},
    formatEndpoint: (h, p) => `${h}:${p}`, setInterval: () => 1, clearInterval() {}, setTimeout() {}, navigator: { clipboard: { writeText: async () => {} } },
    window: { seedhost: { call: async (method, payload) => { calls.push({ method, payload }); return method === 'publicAddressStatus' ? status : null; } } } };
  vm.createContext(ctx); vm.runInContext(block, ctx); await vm.runInContext('refreshPublicAddress()', ctx);
  return { get, calls };
}

test('playit switching the agent off for too many agents is named, with a link to the page that fixes it', async () => {
  const { get, calls } = await card({ state: 'error', address: null, approveUrl: null, detail: OVER_LIMIT });
  assert.equal(get('public-title').textContent, 'Your playit.gg account has too many agents');
  assert.match(get('public-detail').textContent, /more agents than its plan allows/);
  assert.match(get('public-detail').textContent, /Remove agents you no longer use/);
  assert.doesNotMatch(get('public-detail').textContent, /Press the button/);
  assert.equal(get('public-go').hidden, false);
  assert.equal(get('public-go').textContent, 'Try again');
  assert.equal(get('public-agents').hidden, false, 'the card offers the playit.gg agents page');
  await get('public-agents').handlers.click();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), { method: 'openSetupLink', payload: { page: 'playit-agents' } }); // the stub runs in another realm
});

test('any other failure has a plain title and its reason once, with Try again and no agents link', async () => {
  const { get } = await card({ state: 'error', address: null, approveUrl: null, detail: 'Minecraft port 25565 is already used by another world on this PC.' });
  assert.equal(get('public-title').textContent, 'Couldn’t set up the address');
  assert.equal(get('public-detail').textContent, 'Minecraft port 25565 is already used by another world on this PC.');
  assert.equal(get('public-go').textContent, 'Try again');
  assert.equal(get('public-agents').hidden, true);
});

test('an internal status code is never printed as the explanation', async () => {
  const { get } = await card({ state: 'off', address: null, approveUrl: null, detail: 'needs-always-on' });
  assert.equal(get('public-title').textContent, 'Let friends join from anywhere');
  assert.doesNotMatch(get('public-detail').textContent, /needs-always-on/);
  assert.match(get('public-detail').textContent, /Minecraft/);
  assert.doesNotMatch(get('public-detail').textContent, JARGON);
});

test('a group world nobody hosts rests with the group, in plain words', async () => {
  const { get } = await card({ state: 'off', address: null, detail: '', approveUrl: null }, { id: 'a'.repeat(32), playerPort: 25565, state: 'offline', group: { fingerprint: RELAY }, ownership: { state: 'transferred', owner: RELAY } });
  assert.equal(get('public-title').textContent, 'Resting with the group');
  assert.match(get('public-detail').textContent, /Press Start server to host it from this PC/);
  assert.doesNotMatch(get('public-detail').textContent, JARGON);
});

test('a world hosted on another PC asks for the host’s address without routing words', async () => {
  const { get } = await card({ state: 'off', address: null, detail: '', approveUrl: null }, { id: 'a'.repeat(32), playerPort: 25565, state: 'offline', group: { fingerprint: RELAY }, ownership: { state: 'transferred', owner: PEER } });
  assert.equal(get('public-title').textContent, 'Hosted on another PC');
  assert.match(get('public-detail').textContent, /ask/i);
  assert.doesNotMatch(get('public-detail').textContent, JARGON);
});

test('address problems found on playit.gg are explained without provider words', async () => {
  for (const readiness of ['missing-binding', 'route-changed']) {
    const { get } = await card({ state: 'reachable', address: null, reservedAddress: null, detail: '', approveUrl: null, readiness });
    assert.doesNotMatch(get('public-detail').textContent, JARGON, readiness);
    assert.match(get('public-detail').textContent, /playit/, readiness);
  }
});

test('the playit.gg agents page is an allowed link, and only that exact page', async () => {
  const [main, policy] = await Promise.all(['../apps/desktop/main.ts', '../src/core/ipc-policy.ts'].map(file => readFile(new URL(file, import.meta.url), 'utf8')));
  assert.match(main, /'playit-agents':'https:\/\/playit\.gg\/account\/agents'/);
  const { validateCall } = await import('../dist/src/core/ipc-policy.js');
  const url = 'file:///trusted/seedhost/index.html', call = (method, payload) => validateCall(method, payload, url, url, { senderId: 9, expectedSenderId: 9, isMainFrame: true });
  assert.deepEqual(call('openSetupLink', { page: 'playit-agents' }), { page: 'playit-agents' });
  assert.throws(() => call('openSetupLink', { page: 'https://playit.gg/account/agents' }), /Invalid/);
  assert.match(policy, /'playit-agents'/);
});

// Redesign 7/7: Always-on 2/2 removed Settings → Relay, so no message may send people there any more.
test('no message points at the removed Settings → Relay control', async () => {
  for (const file of ['../apps/desktop/renderer.js', '../apps/desktop/main.ts', '../src/core/application.ts']) {
    const source = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.equal(source.includes('Settings → Relay'), false, file + ' still points at Settings → Relay');
  }
});

// Redesign 7/7: Multi-host became Sharing → Group (and Recover/Disband live there), so no instruction may send people
// to a "Multi-host" page, tab or button any more.
test('no instruction names the old Multi-host page', async () => {
  const OLD = /Multi-host (page|tab|Start|→)|in Multi-host|server’s Multi-host|multi-host groups|ownership handoffs/;
  for (const file of ['../apps/desktop/index.html', '../apps/desktop/renderer.js', '../apps/desktop/dashboard.js', '../apps/desktop/accounts.js', '../src/core/application.ts']) {
    const source = await readFile(new URL(file, import.meta.url), 'utf8');
    const hit = source.split(/\r?\n/).find(line => OLD.test(line) && !/^\s*(\/\/|\*|<!--)/.test(line));
    assert.equal(hit, undefined, file + ' still says: ' + hit?.trim().slice(0, 160));
  }
});
