import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readManagedText, writeManagedText } from '../dist/src/core/server-files.js';

const test = process.platform !== 'win32'
  ? nodeTest
  : (name) => nodeTest(name, { skip: 'POSIX-only server file writer' }, () => {});

async function fixture(t) {
  const scratch = process.env.TMPDIR || os.tmpdir();
  assert.ok(scratch && path.isAbsolute(scratch), 'disposable scratch TMPDIR required');
  const sandbox = await fs.mkdtemp(path.join(scratch, 'posix-writer-'));
  const root = path.join(sandbox, 'profile');
  const server = path.join(root, 'managed', 'servers', 'fixture');
  const config = path.join(server, 'config');
  await fs.mkdir(config, { recursive: true });
  const file = path.join(config, 'settings.properties');
  const bytes = Buffer.from('\ufeffmotd=Original\r\nserver-port=25565\r\n');
  await fs.writeFile(file, bytes);
  t.after(() => fs.rm(sandbox, { recursive: true, force: true }));
  const before = await readManagedText(root, server, 'config/settings.properties');
  return { sandbox, root, server, config, file, bytes, before };
}

test('POSIX managed writes publish new bytes, preserve byte-exact backup, and reject stale hashes', async (t) => {
  const f = await fixture(t);
  const saved = await writeManagedText(f.root, f.server, 'config/settings.properties', 'motd=Updated\n', f.before.hash);
  assert.equal((await readManagedText(f.root, f.server, 'config/settings.properties')).text, 'motd=Updated\n');
  assert.deepEqual(await fs.readFile(saved.backupFile), f.bytes);
  await assert.rejects(
    writeManagedText(f.root, f.server, 'config/settings.properties', 'motd=Stale\n', f.before.hash),
    /changed|refresh/i,
  );
  const entries = await fs.readdir(f.config);
  assert.equal(entries.some((name) => name.startsWith('.seedhost-edit-')), false, 'no stray stage files left behind');
});

test('POSIX managed writes refuse hard-linked targets without mutating either name', async (t) => {
  const f = await fixture(t);
  const alias = path.join(f.sandbox, 'alias.properties');
  await fs.link(f.file, alias);
  await assert.rejects(
    writeManagedText(f.root, f.server, 'config/settings.properties', 'motd=Blocked\n', f.before.hash),
    /hard-linked/i,
  );
  assert.deepEqual(await fs.readFile(f.file), f.bytes);
  assert.deepEqual(await fs.readFile(alias), f.bytes);
});

test('POSIX managed writes refuse symlinked parent directories without touching target outside', async (t) => {
  const f = await fixture(t);
  const outside = path.join(f.sandbox, 'outside');
  await fs.mkdir(outside);
  const victim = Buffer.from('motd=Victim\n');
  await fs.writeFile(path.join(outside, 'settings.properties'), victim);
  await fs.rm(f.config, { recursive: true, force: true });
  await fs.symlink(outside, f.config);
  await assert.rejects(
    writeManagedText(f.root, f.server, 'config/settings.properties', 'motd=Escaped\n', f.before.hash),
    /links|junctions|ordinary/i,
  );
  assert.deepEqual(await fs.readFile(path.join(outside, 'settings.properties')), victim);
  assert.deepEqual(await fs.readdir(outside), ['settings.properties']);
});
