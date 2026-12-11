import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// What a group world's address card says. A group with its one shared address shows that address on every member's
// PC. A group without one (every group from before v0.7.3) keeps this PC's own playit address, and the card says
// plainly what that means for friends when another member hosts.
const RELAY = 'r'.repeat(64), ME = 'm'.repeat(64), PEER = 'p'.repeat(64);
const SHARED = 'group-world.tun.ply.gg', OWN = 'own-world.tun.ply.gg';

async function card(server, status) {
  const source = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('  let publicStatus ='), source.indexOf('  async function refreshAlwaysOn()'));
  const elements = new Map();
  const get = id => { if (!elements.has(id)) elements.set(id, { hidden: false, disabled: false, textContent: '', dataset: {}, handlers: {}, classList: { toggle() {} }, addEventListener(k, v) { this.handlers[k] = v; }, querySelectorAll() { return []; } }); return elements.get(id); };
  const ctx = { state: { deviceId: ME, relay: { fingerprint: RELAY, name: 'Always-on' }, server }, bridgeReady: true, isBusy: () => false, $: get,
    setInterval: () => 1, clearInterval() {}, setTimeout() {}, window: { seedhost: { call: async () => status } }, navigator: { clipboard: { writeText: async () => {} } } };
  vm.createContext(ctx); vm.runInContext(block, ctx); await vm.runInContext('refreshPublicAddress()', ctx);
  return get;
}
const world = (ownership, state = 'offline') => ({ id: 'a'.repeat(32), playerPort: 25570, state, group: { fingerprint: RELAY }, ownership });
const sharedStatus = (extra = {}) => ({ state: 'reserved', address: SHARED, reservedAddress: SHARED, joinAddress: null, detail: '', approveUrl: null, readiness: 'reserved', groupShared: true, hosting: true, ...extra });

test('a member whose group world is hosted elsewhere sees the group’s one address, the same as everyone', async () => {
  const get = await card(world({ state: 'transferred', owner: PEER }), sharedStatus());
  assert.equal(get('public-live').hidden, false);
  assert.equal(get('public-value').textContent, SHARED);
  assert.match(get('public-title').textContent, /group/i);
  assert.match(get('public-detail').textContent, /same address/i);
  assert.equal(get('public-go').hidden, true, 'no second, personal address is offered');
  assert.equal(get('public-off').hidden, true);
});

test('the group’s address is only called open to friends once Minecraft answered through it', async () => {
  const unverified = await card(world({ state: 'hosting', owner: ME }, 'running'), sharedStatus());
  assert.doesNotMatch(unverified('public-title').textContent, /open to friends/i);
  assert.match(unverified('public-detail').textContent, /not answered|checks again|checking/i);
  const verified = await card(world({ state: 'hosting', owner: ME }, 'running'), sharedStatus({ state: 'reachable', joinAddress: SHARED, readiness: 'verified' }));
  assert.match(verified('public-title').textContent, /open to friends/i);
  assert.equal(verified('public-value').textContent, SHARED);
});

test('a group world without a shared address keeps this PC’s own address and says what members will see', async () => {
  const get = await card(world({ state: 'owned', owner: ME }), { state: 'reserved', address: OWN, reservedAddress: OWN, detail: '', approveUrl: null, readiness: 'reserved' });
  assert.equal(get('public-value').textContent, OWN, 'the v0.7.2 address is still shown');
  assert.match(get('public-detail').textContent, /this PC’s own address/i);
  assert.match(get('public-detail').textContent, /another member hosts/i);
  assert.match(get('public-detail').textContent, /group owner can set up one address/i);
});

test('the group-address panel never presents this PC’s own address as the group’s shared one', async () => {
  const elements = new Map();
  const get = id => { if (!elements.has(id)) elements.set(id, { textContent: '', dataset: {}, hidden: false, disabled: false, handlers: {}, addEventListener(k, v) { this.handlers[k] = v; } }); return elements.get(id); };
  let row = { id: 'a', active: true, group: { fingerprint: RELAY }, publicJoinAddress: { address: OWN, reachability: 'verified', source: 'playit', targetServerId: 'a' } };
  const ctx = { document: { getElementById: get, addEventListener() {} }, navigator: { clipboard: { writeText: async () => {} } }, setInterval: () => 0,
    window: { addEventListener() {}, seedhost: { call: async (method) => method === 'getState' ? { servers: [row] } : { connected: false, state: 'off' } } } };
  vm.runInNewContext(await readFile(new URL('../apps/desktop/playit.js', import.meta.url), 'utf8'), ctx);
  await new Promise((resolve) => setImmediate(resolve)); await new Promise((resolve) => setImmediate(resolve));
  assert.equal(get('group-address-value').textContent, '', 'a personal address is not the group’s');
  assert.match(get('group-address-status').textContent, /No public address is shared with this group yet/);
  assert.match(get('group-address-status').dataset.hint, /own address/i, 'hover hint explains which address friends use meanwhile');
});

test('the main process shows the group’s address on the Server page, and the server card uses the probe verdict', async () => {
  const source = await readFile(new URL('../apps/desktop/main.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /reachability:shared\.hosting\?'verified'/, 'hosting alone is never reported as verified');
  assert.match(source, /sharedJoinRecord\(entry\.id,/);
  assert.match(source, /groupShared:true/);
  // Bedrock: a group world without a shared address gets this PC's own Bedrock tunnel, on both Start paths.
  assert.doesNotMatch(source, /if\(!entry\|\|entry\.group\|\|!port\)return;/);
  const startGroup = source.slice(source.indexOf("case 'startGroup':{"), source.indexOf("case 'claimPendingGroup':"));
  assert.match(startGroup, /publishBedrock\(world\.id\)/);
});

test('getState: a group world’s shared address is the same for a member, and verified only by a real answer', async () => {
  const source = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  const { sharedJoinRecord } = await import('../dist/src/core/group-address.js');
  const begin = source.indexOf("case 'getState':"), end = source.indexOf("case 'groupAddressSetup':", begin);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const run = new AsyncFunction('backend', 'helperForSelected', 'helpers', 'onboardingChecks', 'publicAddress', 'app', 'appNotice', 'incomingHandoff', 'sharedJoinRecord',
    `const syncHolderEndpoint=()=>{};switch('getState'){${source.slice(begin, end)}}`);
  const entry = { id: 'b', active: true, playerPort: 25567, state: 'offline', group: { fingerprint: RELAY }, sharedGroupAddress: true, ownership: { state: 'transferred', owner: PEER } };
  const view = { configured: true, address: SHARED, port: 25567, hosting: true, detail: '', verifiedAt: null };
  const go = () => run({ getState: async () => ({ deviceId: ME, servers: [entry], onboarding: {} }), groupAddressStatus: async () => view },
    async () => ({ status: async () => ({}) }), { runningGamePorts: async () => [] }, () => ({ ready: 'incomplete' }),
    { agentApproved: async () => true, status: () => ({ state: 'off', address: null }), bedrockStatus: () => ({ state: 'off' }) }, { getVersion: () => '0.7.3' }, null, { status: () => null }, sharedJoinRecord);
  let record = (await go()).servers[0].publicJoinAddress;
  assert.equal(record.address, SHARED);
  assert.equal(record.shared, true);
  assert.equal(record.reachability, 'unverified', 'someone hosting is not proof that friends can join');
  view.verifiedAt = Date.now();
  record = (await go()).servers[0].publicJoinAddress;
  assert.equal(record.reachability, 'verified');
});

test('the server card shows the group’s shared address on a member’s PC too (it is the same everywhere)', async () => {
  const source = await readFile(new URL('../apps/desktop/dashboard.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('  const validJoinAddress ='), source.indexOf('  let addressCopyToken ='));
  const el = (tag, cls, text = '') => ({ tag, cls, textContent: text, dataset: {}, children: [], append(...nodes) { this.children.push(...nodes); }, setAttribute() {} });
  const ctx = { state: { deviceId: ME }, el, button: (text, cls) => el('button', cls, text) };
  vm.createContext(ctx); vm.runInContext(block + '\n;globalThis.joinAddressRow = joinAddressRow;', ctx);
  const text = (row) => row.children.map((node) => node.textContent).join(' | ');
  const remote = { id: 'b', name: 'Sigma', state: 'offline', group: { fingerprint: RELAY }, ownership: { state: 'transferred', owner: PEER } };
  const shared = ctx.joinAddressRow({ ...remote, publicJoinAddress: { address: SHARED, reachability: 'verified', source: 'playit', targetServerId: 'b', shared: true, hosting: true } });
  assert.match(text(shared), new RegExp(SHARED.replace(/\./g, '\\.')));
  assert.match(text(shared), /Friends can join now/);
  const waiting = ctx.joinAddressRow({ ...remote, publicJoinAddress: { address: SHARED, reachability: 'unverified', source: 'playit', targetServerId: 'b', shared: true, hosting: true } });
  assert.doesNotMatch(text(waiting), /Start the server/, 'someone else hosts: this PC is not asked to start it');
  const own = ctx.joinAddressRow({ ...remote, publicJoinAddress: { address: OWN, reachability: 'verified', source: 'playit', targetServerId: 'b' } });
  assert.doesNotMatch(text(own), new RegExp(OWN.replace(/\./g, '\\.')), 'this PC’s own address is never shown for a world hosted elsewhere');
});

test('getState reads the group of every group world, so an owner rename reaches worlds that are not selected', async () => {
  const source = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  const { sharedJoinRecord } = await import('../dist/src/core/group-address.js');
  const begin = source.indexOf("case 'getState':"), end = source.indexOf("case 'groupAddressSetup':", begin);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const run = new AsyncFunction('backend', 'helperForSelected', 'helpers', 'onboardingChecks', 'publicAddress', 'app', 'appNotice', 'incomingHandoff', 'sharedJoinRecord',
    `const syncHolderEndpoint=()=>{};switch('getState'){${source.slice(begin, end)}}`);
  const solo = { id: 's', active: true, playerPort: 25570, state: 'offline', group: null };
  const grouped = { id: 'g', active: false, playerPort: 25571, state: 'offline', group: { fingerprint: RELAY }, sharedGroupAddress: false };
  const asked = [];
  await run({ getState: async () => ({ deviceId: ME, servers: [solo, grouped], onboarding: {} }), groupAddressStatus: async (id) => { asked.push(id); return { configured: false, address: null, port: null, hosting: false, detail: '' }; } },
    async () => ({ status: async () => ({}) }), { runningGamePorts: async () => [] }, () => ({ ready: 'incomplete' }),
    { agentApproved: async () => true, status: () => ({ state: 'off', address: null }), bedrockStatus: () => ({ state: 'off' }) }, { getVersion: () => '0.7.3' }, null, { status: () => null }, sharedJoinRecord);
  assert.deepEqual(asked, ['g'], 'the group world is read (cached, never waiting) even when another world is selected');
});

test('the hosting PC publishes the group’s verified shared address to members (the hosting banner shows it)', async () => {
  const source = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  const { sharedJoinRecord } = await import('../dist/src/core/group-address.js');
  const begin = source.indexOf('function activeHostedJoin('), end = source.indexOf('function publishHolderEndpoint(', begin);
  const make = new Function('publicAddress', 'backend', 'sharedJoinRecord', `${source.slice(begin, end)};return activeHostedJoin;`);
  const entry = { id: 'g', state: 'running', playerPort: 25570, group: { fingerprint: RELAY }, sharedGroupAddress: true };
  let view = { configured: true, address: SHARED, port: 25570, hosting: true, detail: '', verifiedAt: Date.now() };
  const own = { status: () => ({ joinAddress: OWN, verifiedAt: Date.now() }) };
  const join = make(own, { cachedGroupAddressStatus: () => view }, sharedJoinRecord);
  assert.deepEqual(join({ servers: [entry] }, []), { serverId: 'g', address: SHARED, verifiedAt: view.verifiedAt });
  view = { ...view, verifiedAt: null };
  assert.equal(join({ servers: [entry] }, []), null, 'an unverified address is not published as the join address');
  // A group world without a shared address keeps publishing this PC's own verified address, as before.
  assert.equal(join({ servers: [{ ...entry, sharedGroupAddress: false }] }, []).address, OWN);
});

// While the owner's setup runs it can wait on playit for a minute or two (the new agent coming online, then the
// address being assigned). The panel shows the step it is on, not one fixed sentence.
test('the group-address panel shows what the running setup is waiting for', async () => {
  const elements = new Map(), handlers = {};
  const get = id => { if (!elements.has(id)) elements.set(id, { textContent: '', hidden: false, disabled: false, dataset: {}, handlers: {}, addEventListener(k, v) { this.handlers[k] = v; } }); return elements.get(id); };
  get('group-address').dataset.groupOwner = 'true';
  const row = { id: 'a', active: true, group: { fingerprint: RELAY }, publicJoinAddress: null };
  let finish;
  const ctx = { document: { getElementById: get, addEventListener() {} }, navigator: { clipboard: { writeText: async () => {} } }, setInterval: () => 0,
    window: { addEventListener(kind, fn) { handlers[kind] = fn; }, seedhost: { call: async (method) => method === 'getState' ? { servers: [row] }
      : method === 'groupAddressSetup' ? new Promise((resolve) => { finish = resolve; }) : { connected: false, state: 'off' } } } };
  vm.runInNewContext(await readFile(new URL('../apps/desktop/playit.js', import.meta.url), 'utf8'), ctx);
  await new Promise((resolve) => setImmediate(resolve));
  const click = get('group-address-setup').handlers.click();
  await new Promise((resolve) => setImmediate(resolve));
  const step = 'Waiting for playit to see the group’s agent come online (this can take up to a minute)…';
  await handlers['seedhost-state-read']({ detail: { servers: [row], groupAddressSetup: { serverId: 'a', detail: step } } });
  assert.equal(get('group-address-status').textContent, step, 'the current step is shown');
  assert.equal(get('group-address-setup').disabled, true, 'the button stays disabled while it works');
  await handlers['seedhost-state-read']({ detail: { servers: [row], groupAddressSetup: null } });
  assert.match(get('group-address-status').textContent, /playit\.gg window opened/, 'without a step it keeps the general explanation');
  finish({ configured: true, address: SHARED });
  await click;
  assert.match(get('group-address-status').textContent, /^Done: group-world\.tun\.ply\.gg/);
});
