import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';

// Quit was refused because the stopped world could not be handed to the group's always-on PC. Quitting again must
// either hand that session's progress over or refuse again: it must never close quietly with the progress stranded.
const fakeServer = path.resolve('tools/fake-java-server.mjs');
const healthy = { executable: process.execPath, args: [fakeServer, '--lifetime-ms=30000'] };

async function refusedQuit(t, handbackCheckMs = 0) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'sh-quit-twice-'));
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Shared world' });
  const options = { resolveGroupLaunchProfile: async () => healthy, groupHandbackCheckMs: handbackCheckMs, groupHandbackWaitMs: 5000 };
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), options);
  const member = new SeedHostApplication(path.join(root, 'member'), await createIdentity(), options);
  t.after(async () => {
    await relay.close().catch(() => undefined);
    for (const app of [member, owner]) await app.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await relay.open(); await relay.listen();
  const port = relay.endpoint.port;
  await owner.open(); await member.open();
  await relay.trust('Owner', owner.identity.fingerprint); await relay.setOwner(owner.identity.fingerprint);
  await owner.addPeer({ name: relay.name, fingerprint: relay.identity.fingerprint, ...relay.endpoint });
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'world.bin'), 'initial');
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'motd=initial\nserver-port=0\n');
  await owner.importExisting(source, true);
  await owner.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: false });
  await member.joinHostingGroup({ code: (await owner.createInvite()).code, name: 'pugsy' });
  const pin = relay.identity.fingerprint;
  await owner.parkAtRelay(); await relay.settled();
  await member.claimPendingGroup(pin); await member.parkAtRelay(); await relay.settled();
  await member.startGroup(pin, true);
  await relay.close();
  await assert.rejects(member.close(), (error) => error.code === 'GROUP_PUBLISH_PENDING');
  const back = async () => { await relay.open(); await relay.listen({ host: '127.0.0.1', port }); };
  return { relay, member, back };
}

test('quitting again once the always-on PC is back hands the session over before closing', async (t) => {
  const f = await refusedQuit(t);
  await f.back();
  await f.member.close();
  const custody = await f.relay.custody();
  assert.equal(custody.state, 'owned', JSON.stringify(custody));
  assert.equal(custody.owner, f.relay.identity.fingerprint, 'the group holds the newest copy again');
});

test('quitting again while the always-on PC is still offline is refused again, not silently allowed', async (t) => {
  const f = await refusedQuit(t);
  await assert.rejects(f.member.close(), (error) => error.code === 'GROUP_PUBLISH_PENDING');
  // The app is still usable afterwards: once the always-on PC is back, the next quit hands over.
  await f.back();
  await f.member.close();
  assert.equal((await f.relay.custody()).owner, f.relay.identity.fingerprint);
});

test('after a refused quit the background hand-back keeps running', async (t) => {
  const f = await refusedQuit(t, 200);
  await f.back();
  const deadline = Date.now() + 10_000;
  while ((await f.relay.custody()).owner !== f.relay.identity.fingerprint && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal((await f.relay.custody()).owner, f.relay.identity.fingerprint, 'handed back without another quit');
  await f.member.close();
});
