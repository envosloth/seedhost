import { mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { probeJava, type ServerSetupClient } from './server-setup.js';
import { readModIndex, modTarget } from './mod-index.js';
import { installMod } from './mod-install.js';
import type { ModrinthClient, ModLoader } from './modrinth.js';
import { modsDirectory } from './mods.js';
import {
  chooseFabricLoader, compareFabricVersions, describeFabricLoaderNeed, readFabricModRequirements, readInstalledFabricLoader,
  unmetFabricLoaderNeeds, joinNames, isLoaderVersion,
} from './fabric-loader.js';
import { checkMods, describeBlockingIssues, readServerMods, type ModPlatform, type PreflightContext, type PreflightIssue } from './mod-preflight.js';
import { applyFabricLoaderFiles, deleteServerMod, moveModToClient } from './mod-guard.js';
import { rm } from 'node:fs/promises';

/**
 * The mod check that runs before every Start and after every mod change: read every mod, fix what can be fixed
 * (update Fabric Loader, move players'-game-only mods to the players' mods, remove an older duplicate, install a
 * missing required mod from Modrinth), and report what is left in plain words. Never launches anything.
 */

export interface PreflightReport {
  context: PreflightContext;
  /** One plain sentence per thing Seed Hosting fixed by itself. */
  fixes: string[];
  /** Problems left: the server would not start with these. */
  blocking: PreflightIssue[];
}

export interface PreflightDeps {
  serverDir: string;
  executable: string | null;
  serverSetup: ServerSetupClient;
  modrinth: ModrinthClient;
  /** Private folder for downloads (inside the app's own storage). */
  stagingRoot: string;
  /** Install missing required mods from Modrinth (not when the change was a removal). */
  allowInstall: boolean;
  /** Called before the Fabric Loader download starts (progress text). */
  onLoaderUpdate?: (version: string) => void;
  log: (line: string) => void;
}

const PLATFORMS: readonly ModLoader[] = ['fabric', 'quilt', 'forge', 'neoforge'];
const javaCache = new Map<string, number>();

async function newestDir(dir: string, filter: (name: string) => string | null): Promise<string | null> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const versions = names.map(filter).filter((value): value is string => Boolean(value));
  return versions.sort(compareFabricVersions).at(-1) ?? null;
}

/** What the server runs: platform, Minecraft version, loader version and Java (each null when unknown). */
export async function preflightContext(serverDir: string, executable: string | null): Promise<{ context: PreflightContext; loader: ModLoader } | null> {
  const target = await modTarget(serverDir, await readModIndex(serverDir).catch(() => undefined)).catch(() => null);
  if (!target?.loader || !PLATFORMS.includes(target.loader)) return null;
  const platform = target.loader as ModPlatform;
  let loaderVersion: string | null = null;
  if (platform === 'fabric') loaderVersion = (await readInstalledFabricLoader(serverDir)).version;
  else if (platform === 'neoforge') loaderVersion = await newestDir(path.join(serverDir, 'libraries', 'net', 'neoforged', 'neoforge'), (name) => isLoaderVersion(name) || /^\d+\.\d+\.\d+(?:-beta)?$/.test(name) ? name : null);
  else if (platform === 'forge') loaderVersion = await newestDir(path.join(serverDir, 'libraries', 'net', 'minecraftforge', 'forge'), (name) => target.gameVersion && name.startsWith(`${target.gameVersion}-`) ? name.slice(target.gameVersion.length + 1) : null);
  let javaMajor: number | null = null;
  if (executable) {
    try {
      const st = await stat(executable, { bigint: true });
      if (st.isFile()) {
        const key = `${process.platform === 'win32' ? executable.toLowerCase() : executable}|${st.size}:${st.mtimeNs}`;
        const cached = javaCache.get(key);
        if (cached !== undefined) javaMajor = cached;
        else {
          const probed = await probeJava(executable).catch(() => null);
          if (probed) { if (javaCache.size > 32) javaCache.clear(); javaCache.set(key, probed.major); javaMajor = probed.major; }
        }
      }
    } catch { /* Unknown Java version; preflight skips Java-version findings. */ }
  }
  return { context: { platform, gameVersion: target.gameVersion, loaderVersion, javaMajor }, loader: target.loader };
}

/** Modrinth project slugs for mod ids that differ from them (the rest are tried as-is). */
const MODRINTH_KEYS: Record<string, string> = {
  fabric: 'fabric-api', 'fabric-api': 'fabric-api', 'fabric-permissions-api-v0': 'fabric-permissions-api',
  architectury: 'architectury-api', owo: 'owo-lib', yet_another_config_lib_v3: 'yacl',
  forgeconfigapiport: 'forge-config-api-port', puzzleslib: 'puzzles-lib', kotlinforforge: 'kotlin-for-forge',
  fabric_language_kotlin: 'fabric-language-kotlin', 'cloth-config2': 'cloth-config', cloth_config: 'cloth-config',
  geckolib: 'geckolib', resourcefullib: 'resourceful-lib', cardinal_components: 'cardinal-components-api',
  'balm-fabric': 'balm', bookshelf: 'bookshelf-lib', fzzy_config: 'fzzy-config',
  'adventure-platform-fabric': 'adventure-platform-mod', 'silk-core': 'silk',
};
const FABRIC_API_SUBMODULE = /^fabric-(?:api-base|[a-z0-9-]+-v\d+|renderer-indigo)$/;
const modrinthKeys = (id: string) => {
  const mapped: Array<string | undefined> = [MODRINTH_KEYS[id]];
  if (FABRIC_API_SUBMODULE.test(id)) mapped.push('fabric-api');
  if (/^cardinal-components(?:[-_].+)?$/.test(id)) mapped.push('cardinal-components-api');
  if (/^polymer(?:[-_].+)?$/.test(id)) mapped.push('polymer');
  mapped.push(id, id.replaceAll('_', '-'));
  const stripped = id.replace(/[-_](?:fabric|neoforge|forge|quilt)$/, '');
  if (stripped !== id) mapped.push(stripped, stripped.replaceAll('_', '-'));
  return [...new Set(mapped.filter((key): key is string => Boolean(key && /^[A-Za-z0-9_-]{2,64}$/.test(key))))];
};

export const issueKey = (issue: PreflightIssue) => `${issue.kind}|${issue.file}|${issue.dependency?.id ?? ''}`;

/** The problems the mods have right now, without fixing anything. */
export async function currentModIssues(serverDir: string, executable: string | null): Promise<PreflightIssue[]> {
  const found = await preflightContext(serverDir, executable);
  if (!found) return [];
  return checkMods(found.context, await readServerMods(modsDirectory(serverDir, 'server', found.loader)));
}

export async function runModPreflight(deps: PreflightDeps): Promise<PreflightReport | null> {
  const found = await preflightContext(deps.serverDir, deps.executable);
  if (!found) return null;
  const { context, loader } = found;
  const modsDir = modsDirectory(deps.serverDir, 'server', loader);
  const fixes: string[] = [];
  const failed = new Map<string, PreflightIssue>(); // fixes that were tried and didn't work, by issue key
  const key = issueKey;
  for (let round = 0; round < 4; round++) {
    const issues = checkMods(context, await readServerMods(modsDir));
    const todo = issues.filter((issue) => issue.fixable && !failed.has(key(issue)));
    if (!todo.length) break;
    let progressed = false;
    for (const issue of todo.filter((i) => i.kind === 'duplicate')) {
      await deleteServerMod(deps.serverDir, issue.olderFile!, loader);
      fixes.push(`Removed the older copy of ${issue.modName} (${issue.olderFile})`);
      progressed = true;
    }
    for (const issue of todo.filter((i) => i.kind === 'client-only')) {
      await moveModToClient(deps.serverDir, issue.file, loader);
      fixes.push(`Moved ${issue.modName} to the players' mods: it only runs in the game`);
      progressed = true;
    }
    const loaderIssues = todo.filter((i) => i.kind === 'loader');
    if (loaderIssues.length) {
      const result = await updateFabricLoader(deps, context);
      if (result.ok) { fixes.push(`Updated Fabric Loader to ${result.version} so your mods work`); context.loaderVersion = result.version; progressed = true; }
      else for (const issue of loaderIssues) failed.set(key(issue), { ...issue, fixable: false, message: result.message, ...(result.transient ? { retryAtStart: true } : {}) });
    }
    if (deps.allowInstall) {
      const missing = new Map<string, PreflightIssue>();
      for (const issue of todo) if (issue.kind === 'missing' && !missing.has(issue.dependency!.id)) missing.set(issue.dependency!.id, issue);
      for (const [id, issue] of missing) {
        const added = await installRequired(deps, modsDir, id);
        if (added) { fixes.push(`Added ${added}, which ${issue.modName} needs`); progressed = true; }
        else for (const each of todo) if (each.kind === 'missing' && each.dependency?.id === id) failed.set(key(each), { ...each, fixable: false, message: `${each.message}, and Seed Hosting couldn’t find it on Modrinth for ${context.platform === 'fabric' ? 'Fabric' : context.platform} ${context.gameVersion}` });
      }
    }
    if (!progressed) break;
  }
  const remaining = checkMods(context, await readServerMods(modsDir));
  const blocking = remaining.filter((issue) => !issue.fixable || failed.has(key(issue)) || (issue.kind === 'missing' && !deps.allowInstall))
    .map((issue) => failed.get(key(issue)) ?? issue);
  // The loader message is one sentence for every mod that needs it.
  return { context, fixes, blocking: dedupeLoader(blocking) };
}

function dedupeLoader(issues: PreflightIssue[]): PreflightIssue[] {
  const firstLoader = issues.find((issue) => issue.kind === 'loader');
  return firstLoader ? [firstLoader, ...issues.filter((issue) => issue.kind !== 'loader')] : issues;
}

async function updateFabricLoader(deps: PreflightDeps, context: PreflightContext): Promise<{ ok: true; version: string } | { ok: false; message: string; transient?: boolean }> {
  const needs = await readFabricModRequirements(deps.serverDir);
  const unmet = unmetFabricLoaderNeeds(context.loaderVersion, needs);
  const what = describeFabricLoaderNeed(unmet.length ? unmet : needs, context.loaderVersion);
  const names = joinNames([...new Set((unmet.length ? unmet : needs).map((need) => need.name))]);
  const installed = await readInstalledFabricLoader(deps.serverDir);
  if (installed.layout !== 'seedhost') return { ok: false, message: `${what}. This server’s Fabric files weren’t set up by Seed Hosting, so it can’t update them by itself` };
  if (!context.gameVersion) return { ok: false, message: `${what}, and this server’s Minecraft version is unknown` };
  let noneSuits = false;
  let chosen: string | null = null;
  await mkdir(deps.stagingRoot, { recursive: true });
  try {
    const prepared = await deps.serverSetup.prepareFabricLoader(deps.stagingRoot, {
      gameVersion: context.gameVersion, javaMajor: context.javaMajor,
      choose: (candidates) => {
        chosen = chooseFabricLoader(candidates, needs);
        if (!chosen) noneSuits = true;
        else { deps.onLoaderUpdate?.(chosen); deps.log(`Updating Fabric Loader to ${chosen} so your mods work…`); }
        return chosen;
      },
    });
    try { await applyFabricLoaderFiles(deps.serverDir, prepared.sourceDir); }
    finally { await rm(prepared.sourceDir, { recursive: true, force: true }).catch(() => undefined); }
    deps.log(`Fabric Loader updated to ${prepared.loaderVersion}. Your world, settings and mods are unchanged.`);
    return { ok: true, version: prepared.loaderVersion };
  } catch (error) {
    if (noneSuits) return { ok: false, message: `${what}, and no Fabric Loader for Minecraft ${context.gameVersion} is that new yet` };
    const reason = String((error as Error)?.message ?? error).slice(0, 200);
    deps.log(`Couldn’t update Fabric Loader${chosen ? ` to ${chosen}` : ''}: ${reason}`);
    return { ok: false, transient: true, message: `${what}, and Seed Hosting couldn’t download it right now (${reason}). Check your internet connection and press Start again, or remove ${names} in the Mods tab` };
  }
}

/** Install a missing required mod from Modrinth; keeps it only if it really provides the id. Returns its title. */
async function installRequired(deps: PreflightDeps, modsDir: string, id: string): Promise<string | null> {
  for (const key of modrinthKeys(id)) {
    const before = new Set(await readdir(modsDir).catch(() => [] as string[]));
    let installed: Awaited<ReturnType<typeof installMod>>['installed'];
    try { installed = (await installMod(deps.serverDir, deps.stagingRoot, deps.modrinth, { projectId: key, targets: ['server'] })).installed; }
    catch { continue; }
    const mods = await readServerMods(modsDir);
    const added = mods.filter((mod) => !before.has(mod.file));
    if (added.some((mod) => mod.provides.some((p) => p.id === id || (id === 'fabric' && p.id === 'fabric-api')))) return installed.find((mod) => mod.projectId === key)?.title ?? installed[0]?.title ?? id;
    // Wrong project: take back exactly what this attempt added.
    const target = await modTarget(deps.serverDir).catch(() => null);
    for (const file of (await readdir(modsDir).catch(() => [] as string[])).filter((name) => !before.has(name))) await deleteServerMod(deps.serverDir, file, target?.loader ?? null);
  }
  return null;
}

/** The sentence shown when a change is refused (and was put back). */
export function refusedChangeMessage(phase: 'add' | 'update' | 'remove', what: string, issues: readonly PreflightIssue[]): string {
  const reason = describeBlockingIssues(issues).replace(/ Pick another version of .* in the Mods tab, or remove it\.$/, '');
  if (phase === 'remove') return `Didn’t remove ${what}: ${issues[0]!.message}. Remove ${issues[0]!.modName} first, or keep ${what}. Nothing was changed.`;
  if (phase === 'update') return `Didn’t update ${what}: ${reason.replace(/\.$/, '')}. The version you had is still installed.`;
  return `Didn’t add ${what}: ${reason.replace(/\.$/, '')}. Nothing was changed — pick a version of ${issues[0]!.modName} made for this server.`;
}
