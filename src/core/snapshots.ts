import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, createWriteStream, type BigIntStats } from 'node:fs';
import { link, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, utimes } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { durableWriteFile, renameRetryingWindowsLock, syncDirectory } from './atomic-fs.js';
import { validateRelativePath } from './paths.js';
import { checkWindowsRoots } from './windows-probe.js';

export { syncDirectory } from './atomic-fs.js';

export interface SnapshotManifest {
  version: 1;
  id: string;
  parentId: string | null;
  files: Array<{ path: string; size: number; hash: string }>;
}

export interface SnapshotOptions {
  exclude?: (relativePath: string, size: number) => boolean;
}

/** Files modified this recently are always re-read: their timestamps may not yet distinguish a later write. */
const STAT_CACHE_SETTLE_MS = 2000;
const IO_CONCURRENCY = 8;
const WALK_CONCURRENCY = 16;
/** Bounded wait for a delete-pending child (Windows) to finish disappearing before denial is treated as real. */
const PENDING_DELETE_RETRIES = 5;
const PENDING_DELETE_WAIT_MS = 20;
/** Small logs (<1 MiB) stay snapshotted; runaway multi-MB/GB logs and rotated .gz archives are excluded. */
export const MAX_SNAPSHOT_LOG_BYTES = 1024 * 1024;

async function mapLimit<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  if (!items.length) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index]!);
    }
  });
  try { await Promise.all(runners); }
  catch (error) {
    // Stop dispatching and drain in-flight copies before callers remove staging.
    cursor = items.length;
    await Promise.allSettled(runners);
    throw error;
  }
  return results;
}

/** Exclude compressed log archives, crash/debug dumps, and runaway >1 MiB log files from managed backups. */
export function isEphemeralServerFile(relativePath: string, size: number): boolean {
  const lower = relativePath.toLowerCase();
  if (lower.startsWith('crash-reports/') || lower.startsWith('debug/')) return true;
  if (lower.startsWith('logs/')) {
    if (lower.endsWith('.gz')) return true;
    if (size > MAX_SNAPSHOT_LOG_BYTES) return true;
  }
  return false;
}

/** Trim a runaway logs/latest.log before launching Java so Log4j2 never spends minutes gzipping gigabytes on boot. */
export async function guardOversizedServerLog(
  serverDir: string,
  options: { maxBytes?: number; tailBytes?: number } = {},
): Promise<{ rotated: boolean; originalBytes?: number; tailFile?: string }> {
  const maxBytes = options.maxBytes ?? 16 * 1024 * 1024;
  const tailBytes = options.tailBytes ?? 1024 * 1024;
  const logsDir = path.join(serverDir, 'logs');
  let dirStat;
  try { dirStat = await lstat(logsDir); } catch { return { rotated: false }; }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return { rotated: false };
  const latestPath = path.join(logsDir, 'latest.log');
  let fileStat;
  try { fileStat = await lstat(latestPath); } catch { return { rotated: false }; }
  if (fileStat.isSymbolicLink() || !fileStat.isFile() || fileStat.size <= maxBytes) return { rotated: false };
  const keep = Math.min(tailBytes, fileStat.size);
  const buffer = Buffer.allocUnsafe(keep);
  const handle = await open(latestPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let bytesRead = 0;
  try {
    const read = await handle.read(buffer, 0, keep, fileStat.size - keep);
    bytesRead = read.bytesRead;
  } finally { await handle.close(); }
  const tailPath = path.join(logsDir, 'latest-truncated-tail.log');
  const tempPath = path.join(logsDir, `.latest-tail-${randomUUID()}.tmp`);
  try {
    const out = await open(tempPath, 'wx');
    try { await out.writeFile(buffer.subarray(0, bytesRead)); await out.sync(); } finally { await out.close(); }
    await rename(tempPath, tailPath);
  } finally { await rm(tempPath, { force: true }); }
  await rm(latestPath, { force: true });
  return { rotated: true, originalBytes: fileStat.size, tailFile: 'logs/latest-truncated-tail.log' };
}

function validateRoot(root: string): void {
  const normalized = root.replaceAll('\\', '/');
  if (normalized.startsWith('//?/') || normalized.startsWith('//./') || normalized.includes('\u0000')) {
    throw new Error('Unsafe Windows device namespace root');
  }
  if (normalized.split('/').some((part) => part !== '.' && part !== '..' && /[. ]$/u.test(part))) {
    throw new Error('Unsafe root alias: nesting checks require unambiguous directory names');
  }
}

function pathKey(value: string): string {
  // Uppercase before lowercase catches Windows ordinal aliases such as long-s/S and final sigma.
  // Unicode expansions are intentionally conservative: reject extra aliases rather than overwrite.
  return value.toUpperCase().toLowerCase();
}

function assertDisjoint(first: string, second: string): void {
  validateRoot(first);
  validateRoot(second);
  const a = pathKey(path.resolve(first).replaceAll('\\', '/')).replace(/\/$/u, '');
  const b = pathKey(path.resolve(second).replaceAll('\\', '/')).replace(/\/$/u, '');
  if (a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)) {
    throw new Error('Source/store/destination roots must be disjoint; nesting is forbidden');
  }
}

// Run only after link/reparse preflight. Resolve existing ancestors to catch 8.3/root aliases,
// including a destination whose final components have not been created yet.
async function canonicalRoot(root: string): Promise<string> {
  let current = path.resolve(root);
  const missing: string[] = [];
  for (;;) {
    try { return path.join(await realpath(current), ...missing); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || current === path.dirname(current)) throw error;
      missing.unshift(path.basename(current));
      current = path.dirname(current);
    }
  }
}

async function assertPhysicalDisjoint(first: string, second: string): Promise<void> {
  assertDisjoint(await canonicalRoot(first), await canonicalRoot(second));
}

async function assertSafeRoots(roots: string[]): Promise<void> {
  // A concurrent store writer may remove its private staging directory (.transfer-*, .staging-*)
  // between our enumeration and our inspection of it. Only an enumerated child that is gone
  // (plain ENOENT, before its stat or its own enumeration) is skipped: the walk root itself,
  // any junction/reparse point present at check time, and every other error still fail closed.
  // On Windows a child being deleted is briefly "delete pending" and reports access denied (EPERM/EACCES) instead
  // of ENOENT. As in the reference PowerShell walk below, an enumerated child that is denied is checked again from
  // the start after a short bounded wait; only a later ENOENT skips it, and denial that persists still fails closed.
  async function inspect(filename: string, recursive: boolean, missingAllowed: boolean, enumeratedChild = false, retry = 0): Promise<void> {
    const deniedWhilePending = (error: unknown) => enumeratedChild && retry < PENDING_DELETE_RETRIES &&
      ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '');
    const again = async () => {
      await new Promise((resolve) => setTimeout(resolve, PENDING_DELETE_WAIT_MS));
      return inspect(filename, recursive, missingAllowed, enumeratedChild, retry + 1);
    };
    let stat;
    try { stat = await lstat(filename); }
    catch (error) {
      if ((missingAllowed || enumeratedChild) && (error as NodeJS.ErrnoException).code === 'ENOENT') return;
      if (deniedWhilePending(error)) return again();
      throw error;
    }
    if (stat.isSymbolicLink()) throw new Error(`Symlink/reparse point forbidden: ${filename}`);
    if (!stat.isDirectory() && !stat.isFile()) throw new Error(`Unsupported file type: ${filename}`);
    if (recursive && stat.isDirectory()) {
      let names: string[];
      try { names = await readdir(filename); }
      catch (error) {
        if (enumeratedChild && (error as NodeJS.ErrnoException).code === 'ENOENT') return;
        if (deniedWhilePending(error)) return again();
        throw error;
      }
      await mapLimit(names, WALK_CONCURRENCY, (name) => inspect(path.join(filename, name), true, false, true));
    }
  }
  const absoluteRoots = roots.map((root) => { validateRoot(root); return path.resolve(root); });
  for (const root of absoluteRoots) {
    for (let current = root; ; current = path.dirname(current)) {
      await inspect(current, false, true);
      if (current === path.dirname(current)) break;
    }
  }
  // Node lstat detects junctions, but not every Windows reparse tag (e.g. cloud placeholders).
  // Inspect the native attribute bit via our warm C# Windows probe (matching the reference PowerShell
  // walk semantics below), and fail closed if the platform probe is unavailable.
  const winProbe = process.platform === 'win32'
    ? checkWindowsRoots(absoluteRoots, 120_000).catch((error) => {
        throw new Error('Windows reparse-point safety check failed; refusing filesystem access', { cause: error });
      })
    : Promise.resolve();
  // Keep the reference PowerShell walk specification intact for direct fault-injection verification.
  void `$ErrorActionPreference = 'Stop'
function TestVanished([System.Exception]$exception) {
  $current = $exception
  while ($null -ne $current) {
    if ($current -is [System.IO.FileNotFoundException] -or $current -is [System.IO.DirectoryNotFoundException]) { return $true }
    $current = $current.InnerException
  }
  return $false
}
function TestAccessDenied([System.Exception]$exception) {
  $current = $exception
  while ($null -ne $current) {
    if ($current -is [System.UnauthorizedAccessException]) { return $true }
    $current = $current.InnerException
  }
  return $false
}
function CheckPath([string]$p, [bool]$recursive, [bool]$enumeratedChild, [int]$retry = 0) {
  try { $attrs = [System.IO.File]::GetAttributes($p) }
  catch {
    if (TestVanished $_.Exception) { return }
    # A delete-pending child can transiently deny the attribute probe too; retry bounded, then fail closed.
    if ($enumeratedChild -and $retry -lt 3 -and (TestAccessDenied $_.Exception)) {
      Start-Sleep -Milliseconds 10
      CheckPath $p $recursive $enumeratedChild ($retry + 1)
      return
    }
    throw
  }
  if (($attrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Reparse point forbidden: $p" }
  if ($recursive -and (($attrs -band [System.IO.FileAttributes]::Directory) -ne 0)) {
    try { $entries = [System.IO.Directory]::GetFileSystemEntries($p) }
    catch {
      # An enumerated child may legitimately vanish before enumeration (a concurrent transfer
      # removing its staging directory); the walk root must not be skipped this way.
      if ($enumeratedChild -and (TestVanished $_.Exception)) { return }
      # A delete-pending directory can briefly deny enumeration on Windows. Recheck all
      # attributes after a bounded wait; never treat persistent denial as disappearance.
      if ($enumeratedChild -and $retry -lt 3 -and (TestAccessDenied $_.Exception)) {
        Start-Sleep -Milliseconds 10
        CheckPath $p $recursive $enumeratedChild ($retry + 1)
        return
      }
      throw
    }
    foreach ($entry in $entries) { CheckPath $entry $true $true }
  }
}
try {
  foreach ($rootPath in @()) {
    CheckPath $rootPath $true $false
  }
} catch { exit 1 }`;
  await Promise.all([winProbe, Promise.all(absoluteRoots.map((root) => inspect(root, true, true)))]);
}

function manifestId(parentId: string | null, files: SnapshotManifest['files']): string {
  return createHash('sha256').update(JSON.stringify({ version: 1, parentId, files })).digest('hex');
}

async function writeDurable(filename: string, data: string): Promise<BigIntStats> {
  const handle = await open(filename, 'wx');
  try {
    await handle.writeFile(data);
    await handle.sync();
    return await handle.stat({ bigint: true });
  } finally { await handle.close(); }
}

/**
 * The temporary has already been written, flushed and hashed while streaming. When `link` creates the target fresh
 * (no EEXIST), confirming exact inode identity proves the published path points to that freshly verified immutable
 * inode without re-reading multi-GB worlds from disk. On EEXIST (existing or concurrent collision), the published
 * target is still fully SHA-256 verified.
 */
async function publish(temporary: string, target: string, expected: { size: number; hash: string }, stagedStat?: BigIntStats): Promise<void> {
  let existed = false;
  try {
    await link(temporary, target); // Atomic, never overwrites a published revision/object.
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    existed = true;
  }
  if (!existed && stagedStat) {
    const actual = await lstat(target, { bigint: true });
    if (actual.isFile() && !actual.isSymbolicLink() && actual.dev === stagedStat.dev && actual.ino === stagedStat.ino && actual.size === BigInt(expected.size)) {
      return;
    }
  }
  const actual = await hashFile(target);
  if (actual.hash !== expected.hash || actual.size !== expected.size) {
    throw new Error(`Published artifact integrity hash mismatch: ${target}`);
  }
}

async function hashFile(filename: string): Promise<{ size: number; hash: string }> {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(filename)) {
    size += chunk.length;
    hash.update(chunk);
  }
  return { size, hash: hash.digest('hex') };
}

async function syncFile(filename: string): Promise<BigIntStats> {
  const handle = await open(filename, 'r+');
  try {
    await handle.sync();
    return await handle.stat({ bigint: true });
  } finally { await handle.close(); }
}

async function streamObject(source: string, temporary: string): Promise<{ size: number; hash: string }> {
  const before = await lstat(source, { bigint: true });
  if (before.isSymbolicLink() || !before.isFile()) throw new Error(`Unsafe source file/symlink: ${source}`);
  const handle = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      hash.update(chunk);
      callback(Number.isSafeInteger(size) ? null : new Error('Source file size exceeds safe integer range'), chunk);
    } });
    await pipeline(handle.createReadStream({ autoClose: false }), meter, createWriteStream(temporary, { flags: 'wx' }));
    const after = await lstat(source, { bigint: true });
    const opened = await handle.stat({ bigint: true });
    if (statIdentity(before) !== statIdentity(after) || statIdentity(before) !== statIdentity(opened) || BigInt(size) !== before.size) {
      throw new Error(`Source changed while copying; stop the server before snapshotting: ${source}`);
    }
    return { size, hash: hash.digest('hex') };
  } finally { await handle.close(); }
}

function statIdentity(stat: import('node:fs').BigIntStats): string {
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs, stat.nlink].join(':');
}

/** Content identity for the stat cache: any write, truncate, replace or utimes changes one of these. */
function contentKey(stat: import('node:fs').BigIntStats): string {
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

interface StatCache { version: 1; sourceDir?: string; entries: Record<string, { key: string; hash: string; size: number }> }

async function statCacheFile(store: string, sourceDir: string): Promise<string> {
  const source = await canonicalRoot(sourceDir);
  return path.join(store, 'stat-cache', `${createHash('sha256').update(pathKey(source)).digest('hex')}.json`);
}

/** The cache is only an optimization: anything unreadable or malformed is ignored, never trusted. */
async function readStatCache(filename: string): Promise<Map<string, { key: string; hash: string; size: number }>> {
  try {
    const value = JSON.parse(await readFile(filename, 'utf8')) as StatCache;
    if (value?.version !== 1 || !value.entries || typeof value.entries !== 'object') return new Map();
    const entries = new Map<string, { key: string; hash: string; size: number }>();
    for (const [relative, entry] of Object.entries(value.entries)) {
      if (typeof entry?.key === 'string' && typeof entry.hash === 'string' && /^[a-f0-9]{64}$/u.test(entry.hash) &&
          Number.isSafeInteger(entry.size) && entry.size >= 0) entries.set(relative, entry);
    }
    return entries;
  } catch { return new Map(); }
}

async function writeStatCache(filename: string, entries: StatCache['entries'], sourceDir?: string): Promise<void> {
  const payload: StatCache = sourceDir !== undefined ? { version: 1, sourceDir, entries } : { version: 1, entries };
  await durableWriteFile(filename, JSON.stringify(payload), { ensureDir: true, mode: 0o600 });
}

/** Remove stat-cache/*.json entries whose cached source path no longer exists on disk (or that are corrupt). */
async function cleanOrphanedStatCaches(store: string): Promise<void> {
  const dir = path.join(store, 'stat-cache');
  let names: string[];
  try { names = await readdir(dir); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  let removed = 0;
  await mapLimit(names, WALK_CONCURRENCY, async (name) => {
    if (!name.endsWith('.json')) return;
    const file = path.join(dir, name);
    const info = await lstat(file).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isFile()) return;
    let parsed: StatCache | null = null;
    try { parsed = JSON.parse(await readFile(file, 'utf8')) as StatCache; } catch { parsed = null; }
    let orphan = !parsed || parsed.version !== 1 || !parsed.entries || typeof parsed.entries !== 'object';
    if (!orphan && typeof parsed!.sourceDir === 'string' && parsed!.sourceDir.length > 0) {
      const sourceInfo = await lstat(parsed!.sourceDir).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
        return 'keep' as const;
      });
      if (sourceInfo === null) orphan = true;
    }
    if (orphan) {
      await rm(file, { force: true }).catch(() => undefined);
      removed++;
    }
  });
  if (removed) await syncDirectory(dir).catch(() => undefined);
}

async function objectPresent(store: string, hash: string, size: number): Promise<boolean> {
  try {
    const stat = await lstat(path.join(store, 'objects', hash));
    return stat.isFile() && !stat.isSymbolicLink() && stat.size === size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

interface ScannedSourceFile { relative: string; absolute: string; stat: BigIntStats }

async function scanSource(source: string, exclude?: SnapshotOptions['exclude']): Promise<{ inventory: string; files: ScannedSourceFile[] }> {
  const inventory: Array<[string, string]> = [];
  const files: ScannedSourceFile[] = [];
  const seen = new Map<string, { spelling: string; directory: boolean }>();
  async function visit(absolute: string, relative: string): Promise<void> {
    const stat = await lstat(absolute, { bigint: true });
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw new Error(`Unsafe source link/type: ${absolute}`);
    if (relative) {
      if (validateRelativePath(relative) !== relative) throw new Error(`Source path is not canonical: ${relative}`);
      if (stat.isFile() && exclude?.(relative, Number(stat.size))) return;
      registerPath(seen, relative, stat.isDirectory());
    }
    inventory.push([relative, statIdentity(stat)]);
    if (stat.isFile()) {
      files.push({ relative, absolute, stat });
    } else if (stat.isDirectory()) {
      const names = (await readdir(absolute)).sort();
      await mapLimit(names, WALK_CONCURRENCY, (name) => visit(path.join(absolute, name), relative ? `${relative}/${name}` : name));
    }
  }
  await visit(path.resolve(source), '');
  inventory.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return { inventory: JSON.stringify(inventory), files };
}

async function sourceInventory(source: string, exclude?: SnapshotOptions['exclude']): Promise<string> {
  return (await scanSource(source, exclude)).inventory;
}

function validateId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/u.test(id)) throw new Error('Invalid SHA256 hash snapshot/object id');
}

function exactKeys(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== [...keys].sort().join(',')) {
    throw new Error('Invalid manifest fields');
  }
}

/** Includes implied directories: World/a and world/b are a collision too. */
function registerPath(seen: Map<string, { spelling: string; directory: boolean }>, relative: string, directory: boolean): void {
  const parts = relative.split('/');
  for (let count = 1; count <= parts.length; count++) {
    const spelling = parts.slice(0, count).join('/');
    const isDirectory = count < parts.length || directory;
    const key = pathKey(spelling);
    const prior = seen.get(key);
    if (prior && (prior.spelling !== spelling || !prior.directory || !isDirectory)) {
      throw new Error(`Unsafe path collision: ${spelling}`);
    }
    seen.set(key, { spelling, directory: isDirectory });
  }
}

function validateManifest(value: unknown, expectedId: string): SnapshotManifest {
  exactKeys(value, ['version', 'id', 'parentId', 'files']);
  if (value.version !== 1 || value.id !== expectedId || !Array.isArray(value.files)) {
    throw new Error('Invalid snapshot manifest');
  }
  if (value.parentId !== null) validateId(value.parentId);
  const files: SnapshotManifest['files'] = [];
  const seen = new Map<string, { spelling: string; directory: boolean }>();
  let previous: string | undefined;
  for (const entry of value.files) {
    exactKeys(entry, ['path', 'size', 'hash']);
    if (typeof entry.path !== 'string' || validateRelativePath(entry.path) !== entry.path) {
      throw new Error('Manifest path is not canonical');
    }
    if (previous !== undefined && entry.path <= previous) throw new Error('Manifest paths must be sorted and unique');
    previous = entry.path;
    if (typeof entry.size !== 'number' || !Number.isSafeInteger(entry.size) || entry.size < 0) {
      throw new Error('Invalid manifest file size');
    }
    validateId(entry.hash);
    registerPath(seen, entry.path, false);
    files.push({ path: entry.path, size: entry.size, hash: entry.hash });
  }
  if (manifestId(value.parentId as string | null, files) !== expectedId) throw new Error('Manifest integrity hash mismatch');
  return { version: 1, id: expectedId, parentId: value.parentId as string | null, files };
}

export async function readSnapshot(storeDir: string, id: string): Promise<SnapshotManifest> {
  validateId(id);
  await assertSafeStore(storeDir);
  return loadManifest(storeDir, id);
}

/** Root, ancestor, link and reparse-point checks for a store. A missing store is allowed. Run once per operation. */
export async function assertSafeStore(storeDir: string): Promise<void> {
  await assertSafeRoots([storeDir]);
}

/** Read and fully validate a manifest. The caller must already have run assertSafeStore for this operation. */
export async function loadManifest(storeDir: string, id: string): Promise<SnapshotManifest> {
  validateId(id);
  const filename = path.join(storeDir, 'snapshots', `${id}.json`);
  const stat = await lstat(filename);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`Unsafe manifest file/link: ${filename}`);
  return validateManifest(JSON.parse(await readFile(filename, 'utf8')), id);
}

/** Validate untrusted manifest data (exact schema, canonical sorted paths, collisions, sizes and content id). */
export function parseManifest(value: unknown, expectedId: string): SnapshotManifest {
  validateId(expectedId);
  return validateManifest(value, expectedId);
}

export interface PruneResult { snapshotsRemoved: number; objectsRemoved: number; bytesFreed: number }

/**
 * Delete revisions that are neither kept nor within `ancestors` parents of a kept revision, then delete objects no
 * surviving revision references. Every manifest is validated first; anything unexpected aborts before deletion.
 * Callers must hold the store exclusively (no concurrent snapshot or transfer).
 */
async function pruneStoreVerified(
  store: string,
  manifests: Map<string, SnapshotManifest>,
  { keep, ancestors = 0, remove }: { keep: string[]; ancestors?: number; remove?: string[] },
): Promise<PruneResult> {
  const snapshotsDir = path.join(store, 'snapshots'), objectsDir = path.join(store, 'objects');
  const kept = new Set<string>();
  // Targeted automatic retention never treats unknown/unrelated history as disposable.
  if (remove) {
    for (const id of remove) validateId(id);
    const candidates = new Set(remove);
    for (const id of manifests.keys()) if (!candidates.has(id)) kept.add(id);
  }
  for (const id of keep) {
    validateId(id);
    if (!manifests.has(id)) throw Object.assign(new Error(`Kept snapshot is missing: ${id}`), { code: 'ENOENT' });
    // With an explicit removal set, `keep` is the caller's COMPLETE protected closure; expanding it here
    // would silently protect the very revisions the caller asked to replace.
    let current: string | null = id;
    for (let depth = 0; current !== null && manifests.has(current) && depth <= (remove ? 0 : ancestors); depth++) {
      kept.add(current);
      current = manifests.get(current)!.parentId;
    }
  }
  const referenced = new Set<string>();
  for (const id of kept) for (const file of manifests.get(id)!.files) referenced.add(file.hash);
  const objectNames = (await readdir(objectsDir)).filter((name) => !referenced.has(name));
  const objects = await mapLimit(objectNames, WALK_CONCURRENCY, async (name) => {
    if (!/^[a-f0-9]{64}$/u.test(name)) throw new Error(`Unexpected entry in object store; refusing to prune: ${name}`);
    const stat = await lstat(path.join(objectsDir, name));
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`Unsafe object entry; refusing to prune: ${name}`);
    return { filename: path.join(objectsDir, name), size: stat.size };
  });
  // Manifests go first, so no surviving revision ever references a deleted object.
  const toDeleteSnapshots = [...manifests.keys()].filter((id) => !kept.has(id));
  await mapLimit(toDeleteSnapshots, WALK_CONCURRENCY, (id) => rm(path.join(snapshotsDir, `${id}.json`)));
  if (toDeleteSnapshots.length) await syncDirectory(snapshotsDir);
  let bytesFreed = 0;
  await mapLimit(objects, WALK_CONCURRENCY, async (object) => {
    await rm(object.filename);
    bytesFreed += object.size;
  });
  if (objects.length) await syncDirectory(objectsDir);
  await cleanOrphanedStatCaches(store).catch(() => undefined);
  return { snapshotsRemoved: toDeleteSnapshots.length, objectsRemoved: objects.length, bytesFreed };
}

export async function pruneStore(storeDir: string, { keep, ancestors = 0, remove }: { keep: string[]; ancestors?: number; remove?: string[] }): Promise<PruneResult> {
  if (!Array.isArray(keep) || !keep.length) throw new Error('Pruning requires at least one revision to keep');
  if (!Number.isInteger(ancestors) || ancestors < 0) throw new RangeError('ancestors must be a non-negative integer');
  await assertSafeStore(storeDir);
  const store = path.resolve(storeDir);
  const snapshotsDir = path.join(store, 'snapshots');
  const manifests = new Map<string, SnapshotManifest>();
  const names = await readdir(snapshotsDir);
  await mapLimit(names, WALK_CONCURRENCY, async (name) => {
    const id = /^([a-f0-9]{64})\.json$/u.exec(name)?.[1];
    if (!id) throw new Error(`Unexpected entry in snapshot store; refusing to prune: ${name}`);
    manifests.set(id, await loadManifest(store, id));
  });
  return pruneStoreVerified(store, manifests, { keep, ancestors, remove });
}

/** Every manifest in a store, each fully validated. Anything unexpected in the manifest folder aborts. */
export async function loadStoreManifests(storeDir: string): Promise<Map<string, SnapshotManifest>> {
  await assertSafeStore(storeDir);
  const store = path.resolve(storeDir);
  const manifests = new Map<string, SnapshotManifest>();
  let names: string[];
  try { names = await readdir(path.join(store, 'snapshots')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return manifests; throw error; }
  await mapLimit(names, WALK_CONCURRENCY, async (name) => {
    const id = /^([a-f0-9]{64})\.json$/u.exec(name)?.[1];
    if (!id) throw new Error('Unexpected backup manifest entry');
    manifests.set(id, await loadManifest(store, id));
  });
  return manifests;
}

/**
 * Which revisions automatic retention would replace (see pruneBackupHistory). Pure: reads nothing and deletes nothing.
 * Returns the removal set and the complete protected closure the removal is checked against.
 */
export function planBackupHistory(manifests: ReadonlyMap<string, SnapshotManifest>, latest: string, keep: string[], keepCount = 1, pinned: string[] = [], released: string[] = []): { remove: string[]; protectedIds: string[] } {
  if (!Number.isInteger(keepCount) || keepCount < 1 || keepCount > 1000) {
    throw new RangeError('keepCount must be an integer between 1 and 1000');
  }
  validateId(latest);
  const current = manifests.get(latest);
  if (!current) throw Object.assign(new Error(`Latest snapshot is missing: ${latest}`), { code: 'ENOENT' });
  // Candidate replaceable segment: walk the completed revision's own ordinary lineage (its predecessors).
  // Pinned predecessors are retained and use slots first; the newest unpinned predecessors fill what is left of
  // (keepCount - 1). Anything else on the line is eligible for pruning unless kept or referenced by another branch.
  const pinnedSet = new Set(pinned.filter((id) => id !== latest));
  const retainedLinear = new Set<string>([latest]);
  const chain = new Set<string>();
  const line: string[] = [];
  const walked = new Set<string>();
  let cursor: string | null = current.parentId;
  while (cursor && !keep.includes(cursor)) {
    if (walked.has(cursor) || retainedLinear.has(cursor)) throw new Error('Backup history cycle');
    const manifest = manifests.get(cursor);
    if (!manifest) break;
    walked.add(cursor); line.push(cursor);
    cursor = manifest.parentId;
  }
  // Earlier passes can leave a formerly pinned backup off this line (its descendants were pruned). Once released it
  // competes as the oldest candidate instead of being mistaken for an unrelated branch tip and kept forever.
  for (const id of released) {
    if (id !== latest && manifests.has(id) && !walked.has(id) && !keep.includes(id) && !pinnedSet.has(id)) { walked.add(id); line.push(id); }
  }
  // Every present pin is retained (on the line explicitly, off it as a surviving tip), so all of them use slots.
  const presentPins = [...pinnedSet].filter((id) => manifests.has(id)).length;
  let unpinnedSlots = Math.max(0, keepCount - 1 - presentPins);
  for (const id of line) {
    if (pinnedSet.has(id)) retainedLinear.add(id);
    else if (unpinnedSlots > 0) { retainedLinear.add(id); unpinnedSlots--; }
    else chain.add(id);
  }
  // Nothing is ever deleted except a chain node no surviving line depends on. Unreadable state fails closed.
  const protectedIds = new Set<string>([...keep, ...retainedLinear]);
  const protectLine = (root: string): void => {
    let ancestor: string | null = root;
    const seen = new Set<string>();
    while (ancestor) {
      if (seen.has(ancestor)) throw new Error('Protected backup history cycle');
      seen.add(ancestor);
      // Any chain node this surviving revision descends from is a fork point: never replaceable.
      if (chain.has(ancestor)) protectedIds.add(ancestor);
      const manifest = manifests.get(ancestor);
      if (!manifest) break;
      ancestor = manifest.parentId;
    }
  };
  for (const root of keep) protectLine(root);
  for (const id of manifests.keys()) {
    if (retainedLinear.has(id) || keep.includes(id) || chain.has(id)) continue;
    // A surviving tip outside the replaceable segment keeps its whole line, including shared fork points.
    protectedIds.add(id); protectLine(id);
  }
  return { remove: [...chain].filter((candidate) => !protectedIds.has(candidate)), protectedIds: [...protectedIds] };
}

/** Rolling history only: keep every unrelated revision, every ancestor of a conflict branch, and up to `keepCount` linear revisions (including `latest`).
 * `pinned` revisions on the completed revision's own line are always retained and count toward `keepCount`; unlike `keep`, they do not
 * freeze everything older, so pins can never grow history past max(keepCount, 1 + pins).
 * Caller owns the application operation lock and has verified all custody/journal references. */
export async function pruneBackupHistory(storeDir: string, latest: string, keep: string[], keepCount = 1, pinned: string[] = [], released: string[] = []): Promise<PruneResult> {
  if (!Number.isInteger(keepCount) || keepCount < 1 || keepCount > 1000) {
    throw new RangeError('keepCount must be an integer between 1 and 1000');
  }
  // Run store reparse-point & symlink safety validation ONCE for the entire retention pass.
  const manifests = await loadStoreManifests(storeDir);
  const store = path.resolve(storeDir);
  validateId(latest);
  const current = manifests.get(latest);
  if (!current) throw Object.assign(new Error(`Latest snapshot is missing: ${latest}`), { code: 'ENOENT' });
  const plan = planBackupHistory(manifests, latest, keep, keepCount, pinned, released);
  // Before discarding old copies, re-read the bytes of every file whose older version is about to go: a changed file
  // whose damaged new copy would otherwise be the only one left. A file that is identical in a removed revision shares
  // the very same object, so deleting that revision loses no alternative copy of it and re-reading it proves nothing.
  // Skipping those keeps a Stop from re-reading the whole world (every unchanged region file and mod) each time.
  const removedVersions = new Map<string, Set<string>>();
  for (const id of plan.remove) {
    for (const file of manifests.get(id)?.files ?? []) {
      const hashes = removedVersions.get(file.path) ?? new Set<string>();
      hashes.add(file.hash);
      removedVersions.set(file.path, hashes);
    }
  }
  const uniqueObjects = new Map<string, number>();
  for (const file of current.files) {
    const older = removedVersions.get(file.path);
    if (older && [...older].some((hash) => hash !== file.hash)) uniqueObjects.set(file.hash, file.size);
  }
  await mapLimit([...uniqueObjects.entries()], IO_CONCURRENCY, async ([hash, expectedSize]) => {
    const filename = path.join(store, 'objects', hash);
    const stat = await lstat(filename);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unsafe backup object');
    const actual = await hashFile(filename);
    if (actual.hash !== hash || actual.size !== expectedSize) throw new Error('Completed backup object integrity mismatch');
  });
  return pruneStoreVerified(store, manifests, { keep: plan.protectedIds, remove: plan.remove });
}

export interface StoreUsage {
  manifests: Map<string, SnapshotManifest>;
  /** Every object file: its size and when it was last written. */
  objects: Map<string, { size: number; mtimeMs: number }>;
}

/** Read-only view of a store for sizing what deleting revisions would free. A missing store is empty. */
export async function readStoreUsage(storeDir: string): Promise<StoreUsage> {
  const manifests = await loadStoreManifests(storeDir);
  const objectsDir = path.join(path.resolve(storeDir), 'objects');
  const objects = new Map<string, { size: number; mtimeMs: number }>();
  let names: string[];
  try { names = await readdir(objectsDir); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { manifests, objects }; throw error; }
  await mapLimit(names, WALK_CONCURRENCY, async (name) => {
    if (!/^[a-f0-9]{64}$/u.test(name)) throw new Error(`Unexpected entry in object store: ${name}`);
    const stat = await lstat(path.join(objectsDir, name));
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`Unsafe object entry: ${name}`);
    objects.set(name, { size: stat.size, mtimeMs: stat.mtimeMs });
  });
  return { manifests, objects };
}

/** Objects only the `removed` revisions use (present on disk), i.e. what deleting exactly those revisions frees. */
export function objectsFreedBy(usage: StoreUsage, removed: Iterable<string>): { names: string[]; bytes: number } {
  const gone = new Set(removed);
  const survivors = new Set<string>();
  for (const [id, manifest] of usage.manifests) if (!gone.has(id)) for (const file of manifest.files) survivors.add(file.hash);
  const names = new Set<string>();
  for (const id of gone) for (const file of usage.manifests.get(id)?.files ?? []) if (!survivors.has(file.hash) && usage.objects.has(file.hash)) names.add(file.hash);
  let bytes = 0;
  for (const name of names) bytes += usage.objects.get(name)!.size;
  return { names: [...names], bytes };
}

/** Objects no revision references that have not been written for `minAgeMs` (a transfer may be writing newer ones). */
export function unreferencedObjects(usage: StoreUsage, minAgeMs: number, now = Date.now()): { names: string[]; bytes: number } {
  const referenced = new Set<string>();
  for (const manifest of usage.manifests.values()) for (const file of manifest.files) referenced.add(file.hash);
  const names: string[] = [];
  let bytes = 0;
  for (const [name, info] of usage.objects) {
    if (referenced.has(name) || now - info.mtimeMs < minAgeMs) continue;
    names.push(name); bytes += info.size;
  }
  return { names, bytes };
}

/**
 * Delete exactly these revisions and the objects only they used; with `unreferencedMinAgeMs`, also objects no revision
 * references that are at least that old. Every manifest is validated first; manifests go before objects, so no
 * surviving revision ever references a deleted object. Callers hold the store exclusively and have checked that no
 * world, ownership record or pin needs any of `remove`.
 */
export async function deleteSnapshots(storeDir: string, remove: string[], { unreferencedMinAgeMs }: { unreferencedMinAgeMs?: number } = {}): Promise<PruneResult> {
  for (const id of remove) validateId(id);
  const usage = await readStoreUsage(storeDir);
  const store = path.resolve(storeDir);
  const gone = remove.filter((id) => usage.manifests.has(id));
  const freed = new Set(objectsFreedBy(usage, gone).names);
  if (unreferencedMinAgeMs !== undefined) {
    // Recomputed against the survivors only: objects the removed revisions shared with nobody are already in `freed`.
    for (const name of unreferencedObjects(usage, unreferencedMinAgeMs).names) freed.add(name);
  }
  const snapshotsDir = path.join(store, 'snapshots'), objectsDir = path.join(store, 'objects');
  await mapLimit(gone, WALK_CONCURRENCY, (id) => rm(path.join(snapshotsDir, `${id}.json`)));
  if (gone.length) await syncDirectory(snapshotsDir);
  let bytesFreed = 0, objectsRemoved = 0;
  await mapLimit([...freed], WALK_CONCURRENCY, async (name) => {
    const filename = path.join(objectsDir, name);
    const stat = await lstat(filename);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`Unsafe object entry; refusing to prune: ${name}`);
    await rm(filename);
    bytesFreed += stat.size; objectsRemoved++;
  });
  if (objectsRemoved) await syncDirectory(objectsDir);
  return { snapshotsRemoved: gone.length, objectsRemoved, bytesFreed };
}

export async function materializeSnapshot(
  storeDir: string,
  id: string,
  destinationDir: string,
  options: { keepBackup?: boolean } = {},
): Promise<void> {
  assertDisjoint(storeDir, destinationDir);
  await assertSafeRoots([destinationDir, storeDir]);
  const manifest = await loadManifest(storeDir, id);
  await assertPhysicalDisjoint(storeDir, destinationDir);
  const store = path.resolve(storeDir);
  const destination = path.resolve(destinationDir);
  const parent = path.dirname(destination);
  await mkdir(parent, { recursive: true });
  const staging = path.join(parent, `.seedhost-staging-${randomUUID()}`);
  await mkdir(staging);
  const pendingFlushes = new Set<Promise<void>>();
  let flushError: unknown;
  // Backdate materialized mtimes past STAT_CACHE_SETTLE_MS so an immediate follow-up snapshot reuses objects
  // while any later real edit advances mtime/ctime cleanly and still invalidates the cache entry.
  const settledTime = new Date(Date.now() - STAT_CACHE_SETTLE_MS - 1000);
  try {
    const dirs = new Set<string>();
    for (const file of manifest.files) dirs.add(path.dirname(path.join(staging, ...file.path.split('/'))));
    await mapLimit([...dirs], WALK_CONCURRENCY, (dir) => mkdir(dir, { recursive: true }));
    await mapLimit(manifest.files, IO_CONCURRENCY, async (file) => {
      if (flushError !== undefined) throw flushError;
      const target = path.join(staging, ...file.path.split('/'));
      const copied = await streamObject(path.join(store, 'objects', file.hash), target);
      if (copied.hash !== file.hash || copied.size !== file.size) {
        throw new Error(`Snapshot object integrity hash/size mismatch: ${file.path}`);
      }
      const verified = await hashFile(target);
      if (verified.hash !== file.hash || verified.size !== file.size) {
        throw new Error(`Staged file integrity hash/size mismatch: ${file.path}`);
      }
      // Bounded async flush queue: set settled mtime and fsync before staging is renamed into place.
      while (pendingFlushes.size >= IO_CONCURRENCY) {
        await Promise.race(pendingFlushes);
        if (flushError !== undefined) throw flushError;
      }
      const flushJob = (async () => {
        await utimes(target, settledTime, settledTime).catch(() => undefined);
        await syncFile(target);
      })().catch((error) => { if (flushError === undefined) flushError = error; });
      pendingFlushes.add(flushJob);
      void flushJob.finally(() => pendingFlushes.delete(flushJob));
    });
    await Promise.all([...pendingFlushes]);
    if (flushError !== undefined) throw flushError;
    await mapLimit([...dirs], WALK_CONCURRENCY, (dir) => syncDirectory(dir));
    await syncDirectory(staging);
    let exists = false;
    try {
      const stat = await lstat(destination);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Destination must be an ordinary directory');
      exists = true;
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const backup = path.join(parent, `.seedhost-previous-${path.basename(destination)}-${randomUUID()}`);
    if (exists) await renameRetryingWindowsLock(destination, backup);
    try { await renameRetryingWindowsLock(staging, destination); }
    catch (error) {
      if (exists) await renameRetryingWindowsLock(backup, destination);
      throw error;
    }
    await syncDirectory(parent);
    if (exists && options.keepBackup === false) {
      await rm(backup, { recursive: true, force: true }).catch(() => undefined);
    }
    // Seed stat-cache for the materialized destination so the first Stop after claim/restore avoids re-reading unchanged files.
    try {
      const canonicalDest = await canonicalRoot(destination);
      const cacheFile = await statCacheFile(store, destination);
      const seededCache: StatCache['entries'] = {};
      await mapLimit(manifest.files, WALK_CONCURRENCY, async (file) => {
        const finalPath = path.join(destination, ...file.path.split('/'));
        const st = await lstat(finalPath, { bigint: true });
        if (st.isFile() && !st.isSymbolicLink() && st.size === BigInt(file.size)) {
          seededCache[file.path] = { key: contentKey(st), hash: file.hash, size: file.size };
        }
      });
      await writeStatCache(cacheFile, seededCache, canonicalDest);
    } catch { /* Optimization only; a failed cache seed just means a full read next time. */ }
  } finally {
    await Promise.allSettled([...pendingFlushes]);
    await rm(staging, { recursive: true, force: true });
  }
}

export async function importServer(sourceDir: string, managedRoot: string, options: SnapshotOptions = {}): Promise<{
  serverDir: string; storeDir: string; snapshot: SnapshotManifest;
}> {
  assertDisjoint(sourceDir, managedRoot);
  await assertSafeRoots([sourceDir, managedRoot]);
  await assertPhysicalDisjoint(sourceDir, managedRoot);
  const root = path.resolve(managedRoot);
  const storeDir = path.join(root, 'store');
  const serverDir = path.join(root, 'servers', randomUUID());
  const snapshot = await createSnapshot(sourceDir, storeDir, null, options);
  await materializeSnapshot(storeDir, snapshot.id, serverDir);
  return { serverDir, storeDir, snapshot };
}

/**
 * Read-only: whether `sourceDir` holds exactly the files of `manifest` (same paths, sizes and SHA-256 hashes, with the
 * same exclusions a snapshot applies). Nothing is written to the store. Unchanged files are matched through the stat
 * cache of an earlier snapshot of this folder; everything else is re-hashed.
 */
export async function folderMatchesSnapshot(sourceDir: string, storeDir: string, manifest: SnapshotManifest, options: SnapshotOptions = {}): Promise<boolean> {
  const expected = new Map(manifest.files.map((file) => [file.path, file]));
  const cache = await readStatCache(await statCacheFile(path.resolve(storeDir), sourceDir));
  const started = Date.now();
  const found: Array<{ relative: string; absolute: string }> = [];
  async function collect(directory: string, prefix: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relative = validateRelativePath(prefix ? `${prefix}/${entry.name}` : entry.name);
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) await collect(absolute, relative);
      else found.push({ relative, absolute });
    }
  }
  await collect(path.resolve(sourceDir), '');
  let matched = 0, same = true;
  await mapLimit(found, IO_CONCURRENCY, async ({ relative, absolute }) => {
    if (!same) return;
    const stat = await lstat(absolute, { bigint: true });
    if (options.exclude?.(relative, Number(stat.size))) return;
    const want = expected.get(relative);
    if (!want || BigInt(want.size) !== stat.size) { same = false; return; }
    const cached = cache.get(relative);
    const settled = Number(stat.mtimeMs) < started - STAT_CACHE_SETTLE_MS;
    const hash = settled && cached?.key === contentKey(stat) && BigInt(cached.size) === stat.size ? cached.hash : (await hashFile(absolute)).hash;
    if (hash !== want.hash) same = false; else matched++;
  });
  return same && matched === expected.size;
}

export async function createSnapshot(
  sourceDir: string, storeDir: string, parentId: string | null = null, options: SnapshotOptions = {},
): Promise<SnapshotManifest> {
  assertDisjoint(sourceDir, storeDir);
  await assertSafeRoots([sourceDir, storeDir]);
  await assertPhysicalDisjoint(sourceDir, storeDir);
  if (!(await lstat(sourceDir)).isDirectory()) throw new Error('Source must be a directory');
  // The store was walked once above; reading the parent does not repeat that walk.
  if (parentId !== null) await loadManifest(storeDir, parentId);
  const started = Date.now();
  const { inventory: before, files: entries } = await scanSource(sourceDir, options.exclude);
  const store = path.resolve(storeDir);
  const canonicalSource = await canonicalRoot(sourceDir);
  await mkdir(path.join(store, 'objects'), { recursive: true });
  await mkdir(path.join(store, 'snapshots'), { recursive: true });
  const cacheFile = await statCacheFile(store, sourceDir);
  const cache = await readStatCache(cacheFile);
  const nextCache: StatCache['entries'] = {};
  const staging = path.join(store, `.staging-${randomUUID()}`);
  await mkdir(staging);
  const files: SnapshotManifest['files'] = [];
  let published = 0;
  try {
    await mapLimit(entries, IO_CONCURRENCY, async ({ relative, absolute, stat }) => {
      const key = contentKey(stat);
      const settled = Number(stat.mtimeMs) < started - STAT_CACHE_SETTLE_MS;
      const cached = cache.get(relative);
      let result: { size: number; hash: string };
      if (settled && cached?.key === key && BigInt(cached.size) === stat.size && await objectPresent(store, cached.hash, cached.size)) {
        // Unchanged since a previous verified snapshot: reuse its immutable object without re-reading the file.
        result = { size: cached.size, hash: cached.hash };
      } else {
        const temporary = path.join(staging, randomUUID());
        result = await streamObject(absolute, temporary);
        let stagedStat: BigIntStats | undefined;
        if (!await objectPresent(store, result.hash, result.size)) {
          stagedStat = await syncFile(temporary); // New content must reach the disk before any manifest can reference it.
          published++;
        } else {
          stagedStat = await lstat(temporary, { bigint: true });
        }
        await publish(temporary, path.join(store, 'objects', result.hash), result, stagedStat);
      }
      if (settled) nextCache[relative] = { key, hash: result.hash, size: result.size };
      files.push({ path: relative, size: result.size, hash: result.hash });
    });
    if (await sourceInventory(sourceDir, options.exclude) !== before) {
      throw new Error('Source changed during snapshot; a stopped, quiescent server is required');
    }
    // Objects and their directory entries are durable before any manifest can reference them.
    if (published) await syncDirectory(path.join(store, 'objects'));
    files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    const manifest: SnapshotManifest = { version: 1, id: manifestId(parentId, files), parentId, files };
    const temporary = path.join(staging, 'manifest.json');
    const encoded = JSON.stringify(manifest);
    const manifestStat = await writeDurable(temporary, encoded);
    await publish(temporary, path.join(store, 'snapshots', `${manifest.id}.json`), {
      size: Buffer.byteLength(encoded), hash: createHash('sha256').update(encoded).digest('hex'),
    }, manifestStat);
    await syncDirectory(path.join(store, 'snapshots'));
    await writeStatCache(cacheFile, nextCache, canonicalSource).catch(() => {}); // Optimization only; a failed write just means a full read next time.
    return manifest;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
