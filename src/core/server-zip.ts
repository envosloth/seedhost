import { constants, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { lstat, mkdir, open, readdir, rm, statfs, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { crc32, createInflateRaw } from 'node:zlib';
import { centralDirectory, entryData, withFileSource } from './fabric-loader.js';

/**
 * Importing a whole server folder from a .zip: a streaming, fail-closed extractor (no paths outside the target, no
 * links, bounded size/file count/compression ratio, every file checked against its CRC-32 and size) and the
 * detection of which Minecraft server the folder holds (loader, version, launch command). Electron-free.
 */

export interface ZipLimits {
  /** Most files (entries) an archive may hold. */
  maxEntries: number;
  /** Most bytes the archive may unpack to. */
  maxTotalBytes: number;
  /** Largest single file. */
  maxEntryBytes: number;
  /** Highest uncompressed:compressed ratio for any file larger than 1 MiB (a "zip bomb" signal). */
  maxRatio: number;
}
export const DEFAULT_ZIP_LIMITS: ZipLimits = { maxEntries: 250_000, maxTotalBytes: 64 * 1024 ** 3, maxEntryBytes: 16 * 1024 ** 3, maxRatio: 200 };
export interface ZipProgress { doneBytes: number; totalBytes: number; doneFiles: number; totalFiles: number }
export interface ExtractOptions { limits?: Partial<ZipLimits>; onProgress?: (progress: ZipProgress) => void; reserveBytes?: number }

interface Entry { name: string; method: number; flags: number; crc: number; compressedSize: number; size: number; localOffset: number; directory: boolean }

const UNSAFE = (name: string) => new Error(`This .zip has a file name that isn’t allowed: ${JSON.stringify(name.slice(0, 120))}. Nothing was imported.`);
const DAMAGED = (detail: string) => new Error(`This .zip looks damaged (${detail}). Zip the folder again.`);
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:\..*)?$/i;

/** Every path segment must be a plain, Windows-storable name; the joined path can never leave the target. */
function safeName(raw: string): string {
  const normalized = raw.replaceAll('\\', '/');
  if (!normalized || normalized.length > 1024 || normalized.includes('\0') || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) throw UNSAFE(raw);
  const parts = normalized.replace(/\/$/, '').split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) || DEVICE.test(part) || part.length > 255) throw UNSAFE(raw);
  }
  return parts.join('/');
}

async function readAt(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await handle.read(buffer, done, length - done, offset + done);
    if (!bytesRead) break;
    done += bytesRead;
  }
  if (done !== length) throw DAMAGED('it ends early');
  return buffer;
}

/** Central directory, with Zip64 sizes/offsets. Rejects encryption, links and unreadable compression up front. */
async function listEntries(handle: FileHandle, size: number, limits: ZipLimits): Promise<Entry[]> {
  const NOT_ZIP = new Error('This file isn’t a zip Seed Hosting can open.');
  if (size < 22) throw NOT_ZIP;
  const tailLength = Math.min(size, 22 + 65535);
  const tail = await readAt(handle, size - tailLength, tailLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) <= tail.length) { eocd = i; break; }
  if (eocd < 0) throw NOT_ZIP;
  let count = tail.readUInt16LE(eocd + 10), cdSize = tail.readUInt32LE(eocd + 12), cdOffset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locator = eocd - 20;
    if (locator < 0 || tail.readUInt32LE(locator) !== 0x07064b50) throw DAMAGED('its Zip64 directory is missing');
    const at = Number(tail.readBigUInt64LE(locator + 8));
    if (!Number.isSafeInteger(at) || at + 56 > size) throw DAMAGED('its Zip64 directory is out of range');
    const record = await readAt(handle, at, 56);
    if (record.readUInt32LE(0) !== 0x06064b50) throw DAMAGED('its Zip64 directory is unreadable');
    count = Number(record.readBigUInt64LE(32)); cdSize = Number(record.readBigUInt64LE(40)); cdOffset = Number(record.readBigUInt64LE(48));
  }
  if (count > limits.maxEntries) throw new Error(`This .zip has too many files (${count.toLocaleString('en-US')}; limit ${limits.maxEntries.toLocaleString('en-US')}).`);
  if (!Number.isSafeInteger(cdSize) || !Number.isSafeInteger(cdOffset) || cdOffset + cdSize > size || cdSize > 256 * 1024 ** 2) throw DAMAGED('its file list is out of range');
  const cd = await readAt(handle, cdOffset, cdSize);
  const entries: Entry[] = [];
  let cursor = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > cd.length || cd.readUInt32LE(cursor) !== 0x02014b50) throw DAMAGED('its file list is unreadable');
    const madeBy = cd.readUInt16LE(cursor + 4) >> 8;
    const flags = cd.readUInt16LE(cursor + 8), method = cd.readUInt16LE(cursor + 10), crc = cd.readUInt32LE(cursor + 16);
    let compressedSize = cd.readUInt32LE(cursor + 20), entrySize = cd.readUInt32LE(cursor + 24);
    const nameLength = cd.readUInt16LE(cursor + 28), extraLength = cd.readUInt16LE(cursor + 30), commentLength = cd.readUInt16LE(cursor + 32);
    const external = cd.readUInt32LE(cursor + 38);
    let localOffset = cd.readUInt32LE(cursor + 42);
    if (cursor + 46 + nameLength + extraLength + commentLength > cd.length) throw DAMAGED('its file list is cut short');
    const rawName = cd.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    const extra = cd.subarray(cursor + 46 + nameLength, cursor + 46 + nameLength + extraLength);
    cursor += 46 + nameLength + extraLength + commentLength;
    // Zip64 extended information: only the fields whose 32-bit value is saturated are present, in this order.
    for (let at = 0; at + 4 <= extra.length;) {
      const id = extra.readUInt16LE(at), length = extra.readUInt16LE(at + 2);
      const end = at + 4 + length;
      if (end > extra.length) throw DAMAGED('a Zip64 extra field is cut short');
      if (id === 0x0001) {
        let field = at + 4;
        const next = () => { if (field + 8 > end) throw DAMAGED('a Zip64 record is short'); const value = Number(extra.readBigUInt64LE(field)); field += 8; return value; };
        if (entrySize === 0xffffffff) entrySize = next();
        if (compressedSize === 0xffffffff) compressedSize = next();
        if (localOffset === 0xffffffff) localOffset = next();
      }
      at = end;
    }
    const directory = rawName.endsWith('/') || rawName.endsWith('\\');
    const unixType = madeBy === 3 ? (external >>> 16) & 0o170000 : 0;
    if (unixType === 0o120000) throw new Error(`This .zip contains a link (${JSON.stringify(rawName.slice(0, 120))}). Zip the real files instead.`);
    if (unixType && unixType !== 0o100000 && unixType !== 0o040000) throw UNSAFE(rawName);
    if ((external & 0x400) !== 0 && madeBy !== 3) throw new Error(`This .zip contains a Windows link (${JSON.stringify(rawName.slice(0, 120))}). Zip the real files instead.`);
    const name = safeName(rawName);
    if (directory) { entries.push({ name, method, flags, crc, compressedSize, size: 0, localOffset, directory }); continue; }
    if (flags & 0x1) throw new Error('This .zip is password-protected. Zip it again without a password.');
    if (method !== 0 && method !== 8) throw new Error(`This .zip uses compression Seed Hosting can’t read${method === 9 ? ' (Deflate64)' : ''}. Zip it again with 7-Zip.`);
    if (!Number.isSafeInteger(entrySize) || !Number.isSafeInteger(compressedSize) || !Number.isSafeInteger(localOffset) || localOffset + 30 > size) throw DAMAGED(`${name} is out of range`);
    if (entrySize > limits.maxEntryBytes) throw new Error(`${name} is over the ${Math.round(limits.maxEntryBytes / 1024 ** 3)} GB per-file limit.`);
    if (entrySize > 1024 ** 2 && entrySize > Math.max(compressedSize, 1) * limits.maxRatio) throw new Error(`${name} is compressed unusually tightly, like a zip bomb. Nothing was imported.`);
    entries.push({ name, method, flags, crc, compressedSize, size: entrySize, localOffset, directory });
  }
  // Names are unique ignoring case (Windows), and no file may also be used as a folder.
  const files = new Set<string>(), folders = new Set<string>();
  for (const entry of entries) {
    const key = entry.name.toLowerCase();
    const parents = key.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'));
    for (const parent of parents) { if (files.has(parent)) throw new Error(`This .zip uses ${JSON.stringify(parent)} as both a file and a folder.`); folders.add(parent); }
    if (entry.directory) { if (files.has(key)) throw new Error(`This .zip uses ${JSON.stringify(entry.name)} as both a file and a folder.`); folders.add(key); continue; }
    if (files.has(key)) throw new Error(`This .zip has the same file twice: ${JSON.stringify(entry.name.slice(0, 120))}.`);
    if (folders.has(key)) throw new Error(`This .zip uses ${JSON.stringify(entry.name)} as both a file and a folder.`);
    files.add(key);
  }
  // Reject overlapping local headers (a classic zip-bomb amplification trick where many entries alias the same payload).
  const byOffset = entries.filter(entry => !entry.directory).sort((a, b) => a.localOffset - b.localOffset);
  for (let i = 1; i < byOffset.length; i++) {
    const prev = byOffset[i - 1]!, curr = byOffset[i]!;
    if (curr.localOffset < prev.localOffset + 30 + prev.compressedSize) {
      throw new Error('This .zip has overlapping entries, like a zip bomb. Nothing was imported.');
    }
  }
  return entries;
}

/**
 * Unpack `archive` into the EMPTY folder `target`. Everything is checked before the first byte is written; a failure
 * part-way removes what was written, so the caller only ever sees a complete, verified folder or an error.
 */
export async function extractZip(archive: string, target: string, options: ExtractOptions = {}): Promise<{ files: number; bytes: number }> {
  const limits: ZipLimits = { ...DEFAULT_ZIP_LIMITS, ...options.limits };
  const info = await lstat(archive);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('Choose an ordinary .zip file, not a link or a folder.');
  const folder = await lstat(target);
  if (!folder.isDirectory() || folder.isSymbolicLink() || (await readdir(target)).length) throw new Error('The unpack folder must be a new, empty folder');
  const handle = await open(archive, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (opened.size !== info.size || opened.ino !== info.ino) throw new Error('The .zip changed while it was being opened. Try again.');
    const entries = await listEntries(handle, opened.size, limits);
    const files = entries.filter(entry => !entry.directory);
    const totalBytes = files.reduce((sum, entry) => sum + entry.size, 0);
    const totalCompressed = files.reduce((sum, entry) => sum + entry.compressedSize, 0);
    if (totalBytes > limits.maxTotalBytes) throw new Error(`This .zip unpacks to ${(totalBytes / 1024 ** 3).toFixed(1)} GB, larger than the ${(limits.maxTotalBytes / 1024 ** 3).toFixed(1)} GB limit.`);
    if (totalBytes > 4 * 1024 ** 2 && totalBytes > Math.max(totalCompressed, 1) * limits.maxRatio) {
      throw new Error('This .zip is compressed unusually tightly, like a zip bomb. Nothing was imported.');
    }
    const free = await statfs(target).then(s => Number(s.bavail) * Number(s.bsize)).catch(() => null);
    const needed = totalBytes * 2 + (options.reserveBytes ?? 0); // unpacked copy + the app's own working copy
    if (free !== null && free < needed) throw new Error(`Not enough disk space: needs about ${(needed / 1024 ** 3).toFixed(1)} GB, ${(free / 1024 ** 3).toFixed(1)} GB free.`);
    const progress: ZipProgress = { doneBytes: 0, totalBytes, doneFiles: 0, totalFiles: files.length };
    let lastProgressAt = 0;
    const reportProgress = (force = false) => {
      if (!options.onProgress) return;
      const now = Date.now();
      if (!force && now - lastProgressAt < 50) return;
      lastProgressAt = now;
      options.onProgress({ ...progress });
    };
    reportProgress(true);
    try {
      for (const entry of entries) {
        const destination = path.join(target, ...entry.name.split('/'));
        const relative = path.relative(target, destination);
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw UNSAFE(entry.name);
        if (entry.directory) { await mkdir(destination, { recursive: true }); continue; }
        await mkdir(path.dirname(destination), { recursive: true });
        await extractEntry(handle, opened.size, entry, destination, bytes => { progress.doneBytes += bytes; reportProgress(false); });
        progress.doneFiles++;
        reportProgress(false);
      }
      reportProgress(true);
    } catch (error) {
      for (const name of await readdir(target).catch(() => [] as string[])) await rm(path.join(target, name), { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    return { files: files.length, bytes: totalBytes };
  } finally { await handle.close(); }
}

async function extractEntry(handle: FileHandle, archiveSize: number, entry: Entry, destination: string, onBytes: (bytes: number) => void): Promise<void> {
  const header = await readAt(handle, entry.localOffset, 30);
  if (header.readUInt32LE(0) !== 0x04034b50) throw DAMAGED(`${entry.name} has no file header`);
  const start = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  if (start + entry.compressedSize > archiveSize) throw DAMAGED(`${entry.name} is cut short`);
  if (entry.method === 0 && entry.compressedSize !== entry.size) throw DAMAGED(`${entry.name} has an inconsistent size`);
  let written = 0, crc = 0;
  // Counts and checks every byte as it streams: an entry that inflates past its recorded size stops at once.
  async function* verify(source: AsyncIterable<Buffer>) {
    for await (const chunk of source) {
      written += chunk.length;
      if (written > entry.size) throw DAMAGED(`${entry.name} is bigger than its recorded size`);
      crc = crc32(chunk, crc);
      onBytes(chunk.length);
      yield chunk;
    }
  }
  const out = createWriteStream(destination, { flags: 'wx', mode: 0o644 });
  try {
    const raw = entry.compressedSize
      ? handle.createReadStream({ start, end: start + entry.compressedSize - 1, autoClose: false, highWaterMark: 1024 * 1024 })
      : Readable.from([] as Buffer[]);
    if (entry.method === 8) {
      await pipeline(raw, createInflateRaw(), verify, out).catch(error => {
        throw /recorded size|damaged/i.test(String((error as Error)?.message)) ? error : DAMAGED(`${entry.name} could not be decompressed`);
      });
    } else await pipeline(raw, verify, out);
    if (written !== entry.size) throw DAMAGED(`${entry.name} has the wrong size`);
    if ((crc >>> 0) !== entry.crc) throw DAMAGED(`${entry.name} failed its checksum`);
  } catch (error) {
    out.destroy();
    await rm(destination, { force: true }).catch(() => undefined);
    throw error;
  }
}

// ------------------------------------------------------------------------------------------- finding the server

const JUNK = (name: string) => name === '__MACOSX' || name === '.DS_Store' || name === 'Thumbs.db' || name === 'desktop.ini';
const SERVER_JAR = /^(?:server|minecraft_server[._].+|(?:paper|purpur|spigot|craftbukkit|folia|pufferfish|leaves)(?:-.+)?|fabric-server-launch(?:er)?|fabric-server-mc\..+|quilt-server-launch(?:er)?|forge-.+|neoforge-.+)\.jar$/i;

async function entriesOf(dir: string) {
  return (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter(entry => !JUNK(entry.name));
}
async function isFile(file: string) { return (await lstat(file).catch(() => null))?.isFile() === true; }
async function isDir(dir: string) { const s = await lstat(dir).catch(() => null); return Boolean(s?.isDirectory() && !s.isSymbolicLink()); }

async function looksLikeServer(dir: string): Promise<boolean> {
  const entries = await entriesOf(dir);
  if (entries.some(e => e.isFile() && (/^(?:server\.properties|eula\.txt|user_jvm_args\.txt)$/i.test(e.name) || SERVER_JAR.test(e.name)))) return true;
  return await isDir(path.join(dir, 'libraries', 'net', 'minecraftforge')) || await isDir(path.join(dir, 'libraries', 'net', 'neoforged'));
}

/** The folder that holds the server: `dir` itself, or the one folder it wraps (a few levels at most). */
export async function findServerRoot(dir: string): Promise<string> {
  let current = dir;
  for (let depth = 0; depth < 4; depth++) {
    if (await looksLikeServer(current)) return current;
    const entries = await entriesOf(current);
    if (entries.length !== 1 || !entries[0]!.isDirectory()) return current;
    current = path.join(current, entries[0]!.name);
  }
  return current;
}

// ------------------------------------------------------------------------------------------- detecting the server

export type ImportedLoader = 'vanilla' | 'fabric' | 'quilt' | 'paper' | 'purpur' | 'forge' | 'neoforge';
export interface DetectedServer {
  loader: ImportedLoader;
  /** Minecraft version, or null when the files don't say. */
  gameVersion: string | null;
  /** Launch arguments after the memory flags: `-jar X nogui` or `@libraries/…/win_args.txt nogui`. */
  args: string[];
  /** Mod or plugin .jar files found. */
  mods: number;
}

const GAME_VERSION = /^\d+\.\d+(?:\.\d+)?$/;
async function jarVersion(file: string): Promise<string | null> {
  try {
    return await withFileSource(file, async source => {
      const entries = await centralDirectory(source);
      const json = entries.get('version.json');
      if (json) {
        const parsed = JSON.parse((await entryData(source, json, 1024 * 1024)).toString('utf8').replace(/^\uFEFF/, '')) as { id?: unknown };
        if (typeof parsed.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(parsed.id)) return parsed.id;
      }
      const list = entries.get('META-INF/versions.list');
      if (list) {
        const line = (await entryData(source, list, 64 * 1024)).toString('utf8').split(/\r?\n/).find(Boolean);
        const id = line?.split('\t')[1]?.replace(/-R\d.*$/, '');
        if (id && GAME_VERSION.test(id)) return id;
      }
      return null;
    });
  } catch { return null; }
}
const versionInName = (name: string) => /(?:^|[-_.])(1\.\d+(?:\.\d+)?|[2-9]\d\.\d+(?:\.\d+)?)(?=[-_.]|\.jar$)/.exec(name)?.[1] ?? null;

async function countJars(dir: string): Promise<number> {
  return (await entriesOf(dir)).filter(e => e.isFile() && /\.jar$/i.test(e.name)).length;
}
async function newestVersionFolder(dir: string): Promise<string | null> {
  const names = (await entriesOf(dir)).filter(e => e.isDirectory()).map(e => e.name);
  if (!names.length) return null;
  const parts = (v: string) => v.split(/[^0-9]+/).filter(Boolean).map(Number);
  return names.sort((a, b) => { const x = parts(a), y = parts(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d; } return 0; }).at(-1)!;
}
/** NeoForge 20.4.x / 21.1.x run Minecraft 1.20.4 / 1.21.1; year-based releases (26.1.x.y) map to 26.1.x. */
function neoforgeGame(version: string): string | null {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(version);
  if (!match) return null;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  if (major >= 25) return match[3] && match[3] !== '0' ? `${major}.${minor}.${match[3]}` : `${major}.${minor}`;
  return minor === 0 ? `1.${major}` : `1.${major}.${minor}`;
}

/** What server `root` holds, or a plain-English error saying what is missing. Read-only. `from` words the error. */
export async function detectServer(root: string, from: 'zip' | 'folder' = 'zip'): Promise<DetectedServer> {
  const entries = await entriesOf(root);
  const fileNames = entries.filter(e => e.isFile()).map(e => e.name);
  const has = (name: string) => fileNames.some(f => f.toLowerCase() === name.toLowerCase());
  const jars = fileNames.filter(name => /\.jar$/i.test(name));
  const argsFile = process.platform === 'win32' ? 'win_args.txt' : 'unix_args.txt';
  const mods = await countJars(path.join(root, 'mods')), plugins = await countJars(path.join(root, 'plugins'));
  const vanillaJar = jars.find(name => /^server\.jar$/i.test(name)) ?? jars.find(name => /^minecraft_server[._].+\.jar$/i.test(name));
  const vanillaVersion = async () => {
    if (vanillaJar) { const v = await jarVersion(path.join(root, vanillaJar)) ?? versionInName(vanillaJar); if (v) return v; }
    for (const dir of [path.join(root, '.fabric', 'server'), path.join(root, 'versions'), path.join(root, 'libraries', 'net', 'minecraft', 'server')]) {
      for (const entry of await entriesOf(dir)) {
        const v = versionInName(entry.name) ?? (GAME_VERSION.test(entry.name) ? entry.name : null) ?? (/^(\d+\.\d+(?:\.\d+)?)-server\.jar$/.exec(entry.name)?.[1] ?? null);
        if (v) return v;
      }
    }
    for (const entry of await entriesOf(path.join(root, 'cache'))) { const v = /^mojang_(\d+\.\d+(?:\.\d+)?)\.jar$/i.exec(entry.name)?.[1]; if (v) return v; }
    return null;
  };

  // Forge / NeoForge 1.17+: the installer's argument files under libraries/.
  for (const [loader, base, game] of [
    ['neoforge', path.join(root, 'libraries', 'net', 'neoforged', 'neoforge'), neoforgeGame],
    ['neoforge', path.join(root, 'libraries', 'net', 'neoforged', 'forge'), (v: string) => v.split('-')[0] ?? null],
    ['forge', path.join(root, 'libraries', 'net', 'minecraftforge', 'forge'), (v: string) => v.split('-')[0] ?? null],
  ] as const) {
    const version = await newestVersionFolder(base);
    if (version && await isFile(path.join(base, version, argsFile))) {
      const relative = path.relative(root, path.join(base, version, argsFile)).split(path.sep).join('/');
      return { loader, gameVersion: game(version), args: [`@${relative}`, 'nogui'], mods };
    }
  }
  // Older Forge (1.16 and earlier): forge-<mc>-<forge>.jar runs directly.
  const legacyForge = jars.find(name => /^forge-\d+\.\d+(?:\.\d+)?-[\w.]+?(?:-universal)?\.jar$/i.test(name) && !/installer/i.test(name));
  if (legacyForge) return { loader: 'forge', gameVersion: versionInName(legacyForge) ?? await vanillaVersion(), args: ['-jar', legacyForge, 'nogui'], mods };

  const fabricSingle = jars.find(name => /^fabric-server-mc\..+\.jar$/i.test(name));
  if (fabricSingle) return { loader: 'fabric', gameVersion: /^fabric-server-mc\.([^-]+)-/i.exec(fabricSingle)?.[1] ?? await vanillaVersion(), args: ['-jar', fabricSingle, 'nogui'], mods };
  const fabric = jars.find(name => /^fabric-server-launch(?:er)?\.jar$/i.test(name));
  if (fabric) return { loader: 'fabric', gameVersion: await vanillaVersion(), args: ['-jar', fabric, 'nogui'], mods };
  const quilt = jars.find(name => /^quilt-server-launch(?:er)?\.jar$/i.test(name));
  if (quilt) return { loader: 'quilt', gameVersion: await vanillaVersion(), args: ['-jar', quilt, 'nogui'], mods };

  for (const loader of ['purpur', 'paper'] as const) {
    const jar = jars.find(name => new RegExp(`^${loader}(?:-.+)?\\.jar$`, 'i').test(name));
    if (jar) return { loader, gameVersion: await jarVersion(path.join(root, jar)) ?? versionInName(jar), args: ['-jar', jar, 'nogui'], mods: plugins };
  }
  const bukkitLike = jars.find(name => /^(?:spigot|craftbukkit|folia|pufferfish|leaves)(?:-.+)?\.jar$/i.test(name));
  if (bukkitLike) return { loader: 'paper', gameVersion: await jarVersion(path.join(root, bukkitLike)) ?? versionInName(bukkitLike), args: ['-jar', bukkitLike, 'nogui'], mods: plugins };

  if (vanillaJar) return { loader: 'vanilla', gameVersion: await vanillaVersion(), args: ['-jar', vanillaJar, 'nogui'], mods: 0 };

  // Not runnable: say what the zip (or folder) holds and what is missing.
  const it = from === 'zip' ? 'This .zip' : 'This folder';
  const world = has('level.dat') || (await Promise.all(entries.filter(e => e.isDirectory()).map(e => isFile(path.join(root, e.name, 'level.dat'))))).some(Boolean);
  const looksServer = has('server.properties') || has('eula.txt');
  if (looksServer) throw new Error(from === 'zip' ? 'No server .jar found. Zip the whole server folder, including its .jar files and libraries folder.' : 'No server .jar found. Choose the whole server folder, including its .jar files and libraries folder.');
  if (world) throw new Error(`${it} holds a world save, not a whole server folder.`);
  if (mods || jars.length || entries.some(e => e.isDirectory() && /^mods$/i.test(e.name))) throw new Error(`${it} holds only mods. Add them on a server’s Mods tab.`);
  throw new Error(`${it} doesn’t look like a Minecraft server folder.`);
}

export type ResolvedImportTarget =
  | { kind: 'zip'; path: string; filename: string; bytes: number }
  | { kind: 'folder'; path: string; filename: string };

/**
 * Turn one picked or dropped path into a `.zip` import or a server folder import.
 * If the user picked any file inside a server folder (e.g. `server.properties`, a `.jar`, or a file under `mods/` or
 * `world/`), walk up to five parent folders to locate the actual server root folder.
 */
export async function resolveImportTarget(pickedPath: string): Promise<ResolvedImportTarget> {
  const info = await lstat(pickedPath).catch(() => null);
  if (!info || info.isSymbolicLink()) throw new Error('Choose a server .zip, or any file inside a server folder.');
  if (info.isDirectory()) return { kind: 'folder', path: pickedPath, filename: path.basename(pickedPath) };
  if (!info.isFile()) throw new Error('Choose a server .zip, or any file inside a server folder.');
  if (/\.mrpack$/i.test(pickedPath)) throw new Error('For a .mrpack, use Install a modpack.');
  if (/\.zip$/i.test(pickedPath)) return { kind: 'zip', path: pickedPath, filename: path.basename(pickedPath), bytes: info.size };

  let cursor = path.dirname(pickedPath);
  const startDir = cursor;
  let markerFallback: string | null = null;
  for (let depth = 0; depth <= 5; depth++) {
    const ok = await detectServer(cursor, 'folder').then(() => true, () => false);
    if (ok) return { kind: 'folder', path: cursor, filename: path.basename(cursor) };
    if (!markerFallback) {
      const names = (await entriesOf(cursor)).filter(e => e.isFile()).map(e => e.name.toLowerCase());
      if (names.includes('server.properties') || names.includes('eula.txt')) markerFallback = cursor;
    }
    const parent = path.dirname(cursor);
    if (!parent || parent === cursor) break;
    cursor = parent;
  }
  const chosen = markerFallback ?? startDir;
  return { kind: 'folder', path: chosen, filename: path.basename(chosen) };
}
