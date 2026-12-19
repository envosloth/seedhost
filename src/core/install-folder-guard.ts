// Guards the in-app updater against mirroring a new build over a folder that holds other things.
//
// The apply scripts replace the install folder with an exact copy of the new build (robocopy /MIR on Windows,
// rsync --delete on Linux), which deletes anything else in that folder. That is right for a dedicated SeedHost
// folder, where it clears files an older build left behind, but it would destroy a user's files if SeedHost was
// unpacked straight into a shared folder such as Downloads or the Desktop. Before an install, this check looks
// at the folder and refuses unless every entry is part of the new build or looks like a leftover of an older
// SeedHost or Electron build.

import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Names an older SeedHost/Electron build can leave at the top of its folder, plus harmless OS metadata files. */
const APP_ARTIFACT = new RegExp(
  '^(?:' + [
    'seedhost.*',
    'license.*',
    'licenses\\..*',
    'locales',
    'resources',
    'swiftshader',
    'version',
    'chrome[-_].*',
    'lib.*\\.so(?:\\.\\d+)*',
    '.*\\.(?:pak|dll|so)',
    'icudtl\\.dat',
    'v8_context_snapshot\\.bin',
    'snapshot_blob\\.bin',
    'natives_blob\\.bin',
    'vk_swiftshader_icd\\.json',
    'install-launcher\\.sh',
    'desktop\\.ini',
    'thumbs\\.db',
    '\\.ds_store',
  ].join('|') + ')$',
  'i',
);

/** Folders shared with other things that an update must never mirror into, even if they look clean. */
function sharedFolders(home: string, platform: NodeJS.Platform): string[] {
  const userFolders = [
    '',
    'Desktop',
    'Downloads',
    'Documents',
    'Pictures',
    'Videos',
    'Music',
    'OneDrive',
    path.join('OneDrive', 'Desktop'),
    path.join('OneDrive', 'Documents'),
  ].map((name) => path.resolve(home, name));
  if (platform !== 'win32') {
    userFolders.push(path.resolve('/opt'), path.resolve('/usr/local/bin'));
  }
  return userFolders;
}

const sameFolder = (a: string, b: string, platform: NodeJS.Platform) =>
  platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

export type InstallFolderCheck =
  | { ok: true }
  | { ok: false; reason: 'shared-folder' | 'unexpected-entries'; unexpected: string[]; message: string };

/**
 * Decide whether `targetDirectory` is a dedicated SeedHost folder that the updater may replace with the build in
 * `payloadRoot`. Never throws for a readable folder; an unreadable folder is reported by the caller's own error.
 */
export async function checkInstallFolder(
  targetDirectory: string,
  payloadRoot: string,
  options: { platform?: NodeJS.Platform; homeDirectory?: string } = {},
): Promise<InstallFolderCheck> {
  const platform = options.platform ?? process.platform;
  const target = path.resolve(targetDirectory);
  const home = options.homeDirectory ?? os.homedir();
  const move = 'Move the SeedHost files into a folder of their own, start SeedHost from there, then update again.';

  if (path.parse(target).root === target || sharedFolders(home, platform).some((folder) => sameFolder(folder, target, platform))) {
    return { ok: false, reason: 'shared-folder', unexpected: [], message: `SeedHost is running from a shared folder (${target}), so updating could delete other files there. ${move}` };
  }

  const payloadNames = new Set((await readdir(payloadRoot)).map((name) => platform === 'win32' ? name.toLowerCase() : name));
  const unexpected = (await readdir(target))
    .filter((name) => !payloadNames.has(platform === 'win32' ? name.toLowerCase() : name))
    .filter((name) => !APP_ARTIFACT.test(name))
    .sort();
  if (unexpected.length > 0) {
    const shown = unexpected.slice(0, 5).join(', ') + (unexpected.length > 5 ? `, and ${unexpected.length - 5} more` : '');
    return { ok: false, reason: 'unexpected-entries', unexpected, message: `The SeedHost folder also holds files that are not part of SeedHost (${shown}), and updating would delete them. ${move}` };
  }
  return { ok: true };
}
