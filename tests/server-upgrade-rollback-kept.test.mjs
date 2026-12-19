import test from 'node:test';
import assert from 'node:assert/strict';
import fsp, { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { applyPreparedServerUpgrade } from '../dist/src/core/server-upgrade.js';

// A version switch moves the original jars/libraries aside, copies the new ones in, and on failure moves the
// originals back. If moving one back fails too (a file lock), the set-aside folder is the only copy of those
// originals: it must be kept and named in the error, never deleted.
test('a failed version switch whose restore also fails keeps the original server files instead of deleting them', async (t) => {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'sh-upgrade-rollback-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const serverDir = path.join(root, 'server');
  await mkdir(path.join(serverDir, 'libraries'), { recursive: true });
  await writeFile(path.join(serverDir, 'server.jar'), 'ORIGINAL-SERVER-JAR');
  await writeFile(path.join(serverDir, 'libraries', 'lib.jar'), 'ORIGINAL-LIBRARY');
  const preparedDir = path.join(root, 'prepared');
  await mkdir(path.join(preparedDir, 'libraries'), { recursive: true });
  await writeFile(path.join(preparedDir, 'paper-server.jar'), 'NEW-PAPER');
  await writeFile(path.join(preparedDir, 'libraries', 'boom.jar'), 'NEW-LIB');
  const profile = { executable: 'C:/Java/bin/java.exe', args: ['-Xmx2G', '-jar', 'server.jar', 'nogui'], startTimeoutSeconds: 180, stopTimeoutSeconds: 90 };

  const { copyFile, rename } = fsp;
  fsp.copyFile = async (from, to, ...rest) => {
    if (String(from).endsWith('boom.jar')) throw Object.assign(new Error('Simulated copy fault'), { code: 'EIO' });
    return copyFile(from, to, ...rest);
  };
  fsp.rename = async (from, to, ...rest) => {
    if (String(from).includes('.seedhost-upgrade-rollback-') && String(to).endsWith('server.jar')) throw Object.assign(new Error('locked'), { code: 'EPERM' });
    return rename(from, to, ...rest);
  };
  syncBuiltinESMExports();
  let error;
  try {
    await applyPreparedServerUpgrade(serverDir, profile, { sourceDir: preparedDir, loader: 'paper', gameVersion: '1.21.4', assertSource: async () => {},
      profile: { ...profile, args: ['-Xmx2G', '-jar', 'paper-server.jar', 'nogui'] } });
  } catch (caught) { error = caught; }
  finally { fsp.copyFile = copyFile; fsp.rename = rename; syncBuiltinESMExports(); }

  assert.ok(error, 'the switch fails');
  assert.match(error.message, /\.seedhost-upgrade-rollback-/, 'the error names the folder that still holds the originals');
  const kept = (await readdir(serverDir)).find((name) => name.startsWith('.seedhost-upgrade-rollback-'));
  assert.ok(kept, 'the set-aside folder is kept');
  assert.equal(await readFile(path.join(serverDir, kept, 'server.jar'), 'utf8'), 'ORIGINAL-SERVER-JAR', 'the original server.jar survives');
  assert.equal(await readFile(path.join(serverDir, 'libraries', 'lib.jar'), 'utf8'), 'ORIGINAL-LIBRARY', 'everything that could be restored was restored');
  await assert.rejects(access(path.join(serverDir, 'paper-server.jar')), 'partial new files are removed');
});
