import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateCall } from '../dist/src/core/ipc-policy.js';

const url = 'file:///fixture/index.html';
const trusted = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
const pin = 'a'.repeat(64);
const serverId = 'b'.repeat(32);
const token = '12345678-1234-4234-8234-123456789abc';

test('IPC policy validates server location and move calls without ever accepting raw paths from the renderer', () => {
  assert.deepEqual(validateCall('sharedInstallLocation', { fingerprint: pin }, url, url, trusted), { fingerprint: pin });
  assert.throws(() => validateCall('sharedInstallLocation', { fingerprint: 'bad' }, url, url, trusted));
  assert.throws(() => validateCall('sharedInstallLocation', { fingerprint: pin, path: 'D:/Games' }, url, url, trusted));

  assert.deepEqual(validateCall('serverMoveInfo', { id: serverId }, url, url, trusted), { id: serverId });
  assert.throws(() => validateCall('serverMoveInfo', { id: 'not-a-server-id' }, url, url, trusted));

  assert.deepEqual(validateCall('pickServerLocation', { serverId: null }, url, url, trusted), { serverId: null });
  assert.deepEqual(validateCall('pickServerLocation', { serverId }, url, url, trusted), { serverId });
  assert.throws(() => validateCall('pickServerLocation', { serverId: 'D:/Games' }, url, url, trusted));
  assert.throws(() => validateCall('pickServerLocation', { folder: 'D:/Games' }, url, url, trusted));

  assert.deepEqual(validateCall('moveServerFiles', { id: serverId, locationToken: null }, url, url, trusted), { id: serverId, locationToken: null });
  assert.deepEqual(validateCall('moveServerFiles', { id: serverId, locationToken: token }, url, url, trusted), { id: serverId, locationToken: token });
  for (const bad of [
    { id: serverId, locationToken: 'D:/Games' },
    { id: serverId, folder: 'D:/Games' },
    { id: serverId, location: 'D:/Games' },
    { id: serverId },
    { id: 'bad', locationToken: null },
  ]) {
    assert.throws(() => validateCall('moveServerFiles', bad, url, url, trusted), JSON.stringify(bad));
  }

  // startGroup and claimPendingGroup keep exact { fingerprint } shape by default, and allow only an opaque locationToken.
  for (const method of ['startGroup', 'claimPendingGroup']) {
    assert.deepEqual(validateCall(method, { fingerprint: pin }, url, url, trusted), { fingerprint: pin });
    assert.deepEqual(validateCall(method, { fingerprint: pin, locationToken: null }, url, url, trusted), { fingerprint: pin, locationToken: null });
    assert.deepEqual(validateCall(method, { fingerprint: pin, locationToken: token }, url, url, trusted), { fingerprint: pin, locationToken: token });
    for (const bad of [
      { fingerprint: pin, locationToken: 'D:/Games' },
      { fingerprint: pin, location: 'D:/Games' },
      { fingerprint: pin, serverDir: 'C:/peer' },
      { fingerprint: pin, executable: 'peer.exe' },
    ]) {
      assert.throws(() => validateCall(method, bad, url, url, trusted), `${method} ${JSON.stringify(bad)}`);
    }
  }
});

test('main process and preload wire all storage-location IPC methods and keep exact confirm( count', async () => {
  const [main, preload] = await Promise.all([
    readFile('apps/desktop/main.ts', 'utf8'),
    readFile('apps/desktop/preload.cts', 'utf8'),
  ]);
  for (const method of ['sharedInstallLocation', 'serverMoveInfo', 'pickServerLocation', 'moveServerFiles']) {
    assert.ok(preload.includes(`'${method}'`), `preload exposes ${method}`);
    assert.ok(main.includes(`case '${method}':`), `main handles ${method}`);
  }
  const confirmMatches = main.match(/confirm\(/g) ?? [];
  assert.equal(confirmMatches.length, 3, 'apps/desktop/main.ts must keep exactly 3 confirm( matches');
});
