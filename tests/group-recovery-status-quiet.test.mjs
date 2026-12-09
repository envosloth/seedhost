// The recovery check on a group world must stay quiet when there is nothing to recover. Before, a world parked on its
// always-on PC showed "Couldn't check whether this world needs recovering: Relay refused: Only the exact current
// holder can inspect recovery status", and a brand-new group showed the relay PC's missing ownership.sqlite path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { RelayNode } from '../dist/src/core/relay.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { relayRecoveryStatus } from '../dist/src/core/relay-client.js';

async function grouped(t, name) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, name));
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'world.bin'), 'fixture');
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
  return { app, relay, identity };
}

test('a brand-new group (nothing stored yet) has nothing to recover and leaks no relay file path', async (t) => {
  const { app, relay, identity } = await grouped(t, 'recovery-quiet-new-');
  const status = await app.groupRecoveryStatus();
  assert.equal(status.admission, null);
  // The relay itself answers a member's recovery read with plain words, not its own missing ledger path.
  const failure = await relayRecoveryStatus(identity, { name: 'Group', fingerprint: relay.identity.fingerprint, ...relay.endpoint }).then(() => null, (error) => error);
  assert.ok(failure);
  assert.doesNotMatch(failure.message, /ENOENT|ownership\.sqlite|[A-Z]:\\/);
  assert.match(failure.message, /doesn’t store a world yet/);
});

test('a world parked on its always-on PC has nothing to recover on this PC (no relay refusal)', async (t) => {
  const { app } = await grouped(t, 'recovery-quiet-parked-');
  await app.parkAtRelay();
  await app.claimFromRelay();
  await app.parkAtRelay(); // parked again, as after a normal Stop
  const status = await app.groupRecoveryStatus();
  assert.equal(status.admission, null);
  assert.equal(status.remote, null);
});
