import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, rmdir, statfs, utimes } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { assertSafeStore, loadManifest, syncDirectory } from './snapshots.js';

/**
 * Where a server's working folder and per-server backup history live on this PC.
 * - By default, working folders live in `<profile>/managed/servers/<id>` and backups live in
 *   `<profile>/managed/store` (legacy shared store) or `<profile>/managed/stores/<id>` (per-server store).
 * - When the user chooses a folder of their own, the server's working folder lives in
 *   `<folder>/Seed Hosting servers/<id>` and its per-server backups/snapshots live in
 *   `<folder>/Seed Hosting servers/backups/<id>`.
 * - Shared app data (Java runtimes, AOT cache, ownership ledgers, playit config) stays in AppData.
 */
export const SERVER_LOCATION_FOLDER = 'Seed Hosting servers';
export const SERVER_BACKUPS_FOLDER = 'backups';
/** Files longer than this (MAX_PATH less the terminating NUL) break many Windows programs and some mods. */
export const WINDOWS_PATH_LIMIT = 259;
/** Headroom kept for the world's own files when their paths are not known yet (a shared world before download). */
const UNKNOWN_FILES_HEADROOM = 80;
/** Longest relative path inside a snapshot store (`.transfer-XXXXXX/objects/<64-hex>` = 89 chars). */
export const STORE_LONGEST_RELATIVE = 89;
const SERVER_FOLDER_NAME = /^[0-9a-f]{32}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STORE_FOLDER_NAME = /^[0-9a-f]{16,32}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SNAPSHOT_ID_FILE = /^([a-f0-9]{64})\.json$/u;
const OBJECT_HASH_NAME = /^[a-f0-9]{64}$/u;
const COPY_CONCURRENCY = 4;

export function newStoreFolderId(): string { return randomUUID().replace(/-/g, '').slice(0, 16); }

const windows = process.platform === 'win32';
const fold = (value: string): string => windows ? path.resolve(value).toLowerCase() : path.resolve(value);
export const samePath = (a: string, b: string): boolean => fold(a) === fold(b);
/** True when `child` is `parent` or anywhere inside it. */
export function within(child: string, parent: string): boolean {
  const c = fold(child), p = fold(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}
const sameName = (a: string, b: string): boolean => windows ? a.toLowerCase() === b.toLowerCase() : a === b;

export function isServerFolderName(name: string): boolean { return SERVER_FOLDER_NAME.test(name); }
export function isStoreFolderName(name: string): boolean { return STORE_FOLDER_NAME.test(name); }
export function defaultServerContainer(root: string): string { return path.join(path.resolve(root), 'managed', 'servers'); }
export function sharedDefaultStore(root: string): string { return path.join(path.resolve(root), 'managed', 'store'); }
export function defaultStoreContainer(root: string): string { return path.join(path.resolve(root), 'managed', 'stores'); }
/** The folder that holds server working folders for a chosen location (null = Seed Hosting's own folder). */
export function serverContainerFor(root: string, location: string | null): string {
  return location === null ? defaultServerContainer(root) : path.join(path.resolve(location), SERVER_LOCATION_FOLDER);
}
/** The folder that holds per-server backup stores for a chosen location (null = Seed Hosting's own folder). */
export function storeContainerFor(root: string, location: string | null): string {
  return location === null ? defaultStoreContainer(root) : path.join(serverContainerFor(root, location), SERVER_BACKUPS_FOLDER);
}

/**
 * The folder the user chose for this server folder: null for Seed Hosting's own folder, undefined when the path is
 * neither (a damaged or hand-edited entry). Only these two layouts are ever treated as Seed Hosting's own copies.
 */
export function chosenFolderOf(root: string, serverDir: string): string | null | undefined {
  const dir = path.resolve(serverDir), container = path.dirname(dir);
  if (samePath(container, defaultServerContainer(root))) return null;
  if (sameName(path.basename(container), SERVER_LOCATION_FOLDER) && isServerFolderName(path.basename(dir)) && !within(dir, root)) return path.dirname(container);
  return undefined;
}

/**
 * The folder the user chose for this backup store: null for Seed Hosting's own folder (`managed/store` or
 * `managed/stores/<id>`), a string for `<chosen>/Seed Hosting servers/backups/<id>`, or undefined otherwise.
 */
export function chosenStoreFolderOf(root: string, storeDir: string): string | null | undefined {
  const dir = path.resolve(storeDir);
  if (samePath(dir, sharedDefaultStore(root))) return null;
  const parent = path.dirname(dir);
  if (samePath(parent, defaultStoreContainer(root)) && STORE_FOLDER_NAME.test(path.basename(dir))) return null;
  const grand = path.dirname(parent);
  if (sameName(path.basename(parent), SERVER_BACKUPS_FOLDER) &&
      sameName(path.basename(grand), SERVER_LOCATION_FOLDER) &&
      STORE_FOLDER_NAME.test(path.basename(dir)) && !within(dir, root)) {
    return path.dirname(grand);
  }
  return undefined;
}

/** True when `storeDir` is a dedicated per-server store created by Seed Hosting (never the shared `managed/store`). */
export function isDedicatedStoreDir(root: string, storeDir: string): boolean {
  const dir = path.resolve(storeDir);
  if (samePath(dir, sharedDefaultStore(root))) return false;
  return chosenStoreFolderOf(root, dir) !== undefined;
}

export class ServerLocationError extends Error {}
function refuse(message: string): never { throw new ServerLocationError(message); }

// ------------------------------------------------------------------ which Seed Hosting profile uses a chosen folder

/**
 * A chosen location's `Seed Hosting servers` folder belongs to exactly one Seed Hosting profile. Clean up removes server
 * folders there that its own library no longer uses, so two profiles sharing the folder could delete each other's
 * worlds. The marker names the profile (its device fingerprint); another profile is refused the folder.
 */
export const CONTAINER_OWNER_FILE = '.seedhost-profile';
export const FOREIGN_CONTAINER = 'That folder already holds servers kept by another copy of Seed Hosting (another profile or another PC). Choose a different folder, so neither one deletes the other’s worlds.';
/** The profile recorded for a `Seed Hosting servers` folder: its fingerprint, null when unmarked, 'unreadable' otherwise. */
export async function containerOwner(container: string): Promise<string | null | 'unreadable'> {
  const file = path.join(container, CONTAINER_OWNER_FILE);
  let info;
  try { info = await lstat(file); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable'; }
  if (info.isSymbolicLink() || !info.isFile() || info.size > 4096) return 'unreadable';
  try {
    const value = JSON.parse(await readFile(file, 'utf8')) as { version?: unknown; profile?: unknown };
    return value?.version === 1 && typeof value.profile === 'string' && /^[a-f0-9]{64}$/u.test(value.profile) ? value.profile : 'unreadable';
  } catch { return 'unreadable'; }
}
/** True only when this profile's marker is on the folder: the only case where its unused server folders may be removed. */
export async function ownsContainer(container: string, profile: string): Promise<boolean> {
  return (await containerOwner(container)) === profile;
}
/** Create (if needed) and mark a chosen location's `Seed Hosting servers` folder for this profile. Refuses another's. */
export async function claimServerContainer(container: string, profile: string): Promise<void> {
  await mkdir(container, { recursive: true });
  const owner = await containerOwner(container);
  if (owner === profile) return;
  if (owner !== null) refuse(FOREIGN_CONTAINER);
  const file = path.join(container, CONTAINER_OWNER_FILE);
  try { const handle = await open(file, 'wx', 0o644); try { await handle.writeFile(JSON.stringify({ version: 1, profile })); await handle.sync(); } finally { await handle.close(); } }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  if (await containerOwner(container) !== profile) refuse(FOREIGN_CONTAINER);
}

export interface ServerFolderOwner { serverDir: string; storeDir: string }

/**
 * Check a folder the user picked for server files. Returns the folder's real path. Every refusal is a plain-English
 * sentence that says what to do instead. `writeProbe` proves the folder accepts new files (a temporary file is made
 * and removed); it never creates the `Seed Hosting servers` folder itself.
 */
export async function checkServerLocation(
  root: string,
  folder: unknown,
  servers: readonly ServerFolderOwner[],
  { writeProbe = true, mirrorDirs = [], profile }: { writeProbe?: boolean; mirrorDirs?: readonly string[]; profile?: string } = {},
): Promise<string> {
  if (typeof folder !== 'string' || !folder || folder.includes('\0') || !path.isAbsolute(folder)) refuse('Choose a full folder path, such as D:\\Minecraft.');
  const selected = path.resolve(folder as string);
  let info;
  try { info = await lstat(selected); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') refuse('That folder doesn’t exist any more. Choose another folder.');
    refuse('Seed Hosting can’t open that folder (' + String((error as NodeJS.ErrnoException).code ?? (error as Error).message) + '). Choose another folder.');
  }
  if (info!.isSymbolicLink()) refuse('That folder is a shortcut (a link or junction) to somewhere else. Choose the real folder instead.');
  if (!info!.isDirectory()) refuse('Choose a folder, not a file.');
  const actual = await realpath(selected);
  if (!samePath(actual, selected)) refuse('That folder is reached through a shortcut (a link or junction). Choose the real folder instead.');
  // Check server folders before app data so choosing another server's folder inside AppData gives the specific reason.
  for (const server of servers) {
    if (within(selected, server.serverDir) || within(selected, server.storeDir)) {
      refuse('That folder is inside a server’s files. Choose a folder outside every server’s folder.');
    }
    const serverChosen = chosenFolderOf(root, server.serverDir);
    if (typeof serverChosen === 'string' && within(selected, path.join(serverChosen, SERVER_LOCATION_FOLDER))) {
      refuse(`Choose the parent folder (such as ${serverChosen}), not Seed Hosting’s own “${SERVER_LOCATION_FOLDER}” folder.`);
    }
  }
  if (within(selected, root)) refuse('That folder is part of Seed Hosting’s own data. Choose a folder outside it, or use the default.');
  const container = path.join(selected, SERVER_LOCATION_FOLDER);
  for (const mirror of mirrorDirs) {
    if (!mirror) continue;
    if (within(selected, mirror) || within(mirror, container) || samePath(selected, mirror)) {
      refuse('That folder overlaps a server’s off-PC backup mirror folder. Choose a different folder.');
    }
  }
  const existing = await lstat(container).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
  if (existing && (existing.isSymbolicLink() || !existing.isDirectory())) {
    refuse(`Seed Hosting can’t create its “${SERVER_LOCATION_FOLDER}” folder there, because something else already has that name. Choose another folder.`);
  }
  if (existing) {
    if (profile !== undefined) {
      const owner = await containerOwner(container);
      if (owner !== null && owner !== profile) refuse(FOREIGN_CONTAINER);
    }
    const backupsDir = path.join(container, SERVER_BACKUPS_FOLDER);
    const existingBackups = await lstat(backupsDir).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
    if (existingBackups && (existingBackups.isSymbolicLink() || !existingBackups.isDirectory())) {
      refuse(`Seed Hosting can’t create its “${SERVER_BACKUPS_FOLDER}” folder inside “${SERVER_LOCATION_FOLDER}”, because something else already has that name. Choose another folder.`);
    }
  }
  if (writeProbe) {
    const probe = path.join(selected, `.seedhost-write-test-${randomUUID()}`);
    try { const handle = await open(probe, 'wx'); await handle.close(); }
    catch (error) { refuse('Seed Hosting can’t write to that folder (' + String((error as NodeJS.ErrnoException).code ?? (error as Error).message) + '). Choose a folder you can save files in.'); }
    finally { await rm(probe, { force: true }).catch(() => undefined); }
  }
  return selected;
}

/** Free bytes for new files on the drive that holds `folder` (its nearest existing ancestor), or null if unknown. */
export async function freeBytesAt(folder: string): Promise<number | null> {
  let probe = path.resolve(folder);
  for (;;) {
    try { const s = await statfs(probe, { bigint: true }); const free = s.bavail * s.bsize; return free > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(free); }
    catch (error) {
      const parent = path.dirname(probe);
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === probe) return null;
      probe = parent;
    }
  }
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(1) + ' GB';
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MB';
  return Math.max(1, Math.ceil(bytes / 1024)) + ' KB';
}

/** A server or store folder path that would leave no room for its files under Windows' path limit. */
export function pathTooLong(folder: string, longestRelative: number | null): boolean {
  if (!windows) return false;
  return folder.length + 1 + (longestRelative ?? UNKNOWN_FILES_HEADROOM) > WINDOWS_PATH_LIMIT;
}
export const PATH_TOO_LONG = 'That folder’s path is too long for this server’s files (Windows allows about 260 characters). Choose a folder nearer the top of a drive, such as D:\\Minecraft.';

// ------------------------------------------------------------------ remembered choice

const LAST_FILE = 'server-location.json';
export async function readLastLocation(root: string): Promise<string | null> {
  try {
    const value = JSON.parse(await readFile(path.join(root, LAST_FILE), 'utf8')) as { version?: unknown; last?: unknown };
    return value?.version === 1 && typeof value.last === 'string' && path.isAbsolute(value.last) ? value.last : null;
  } catch { return null; }
}
export async function writeLastLocation(root: string, folder: string | null): Promise<void> {
  await writeAtomic(path.join(root, LAST_FILE), JSON.stringify({ version: 1, last: folder }));
}

async function writeAtomic(file: string, text: string): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }
  try { await rename(temporary, file); } finally { await rm(temporary, { force: true }); }
}

// ------------------------------------------------------------------ the move journal

/** Written before anything is copied; removed once the move is finished or undone. */
export interface MoveJournal {
  version: 2;
  serverId: string;
  from: string;
  to: string;
  staging: string;
  fromStore: string;
  toStore: string;
  stagingStore: string;
  movedSnapshots: string[];
  startedAt: number;
}
const JOURNAL_FILE = 'server-move.json';
export const moveJournalFile = (root: string): string => path.join(root, JOURNAL_FILE);
export async function writeMoveJournal(root: string, journal: MoveJournal): Promise<void> { await writeAtomic(moveJournalFile(root), JSON.stringify(journal)); }
export async function clearMoveJournal(root: string): Promise<void> { await rm(moveJournalFile(root), { force: true }); }
/** The journal, null when there is none, or 'invalid' for a file that must not be acted on. */
export async function readMoveJournal(root: string): Promise<MoveJournal | null | 'invalid'> {
  let text: string;
  try { text = await readFile(moveJournalFile(root), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; return 'invalid'; }
  try {
    const j = JSON.parse(text) as MoveJournal;
    const absolute = (v: unknown) => typeof v === 'string' && path.isAbsolute(v);
    if (j?.version !== 2 || typeof j.serverId !== 'string' ||
        !absolute(j.from) || !absolute(j.to) || !absolute(j.staging) ||
        !absolute(j.fromStore) || !absolute(j.toStore) || !absolute(j.stagingStore) ||
        !Array.isArray(j.movedSnapshots) || !j.movedSnapshots.every(id => typeof id === 'string' && OBJECT_HASH_NAME.test(id)) ||
        !Number.isFinite(j.startedAt)) return 'invalid';
    // Only folders the move itself made are ever removed by recovery: the new server/store folders and their staging siblings.
    if (chosenFolderOf(root, j.to) === undefined || !samePath(path.dirname(j.staging), path.dirname(j.to)) || !path.basename(j.staging).startsWith('.seedhost-staging-')) return 'invalid';
    if (!isDedicatedStoreDir(root, j.toStore) || !samePath(path.dirname(j.stagingStore), path.dirname(j.toStore)) || !path.basename(j.stagingStore).startsWith('.seedhost-staging-')) return 'invalid';
    return j;
  } catch { return 'invalid'; }
}

/** Remove a chosen location's `Seed Hosting servers` folder once nothing is left in it. Never Seed Hosting's own. */
export async function tidyEmptyContainer(root: string, container: string): Promise<void> {
  if (samePath(container, defaultServerContainer(root)) || !sameName(path.basename(container), SERVER_LOCATION_FOLDER)) return;
  try {
    const entries = (await readdir(container)).filter(name => name !== CONTAINER_OWNER_FILE);
    if (entries.length === 1 && sameName(entries[0]!, SERVER_BACKUPS_FOLDER)) {
      const backups = path.join(container, entries[0]!);
      if ((await readdir(backups)).length === 0) await rmdir(backups);
    }
    const left = await readdir(container);
    if (left.length === 1 && left[0] === CONTAINER_OWNER_FILE) await rm(path.join(container, CONTAINER_OWNER_FILE));
    if ((await readdir(container)).length === 0) await rmdir(container);
  } catch { /* still in use or already gone */ }
}

/** Remove an emptied per-server backups container (`.../Seed Hosting servers/backups` or `<root>/managed/stores`). */
export async function tidyEmptyStoreContainer(root: string, storeContainer: string): Promise<void> {
  const dir = path.resolve(storeContainer);
  if (samePath(dir, sharedDefaultStore(root))) return;
  if (samePath(dir, defaultStoreContainer(root))) {
    try { if ((await readdir(dir)).length === 0) await rmdir(dir); } catch { /* in use or gone */ }
    return;
  }
  const parent = path.dirname(dir);
  if (sameName(path.basename(dir), SERVER_BACKUPS_FOLDER) && sameName(path.basename(parent), SERVER_LOCATION_FOLDER) && !within(dir, root)) {
    try { if ((await readdir(dir)).length === 0) await rmdir(dir); } catch { /* in use or gone */ }
    await tidyEmptyContainer(root, parent);
  }
}

// ------------------------------------------------------------------ copying a server folder

export interface FolderScan { files: Array<{ relative: string; size: number; mtimeMs: number }>; dirs: string[]; bytes: number; longest: number }

/** Everything in a server folder. Links and other special files are refused: a server folder never needs them. */
export async function scanServerFolder(dir: string): Promise<FolderScan> {
  const scan: FolderScan = { files: [], dirs: [], bytes: 0, longest: 0 };
  async function walk(current: string, prefix: string): Promise<void> {
    for (const name of (await readdir(current)).sort()) {
      const relative = prefix ? prefix + path.sep + name : name;
      const info = await lstat(path.join(current, name));
      scan.longest = Math.max(scan.longest, relative.length);
      if (info.isSymbolicLink()) refuse(`This server’s folder contains a shortcut (${relative.replaceAll('\\', '/')}), so it can’t be moved safely. Remove the shortcut, then try again.`);
      if (info.isDirectory()) { scan.dirs.push(relative); await walk(path.join(current, name), relative); }
      else if (info.isFile()) { scan.files.push({ relative, size: info.size, mtimeMs: info.mtimeMs }); scan.bytes += info.size; }
      else refuse(`This server’s folder contains something that isn’t a normal file (${relative.replaceAll('\\', '/')}), so it can’t be moved safely.`);
    }
  }
  await walk(path.resolve(dir), '');
  return scan;
}

async function hashFile(file: string): Promise<{ hash: string; size: number }> {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file)) { hash.update(chunk as Buffer); size += (chunk as Buffer).length; }
  return { hash: hash.digest('hex'), size };
}

export interface CopyProgress { doneBytes: number; doneFiles: number }

/**
 * Copy a scanned server folder into `destination` (a new folder) and prove it: every file is hashed while it is read,
 * hashed again from the destination, and must match in size and content; afterwards the source must be unchanged
 * and the destination must hold exactly the same number of files and bytes. Modification times are kept.
 */
export async function copyServerFolder(source: string, destination: string, scan: FolderScan, onProgress: (progress: CopyProgress) => void): Promise<void> {
  const from = path.resolve(source), to = path.resolve(destination);
  await mkdir(to);
  for (const dir of scan.dirs) await mkdir(path.join(to, dir), { recursive: true });
  let doneBytes = 0, doneFiles = 0, next = 0;
  const copyOne = async (file: FolderScan['files'][number]): Promise<void> => {
    const input = path.join(from, file.relative), output = path.join(to, file.relative);
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) { hash.update(chunk); size += chunk.length; doneBytes += chunk.length; onProgress({ doneBytes, doneFiles }); callback(null, chunk); } });
    await pipeline(createReadStream(input), meter, createWriteStream(output, { flags: 'wx' }));
    const sourceHash = hash.digest('hex');
    const copied = await hashFile(output);
    if (size !== file.size || copied.size !== size || copied.hash !== sourceHash) {
      refuse(`A file didn’t copy correctly (${file.relative.replaceAll('\\', '/')}). Nothing was changed; try again.`);
    }
    const info = await lstat(input);
    await utimes(output, info.atime, info.mtime);
    doneFiles++;
    onProgress({ doneBytes, doneFiles });
  };
  const workers = Array.from({ length: Math.min(COPY_CONCURRENCY, scan.files.length) }, async () => {
    while (next < scan.files.length) await copyOne(scan.files[next++]!);
  });
  await Promise.all(workers);
  // Nothing may have changed the original while it was copied (a program still writing to the world).
  for (const file of scan.files) {
    const info = await lstat(path.join(from, file.relative)).catch(() => null);
    if (!info || !info.isFile() || info.size !== file.size || info.mtimeMs !== file.mtimeMs) {
      refuse(`Some of the server’s files changed while they were being moved (${file.relative.replaceAll('\\', '/')}). Nothing was changed; close anything using the server’s files and try again.`);
    }
  }
  const copied = await scanServerFolder(to);
  if (copied.files.length !== scan.files.length || copied.bytes !== scan.bytes || copied.dirs.length !== scan.dirs.length) {
    refuse('The copy doesn’t match the original (different number of files or bytes). Nothing was changed; try again.');
  }
}

// ------------------------------------------------------------------ copying a server's backup store

export interface StoreCopyPlan {
  snapshots: Array<{ id: string; size: number }>;
  objects: Array<{ hash: string; size: number }>;
  bytes: number;
  fileCount: number;
}

/**
 * Scan every backup revision (and all referenced content-addressed objects) belonging to one server in `storeDir`.
 * When `dedicated` is true (this server is the sole owner of `storeDir`), every valid manifest in `storeDir/snapshots`
 * is included so conflict/recovery branches also move along.
 */
export async function scanServerStore(
  storeDir: string,
  rootSnapshotIds: readonly string[],
  dedicated: boolean,
): Promise<StoreCopyPlan> {
  await assertSafeStore(storeDir);
  const store = path.resolve(storeDir);
  const seen = new Set<string>();
  const snapshots: Array<{ id: string; size: number }> = [];
  const objectSizes = new Map<string, number>();

  const collect = async (startId: string): Promise<void> => {
    let cursor: string | null = startId;
    let steps = 0;
    while (cursor && steps++ < 1000) {
      if (seen.has(cursor)) break;
      const manifestFile = path.join(store, 'snapshots', `${cursor}.json`);
      let manifestStat;
      try { manifestStat = await lstat(manifestFile); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          if (cursor !== startId) break;
          refuse(`A backup record (${cursor.slice(0, 8)}) is missing from the backup store, so this server’s backups can’t be moved safely.`);
        }
        throw error;
      }
      if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
        refuse(`A backup record (${cursor.slice(0, 8)}) isn’t a normal file, so this server’s backups can’t be moved safely.`);
      }
      const manifest = await loadManifest(store, cursor);
      seen.add(cursor);
      snapshots.push({ id: cursor, size: manifestStat.size });
      for (const file of manifest.files) {
        if (objectSizes.has(file.hash)) continue;
        const objectFile = path.join(store, 'objects', file.hash);
        const objStat = await lstat(objectFile).catch(() => null);
        if (!objStat || objStat.isSymbolicLink() || !objStat.isFile() || objStat.size !== file.size) {
          refuse(`A backup file (${file.path}) is missing or damaged in the backup store, so backups can’t be moved safely.`);
        }
        objectSizes.set(file.hash, objStat.size);
      }
      cursor = manifest.parentId;
    }
  };

  for (const id of rootSnapshotIds) {
    if (OBJECT_HASH_NAME.test(id)) await collect(id);
  }
  if (dedicated) {
    const names = await readdir(path.join(store, 'snapshots')).catch(() => [] as string[]);
    for (const name of names.sort()) {
      const id = SNAPSHOT_ID_FILE.exec(name)?.[1];
      if (id && !seen.has(id)) await collect(id);
    }
  }

  const objects = [...objectSizes.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([hash, size]) => ({ hash, size }));
  const bytes = snapshots.reduce((sum, s) => sum + s.size, 0) + objects.reduce((sum, o) => sum + o.size, 0);
  return { snapshots, objects, bytes, fileCount: snapshots.length + objects.length };
}

/**
 * Copy a server's backup snapshots and referenced objects into `destination` (a new staging store) and verify every
 * object's SHA-256 content hash and every manifest's schema & content id.
 */
export async function copyServerStore(
  sourceStore: string,
  destinationStore: string,
  plan: StoreCopyPlan,
  offset: CopyProgress,
  onProgress: (progress: CopyProgress) => void,
): Promise<void> {
  const from = path.resolve(sourceStore), to = path.resolve(destinationStore);
  const objectsDir = path.join(to, 'objects'), snapshotsDir = path.join(to, 'snapshots');
  await mkdir(objectsDir, { recursive: true });
  await mkdir(snapshotsDir, { recursive: true });
  let doneBytes = offset.doneBytes, doneFiles = offset.doneFiles;

  // Objects first, then manifests, so no manifest ever references a missing object.
  let nextObject = 0;
  const copyObject = async (obj: { hash: string; size: number }): Promise<void> => {
    const input = path.join(from, 'objects', obj.hash), output = path.join(objectsDir, obj.hash);
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) { hash.update(chunk); size += chunk.length; doneBytes += chunk.length; onProgress({ doneBytes, doneFiles }); callback(null, chunk); } });
    await pipeline(createReadStream(input), meter, createWriteStream(output, { flags: 'wx' }));
    const sourceHash = hash.digest('hex');
    const copied = await hashFile(output);
    if (size !== obj.size || sourceHash !== obj.hash || copied.size !== obj.size || copied.hash !== obj.hash) {
      refuse(`A backup file didn’t copy correctly (${obj.hash.slice(0, 8)}). Nothing was changed; try again.`);
    }
    doneFiles++;
    onProgress({ doneBytes, doneFiles });
  };
  await Promise.all(Array.from({ length: Math.min(COPY_CONCURRENCY, plan.objects.length) }, async () => {
    while (nextObject < plan.objects.length) await copyObject(plan.objects[nextObject++]!);
  }));

  let nextSnap = 0;
  const copySnapshot = async (snap: { id: string; size: number }): Promise<void> => {
    const input = path.join(from, 'snapshots', `${snap.id}.json`), output = path.join(snapshotsDir, `${snap.id}.json`);
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) { hash.update(chunk); size += chunk.length; doneBytes += chunk.length; onProgress({ doneBytes, doneFiles }); callback(null, chunk); } });
    await pipeline(createReadStream(input), meter, createWriteStream(output, { flags: 'wx' }));
    const sourceHash = hash.digest('hex');
    const copied = await hashFile(output);
    if (size !== snap.size || copied.size !== size || copied.hash !== sourceHash) {
      refuse(`A backup record didn’t copy correctly (${snap.id.slice(0, 8)}). Nothing was changed; try again.`);
    }
    await loadManifest(to, snap.id);
    doneFiles++;
    onProgress({ doneBytes, doneFiles });
  };
  await Promise.all(Array.from({ length: Math.min(COPY_CONCURRENCY, plan.snapshots.length) }, async () => {
    while (nextSnap < plan.snapshots.length) await copySnapshot(plan.snapshots[nextSnap++]!);
  }));

  const [copiedObjects, copiedSnaps] = await Promise.all([readdir(objectsDir), readdir(snapshotsDir)]);
  if (copiedObjects.length !== plan.objects.length || copiedSnaps.length !== plan.snapshots.length) {
    refuse('The copied backups don’t match the originals. Nothing was changed; try again.');
  }
  await syncDirectory(objectsDir).catch(() => undefined);
  await syncDirectory(snapshotsDir).catch(() => undefined);
}

/**
 * After a server's backups were copied out of a store other servers still use, remove only that server's own
 * revisions: a moved manifest that any `protectedRoots` revision still reaches through its parents stays, and so does
 * every manifest that was not moved (another server's history, a verified copy kept for recovery). Objects go only
 * when no remaining manifest references them. The caller holds the operation lock, so no transfer is writing here.
 */
export async function removeMovedFromSharedStore(storeDir: string, movedSnapshotIds: readonly string[], protectedRoots: readonly string[]): Promise<{ snapshotsRemoved: number; objectsRemoved: number }> {
  const moved = new Set(movedSnapshotIds.filter(id => OBJECT_HASH_NAME.test(id)));
  if (!moved.size) return { snapshotsRemoved: 0, objectsRemoved: 0 };
  await assertSafeStore(storeDir);
  const store = path.resolve(storeDir);
  const snapshotsDir = path.join(store, 'snapshots'), objectsDir = path.join(store, 'objects');
  const manifests = new Map<string, Awaited<ReturnType<typeof loadManifest>>>();
  for (const name of await readdir(snapshotsDir)) {
    const id = SNAPSHOT_ID_FILE.exec(name)?.[1];
    // Anything unexpected in the store means it is not understood well enough to delete from.
    if (!id) refuse(`The backup store has something unexpected in it (${name}), so the old backups were left in place.`);
    manifests.set(id, await loadManifest(store, id));
  }
  const kept = new Set<string>();
  for (const root of protectedRoots) {
    let cursor: string | null = OBJECT_HASH_NAME.test(root) ? root : null;
    while (cursor && !kept.has(cursor)) { kept.add(cursor); cursor = manifests.get(cursor)?.parentId ?? null; }
  }
  const remove = [...moved].filter(id => manifests.has(id) && !kept.has(id));
  if (!remove.length) return { snapshotsRemoved: 0, objectsRemoved: 0 };
  const referenced = new Set<string>();
  for (const [id, manifest] of manifests) {
    if (remove.includes(id)) continue;
    for (const file of manifest.files) referenced.add(file.hash);
  }
  for (const id of remove) await rm(path.join(snapshotsDir, `${id}.json`), { force: true });
  await syncDirectory(snapshotsDir).catch(() => undefined);
  let objectsRemoved = 0;
  for (const name of await readdir(objectsDir).catch(() => [] as string[])) {
    if (!OBJECT_HASH_NAME.test(name) || referenced.has(name)) continue;
    const file = path.join(objectsDir, name);
    const info = await lstat(file).catch(() => null);
    if (info && info.isFile() && !info.isSymbolicLink()) { await rm(file, { force: true }); objectsRemoved++; }
  }
  await syncDirectory(objectsDir).catch(() => undefined);
  return { snapshotsRemoved: remove.length, objectsRemoved };
}
