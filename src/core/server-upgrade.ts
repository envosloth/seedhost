import { copyFile, lstat, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { indexedMods, modTarget, readModIndex, writeModIndex } from './mod-index.js';
import { isGameVersion, isModLoader, ModrinthClient, type ModLoader } from './modrinth.js';
import { modsDirectory, type ModKind } from './mods.js';
import { validateLaunchProfile, type LaunchProfile } from './saved-state.js';
import type { PreparedServer, ServerLoader } from './server-setup.js';

export type UpgradeModStatus = 'compatible' | 'upgradable' | 'incompatible' | 'manual';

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
        results[i] = { kind: entry.kind, name: entry.name, title: entry.title, projectId: entry.projectId, currentVersion: entry.currentVersion, targetVersion: null, status: 'incompatible', reason: (error as Error).message.slice(0, 180) };
      }
    }
  });
  await Promise.all(workers);
  mods.push(...results);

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
  // Remove previous launcher jars so stale loader jars never confuse detection or startup.
  const obsoleteJars = ['server.jar', 'fabric-server-launch.jar', 'paper-server.jar', 'purpur-server.jar'];
  for (const jar of obsoleteJars) {
    await rm(path.join(serverDir, jar), { force: true }).catch(() => undefined);
  }
  await rm(path.join(serverDir, 'libraries'), { recursive: true, force: true }).catch(() => undefined);

  // Copy prepared launcher files (excluding eula.txt so existing acceptance is untouched).
  for (const name of await readdir(prepared.sourceDir)) {
    if (name === 'eula.txt' || name === 'server.properties') continue;
    await copyRecursive(path.join(prepared.sourceDir, name), path.join(serverDir, name));
  }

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
