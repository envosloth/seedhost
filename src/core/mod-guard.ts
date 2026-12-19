import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { renameRetryingWindowsLock } from './atomic-fs.js';
import { CLIENT_PACK_DIR, modsDirectory, type ModKind } from './mods.js';
import { MOD_INDEX_FILE, readModIndex, writeModIndex } from './mod-index.js';
import { fabricLauncherClassPath } from './fabric-loader.js';
import type { ModLoader } from './modrinth.js';

/**
 * File-level safety for mod changes: a copy of "the mods that last started" kept inside the world (so it travels
 * with group worlds), an exact undo, and the in-place Fabric Loader swap. Copies are hard links where possible.
 */

export const LAST_WORKING_DIR = 'seedhost-last-working';
const MANIFEST = 'manifest.json';
const LAUNCHER = 'fabric-server-launch.jar';

export interface ModSetManifest {
  version: 1;
  /** Cheap identity of the set: names and sizes of every mod and loader file. */
  fingerprint: string;
  savedAt: number;
  server: string[];
  client: string[];
  loaderFiles: string[];
}

async function jars(directory: string): Promise<Array<{ name: string; size: number }>> {
  const st = await lstat(directory).catch(() => null);
  if (!st?.isDirectory() || st.isSymbolicLink()) return [];
  const out: Array<{ name: string; size: number }> = [];
  for (const name of (await readdir(directory)).sort()) {
    if (!/\.jar$/i.test(name)) continue;
    const entry = await lstat(path.join(directory, name)).catch(() => null);
    if (entry?.isFile() && !entry.isSymbolicLink()) out.push({ name, size: entry.size });
  }
  return out;
}

/** The loader files Seed Hosting manages (its own Fabric launcher + its libraries), relative to the server. */
async function loaderFiles(serverDir: string): Promise<string[]> {
  const classPath = await fabricLauncherClassPath(serverDir);
  return classPath ? [LAUNCHER, ...classPath] : [];
}

async function sizeOf(file: string): Promise<number | null> {
  const st = await lstat(file).catch(() => null);
  return st?.isFile() && !st.isSymbolicLink() ? st.size : null;
}

export async function modSetFingerprint(serverDir: string, loader: ModLoader | null): Promise<string> {
  const server = await jars(modsDirectory(serverDir, 'server', loader));
  const client = await jars(modsDirectory(serverDir, 'client', loader));
  const loaderParts: string[] = [];
  for (const file of await loaderFiles(serverDir)) loaderParts.push(`${file}:${await sizeOf(path.join(serverDir, ...file.split('/')))}`);
  return JSON.stringify([server.map((m) => `${m.name}:${m.size}`), client.map((m) => `${m.name}:${m.size}`), loaderParts]);
}

async function place(from: string, to: string): Promise<void> {
  await mkdir(path.dirname(to), { recursive: true });
  await rm(to, { force: true });
  try { await link(from, to); } catch { await copyFile(from, to, constants.COPYFILE_EXCL); }
}

/** Copy the current mods, players' mods, mod list and loader files into `dest` (a fresh folder). */
export async function captureModSet(serverDir: string, dest: string, loader: ModLoader | null): Promise<ModSetManifest> {
  await mkdir(dest, { recursive: true });
  const server = await jars(modsDirectory(serverDir, 'server', loader));
  const client = await jars(modsDirectory(serverDir, 'client', loader));
  for (const mod of server) await place(path.join(modsDirectory(serverDir, 'server', loader), mod.name), path.join(dest, 'server', mod.name));
  for (const mod of client) await place(path.join(modsDirectory(serverDir, 'client', loader), mod.name), path.join(dest, 'client', mod.name));
  const files = await loaderFiles(serverDir);
  for (const file of files) await place(path.join(serverDir, ...file.split('/')), path.join(dest, 'loader', ...file.split('/')));
  const index = await readFile(path.join(serverDir, MOD_INDEX_FILE)).catch(() => null);
  if (index) await writeFile(path.join(dest, MOD_INDEX_FILE), index);
  const manifest: ModSetManifest = { version: 1, fingerprint: await modSetFingerprint(serverDir, loader), savedAt: Date.now(), server: server.map((m) => m.name), client: client.map((m) => m.name), loaderFiles: files };
  await writeFile(path.join(dest, MANIFEST), JSON.stringify(manifest));
  return manifest;
}

export async function readModSetManifest(dir: string): Promise<ModSetManifest | null> {
  try {
    const value = JSON.parse(await readFile(path.join(dir, MANIFEST), 'utf8')) as ModSetManifest;
    if (value?.version !== 1 || typeof value.fingerprint !== 'string' || !Array.isArray(value.server) || !Array.isArray(value.client) || !Array.isArray(value.loaderFiles)) return null;
    const safe = (name: unknown) => typeof name === 'string' && /^[^\\/:*?"<>|\0]{1,255}$/.test(name) && name !== '.' && name !== '..';
    if (![...value.server, ...value.client].every(safe)) return null;
    if (!value.loaderFiles.every((file) => file === LAUNCHER || /^libraries\/lib-\d{1,3}\.jar$/.test(file))) return null;
    return value;
  } catch { return null; }
}

/**
 * Put a captured set back exactly: the mods folders end up holding precisely the captured jars, and the mod list
 * and Seed Hosting's Fabric loader files are the captured ones. Other files (configs, worlds) are not touched.
 */
export async function restoreModSet(serverDir: string, from: string, loader: ModLoader | null): Promise<ModSetManifest> {
  const manifest = await readModSetManifest(from);
  if (!manifest) throw new Error('The saved copy of the mods that last worked is missing or damaged');
  for (const [kind, names] of [['server', manifest.server], ['client', manifest.client]] as const) {
    for (const name of names) if (await sizeOf(path.join(from, kind, name)) === null) throw new Error(`The saved copy of ${name} is missing`);
  }
  for (const file of manifest.loaderFiles) if (await sizeOf(path.join(from, 'loader', ...file.split('/'))) === null) throw new Error('The saved copy of the mod loader is missing');
  for (const [kind, names] of [['server', manifest.server], ['client', manifest.client]] as const) {
    const directory = modsDirectory(serverDir, kind as ModKind, loader);
    await mkdir(directory, { recursive: true });
    const keep = new Set(names.map((name) => name.toLowerCase()));
    for (const current of await jars(directory)) if (!keep.has(current.name.toLowerCase())) await rm(path.join(directory, current.name), { force: true });
    for (const name of names) await place(path.join(from, kind, name), path.join(directory, name));
  }
  if (manifest.loaderFiles.length) {
    const current = await loaderFiles(serverDir);
    for (const file of current) if (file !== LAUNCHER && !manifest.loaderFiles.includes(file)) await rm(path.join(serverDir, ...file.split('/')), { force: true });
    for (const file of manifest.loaderFiles) await place(path.join(from, 'loader', ...file.split('/')), path.join(serverDir, ...file.split('/')));
  }
  const index = await readFile(path.join(from, MOD_INDEX_FILE)).catch(() => null);
  if (index) await writeFile(path.join(serverDir, MOD_INDEX_FILE), index);
  return manifest;
}

/** Remember the current set as "the mods that last worked", inside the world. Skips when it is already saved. */
export async function rememberWorkingMods(serverDir: string, loader: ModLoader | null): Promise<boolean> {
  const dir = path.join(serverDir, LAST_WORKING_DIR);
  const fingerprint = await modSetFingerprint(serverDir, loader);
  if ((await readModSetManifest(dir))?.fingerprint === fingerprint) return false;
  const staging = path.join(serverDir, `${LAST_WORKING_DIR}.${randomUUID()}.tmp`);
  const old = path.join(serverDir, `${LAST_WORKING_DIR}.${randomUUID()}.old`);
  let movedOld = false;
  try {
    await captureModSet(serverDir, staging, loader);
    if (await lstat(dir).catch(() => null)) {
      await renameRetryingWindowsLock(dir, old);
      movedOld = true;
    }
    try {
      await renameRetryingWindowsLock(staging, dir);
    } catch (error) {
      if (movedOld) {
        await renameRetryingWindowsLock(old, dir).catch(() => undefined);
        movedOld = false;
      }
      throw error;
    }
    if (movedOld) {
      await rm(old, { recursive: true, force: true }).catch(() => undefined);
      movedOld = false;
    }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    if (movedOld) await rm(old, { recursive: true, force: true }).catch(() => undefined);
  }
  return true;
}

/** Undo is offered when a set that started is saved and the mods differ from it now. */
export async function workingModsUndo(serverDir: string, loader: ModLoader | null): Promise<{ available: boolean; savedAt: number | null; server: string[] }> {
  const manifest = await readModSetManifest(path.join(serverDir, LAST_WORKING_DIR));
  if (!manifest) return { available: false, savedAt: null, server: [] };
  return { available: manifest.fingerprint !== await modSetFingerprint(serverDir, loader), savedAt: manifest.savedAt, server: manifest.server };
}

/** Swap a freshly downloaded Fabric Loader (launcher + libraries/lib-N.jar) into an existing server. */
export async function applyFabricLoaderFiles(serverDir: string, sourceDir: string): Promise<void> {
  const next = await fabricLauncherClassPath(sourceDir);
  if (!next) throw new Error('The downloaded Fabric Loader has an unexpected layout');
  for (const file of next) if (await sizeOf(path.join(sourceDir, ...file.split('/'))) === null) throw new Error('The downloaded Fabric Loader is incomplete');
  if (await sizeOf(path.join(sourceDir, LAUNCHER)) === null) throw new Error('The downloaded Fabric Loader is incomplete');
  const previous = await fabricLauncherClassPath(serverDir) ?? [];
  const runId = randomUUID();
  await mkdir(path.join(serverDir, 'libraries'), { recursive: true });

  // Stage every new library and the new launcher first; if staging fails, existing files are untouched.
  const stagedLibs: Array<{ staged: string; live: string }> = [];
  const stagedLauncher = path.join(serverDir, `${LAUNCHER}.${runId}.tmp`);
  const backedUp: Array<{ live: string; backup: string }> = [];
  const placed: string[] = [];
  try {
    for (const file of next) {
      const live = path.join(serverDir, ...file.split('/'));
      const staged = `${live}.${runId}.tmp`;
      await copyFile(path.join(sourceDir, ...file.split('/')), staged);
      stagedLibs.push({ staged, live });
    }
    await copyFile(path.join(sourceDir, LAUNCHER), stagedLauncher);

    // Move existing libraries and launcher aside, then atomically rename staged replacements into place.
    try {
      const allLibPaths = new Set<string>([
        ...previous.map((f) => path.join(serverDir, ...f.split('/'))),
        ...stagedLibs.map((item) => item.live),
      ]);
      for (const live of allLibPaths) {
        if (await sizeOf(live) !== null) {
          const backup = `${live}.${runId}.bak`;
          await renameRetryingWindowsLock(live, backup);
          backedUp.push({ live, backup });
        }
      }
      for (const { staged, live } of stagedLibs) {
        await renameRetryingWindowsLock(staged, live);
        placed.push(live);
      }
      const launcherLive = path.join(serverDir, LAUNCHER);
      if (await sizeOf(launcherLive) !== null) {
        const launcherBackup = `${launcherLive}.${runId}.bak`;
        await renameRetryingWindowsLock(launcherLive, launcherBackup);
        backedUp.push({ live: launcherLive, backup: launcherBackup });
      }
      await renameRetryingWindowsLock(stagedLauncher, launcherLive);
      placed.push(launcherLive);
    } catch (error) {
      for (const live of placed.reverse()) await rm(live, { force: true }).catch(() => undefined);
      for (const { live, backup } of backedUp.reverse()) {
        await renameRetryingWindowsLock(backup, live).catch(() => undefined);
      }
      throw error;
    }

    for (const { backup } of backedUp) await rm(backup, { force: true }).catch(() => undefined);
  } finally {
    for (const { staged } of stagedLibs) await rm(staged, { force: true }).catch(() => undefined);
    await rm(stagedLauncher, { force: true }).catch(() => undefined);
  }
}

/** Move a server mod to the players' mods (and its mod-list entry with it). */
export async function moveModToClient(serverDir: string, name: string, loader: ModLoader | null): Promise<void> {
  const from = path.join(modsDirectory(serverDir, 'server', loader), name);
  const clientDir = path.join(serverDir, CLIENT_PACK_DIR);
  await mkdir(clientDir, { recursive: true });
  const to = path.join(clientDir, name);
  if (await sizeOf(to) !== null) await rm(from, { force: true });
  else await rename(from, to);
  const index = await readModIndex(serverDir);
  const already = index.mods.some((mod) => mod.kind === 'client' && mod.name === name);
  const mods = index.mods.flatMap((mod) => mod.kind === 'server' && mod.name === name ? (already ? [] : [{ ...mod, kind: 'client' as const }]) : [mod]);
  if (JSON.stringify(mods) !== JSON.stringify(index.mods)) await writeModIndex(serverDir, { ...index, mods });
}

/** Delete a server mod jar and its mod-list entry. */
export async function deleteServerMod(serverDir: string, name: string, loader: ModLoader | null): Promise<void> {
  await rm(path.join(modsDirectory(serverDir, 'server', loader), name), { force: true });
  const index = await readModIndex(serverDir);
  const mods = index.mods.filter((mod) => !(mod.kind === 'server' && mod.name === name));
  if (mods.length !== index.mods.length) await writeModIndex(serverDir, { ...index, mods });
}
