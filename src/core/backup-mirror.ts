import { lstat, mkdir, readdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isServerId } from './saved-state.js';
import { readSnapshot, syncDirectory } from './snapshots.js';
import { writeZip, type ZipEntry } from './zip.js';
import { isValidMirrorPath, DEFAULT_BACKUP_RETENTION, MIN_BACKUP_RETENTION, MAX_BACKUP_RETENTION } from './hosting-prefs.js';

export interface MirrorResult {
  archivePath: string;
  bytes: number;
  fileCount: number;
  prunedArchives: number;
}

function normalizeKey(p: string): string {
  const resolved = path.resolve(p).replaceAll('\\', '/').replace(/\/$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isNested(a: string, b: string): boolean {
  const ka = normalizeKey(a);
  const kb = normalizeKey(b);
  return ka === kb || ka.startsWith(kb + '/') || kb.startsWith(ka + '/');
}

export function safeMirrorSlug(serverName: string): string {
  const cleaned = serverName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 48).replace(/[.-]+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'seedhost-world';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned) ? `seedhost-${cleaned}` : cleaned;
}

export async function validateMirrorDir(mirrorDir: string, forbiddenRoots: string[]): Promise<string> {
  if (!isValidMirrorPath(mirrorDir)) throw new Error('Choose an absolute folder path for backup mirroring');
  const st = await lstat(mirrorDir).catch(() => null);
  if (!st || !st.isDirectory() || st.isSymbolicLink()) {
    throw new Error('Backup mirror folder must be an existing ordinary directory (not a symlink)');
  }
  const canonical = await realpath(mirrorDir);
  for (const root of forbiddenRoots) {
    if (!root) continue;
    const canonicalForbidden = await realpath(root).catch(() => path.resolve(root));
    if (isNested(canonical, canonicalForbidden)) {
      throw new Error('Backup mirror folder must be outside SeedHost profile, server, and snapshot folders');
    }
  }
  return canonical;
}

function timestampTag(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

export async function mirrorSnapshotToFolder(options: {
  storeDir: string;
  snapshotId: string;
  serverId: string;
  serverName: string;
  mirrorDir: string;
  forbiddenRoots: string[];
  retentionCount?: number;
}): Promise<MirrorResult> {
  if (!isServerId(options.serverId)) throw new Error('Invalid backup server ID');
  const retention = options.retentionCount ?? DEFAULT_BACKUP_RETENTION;
  if (!Number.isInteger(retention) || retention < MIN_BACKUP_RETENTION || retention > MAX_BACKUP_RETENTION) {
    throw new Error('Invalid mirror retention count');
  }
  const safeRoot = await validateMirrorDir(options.mirrorDir, options.forbiddenRoots);
  const manifest = await readSnapshot(options.storeDir, options.snapshotId);
  if (!manifest.files.length) throw new Error('Snapshot contains no files to mirror');

  const slug = safeMirrorSlug(options.serverName);
  // The persistent world ID survives renames and moves. A space is impossible in a legacy
  // slug, so older installations cannot accidentally share this retention namespace.
  const targetDir = path.join(safeRoot, `SeedHost ${options.serverId}`);
  const relative = path.relative(safeRoot, targetDir);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || relative.includes(path.sep)) {
    throw new Error('Mirror server subfolder must stay inside the chosen backup mirror folder');
  }
  await mkdir(targetDir, { recursive: true });
  const targetStat = await lstat(targetDir);
  if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) {
    throw new Error('Mirror server subfolder must be an ordinary directory');
  }

  // Only consider our own files present before writing. Simultaneous writers must never
  // prune one another's new copy. Legacy archives remain outside this folder.
  const pattern = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-[a-f0-9]{8}-[a-f0-9]{32}-[A-Za-z0-9._-]{1,48}\.zip$/;
  const existing: Array<{ name: string; mtimeMs: number }> = [];
  for (const name of await readdir(targetDir)) {
    if (!pattern.test(name)) continue;
    const st = await lstat(path.join(targetDir, name)).catch(() => null);
    if (st && st.isFile() && !st.isSymbolicLink()) existing.push({ name, mtimeMs: st.mtimeMs });
  }
  existing.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  // Even two retries of the same revision in one second must have different destinations.
  const nonce = randomUUID().replaceAll('-', '');
  const filename = `${timestampTag()}-${options.snapshotId.slice(0, 8)}-${nonce}-${slug}.zip`;
  const archivePath = path.join(targetDir, filename);
  const entries: ZipEntry[] = manifest.files.map((file) => ({
    name: file.path,
    expected: file,
    file: path.join(options.storeDir, 'objects', file.hash),
  }));
  const { bytes } = await writeZip(archivePath, entries);
  await syncDirectory(targetDir);
  let prunedArchives = 0;
  for (const stale of existing.slice(retention - 1)) {
    await rm(path.join(targetDir, stale.name), { force: true });
    prunedArchives++;
  }
  return { archivePath, bytes, fileCount: manifest.files.length, prunedArchives };
}
