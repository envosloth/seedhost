import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { APPLY_LINUX_SOURCE_UPDATE_SCRIPT, APPLY_LINUX_UPDATE_SCRIPT, APPLY_UPDATE_SCRIPT, Updater, compareVersions, normalizeTag, packageNameFor, parseVersion, resolveInstallMode, selectUpdate } from '../dist/src/core/updater.js';
import { createPosixTarGz } from '../tools/posix-targz.mjs';

const scratch = process.env.TMPDIR || process.env.TEMP || process.env.TMP || path.resolve('.test-data');
const waitFor = async (check, { timeout = 20000, interval = 150 } = {}) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check().catch(() => null);
    if (value) return value;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
};
const powershell = (args) => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], { encoding: 'utf8' });
const psQuote = (value) => `'${value.replaceAll("'", "''")}'`;

async function makeFixtureZip(root) {
  const source = path.join(root, 'zip-source');
  const payload = path.join(source, 'SeedHost-win32-x64');
  await mkdir(path.join(payload, 'resources', 'app'), { recursive: true });
  await writeFile(path.join(payload, 'SeedHost.exe'), 'new-exe-bytes');
  await writeFile(path.join(payload, 'LICENSE'), 'MIT fixture license');
  await writeFile(path.join(payload, 'resources', 'app', 'package.json'), JSON.stringify({ name: 'seedhost', version: '0.6.0-alpha' }));
  // Doubles as the relaunch marker for the apply-script test: a file that reports when it started.
  await writeFile(path.join(payload, 'SeedHost.cmd'), '@echo off\r\necho launched > "%~dp0relaunched.marker"\r\nexit /b 0\r\n');
  const zip = path.join(root, 'SeedHost-0.6.0-alpha-win32-x64.zip');
  const result = spawnSync('C:/Windows/System32/tar.exe', ['-a', '-c', '-f', zip, '-C', source, 'SeedHost-win32-x64'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const bytes = await readFile(zip);
  return { zip, bytes, name: path.basename(zip), sha: createHash('sha256').update(bytes).digest('hex') };
}

function releasesServer(shape) {
  const server = createServer((request, response) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    if (request.url?.startsWith('/repos/seedhost/seedhost/releases')) {
      const assets = [];
      if (shape.withZip !== false) assets.push({ name: shape.name, browser_download_url: `${base}/dl/${shape.name}`, size: shape.bytes.length });
      if (shape.withChecksum !== false) assets.push({ name: 'SHA256SUMS.txt', browser_download_url: `${base}/dl/SHA256SUMS.txt`, size: 120 });
      const releases = [
        { tag_name: 'v0.7.0-alpha', draft: false, prerelease: true, published_at: '2026-10-07T00:00:00Z', body: 'no asset here', assets: [] },
        { tag_name: 'v0.6.0-alpha', draft: false, prerelease: true, published_at: '2026-10-07T00:00:00Z', body: 'In-app updates.\n\n- check, verify, install', assets },
      ];
      const body = Buffer.from(JSON.stringify(releases));
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length });
      return response.end(body);
    }
    // GitHub serves release assets through a redirect to a CDN URL that carries signed query parameters,
    // so the fixture does the same: the clean /dl/ URL 302s to a query-carrying /cdn/ URL.
    if (request.url === `/dl/${shape.name}`) {
      response.writeHead(302, { location: `${base}/cdn/${shape.name}?sig=fixture&jwt=fixture-token` });
      return response.end();
    }
    if (request.url?.startsWith(`/cdn/${shape.name}?`)) {
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': shape.bytes.length });
      return response.end(shape.bytes);
    }
    if (request.url === '/dl/SHA256SUMS.txt') {
      response.writeHead(302, { location: `${base}/cdn/SHA256SUMS.txt?sig=fixture&jwt=fixture-token` });
      return response.end();
    }
    if (request.url?.startsWith('/cdn/SHA256SUMS.txt?')) {
      const body = Buffer.from(`${shape.sha}  ${shape.name}\n`);
      response.writeHead(200, { 'content-type': 'text/plain', 'content-length': body.length });
      return response.end(body);
    }
    response.writeHead(404);
    response.end();
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

test('version handling: parsing, ordering, tags and package names', () => {
  assert.deepEqual(parseVersion('0.6.0-alpha'), { numbers: [0, 6, 0], prerelease: ['alpha'] });
  assert.equal(parseVersion('0.6'), null);
  assert.equal(parseVersion('v0.6.0'), null);
  assert.equal(parseVersion('0.6.0-'), null);
  assert.equal(compareVersions('0.5.0', '0.6.0-alpha'), -1);
  assert.equal(compareVersions('0.6.0-alpha', '0.6.0-beta'), -1);
  assert.equal(compareVersions('0.6.0-beta', '0.6.0'), -1);
  assert.equal(compareVersions('0.6.0', '0.6.0'), 0);
  assert.equal(compareVersions('0.6.1-alpha', '0.6.0'), 1);
  assert.equal(compareVersions('1.0.0-alpha.2', '1.0.0-alpha.10'), -1);
  assert.equal(compareVersions('nope', '1.0.0'), null);
  assert.equal(normalizeTag('v0.6.0-alpha'), '0.6.0-alpha');
  assert.equal(normalizeTag('0.6.0'), '0.6.0');
  assert.equal(normalizeTag('latest'), null);
  assert.equal(packageNameFor('0.6.0-alpha', 'win32', 'x64'), 'SeedHost-0.6.0-alpha-win32-x64.zip');
  assert.equal(packageNameFor('0.6.0-alpha', 'linux', 'x64'), 'SeedHost-0.6.0-alpha-linux-x64.tar.gz');
  assert.equal(packageNameFor('0.6.0-alpha', 'darwin', 'arm64'), null);
  assert.equal(resolveInstallMode({ platform: 'win32', arch: 'x64', packaged: true }), 'package');
  assert.equal(resolveInstallMode({ platform: 'win32', arch: 'x64', packaged: false }), 'unsupported');
  assert.equal(resolveInstallMode({ platform: 'linux', arch: 'x64', packaged: true }), 'package');
  assert.equal(resolveInstallMode({ platform: 'linux', arch: 'x64', packaged: false, sourceRoot: '/home/user/seedhost' }), 'source');
  assert.equal(resolveInstallMode({ platform: 'linux', arch: 'arm64', packaged: false, sourceRoot: '/home/user/seedhost' }), 'source');
  assert.equal(resolveInstallMode({ platform: 'linux', arch: 'x64', packaged: false }), 'unsupported');
  assert.equal(resolveInstallMode({ platform: 'darwin', arch: 'arm64', packaged: true }), 'unsupported');
});

test('release selection skips drafts, old versions, and releases without a matching package', () => {
  const zip = (version) => ({ name: `SeedHost-${version}-win32-x64.zip`, browser_download_url: `https://github.com/seedhost/seedhost/releases/download/v${version}/SeedHost-${version}-win32-x64.zip`, size: 1000 });
  const releases = [
    { tag_name: 'v9.9.9', draft: true, assets: [zip('9.9.9')] },
    { tag_name: 'v0.4.0-alpha', draft: false, assets: [zip('0.4.0-alpha')] },
    { tag_name: 'v0.7.0-alpha', draft: false, assets: [] },
    { tag_name: 'not-a-version', draft: false, assets: [zip('nope')] },
    { tag_name: 'v0.6.1-alpha', draft: false, prerelease: true, published_at: '2026-10-07T00:00:00Z', body: 'notes', assets: [zip('0.6.1-alpha'), { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/seedhost/seedhost/releases/download/v0.6.1-alpha/SHA256SUMS.txt', size: 50 }] },
    { tag_name: 'v0.6.0-alpha', draft: false, prerelease: true, assets: [zip('0.6.0-alpha')] },
  ];
  const chosen = selectUpdate(releases, '0.5.0', 'win32', 'x64');
  assert.equal(chosen?.version, '0.6.1-alpha');
  assert.equal(chosen?.asset.name, 'SeedHost-0.6.1-alpha-win32-x64.zip');
  assert.equal(chosen?.checksum?.name, 'SHA256SUMS.txt');
  assert.equal(selectUpdate(releases, '0.6.1-alpha', 'win32', 'x64'), null);
  assert.equal(selectUpdate(releases, '0.5.0', 'linux', 'x64'), null);
  assert.equal(selectUpdate('garbage', '0.5.0', 'win32', 'x64'), null);

  // Linux packaged mode selects linux-x64.tar.gz assets and skips Windows-only releases.
  const tgz = (version) => ({ name: `SeedHost-${version}-linux-x64.tar.gz`, browser_download_url: `https://github.com/seedhost/seedhost/releases/download/v${version}/SeedHost-${version}-linux-x64.tar.gz`, size: 2000 });
  const mixed = [
    { tag_name: 'v0.9.3-beta', draft: false, assets: [zip('0.9.3-beta')] },
    { tag_name: 'v0.9.2-beta', draft: false, body: 'linux build', assets: [zip('0.9.2-beta'), tgz('0.9.2-beta'), { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/seedhost/seedhost/releases/download/v0.9.2-beta/SHA256SUMS.txt', size: 120 }] },
  ];
  const linuxPkg = selectUpdate(mixed, '0.9.1-beta', 'linux', 'x64');
  assert.equal(linuxPkg?.version, '0.9.2-beta');
  assert.equal(linuxPkg?.asset?.name, 'SeedHost-0.9.2-beta-linux-x64.tar.gz');
  assert.equal(linuxPkg?.mode, 'package');

  // Linux source-checkout mode picks the newest non-draft semver release even without a Linux tarball asset.
  const linuxSrc = selectUpdate(mixed, '0.9.1-beta', 'linux', 'x64', { mode: 'source' });
  assert.equal(linuxSrc?.version, '0.9.3-beta');
  assert.equal(linuxSrc?.asset, null);
  assert.equal(linuxSrc?.mode, 'source');
  assert.equal(selectUpdate(mixed, '0.9.3-beta', 'linux', 'x64', { mode: 'source' }), null);
});

test('check, download, verify and stage a fixture release through the real pipeline', { skip: process.platform !== 'win32' }, async (t) => {
  const root = await mkdtemp(path.join(scratch, 'updater-fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => undefined));
  const fixture = await makeFixtureZip(root);
  const { server, base } = await releasesServer({ ...fixture, sha: fixture.sha });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const updater = new Updater({ root: path.join(root, 'updates'), currentVersion: '0.5.0', packaged: false, platform: 'win32', arch: 'x64', apiOrigin: base });

  const checked = await updater.check();
  assert.equal(checked.error, null);
  assert.equal(checked.latest?.version, '0.6.0-alpha', 'newer unusable release (0.7.0 without asset) is skipped');
  assert.equal(checked.busy, null, 'a completed check must not keep the controls disabled');
  assert.equal(checked.upToDate, false);
  assert.ok(checked.checkedAt);

  // A stale staging directory from a different version is pruned once a new one stages.
  await mkdir(path.join(root, 'updates', 'v0.5.5-alpha'), { recursive: true });
  const downloaded = await updater.download();
  assert.equal(downloaded.staged?.version, '0.6.0-alpha');
  assert.equal(await readFile(path.join(downloaded.staged.payloadRoot, 'SeedHost.exe'), 'utf8'), 'new-exe-bytes');
  assert.equal(downloaded.busy, null, 'a verified download is ready to install without another poll');
  const stagingFiles = await readdir(downloaded.staged.directory);
  assert.ok(stagingFiles.includes(fixture.name), 'the verified archive is kept for reference');
  assert.ok(!stagingFiles.some((name) => name.endsWith('.part')), 'no partial download remains');
  await assert.rejects(readdir(path.join(root, 'updates', 'v0.5.5-alpha')), /ENOENT/, 'older staged versions are pruned');

  // The same fixture against a newer installed version reports up to date.
  const current = new Updater({ root: path.join(root, 'updates-current'), currentVersion: '0.6.0-alpha', packaged: true, platform: 'win32', arch: 'x64', apiOrigin: base });
  const second = await current.check();
  assert.equal(second.upToDate, true);
  assert.equal(second.latest, null);
});

test('a wrong SHA-256 fails closed and leaves nothing staged', { skip: process.platform !== 'win32' }, async (t) => {
  const root = await mkdtemp(path.join(scratch, 'updater-badsum-'));
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => undefined));
  const fixture = await makeFixtureZip(root);
  const { server, base } = await releasesServer({ ...fixture, sha: '0'.repeat(64) });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const updater = new Updater({ root: path.join(root, 'updates'), currentVersion: '0.5.0', packaged: false, platform: 'win32', arch: 'x64', apiOrigin: base });
  await updater.check();
  await assert.rejects(updater.download(), /SHA-256/);
  assert.equal(updater.status().staged, null);
  const files = await readdir(path.join(root, 'updates', 'v0.6.0-alpha')).catch(() => []);
  assert.ok(!files.some((name) => name.endsWith('.part')), 'the failed partial download is removed');
});

test('a release without a checksum asset refuses to download', { skip: process.platform !== 'win32' }, async (t) => {
  const root = await mkdtemp(path.join(scratch, 'updater-nosum-'));
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => undefined));
  const fixture = await makeFixtureZip(root);
  const { server, base } = await releasesServer({ ...fixture, withChecksum: false });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const updater = new Updater({ root: path.join(root, 'updates'), currentVersion: '0.5.0', packaged: false, platform: 'win32', arch: 'x64', apiOrigin: base });
  await updater.check();
  await assert.rejects(updater.download(), /checksum/i);
  assert.equal(updater.status().staged, null);
});

test('install refuses when the app is not packaged or nothing is staged', async () => {
  const updater = new Updater({ root: path.join(scratch, 'updater-guards'), currentVersion: '0.5.0', packaged: false, platform: 'win32', arch: 'x64' });
  await assert.rejects(updater.install(), /staged/i);
});

test('the apply script waits for the app, swaps the install folder and relaunches', { skip: process.platform !== 'win32' }, async (t) => {
  const root = await mkdtemp(path.join(scratch, 'updater-apply-'));
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => undefined));
  const fixture = await makeFixtureZip(root);
  const { server, base } = await releasesServer({ ...fixture, sha: fixture.sha });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const install = path.join(root, 'fake-install');
  await mkdir(install, { recursive: true });
  await writeFile(path.join(install, 'SeedHost.exe'), 'old-exe-bytes');
  await writeFile(path.join(install, 'stale-old-build.pak'), 'left by an older build; removed by the mirror');
  // The "app" the script must wait for: a real process that exits on its own shortly.
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 2400)'], { stdio: 'ignore' });
  t.after(() => sleeper.kill());
  const updater = new Updater({
    root: path.join(root, 'updates'), currentVersion: '0.5.0', packaged: true, platform: 'win32', arch: 'x64', apiOrigin: base,
    executablePath: path.join(install, 'SeedHost.cmd'), waitPid: sleeper.pid,
  });
  await updater.check();
  await updater.download();
  const started = await updater.install();
  assert.ok(started.scriptPath.endsWith('apply-update.ps1'));
  await waitFor(async () => (await readFile(path.join(install, 'relaunched.marker'), 'utf8')).includes('launched'), { timeout: 25000 });
  assert.equal(await readFile(path.join(install, 'SeedHost.exe'), 'utf8'), 'new-exe-bytes');
  assert.equal(await readFile(path.join(install, 'LICENSE'), 'utf8'), 'MIT fixture license');
  await assert.rejects(readFile(path.join(install, 'stale-old-build.pak')), /ENOENT/, 'mirror removes files that are no longer part of the app');
  const stagedDirectory = updater.status().staged?.directory;
  assert.ok(stagedDirectory);
  await waitFor(async () => { try { await readdir(stagedDirectory); return false; } catch { return true; } }, { timeout: 25000 });
});

test('apply script waits for target helper processes, relaunches visibly with --updated, and retries early exits', () => {
  const fallback = APPLY_UPDATE_SCRIPT.slice(APPLY_UPDATE_SCRIPT.lastIndexOf('Write-Log ("failed:'));
  assert.match(fallback, /ProfileRoot/, 'failure must never relaunch an isolated update against the default profile');
  assert.doesNotMatch(fallback, /--updated/, 'a failed apply must not announce success');
  assert.match(APPLY_UPDATE_SCRIPT, /WindowStyle = 'Normal'/);
  assert.match(APPLY_UPDATE_SCRIPT, /--updated/);
  assert.match(APPLY_UPDATE_SCRIPT, /Start-Relaunch/);
  assert.match(APPLY_UPDATE_SCRIPT, /\$proc\.HasExited/);
  assert.match(APPLY_UPDATE_SCRIPT, /\$targetPrefix/);
});

test('desktop updateInstall blocks when any server is active and triggers clean quit after install', async () => {
  const main = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  const match = main.match(/case 'updateInstall':([\s\S]*?)case 'windowMinimize':/);
  assert.ok(match, 'updateInstall handler exists');
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const invoke = new AsyncFunction('app', 'updater', 'backend', 'quit', match[1]);
  const staged = { version: '0.7.1-alpha', tag: 'v0.7.1-alpha', directory: 'C:/tmp/u', payloadRoot: 'C:/tmp/u/staged' };
  let installed = 0, quitCalls = 0;
  const updater = { status: () => ({ staged }), install: async () => { installed++; return {}; } };
  const app = { isPackaged: true };
  if (process.platform === 'win32' || process.platform === 'linux') {
    await assert.rejects(
      invoke(app, updater, { getState: async () => ({ busy: null, servers: [{ id: 's1', state: 'running', processAlive: true }] }) }, () => { quitCalls++; return Promise.resolve(true); }),
      /Stop the server/i
    );
    assert.equal(installed, 0);
    // Unpackaged non-source install is refused, while unpackaged source-mode install is allowed.
    await assert.rejects(
      invoke({ isPackaged: false }, updater, { getState: async () => ({ busy: null, servers: [] }) }, () => { quitCalls++; return Promise.resolve(true); }),
      /packaged app/i
    );
    let sourceInstalled = 0, sourceQuitCalls = 0;
    const sourceUpdater = { status: () => ({ staged: { ...staged, mode: 'source' } }), install: async () => { sourceInstalled++; return {}; } };
    await invoke({ isPackaged: false }, sourceUpdater, { getState: async () => ({ busy: null, servers: [] }) }, () => { sourceQuitCalls++; return Promise.resolve(true); });
    assert.equal(sourceInstalled, 1);
    await waitFor(async () => sourceQuitCalls === 1, { timeout: 2000, interval: 25 });

    await invoke(app, updater, { getState: async () => ({ busy: null, servers: [{ id: 's1', state: 'offline', processAlive: false }] }) }, () => { quitCalls++; return Promise.resolve(true); });
    assert.equal(installed, 1);
    await waitFor(async () => quitCalls === 1, { timeout: 2000, interval: 25 });
  }
  // Verify single-instance lock retry on --updated and lock release on quit exist in main.js.
  assert.match(main, /restartedAfterUpdate/);
  assert.match(main, /releaseSingleInstanceLock/);
});

test('Linux packaged .tar.gz pipeline verifies SHA-256, sets POSIX +x modes, handles PAX long paths, and extracts cleanly', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'updater-linux-pkg-'));
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => undefined));
  const payload = path.join(root, 'src-linux', 'SeedHost-linux-x64');
  const deepDir = path.join(payload, 'resources', 'app', 'node_modules', 'very-long-package-name-segment-alpha', 'nested-segment-beta', 'nested-segment-gamma');
  await mkdir(deepDir, { recursive: true });
  await writeFile(path.join(payload, 'SeedHost'), 'linux-elf-bytes');
  await writeFile(path.join(payload, 'seedhost-launch.sh'), '#!/usr/bin/env bash\nexec "$0"\n');
  await writeFile(path.join(payload, 'install-launcher.sh'), '#!/usr/bin/env bash\necho ok\n');
  await writeFile(path.join(payload, 'resources', 'app', 'package.json'), JSON.stringify({ name: 'seedhost', version: '0.6.0-alpha' }));
  await writeFile(path.join(deepDir, 'long-path-verification-file-exceeding-one-hundred-bytes.txt'), 'pax-ok');

  const tarGzPath = path.join(root, 'SeedHost-0.6.0-alpha-linux-x64.tar.gz');
  await createPosixTarGz(payload, 'SeedHost-linux-x64', tarGzPath);
  const bytes = await readFile(tarGzPath);
  const sha = createHash('sha256').update(bytes).digest('hex');

  // Verify the archive itself encodes explicit POSIX execute bits (critical when built on Windows).
  const tarExe = process.platform === 'win32' ? 'C:/Windows/System32/tar.exe' : 'tar';
  const listing = spawnSync(tarExe, ['-t', '-v', '-z', '-f', tarGzPath], { encoding: 'utf8' });
  assert.equal(listing.status, 0, listing.stderr);
  const lines = listing.stdout.split(/\r?\n/);
  assert.ok(lines.some((line) => line.startsWith('-rwxr-xr-x') && line.trim().endsWith('SeedHost-linux-x64/SeedHost')), 'SeedHost has 0755 mode');
  assert.ok(lines.some((line) => line.startsWith('-rwxr-xr-x') && line.trim().endsWith('SeedHost-linux-x64/seedhost-launch.sh')), 'seedhost-launch.sh has 0755 mode');
  assert.ok(lines.some((line) => line.startsWith('-rw-r--r--') && line.trim().endsWith('package.json')), 'regular files have 0644 mode');

  const { server, base } = await releasesServer({ name: path.basename(tarGzPath), bytes, sha });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const updater = new Updater({ root: path.join(root, 'updates'), currentVersion: '0.5.0', packaged: true, platform: 'linux', arch: 'x64', apiOrigin: base });
  const checked = await updater.check();
  assert.equal(checked.error, null);
  assert.equal(checked.installMode, 'package');
  assert.equal(checked.canInstall, true);
  assert.equal(checked.latest?.version, '0.6.0-alpha');
  assert.equal(checked.latest?.asset?.name, 'SeedHost-0.6.0-alpha-linux-x64.tar.gz');

  const downloaded = await updater.download();
  assert.equal(downloaded.staged?.version, '0.6.0-alpha');
  assert.equal(downloaded.staged?.mode, 'package');
  assert.equal(await readFile(path.join(downloaded.staged.payloadRoot, 'SeedHost'), 'utf8'), 'linux-elf-bytes');
  assert.equal(
    await readFile(path.join(downloaded.staged.payloadRoot, 'resources', 'app', 'node_modules', 'very-long-package-name-segment-alpha', 'nested-segment-beta', 'nested-segment-gamma', 'long-path-verification-file-exceeding-one-hundred-bytes.txt'), 'utf8'),
    'pax-ok',
    'PAX long path extracted cleanly',
  );

  // Path-traversal entry inside a .tar.gz archive fails closed before extracting.
  const { gzipSync } = await import('node:zlib');
  const badHeader = Buffer.alloc(512);
  badHeader.write('../escape.txt', 0, 'utf8');
  badHeader.write('0000644\0', 100, 'ascii');
  badHeader.write('0000000\0', 108, 'ascii');
  badHeader.write('0000000\0', 116, 'ascii');
  badHeader.write('00000000004\0', 124, 'ascii');
  badHeader.write('00000000000\0', 136, 'ascii');
  badHeader.fill(0x20, 148, 156);
  badHeader.write('0', 156, 'ascii');
  badHeader.write('ustar\x0000', 257, 'ascii');
  let sum = 0; for (let i = 0; i < 512; i++) sum += badHeader[i];
  badHeader.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  const badData = Buffer.alloc(512); badData.write('evil', 0, 'utf8');
  const badTarGz = gzipSync(Buffer.concat([badHeader, badData, Buffer.alloc(1024)]));
  const badSha = createHash('sha256').update(badTarGz).digest('hex');
  const { server: badServer, base: badBase } = await releasesServer({ name: 'SeedHost-0.6.0-alpha-linux-x64.tar.gz', bytes: badTarGz, sha: badSha });
  t.after(() => new Promise((resolve) => badServer.close(resolve)));
  const badUpdater = new Updater({ root: path.join(root, 'updates-bad'), currentVersion: '0.5.0', packaged: true, platform: 'linux', arch: 'x64', apiOrigin: badBase });
  await badUpdater.check();
  await assert.rejects(badUpdater.download(), /unsafe parent path/i);
  assert.equal(badUpdater.status().staged, null);
});

test('Linux source-checkout pipeline verifies annotated tag commit SHA, blocks dirty trees, and detects lockfile changes', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'updater-linux-src-'));
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => undefined));
  const git = (cwd, args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } });
    assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
    return r.stdout.trim();
  };

  const bare = path.join(root, 'origin.git');
  const authorRepo = path.join(root, 'author');
  const checkout = path.join(root, 'checkout');
  await mkdir(bare, { recursive: true });
  await mkdir(authorRepo, { recursive: true });
  git(bare, ['init', '--bare']);
  git(authorRepo, ['init']);
  git(authorRepo, ['config', 'user.name', 'Test Author']);
  git(authorRepo, ['config', 'user.email', 'test@localhost']);
  await writeFile(path.join(authorRepo, 'package.json'), JSON.stringify({ name: 'seedhost', version: '0.9.1-beta' }));
  await writeFile(path.join(authorRepo, 'package-lock.json'), '{"lockfileVersion":3,"v":1}\n');
  git(authorRepo, ['add', '.']);
  git(authorRepo, ['commit', '-m', 'v0.9.1-beta']);
  git(authorRepo, ['tag', 'v0.9.1-beta']);
  git(authorRepo, ['remote', 'add', 'origin', bare]);
  git(authorRepo, ['push', 'origin', 'HEAD', '--tags']);

  // Clone the older commit into the user's checkout.
  git(root, ['clone', bare, checkout]);
  git(checkout, ['checkout', '--quiet', 'v0.9.1-beta']);

  // Publish v0.9.2-beta (annotated tag + changed package-lock.json) to bare remote.
  await writeFile(path.join(authorRepo, 'package.json'), JSON.stringify({ name: 'seedhost', version: '0.9.2-beta' }));
  await writeFile(path.join(authorRepo, 'package-lock.json'), '{"lockfileVersion":3,"v":2}\n');
  git(authorRepo, ['add', '.']);
  git(authorRepo, ['commit', '-m', 'v0.9.2-beta']);
  const expectedCommitSha = git(authorRepo, ['rev-parse', 'HEAD']);
  git(authorRepo, ['tag', '-a', 'v0.9.2-beta', '-m', 'Release v0.9.2-beta']);
  const annotatedTagSha = git(authorRepo, ['rev-parse', 'refs/tags/v0.9.2-beta']);
  git(authorRepo, ['push', 'origin', 'HEAD', 'refs/tags/v0.9.2-beta']);

  let reportedCommitSha = expectedCommitSha;
  const server = createServer((req, res) => {
    if (req.url === '/repos/seedhost/seedhost/releases') {
      const body = Buffer.from(JSON.stringify([
        { tag_name: 'v0.9.2-beta', draft: false, prerelease: true, published_at: '2026-12-11T00:00:00Z', body: 'Linux source update.', assets: [] },
      ]));
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length });
      return res.end(body);
    }
    if (req.url === '/repos/seedhost/seedhost/git/ref/tags/v0.9.2-beta') {
      const body = Buffer.from(JSON.stringify({ object: { type: 'tag', sha: annotatedTagSha } }));
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length });
      return res.end(body);
    }
    if (req.url === `/repos/seedhost/seedhost/git/tags/${annotatedTagSha}`) {
      const body = Buffer.from(JSON.stringify({ object: { type: 'commit', sha: reportedCommitSha } }));
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length });
      return res.end(body);
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const updater = new Updater({
    root: path.join(root, 'updates'),
    currentVersion: '0.9.1-beta',
    packaged: false,
    platform: 'linux',
    arch: 'x64',
    sourceRoot: checkout,
    apiOrigin: base,
    gitRemoteUrl: bare,
  });

  const checked = await updater.check();
  assert.equal(checked.error, null);
  assert.equal(checked.installMode, 'source');
  assert.equal(checked.canInstall, true);
  assert.equal(checked.latest?.version, '0.9.2-beta');
  assert.equal(checked.latest?.mode, 'source');

  // Dirty tracked working tree refuses cleanly.
  await writeFile(path.join(checkout, 'package.json'), '{"dirty":true}\n');
  await assert.rejects(updater.download(), /uncommitted local changes/i);
  git(checkout, ['checkout', '--', 'package.json']);

  // Commit SHA mismatch against GitHub API fails closed.
  reportedCommitSha = 'f'.repeat(40);
  await assert.rejects(updater.download(), /did not match/i);
  assert.equal(updater.status().staged, null);

  // Matching commit SHA stages cleanly and detects package-lock.json change.
  reportedCommitSha = expectedCommitSha;
  const staged = await updater.download();
  assert.equal(staged.staged?.version, '0.9.2-beta');
  assert.equal(staged.staged?.mode, 'source');
  assert.equal(staged.staged?.commitSha, expectedCommitSha);
  assert.equal(staged.staged?.needsNpmInstall, true);
});

test('Linux apply scripts and launcher use pure LF, pass bash -n syntax check, and include rollback and secret-service flags', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'updater-bash-check-'));
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => undefined));

  const launcher = await readFile(new URL('../tools/install-linux-launcher.sh', import.meta.url), 'utf8');
  for (const [name, content] of [
    ['apply-linux.sh', APPLY_LINUX_UPDATE_SCRIPT],
    ['apply-linux-source.sh', APPLY_LINUX_SOURCE_UPDATE_SCRIPT],
    ['install-linux-launcher.sh', launcher],
  ]) {
    assert.ok(!content.includes('\r'), `${name} must use pure LF line endings`);
    const filePath = path.join(root, name);
    await writeFile(filePath, content, 'utf8');
    const bashCandidates = process.platform === 'win32'
      ? [
          ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'hermes', 'tools', 'git-2.56.1+1-win32-x64', 'bin', 'bash.exe')] : []),
          'C:\\Program Files\\Git\\bin\\bash.exe',
          'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
          'bash',
        ]
      : ['bash'];
    let checked = false;
    for (const bashBin of bashCandidates) {
      const res = spawnSync(bashBin, ['-n', filePath], { encoding: 'utf8' });
      if (!res.error) {
        assert.equal(res.status, 0, `${name} failed bash -n: ${res.stderr}`);
        checked = true;
        break;
      }
    }
    assert.ok(checked, `bash -n executed for ${name}`);
  }

  assert.match(APPLY_LINUX_UPDATE_SCRIPT, /--password-store=gnome-libsecret/);
  assert.match(APPLY_LINUX_UPDATE_SCRIPT, /--updated/);
  assert.match(APPLY_LINUX_UPDATE_SCRIPT, /seedhost-launch\.sh/);
  assert.match(APPLY_LINUX_UPDATE_SCRIPT, /fix_modes/);
  assert.match(APPLY_LINUX_SOURCE_UPDATE_SCRIPT, /git status --porcelain --untracked-files=no/);
  assert.match(APPLY_LINUX_SOURCE_UPDATE_SCRIPT, /git checkout --quiet "\$TAG"/);
  assert.match(APPLY_LINUX_SOURCE_UPDATE_SCRIPT, /rollback/);
  assert.match(APPLY_LINUX_SOURCE_UPDATE_SCRIPT, /npm ci --ignore-scripts/);
  assert.match(APPLY_LINUX_SOURCE_UPDATE_SCRIPT, /tsc -p tsconfig\.json/);
  assert.match(APPLY_LINUX_SOURCE_UPDATE_SCRIPT, /--password-store=gnome-libsecret/);
  assert.match(APPLY_LINUX_SOURCE_UPDATE_SCRIPT, /--updated/);
  assert.match(launcher, /SEEDHOST_LAUNCHER/);
  assert.match(launcher, /install_mode="packaged"/);
});


// A package download is judged by progress, not by total time: a ~160 MB release on a slow line must finish, and a
// transfer that stops sending data must fail with a plain reason instead of hanging or aborting mid-way.
function trickleServer({ total, chunk, everyMs, stallAfter = Infinity }) {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(total) });
    let sent = 0;
    const timer = setInterval(() => {
      if (sent >= stallAfter) return; // Keeps the connection open with no further data.
      const n = Math.min(chunk, total - sent);
      if (n <= 0) { clearInterval(timer); response.end(); return; }
      response.write(Buffer.alloc(n, 7)); sent += n;
    }, everyMs);
    response.on('close', () => clearInterval(timer));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

test('a slow but steady package download is not cut off by a fixed time limit', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'sh-update-slow-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { server, base } = await trickleServer({ total: 400, chunk: 20, everyMs: 60 });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  // Progress never pauses for 400 ms, but the whole transfer takes about 1.2 s: three times the stall window.
  const updater = new Updater({ root: path.join(root, 'updates'), currentVersion: '1.0.3', packaged: true, platform: 'win32', arch: 'x64', apiOrigin: base, downloadStallMs: 400 });
  const destination = path.join(root, 'package.part');
  const started = Date.now();
  await updater.streamToFile(`${base}/SeedHost-1.0.4-win32-x64.zip`, destination, 400, () => {});
  assert.ok(Date.now() - started > 800, 'the transfer outlived the stall window several times over');
  assert.equal((await readFile(destination)).length, 400);
});

test('a package download that stops receiving data fails with a plain reason', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'sh-update-stall-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { server, base } = await trickleServer({ total: 400, chunk: 20, everyMs: 30, stallAfter: 100 });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const updater = new Updater({ root: path.join(root, 'updates'), currentVersion: '1.0.3', packaged: true, platform: 'win32', arch: 'x64', apiOrigin: base, downloadStallMs: 400 });
  const started = Date.now();
  await assert.rejects(updater.streamToFile(`${base}/SeedHost-1.0.4-win32-x64.zip`, path.join(root, 'package.part'), 400, () => {}),
    /stopped receiving data/i);
  assert.ok(Date.now() - started < 5000, 'a stalled download gives up after the stall window, not after minutes');
});
