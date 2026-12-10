import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { OwnershipLedger } from '../dist/src/core/ownership.js';
import { saveAdmission } from '../dist/src/core/recovery-journal.js';
import * as client from '../dist/src/core/relay-client.js';

const { relayHostState, relayStatus, openRelayHostSession, relayRecoverStuckHosting } = client;

// "If no one is hosting the group's world, anyone in the group can press Start and it just works."
// Synthetic server processes only (NOT Java, NOT Minecraft); the pinned loopback TLS relay and ownership ledgers are real.
const fakeServer = path.resolve('tools/fake-java-server.mjs');
const healthy = { executable: process.execPath, args: [fakeServer, '--lifetime-ms=30000'] };
// A launch that dies while Minecraft is still loading, like a server with a broken mod.
const SERVER_SCRIPT = `import { writeFileSync } from 'node:fs';
const mode = process.argv[2];
if (mode === 'crash-at-start') {
  console.log('[main/INFO]: Loading 3 mods');
  console.error("[main/ERROR]: Failed to load mod badmod");
  console.error('net.fabricmc.loader.impl.FormattedException: Mod resolution encountered an incompatible mod set!');
  process.exitCode = 1;
} else if (mode === 'crash-after-ready') {
  console.log('Done (fixture)!');
  setTimeout(() => { writeFileSync('world.bin', 'played after the start'); console.error('Exception ticking world'); process.exit(3); }, 400);
}
`;

async function fixture(t, { relayOptions = {}, memberOptions = {}, ownerOptions = {} } = {}) {
  const scratch = process.env.TMPDIR;
  assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
  const root = await mkdtemp(path.join(scratch, 'seedhost-handback-'));
  const script = path.join(root, 'server-script.mjs');
  await writeFile(script, SERVER_SCRIPT);
  const launches = { owner: healthy, member: healthy };
  const profile = (who) => async () => {
    const value = launches[who];
    if (value instanceof Error) throw value;
    return typeof value === 'string' ? { executable: process.execPath, args: [script, value] } : value;
  };
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Shared world', ...relayOptions });
  const apps = new Set();
  const make = async (who, rootName, identity, options) => {
    const app = new SeedHostApplication(path.join(root, rootName), identity, { resolveGroupLaunchProfile: profile(who), groupHandbackCheckMs: 200, groupHandbackWaitMs: 8000, ...options });
    apps.add(app);
    return app;
  };
  const ownerIdentity = await createIdentity(), memberIdentity = await createIdentity();
  const owner = await make('owner', 'owner', ownerIdentity, ownerOptions);
  const member = await make('member', 'member', memberIdentity, memberOptions);
  t.after(async () => {
    for (const app of apps) await app.close().catch(() => {});
    await relay.close();
    await rm(root, { recursive: true, force: true });
  });
  await relay.open(); await relay.listen(); await owner.open(); await member.open();
  await relay.trust('Owner', owner.identity.fingerprint);
  await relay.setOwner(owner.identity.fingerprint);
  await owner.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  const source = path.join(root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), 'initial');
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'motd=initial\nserver-port=0\n');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'pugsy' });
  const pin = relay.identity.fingerprint;
  // The usual steady state: the world rests on the always-on PC and both PCs have a copy.
  await owner.parkAtRelay(); await relay.settled();
  await member.claimPendingGroup(pin); await member.parkAtRelay(); await relay.settled();
  const peer = { fingerprint: pin, ...relay.endpoint };
  // A fresh app on an existing profile folder: what reopening Seed Hosting does.
  const reopen = (who, rootName, identity, options = {}) => make(who, rootName, identity, options);
  return { root, relay, owner, member, pin, peer, launches, reopen, memberIdentity };
}

const observation = async (relay) => JSON.parse(await readFile(path.join(relay.root, 'host-observation.json'), 'utf8').catch(() => 'null'));
const ownership = async (app) => (await app.getState()).server.ownership;
async function eventually(check, what, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  for (;;) {
    try { last = await check(); if (last === true) return; } catch (error) { last = error; }
    if (Date.now() > deadline) assert.fail(`${what} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`);
    await delay(100);
  }
}
const parked = (relay) => async () => (await relay.custody())?.state === 'owned' || JSON.stringify(await relay.custody());
async function ownerCanHost(f) {
  let refusal = null;
  try { await f.owner.startGroup(f.pin, true); } catch (error) { refusal = error; }
  return refusal;
}

test('a member whose Start crashes at launch hands the world straight back; the owner then starts it without anyone doing anything', async (t) => {
  const f = await fixture(t);
  f.launches.member = 'crash-at-start';
  let failure;
  try { await f.member.startGroup(f.pin, true); } catch (error) { failure = error; }
  assert.ok(failure, 'the crashing start fails');
  const custody = await f.relay.custody();
  const seen = await observation(f.relay);
  const refusal = await ownerCanHost(f);
  // The evidence from the user's PCs: transferred to the member, a "starting" observation nobody resolves, and the owner refused.
  assert.equal(refusal, null, `owner's Start was refused: ${refusal?.message} | relay custody ${JSON.stringify(custody)} | observation ${JSON.stringify(seen)}`);
  assert.equal(custody.state, 'owned', 'the always-on PC holds the world again after the failed start');
  assert.notEqual(seen?.state, 'starting', 'the failed start was resolved at the always-on PC');
  assert.equal((await f.owner.getState()).server.state, 'running');
  // The person who pressed Start saw the real reason, naming the mod, and that the world went back.
  assert.match(failure.message, /badmod/);
  assert.match(failure.message, /back with the group|went back to the group/i);
  assert.doesNotMatch(failure.message, /hosting status is unknown/);
  assert.equal((await ownership(f.member)).state, 'transferred', 'the member no longer holds the world');
  await f.owner.stopServer(); await f.relay.settled();
  // ...and the member can start it again once the mod is fixed.
  f.launches.member = healthy;
  await f.member.startGroup(f.pin, true);
  assert.equal((await f.member.getState()).server.state, 'running');
  await f.member.stopServer();
});

test('a member whose server crashes after it was running hands the world back with the progress made', async (t) => {
  const f = await fixture(t);
  f.launches.member = 'crash-after-ready';
  await f.member.startGroup(f.pin, true);
  await eventually(parked(f.relay), 'the crashed host handed the world back');
  assert.notEqual((await observation(f.relay))?.state, 'hosting');
  await f.owner.startGroup(f.pin, true);
  const dir = (await f.owner.getState()).server.serverDir;
  assert.equal(await readFile(path.join(dir, 'world.bin'), 'utf8'), 'played after the start', 'nothing played before the crash was lost');
  await f.owner.stopServer();
});

test('cancelling the trust prompt or a launch-settings error after taking the world hands it back', async (t) => {
  const f = await fixture(t);
  await f.member.startGroupWithApproval(f.pin, async () => false);
  assert.equal((await f.relay.custody()).state, 'owned', 'a cancelled Start gives the world back');
  assert.equal((await ownership(f.member)).state, 'transferred');
  f.launches.member = new Error('Java 21 is missing on this PC');
  await assert.rejects(f.member.startGroup(f.pin, true), /Java 21 is missing on this PC/);
  assert.equal((await f.relay.custody()).state, 'owned', 'a launch-settings error gives the world back');
  assert.equal(await ownerCanHost(f), null);
  await f.owner.stopServer();
});

test('a member edit whose hand-back fails is retried in the background until the group has the world again', async (t) => {
  const f = await fixture(t);
  const park = f.member.park.bind(f.member);
  let failures = 1;
  f.member.park = async () => { if (failures-- > 0) throw new Error('simulated network drop'); return park(); };
  // The message says what really happens next: the change goes to the group by itself (no Stop button on a stopped world).
  await assert.rejects(f.member.saveModTarget({ loader: 'fabric', gameVersion: '1.21.1' }), (error) =>
    error.code === 'GROUP_PUBLISH_PENDING' && /by itself/.test(error.message) && !/Press Stop|nobody else can/.test(error.message));
  await eventually(parked(f.relay), 'the edit was handed back in the background');
  await f.owner.syncGroupWorld();
  assert.deepEqual((await f.owner.getState()).server.modTarget, { loader: 'fabric', gameVersion: '1.21.1', detected: false });
  assert.equal(await ownerCanHost(f), null);
  await f.owner.stopServer();
});

test('reopening Seed Hosting un-sticks the exact state a 0.8.1 failed start left behind (relay: checked out, observation starting)', async (t) => {
  const f = await fixture(t, { relayOptions: { idleReleaseMs: 10 * 60_000 } });
  // Reproduce the user's PCs: the member claimed (generation 6 there), admitted a start, and the launch died. v0.8.1
  // marked the local ledger uncertain and kept the acknowledged admission; nothing ever told the relay.
  await f.member.claimFromRelay();
  const state = JSON.parse(await readFile(path.join(f.root, 'member', 'state.json'), 'utf8'));
  const server = state.servers[0];
  await f.member.close();
  const ledger = new OwnershipLedger(server.ledgerFile, f.memberIdentity.fingerprint);
  const held = await ledger.status();
  const revision = { generation: held.generation, snapshotId: held.snapshotId, lineage: held.lineage, reservation: randomUUID() };
  await saveAdmission(path.join(f.root, 'member'), { version: 1, serverId: server.id, deviceId: f.memberIdentity.fingerprint, relayFingerprint: f.pin,
    revision, attempted: true, acknowledged: false, stopped: false, recoverySnapshot: null, phase: 'attempted' });
  await ledger.startHosting();
  await relayHostState(f.memberIdentity, f.peer, 'host-start', revision);
  await saveAdmission(path.join(f.root, 'member'), { version: 1, serverId: server.id, deviceId: f.memberIdentity.fingerprint, relayFingerprint: f.pin,
    revision, attempted: true, acknowledged: true, stopped: false, recoverySnapshot: null, phase: 'acknowledged' });
  await ledger.markUncertain();
  assert.equal((await f.relay.custody()).owner, f.memberIdentity.fingerprint);
  assert.equal((await observation(f.relay)).state, 'starting');

  const reopened = await f.reopen('member', 'member', f.memberIdentity);
  await reopened.open();
  await eventually(parked(f.relay), 'the reopened app handed the stranded world back');
  assert.equal(await ownerCanHost(f), null);
  await f.owner.stopServer(); await f.relay.settled();
  f.launches.member = healthy;
  await reopened.startGroup(f.pin, true);
  assert.equal((await reopened.getState()).server.state, 'running');
  await reopened.stopServer();
});

test('a member holding the world without hosting it hands it back by itself when someone else presses Start', async (t) => {
  const f = await fixture(t, { memberOptions: { groupHandbackCheckMs: 1500 } });
  await f.member.claimFromRelay();
  assert.equal((await f.relay.custody()).state, 'transferred');
  assert.equal(await ownerCanHost(f), null, 'Start waited for the hand-back instead of failing');
  await f.owner.stopServer();
  // The same holds for a mod change: Remove mod works while nobody hosts.
  await f.member.claimFromRelay();
  await f.owner.saveModTarget({ loader: 'fabric', gameVersion: '1.21.4' });
  assert.equal((await f.relay.custody()).state, 'owned');
});

test('a PC that went quiet before its Start ever ran is released after a short grace; it rejoins later without help', async (t) => {
  const f = await fixture(t, { relayOptions: { idleReleaseMs: 1500 } });
  // An older member app that never hands back: it took the world, admitted a start, and its PC went away.
  await f.member.claimFromRelay();
  const state = JSON.parse(await readFile(path.join(f.root, 'member', 'state.json'), 'utf8'));
  const server = state.servers[0];
  await f.member.close();
  const ledger = new OwnershipLedger(server.ledgerFile, f.memberIdentity.fingerprint);
  const held = await ledger.status();
  const revision = { generation: held.generation, snapshotId: held.snapshotId, lineage: held.lineage, reservation: randomUUID() };
  await ledger.startHosting();
  await relayHostState(f.memberIdentity, f.peer, 'host-start', revision);
  await saveAdmission(path.join(f.root, 'member'), { version: 1, serverId: server.id, deviceId: f.memberIdentity.fingerprint, relayFingerprint: f.pin,
    revision, attempted: true, acknowledged: true, stopped: false, recoverySnapshot: null, phase: 'acknowledged' });
  await ledger.markUncertain();
  const before = await f.relay.custody();
  assert.equal(await ownerCanHost(f), null, 'the owner started once the quiet PC was released');
  const after = await f.relay.custody();
  assert.ok(after.generation > before.generation + 1, 'the release bumped the generation, so the quiet PC can never hand an older copy over it');
  await f.owner.stopServer(); await f.relay.settled();
  // The quiet PC comes back: it sees the group moved on and can simply start again.
  f.launches.member = healthy;
  const reopened = await f.reopen('member', 'member', f.memberIdentity);
  await reopened.open();
  await reopened.reconcileGroupHandbacks();
  await reopened.startGroup(f.pin, true);
  assert.equal((await reopened.getState()).server.state, 'running');
  await reopened.stopServer();
});

test('a holder that is online but never hands back (older app) gets a plain-English refusal, never "hosting status is unknown"', async (t) => {
  const f = await fixture(t, { memberOptions: { groupHandbackCheckMs: 0 }, ownerOptions: { groupHandbackWaitMs: 1200 } });
  await f.member.claimFromRelay();
  const alive = setInterval(() => { void f.member.checkRelay().catch(() => {}); }, 150);
  t.after(() => clearInterval(alive));
  const refusal = await ownerCanHost(f);
  assert.ok(refusal, 'nothing started while the other PC still holds the world');
  assert.doesNotMatch(refusal.message, /hosting status is unknown|checked out by/);
  assert.match(refusal.message, /pugsy/);
  assert.match(refusal.message, /isn’t hosting|hasn’t handed it back/);
  assert.match(refusal.message, /update Seed Hosting|close Seed Hosting/);
  assert.equal((await f.relay.custody()).owner, f.member.identity.fingerprint, 'nothing was taken from a PC that is still online');
});

test('the always-on PC never releases a world that was being hosted, and any member may recover it after ten quiet minutes', async (t) => {
  const f = await fixture(t, { relayOptions: { idleReleaseMs: 1000 } });
  await f.member.claimFromRelay();
  const held = await f.relay.custody();
  const ledger = JSON.parse(await readFile(path.join(f.root, 'member', 'state.json'), 'utf8')).servers[0].ledgerFile;
  const lineage = (await new OwnershipLedger(ledger, f.memberIdentity.fingerprint).status()).lineage;
  const revision = { generation: held.generation, snapshotId: held.snapshotId, lineage, reservation: randomUUID() };
  await f.member.close();
  await relayHostState(f.memberIdentity, f.peer, 'host-start', revision);
  const session = await openRelayHostSession(f.memberIdentity, f.peer, revision);
  session.close();
  await delay(1300);
  const reply = await client.relayReleaseIdle(f.owner.identity, f.peer);
  assert.equal(reply.released, false, 'a world that ran is never released after the short grace');
  assert.equal(reply.observed, 'hosting');
  // Ten quiet minutes later anyone in the group may take it back (not only the owner).
  f.relay.contacts[f.memberIdentity.fingerprint] = Date.now() - 11 * 60_000;
  const thirdIdentity = await createIdentity();
  await f.relay.trust('Third', thirdIdentity.fingerprint);
  const status = await relayStatus(thirdIdentity, f.peer);
  assert.equal(status.stuckHosting?.recoverable, true, 'every member sees the recovery offer');
  await relayRecoverStuckHosting(thirdIdentity, f.peer);
  assert.equal((await f.relay.custody()).state, 'owned');
});

test('the old "hosting status is unknown" wording is gone from the app and the always-on PC', async () => {
  for (const file of ['src/core/application.ts', 'src/core/relay.ts']) {
    const text = await readFile(file, 'utf8');
    assert.equal(text.includes('hosting status is unknown'), false, file);
    assert.equal(text.includes('The server is checked out by'), false, file);
  }
});

// ---- review round 1: the background check must stay out of the way, and a reused process id must not wedge it ----

/** Leave the member's PC exactly as a 0.8.1 failed start does (ledger uncertain, admission acknowledged), with `journal` extras. */
async function strandAtMember(f, journal = {}) {
  await f.member.claimFromRelay();
  const state = JSON.parse(await readFile(path.join(f.root, 'member', 'state.json'), 'utf8'));
  const server = state.servers[0];
  await f.member.close();
  const ledger = new OwnershipLedger(server.ledgerFile, f.memberIdentity.fingerprint);
  const held = await ledger.status();
  const revision = { generation: held.generation, snapshotId: held.snapshotId, lineage: held.lineage, reservation: randomUUID() };
  await ledger.startHosting();
  await relayHostState(f.memberIdentity, f.peer, 'host-start', revision);
  const write = (extra) => saveAdmission(path.join(f.root, 'member'), { version: 1, serverId: server.id, deviceId: f.memberIdentity.fingerprint, relayFingerprint: f.pin,
    revision, attempted: true, acknowledged: true, stopped: false, recoverySnapshot: null, phase: 'acknowledged', ...extra });
  await write(journal);
  await ledger.markUncertain();
  return { server, ledger, write };
}

function sampleBusy(app) {
  const seen = [];
  const timer = setInterval(() => { if (app.busy) seen.push(app.busy); }, 5);
  return () => { clearInterval(timer); return seen; };
}

test('once the group has moved on, the background check stops asking the always-on PC and never shows the app as busy', async (t) => {
  const f = await fixture(t, { relayOptions: { idleReleaseMs: 1500 } });
  await strandAtMember(f);
  assert.equal(await ownerCanHost(f), null, 'the quiet PC was released');
  await f.owner.stopServer(); await f.relay.settled();
  const reopened = await f.reopen('member', 'member', f.memberIdentity);
  await reopened.open();
  await reopened.reconcileGroupHandbacks();
  await delay(800);
  const contactBefore = f.relay.contacts[f.memberIdentity.fingerprint];
  const stop = sampleBusy(reopened);
  await delay(2500);
  const seen = stop();
  assert.deepEqual([...new Set(seen)], [], `the app looked busy ${seen.length} times with nothing to hand back`);
  assert.equal(f.relay.contacts[f.memberIdentity.fingerprint], contactBefore, 'the check kept asking the always-on PC about a world the group already moved on with');
  // Nothing was lost by staying quiet: Start still adopts the group's newer copy.
  await reopened.startGroup(f.pin, true);
  assert.equal((await reopened.getState()).server.state, 'running');
  await reopened.stopServer();
});

test('while the always-on PC can\'t be reached, the background check backs off and never holds the app busy', async (t) => {
  const f = await fixture(t, { memberOptions: { groupHandbackCheckMs: 0 } });
  // A member holds the world without hosting it (a Stop or edit whose hand-back failed), and the always-on PC is off.
  await f.member.claimFromRelay();
  await f.member.close();
  const port = f.relay.endpoint.port;
  await f.relay.close();
  let connections = 0;
  // Something that accepts and then hangs for a while, like a PC that is asleep behind a router: each try is slow.
  const blackHole = net.createServer((socket) => { connections++; setTimeout(() => socket.destroy(), 300); });
  await new Promise((resolve, reject) => { blackHole.once('error', reject); blackHole.listen(port, '127.0.0.1', resolve); });
  t.after(() => new Promise((resolve) => blackHole.close(resolve)));
  const reopened = await f.reopen('member', 'member', f.memberIdentity, { groupHandbackCheckMs: 200 });
  const stop = sampleBusy(reopened);
  await reopened.open();
  await delay(3000);
  const seen = stop();
  assert.deepEqual([...new Set(seen)], [], `the app looked busy ${seen.length} times while it could only wait`);
  assert.ok(connections >= 1, 'it did try');
  assert.ok(connections <= 3, `it should back off instead of trying every tick (tried ${connections} times in 3 s)`);
  // A click isn't held up by the background check.
  const started = Date.now();
  await reopened.saveSettings((await reopened.getState()).settings).catch(() => {});
  assert.ok(Date.now() - started < 1000, 'a click waited on the background check');
});

test('after a restart, a process id that was reused by another program doesn\'t stop the world going back', async (t) => {
  const f = await fixture(t, { relayOptions: { idleReleaseMs: 10 * 60_000 } });
  // The journal names this test's own (alive) process, launched long before this PC last started: after a reboot
  // Windows hands old ids to new programs.
  await strandAtMember(f, { pid: process.pid, launchedAt: 1_000, executable: process.execPath });
  const reopened = await f.reopen('member', 'member', f.memberIdentity);
  await reopened.open();
  await eventually(parked(f.relay), 'the reopened app handed the world back despite the reused process id');
  assert.equal(await ownerCanHost(f), null);
  await f.owner.stopServer();
});

test('a live process id that isn\'t the world\'s server doesn\'t stop the world going back; the real server does', async (t) => {
  const f = await fixture(t, { relayOptions: { idleReleaseMs: 10 * 60_000 } });
  // First the journal names a live process that IS the program that was launched: the world stays put.
  const { ledger, write } = await strandAtMember(f, { pid: process.pid, launchedAt: Date.now(), executable: process.execPath });
  const reopened = await f.reopen('member', 'member', f.memberIdentity);
  await reopened.open();
  await delay(1500);
  assert.equal((await ledger.status()).state, 'uncertain', 'a server that may still be running is left alone');
  assert.equal((await f.relay.custody()).state, 'transferred');
  // The same id now belongs to another program than the server that was launched (Java): it goes back.
  await write({ pid: process.pid, launchedAt: Date.now(), executable: 'C:/Program Files/Java/jdk-21/bin/java.exe' });
  await eventually(parked(f.relay), 'the world went back once the process id was shown to be another program', 20_000);
});
