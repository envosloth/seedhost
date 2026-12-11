// Builds the GitHub release assets from VERIFIED packaged folders:
// - Windows: SeedHost-<version>-win32-x64.zip (using Windows bsdtar)
// - Linux:   SeedHost-<version>-linux-x64.tar.gz (using posix-targz.mjs with explicit 0755/0644 modes)
// - Shared:  SHA256SUMS.txt (consumed by the in-app updater on both platforms)
//
// Each package is selected strictly by its manifest version, never by folder recency. After archiving,
// every archive is extracted again and every entry is compared (path, size, SHA-256) against the packaged folder.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { createPosixTarGz } from './posix-targz.mjs';

const root = process.cwd();
const p = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const releaseRoot = path.join(root, 'release');
const tarExe = process.platform === 'win32' ? 'C:/Windows/System32/tar.exe' : 'tar';
const requireLinux = process.argv.includes('--require-linux');
const requireWindows = process.argv.includes('--require-windows');

const targets = [
  { id: 'win32', top: 'SeedHost-win32-x64', exe: 'SeedHost.exe', archiveName: `SeedHost-${p.version}-win32-x64.zip` },
  { id: 'linux', top: 'SeedHost-linux-x64', exe: 'SeedHost', archiveName: `SeedHost-${p.version}-linux-x64.tar.gz` },
];

const foundByTarget = new Map(targets.map((t) => [t.id, []]));
for (const name of await readdir(releaseRoot).catch(() => [])) {
  if (!name.startsWith('alpha-')) continue;
  const directory = path.join(releaseRoot, name);
  let manifest;
  try {
    manifest = JSON.parse(await readFile(path.join(directory, 'package-manifest.json'), 'utf8'));
  } catch { continue; }
  for (const target of targets) {
    const packageDir = path.join(directory, target.top);
    try {
      await access(path.join(packageDir, target.exe));
    } catch { continue; }
    if (manifest.version !== p.version) {
      console.log(`SKIP ${name} (${target.id}): package version ${JSON.stringify(manifest.version)} != ${p.version}`);
      continue;
    }
    foundByTarget.get(target.id).push({ name, directory, packageDir, manifest, target });
  }
}

for (const target of targets) {
  const list = foundByTarget.get(target.id);
  if (list.length > 1) {
    throw new Error(`Ambiguous ${target.id} release: ${list.map((c) => c.name).join(', ')} all claim ${p.version}. Remove stale package(s) first.`);
  }
}

const winCandidate = foundByTarget.get('win32')[0] ?? null;
const linuxCandidate = foundByTarget.get('linux')[0] ?? null;
if (requireWindows && !winCandidate) {
  throw new Error(`No release/alpha-*/SeedHost-win32-x64 package built from ${p.version} was found; run npm run package:windows first`);
}
if (requireLinux && !linuxCandidate) {
  throw new Error(`No release/alpha-*/SeedHost-linux-x64 package built from ${p.version} was found; run npm run package:linux first`);
}
if (!winCandidate && !linuxCandidate) {
  throw new Error(`No release/alpha-* package built from ${p.version} was found; run npm run package:windows and/or npm run package:linux first`);
}

async function fileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    const s = createReadStream(filePath);
    s.on('data', (chunk) => h.update(chunk));
    s.on('error', reject);
    s.on('end', () => resolve(h.digest('hex')));
  });
}

async function inventory(directory, prefix = '') {
  const files = new Map();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      for (const [key, value] of await inventory(absolute, relative)) files.set(key, value);
      continue;
    }
    if (!entry.isFile()) throw new Error(`Unsupported entry in packaged release: ${relative}`);
    const info = await stat(absolute);
    files.set(relative, { size: info.size, hash: await fileSha256(absolute) });
  }
  return files;
}

async function verifyArchive(archivePath, packageDir, top, extractFlags) {
  const expected = await inventory(packageDir);
  if (!expected.size) throw new Error('The packaged folder is empty');
  const extractRoot = await mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(), 'seedhost-release-verify-'));
  try {
    const extract = spawnSync(tarExe, [...extractFlags, archivePath, '-C', extractRoot], { stdio: 'inherit' });
    if (extract.error || extract.status !== 0) throw new Error(`The release archive ${path.basename(archivePath)} could not be extracted for verification`);
    const actual = await inventory(path.join(extractRoot, top));
    let compared = 0;
    for (const [relative, want] of expected) {
      const got = actual.get(relative);
      if (!got) throw new Error(`Release archive is missing ${relative}`);
      if (got.size !== want.size || got.hash !== want.hash) throw new Error(`Release archive entry ${relative} does not match the tested package`);
      compared++;
    }
    if (actual.size !== expected.size) throw new Error(`Release archive has ${actual.size} entries but the package has ${expected.size}`);
    return compared;
  } finally {
    await rm(extractRoot, { recursive: true, force: true });
  }
}

const sumLines = [];

if (winCandidate) {
  const zipPath = path.join(releaseRoot, winCandidate.target.archiveName);
  await rm(zipPath, { force: true });
  const tar = spawnSync(tarExe, ['-a', '-c', '-f', zipPath, '-C', winCandidate.directory, winCandidate.target.top], { stdio: 'inherit' });
  if (tar.error || tar.status !== 0) throw new Error('tar failed: ' + (tar.error ? tar.error.message : 'exit ' + tar.status));
  const compared = await verifyArchive(zipPath, winCandidate.packageDir, winCandidate.target.top, ['-x', '-f']);
  const hash = await fileSha256(zipPath);
  const size = (await stat(zipPath)).size;
  sumLines.push(`${hash}  ${winCandidate.target.archiveName}`);
  console.log(`RELEASE_ZIP_ENTRIES_VERIFIED=${compared}`);
  console.log('PACKAGE_DIRECTORY=' + winCandidate.packageDir);
  console.log('PACKAGE_MANIFEST_VERSION=' + winCandidate.manifest.version);
  console.log('RELEASE_ZIP=' + zipPath);
  console.log('RELEASE_ZIP_BYTES=' + size);
  console.log('RELEASE_ZIP_SHA256=' + hash);
}

if (linuxCandidate) {
  const tarGzPath = path.join(releaseRoot, linuxCandidate.target.archiveName);
  await rm(tarGzPath, { force: true });
  await createPosixTarGz(linuxCandidate.packageDir, linuxCandidate.target.top, tarGzPath);
  const compared = await verifyArchive(tarGzPath, linuxCandidate.packageDir, linuxCandidate.target.top, ['-x', '-z', '-f']);
  const listing = spawnSync(tarExe, ['-t', '-v', '-z', '-f', tarGzPath], { encoding: 'utf8' });
  if (listing.error || listing.status !== 0) throw new Error('Could not inspect Linux release archive permissions');
  for (const requiredExec of ['SeedHost-linux-x64/SeedHost', 'SeedHost-linux-x64/seedhost-launch.sh', 'SeedHost-linux-x64/install-launcher.sh']) {
    const line = listing.stdout.split(/\r?\n/).find((row) => row.trim().endsWith(requiredExec));
    if (!line || !line.startsWith('-rwxr-xr-x')) {
      throw new Error(`Expected -rwxr-xr-x mode on ${requiredExec}, got: ${line ?? 'missing'}`);
    }
  }
  const hash = await fileSha256(tarGzPath);
  const size = (await stat(tarGzPath)).size;
  sumLines.push(`${hash}  ${linuxCandidate.target.archiveName}`);
  console.log(`RELEASE_LINUX_ENTRIES_VERIFIED=${compared}`);
  console.log('LINUX_PACKAGE_DIRECTORY=' + linuxCandidate.packageDir);
  console.log('LINUX_PACKAGE_MANIFEST_VERSION=' + linuxCandidate.manifest.version);
  console.log('RELEASE_LINUX_TARGZ=' + tarGzPath);
  console.log('RELEASE_LINUX_TARGZ_BYTES=' + size);
  console.log('RELEASE_LINUX_TARGZ_SHA256=' + hash);
}

const sums = path.join(releaseRoot, 'SHA256SUMS.txt');
await writeFile(sums, sumLines.join('\n') + '\n');
console.log('SHA256SUMS=' + sums);
