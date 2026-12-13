// Address health: SeedHost notices by itself when a public address was deleted on playit.gg (this PC's agent, a
// world's tunnel, or the group's agent or tunnel), confirms it with a second check before saying so, backs off while
// playit can't be reached, never checks while a playit approval is open, and tells the UI once it is sure.
// Fake playit API and a fake clock only: nothing here reaches playit.gg.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AddressHealthMonitor, checkPlayitAddress, groupHealthTargets } from '../dist/src/core/address-health.js';
import { PlayitApiRefusal } from '../dist/src/core/playit-network.js';

const AGENT = '11111111-1111-4111-8111-111111111111', TUNNEL = '22222222-2222-4222-8222-222222222222';

test('checkPlayitAddress: listed is ok, a refused key is a deleted agent, an absent tunnel is a deleted tunnel, a network error is uncertain', async () => {
  const listed = { tunnels: [{ id: TUNNEL, origin: { details: { agent_id: AGENT } } }] };
  const routes = [];
  assert.deepEqual(await checkPlayitAddress(async (key, route) => { routes.push(route); return listed; }, 'k', { agentId: AGENT, tunnelId: TUNNEL }), { state: 'ok' });
  assert.deepEqual(routes, ['/v1/tunnels/list'], 'one cheap call');
  for (const code of ['AgentNotFound', 'InvalidAgentKey']) {
    assert.deepEqual(await checkPlayitAddress(async () => { throw new PlayitApiRefusal('gone', code); }, 'k', { agentId: AGENT, tunnelId: TUNNEL }), { state: 'missing', what: 'agent' });
  }
  assert.deepEqual(await checkPlayitAddress(async () => ({ tunnels: [] }), 'k', { agentId: AGENT, tunnelId: TUNNEL }), { state: 'missing', what: 'tunnel' });
  await assert.rejects(checkPlayitAddress(async () => { throw new Error('playit request failed. The result may be uncertain'); }, 'k', { agentId: AGENT, tunnelId: TUNNEL }), /uncertain/);
  await assert.rejects(checkPlayitAddress(async () => ({ nope: true }), 'k', { agentId: AGENT, tunnelId: TUNNEL }), /Unexpected/);
});

function clockedMonitor(targets, options = {}) {
  let now = 1_000_000;
  const events = [];
  const monitor = new AddressHealthMonitor({
    targets: async () => targets(), timers: false, now: () => now,
    intervalMs: 300_000, confirmMs: 30_000, maxBackoffMs: 1_800_000,
    onChange: () => events.push('change'), ...options,
  });
  return { monitor, events, advance: (ms) => { now += ms; }, now: () => now };
}

test('one missing answer is not enough: the deletion counts only after a confirming second check', async () => {
  let verdict = { state: 'missing', what: 'tunnel' }, checks = 0;
  const deleted = [];
  const { monitor, events, advance } = clockedMonitor(() => [{ id: 'own:alpha', check: async () => { checks++; return verdict; }, onDeleted: (what) => deleted.push(what) }]);
  await monitor.tick();
  assert.equal(checks, 1);
  assert.equal(monitor.isDeleted('own:alpha'), false, 'a single missing answer (a blip, a lagging list) is not a deletion');
  assert.deepEqual(events, []);
  await monitor.tick();
  assert.equal(checks, 1, 'the confirming check waits for its short delay');
  advance(30_000);
  await monitor.tick();
  assert.equal(checks, 2);
  assert.equal(monitor.isDeleted('own:alpha'), true);
  assert.deepEqual(monitor.deleted(), [{ id: 'own:alpha', what: 'tunnel' }]);
  assert.deepEqual(deleted, ['tunnel'], 'told once');
  assert.deepEqual(events, ['change']);
  advance(300_000);
  await monitor.tick();
  assert.deepEqual(deleted, ['tunnel'], 'not told again while it stays deleted');
  // The address is back (set up again): the verdict clears.
  verdict = { state: 'ok' };
  advance(300_000);
  await monitor.tick();
  assert.equal(monitor.isDeleted('own:alpha'), false);
  assert.deepEqual(events, ['change', 'change']);
});

test('a missing answer followed by a working one is a blip: nothing is reported', async () => {
  const answers = [{ state: 'missing', what: 'agent' }, { state: 'ok' }, { state: 'missing', what: 'agent' }];
  const { monitor, events, advance } = clockedMonitor(() => [{ id: 'own:alpha', check: async () => answers.shift() ?? { state: 'ok' } }]);
  await monitor.tick(); advance(30_000); await monitor.tick();
  assert.equal(monitor.isDeleted('own:alpha'), false);
  advance(300_000); await monitor.tick();
  assert.equal(monitor.isDeleted('own:alpha'), false, 'the count starts again after a working answer');
  assert.deepEqual(events, []);
});

test('while playit can’t be reached the checks back off, and an uncertain answer never counts as a deletion', async () => {
  let checks = 0;
  const { monitor, advance, now } = clockedMonitor(() => [{ id: 'group:abc', check: async () => { checks++; throw new Error('playit request failed. The result may be uncertain'); } }]);
  const gaps = [];
  let last = now();
  await monitor.tick();
  for (let round = 0; round < 6; round++) {
    const before = checks;
    // Step a minute at a time until the next check happens.
    while (checks === before) { advance(60_000); await monitor.tick(); }
    gaps.push(now() - last); last = now();
  }
  assert.equal(monitor.isDeleted('group:abc'), false);
  for (let i = 1; i < gaps.length; i++) assert.ok(gaps[i] >= gaps[i - 1], `gaps grow: ${gaps.join(', ')}`);
  assert.ok(gaps.at(-1) <= 1_800_000, 'never more than the cap');
  assert.ok(gaps.at(-1) > 300_000, 'longer than the normal interval once playit keeps failing');
});

test('no check runs while a playit approval is open; checks resume afterwards', async () => {
  let busy = true, checks = 0;
  const { monitor, advance } = clockedMonitor(() => [{ id: 'own:alpha', check: async () => { checks++; return { state: 'ok' }; } }], { busy: () => busy });
  await monitor.tick();
  advance(600_000); await monitor.tick();
  assert.equal(checks, 0, 'never during an approval');
  busy = false;
  await monitor.tick();
  assert.equal(checks, 1);
});

test('wake (app start, PC woke up, network back) checks everything at once; checks otherwise wait for the interval', async () => {
  let checks = 0;
  const { monitor, advance } = clockedMonitor(() => [{ id: 'own:alpha', check: async () => { checks++; return { state: 'ok' }; } }, { id: 'group:abc', check: async () => { checks++; return { state: 'ok' }; } }]);
  await monitor.tick();
  assert.equal(checks, 2);
  advance(60_000); await monitor.tick();
  assert.equal(checks, 2, 'every few minutes, not on every tick');
  monitor.wake(); await monitor.tick();
  assert.equal(checks, 4);
  advance(300_000); await monitor.tick();
  assert.equal(checks, 6);
});

test('a target that goes away (address removed, world deleted) drops its verdict; forget() clears one after it was set up again', async () => {
  let list = [{ id: 'own:alpha', check: async () => ({ state: 'missing', what: 'tunnel' }) }];
  const { monitor, events, advance } = clockedMonitor(() => list);
  await monitor.tick(); advance(30_000); await monitor.tick();
  assert.equal(monitor.isDeleted('own:alpha'), true);
  list = [];
  await monitor.tick();
  assert.equal(monitor.isDeleted('own:alpha'), false);
  assert.deepEqual(events, ['change', 'change']);
  list = [{ id: 'own:bravo', check: async () => ({ state: 'missing', what: 'agent' }) }];
  advance(1); await monitor.tick(); advance(30_000); await monitor.tick();
  assert.equal(monitor.isDeleted('own:bravo'), true);
  monitor.forget('own:bravo');
  assert.equal(monitor.isDeleted('own:bravo'), false, 'set up again: no stale prompt while the new address is made');
});

test('one target’s failure never stops the others from being checked', async () => {
  let good = 0;
  const { monitor } = clockedMonitor(() => [
    { id: 'group:abc', check: async () => { throw new Error('boom'); } },
    { id: 'own:alpha', check: async () => { good++; return { state: 'ok' }; } },
  ]);
  await monitor.tick();
  assert.equal(good, 1);
});

test('the groups whose address key this PC holds are watched; a confirmed deletion is flagged on the group, and cleared when it works again', async () => {
  const FP = 'f'.repeat(64);
  const flags = [];
  let listed = true;
  const holder = { sharedAddressCredential: () => ({ record: { agentId: AGENT, tunnelId: TUNNEL }, key: 'k'.repeat(64) }), markSharedAddressGone: (gone) => flags.push(gone) };
  const api = async () => ({ tunnels: listed ? [{ id: TUNNEL }] : [] });
  const targets = groupHealthTargets([{ fingerprint: FP, holder }, { fingerprint: 'e'.repeat(64), holder: { sharedAddressCredential: () => null, markSharedAddressGone() {} } },
    { fingerprint: 'd'.repeat(64), holder: { sharedAddressCredential: () => 'unreadable', markSharedAddressGone() {} } }], api);
  assert.deepEqual(targets.map((target) => target.id), ['group:' + FP], 'only a group with a readable address key');
  let now = 0;
  const monitor = new AddressHealthMonitor({ targets: async () => targets, timers: false, now: () => now, confirmMs: 10, intervalMs: 100 });
  listed = false;
  await monitor.tick(); now += 10; await monitor.tick();
  assert.deepEqual(flags, [true]);
  listed = true; now += 100; await monitor.tick();
  assert.deepEqual(flags, [true, false]);
});
