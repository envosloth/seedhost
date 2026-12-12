import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolveImportTarget } from '../dist/src/core/server-zip.js';
import { validateCall } from '../dist/src/core/ipc-policy.js';

const scratch = process.env.TMPDIR;
assert.ok(scratch, 'TMPDIR required');
const url = 'file:///app/index.html';
const trusted = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
const call = (method, payload) => validateCall(method, payload, url, url, trusted);

test('chooseServerImport IPC accepts {} (native file dialog) or one absolute path', () => {
  assert.deepEqual(call('chooseServerImport', {}), {});
  const sample = process.platform === 'win32' ? 'C:\\Users\\me\\Old server\\server.properties' : '/home/me/Old server/server.properties';
  assert.deepEqual(call('chooseServerImport', { path: sample }), { path: sample });
  for (const bad of [{ path: 'relative/file.zip' }, { path: sample, extra: 1 }, { path: 42 }, { path: sample + '\n' }]) {
    assert.throws(() => call('chooseServerImport', bad), /Invalid/);
  }
});

test('resolveImportTarget handles .zip, any file in server root, file in mods/ subfolder, and dropped folder', async t => {
  const root = await mkdtemp(path.join(scratch, 'import-target-'));
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => undefined));

  const zipFile = path.join(root, 'Survival SMP.zip');
  await writeFile(zipFile, 'PK\x05\x06' + '\x00'.repeat(18));
  const zipRes = await resolveImportTarget(zipFile);
  assert.equal(zipRes.kind, 'zip');
  assert.equal(zipRes.path, zipFile);
  assert.equal(zipRes.filename, 'Survival SMP.zip');
  assert.ok(zipRes.bytes > 0);

  const serverDir = path.join(root, 'My Fabric Server');
  await mkdir(path.join(serverDir, 'mods'), { recursive: true });
  await mkdir(path.join(serverDir, 'world', 'region'), { recursive: true });
  await writeFile(path.join(serverDir, 'fabric-server-launch.jar'), 'jar');
  await writeFile(path.join(serverDir, 'server.properties'), 'server-port=25565\n');
  await writeFile(path.join(serverDir, 'eula.txt'), 'eula=true\n');
  const modFile = path.join(serverDir, 'mods', 'lithium.jar');
  await writeFile(modFile, 'mod');
  const deepWorldFile = path.join(serverDir, 'world', 'region', 'r.0.0.mca');
  await writeFile(deepWorldFile, 'region');

  // Picking server.properties resolves to the server folder.
  const fromProps = await resolveImportTarget(path.join(serverDir, 'server.properties'));
  assert.deepEqual(fromProps, { kind: 'folder', path: serverDir, filename: 'My Fabric Server' });

  // Picking a file inside mods/ walks up to the server root folder.
  const fromMod = await resolveImportTarget(modFile);
  assert.deepEqual(fromMod, { kind: 'folder', path: serverDir, filename: 'My Fabric Server' });

  // Picking a file deep inside world/region/ walks up to the server root folder.
  const fromWorld = await resolveImportTarget(deepWorldFile);
  assert.deepEqual(fromWorld, { kind: 'folder', path: serverDir, filename: 'My Fabric Server' });

  // Dropping the server folder itself resolves directly to that folder.
  const fromFolder = await resolveImportTarget(serverDir);
  assert.deepEqual(fromFolder, { kind: 'folder', path: serverDir, filename: 'My Fabric Server' });

  // Picking a .mrpack guides the user to Install a modpack.
  const mrpack = path.join(root, 'pack.mrpack');
  await writeFile(mrpack, 'pack');
  await assert.rejects(resolveImportTarget(mrpack), /Install a modpack/i);
});
