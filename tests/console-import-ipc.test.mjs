import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateCall } from '../dist/src/core/ipc-policy.js';

// IPC for the console's Clear button and the one Import button's folder path.
const url = 'file:///app/index.html', trusted = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
const call = (method, payload) => validateCall(method, payload, url, url, trusted);
const TOKEN = '0123abcd-0123-4abc-8def-0123456789ab';
const ID = 'a'.repeat(32);
const NEW = ['clearConsole', 'chooseServerImport', 'chooseServerFolder', 'importServerFolder'];

test('clearConsole takes one server id', () => {
  assert.deepEqual(call('clearConsole', { id: ID }), { id: ID });
  for (const bad of [undefined, {}, { id: '' }, { id: 5 }, { id: ID, extra: 1 }, { id: '../x' }]) assert.throws(() => call('clearConsole', bad), /Invalid/);
});

test('chooseServerFolder takes nothing (native picker) or one dropped absolute path', () => {
  assert.deepEqual(call('chooseServerFolder', {}), {});
  const dropped = process.platform === 'win32' ? 'C:\\Users\\me\\Old server' : '/home/me/Old server';
  assert.deepEqual(call('chooseServerFolder', { path: dropped }), { path: dropped });
  for (const bad of [{ path: 'relative/folder' }, { path: dropped, extra: 1 }, { path: 5 }, { path: dropped + '\n' }, { path: 'x'.repeat(5000) }]) assert.throws(() => call('chooseServerFolder', bad), /Invalid/);
});

test('importServerFolder takes a chosen-folder token, a name and the EULA choice', () => {
  assert.deepEqual(call('importServerFolder', { token: TOKEN, name: 'Old SMP', eulaAccepted: true }), { token: TOKEN, name: 'Old SMP', eulaAccepted: true });
  for (const bad of [{ token: 'x', name: 'a', eulaAccepted: true }, { token: TOKEN, name: '', eulaAccepted: true }, { token: TOKEN, name: ' ', eulaAccepted: true }, { token: TOKEN, name: 'a'.repeat(101), eulaAccepted: true }, { token: TOKEN, name: 'a', eulaAccepted: 'yes' }, { token: TOKEN, name: 'a', eulaAccepted: true, path: 'C:/x' }]) assert.throws(() => call('importServerFolder', bad), /Invalid/);
});

test('the new methods are wired through the preload, main process and busy labels', async () => {
  const preload = await readFile('apps/desktop/preload.cts', 'utf8');
  const main = await readFile('apps/desktop/main.ts', 'utf8');
  const renderer = await readFile('apps/desktop/renderer.js', 'utf8');
  for (const method of NEW) {
    assert.match(preload, new RegExp(`'${method}'`));
    assert.match(main, new RegExp(`case '${method}'`));
    assert.match(renderer, new RegExp(`${method}: '`), `busy label for ${method}`);
  }
  // The folder picker no longer offers a nameless import from the renderer.
  assert.doesNotMatch(renderer, /\['import-server', 'importServer'\]/);
});
