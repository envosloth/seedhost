import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';

// "Press Start server to sync the latest world from the group" was shown even right after this PC stopped hosting.
// The hint must say "sync" only when the group's latest revision differs from this PC's copy, and a Start on the
// latest copy must not install the world into a new folder again.
// Synthetic server processes only (NOT Java, NOT Minecraft); the pinned loopback TLS relay and ledgers are real.
const fakeServer = path.resolve('tools/fake-java-server.mjs');
const healthy = { executable: process.execPath, args: [fakeServer, '--lifetime-ms=30000'] };

async function fixture(t) {
  const scratch = process.env.TMPDIR;
  assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
  const root = await mkdtemp(path.join(scratch, 'seedhost-latest-copy-'));
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Shared world' });
  const apps = [];
  const make = async (name) => {
    const app = new SeedHostApplication(path.join(root, name), await createIdentity(), { resolveGroupLaunchProfile: async () => healthy, groupHandbackCheckMs: 0 });
    apps.push(app); return app;
  };
  const owner = await make('owner'), member = await make('member');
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
  await owner.parkAtRelay(); await relay.settled();
  await member.claimPendingGroup(pin); await member.parkAtRelay(); await relay.settled();
  return { root, relay, owner, member, pin };
}

test('a PC that just handed the world back has the latest copy: no sync hint, and Start reuses its folder', async (t) => {
  const f = await fixture(t);
  // The member hosts, plays (a world file changes) and stops: the world goes back to the group.
  await f.member.startGroup(f.pin, true);
  const memberDir = (await f.member.getState()).server.serverDir;
  await writeFile(path.join(memberDir, 'world.bin'), 'played by the member');
  await f.member.stopServer(); await f.relay.settled();
  // Both PCs learn the group's latest revision the way Home does (the hosting overview).
  await f.member.groupHostingOverview(); await f.owner.groupHostingOverview();
  const member = (await f.member.getState()).server, owner = (await f.owner.getState()).server;
  assert.equal(member.groupCopy, 'latest', 'the member stopped hosting a moment ago, so its copy is the latest');
  assert.equal(owner.groupCopy, 'behind', 'the owner has not seen the member\'s session yet');
  // Starting again on the member: the claim needs no new folder and no reinstall.
  const containerBefore = await readdir(path.dirname(memberDir));
  await f.member.startGroup(f.pin, true);
  const after = (await f.member.getState()).server;
  assert.equal(after.serverDir, memberDir, 'the latest copy is hosted from the same folder');
  assert.deepEqual(await readdir(path.dirname(memberDir)), containerBefore, 'no second copy of the world was made');
  assert.equal(after.state, 'running');
  await f.member.stopServer(); await f.relay.settled();
});

test('a folder changed after the hand-back is never trusted: Start installs the group\'s revision into a new folder', async (t) => {
  const f = await fixture(t);
  await f.member.startGroup(f.pin, true);
  const memberDir = (await f.member.getState()).server.serverDir;
  await writeFile(path.join(memberDir, 'world.bin'), 'played by the member');
  await f.member.stopServer(); await f.relay.settled();
  await writeFile(path.join(memberDir, 'world.bin'), 'changed behind the group\'s back');
  await f.member.startGroup(f.pin, true);
  const after = (await f.member.getState()).server;
  assert.notEqual(after.serverDir, memberDir, 'the changed folder is not reused');
  assert.equal(await readFile(path.join(after.serverDir, 'world.bin'), 'utf8'), 'played by the member', 'the group\'s revision is hosted');
  await f.member.stopServer(); await f.relay.settled();
});

test('a copy whose group status was never read is "unknown", not "behind"', async (t) => {
  const f = await fixture(t);
  const fresh = new SeedHostApplication(f.member.root, f.member.identity, { resolveGroupLaunchProfile: async () => healthy, groupHandbackCheckMs: 0 });
  await f.member.close();
  await fresh.open(); t.after(() => fresh.close());
  assert.equal((await fresh.getState()).server.groupCopy, 'unknown');
});
