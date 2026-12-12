// Desktop wiring for address health: what the window is told (deleted-address prompts and the "remove the old
// address?" offer), the Remove/Keep and "Set up a new address" IPC methods, and the main-process cases that run them.
// Core helpers with stub services, plus the built main.js/preload/policy sources (no Electron, network or playit).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { addressHealthView, removeOldAddress, deletedOwnStatus, OldAddressChoices } from '../dist/src/core/address-health.js';
import { validateCall } from '../dist/src/core/ipc-policy.js';

const SHARED = 'sigma-nation.tun.ply.gg', OLD = 'mossy-hollow.tun.ply.gg';
const source = (file) => readFile(new URL('../' + file, import.meta.url), 'utf8');

test('the window is told which addresses were deleted (own or group, owner or member) and which old addresses can go', async () => {
  const servers = [
    { id: 'alpha', name: 'Mossy Hollow', sharedGroupAddress: true },
    { id: 'bravo', name: 'Sky Islands' },
    { id: 'charlie', name: 'Group Two', sharedGroupAddress: true },
    { id: 'delta', name: 'Kept One', sharedGroupAddress: true },
  ];
  const groupViews = new Map([
    ['alpha', { configured: true, address: SHARED }],
    ['charlie', { configured: true, address: 'other.tun.ply.gg', needsSetup: true, deleted: true, youOwn: false }],
    ['delta', { configured: true, address: 'third.tun.ply.gg' }],
  ]);
  const view = await addressHealthView({
    servers, groupViews, deleted: [{ id: 'own:bravo', what: 'tunnel' }, { id: 'group:' + 'f'.repeat(64), what: 'agent' }],
    leftover: async (server) => (server.id === 'alpha' ? { address: OLD } : server.id === 'delta' ? { address: null } : server.id === 'charlie' ? { address: 'x.tun.ply.gg' } : null),
    choices: { kept: ['delta'], removing: [] },
  });
  assert.deepEqual(view.deleted, [
    { serverId: 'bravo', name: 'Sky Islands', kind: 'own', what: 'tunnel', owner: null },
    { serverId: 'charlie', name: 'Group Two', kind: 'group', what: null, owner: false },
  ]);
  assert.deepEqual(view.offers, [
    { serverId: 'alpha', name: 'Mossy Hollow', groupAddress: SHARED, oldAddress: OLD, kept: false, removing: false },
    { serverId: 'delta', name: 'Kept One', groupAddress: 'third.tun.ply.gg', oldAddress: null, kept: true, removing: false },
  ], 'no offer while the group address itself is broken (charlie), or for a world on its own address (bravo)');
});

test('a deleted own address reads the same on the address card: deleted, and its one action sets up a new one', () => {
  const tunnel = deletedOwnStatus('tunnel');
  assert.equal(tunnel.state, 'error'); assert.equal(tunnel.address, null); assert.equal(tunnel.repairAction, 'replace-deleted'); assert.equal(tunnel.deleted, 'tunnel');
  assert.match(tunnel.detail, /deleted on playit\.gg/);
  const agent = deletedOwnStatus('agent');
  assert.equal(agent.readiness, 'agent-failure'); assert.equal(agent.deleted, 'agent');
});

async function choicesRoot(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'old-address-ipc-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return new OldAddressChoices(root);
}

test('Remove deletes the old address, and this PC’s agent only once no other world here uses it', async (t) => {
  const choices = await choicesRoot(t);
  const seen = { released: [], retire: [] };
  const publicAddress = { release: async (id) => { seen.released.push(id); return { released: true, detail: '' }; }, retireAgentIfUnused: async (ids) => { seen.retire.push([...ids]); return { retired: ids.length === 0 }; } };
  const servers = async () => [{ id: 'alpha', sharedGroupAddress: true }, { id: 'bravo' }];
  const kept = await removeOldAddress('alpha', { publicAddress, choices, servers, keepsAGroupOnline: () => false });
  assert.deepEqual(kept, { removed: true, agentRetired: false });
  assert.deepEqual(seen.retire, [['bravo']], 'asked with the worlds that still use this PC’s own agent');
  const alone = await removeOldAddress('alpha', { publicAddress, choices, servers: async () => [{ id: 'alpha', sharedGroupAddress: true }], keepsAGroupOnline: () => false });
  assert.deepEqual(alone, { removed: true, agentRetired: true });
  const keeping = await removeOldAddress('alpha', { publicAddress, choices, servers: async () => [{ id: 'alpha', sharedGroupAddress: true }], keepsAGroupOnline: () => true });
  assert.deepEqual(keeping, { removed: true, agentRetired: false }, 'a PC keeping a group online keeps its agent');
  assert.deepEqual(await choices.read(), { version: 1, kept: [], removing: [] });
});

test('Remove refuses a world that still uses its own address, and remembers a removal playit couldn’t finish', async (t) => {
  const choices = await choicesRoot(t);
  const failing = { release: async () => { throw new Error('playit request failed. The result may be uncertain'); }, retireAgentIfUnused: async () => assert.fail('never retired while the old address is still there') };
  await assert.rejects(removeOldAddress('bravo', { publicAddress: failing, choices, servers: async () => [{ id: 'bravo' }], keepsAGroupOnline: () => false }), /still uses its own address/);
  const later = await removeOldAddress('alpha', { publicAddress: failing, choices, servers: async () => [{ id: 'alpha', sharedGroupAddress: true }], keepsAGroupOnline: () => false });
  assert.deepEqual(later, { removed: false, agentRetired: false });
  assert.deepEqual((await choices.read()).removing, ['alpha'], 'retried later, also after a restart');
});

test('the new IPC methods are validated, exposed by the preload, handled in main.js and have plain-English busy labels', async () => {
  const url = 'file:///C:/seedhost/index.html', trusted = { senderId: 7, expectedSenderId: 7, isMainFrame: true }, id = 'a'.repeat(32);
  for (const method of ['publicAddressReplace', 'oldAddressRemove', 'oldAddressKeep']) {
    assert.deepEqual(validateCall(method, { id }, url, url, trusted), { id });
    assert.throws(() => validateCall(method, { id: '../x' }, url, url, trusted));
    assert.throws(() => validateCall(method, { id, extra: 1 }, url, url, trusted));
    assert.throws(() => validateCall(method, undefined, url, url, trusted));
  }
  const [preload, main, renderer] = await Promise.all([source('apps/desktop/preload.cts'), source('dist/apps/desktop/main.js'), source('apps/desktop/renderer.js')]);
  for (const method of ['publicAddressReplace', 'oldAddressRemove', 'oldAddressKeep']) {
    assert.match(preload, new RegExp(`'${method}'`));
    assert.match(main, new RegExp(`case '${method}'`));
    const labels = renderer.slice(renderer.indexOf('busyLabels'), renderer.indexOf('};', renderer.indexOf('busyLabels')));
    assert.match(labels, new RegExp(`${method}: '[A-Z][^']+'`));
  }
});

test('main.js watches the addresses: on start, after the PC wakes, when the network is back, never while a playit window is open', async () => {
  const main = await source('dist/apps/desktop/main.js');
  assert.match(main, /new AddressHealthMonitor\(/);
  assert.match(main, /publicAddress\.healthTargets\(/);
  assert.match(main, /groupHealthTargets\(/);
  assert.match(main, /busy: \(\) => playitWindows\.size > 0/);
  assert.match(main, /powerMonitor\.on\('resume'/);
  assert.match(main, /net\.isOnline\(\)/);
  assert.match(main, /addressHealth\.start\(\)/);
  // The window is told, and the card shows the deletion instead of a dead "Try again".
  assert.match(main, /await addressHealthView\(/);
  assert.match(main, /addressHealth: health/);
  assert.match(main, /deletedOwnStatus\(/);
  // A removal playit could not finish is retried with the other playit leftovers.
  assert.match(main, /retryOldAddressRemovals\?\.\(\)/);
});
