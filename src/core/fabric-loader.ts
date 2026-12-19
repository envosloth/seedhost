import { constants } from 'node:fs';
import { lstat, open, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

/**
 * Fabric Loader requirements of the mods in a server, and the loader the server runs. Read-only: a mod jar is opened
 * at its central directory and only `fabric.mod.json` (plus nested `META-INF/jars/*.jar`) is decompressed, so a large
 * mod is never read whole. Anything unreadable is skipped: Fabric itself reports it, and a guess here must never
 * stop a working server from starting.
 */

export interface FabricModNeed {
  /** File name in `mods/` the player added. */
  file: string;
  modId: string;
  name: string;
  version: string;
  /** Every `depends.fabricloader` range found in the jar and its nested modules (each must hold). */
  loader: string[];
}

export interface InstalledFabricLoader {
  /** `seedhost`: the launcher + `libraries/lib-N.jar` layout Seed Hosting writes (updatable in place). */
  layout: 'seedhost' | 'other' | 'none';
  version: string | null;
}

const MAX_MOD_JARS = 1024;
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_NESTED_JAR_BYTES = 32 * 1024 * 1024;
const MAX_NESTED_JARS = 512;
const MAX_DEPTH = 3;

export interface ZipSource { size: number; read(offset: number, length: number): Promise<Buffer> }
export interface ZipEntryRef { name: string; method: number; compressedSize: number; size: number; localOffset: number }

export function bufferSource(buffer: Buffer): ZipSource {
  return { size: buffer.length, read: async (offset, length) => buffer.subarray(offset, offset + length) };
}

export async function centralDirectory(source: ZipSource): Promise<Map<string, ZipEntryRef>> {
  const tailLength = Math.min(source.size, 22 + 65535);
  if (tailLength < 22) throw new Error('Not a zip');
  const tail = await source.read(source.size - tailLength, tailLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tail.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a zip');
  const count = tail.readUInt16LE(eocd + 10), cdSize = tail.readUInt32LE(eocd + 12), cdOffset = tail.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > source.size || cdSize > 64 * 1024 * 1024) throw new Error('Corrupt zip');
  const cd = await source.read(cdOffset, cdSize);
  const entries = new Map<string, ZipEntryRef>();
  let cursor = 0;
  for (let index = 0; index < count && cursor + 46 <= cd.length; index++) {
    if (cd.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Corrupt zip');
    const nameLength = cd.readUInt16LE(cursor + 28), extra = cd.readUInt16LE(cursor + 30), comment = cd.readUInt16LE(cursor + 32);
    const name = cd.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    entries.set(name, { name, method: cd.readUInt16LE(cursor + 10), compressedSize: cd.readUInt32LE(cursor + 20), size: cd.readUInt32LE(cursor + 24), localOffset: cd.readUInt32LE(cursor + 42) });
    cursor += 46 + nameLength + extra + comment;
  }
  return entries;
}

export async function entryData(source: ZipSource, entry: ZipEntryRef, maxBytes: number): Promise<Buffer> {
  if (entry.size > maxBytes || entry.compressedSize > maxBytes) throw new Error('Zip entry too large');
  const header = await source.read(entry.localOffset, 30);
  if (header.length < 30 || header.readUInt32LE(0) !== 0x04034b50) throw new Error('Corrupt zip');
  const start = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  if (start + entry.compressedSize > source.size) throw new Error('Truncated zip');
  const raw = await source.read(start, entry.compressedSize);
  const data = entry.method === 0 ? Buffer.from(raw) : entry.method === 8 ? inflateRawSync(raw, { maxOutputLength: maxBytes }) : null;
  if (!data || data.length !== entry.size) throw new Error('Unsupported zip entry');
  return data;
}

export async function withFileSource<T>(file: string, work: (source: ZipSource) => Promise<T>): Promise<T> {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const { size } = await handle.stat();
    return await work({
      size,
      read: async (offset, length) => {
        const buffer = Buffer.alloc(Math.max(0, Math.min(length, size - offset)));
        let done = 0;
        while (done < buffer.length) {
          const { bytesRead } = await handle.read(buffer, done, buffer.length - done, offset + done);
          if (!bytesRead) break;
          done += bytesRead;
        }
        return buffer.subarray(0, done);
      },
    });
  } finally { await handle.close(); }
}

type ModJson = { schemaVersion?: unknown; id?: unknown; name?: unknown; version?: unknown; environment?: unknown; depends?: unknown; jars?: unknown };

async function modJson(source: ZipSource, entries: Map<string, ZipEntryRef>): Promise<ModJson | null> {
  const entry = entries.get('fabric.mod.json');
  if (!entry) return null;
  try {
    const value = JSON.parse((await entryData(source, entry, MAX_JSON_BYTES)).toString('utf8').replace(/^\uFEFF/, '')) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as ModJson : null;
  } catch { return null; }
}

const ranges = (value: unknown): string[] => {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) return [value.join(' || ')];
  return [];
};

/** Loader ranges of a mod json and every nested module under it (depth-limited). Client-only jars are skipped on servers. */
async function collectLoaderRanges(source: ZipSource, entries: Map<string, ZipEntryRef>, json: ModJson, depth: number, out: Set<string>, budget: { jars: number }): Promise<void> {
  if (json.schemaVersion !== 1 || json.environment === 'client') return;
  const depends = json.depends && typeof json.depends === 'object' && !Array.isArray(json.depends) ? json.depends as Record<string, unknown> : {};
  for (const range of ranges(depends.fabricloader)) out.add(range);
  if (depth >= MAX_DEPTH || !Array.isArray(json.jars) || !json.jars.length) return;
  for (const item of json.jars) {
    if (budget.jars-- <= 0) return;
    const file = item && typeof item === 'object' ? (item as { file?: unknown }).file : undefined;
    const entry = typeof file === 'string' ? entries.get(file) : undefined;
    if (!entry) continue;
    try {
      const inner = bufferSource(await entryData(source, entry, MAX_NESTED_JAR_BYTES));
      const innerEntries = await centralDirectory(inner);
      const innerJson = await modJson(inner, innerEntries);
      if (innerJson) await collectLoaderRanges(inner, innerEntries, innerJson, depth + 1, out, budget);
    } catch { /* an unreadable nested jar is Fabric's to report */ }
  }
}

/** Fabric Loader requirements of each jar in `mods/` that declares one (nested modules folded into their jar). */
export async function readFabricModRequirements(serverDir: string): Promise<FabricModNeed[]> {
  const modsDir = path.join(serverDir, 'mods');
  const dir = await lstat(modsDir).catch(() => null);
  if (!dir?.isDirectory() || dir.isSymbolicLink()) return [];
  const names = (await readdir(modsDir)).filter((name) => /\.jar$/i.test(name)).sort().slice(0, MAX_MOD_JARS);
  const needs: FabricModNeed[] = [];
  for (const file of names) {
    try {
      const st = await lstat(path.join(modsDir, file));
      if (!st.isFile() || st.isSymbolicLink()) continue;
      const need = await withFileSource(path.join(modsDir, file), async (source) => {
        const entries = await centralDirectory(source);
        const json = await modJson(source, entries);
        if (!json || json.schemaVersion !== 1 || typeof json.id !== 'string') return null;
        const loader = new Set<string>();
        await collectLoaderRanges(source, entries, json, 0, loader, { jars: MAX_NESTED_JARS });
        if (!loader.size) return null;
        return {
          file, modId: json.id.slice(0, 64),
          name: (typeof json.name === 'string' && json.name.trim() ? json.name.trim() : json.id).slice(0, 64),
          version: typeof json.version === 'string' ? json.version.slice(0, 64) : '',
          loader: [...loader].slice(0, 16),
        };
      });
      if (need) needs.push(need);
    } catch { /* not a readable jar: Fabric reports it itself */ }
  }
  return needs;
}

const LAUNCHER = 'fabric-server-launch.jar';
const OUR_LIBRARY = /^libraries\/lib-\d{1,3}\.jar$/;

/** The Class-Path of Seed Hosting's own Fabric launcher, or null when the server uses another layout. */
export async function fabricLauncherClassPath(serverDir: string): Promise<string[] | null> {
  const file = path.join(serverDir, LAUNCHER);
  const st = await lstat(file).catch(() => null);
  if (!st?.isFile() || st.isSymbolicLink() || st.size > 1024 * 1024) return null;
  try {
    return await withFileSource(file, async (source) => {
      const entry = (await centralDirectory(source)).get('META-INF/MANIFEST.MF');
      if (!entry) return null;
      const manifest = (await entryData(source, entry, 64 * 1024)).toString('utf8').replace(/\r?\n /g, '');
      if (!/^Main-Class: net\.fabricmc\.loader\.impl\.launch\.server\.FabricServerLauncher\r?$/m.test(manifest)) return null;
      const classPath = /^Class-Path: (.*?)\r?$/m.exec(manifest)?.[1]?.trim().split(/\s+/) ?? [];
      return classPath.length && classPath.length <= 64 && classPath.every((item) => OUR_LIBRARY.test(item)) ? classPath : null;
    });
  } catch { return null; }
}

async function loaderVersionOfJar(file: string): Promise<string | null> {
  try {
    return await withFileSource(file, async (source) => {
      const json = await modJson(source, await centralDirectory(source));
      return json?.id === 'fabricloader' && typeof json.version === 'string' && isLoaderVersion(json.version) ? json.version : null;
    });
  } catch { return null; }
}

export const isLoaderVersion = (value: unknown): value is string => typeof value === 'string' && /^\d{1,4}(?:\.\d{1,6}){1,3}(?:[-+][0-9A-Za-z.+-]{1,40})?$/.test(value);

/** Which Fabric Loader this server folder runs (read-only). */
export async function readInstalledFabricLoader(serverDir: string): Promise<InstalledFabricLoader> {
  const classPath = await fabricLauncherClassPath(serverDir);
  if (classPath) {
    for (const item of classPath) {
      const version = await loaderVersionOfJar(path.join(serverDir, ...item.split('/')));
      if (version) return { layout: 'seedhost', version };
    }
    return { layout: 'seedhost', version: null };
  }
  const maven = path.join(serverDir, 'libraries', 'net', 'fabricmc', 'fabric-loader');
  const versions = (await readdir(maven).catch(() => [] as string[])).filter(isLoaderVersion).sort(compareFabricVersions);
  const launcher = await lstat(path.join(serverDir, LAUNCHER)).catch(() => null);
  const properties = await lstat(path.join(serverDir, 'fabric-server-launcher.properties')).catch(() => null);
  if (versions.length) return { layout: 'other', version: versions.at(-1)! };
  if (launcher || properties) return { layout: 'other', version: null };
  return { layout: 'none', version: null };
}

// ---- Fabric's version predicates (SemanticVersion / VersionPredicateParser) ----

interface SemVer { parts: number[]; pre: string | null; lowestPre?: boolean }
function parseVersion(raw: string): SemVer | null {
  const text = raw.trim().split('+')[0]!;
  const match = /^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]*))?$/.exec(text);
  if (!match) return null;
  return { parts: match[1]!.split('.').map(Number), pre: match[2] === undefined ? null : match[2] };
}
function compareParsed(a: SemVer, b: SemVer): number {
  for (let i = 0; i < Math.max(a.parts.length, b.parts.length); i++) {
    const diff = (a.parts[i] ?? 0) - (b.parts[i] ?? 0);
    if (diff) return Math.sign(diff);
  }
  if (a.lowestPre || b.lowestPre) return a.lowestPre && b.lowestPre ? 0 : a.lowestPre ? -1 : 1;
  if (a.pre === b.pre) return 0;
  if (a.pre === null || a.pre === '') return b.pre === null || b.pre === '' ? 0 : 1;
  if (b.pre === null || b.pre === '') return -1;
  const pa = a.pre.split('.'), pb = b.pre.split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i], y = pb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) { const diff = Number(x) - Number(y); if (diff) return Math.sign(diff); continue; }
    if (nx !== ny) return nx ? -1 : 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
export function compareFabricVersions(a: string, b: string): number {
  const pa = parseVersion(a), pb = parseVersion(b);
  if (!pa || !pb) return a < b ? -1 : a > b ? 1 : 0;
  return compareParsed(pa, pb);
}

function termSatisfies(version: SemVer, rawTerm: string): boolean | null {
  const term = rawTerm.trim();
  if (term === '*' || term === '') return true;
  const match = /^(>=|<=|>|<|=|~|\^)?\s*(.+)$/.exec(term);
  if (!match) return null;
  const operator = match[1] ?? '=';
  let target = match[2]!.trim();
  const allowPre = target.endsWith('-');
  if (allowPre) target = target.slice(0, -1); // "and its pre-releases": the lowest pre-release of that version
  const pieces = target.split('+')[0]!.split('-')[0]!.split('.');
  const wildcard = pieces.findIndex((piece) => /^[xX*]$/.test(piece));
  if (wildcard >= 0) {
    if (operator !== '=' || pieces.slice(wildcard).some((piece) => !/^[xX*]$/.test(piece))) return null;
    const fixed = pieces.slice(0, wildcard);
    if (!fixed.every((piece) => /^\d+$/.test(piece))) return null;
    return fixed.every((piece, index) => (version.parts[index] ?? 0) === Number(piece));
  }
  const min = parseVersion(target);
  if (!min) return null;
  if (allowPre && min.pre === null) min.lowestPre = true;
  const cmp = compareParsed(version, min);
  switch (operator) {
    case '>=': return cmp >= 0;
    case '<=': return cmp <= 0;
    case '>': return cmp > 0;
    case '<': return cmp < 0;
    case '=': return cmp === 0;
    case '~': return cmp >= 0 && (version.parts[0] ?? 0) === (min.parts[0] ?? 0) && (min.parts.length < 2 || (version.parts[1] ?? 0) === (min.parts[1] ?? 0));
    case '^': return cmp >= 0 && (version.parts[0] ?? 0) === (min.parts[0] ?? 0);
    default: return null;
  }
}

/** true / false, or null when the range (or version) can't be read: unknown never refuses anything. */
export function fabricVersionSatisfies(version: string | null, range: string | string[]): boolean | null {
  if (version === null) return null;
  const alternatives = (Array.isArray(range) ? range : [range]).flatMap((item) => item.split('||'));
  if (alternatives.some((alternative) => alternative.trim() === '*' || alternative.trim() === '')) return true;
  const parsed = parseVersion(version);
  if (!parsed) return null;
  let unknown = false;
  for (const alternative of alternatives) {
    let all: boolean | null = true;
    const normalized = alternative.trim().replace(/(>=|<=|>|<|=|~|\^)\s+/g, '$1');
    for (const term of normalized.split(/\s+/)) {
      const result = termSatisfies(parsed, term);
      if (result === false) { all = false; break; }
      if (result === null) all = null;
    }
    if (all === true) return true;
    if (all === null) unknown = true;
  }
  return unknown ? null : false;
}

/** Mods whose loader range rules this version out (unknown ranges never count). */
export function unmetFabricLoaderNeeds(version: string | null, needs: readonly FabricModNeed[]): FabricModNeed[] {
  return needs.filter((need) => need.loader.some((range) => fabricVersionSatisfies(version, range) === false));
}

/** The newest stable loader that suits every mod; else the newest one that does (a mod may need a newer build). */
export function chooseFabricLoader(candidates: ReadonlyArray<{ version: string; stable: boolean }>, needs: readonly FabricModNeed[]): string | null {
  const fits = candidates.filter((candidate) => isLoaderVersion(candidate.version) && unmetFabricLoaderNeeds(candidate.version, needs).length === 0);
  return fits.find((candidate) => candidate.stable)?.version ?? fits[0]?.version ?? null;
}

/** "0.20.1 or later" for the common `>=` range; the range itself otherwise. */
export function describeFabricRange(range: string): string {
  const atLeast = /^>=\s*([0-9][0-9A-Za-z.+-]*)$/.exec(range.trim());
  return atLeast ? `${atLeast[1]} or later` : range.trim();
}

/** The strictest `>=` minimum among the ranges, if any. */
export function minimumFabricLoader(needs: readonly FabricModNeed[]): string | null {
  const minimums = needs.flatMap((need) => need.loader).map((range) => /^>=\s*([0-9][0-9A-Za-z.+-]*)$/.exec(range.trim())?.[1]).filter((value): value is string => Boolean(value && isLoaderVersion(value)));
  return minimums.sort(compareFabricVersions).at(-1) ?? null;
}

export function joinNames(names: readonly string[]): string {
  const unique = [...new Set(names)];
  if (unique.length <= 1) return unique[0] ?? '';
  if (unique.length <= 3) return `${unique.slice(0, -1).join(', ')} and ${unique.at(-1)}`;
  return `${unique.slice(0, 2).join(', ')} and ${unique.length - 2} other mods`;
}

/** "Clumps and Fabric API need a newer Fabric Loader (0.20.1 or later); this server has 0.19.5" */
export function describeFabricLoaderNeed(unmet: readonly FabricModNeed[], installed: string | null): string {
  const ordered = [...unmet].sort((a, b) => compareFabricVersions(minimumFabricLoader([b]) ?? '0', minimumFabricLoader([a]) ?? '0'));
  const names = [...new Set(ordered.map((need) => need.name))];
  const minimum = minimumFabricLoader(unmet);
  const wanted = minimum ? `${minimum} or later` : describeFabricRange(unmet[0]?.loader.find((range) => fabricVersionSatisfies(installed, range) === false) ?? unmet[0]?.loader[0] ?? '');
  const verb = names.length === 1 ? 'needs' : 'need';
  return `${joinNames(names)} ${verb} a newer Fabric Loader (${wanted})${installed ? `; this server has ${installed}` : ''}`;
}

/** Bounded read of a text file's tail (for logs/latest.log). */
export async function readTextTail(file: string, maxBytes = 256 * 1024): Promise<{ text: string; mtimeMs: number } | null> {
  try {
    const st = await lstat(file);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    if (st.size <= maxBytes) return { text: await readFile(file, 'utf8'), mtimeMs: st.mtimeMs };
    return await withFileSource(file, async (source) => ({ text: (await source.read(source.size - maxBytes, maxBytes)).toString('utf8'), mtimeMs: st.mtimeMs }));
  } catch { return null; }
}
