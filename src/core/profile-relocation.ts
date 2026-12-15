import { cp, lstat, mkdir, readdir, readFile, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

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
    if (target === fallback) {
      await rm(pointer, { force: true });
    } else {
      await mkdir(fallback, { recursive: true });
      const temporary = pointer + '.tmp-' + randomUUID();
      await writeFile(temporary, JSON.stringify({ version: 1, root: target }), 'utf8');
      await rename(temporary, pointer);
    }
  } catch (error) {
    // Roll back only the new copy. The old folder and its pointer were not changed.
    await rm(target, { recursive: true, force: true }).catch(() => undefined);
    if (existed) await mkdir(target, { recursive: true }).catch(() => undefined);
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
