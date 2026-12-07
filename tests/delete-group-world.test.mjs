import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';

const scratch = process.env.TMPDIR || process.env.TEMP || process.env.TMP || path.resolve('.test-data');
async function workspace(t, prefix) {
  const base = path.isAbsolute(scratch) ? scratch : path.resolve(scratch);
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(path.join(base, prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function world(dir, name, content) {
  const target = path.join(dir, name);
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(target, 'world.bin'), content);
  return target;
}

test('deleting a group-bound world keeps the group reachable instead of orphaning it', async (t) => {
  const root = await workspace(t, 'delete-group-');
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Keep Group' });
  await relay.open(); await relay.listen(); t.after(() => relay.close());
  const app = new SeedHostApplication(path.join(root, 'pc'), await createIdentity());
  await app.open(); t.after(() => app.close().catch(() => {}));
  await relay.trust('PC', app.identity.fingerprint);
  await app.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, host: relay.endpoint.host, port: relay.endpoint.port });

  await app.importExisting(await world(root, 'world-a', 'alpha'), true);
  const bound = (await app.getState()).server;
  await app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  assert.equal((await app.listHostingGroups()).filter(g => !g.pending).length, 1, 'the group starts bound to the world');

  await app.deleteServer(bound.id);

  const state = await app.getState();
  assert.deepEqual(state.servers, []);
  assert.equal(state.pendingGroups.length, 1, 'the membership survives the local copy');
  assert.equal(state.pendingGroups[0].fingerprint, relay.identity.fingerprint);
  const groups = await app.listHostingGroups();
  assert.deepEqual(groups.map(g => [g.fingerprint, g.pending]), [[relay.identity.fingerprint, true]], 'Multi-host can still start, leave or disband it');

  // A pending group created by deletion is never silently attached to an unrelated world imported later.
  await app.importExisting(await world(root, 'world-b', 'bravo'), true);
  const after = await app.getState();
  assert.equal(after.server.group ?? null, null);
  assert.equal(after.pendingGroups.length, 1);
});
