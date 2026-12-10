import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateCall } from '../dist/src/core/ipc-policy.js';

// The one switch reaches the main process through three validated IPC calls; nothing else (no paths, ports, keys).
const url = 'file:///fixture/index.html';
const trusted = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
const pin = 'a'.repeat(64), device = 'b'.repeat(64);

test('keep-this-group-online IPC calls are validated exactly', async () => {
  assert.deepEqual(validateCall('keepOnlineStatus', { fingerprint: pin }, url, url, trusted), { fingerprint: pin });
  for (const mode of ['off', 'address', 'server']) assert.deepEqual(validateCall('keepOnlineSet', { fingerprint: pin, mode }, url, url, trusted), { fingerprint: pin, mode });
  assert.deepEqual(validateCall('keepOnlineApprove', { fingerprint: pin, device, allow: true }, url, url, trusted), { fingerprint: pin, device, allow: true });
  for (const [method, payload] of [
    ['keepOnlineStatus', { fingerprint: 'nope' }],
    ['keepOnlineSet', { fingerprint: pin, mode: 'everything' }],
    ['keepOnlineSet', { fingerprint: pin, mode: 'address', port: 25565 }],
    ['keepOnlineApprove', { fingerprint: pin, device, allow: 'yes' }],
    ['keepOnlineApprove', { fingerprint: pin, device: 'x', allow: true }],
  ]) assert.throws(() => validateCall(method, payload, url, url, trusted), undefined, `${method} ${JSON.stringify(payload)}`);
  const preload = await readFile(new URL('../apps/desktop/preload.cts', import.meta.url), 'utf8');
  const main = await readFile(new URL('../apps/desktop/main.ts', import.meta.url), 'utf8');
  const renderer = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  for (const method of ['keepOnlineStatus', 'keepOnlineSet', 'keepOnlineApprove']) {
    assert.match(preload, new RegExp(`'${method}'`), `${method} is exposed to the renderer`);
    assert.match(main, new RegExp(`case '${method}'`), `${method} is handled by the main process`);
  }
  for (const method of ['keepOnlineSet', 'keepOnlineApprove']) assert.match(renderer, new RegExp(`${method}: '[A-Z][^']+'`), `${method} has a plain-English busy label`);
});
