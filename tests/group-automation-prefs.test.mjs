// A shared world is never started or restarted unattended: the dashboard must say so, the preferences must not
// accept a change to on, and a world that becomes group-bound must lose the automation it had as a solo world.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { RelayNode } from '../dist/src/core/relay.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';

const FAKE = path.resolve('tools/fake-java-server.mjs');

async function relayIn(t, root) {
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log: () => {} });
  await relay.open(); await relay.listen();
  t.after(() => relay.close());
  return relay;
}

async function world(root, name) {
  const dir = path.join(root, name);
  await mkdir(dir);
  await writeFile(path.join(dir, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(dir, 'world.bin'), name);
  return dir;
}

test('group worlds report crash auto-restart as off and refuse enabling launch automation', async t => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'group-automation-'));
  const relay = await relayIn(t, root);
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity(), {
    resolveGroupLaunchProfile: async (_dir, local) => local.executable ? local : { executable: process.execPath, args: [FAKE, '--lifetime-ms=30000'] },
  });
  await app.open();
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  await relay.trust('Owner', app.identity.fingerprint);
  await relay.setOwner(app.identity.fingerprint);
  await app.addPeer({ name: 'Relay', fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  await app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: true });
  await app.importExisting(await world(root, 'source'), true);
  const invite = await relay.createInvite({ minutes: 5, recipient: app.identity.fingerprint, persistAdvertise: false, advertise: { host: '127.0.0.1', port: relay.endpoint.port } });
  await app.joinHostingGroup({ code: invite.code, name: 'Owner', serverId: (await app.getState()).server.id });
  const id = (await app.getState()).server.id;

  // Default preferences say auto-restart is on; for a shared world the effective, reported state is off.
  assert.equal((await app.getState()).server.crashAutoRestart.enabled, false);
  assert.equal((await app.getServerDashboard(id)).crashAutoRestart.enabled, false);

  // A renderer that sends the default autoRestartOnCrash:true together with unrelated preferences must not fail…
  const saved = await app.saveServerHostingPrefs(id, { autoRestartOnCrash: true, backupRetentionCount: 2 });
  assert.equal(saved.autoRestartOnCrash, false, 'an unhonoured automation flag must not be stored as on');
  assert.equal(saved.backupRetentionCount, 2, 'unrelated preferences were not saved');
  // …but an explicit change to on is refused with an explanation.
  await assert.rejects(app.saveServerHostingPrefs(id, { autoRestartOnCrash: true }), /shared group world/i);
  await assert.rejects(app.saveServerHostingPrefs(id, { autoStart: true }), /Auto-start on launch is unavailable for a shared group world/i);
  assert.equal((await app.getState()).server.hostingPrefs.autoStart, false);
});

test('a solo world keeps crash auto-restart, and binding it to a group clears its launch automation', async t => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'group-automation-solo-'));
  const relay = await relayIn(t, root);
  const app = new SeedHostApplication(path.join(root, 'solo'), await createIdentity(), {
    resolveGroupLaunchProfile: async (_dir, local) => local.executable ? local : { executable: process.execPath, args: [FAKE, '--lifetime-ms=30000'] },
  });
  await app.open();
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  await relay.trust('Solo', app.identity.fingerprint);
  await app.addPeer({ name: 'Relay', fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  await app.importExisting(await world(root, 'solo-world'), true);
  const id = (await app.getState()).server.id;

  // While the world is solo, both automations are ordinary, accepted preferences.
  await app.saveServerHostingPrefs(id, { autoStart: true, autoRestartOnCrash: true });
  assert.equal((await app.getState()).server.crashAutoRestart.enabled, true);
  assert.equal((await app.getState()).servers[0].autoStart, true);

  // Choosing a group for it is the moment it becomes shared: unattended launch must be cleared.
  await app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: true });
  assert.ok((await app.getState()).server.group, 'fixture world is group-bound');
  assert.equal((await app.getState()).servers[0].autoStart, false, 'auto-start survived the world becoming shared');
  assert.equal((await app.getState()).server.hostingPrefs.autoRestartOnCrash, false, 'crash auto-restart survived the world becoming shared');
  assert.equal((await app.getState()).server.crashAutoRestart.enabled, false);
});
