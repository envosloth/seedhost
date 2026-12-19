import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  bufferSource, centralDirectory, compareFabricVersions, entryData, fabricVersionSatisfies, joinNames, withFileSource,
  type ZipEntryRef, type ZipSource,
} from './fabric-loader.js';

/**
 * What the jars in a server's mods folder declare (fabric.mod.json, quilt.mod.json, META-INF/mods.toml,
 * META-INF/neoforge.mods.toml, nested jar-in-jar), and the problems that would stop that server from starting:
 * the wrong Minecraft / loader / Java version, missing or too-old required mods, mods that break each other,
 * players'-game-only mods, mods for another loader, and two copies of one mod. Read-only. Anything that can't be
 * read is left to the loader to judge: a guess here must never stop a working server.
 */

export type ModPlatform = 'fabric' | 'quilt' | 'forge' | 'neoforge';
export type RangeStyle = 'fabric' | 'maven';
export interface ModDependency { id: string; ranges: string[]; style: RangeStyle }
export interface PlatformModMeta {
  id: string;
  name: string;
  version: string;
  environment: 'client' | 'server' | '*';
  depends: ModDependency[];
  breaks: ModDependency[];
  /** Ids this jar makes available: itself, `provides`, and every nested module (with versions). */
  provides: Array<{ id: string; version: string }>;
}
export interface ModInfo extends PlatformModMeta {
  file: string;
  platforms: ModPlatform[];
  /** Per-platform metadata for universal jars that carry multiple descriptors (e.g. fabric.mod.json + mods.toml). */
  perPlatform?: Partial<Record<ModPlatform, PlatformModMeta>>;
}

export interface PreflightContext {
  platform: ModPlatform;
  gameVersion: string | null;
  loaderVersion: string | null;
  javaMajor: number | null;
}

export type IssueKind = 'wrong-loader' | 'duplicate' | 'client-only' | 'loader' | 'minecraft' | 'java' | 'missing' | 'dependency-version' | 'breaks';
export interface PreflightIssue {
  kind: IssueKind;
  /** The jar the problem is about (the one to remove or replace). */
  file: string;
  modName: string;
  /** Plain sentence, e.g. "Clumps 26.4.1 needs Minecraft 26.5; this server runs 26.4". */
  message: string;
  /** Seed Hosting can repair it by itself (update the loader, move, remove the older copy, install from Modrinth). */
  fixable: boolean;
  /** missing / dependency-version / loader: the id and ranges needed. */
  dependency?: ModDependency;
  /** duplicate: the older copy that can go. */
  olderFile?: string;
  /** A fix that failed for a passing reason (no internet): it is tried again at Start, so a change isn't refused. */
  retryAtStart?: boolean;
}

const MAX_JARS = 1024;
const MAX_TEXT = 1024 * 1024;
const MAX_NESTED = 32 * 1024 * 1024;

const LOADER_IDS: Record<ModPlatform, string[]> = {
  fabric: ['fabricloader'],
  quilt: ['quilt_loader', 'fabricloader'],
  forge: ['forge'],
  neoforge: ['neoforge'],
};
/** Ids the platform itself provides (never "missing"). */
const BUILTIN: Record<ModPlatform, string[]> = {
  fabric: ['minecraft', 'java', 'fabricloader', 'mixinextras'],
  quilt: ['minecraft', 'java', 'quilt_loader', 'fabricloader', 'mixinextras', 'quilt_base'],
  forge: ['minecraft', 'forge', 'fml', 'javafml', 'lowcodefml', 'mcp', 'java'],
  neoforge: ['minecraft', 'neoforge', 'fml', 'javafml', 'lowcodefml', 'java', 'mcp'],
};
const PLATFORM_NAME: Record<ModPlatform, string> = { fabric: 'Fabric', quilt: 'Quilt', forge: 'Forge', neoforge: 'NeoForge' };
const LOADER_NAME: Record<ModPlatform, string> = { fabric: 'Fabric Loader', quilt: 'Quilt Loader', forge: 'Forge', neoforge: 'NeoForge' };

// ---------------------------------------------------------------- metadata readers

async function text(source: ZipSource, entries: Map<string, ZipEntryRef>, name: string): Promise<string | null> {
  const entry = entries.get(name);
  if (!entry) return null;
  try { return (await entryData(source, entry, MAX_TEXT)).toString('utf8').replace(/^\uFEFF/, ''); } catch { return null; }
}
const json = (value: string | null): Record<string, unknown> | null => {
  if (value === null) return null;
  try { const parsed = JSON.parse(value) as unknown; return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null; } catch { return null; }
};
const obj = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const str = (value: unknown, max = 128) => typeof value === 'string' ? value.slice(0, max) : '';
const fabricRanges = (value: unknown): string[] => typeof value === 'string' ? [value] : Array.isArray(value) && value.every((item) => typeof item === 'string') ? [(value as string[]).join(' || ')] : [];

function fabricDeps(record: unknown): ModDependency[] {
  return Object.entries(obj(record)).flatMap(([id, value]) => {
    const ranges = fabricRanges(value);
    return ranges.length && /^[a-z0-9_.-]{1,64}$/i.test(id) ? [{ id, ranges, style: 'fabric' as const }] : [];
  });
}

function quiltDeps(list: unknown): ModDependency[] {
  if (!Array.isArray(list)) return [];
  const out: ModDependency[] = [];
  for (const item of list) {
    if (typeof item === 'string') { out.push({ id: item.replace(/^[^:]+:/, ''), ranges: ['*'], style: 'fabric' }); continue; }
    const entry = obj(item);
    if (entry.optional === true || typeof entry.id !== 'string') continue;
    const versions = entry.versions;
    const ranges = typeof versions === 'string' ? [versions] : Array.isArray(versions) && versions.every((v) => typeof v === 'string') ? [(versions as string[]).join(' || ')] : ['*'];
    out.push({ id: entry.id.replace(/^[^:]+:/, ''), ranges, style: 'fabric' });
  }
  return out;
}

/** A small TOML reader for mods.toml: top-level keys, [[mods]] and [[dependencies.<id>]] tables. */
export function parseModsToml(source: string): { mods: Array<Record<string, string | boolean>>; dependencies: Record<string, Array<Record<string, string | boolean>>> } {
  const mods: Array<Record<string, string | boolean>> = [];
  const dependencies: Record<string, Array<Record<string, string | boolean>>> = {};
  let current: Record<string, string | boolean> | null = null;
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/^\s+/, '');
    if (!line || line.startsWith('#')) continue;
    const table = /^\[\[\s*([A-Za-z0-9_."-]+)\s*\]\]/.exec(line);
    if (table) {
      const name = table[1]!.replaceAll('"', '');
      current = {};
      if (name === 'mods') mods.push(current);
      else if (name.startsWith('dependencies.')) (dependencies[name.slice('dependencies.'.length)] ??= []).push(current);
      else current = null;
      continue;
    }
    if (/^\[/.test(line)) { current = null; continue; }
    const kv = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    if (!kv || !current) continue;
    let value = kv[2]!.trim();
    if (value.startsWith("'''") || value.startsWith('"""')) { // multi-line strings (descriptions): skip to the end
      const quote = value.slice(0, 3);
      if (!value.slice(3).includes(quote)) while (i + 1 < lines.length && !lines[++i]!.includes(quote)) { /* skip */ }
      continue;
    }
    const quoted = /^"((?:[^"\\]|\\.)*)"|^'([^']*)'/.exec(value);
    if (quoted) current[kv[1]!] = quoted[1] ?? quoted[2] ?? '';
    else if (/^(true|false)\b/.test(value)) current[kv[1]!] = value.startsWith('true');
  }
  return { mods, dependencies };
}

interface PartialJar {
  platforms: ModPlatform[];
  perPlatform: Partial<Record<ModPlatform, PlatformModMeta>>;
  id: string; name: string; version: string; environment: ModInfo['environment'];
  depends: ModDependency[]; breaks: ModDependency[]; provides: Array<{ id: string; version: string }>;
}

async function readJar(source: ZipSource, depth: number, budget: { nested: number }): Promise<PartialJar | null> {
  const entries = await centralDirectory(source);
  const platforms: ModPlatform[] = [];
  const perPlatform: Partial<Record<ModPlatform, PlatformModMeta>> = {};
  const nestedByPlatform: Partial<Record<ModPlatform, string[]>> = {};

  const fabric = json(await text(source, entries, 'fabric.mod.json'));
  if (fabric && fabric.schemaVersion === 1 && typeof fabric.id === 'string') {
    platforms.push('fabric');
    const version = str(fabric.version, 64);
    const environment = fabric.environment === 'client' ? 'client' : fabric.environment === 'server' ? 'server' : '*';
    const provides: Array<{ id: string; version: string }> = [{ id: fabric.id, version }];
    if (Array.isArray(fabric.provides)) for (const id of fabric.provides) if (typeof id === 'string') provides.push({ id, version });
    perPlatform.fabric = { id: fabric.id, name: str(fabric.name, 64) || fabric.id, version, environment, depends: fabricDeps(fabric.depends), breaks: fabricDeps(fabric.breaks), provides };
    const nested: string[] = [];
    if (Array.isArray(fabric.jars)) for (const jar of fabric.jars) { const file = obj(jar).file; if (typeof file === 'string') nested.push(file); }
    if (nested.length) nestedByPlatform.fabric = nested;
  }
  const quilt = json(await text(source, entries, 'quilt.mod.json'));
  const quiltLoader = quilt ? obj(quilt.quilt_loader) : null;
  if (quiltLoader && typeof quiltLoader.id === 'string') {
    platforms.push('quilt');
    const version = str(quiltLoader.version, 64);
    const environment = obj(quilt!.minecraft).environment === 'client' ? 'client' : obj(quilt!.minecraft).environment === 'dedicated_server' ? 'server' : '*';
    perPlatform.quilt = {
      id: quiltLoader.id, name: str(obj(quiltLoader.metadata).name, 64) || quiltLoader.id, version, environment,
      depends: quiltDeps(quiltLoader.depends), breaks: quiltDeps(quiltLoader.breaks), provides: [{ id: quiltLoader.id, version }],
    };
    const nested: string[] = [];
    if (Array.isArray(quiltLoader.jars)) for (const file of quiltLoader.jars) if (typeof file === 'string') nested.push(file);
    if (nested.length) nestedByPlatform.quilt = nested;
  }
  const jarjarMeta = json(await text(source, entries, 'META-INF/jarjar/metadata.json'));
  const jarjarFiles: string[] = [];
  if (jarjarMeta && Array.isArray(jarjarMeta.jars)) for (const jar of jarjarMeta.jars) { const file = obj(jar).path; if (typeof file === 'string') jarjarFiles.push(file); }
  for (const [file, platform] of [['META-INF/neoforge.mods.toml', 'neoforge'], ['META-INF/mods.toml', 'forge']] as const) {
    const toml = await text(source, entries, file);
    if (toml === null) continue;
    const parsed = parseModsToml(toml);
    const validMods = parsed.mods.filter((mod): mod is Record<string, string | boolean> & { modId: string } => typeof mod.modId === 'string' && Boolean(mod.modId));
    const first = validMods[0];
    if (!first) continue;
    platforms.push(platform);
    let manifestVersion: string | undefined;
    const resolveVersion = async (rawVersion: unknown): Promise<string> => {
      let version = typeof rawVersion === 'string' ? rawVersion : '';
      if (version.includes('${')) {
        if (manifestVersion === undefined) {
          const manifest = await text(source, entries, 'META-INF/MANIFEST.MF');
          manifestVersion = /^Implementation-Version:\s*(\S+)/m.exec(manifest ?? '')?.[1] ?? '';
        }
        version = manifestVersion;
      }
      return version.slice(0, 64);
    };
    const provides: Array<{ id: string; version: string }> = [];
    const depends: ModDependency[] = [];
    const breaks: ModDependency[] = [];
    let primaryVersion = '';
    for (const mod of validMods) {
      const modVersion = await resolveVersion(mod.version);
      if (mod === first) primaryVersion = modVersion;
      provides.push({ id: mod.modId, version: modVersion });
      for (const dep of parsed.dependencies[mod.modId] ?? []) {
        if (typeof dep.modId !== 'string') continue;
        const required = dep.mandatory === true || dep.type === 'required' || (dep.mandatory === undefined && dep.type === undefined);
        const side = typeof dep.side === 'string' ? dep.side.toUpperCase() : 'BOTH';
        if (side === 'CLIENT') continue;
        const entry = { id: dep.modId, ranges: [typeof dep.versionRange === 'string' && dep.versionRange ? dep.versionRange : '*'], style: 'maven' as const };
        if (dep.type === 'incompatible') breaks.push(entry);
        else if (required) depends.push(entry);
      }
    }
    perPlatform[platform] = {
      id: first.modId, name: (typeof first.displayName === 'string' ? first.displayName : first.modId).slice(0, 64),
      version: primaryVersion, environment: '*', depends, breaks, provides,
    };
    if (jarjarFiles.length) nestedByPlatform[platform] = [...jarjarFiles];
  }
  if (!platforms.length) return null;
  if (depth < 3) {
    const cache = new Map<string, PartialJar | null>();
    for (const platform of platforms) {
      const outer = perPlatform[platform]!;
      for (const file of nestedByPlatform[platform] ?? []) {
        if (!cache.has(file)) {
          if (budget.nested-- <= 0) break;
          const entry = entries.get(file);
          if (!entry) { cache.set(file, null); continue; }
          try { cache.set(file, await readJar(bufferSource(await entryData(source, entry, MAX_NESTED)), depth + 1, budget)); }
          catch { cache.set(file, null); }
        }
        const inner = cache.get(file);
        if (!inner) continue;
        const innerMeta = inner.perPlatform[platform] ?? (platform === 'quilt' ? inner.perPlatform.fabric : undefined) ?? inner.perPlatform[inner.platforms[0]!];
        if (!innerMeta) continue;
        // Dedicated servers disable nested client-only modules before dependency resolution (Fabric: SERVER environment disabled).
        if (innerMeta.environment === 'client' && outer.environment !== 'client') continue;
        outer.provides.push(...innerMeta.provides);
        outer.depends.push(...innerMeta.depends);
        outer.breaks.push(...innerMeta.breaks);
      }
    }
  }
  const primary = perPlatform[platforms[0]!]!;
  return { platforms, perPlatform, ...primary };
}

/** Every jar in the server's mods folder that carries mod metadata. */
export async function readServerMods(modsDir: string): Promise<ModInfo[]> {
  const dir = await lstat(modsDir).catch(() => null);
  if (!dir?.isDirectory() || dir.isSymbolicLink()) return [];
  const names = (await readdir(modsDir)).filter((name) => /\.jar$/i.test(name)).sort().slice(0, MAX_JARS);
  const out: ModInfo[] = [];
  for (const file of names) {
    try {
      const st = await lstat(path.join(modsDir, file));
      if (!st.isFile() || st.isSymbolicLink()) continue;
      const info = await withFileSource(path.join(modsDir, file), (source) => readJar(source, 0, { nested: 512 }));
      if (info) out.push({ file, ...info });
    } catch { /* not a readable jar */ }
  }
  return out;
}

// ---------------------------------------------------------------- version ranges

/** Maven ranges as used by mods.toml: "[1.21,1.22)", "[47,)", "(,2.0]", "1.20.1" (soft = any), "*". */
export function mavenRangeSatisfies(version: string | null, range: string): boolean | null {
  if (version === null || !version) return null;
  const spec = range.trim();
  if (!spec || spec === '*') return true;
  if (!/[[(]/.test(spec)) return true; // a bare version is only a recommendation in Maven
  const intervals = spec.match(/[[(][^\])]*[\])]/g);
  if (!intervals) return null;
  let anyKnown = false;
  for (const interval of intervals) {
    const lowerInclusive = interval.startsWith('['), upperInclusive = interval.endsWith(']');
    const body = interval.slice(1, -1);
    const parts = body.split(',');
    if (parts.length > 2) return null;
    const lower = parts[0]!.trim(), upper = (parts.length === 2 ? parts[1]! : parts[0]!).trim();
    let ok = true;
    if (lower) { const c = compareMaven(version, lower); if (c === null) return null; ok &&= lowerInclusive ? c >= 0 : c > 0; }
    if (upper) { const c = compareMaven(version, upper); if (c === null) return null; ok &&= upperInclusive ? c <= 0 : c < 0; }
    anyKnown = true;
    if (ok) return true;
  }
  return anyKnown ? false : null;
}
function compareMaven(a: string, b: string): number | null {
  const split = (v: string) => v.split('+')[0]!.split(/[.\-]/).filter(Boolean);
  const pa = split(a), pb = split(b);
  if (!pa.length || !pb.length) return null;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '0', y = pb[i] ?? '0';
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) { const d = Number(x) - Number(y); if (d) return Math.sign(d); continue; }
    if (nx !== ny) return nx ? 1 : -1; // 1.0 > 1.0-beta
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export function rangeSatisfies(version: string | null, dep: ModDependency): boolean | null {
  let unknown = false;
  for (const range of dep.ranges) {
    const result = dep.style === 'maven' ? mavenRangeSatisfies(version, range) : fabricVersionSatisfies(version, range);
    if (result === false) return false;
    if (result === null) unknown = true;
  }
  return unknown ? null : true;
}

/** "26.5", "0.20.1 or later", "1.21 up to 1.22" — the version a range asks for, in words. */
export function describeRange(dep: ModDependency): string {
  const range = dep.ranges[0]?.trim() ?? '';
  if (dep.style === 'maven') {
    const m = /^\[([^,\]]+),\s*\)$/.exec(range);
    if (m) return `${m[1]} or later`;
    const span = /^\[([^,\]]+),\s*([^)\]]+)\)$/.exec(range);
    if (span) return `${span[1]} up to ${span[2]}`;
    const exact = /^\[([^,\]]+)\]$/.exec(range);
    if (exact) return exact[1]!;
    return range;
  }
  const atLeast = /^>=\s*(\S+)$/.exec(range);
  if (atLeast) return `${atLeast[1]} or later`;
  const caret = /^\^\s*(\S+)$/.exec(range);
  if (caret) return `${caret[1]} or later`;
  const tilde = /^~\s*(\S+?)-?$/.exec(range);
  if (tilde) return tilde[1]!;
  const below = /^<\s*(\S+)$/.exec(range);
  if (below) return `older than ${below[1]}`;
  return range.replace(/^=\s*/, '').replace(/-$/, '');
}

const label = (mod: { name: string; version: string }) => mod.version ? `${mod.name} ${mod.version}` : mod.name;
const javaVersion = (major: number) => String(major);

// ---------------------------------------------------------------- checks

/**
 * Problems that would stop the server from starting, most basic first. Only certain problems are reported: an
 * unreadable range or version never produces an issue.
 */
export function checkMods(context: PreflightContext, mods: readonly ModInfo[]): PreflightIssue[] {
  const issues: PreflightIssue[] = [];
  const hasConnector = mods.some((other) => other.provides.some((p) => p.id === 'connectormod' || p.id === 'connector'));
  const viewForPlatform = (mod: ModInfo): ModInfo | null => {
    const pick = (platform: ModPlatform): ModInfo | null => {
      if (!mod.platforms.includes(platform)) return null;
      const slice = mod.perPlatform?.[platform];
      return slice ? { ...mod, ...slice } : mod;
    };
    return pick(context.platform)
      ?? (context.platform === 'quilt' ? pick('fabric') : null)
      ?? (context.platform === 'neoforge' && Boolean(context.gameVersion && compareFabricVersions(context.gameVersion, '1.20.5') < 0) ? pick('forge') : null)
      ?? (context.platform === 'neoforge' && hasConnector ? pick('fabric') : null);
  };
  const loadable: ModInfo[] = [];
  for (const mod of mods) {
    const view = viewForPlatform(mod);
    if (view) { loadable.push(view); continue; }
    const kind = PLATFORM_NAME[mod.platforms[0]!];
    issues.push({ kind: 'wrong-loader', file: mod.file, modName: mod.name, fixable: false,
      message: `${label(mod)} is a ${kind} mod; this server runs ${PLATFORM_NAME[context.platform]}` });
  }
  // Two copies of one mod: the older one can go.
  const byId = new Map<string, ModInfo[]>();
  for (const mod of loadable) byId.set(mod.id, [...(byId.get(mod.id) ?? []), mod]);
  const dropped = new Set<string>();
  for (const copies of byId.values()) {
    if (copies.length < 2) continue;
    const sorted = [...copies].sort((a, b) => compareFabricVersions(b.version || '0', a.version || '0'));
    for (const older of sorted.slice(1)) {
      dropped.add(older.file);
      issues.push({ kind: 'duplicate', file: older.file, olderFile: older.file, modName: older.name, fixable: true,
        message: `There are two copies of ${older.name} (${older.version || older.file} and ${sorted[0]!.version || sorted[0]!.file})` });
    }
  }
  const active = loadable.filter((mod) => !dropped.has(mod.file));
  // Players'-game-only mods can't run on a server: they belong in the players' mods.
  const clientOnly = new Set<string>();
  for (const mod of active) {
    if (mod.environment !== 'client') continue;
    clientOnly.add(mod.file);
    issues.push({ kind: 'client-only', file: mod.file, modName: mod.name, fixable: true, message: `${mod.name} only runs in the players' game, not on a server` });
  }
  const running = active.filter((mod) => !clientOnly.has(mod.file));
  const provided = new Map<string, string>();
  for (const mod of running) {
    for (const entry of mod.provides) {
      const existing = provided.get(entry.id);
      if (existing === undefined || (!existing && entry.version) || (entry.version && compareFabricVersions(entry.version, existing) > 0)) {
        provided.set(entry.id, entry.version);
      }
    }
  }
  const builtins = new Set(BUILTIN[context.platform]);
  const loaderIds = new Set(LOADER_IDS[context.platform]);
  for (const mod of running) {
    const seen = new Set<string>();
    for (const dep of mod.depends) {
      const key = `${dep.id}|${dep.ranges.join('|')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (dep.id === 'minecraft') {
        if (rangeSatisfies(context.gameVersion, dep) === false) issues.push({ kind: 'minecraft', file: mod.file, modName: mod.name, fixable: false, dependency: dep,
          message: `${label(mod)} needs Minecraft ${describeRange(dep)}; this server runs ${context.gameVersion}` });
        continue;
      }
      if (dep.id === 'java') {
        if (context.javaMajor !== null && rangeSatisfies(javaVersion(context.javaMajor), dep) === false) issues.push({ kind: 'java', file: mod.file, modName: mod.name, fixable: false, dependency: dep,
          message: `${label(mod)} needs Java ${describeRange(dep)}; this server uses Java ${context.javaMajor}` });
        continue;
      }
      if (loaderIds.has(dep.id)) {
        if (rangeSatisfies(context.loaderVersion, dep) === false) issues.push({ kind: 'loader', file: mod.file, modName: mod.name, dependency: dep,
          fixable: context.platform === 'fabric' && dep.id === 'fabricloader',
          message: `${label(mod)} needs ${LOADER_NAME[context.platform]} ${describeRange(dep)}; this server has ${context.loaderVersion}` });
        continue;
      }
      if (builtins.has(dep.id)) continue;
      if (dep.id === 'fabric' && provided.has('fabric-api')) continue; // the old name of Fabric API
      if (!provided.has(dep.id)) {
        issues.push({ kind: 'missing', file: mod.file, modName: mod.name, dependency: dep, fixable: true,
          message: `${label(mod)} needs ${dep.id}${dep.ranges[0] && dep.ranges[0] !== '*' ? ` ${describeRange(dep)}` : ''}, which isn’t installed` });
        continue;
      }
      if (rangeSatisfies(provided.get(dep.id) || null, dep) === false) {
        const holder = running.find((other) => other.provides.some((p) => p.id === dep.id));
        issues.push({ kind: 'dependency-version', file: mod.file, modName: mod.name, dependency: dep, fixable: false,
          message: `${label(mod)} needs ${holder?.id === dep.id ? holder.name : dep.id} ${describeRange(dep)}; this server has ${provided.get(dep.id)}` });
      }
    }
    for (const dep of mod.breaks) {
      if (builtins.has(dep.id) || !provided.has(dep.id)) continue;
      if (rangeSatisfies(provided.get(dep.id) || null, dep) !== true) continue;
      const other = running.find((candidate) => candidate !== mod && candidate.provides.some((p) => p.id === dep.id));
      if (!other) continue;
      issues.push({ kind: 'breaks', file: mod.file, modName: mod.name, dependency: dep, fixable: false,
        message: `${mod.name} doesn’t work together with ${other.name}` });
    }
  }
  return issues;
}

/** The plain sentence for problems that are left: the first one, plus what to do about it. */
export function describeBlockingIssues(issues: readonly PreflightIssue[]): string {
  const first = issues[0];
  if (!first) return '';
  const more = issues.length > 1 ? ` (and ${issues.length - 1} more problem${issues.length > 2 ? 's' : ''})` : '';
  const action = /Mods tab/.test(first.message)
    ? ''
    : first.kind === 'breaks'
    ? `Remove one of them in the Mods tab`
    : first.kind === 'java'
      ? `Choose a newer Java in Setup guide → Memory → Advanced Java settings, or remove ${first.modName} in the Mods tab`
      : first.kind === 'loader' && !/Fabric Loader/.test(first.message)
        ? `Update the server (Settings → Upgrade) or pick another version of ${first.modName} in the Mods tab`
        : `Pick another version of ${first.modName} in the Mods tab, or remove it`;
  return action ? `${first.message}${more}. ${action}.` : `${first.message}${more}.`;
}

export { joinNames };
