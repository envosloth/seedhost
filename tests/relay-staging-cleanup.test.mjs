import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { RelayNode } from '../dist/src/core/relay.js';

// Regression: a park interrupted by a power cut leaves `store/.transfer-*` behind forever, and those bytes count
// against the free-space reserve. The relay now reclaims them when it opens, and the CLI reports what it removed.

const run = promisify(execFile);
const scratch = process.env.TMPDIR || process.env.TEMP || path.resolve('.test-data');

async function relayRoot(t, prefix) {
  const base = path.isAbsolute(scratch) ? scratch : path.resolve(scratch);
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(path.join(base, prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function abandoned(root, name = '.transfer-3f2b1c', bytes = 4096) {
  const dir = path.join(root, 'store', name);
  await mkdir(path.join(dir, 'objects'), { recursive: true });
  await writeFile(path.join(dir, 'objects', 'a'.repeat(64)), Buffer.alloc(bytes, 7));
  return dir;
}
const exists = (target) => stat(target).then(() => true, () => false);

test('opening the relay reclaims transfer staging an interrupted park left behind', async (t) => {
  const root = await relayRoot(t, 'relay-staging-open-');
  const stale = await abandoned(root);
  // A stored object that must never be touched by the cleanup.
  await mkdir(path.join(root, 'store', 'objects'), { recursive: true });
  await writeFile(path.join(root, 'store', 'objects', 'b'.repeat(64)), 'kept');

  const logs = [];
  const relay = new RelayNode(root, await createIdentity(), { log: (line) => logs.push(line) });
  await relay.open();
  await relay.listen();
  t.after(() => relay.close());

  assert.equal(await exists(stale), false, 'abandoned staging is removed when the relay opens');
  assert.equal(await exists(path.join(root, 'store', 'objects', 'b'.repeat(64))), true, 'stored objects are untouched');
  assert.ok(logs.some((line) => /Reclaimed 1 abandoned transfer staging/.test(line)), 'the reclaim is logged');
});

test('a fresh relay with no store directory opens without a cleanup error', async (t) => {
  const root = await relayRoot(t, 'relay-staging-fresh-');
  const relay = new RelayNode(root, await createIdentity(), { log() {} });
  await relay.open();
  await relay.listen();
  assert.deepEqual((await readdir(root)).filter((name) => name.startsWith('store')), []);
  await relay.close();
});

test('seedhost-relay clean reports and removes only abandoned staging', async (t) => {
  const root = await relayRoot(t, 'relay-staging-cli-');
  const stale = await abandoned(root, '.transfer-alpha1', 8192);
  await mkdir(path.join(root, 'store', 'snapshots'), { recursive: true });
  await writeFile(path.join(root, 'store', 'snapshots', 'c'.repeat(64) + '.json'), '{"version":1}');

  const cli = path.resolve('dist/src/relay/cli.js');
  const { stdout } = await run(process.execPath, [cli, 'clean', '--root', root]);
  assert.match(stdout, /RECLAIMED=1 /);
  assert.match(stdout, /Removed 1 abandoned transfer staging directory/);
  assert.equal(await exists(stale), false);
  assert.equal(await exists(path.join(root, 'store', 'snapshots', 'c'.repeat(64) + '.json')), true, 'no stored revision is removed');

  const second = await run(process.execPath, [cli, 'clean', '--root', root]);
  assert.match(second.stdout, /Nothing to clean/);
});
