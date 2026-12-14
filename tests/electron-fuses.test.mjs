import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FUSE_SENTINEL, SEEDHOST_FUSES, flipFuses, readFuses, setFuses } from '../tools/electron-fuses.mjs';

// The wire Electron 44 ships with (read from the SeedHost 0.9.7-beta Windows and Linux binaries):
// RunAsNode, NodeOptions, NodeCliInspect, GrantFileProtocolExtraPrivileges and WasmTrapHandlers on.
const ELECTRON_44_WIRE = '101100011';
function fakeBinary(wire = ELECTRON_44_WIRE, { version = 1 } = {}) {
  return Buffer.concat([Buffer.from('MZ fake electron head '), FUSE_SENTINEL, Buffer.from([version, wire.length]), Buffer.from(wire, 'ascii'), Buffer.from(' tail')]);
}

test('reads the stock Electron 44 fuse wire', () => {
  const fuses = readFuses(fakeBinary());
  assert.equal(fuses.RunAsNode, true);
  assert.equal(fuses.EnableNodeOptionsEnvironmentVariable, true);
  assert.equal(fuses.EnableNodeCliInspectArguments, true);
  assert.equal(fuses.EnableCookieEncryption, false);
  assert.equal(fuses.GrantFileProtocolExtraPrivileges, true);
});

test('SeedHost turns off run-as-node, NODE_OPTIONS and command-line inspect, and changes nothing else', () => {
  const buffer = fakeBinary();
  const before = buffer.toString('latin1');
  setFuses(buffer, SEEDHOST_FUSES);
  const after = readFuses(buffer);
  assert.equal(after.RunAsNode, false);
  assert.equal(after.EnableNodeOptionsEnvironmentVariable, false);
  assert.equal(after.EnableNodeCliInspectArguments, false);
  assert.equal(after.GrantFileProtocolExtraPrivileges, true);
  assert.equal(after.WasmTrapHandlers, true);
  assert.equal(buffer.length, before.length);
  const wireAt = buffer.indexOf(FUSE_SENTINEL) + FUSE_SENTINEL.length + 2;
  assert.equal(buffer.subarray(wireAt, wireAt + 9).toString('ascii'), '000000011');
  // Every byte outside the three fuse bytes is untouched.
  const changed = [...buffer].map((b, i) => (b !== before.charCodeAt(i) ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(changed, [wireAt, wireAt + 2, wireAt + 3]);
});

test('refuses binaries it cannot read safely', () => {
  assert.throws(() => readFuses(Buffer.from('not electron')), /sentinel not found/);
  assert.throws(() => readFuses(Buffer.concat([fakeBinary(), fakeBinary()])), /more than once/);
  assert.throws(() => readFuses(fakeBinary(ELECTRON_44_WIRE, { version: 2 })), /wire version 2/);
  assert.throws(() => setFuses(fakeBinary('10'), SEEDHOST_FUSES), /has no Enable\w+ fuse/);
  assert.throws(() => setFuses(fakeBinary('r01100011'), { RunAsNode: false }), /was removed/);
  assert.throws(() => setFuses(fakeBinary(), { NoSuchFuse: false }), /Unknown Electron fuse/);
});

test('flipFuses writes the executable in place and reads it back', async (t) => {
  const dir = await mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'seedhost-fuses-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const exe = path.join(dir, 'SeedHost.exe');
  const original = fakeBinary();
  await writeFile(exe, original);
  const result = await flipFuses(exe);
  assert.equal(result.RunAsNode, false);
  const written = await readFile(exe);
  assert.equal(written.length, original.length);
  assert.equal(readFuses(written).EnableNodeOptionsEnvironmentVariable, false);
  // A second run is harmless.
  assert.equal((await flipFuses(exe)).EnableNodeCliInspectArguments, false);
});
