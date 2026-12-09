// A world this PC doesn't hold right now (parked on the always-on PC, mid-hand-off, or left locked by an unclean
// stop) used to refuse backups, restores, hand-offs and local edits with internal words ("Snapshot requires safely held
// ownership", "Server editing requires safely held local ownership"). Each refusal now says where the world is and what to do, and still changes nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { RelayNode } from '../dist/src/core/relay.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';

test('backups, restores and hand-offs of a parked world explain that it rests on the always-on PC', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'not-held-words-'));
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log: () => {} });
  await relay.open(); await relay.listen();
  const identity = await createIdentity();
  const app = new SeedHostApplication(path.join(root, 'app'), identity);
  await app.open();
  t.after(async () => { await app.close(); await relay.close(); await rm(root, { recursive: true, force: true }); });
  await relay.trust('Owner', identity.fingerprint); await relay.setOwner(identity.fingerprint);
  await app.addPeer({ name: 'Group', fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  await app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: true });
  await app.importExisting(source, true);
  const { server } = await app.getState();
  await app.parkAtRelay();
  const parked = /^Error: source is resting on its group’s always-on PC, not on this PC\. Press Start server to take it back first\. Nothing was changed\.$/;
  await assert.rejects(app.createSnapshot(), parked);
  await assert.rejects(app.restoreSnapshot(server.snapshotId), parked);
  await assert.rejects(app.handoff(relay.identity.fingerprint), parked);
});
