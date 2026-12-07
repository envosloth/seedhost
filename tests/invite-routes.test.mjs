import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { decodeInvite, encodeInvite, inviteRoutes, previewInvite } from '../dist/src/core/invites.js';
import { joinRelayInvite } from '../dist/src/core/relay-client.js';

const scratch = process.env.TMPDIR || process.env.TEMP || path.resolve('.test-data');
async function workspace(t, prefix) {
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(path.join(scratch, prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const base = () => ({ relayFingerprint: 'a'.repeat(64), host: '100.101.102.103', port: 47641, token: randomBytes(16), expiresAt: Math.floor(Date.now() / 1000) + 3600, relayName: 'Route group' });

test('a version-2 code carries a second route to the same pinned relay; version 1 stays byte-compatible', () => {
  const v1 = base();
  const one = decodeInvite(encodeInvite(v1));
  assert.equal(one.alternateHost, undefined);
  assert.deepEqual(inviteRoutes(one), ['100.101.102.103']);
  const two = decodeInvite(encodeInvite({ ...v1, alternateHost: '192.168.1.57' }));
  assert.deepEqual(inviteRoutes(two), ['100.101.102.103', '192.168.1.57']);
  assert.equal(two.relayName, 'Route group');
  assert.equal(previewInvite(encodeInvite({ ...v1, alternateHost: '192.168.1.57' })).alternateHost, '192.168.1.57');
  assert.throws(() => encodeInvite({ ...v1, alternateHost: v1.host }), /alternate/i);
  assert.throws(() => encodeInvite({ ...v1, alternateHost: '0.0.0.0' }), /alternate/i);
});

test('relay invitations from an inferred route name the live second route; deliberate routes stay exact', async (t) => {
  const root = await workspace(t, 'invite-routes-');
  const relay = new RelayNode(root, await createIdentity(), { log() {}, name: 'Routes' });
  await relay.open();
  await relay.listen({ host: '127.0.0.1', alternateHosts: () => ['192.168.50.5'] });
  t.after(() => relay.close());
  const inferred = decodeInvite((await relay.createInvite()).code);
  assert.equal(inferred.host, '127.0.0.1');
  assert.equal(inferred.alternateHost, '192.168.50.5');
  const exact = decodeInvite((await relay.createInvite({ advertise: { host: 'play.example.net', port: 443 }, persistAdvertise: false })).code);
  assert.equal(exact.alternateHost, undefined, 'a deliberate public route is never second-guessed');
});

test('acceptance falls back to the second route and remembers the address that actually reached the relay', async (t) => {
  const root = await workspace(t, 'invite-fallback-');
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { log() {}, name: 'Fallback' });
  await relay.open(); await relay.listen({ host: '127.0.0.1' });
  t.after(() => relay.close());
  // Same token and pin, but the primary route points at an address where nothing listens.
  const issued = decodeInvite((await relay.createInvite()).code);
  const code = encodeInvite({ ...issued, host: '127.0.0.2', alternateHost: '127.0.0.1' });

  const direct = await joinRelayInvite(await createIdentity(), encodeInvite({ ...decodeInvite((await relay.createInvite()).code), host: '127.0.0.2', alternateHost: '127.0.0.1' }), 'Direct');
  assert.equal(direct.host, '127.0.0.1');

  const app = new SeedHostApplication(path.join(root, 'member'), await createIdentity());
  await app.open(); t.after(() => app.close().catch(() => {}));
  const joined = await app.joinHostingGroup({ code, name: 'Member' });
  assert.equal(joined.fingerprint, relay.identity.fingerprint);
  const peer = (await app.getState()).peers.find(entry => entry.fingerprint === relay.identity.fingerprint);
  assert.equal(peer.host, '127.0.0.1', 'the saved relay route is the one that worked');
  assert.equal(peer.port, relay.endpoint.port);
});
