// A world this PC handed to an always-on PC lives on that PC until someone takes it back. Pointing the world at a
// different group (or at none) stranded it: the app then called it "Hosted on another PC", asked a new, empty group
// for it, and its own always-on PC was no longer consulted. Re-pointing it at the PC that actually holds it repairs it.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { OwnershipLedger } from '../dist/src/core/ownership.js';

const HOLDER = { name: 'envo_sloth’s group', host: '127.0.0.1', port: 1, fingerprint: 'b'.repeat(64) };
const OTHER = { name: 'envo_sloth’s group', host: '127.0.0.1', port: 2, fingerprint: 'c'.repeat(64) };

async function fixture(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'group-rebind-guard-'));
  const source = path.join(root, 'source'); await mkdir(source); await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  const identity = await createIdentity();
  const app = new SeedHostApplication(path.join(root, 'profile'), identity);
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  await app.open(); await app.importExisting(source, true);
  await app.addPeer(HOLDER); await app.addPeer(OTHER);
  const saved = JSON.parse(await readFile(path.join(root, 'profile', 'state.json'), 'utf8'));
  const ledger = new OwnershipLedger(saved.servers[0].ledgerFile, identity.fingerprint);
  // The world is handed to HOLDER's always-on PC (a clean Stop parks it there).
  const handTo = async (target) => {
    const status = await ledger.status();
    const offer = await ledger.prepareTransfer(target, status.snapshotId);
    await ledger.confirmTransfer(offer.id, target);
    assert.equal((await ledger.status()).state, 'transferred');
  };
  return { app, handTo };
}

test('a world parked on its group’s always-on PC cannot be detached from that group', async (t) => {
  const { app, handTo } = await fixture(t);
  await app.saveRelay({ fingerprint: HOLDER.fingerprint, parkOnStop: true });
  await handTo(HOLDER.fingerprint);
  await assert.rejects(app.saveRelay(null), /stored on .*always-on PC/i);
  await assert.rejects(app.saveRelay({ fingerprint: OTHER.fingerprint, parkOnStop: true }), /stored on .*always-on PC/i);
  assert.equal((await app.getState()).relay?.fingerprint, HOLDER.fingerprint, 'the world keeps its group');
});

test('a world pointed at the wrong group is repaired by choosing the always-on PC that holds it', async (t) => {
  const { app, handTo } = await fixture(t);
  await app.saveRelay({ fingerprint: OTHER.fingerprint, parkOnStop: true });
  await handTo(HOLDER.fingerprint); // the user's case: bound to one group while another group's PC holds the world
  await app.saveRelay({ fingerprint: HOLDER.fingerprint, parkOnStop: true });
  assert.equal((await app.getState()).relay?.fingerprint, HOLDER.fingerprint);
});

test('a world this PC still holds can move between groups as before', async (t) => {
  const { app } = await fixture(t);
  await app.saveRelay({ fingerprint: HOLDER.fingerprint, parkOnStop: true });
  await app.saveRelay({ fingerprint: OTHER.fingerprint, parkOnStop: true });
  await app.saveRelay(null);
  assert.equal((await app.getState()).relay, null);
});
