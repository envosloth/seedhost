import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { decodeInvite, encodeInvite, previewInvite } from '../dist/src/core/invites.js';
import { joinRelayInvite } from '../dist/src/core/relay-client.js';

// Regression: invitation expiry was enforced with the JOINING PC's clock, so a friend whose clock was a day fast
// was told a perfectly valid invitation had expired. The relay owns the clock that issued the code and stays the
// only gate; the preview reports the local suspicion instead.

const scratch = process.env.TMPDIR || process.env.TEMP || path.resolve('.test-data');

async function closedPort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test('an invitation the relay still honours parses on a PC whose clock is fast, and the preview warns', async (t) => {
  const base = path.isAbsolute(scratch) ? scratch : path.resolve(scratch);
  const root = await mkdtemp(path.join(base, 'relay-invite-clock-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const relay = new RelayNode(root, await createIdentity(), { log() {} });
  await relay.open();
  await relay.listen();
  t.after(() => relay.close());
  const invite = await relay.createInvite({ hours: 24 });
  assert.equal(previewInvite(invite.code).expired, false);

  // A code for the same relay that is valid but points at a closed port: joining must try the network and fail
  // there, never with a local "expired" verdict.
  const unreachable = encodeInvite({ relayFingerprint: relay.identity.fingerprint, host: '127.0.0.1', port: await closedPort(),
    token: Buffer.alloc(16, 5), expiresAt: Math.floor(Date.now() / 1000) + 3600, relayName: 'Group' });

  const realNow = Date.now;
  Date.now = () => realNow() + 48 * 3600_000; // this PC's clock is two days fast
  try {
    assert.doesNotThrow(() => decodeInvite(invite.code), 'a valid invitation must not be rejected by the local clock');
    assert.equal(previewInvite(invite.code).expired, true, 'the preview warns instead of refusing');
    await assert.rejects(joinRelayInvite(await createIdentity(), unreachable, 'Friend'), (error) => {
      assert.doesNotMatch(String(error.message), /invite has expired/i, 'the local clock must not expire a valid code');
      return /could not complete|certificate|reach|refused|timed out/i.test(String(error.message));
    });
  } finally { Date.now = realNow; }
});

test('a genuinely expired code still carries its expiry to the relay, which stays the only gate', async () => {
  const secret = await createIdentity();
  const expired = encodeInvite({ relayFingerprint: secret.fingerprint, host: '127.0.0.1', port: await closedPort(),
    token: Buffer.alloc(16, 3), expiresAt: 1, relayName: 'Old group' });
  const parsed = decodeInvite(expired);
  assert.equal(parsed.expiresAt, 1, 'parsing keeps the expiry so the relay can decide');
  assert.equal(previewInvite(expired).expired, true);
  await assert.rejects(joinRelayInvite(await createIdentity(), expired, 'Friend'), (error) => {
    assert.doesNotMatch(String(error.message), /invite has expired/i);
    return /could not complete|certificate|reach|refused|timed out/i.test(String(error.message));
  });
});
