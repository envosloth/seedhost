import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkInstallFolder } from '../dist/src/core/install-folder-guard.js';

const scratch = process.env.TMPDIR || process.env.TEMP || process.env.TMP || path.resolve('.test-data');

async function fixture(t) {
  const root = await mkdtemp(path.join(scratch, 'install-guard-'));
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => undefined));
  const payload = path.join(root, 'staged', 'SeedHost-win32-x64');
  await mkdir(path.join(payload, 'resources', 'app'), { recursive: true });
  for (const name of ['SeedHost.exe', 'LICENSE', 'resources.pak', 'icudtl.dat']) await writeFile(path.join(payload, name), 'x');
  const install = path.join(root, 'apps', 'SeedHost');
  await mkdir(path.join(install, 'resources'), { recursive: true });
  await mkdir(path.join(install, 'locales'), { recursive: true });
  for (const name of ['SeedHost.exe', 'LICENSE', 'resources.pak', 'icudtl.dat']) await writeFile(path.join(install, name), 'old');
  return { root, payload, install };
}

test('a dedicated SeedHost folder, including leftovers of an older build, may be updated', async (t) => {
  const { root, payload, install } = await fixture(t);
  await writeFile(path.join(install, 'chrome_200_percent.pak'), 'old');
  await writeFile(path.join(install, 'vk_swiftshader.dll'), 'old');
  await writeFile(path.join(install, 'libvulkan.so.1'), 'old');
  await writeFile(path.join(install, 'Thumbs.db'), 'os');
  assert.deepEqual(await checkInstallFolder(install, payload, { platform: 'win32', homeDirectory: path.join(root, 'home') }), { ok: true });
});

test('a folder that also holds the user\'s own files is refused and lists them', async (t) => {
  const { root, payload, install } = await fixture(t);
  await writeFile(path.join(install, 'tax-return-2026.pdf'), 'precious');
  await mkdir(path.join(install, 'Holiday photos'));
  const verdict = await checkInstallFolder(install, payload, { platform: 'win32', homeDirectory: path.join(root, 'home') });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'unexpected-entries');
  assert.deepEqual(verdict.unexpected, ['Holiday photos', 'tax-return-2026.pdf']);
  assert.match(verdict.message, /folder of their own/);
});

test('shared folders and drive roots are refused even when they look clean', async (t) => {
  const { root, payload } = await fixture(t);
  const home = path.join(root, 'home');
  for (const name of ['Downloads', 'Desktop']) {
    const folder = path.join(home, name);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'SeedHost.exe'), 'x');
    const verdict = await checkInstallFolder(folder, payload, { platform: 'linux', homeDirectory: home });
    assert.equal(verdict.ok, false);
    assert.equal(verdict.reason, 'shared-folder');
  }
  const rootVerdict = await checkInstallFolder(path.parse(root).root, payload, { platform: 'linux', homeDirectory: home });
  assert.equal(rootVerdict.reason, 'shared-folder');
});

test('Windows folder names are compared without case', async (t) => {
  const { root, payload, install } = await fixture(t);
  await writeFile(path.join(install, 'RESOURCES.PAK'), 'old');
  assert.deepEqual(await checkInstallFolder(install, payload, { platform: 'win32', homeDirectory: path.join(root, 'home') }), { ok: true });
  const homeDownloads = path.join(root, 'home', 'Downloads');
  await mkdir(homeDownloads, { recursive: true });
  const verdict = await checkInstallFolder(path.join(root, 'home', 'DOWNLOADS'), payload, { platform: 'win32', homeDirectory: path.join(root, 'home') });
  assert.equal(verdict.ok, false);
});
