import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateCall } from '../dist/src/core/ipc-policy.js';

const url = 'file:///app/index.html', trusted = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
const call = (method, payload) => validateCall(method, payload, url, url, trusted);
const TOKEN = '0123abcd-0123-4abc-8def-0123456789ab';

test('chooseServerZip takes nothing (native picker) or one dropped absolute .zip path', () => {
  assert.deepEqual(call('chooseServerZip', {}), {});
  const dropped = process.platform === 'win32' ? 'C:\\Users\\me\\Downloads\\server.zip' : '/home/me/server.zip';
  assert.deepEqual(call('chooseServerZip', { path: dropped }), { path: dropped });
  for (const bad of [{ path: 'relative/server.zip' }, { path: dropped.replace('.zip', '.exe') }, { path: dropped, extra: 1 }, { path: 5 }, { path: dropped + '\n' }]) assert.throws(() => call('chooseServerZip', bad), /Invalid/);
});

test('importServerZip takes a chosen-zip token, a name and the EULA choice', () => {
  assert.deepEqual(call('importServerZip', { token: TOKEN, name: 'My SMP', eulaAccepted: true }), { token: TOKEN, name: 'My SMP', eulaAccepted: true });
  for (const bad of [{ token: 'x', name: 'a', eulaAccepted: true }, { token: TOKEN, name: '', eulaAccepted: true }, { token: TOKEN, name: 'a'.repeat(101), eulaAccepted: true }, { token: TOKEN, name: 'a', eulaAccepted: 'yes' }, { token: TOKEN, name: 'a', eulaAccepted: true, path: 'C:/x.zip' }]) assert.throws(() => call('importServerZip', bad), /Invalid/);
});

test('both methods are wired through the preload, main process and busy labels', async () => {
  const preload = await readFile('apps/desktop/preload.cts', 'utf8');
  const main = await readFile('apps/desktop/main.ts', 'utf8');
  const renderer = await readFile('apps/desktop/renderer.js', 'utf8');
  for (const method of ['chooseServerZip', 'importServerZip']) {
    assert.match(preload, new RegExp(`'${method}'`));
    assert.match(main, new RegExp(`case '${method}'`));
    assert.match(renderer, new RegExp(`${method}: '`), `busy label for ${method}`);
  }
  assert.match(preload, /webUtils\.getPathForFile/, 'dropped files are turned into paths in the preload, never in the page');
});
