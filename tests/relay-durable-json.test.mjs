import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { durableJSON } from '../dist/src/core/relay-friends-store.js';

// Windows refuses to replace a file while another process (an antivirus or indexer scan, or a reader that did not
// grant delete-sharing) briefly holds it open, and reports EPERM. The replacement must wait that out, like onboarding
// does, and still fail closed when the denial lasts.
function asWindows(t) {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  t.after(() => Object.defineProperty(process, 'platform', platform));
}
function denyRenames(t, file, times) {
  const original = fs.rename;
  let denied = 0;
  fs.rename = async (from, to) => {
    if (String(to) === file && denied < times) { denied++; throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' }); }
    return original(from, to);
  };
  syncBuiltinESMExports();
  t.after(() => { fs.rename = original; syncBuiltinESMExports(); });
  return () => denied;
}
async function scratch(t) {
  const root = await fs.mkdtemp(path.join(process.env.TMPDIR ?? '/tmp', 'durable-json-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('relay.json replacement waits out a brief Windows sharing denial', async t => {
  const root = await scratch(t), file = path.join(root, 'relay.json');
  await fs.writeFile(file, JSON.stringify({ old: true }));
  asWindows(t);
  const denied = denyRenames(t, file, 2);
  await durableJSON(file, { version: 1, fresh: true });
  assert.equal(denied(), 2);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { version: 1, fresh: true });
  assert.deepEqual((await fs.readdir(root)).filter(name => name.endsWith('.tmp')), [], 'no staged copy is left behind');
});

test('relay.json replacement still fails, unchanged, when the denial lasts', async t => {
  const root = await scratch(t), file = path.join(root, 'relay.json');
  await fs.writeFile(file, JSON.stringify({ old: true }));
  asWindows(t);
  denyRenames(t, file, Infinity);
  await assert.rejects(durableJSON(file, { version: 1, fresh: true }), { code: 'EPERM' });
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { old: true });
  assert.deepEqual((await fs.readdir(root)).filter(name => name.endsWith('.tmp')), []);
});
