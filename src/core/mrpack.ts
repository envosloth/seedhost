import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readZip, writeZip, type ZipEntry } from './zip.js';
import { validateRelativePath } from './paths.js';
import { CLIENT_PACK_DIR, isModName, listMods, modsDirectory } from './mods.js';
import { indexedMods, modTarget, readModIndex } from './mod-index.js';
import { isGameVersion, isPluginLoader, ModrinthClient, type ModLoader } from './modrinth.js';
import type { ServerLoader } from './server-setup.js';
import { minimumFabricLoader, readFabricModRequirements, readInstalledFabricLoader } from './fabric-loader.js';

/** Used only when nothing better is known (no readable loader, no mod naming a minimum). */
const FALLBACK_FABRIC_LOADER = '0.20.1';
/** The loader a client pack asks Modrinth App / Prism for: the one the server really runs, else what its mods need. */
async function clientPackFabricLoader(serverDir: string): Promise<string> {
  const installed = await readInstalledFabricLoader(serverDir).catch(() => null);
  if (installed?.version) return installed.version;
  return minimumFabricLoader(await readFabricModRequirements(serverDir).catch(() => [])) ?? FALLBACK_FABRIC_LOADER;
}

const ALLOWED_MRPACK_HOSTS = new Set([
  'cdn.modrinth.com',
  'github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
  'edge.forgecdn.net',
  'mediafilez.forgecdn.net',
]);
const MAX_PACK_FILES = 1000;
const MAX_PACK_TOTAL_BYTES = 2 * 1024 ** 3;
const MAX_SINGLE_FILE_BYTES = 256 * 1024 ** 2;
const DOWNLOAD_CONCURRENCY = 6;

export interface MrpackFileEntry {
  path: string;
  hashes: { sha512?: string; sha1?: string };
  env: { client: 'required' | 'optional' | 'unsupported'; server: 'required' | 'optional' | 'unsupported' };
  downloads: string[];
  fileSize: number;
}

export interface ParsedMrpack {
  name: string;
  versionId: string;
  summary: string;
  gameVersion: string;
  loader: ServerLoader;
  loaderVersion: string | null;
  files: MrpackFileEntry[];
  serverFileCount: number;
  clientOnlyFileCount: number;
  totalDownloadBytes: number;
  overrideEntries: Array<{ targetPath: string; data: Buffer }>;
}

export interface MrpackInspection {
  name: string;
  versionId: string;
  summary: string;
  gameVersion: string;
  loader: ServerLoader;
  loaderVersion: string | null;
  serverFileCount: number;
  clientOnlyFileCount: number;
  overrideCount: number;
  totalDownloadBytes: number;
}

function normalizeEnv(value: unknown): 'required' | 'optional' | 'unsupported' {
  return value === 'required' || value === 'optional' || value === 'unsupported' ? value : 'required';
}

function safePackRelativePath(raw: unknown): string {
  if (typeof raw !== 'string' || !raw || raw.length > 512 || raw.includes('\\') || raw.startsWith('/')) {
    throw new Error(`Unsafe modpack path: ${String(raw)}`);
  }
  return validateRelativePath(raw);
}

function isReservedControlFile(relativePath: string): boolean {
  const lower = relativePath.toLowerCase();
  return lower === 'eula.txt'
    || lower === 'seedhost-mods.json'
    || lower === 'seedhost-mod-install.json'
    || lower.startsWith('.seedhost-');
}

function detectLoaderFromDeps(deps: Record<string, unknown>): { loader: ServerLoader; loaderVersion: string | null } {
  if (typeof deps['fabric-loader'] === 'string' && deps['fabric-loader']) return { loader: 'fabric', loaderVersion: deps['fabric-loader'] };
  if (typeof deps['neoforge'] === 'string' && deps['neoforge']) return { loader: 'neoforge', loaderVersion: deps['neoforge'] };
  if (typeof deps['forge'] === 'string' && deps['forge']) return { loader: 'forge', loaderVersion: deps['forge'] };
  if (typeof deps['quilt-loader'] === 'string' && deps['quilt-loader']) return { loader: 'fabric', loaderVersion: deps['quilt-loader'] };
  return { loader: 'vanilla', loaderVersion: null };
}

export async function parseMrpackArchive(mrpackPath: string): Promise<ParsedMrpack> {
  if (typeof mrpackPath !== 'string' || !path.isAbsolute(mrpackPath) || !/\.mrpack$/i.test(mrpackPath)) {
    throw new Error('Choose an absolute .mrpack file');
  }
  const entries = await readZip(mrpackPath, { maxEntries: 4096, maxEntryBytes: 64 * 1024 * 1024, maxTotalBytes: 256 * 1024 * 1024 });
  const indexEntry = entries.find((e) => e.name === 'modrinth.index.json');
  if (!indexEntry) throw new Error('Invalid .mrpack archive: missing modrinth.index.json');
  let rawIndex: Record<string, unknown>;
  try { rawIndex = JSON.parse(indexEntry.data.toString('utf8')) as Record<string, unknown>; }
  catch { throw new Error('Invalid .mrpack archive: malformed modrinth.index.json'); }
  if (!rawIndex || typeof rawIndex !== 'object' || rawIndex.formatVersion !== 1 || rawIndex.game !== 'minecraft') {
    throw new Error('Unsupported .mrpack format (expected Modrinth Minecraft formatVersion 1)');
  }
  const deps = rawIndex.dependencies as Record<string, unknown> | undefined;
  if (!deps || typeof deps !== 'object' || !isGameVersion(deps.minecraft)) {
    throw new Error('Modpack is missing a valid Minecraft version in dependencies');
  }
  const gameVersion = deps.minecraft;
  const { loader, loaderVersion } = detectLoaderFromDeps(deps);
  const name = typeof rawIndex.name === 'string' && rawIndex.name.trim() ? rawIndex.name.trim().slice(0, 80) : path.basename(mrpackPath, path.extname(mrpackPath)).slice(0, 80);
  const versionId = typeof rawIndex.versionId === 'string' ? rawIndex.versionId.slice(0, 64) : '1.0.0';
  const summary = typeof rawIndex.summary === 'string' ? rawIndex.summary.slice(0, 300) : '';

  if (!Array.isArray(rawIndex.files) || rawIndex.files.length > MAX_PACK_FILES) {
    throw new Error(`Modpack file list is missing or exceeds ${MAX_PACK_FILES} files`);
  }
  const files: MrpackFileEntry[] = [];
  let totalDownloadBytes = 0;
  let serverFileCount = 0;
  let clientOnlyFileCount = 0;
  for (const item of rawIndex.files) {
    if (!item || typeof item !== 'object') throw new Error('Invalid file entry in modrinth.index.json');
    const row = item as Record<string, unknown>;
    const filePath = safePackRelativePath(row.path);
    const hashesObj = (row.hashes && typeof row.hashes === 'object' ? row.hashes : {}) as Record<string, unknown>;
    const sha512 = typeof hashesObj.sha512 === 'string' && /^[a-f0-9]{128}$/.test(hashesObj.sha512) ? hashesObj.sha512 : undefined;
    const sha1 = typeof hashesObj.sha1 === 'string' && /^[a-f0-9]{40}$/.test(hashesObj.sha1) ? hashesObj.sha1 : undefined;
    if (!sha512 && !sha1) throw new Error(`Modpack file ${filePath} is missing a verifiable SHA-512 or SHA-1 checksum`);
    const fileSize = Number(row.fileSize);
    if (!Number.isSafeInteger(fileSize) || fileSize < 1 || fileSize > MAX_SINGLE_FILE_BYTES) {
      throw new Error(`Modpack file ${filePath} has an unsupported file size`);
    }
    const downloads = Array.isArray(row.downloads) ? row.downloads.filter((u): u is string => typeof u === 'string' && u.length <= 2048) : [];
    if (!downloads.length) throw new Error(`Modpack file ${filePath} has no download URLs`);
    const envObj = (row.env && typeof row.env === 'object' ? row.env : {}) as Record<string, unknown>;
    const env = { client: normalizeEnv(envObj.client), server: normalizeEnv(envObj.server) };
    if (env.server !== 'unsupported') {
      serverFileCount++;
      totalDownloadBytes += fileSize;
    } else if (env.client !== 'unsupported') {
      clientOnlyFileCount++;
      totalDownloadBytes += fileSize;
    }
    if (totalDownloadBytes > MAX_PACK_TOTAL_BYTES) throw new Error('Modpack exceeds the 2 GiB total download safety cap');
    files.push({ path: filePath, hashes: { ...(sha512 ? { sha512 } : {}), ...(sha1 ? { sha1 } : {}) }, env, downloads, fileSize });
  }

  const overrideMap = new Map<string, Buffer>();
  for (const prefix of ['overrides/', 'server-overrides/'] as const) {
    for (const entry of entries) {
      if (!entry.name.startsWith(prefix)) continue;
      const rel = entry.name.slice(prefix.length);
      if (!rel) continue;
      const safeRel = safePackRelativePath(rel);
      if (isReservedControlFile(safeRel)) continue;
      overrideMap.set(safeRel, entry.data);
    }
  }
  const overrideEntries = [...overrideMap.entries()].map(([targetPath, data]) => ({ targetPath, data }));
  return { name, versionId, summary, gameVersion, loader, loaderVersion, files, serverFileCount, clientOnlyFileCount, totalDownloadBytes, overrideEntries };
}

export async function inspectMrpack(mrpackPath: string): Promise<MrpackInspection> {
  const parsed = await parseMrpackArchive(mrpackPath);
  return {
    name: parsed.name,
    versionId: parsed.versionId,
    summary: parsed.summary,
    gameVersion: parsed.gameVersion,
    loader: parsed.loader,
    loaderVersion: parsed.loaderVersion,
    serverFileCount: parsed.serverFileCount,
    clientOnlyFileCount: parsed.clientOnlyFileCount,
    overrideCount: parsed.overrideEntries.length,
    totalDownloadBytes: parsed.totalDownloadBytes,
  };
}

async function downloadVerifiedMrpackFile(entry: MrpackFileEntry, destination: string, allowedTestOrigin?: string): Promise<void> {
  let lastError: unknown = new Error(`No allowed download URL for ${entry.path}`);
  for (const rawUrl of entry.downloads) {
    let url: URL;
    try { url = new URL(rawUrl); } catch { continue; }
    const isTestLoopback = Boolean(allowedTestOrigin && url.origin === allowedTestOrigin);
    if (!isTestLoopback && (url.protocol !== 'https:' || url.username || url.password || !ALLOWED_MRPACK_HOSTS.has(url.hostname))) {
      continue;
    }
    try {
      let current = url;
      let response: Response | null = null;
      for (let hop = 0; hop < 5; hop++) {
        const candidate = await fetch(current.href, {
          headers: { 'user-agent': 'SeedHost/0.7.0 (github.com/seedhost/seedhost)' },
          redirect: 'manual',
          signal: AbortSignal.timeout(45_000),
        });
        if (candidate.status >= 300 && candidate.status < 400) {
          const location = candidate.headers.get('location');
          await candidate.body?.cancel().catch(() => undefined);
          if (!location) throw new Error(`Download redirect is missing its destination for ${entry.path}`);
          let next: URL;
          try { next = new URL(location, current); } catch { throw new Error(`Invalid download redirect for ${entry.path}`); }
          const loopbackNext = Boolean(allowedTestOrigin && next.origin === allowedTestOrigin);
          if (!loopbackNext && (next.protocol !== 'https:' || next.username || next.password || !ALLOWED_MRPACK_HOSTS.has(next.hostname))) {
            throw new Error(`Disallowed redirect host ${next.hostname} for ${entry.path}`);
          }
          current = next;
          continue;
        }
        if (!candidate.ok || !candidate.body) {
          await candidate.body?.cancel().catch(() => undefined);
          throw new Error(`HTTP ${candidate.status} for ${entry.path}`);
        }
        response = candidate;
        break;
      }
      if (!response || !response.body) throw new Error(`Too many redirects for ${entry.path}`);
      const finalUrl = current;
      const finalLoopback = Boolean(allowedTestOrigin && finalUrl.origin === allowedTestOrigin);
      if (!finalLoopback && (finalUrl.protocol !== 'https:' || finalUrl.username || finalUrl.password || !ALLOWED_MRPACK_HOSTS.has(finalUrl.hostname))) {
        await response.body.cancel();
        throw new Error(`Disallowed redirect host ${finalUrl.hostname} for ${entry.path}`);
      }
      await mkdir(path.dirname(destination), { recursive: true });
      const temp = `${destination}.${randomUUID()}.tmp`;
      const handle = await open(temp, 'wx', 0o644);
      const sha512 = entry.hashes.sha512 ? createHash('sha512') : null;
      const sha1 = entry.hashes.sha1 ? createHash('sha1') : null;
      let size = 0;
      try {
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          size += chunk.length;
          if (size > entry.fileSize || size > MAX_SINGLE_FILE_BYTES) throw new Error(`${entry.path} exceeded declared size`);
          sha512?.update(chunk);
          sha1?.update(chunk);
          let written = 0;
          while (written < chunk.length) {
            const { bytesWritten } = await handle.write(chunk, written, chunk.length - written);
            if (!bytesWritten) throw new Error('Write made no progress');
            written += bytesWritten;
          }
        }
        await handle.sync();
      } catch (err) {
        await handle.close();
        await rm(temp, { force: true });
        throw err;
      }
      await handle.close();
      if (size !== entry.fileSize
          || (sha512 && sha512.digest('hex') !== entry.hashes.sha512)
          || (sha1 && sha1.digest('hex') !== entry.hashes.sha1)) {
        await rm(temp, { force: true });
        throw new Error(`Checksum mismatch for ${entry.path}`);
      }
      const existing = await lstat(destination).catch(() => null);
      if (existing) await rm(destination, { force: true });
      await mkdir(path.dirname(destination), { recursive: true });
      const { rename } = await import('node:fs/promises');
      await rename(temp, destination);
      return;
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`Failed to download ${entry.path}: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

export async function populateServerDirFromMrpack(
  parsed: ParsedMrpack,
  serverDir: string,
  options: { testOrigin?: string } = {},
): Promise<{ serverFiles: number; clientMods: number; overridesApplied: number }> {
  const tasks: Array<{ entry: MrpackFileEntry; destination: string; kind: 'server' | 'client' }> = [];
  for (const entry of parsed.files) {
    if (isReservedControlFile(entry.path)) continue;
    if (entry.env.server !== 'unsupported') {
      tasks.push({ entry, destination: path.join(serverDir, ...entry.path.split('/')), kind: 'server' });
    } else if (entry.env.client !== 'unsupported' && entry.path.startsWith('mods/') && isModName(path.basename(entry.path))) {
      tasks.push({ entry, destination: path.join(serverDir, CLIENT_PACK_DIR, path.basename(entry.path)), kind: 'client' });
    }
  }

  let cursor = 0;
  const workers = Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, Math.max(1, tasks.length)) }, async () => {
    while (cursor < tasks.length) {
      const task = tasks[cursor++]!;
      await downloadVerifiedMrpackFile(task.entry, task.destination, options.testOrigin);
    }
  });
  await Promise.all(workers);

  let overridesApplied = 0;
  for (const override of parsed.overrideEntries) {
    const dest = path.join(serverDir, ...override.targetPath.split('/'));
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, override.data, { mode: 0o644 });
    overridesApplied++;
  }

  const serverFiles = tasks.filter((t) => t.kind === 'server').length;
  const clientMods = tasks.filter((t) => t.kind === 'client').length;
  return { serverFiles, clientMods, overridesApplied };
}

async function fileHashes(filePath: string): Promise<{ sha1: string; sha512: string; size: number }> {
  const st = await lstat(filePath);
  if (!st.isFile() || st.isSymbolicLink()) throw new Error(`Mod file is not an ordinary file: ${filePath}`);
  const handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  const sha1 = createHash('sha1');
  const sha512 = createHash('sha512');
  let size = 0;
  try {
    const buf = Buffer.alloc(64 * 1024);
    for (;;) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      const slice = buf.subarray(0, bytesRead);
      size += bytesRead;
      sha1.update(slice);
      sha512.update(slice);
    }
  } finally {
    await handle.close();
  }
  return { sha1: sha1.digest('hex'), sha512: sha512.digest('hex'), size };
}

/**
 * Export a Modrinth v1 `.mrpack` directly importable by Modrinth App / Prism Launcher.
 * Combines client-pack mods plus client-compatible server mods; Modrinth-verified jars with resolved CDN URLs
 * go into `modrinth.index.json` while custom/offline jars embed cleanly under `overrides/mods/`.
 */
export async function exportClientMrpack(
  serverDir: string,
  destination: string,
  options: { serverName: string; client?: ModrinthClient } = { serverName: 'SeedHost Pack' },
): Promise<{ mods: number; remoteMods: number; overrideMods: number; bytes: number }> {
  if (typeof destination !== 'string' || !path.isAbsolute(destination) || !/\.mrpack$/i.test(destination)) {
    throw new Error('Choose an absolute destination ending in .mrpack');
  }
  const server = path.resolve(serverDir), target = path.resolve(destination);
  const relative = path.relative(server, target);
  if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
    throw new Error('Save the .mrpack outside the server folder');
  }
  const index = await readModIndex(serverDir);
  const detected = await modTarget(serverDir, index);
  if (isPluginLoader(detected.loader)) {
    throw new Error('Paper/Purpur servers use server-side plugins; players do not need a client modpack');
  }
  const loader: ModLoader | null = detected.loader;
  const gameVersion = detected.gameVersion ?? '1.21.1';

  const clientEntries = await indexedMods(serverDir, 'client', index, undefined, loader);
  const serverEntries = await indexedMods(serverDir, 'server', index, undefined, loader);
  // Collect unique jars: client-pack entries take precedence over server entries of the same filename.
  const combined = new Map<string, { name: string; filePath: string; source?: { versionId: string; sha512: string } }>();
  for (const entry of serverEntries) {
    combined.set(entry.name.toLowerCase(), {
      name: entry.name,
      filePath: path.join(modsDirectory(serverDir, 'server', loader), entry.name),
      source: entry.source ? { versionId: entry.source.versionId, sha512: entry.source.sha512 } : undefined,
    });
  }
  for (const entry of clientEntries) {
    combined.set(entry.name.toLowerCase(), {
      name: entry.name,
      filePath: path.join(modsDirectory(serverDir, 'client', loader), entry.name),
      source: entry.source ? { versionId: entry.source.versionId, sha512: entry.source.sha512 } : undefined,
    });
  }
  if (!combined.size) {
    throw new Error('There are no client or server mods to export into a .mrpack');
  }

  const indexFiles: Array<{ path: string; hashes: { sha1: string; sha512: string }; env: { client: string; server: string }; downloads: string[]; fileSize: number }> = [];
  const zipEntries: ZipEntry[] = [];
  let remoteMods = 0;
  let overrideMods = 0;

  for (const mod of combined.values()) {
    const hashes = await fileHashes(mod.filePath);
    let remoteUrl: string | null = null;
    if (options.client && mod.source?.versionId) {
      try {
        const version = await options.client.version(mod.source.versionId);
        if (version.file.sha512 === hashes.sha512) remoteUrl = version.file.url;
      } catch { /* fall back to override */ }
    }
    if (remoteUrl) {
      indexFiles.push({
        path: `mods/${mod.name}`,
        hashes: { sha1: hashes.sha1, sha512: hashes.sha512 },
        env: { client: 'required', server: 'optional' },
        downloads: [remoteUrl],
        fileSize: hashes.size,
      });
      remoteMods++;
    } else {
      zipEntries.push({ name: `overrides/mods/${mod.name}`, file: mod.filePath });
      overrideMods++;
    }
  }

  const dependencies: Record<string, string> = { minecraft: gameVersion };
  if (loader === 'fabric') dependencies['fabric-loader'] = await clientPackFabricLoader(serverDir);
  else if (loader === 'quilt') dependencies['quilt-loader'] = '0.26.4';
  else if (loader === 'neoforge') dependencies['neoforge'] = gameVersion.startsWith('1.') ? `${gameVersion.slice(2)}.0` : `${gameVersion}.0`;
  else if (loader === 'forge') dependencies['forge'] = gameVersion;

  const mrpackIndex = {
    formatVersion: 1,
    game: 'minecraft',
    versionId: new Date().toISOString().slice(0, 10),
    name: `${options.serverName.slice(0, 64)} (Client Pack)`,
    summary: `Exported by Seed Hosting for ${options.serverName}. Import directly in Modrinth App or Prism Launcher.`,
    files: indexFiles,
    dependencies,
  };
  zipEntries.unshift({ name: 'modrinth.index.json', data: Buffer.from(JSON.stringify(mrpackIndex, null, 2)) });
  const { bytes } = await writeZip(target, zipEntries);
  return { mods: combined.size, remoteMods, overrideMods, bytes };
}
