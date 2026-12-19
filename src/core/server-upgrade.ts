import { copyFile, lstat, mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { indexedMods, modTarget, readModIndex, writeModIndex } from './mod-index.js';
import { isGameVersion, isModLoader, ModrinthClient, type ModLoader } from './modrinth.js';
import { modsDirectory, type ModKind } from './mods.js';
import { validateLaunchProfile, type LaunchProfile } from './saved-state.js';
import { renameRetryingWindowsLock } from './atomic-fs.js';
import type { PreparedServer, ServerLoader } from './server-setup.js';

export type UpgradeModStatus = 'compatible' | 'upgradable' | 'incompatible' | 'manual' | 'error';

export interface UpgradeModCheck {
  kind: ModKind;
  name: string;
  title: string;
  projectId: string | null;
  currentVersion: string | null;
  targetVersion: string | null;
  status: UpgradeModStatus;
  reason: string | null;
}

export interface ServerUpgradePreview {
  currentLoader: ServerLoader | 'quilt' | null;
  currentGameVersion: string | null;
  targetLoader: ServerLoader;
  targetGameVersion: string;
  compatibleCount: number;
  upgradableCount: number;
  incompatibleCount: number;
  manualCount: number;
  mods: UpgradeModCheck[];
  /** The target is older than the world's current version: going back can damage a world. */
  downgrade: boolean;
  /** The name the automatic backup taken before the switch gets in Backups. */
  backupName: string;
  /** Titles of the mods/plugins that get a build for the new version. */
  update: string[];
  /** Titles of the mods/plugins with no build for the new version: they are turned off (kept, not loaded). */
  turnOff: string[];
  /** Titles of files that could not be identified, so they can't be checked; the test start shows whether they load. */
  unchecked: string[];
}

const LOADER_NAMES: Record<string, string> = { vanilla: 'Vanilla', fabric: 'Fabric', quilt: 'Quilt', paper: 'Paper', purpur: 'Purpur', forge: 'Forge', neoforge: 'NeoForge' };
export const switchBackupName = (loader: string, gameVersion: string) => `Before switching to ${LOADER_NAMES[loader] ?? loader} ${gameVersion}`;

/** Snapshot, pre-release and release-candidate builds come before their release: 26.4-snapshot-2 < 26.4-pre-1 < 26.4-rc-1 < 26.4. */
const SUFFIX_RANK: Array<[RegExp, number]> = [[/^snapshot/i, 0], [/^pre/i, 1], [/^rc/i, 2]];
function versionKey(id: string): { base: number[]; rank: number; n: number } {
  const dash = id.indexOf('-');
  const base = (dash < 0 ? id : id.slice(0, dash)).split('.').map(part => Number.parseInt(part, 10) || 0);
  if (dash < 0) return { base, rank: 3, n: 0 };
  const suffix = id.slice(dash + 1);
  const rank = SUFFIX_RANK.find(([pattern]) => pattern.test(suffix))?.[1] ?? 0;
  return { base, rank, n: Number.parseInt(/(\d+)\D*$/.exec(suffix)?.[1] ?? '0', 10) };
}
/** Orders Minecraft versions (1.21.11 < 26.3 < 26.4-pre-1 < 26.4): negative when `a` is older than `b`. */
export function compareGameVersions(a: string, b: string): number {
  const x = versionKey(a), y = versionKey(b);
  for (let i = 0; i < Math.max(x.base.length, y.base.length); i++) {
    const d = (x.base[i] ?? 0) - (y.base[i] ?? 0);
    if (d) return d;
  }
  return x.rank - y.rank || x.n - y.n;
}

export type VersionRelation = 'newer' | 'current' | 'older';
/** Newest first, each marked newer / current / older than the world's version (all newer when it is unknown). */
export function annotateVersions<T extends { id: string; test: boolean }>(versions: T[], current: string | null): Array<T & { relation: VersionRelation }> {
  return [...versions].sort((a, b) => compareGameVersions(b.id, a.id)).map(version => ({
    ...version,
    relation: current === null ? 'newer' : version.id === current ? 'current' : compareGameVersions(version.id, current) > 0 ? 'newer' : 'older',
  }));
}

async function sha512File(file: string): Promise<string> {
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export async function previewServerUpgrade(
  serverDir: string,
  client: ModrinthClient,
  input: { targetGameVersion: string; targetLoader?: ServerLoader },
): Promise<ServerUpgradePreview> {
  if (!isGameVersion(input.targetGameVersion)) throw new Error('Choose a valid target Minecraft version');
  const index = await readModIndex(serverDir);
  const current = await modTarget(serverDir, index);
  const currentLoader = current.loader ?? 'vanilla';
  const targetLoader: ServerLoader = input.targetLoader ?? (currentLoader === 'quilt' ? 'fabric' : currentLoader);
  const entries: Array<{ kind: ModKind; name: string; projectId: string | null; versionId: string | null; title: string; currentVersion: string | null; sha512: string | null }> = [];
  for (const kind of ['server', 'client'] as const) {
    for (const entry of await indexedMods(serverDir, kind, index, undefined, current.loader)) {
      const fullPath = path.join(modsDirectory(serverDir, kind, current.loader), entry.name);
      const sha512 = entry.source?.sha512 ?? await sha512File(fullPath).catch(() => null);
      entries.push({
        kind,
        name: entry.name,
        projectId: entry.source?.projectId ?? null,
        versionId: entry.source?.versionId ?? null,
        title: entry.source?.title ?? entry.name,
        currentVersion: entry.source?.versionNumber ?? null,
        sha512,
      });
    }
  }

  // Identify manual jars via SHA-512 lookup when Modrinth is reachable.
  const unknownHashes = entries.filter((e) => !e.projectId && e.sha512).map((e) => e.sha512!);
  const identified = unknownHashes.length ? await client.versionsFromHashes(unknownHashes).catch(() => ({} as Record<string, { id: string; projectId: string; versionNumber: string }>)) : {};
  for (const entry of entries) {
    if (!entry.projectId && entry.sha512 && identified[entry.sha512]) {
      entry.projectId = identified[entry.sha512]!.projectId;
      entry.versionId = identified[entry.sha512]!.id;
      entry.currentVersion = identified[entry.sha512]!.versionNumber;
    }
  }

  const mods: UpgradeModCheck[] = [];
  const canCheckModrinth = targetLoader !== 'vanilla' && isModLoader(targetLoader);
  // Check compatibility with bounded concurrency (6).
  const results = new Array<UpgradeModCheck>(entries.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(6, Math.max(1, entries.length)) }, async () => {
    while (cursor < entries.length) {
      const i = cursor++;
      const entry = entries[i]!;
      if (!canCheckModrinth) {
        results[i] = { kind: entry.kind, name: entry.name, title: entry.title, projectId: entry.projectId, currentVersion: entry.currentVersion, targetVersion: null, status: 'incompatible', reason: 'Vanilla servers do not load mods or plugins' };
        continue;
      }
      if (!entry.projectId) {
        results[i] = { kind: entry.kind, name: entry.name, title: entry.title, projectId: null, currentVersion: entry.currentVersion, targetVersion: null, status: 'manual', reason: 'Not identified on Modrinth; verify manually after upgrading' };
        continue;
      }
      try {
        const latest = await client.compatibleVersion(entry.projectId, { loader: targetLoader as ModLoader, gameVersion: input.targetGameVersion }, entry.title);
        if (latest.id === entry.versionId) {
          results[i] = { kind: entry.kind, name: entry.name, title: entry.title, projectId: entry.projectId, currentVersion: entry.currentVersion, targetVersion: latest.versionNumber, status: 'compatible', reason: null };
        } else {
          results[i] = { kind: entry.kind, name: entry.name, title: entry.title, projectId: entry.projectId, currentVersion: entry.currentVersion, targetVersion: latest.versionNumber, status: 'upgradable', reason: null };
        }
      } catch (error) {
        const msg = String((error as Error)?.message ?? error);
        const status = (error as { status?: number })?.status;
        const genuinelyIncompatible = status !== 429 && !(typeof status === 'number' && status >= 500)
          && /\bhas no version for\b|\bno compatible version\b/i.test(msg);
        results[i] = {
          kind: entry.kind,
          name: entry.name,
          title: entry.title,
          projectId: entry.projectId,
          currentVersion: entry.currentVersion,
          targetVersion: null,
          status: genuinelyIncompatible ? 'incompatible' : 'error',
          reason: msg.slice(0, 180),
        };
      }
    }
  });
  await Promise.all(workers);
  mods.push(...results);
  const currentGameVersion = current.gameVersion;

  return {
    currentLoader: current.loader ?? 'vanilla',
    currentGameVersion: current.gameVersion,
    targetLoader,
    targetGameVersion: input.targetGameVersion,
    compatibleCount: mods.filter((m) => m.status === 'compatible').length,
    upgradableCount: mods.filter((m) => m.status === 'upgradable').length,
    incompatibleCount: mods.filter((m) => m.status === 'incompatible').length,
    manualCount: mods.filter((m) => m.status === 'manual').length,
    mods,
    downgrade: Boolean(currentGameVersion) && compareGameVersions(input.targetGameVersion, currentGameVersion!) < 0,
    backupName: switchBackupName(targetLoader, input.targetGameVersion),
    update: mods.filter((m) => m.status === 'upgradable').map((m) => m.title),
    turnOff: mods.filter((m) => m.status === 'incompatible').map((m) => m.title),
    unchecked: mods.filter((m) => m.status === 'manual' || m.status === 'error').map((m) => m.title),
  };
}

async function copyRecursive(src: string, dest: string): Promise<void> {
  const st = await lstat(src);
  if (st.isSymbolicLink()) throw new Error(`Refusing symlink during server upgrade: ${src}`);
  if (st.isDirectory()) {
    await mkdir(dest, { recursive: true });
    for (const name of await readdir(src)) {
      await copyRecursive(path.join(src, name), path.join(dest, name));
    }
  } else if (st.isFile()) {
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(src, dest);
  }
}

/**
 * Swap server binaries/libraries from a freshly verified `PreparedServer` into an existing stopped server directory
 * without touching world saves, configs, server.properties, player lists, or mods/plugins.
 */
export async function applyPreparedServerUpgrade(
  serverDir: string,
  currentProfile: LaunchProfile,
  prepared: PreparedServer,
): Promise<LaunchProfile> {
  if (typeof prepared.assertSource === 'function') {
    await prepared.assertSource();
  }

  const incomingNames = (await readdir(prepared.sourceDir)).filter((name) => name !== 'eula.txt' && name !== 'server.properties');
  const obsoleteJars = ['server.jar', 'fabric-server-launch.jar', 'fabric-server-launcher.jar', 'quilt-server-launch.jar', 'quilt-server-launcher.jar', 'paper-server.jar', 'purpur-server.jar'];
  const staleLoaderMarkers: string[] = ['.quilt'];
  if (prepared.loader !== 'purpur') staleLoaderMarkers.push('purpur.yml');
  if (prepared.loader !== 'fabric') staleLoaderMarkers.push('.fabric');

  const toStage = new Set<string>([...obsoleteJars, 'libraries', ...incomingNames, ...staleLoaderMarkers]);
  const rollbackDir = path.join(serverDir, `.seedhost-upgrade-rollback-${randomUUID()}`);
  const backedUp: string[] = [];
  const created: string[] = [];

  await mkdir(rollbackDir, { recursive: true });
  try {
    // Move existing binaries/libraries/stale markers into rollbackDir so a copy failure restores everything cleanly.
    for (const name of toStage) {
      const targetPath = path.join(serverDir, name);
      const exists = await lstat(targetPath).then(() => true, () => false);
      if (exists) {
        await rename(targetPath, path.join(rollbackDir, name));
        backedUp.push(name);
      }
    }

    // Re-check source integrity immediately before copying files.
    if (typeof prepared.assertSource === 'function') {
      await prepared.assertSource();
    }

    // Copy prepared launcher files (excluding eula.txt and server.properties).
    for (const name of incomingNames) {
      created.push(name);
      await copyRecursive(path.join(prepared.sourceDir, name), path.join(serverDir, name));
    }
  } catch (error) {
    // Roll back: remove partial copies, then restore every backed-up file/directory.
    for (const name of created) {
      await rm(path.join(serverDir, name), { recursive: true, force: true }).catch(() => undefined);
    }
    const notRestored: string[] = [];
    for (const name of backedUp) {
      await rm(path.join(serverDir, name), { recursive: true, force: true }).catch(() => undefined);
      await renameRetryingWindowsLock(path.join(rollbackDir, name), path.join(serverDir, name)).catch(() => { notRestored.push(name); });
    }
    // The set-aside folder is the only copy of anything that could not be moved back: keep it and say where it is.
    if (notRestored.length) {
      throw new Error(`${(error as Error)?.message ?? String(error)}. The original ${notRestored.join(', ')} could not be put back and ${notRestored.length === 1 ? 'is' : 'are'} kept in ${rollbackDir}; restore a backup or move ${notRestored.length === 1 ? 'it' : 'them'} back before starting.`, { cause: error });
    }
    await rm(rollbackDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }

  // Copy succeeded: remove rollback archive (which also drops obsolete jars and stale loader markers).
  await rm(rollbackDir, { recursive: true, force: true }).catch(() => undefined);

  // Preserve existing memory (-Xmx) and timeouts from the server's current profile.
  const xmx = currentProfile.args.find((a) => /^-Xmx\d+[mMgG]$/.test(a));
  const xms = currentProfile.args.find((a) => /^-Xms\d+[mMgG]$/.test(a));
  const mergedArgs = prepared.profile.args.map((arg) => {
    if (xmx && /^-Xmx\d+[mMgG]$/.test(arg)) return xmx;
    if (xms && /^-Xms\d+[mMgG]$/.test(arg)) return xms;
    return arg;
  });
  const nextProfile = validateLaunchProfile({
    executable: prepared.profile.executable,
    args: mergedArgs,
    startTimeoutSeconds: currentProfile.startTimeoutSeconds,
    stopTimeoutSeconds: currentProfile.stopTimeoutSeconds,
  });

  // Update seedhost-mods.json target if switching to a mod/plugin loader.
  const index = await readModIndex(serverDir);
  const nextTarget = prepared.loader !== 'vanilla' && isModLoader(prepared.loader)
    ? { loader: prepared.loader as ModLoader, gameVersion: prepared.gameVersion }
    : null;
  await writeModIndex(serverDir, { ...index, target: nextTarget });
  return nextProfile;
}
