import { cp, lstat, mkdir, readdir, readFile, rm, stat, statfs } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { durableWriteJson } from './atomic-fs.js';

/** Small pointer kept in the default profile folder so later launches find a moved data folder. */
export function dataLocationFile(defaultRoot: string): string {
  return path.join(path.resolve(defaultRoot), 'data-location.json');
}

/** Read the pointer written by relocateProfileData. Missing, malformed or dangling pointers are ignored. */
export function readDataLocationSync(defaultRoot: string): string | null {
  try {
    const pointer = dataLocationFile(defaultRoot);
    if (!existsSync(pointer)) return null;
    const raw = JSON.parse(readFileSync(pointer, 'utf8')) as { version?: unknown; root?: unknown };
    if (raw?.version !== 1 || typeof raw.root !== 'string' || !path.isAbsolute(raw.root)) return null;
    const root = path.resolve(raw.root);
    if (root === path.resolve(defaultRoot)) return null;
    return existsSync(root) ? root : null;
  } catch { return null; }
}

const within = (child: string, parent: string): boolean => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

async function walk(root: string, skipPointer: string | null): Promise<Array<{ path: string; bytes: number }>> {
  const files: Array<{ path: string; bytes: number }> = [];
  async function visit(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (skipPointer && path.resolve(full) === skipPointer) continue;
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile()) {
        const info = await lstat(full);
        files.push({ path: path.relative(root, full), bytes: info.size });
      }
    }
  }
  await visit(root);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

async function nearestExistingParent(target: string): Promise<string> {
  let dir = path.dirname(target);
  while (!existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return dir;
}

/** True when `value` is `root` itself or a path inside it (case-insensitive on Windows). */
function insideRoot(value: string, root: string): boolean {
  if (!path.isAbsolute(value)) return false;
  const fold = (text: string) => process.platform === 'win32' ? text.toLowerCase() : text;
  const candidate = fold(path.resolve(value)), base = fold(root);
  return candidate === base || candidate.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
}

function rebaseValue(value: unknown, from: string, to: string): { value: unknown; changed: boolean } {
  if (typeof value === 'string') {
    if (!insideRoot(value, from)) return { value, changed: false };
    return { value: path.join(to, path.relative(from, path.resolve(value))), changed: true };
  }
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map(item => { const result = rebaseValue(item, from, to); changed ||= result.changed; return result.value; });
    return { value: next, changed };
  }
  if (value && typeof value === 'object') {
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) { const result = rebaseValue(item, from, to); changed ||= result.changed; next[key] = result.value; }
    return { value: next, changed };
  }
  return { value, changed: false };
}

const REBASE_EXCLUDED_DIRS = new Set([
  'managed',
  'stores',
  'runtimes',
  'updates',
  'cache',
  'code cache',
  'gpucache',
  'local storage',
  'session storage',
  'network',
]);

/**
 * Saved state records server folders, backup stores, ownership ledgers and bundled Java as absolute paths. After the
 * copy, every such path that pointed inside the old data folder is rewritten to the same place in the new one, so
 * no server is left pointing at a folder that is about to be deleted. Paths elsewhere (a world kept on another
 * drive) are left exactly as they were. Top-level and nested profile JSON configs are rebased, while world/store/
 * runtime/browser-cache directories are never touched.
 */
export async function rebaseProfilePaths(targetRoot: string, sourceRoot: string, skip: string | null = null): Promise<string[]> {
  const target = path.resolve(targetRoot), source = path.resolve(sourceRoot);
  const rewritten: string[] = [];
  async function visit(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (REBASE_EXCLUDED_DIRS.has(entry.name.toLowerCase())) continue;
        await visit(file);
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
      if (skip && path.resolve(file) === skip) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(await readFile(file, 'utf8')); } catch { continue; }
      const result = rebaseValue(parsed, source, target);
      if (!result.changed) continue;
      // Same write discipline as the app's own state saves: keep the file's permissions, flush, then rename over it.
      const mode = (await stat(file)).mode & 0o777;
      await durableWriteJson(file, result.value, { mode });
      rewritten.push(path.relative(target, file));
    }
  }
  await visit(target);
  return rewritten;
}

export interface RelocationPlan { source: string; target: string; files: number; bytes: number }

/** Validate a destination before any file is touched: separate folder, empty, on a drive with room for a full copy. */
export async function planProfileMove(sourceRoot: string, targetPath: string, defaultRoot: string): Promise<RelocationPlan> {
  const source = path.resolve(sourceRoot), target = path.resolve(targetPath), fallback = path.resolve(defaultRoot);
  if (!path.isAbsolute(targetPath)) throw new Error('Choose a full folder path.');
  if (target === path.parse(target).root) throw new Error('Choose a folder on the other drive, not the whole drive.');
  if (target === source) throw new Error('Seed Hosting already stores its data there.');
  if (within(target, source) || within(source, target)) throw new Error('Choose a folder outside the current Seed Hosting data folder.');
  const sourceInfo = await lstat(source).catch(() => null);
  if (!sourceInfo?.isDirectory()) throw new Error('The current Seed Hosting data folder could not be found.');
  const pointer = dataLocationFile(fallback);
  const existing = await lstat(target).catch(() => null);
  if (existing) {
    if (!existing.isDirectory()) throw new Error('Choose an empty folder for Seed Hosting data.');
    const contents = await readdir(target);
    const meaningful = target === fallback ? contents.filter(name => path.resolve(target, name) !== pointer) : contents;
    if (meaningful.length) throw new Error('That folder already has files in it. Choose an empty folder so nothing is overwritten.');
  }
  const files = await walk(source, source === fallback ? pointer : null);
  const bytes = files.reduce((sum, entry) => sum + entry.bytes, 0);
  const parent = await nearestExistingParent(target);
  try {
    const space = await statfs(parent);
    const free = Number(space.bavail) * Number(space.bsize);
    if (Number.isFinite(free) && free < bytes + 64 * 1024 * 1024) throw new Error('Not enough free space on that drive for a complete copy.');
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Not enough free space')) throw error;
  }
  return { source, target, files: files.length, bytes };
}

/**
 * Copy every file, check the copy against the source, point later launches at it, then remove the old copy.
 * A failure before the pointer is written leaves the old data untouched and removes the partial copy.
 */
export async function relocateProfileData(sourceRoot: string, targetPath: string, defaultRoot: string): Promise<RelocationPlan> {
  const plan = await planProfileMove(sourceRoot, targetPath, defaultRoot);
  const { source, target } = plan;
  const fallback = path.resolve(defaultRoot);
  const pointer = dataLocationFile(fallback);
  const skip = source === fallback ? pointer : null;
  const existed = Boolean(await lstat(target).catch(() => null));
  try {
    await mkdir(path.dirname(target), { recursive: true });
    await cp(source, target, {
      recursive: true, force: false, errorOnExist: false, verbatimSymlinks: true,
      filter: src => path.resolve(src) !== skip,
    });
    const before = await walk(source, skip);
    const after = await walk(target, target === fallback ? pointer : null);
    if (before.length !== after.length || before.some((entry, index) => { const copied = after[index]!; return entry.path !== copied.path || entry.bytes !== copied.bytes; })) {
      throw new Error('The copied files did not match the originals.');
    }
    // Point every saved server at its folder in the new copy before the old copy can be removed.
    await rebaseProfilePaths(target, source, target === fallback ? pointer : null);
    if (target === fallback) {
      await rm(pointer, { force: true });
    } else {
      await durableWriteJson(pointer, { version: 1, root: target }, { ensureDir: true, mode: 0o600 });
    }
  } catch (error) {
    // Roll back only the new copy. When moving back to the default folder, the pointer lives
    // inside target and is still the only way later launches can find the untouched old data.
    if (target === fallback) {
      for (const name of await readdir(target).catch(() => [] as string[])) {
        const full = path.join(target, name);
        if (path.resolve(full) === pointer) continue;
        await rm(full, { recursive: true, force: true }).catch(() => undefined);
      }
      if (!existed) await rm(target, { recursive: true, force: true }).catch(() => undefined);
    } else {
      await rm(target, { recursive: true, force: true }).catch(() => undefined);
      if (existed) await mkdir(target, { recursive: true }).catch(() => undefined);
    }
    throw error;
  }
  // The new copy is verified and the pointer is written. Old-copy cleanup is best-effort; a leftover copy is safe.
  try {
    if (source === fallback) {
      for (const name of await readdir(source)) {
        const full = path.join(source, name);
        if (path.resolve(full) === pointer) continue;
        await rm(full, { recursive: true, force: true });
      }
    } else {
      await rm(source, { recursive: true, force: true });
    }
  } catch { /* A duplicate old copy is harmless and can be removed later. */ }
  return plan;
}
