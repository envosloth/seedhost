// After a group is disbanded and recreated on the primary always-on root, the next app start restores the same
// generation twice unless restoreAll remembers what a loaded helper already serves. The duplicate cannot bind the
// group's relay port and shadows the working entry by fingerprint, so every group-scoped action breaks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { AlwaysOnHost } from '../dist/src/core/always-on.js';
import { GroupHelpers } from '../dist/apps/desktop/group-helpers.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { loadIdentity } from '../dist/src/core/identity-store.js';

const vault = { encrypt: value => Buffer.from(value), decrypt: value => value.toString() };
const roleOptions = { host: '127.0.0.1', port: 0, gamePorts: [0], discoveryPort: 0, loadGroupIdentity: root => loadIdentity(root, vault) };

test('restarting the app after a disband/recreate keeps one working helper for the group', async t => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'group-helper-rotation-'));
  const baseRoot = path.join(root, 'always-on');
  const host = new AlwaysOnHost(baseRoot, await loadIdentity(baseRoot, vault), roleOptions);
  const owner = await createIdentity();
  const app = new SeedHostApplication(path.join(root, 'app'), owner);
  await app.open();
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await app.importExisting(source, true);
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });

  await host.startGroup('Old group');
  await app.joinHostingGroup({ code: (await host.ownerInvite('Owner', owner.fingerprint)).code, name: 'Owner', serverId: (await app.getState()).server.id, parkOnStop: false });
  const old = await host.status();
  await app.disbandGroup((await app.getState()).server.id, old.fingerprint);
  const fresh = await host.startGroup('New group', true);
  await app.joinHostingGroup({ code: (await host.ownerInvite('Owner', owner.fingerprint)).code, name: 'Owner', serverId: (await app.getState()).server.id, parkOnStop: false });
  await host.close();

  // Fresh app start: restore exactly what this PC still references.
  const helpers = new GroupHelpers(baseRoot, {
    loadIdentity: value => loadIdentity(value, vault),
    role: async () => ({ host: '127.0.0.1', port: 0, gamePorts: [0], discoveryPort: 0 }),
  });
  t.after(() => helpers.closeAll());
  const state = await app.getState();
  await helpers.restoreAll(fingerprint => state.servers.some(entry => entry.group?.fingerprint === fingerprint) || state.pendingGroups.some(entry => entry.fingerprint === fingerprint));

  const selected = helpers.forFingerprint(fresh.fingerprint);
  const status = await selected.host.status();
  assert.equal(status.error, null, 'the restored group helper reports an error: ' + status.error);
  assert.equal(typeof status.port, 'number', 'the group helper must be listening after restart');
  // A duplicate entry would have failed to bind and shadowed the working one, so this would throw.
  await selected.host.setControlRoute({ host: '127.0.0.1', port: 47999 });
});
