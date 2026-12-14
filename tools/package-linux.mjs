import { packager } from '@electron/packager';
import { access, chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { flipFuses, SEEDHOST_FUSES } from './electron-fuses.mjs';
import { PACKAGE_IGNORE, PACKAGE_MUST_NOT_CONTAIN } from './package-ignore.mjs';

const root = process.cwd();
const p = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
await access(path.join(root, p.main));
await mkdir(path.join(root, 'release'), { recursive: true });
const out = await mkdtemp(path.join(root, 'release', 'alpha-linux-'));
console.log('Packaging a local unsigned Linux x64 build. This is not a release approval or Minecraft verification.');
const directories = await packager({
  dir: root,
  name: 'SeedHost',
  platform: 'linux',
  arch: 'x64',
  out,
  asar: false,
  prune: true,
  overwrite: false,
  tmpdir: process.env.TMPDIR || out,
  ignore: PACKAGE_IGNORE,
});
assert.equal(directories.length, 1);
const directory = directories[0];
const executable = path.join(directory, 'SeedHost');
await access(executable);
const fuses = await flipFuses(executable, SEEDHOST_FUSES);
console.log('ELECTRON_FUSES=' + JSON.stringify(fuses));

// Wrapper script so Linux desktops (including Hyprland / Omarchy) always find the OS Secret Service.
const launchScript = `#!/usr/bin/env bash
set -euo pipefail
dir="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
# Electron does not detect every Linux Secret Service (e.g. under Hyprland); SeedHost refuses plaintext keys.
exec "$dir/SeedHost" --password-store=gnome-libsecret "$@"
`.replace(/\r\n/g, '\n');
const launchPath = path.join(directory, 'seedhost-launch.sh');
await writeFile(launchPath, launchScript, 'utf8');
await chmod(launchPath, 0o755).catch(() => undefined);

// Bundle the desktop-menu launcher installer (LF normalized) right inside the portable Linux folder.
const installerSource = (await readFile(path.join(root, 'tools', 'install-linux-launcher.sh'), 'utf8')).replace(/\r\n/g, '\n');
const installerPath = path.join(directory, 'install-launcher.sh');
await writeFile(installerPath, installerSource, 'utf8');
await chmod(installerPath, 0o755).catch(() => undefined);

const bundled = path.join(directory, 'resources', 'app');
for (const f of [p.main, 'apps/desktop/index.html', 'apps/desktop/renderer.js', 'apps/desktop/icon.png', 'apps/desktop/icon-256.png', 'node_modules/selfsigned/index.js']) {
  await access(path.join(bundled, f));
}
for (const f of PACKAGE_MUST_NOT_CONTAIN) {
  await assert.rejects(access(path.join(bundled, f)), { code: 'ENOENT' });
}

const manifest = {
  version: p.version,
  platform: 'linux',
  arch: 'x64',
  directory,
  executable,
  unsigned: true,
  verification: 'packaging/file checks only; verify on Linux before release approval',
};
const manifestPath = path.join(out, 'package-manifest.json');
await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
console.log('PACKAGE_DIRECTORY=' + directory);
console.log('PACKAGE_EXECUTABLE=' + executable);
console.log('PACKAGE_MANIFEST=' + manifestPath);
