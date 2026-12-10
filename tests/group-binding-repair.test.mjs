// A world attached to one hosting group while ANOTHER group's always-on PC stores it (moved to a new group while it
// was parked, which builds before 0.8.0 allowed) could not be started: Start tried to hand it to the new, empty group
// and failed with "Handoff requires safely held ownership", and the recovery check failed with "Recovery journal
// binding mismatch". The app now re-attaches such a world to the group that verifiably stores it, and when it can't,
// it says where the world is instead of an internal error.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { RelayNode } from '../dist/src/core/relay.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { saveAdmission, readAdmission } from '../dist/src/core/recovery-journal.js';

const FAKE = path.resolve('tools/fake-java-server.mjs');
const options = { resolveGroupLaunchProfile: async (_dir, local) => local.executable ? local : { executable: process.execPath, args: [FAKE, '--lifetime-ms=30000'] } };
const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer(); probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

/** The user's profile: the world parked on group H's always-on PC, then attached to a new, empty group E. */
async function stranded(t, name) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, name));
  const cleanup = []; t.after(async () => { for (const step of cleanup.reverse()) await step().catch(() => undefined); await rm(root, { recursive: true, force: true }); });
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), 'fixture');
  // Never the real Minecraft port: the user's own server may be using 25565.
  await writeFile(path.join(source, 'server.properties'), `server-port=${await freePort()}\n`);
  const identity = await createIdentity();
  const relays = {};
  for (const key of ['holder', 'empty']) {
    const relay = new RelayNode(path.join(root, key), await createIdentity(), { log: () => {} });
    await relay.open(); await relay.listen(); cleanup.push(() => relay.close());
    await relay.trust('Owner', identity.fingerprint); await relay.setOwner(identity.fingerprint);
    relays[key] = relay;
  }
  const profile = path.join(root, 'app');
  let app = new SeedHostApplication(profile, identity, options);
  await app.open();
  await app.addPeer({ name: 'envo_sloth’s group', fingerprint: relays.holder.identity.fingerprint, ...relays.holder.endpoint });
  await app.addPeer({ name: 'envo_sloth’s group', fingerprint: relays.empty.identity.fingerprint, ...relays.empty.endpoint });
  await app.saveRelay({ fingerprint: relays.holder.identity.fingerprint, parkOnStop: true });
  await app.importExisting(source, true);
  const invite = await relays.holder.createInvite({ minutes: 5, recipient: identity.fingerprint, persistAdvertise: false, advertise: { host: '127.0.0.1', port: relays.holder.endpoint.port } });
  await app.joinHostingGroup({ code: invite.code, name: 'Owner', serverId: (await app.getState()).server.id });
  await app.parkAtRelay(); // the world now lives on the holder group's always-on PC
  const server = (await app.getState()).server;
  assert.equal(server.ownership.state, 'transferred');
  assert.equal(server.ownership.owner, relays.holder.identity.fingerprint);
  // The hosting record of the last session, settled ('stopped'), names the holder group, as in the user's profile.
  await saveAdmission(profile, { version: 1, serverId: server.id, deviceId: identity.fingerprint, relayFingerprint: relays.holder.identity.fingerprint,
    revision: { generation: Math.max(1, server.ownership.generation - 1), snapshotId: server.snapshotId, lineage: server.ownership.lineage, reservation: '146e2c32-137f-4000-8000-000000000000' },
    attempted: true, acknowledged: true, stopped: true, recoverySnapshot: server.snapshotId, phase: 'stopped' });
  await app.close();
  // An earlier build then attached the parked world to a brand-new, empty group.
  const statePath = path.join(profile, 'state.json');
  const saved = JSON.parse(await readFile(statePath, 'utf8'));
  saved.servers[0].group = { fingerprint: relays.empty.identity.fingerprint, parkOnStop: false };
  await writeFile(statePath, JSON.stringify(saved));
  app = new SeedHostApplication(profile, identity, options);
  await app.open(); cleanup.push(() => app.close());
  assert.equal((await app.getState()).server.group.fingerprint, relays.empty.identity.fingerprint);
  return { app, relays, identity, profile, serverId: server.id };
}

test('Start re-attaches a world stranded in an empty group to the group that stores it, then hosts it', async (t) => {
  const { app, relays, identity } = await stranded(t, 'group-binding-repair-start-');
  await app.startServer(true);
  const state = await app.getState();
  assert.equal(state.server.group.fingerprint, relays.holder.identity.fingerprint, 'the world is back in the group that stores it');
  assert.equal(state.server.group.parkOnStop, false, 'the world keeps its Stop setting');
  assert.equal(state.server.ownership.owner, identity.fingerprint, 'this PC took the world back from the always-on PC');
  assert.equal(state.servers.find((entry) => entry.active).state, 'running', 'the world is hosted on this PC');
  await app.stopServer();
});

test('the app re-attaches a stranded world by itself, without pressing Start', async (t) => {
  const { app, relays } = await stranded(t, 'group-binding-repair-open-');
  assert.deepEqual(await app.custodyHolders(), [relays.holder.identity.fingerprint], 'the group that stores the world is known, so its helper is started');
  const repaired = await app.repairGroupBindings();
  assert.deepEqual(repaired.map((entry) => entry.fingerprint), [relays.holder.identity.fingerprint]);
  assert.equal((await app.getState()).server.group.fingerprint, relays.holder.identity.fingerprint);
  assert.deepEqual(await app.repairGroupBindings(), [], 'nothing left to repair');
  // The recovery check reads the right group now, and a normally parked world has nothing to recover (no relay refusal).
  const recovery = await app.groupRecoveryStatus();
  assert.equal(recovery.groupFingerprint, relays.holder.identity.fingerprint);
  assert.equal(recovery.admission, null);
});

test('when the group that stores the world can’t confirm it, nothing is re-attached and Start says where the world is', async (t) => {
  const { app, relays } = await stranded(t, 'group-binding-repair-offline-');
  await relays.holder.close(); // the always-on PC is offline
  assert.deepEqual(await app.repairGroupBindings(), []);
  const failure = await app.startServer(true).then(() => null, (error) => error);
  assert.ok(failure, 'Start must refuse: the world is not on this PC');
  assert.doesNotMatch(failure.message, /Handoff requires safely held ownership/);
  assert.match(failure.message, /stored on another PC \([^)]+ · 127\.0\.0\.1:\d+\), not in the group it is in now/);
  // Redesign 7/7: Settings → Relay no longer exists; the message names the step that reconnects the world.
  assert.match(failure.message, /quit and reopen Seed Hosting here/);
  assert.doesNotMatch(failure.message, /Settings → Relay/);
  assert.match(failure.message, /Nothing was changed/);
  assert.equal((await app.getState()).server.group.fingerprint, relays.empty.identity.fingerprint, 'the binding is untouched');
});

test('a settled hosting record from the world’s previous group does not break the recovery check', async (t) => {
  const { app, relays, profile, serverId } = await stranded(t, 'group-binding-repair-journal-');
  await relays.holder.close(); // keep the stranded binding (no repair possible)
  assert.equal((await readAdmission(profile, serverId)).phase, 'stopped');
  const recovery = await app.groupRecoveryStatus();
  assert.equal(recovery.groupFingerprint, relays.empty.identity.fingerprint);
  assert.equal(recovery.admission, null, 'a settled record of another group is not this group’s recovery evidence');
});

test('the desktop app starts the helper of a group that stores a world and re-attaches stranded worlds at launch', async () => {
  const main = await readFile(new URL('../apps/desktop/main.ts', import.meta.url), 'utf8');
  const boot = main.slice(main.indexOf('const initialState=await backend.getState();'), main.indexOf('const autoTarget='));
  assert.match(boot, /const custodyHolders=await backend\.custodyHolders\(\)/);
  assert.match(boot, /helpers\.restoreAll\([^\n]*custodyHolders\.includes\(fingerprint\)\)/, 'a holder group runs even with no world attached');
  assert.ok(boot.indexOf('backend.repairGroupBindings()') > boot.indexOf('helpers.restoreAll('), 'repair runs once the local group helpers are up');
});
