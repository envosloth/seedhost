// Electron "fuses" are build-time switches stored in the Electron binary itself
// (https://www.electronjs.org/docs/latest/tutorial/fuses). This writes the documented fuse wire directly,
// so packaging needs no extra dependency: a 32-byte sentinel, a version byte (1), a length byte, then one
// ASCII byte per fuse: '1' enabled, '0' disabled, 'r' removed.
//
// SeedHost turns off the three fuses that let anyone run SeedHost.exe / SeedHost as a plain Node.js
// program or attach a debugger to it from the command line. The app never needs them: it does not fork
// Node child processes or read NODE_OPTIONS.
//
// Flip fuses before any code signing step, because changing the binary invalidates an existing signature.
import { open } from 'node:fs/promises';

export const FUSE_SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');
const WIRE_VERSION = 1;

/** Positions in the version 1 wire, in Electron's order. */
export const FUSES = Object.freeze({
  RunAsNode: 0,
  EnableCookieEncryption: 1,
  EnableNodeOptionsEnvironmentVariable: 2,
  EnableNodeCliInspectArguments: 3,
  EnableEmbeddedAsarIntegrityValidation: 4,
  OnlyLoadAppFromAsar: 5,
  LoadBrowserProcessSpecificV8Snapshot: 6,
  GrantFileProtocolExtraPrivileges: 7,
  WasmTrapHandlers: 8,
});

/** The fuses SeedHost release builds turn off. */
export const SEEDHOST_FUSES = Object.freeze({
  RunAsNode: false,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
});

function locate(buffer) {
  const at = buffer.indexOf(FUSE_SENTINEL);
  if (at < 0) throw new Error('Electron fuse sentinel not found; is this an Electron binary?');
  if (buffer.indexOf(FUSE_SENTINEL, at + 1) >= 0) throw new Error('Electron fuse sentinel found more than once; refusing to guess');
  const versionAt = at + FUSE_SENTINEL.length;
  if (buffer[versionAt] !== WIRE_VERSION) throw new Error(`Unsupported Electron fuse wire version ${buffer[versionAt]}`);
  const length = buffer[versionAt + 1];
  return { wireAt: versionAt + 2, length };
}

/** Reads the fuse wire as { name: true | false | 'removed' } from a binary's bytes. */
export function readFuses(buffer) {
  const { wireAt, length } = locate(buffer);
  const result = {};
  for (const [name, index] of Object.entries(FUSES)) {
    if (index >= length) continue;
    const byte = String.fromCharCode(buffer[wireAt + index]);
    if (byte === '1') result[name] = true;
    else if (byte === '0') result[name] = false;
    else if (byte === 'r') result[name] = 'removed';
    else throw new Error(`Unexpected fuse value ${JSON.stringify(byte)} for ${name}`);
  }
  return result;
}

/** Sets fuses in place in `buffer`. Every named fuse must exist in this Electron's wire. */
export function setFuses(buffer, settings) {
  const { wireAt, length } = locate(buffer);
  for (const [name, enabled] of Object.entries(settings)) {
    const index = FUSES[name];
    if (index === undefined) throw new Error(`Unknown Electron fuse ${name}`);
    if (index >= length) throw new Error(`This Electron binary has no ${name} fuse`);
    const current = String.fromCharCode(buffer[wireAt + index]);
    if (current === 'r') throw new Error(`The ${name} fuse was removed from this Electron version`);
    buffer[wireAt + index] = (enabled ? '1' : '0').charCodeAt(0);
  }
  return readFuses(buffer);
}

/** Flips fuses in an Electron executable on disk and returns the fuses read back from the file. */
export async function flipFuses(executable, settings = SEEDHOST_FUSES) {
  const handle = await open(executable, 'r+');
  try {
    const { size } = await handle.stat();
    const buffer = Buffer.alloc(size);
    await handle.read(buffer, 0, size, 0);
    const { wireAt, length } = locate(buffer);
    setFuses(buffer, settings);
    await handle.write(buffer, wireAt, length, wireAt);
    await handle.sync();
  } finally { await handle.close(); }
  const check = await open(executable, 'r');
  try {
    const { size } = await check.stat();
    const buffer = Buffer.alloc(size);
    await check.read(buffer, 0, size, 0);
    const actual = readFuses(buffer);
    for (const [name, enabled] of Object.entries(settings)) {
      if (actual[name] !== enabled) throw new Error(`Electron fuse ${name} did not stick (reads ${actual[name]})`);
    }
    return actual;
  } finally { await check.close(); }
}
