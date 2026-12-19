import { constants } from 'node:fs';
import { lstat, open, readdir, realpath, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { windowsServerWrite } from './windows-server-writer.js';
import { posixServerWrite } from './posix-server-writer.js';
import { recoverManagedServerFiles, assertServerFileTransactionsComplete } from './server-file-recovery.js';
import { validateRelativePath } from './paths.js';
import { SERVER_LOCATION_FOLDER, chosenFolderOf } from './server-location.js';

export const MAX_SERVER_TEXT_BYTES = 256 * 1024;
const writableExtensions = new Set(['.properties', '.json', '.txt', '.yaml', '.yml', '.toml', '.cfg', '.conf', '.md', '.csv', '.xml']);
const samePath = (a: string, b: string): boolean => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
export const textHash = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');
/**
 * Heavy game-data/runtime folders the unfinished-save scan skips for speed (a big world has 100k+ files there). The
 * editor never writes inside them, so an unfinished save can never hide where the scan doesn't look. World folders
 * themselves stay scanned: datapacks and per-world configs (world/serverconfig) are edited there.
 */
export const UNSCANNED_SERVER_DIRS: ReadonlySet<string> = new Set([
  'region', 'entities', 'poi', 'playerdata', 'logs', 'crash-reports',
  'libraries', 'versions', 'cache', 'bundler', '.fabric', '.quilt',
]);
export function editableServerPath(relative: string): boolean {
  const parts = relative.split('/');
  return writableExtensions.has(path.extname(relative).toLowerCase()) && !parts.some(part => /^\.seedhost/i.test(part))
    && !parts.slice(0, -1).some(part => UNSCANNED_SERVER_DIRS.has(part.toLowerCase()));
}

/**
 * Only ordinary components in this profile's managed copy, or in a server folder the user placed in a folder of their
 * own (`<folder>/Seed Hosting servers/<id>`). Never follow links or Windows junctions.
 */
export async function resolveServerPath(profileRoot: string, serverDir: string, relative: string, directory = false): Promise<string> {
  if (typeof relative !== 'string' || relative.length > 4096 || relative.includes('\\')) throw new Error('Unsafe server file path');
  const clean = relative === '' && directory ? '' : validateRelativePath(relative);
  const root = path.resolve(profileRoot);
  const managed = path.relative(root, path.resolve(serverDir)).replaceAll('\\', '/');
  let start: string, layout: string[];
  if (/^managed\/servers\/[^/]+$/.test(managed)) { start = root; layout = managed.split('/'); }
  else {
    const chosen = chosenFolderOf(root, serverDir);
    if (typeof chosen !== 'string') throw new Error(`Server files must stay inside this profile’s managed server copy or a “${SERVER_LOCATION_FOLDER}” folder`);
    start = chosen; layout = [path.basename(path.dirname(path.resolve(serverDir))), path.basename(path.resolve(serverDir))];
  }
  const base = await lstat(start);
  if (start !== root && base.isSymbolicLink()) throw new Error('Server file links and junctions are not allowed');
  if (!base.isDirectory() || base.isSymbolicLink() || !samePath(await realpath(start), start)) throw new Error(start === root ? 'Profile must be an ordinary directory' : 'Server folder must not pass through links or junctions');
  let current = start;
  const components = [...layout, ...clean.split('/').filter(Boolean)];
  for (let i = 0; i < components.length; i++) {
    current = path.join(current, components[i]!);
    const stat = await lstat(current);
    if (stat.isSymbolicLink() || !samePath(await realpath(current), current)) throw new Error('Server file links and junctions are not allowed');
    if (i < components.length - 1 || directory) {
      if (!stat.isDirectory()) throw new Error('Server file path is not an ordinary directory');
    } else if (!stat.isFile()) throw new Error('Server file path is not an ordinary file');
  }
  return current;
}

export async function listManagedFiles(profileRoot: string, serverDir: string, relative: string) {
  const directory = await resolveServerPath(profileRoot, serverDir, relative, true);
  const names = (await readdir(directory)).sort((a, b) => a.localeCompare(b));
  const entries = [];
  for (const name of names.slice(0, 1000)) {
    const relativePath = relative ? relative + '/' + name : name;
    const stat = await lstat(path.join(directory, name));
    entries.push({ name, path: relativePath, kind: stat.isDirectory() && !stat.isSymbolicLink() ? 'directory' : 'file', bytes: stat.size,
      editable: stat.isFile() && !stat.isSymbolicLink() && stat.size <= MAX_SERVER_TEXT_BYTES && editableServerPath(relativePath) });
  }
  await resolveServerPath(profileRoot, serverDir, relative, true);
  return { path: relative, entries, truncated: names.length > 1000 };
}

export function validateServerText(relative: string, text: unknown, expectedHash: unknown): asserts text is string {
  validateRelativePath(relative);
  if (!editableServerPath(relative)) throw new Error('This file is read-only; use the supported mod/launch controls for executable or internal files');
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_SERVER_TEXT_BYTES || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text) || /[\ud800-\udfff]/u.test(text)) throw new Error('Use valid UTF-8 text of at most 256 KiB');
  if (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash)) throw new Error('Read the file before editing it');
}

export async function writeManagedText(profileRoot: string, serverDir: string, relative: string, text: string, expectedHash: string): Promise<{ path: string; hash: string; bytes: number; backupFile: string }> {
  validateServerText(relative, text, expectedHash);
  await recoverManagedServerFiles(profileRoot, serverDir);
  const file = await resolveServerPath(profileRoot, serverDir, relative);
  const directory = path.dirname(file);
  const nonce = randomUUID();
  const backupFile = path.join(directory, `.seedhost-backup-${nonce}.bak`);
  const stage = path.join(directory, `.seedhost-edit-${nonce}.tmp`);
  try {
    if (process.platform === 'win32') await windowsServerWrite(file, text, expectedHash, backupFile, stage);
    else await posixServerWrite(file, text, expectedHash, backupFile, stage);
  }
  catch (error) { throw new Error((error as Error).message + '. Recovery copy, if created: ' + backupFile + '. Refresh before retrying.'); }
  const saved = await readManagedText(profileRoot, serverDir, relative);
  if (saved.hash !== textHash(text)) throw new Error('Server file changed after saving; refresh before retrying. Previous bytes retained in ' + backupFile);
  await pruneOldBackups(directory, backupFile).catch(() => undefined);
  await rmdir(path.join(serverDir, '.seedhost-journals')).catch(() => undefined);
  return { path: relative, hash: saved.hash, bytes: saved.bytes, backupFile };
}

const MAX_TEXT_BACKUPS_PER_DIR = 3;
async function pruneOldBackups(directory: string, keepFile: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  const backups: Array<{ full: string; mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/^\.seedhost-backup-[0-9a-f-]+\.bak$/i.test(entry.name)) continue;
    const full = path.join(directory, entry.name);
    if (samePath(full, keepFile)) continue;
    const st = await lstat(full).catch(() => null);
    if (st && st.isFile() && !st.isSymbolicLink()) backups.push({ full, mtimeMs: st.mtimeMs });
  }
  backups.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const stale of backups.slice(MAX_TEXT_BACKUPS_PER_DIR - 1)) {
    await unlink(stale.full).catch(() => undefined);
  }
}

export async function readManagedText(profileRoot: string, serverDir: string, relative: string, recover = true) {
  if (recover) await recoverManagedServerFiles(profileRoot, serverDir);
  else {
    await resolveServerPath(profileRoot, serverDir, '', true);
    await assertServerFileTransactionsComplete(serverDir);
  }
  const file = await resolveServerPath(profileRoot, serverDir, relative);
  const before = await lstat(file);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_SERVER_TEXT_BYTES || stat.dev !== before.dev || stat.ino !== before.ino) throw new Error('Server file changed or is too large (256 KiB maximum)');
    const data = Buffer.alloc(MAX_SERVER_TEXT_BYTES + 1);
    const { bytesRead } = await handle.read(data, 0, data.length, 0);
    if (bytesRead > MAX_SERVER_TEXT_BYTES) throw new Error('Server text file is too large (256 KiB maximum)');
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data.subarray(0, bytesRead)); }
    catch { throw new Error('Binary files cannot be opened in the text editor'); }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) throw new Error('Binary files cannot be opened in the text editor');
    await resolveServerPath(profileRoot, serverDir, relative);
    const after = await lstat(file);
    if (after.dev !== stat.dev || after.ino !== stat.ino || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || bytesRead !== stat.size) throw new Error('Server file changed while reading; refresh it');
    return { path: relative, text, hash: textHash(data.subarray(0, bytesRead)), bytes: bytesRead };
  } finally { await handle.close(); }
}
