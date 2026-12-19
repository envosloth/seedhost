import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';

// A member stops (quits) while the group's always-on PC is offline: the world is saved here but not handed over.
// When the always-on PC is back, handing it back must work, both automatically and from the "Give the world back"
// button, without the member having to know they must press Stop a second time.
const fakeServer = path.resolve('tools/fake-java-server.mjs');
const healthy = { executable: process.execPath, args: [fakeServer, '--lifetime-ms=30000'] };

async function strandedWorld(t) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'sh-handback-'));
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Shared world' });
  const options = { resolveGroupLaunchProfile: async () => healthy, groupHandbackCheckMs: 200, groupHandbackWaitMs: 5000 };
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), options);
  const memberId = await createIdentity();
  // This first instance stands in for an app that was shut down for good (PC turned off) after its quit was refused,
  // so it must not keep handing the world back in the background: a refused quit now keeps that retry running, and
  // two live apps on one profile (impossible for real: single-instance lock) would race the reopened app below.
  const member = new SeedHostApplication(path.join(root, 'member'), memberId, { ...options, groupHandbackCheckMs: 0 });
  const opened = [owner];
  t.after(async () => {
    await relay.close().catch(() => undefined);
    for (const app of opened) await app.close().catch(() => undefined);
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
  await relay.open(); await relay.listen({ host: '127.0.0.1', port });
  const reopen = async (extra = {}) => {
    const app = new SeedHostApplication(path.join(root, 'member'), memberId, { ...options, ...extra });
    opened.push(app); await app.open(); return app;
  };
  const handedBack = async () => { const custody = await relay.custody(); return custody.state === 'owned' && custody.owner === relay.identity.fingerprint; };
  return { relay, reopen, handedBack };
}

test('the world goes back to the group by itself once the always-on PC is reachable again', async (t) => {
  const f = await strandedWorld(t);
  await f.reopen();
  const deadline = Date.now() + 15_000;
  while (!await f.handedBack() && Date.now() < deadline) await delay(250);
  assert.ok(await f.handedBack(), 'custody returned to the always-on PC: ' + JSON.stringify(await f.relay.custody()));
});

test('"Give the world back to the group" works for a world whose Stop could not be handed over', async (t) => {
  const f = await strandedWorld(t);
  // Background hand-back effectively off: only the button acts.
  const app = await f.reopen({ groupHandbackCheckMs: 0 });
  await app.parkAtRelay();
  assert.ok(await f.handedBack(), 'custody returned to the always-on PC: ' + JSON.stringify(await f.relay.custody()));
});
