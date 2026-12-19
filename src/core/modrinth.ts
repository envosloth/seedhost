import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { fetchWithRetry, streamDownloadToFile } from './download-stream.js';
import { isModName } from './mods.js';
import path from 'node:path';

const LINK_FALLBACK_CODES = new Set(['EPERM', 'ENOTSUP', 'EXDEV', 'EACCES']);
async function publishExclusive(from: string, to: string): Promise<void> {
  try {
    await link(from, to);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (!LINK_FALLBACK_CODES.has(code)) throw error;
    await copyFile(from, to, constants.COPYFILE_EXCL);
  }
}

export type ModLoader = 'fabric' | 'quilt' | 'forge' | 'neoforge' | 'paper' | 'purpur';
export type ModSide = 'server' | 'client';
// Modrinth v2 supports these upstream indexes, not global alphabetical sorting.
// https://docs.modrinth.com/api/operations/searchprojects/
export const MOD_SORTS = ['popularity', 'downloads', 'title-asc', 'title-desc', 'relevance', 'follows', 'newest', 'updated'] as const;
export type ModSort = typeof MOD_SORTS[number];
export function validateModSort(value: unknown): ModSort {
  if (typeof value !== 'string' || !(MOD_SORTS as readonly string[]).includes(value)) throw new Error('Invalid Modrinth sort');
  return value as ModSort;
}
export const MOD_LOADERS: readonly ModLoader[] = ['fabric', 'quilt', 'forge', 'neoforge', 'paper', 'purpur'];
export interface ModTarget { loader: ModLoader | null; gameVersion: string | null }

export const isModLoader = (value: unknown): value is ModLoader => typeof value === 'string' && (MOD_LOADERS as readonly string[]).includes(value);
export const isPluginLoader = (value: unknown): value is 'paper' | 'purpur' => value === 'paper' || value === 'purpur';
export function compatibleModrinthLoaders(loader: ModLoader): string[] {
  if (loader === 'quilt') return ['quilt', 'fabric'];
  if (loader === 'paper') return ['paper', 'spigot', 'bukkit'];
  if (loader === 'purpur') return ['purpur', 'paper', 'spigot', 'bukkit'];
  return [loader];
}
export const isGameVersion = (value: unknown): value is string => typeof value === 'string' && value.length <= 32 && /^\d+(?:\.\d+){1,2}(?:-[0-9A-Za-z.]+){0,3}$/.test(value);
/** Modrinth project ids are base62; slugs are short url-safe names. Both are accepted as a project key. */
export const isProjectKey = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{2,64}$/.test(value);

/**
 * Where a project belongs, from Modrinth's side metadata. "Optional" on both sides (common for libraries and
 * performance mods) defaults to the server; a dependency additionally inherits its parent's placement.
 */
export function placementFor(clientSide: string, serverSide: string): ModSide[] {
  const server = serverSide === 'required' || serverSide === 'optional';
  const client = clientSide === 'required';
  if (serverSide === 'unsupported') return ['client'];
  if (clientSide === 'unsupported') return ['server'];
  if (!['required', 'optional', 'unsupported'].includes(serverSide) || !['required', 'optional', 'unsupported'].includes(clientSide)) return ['server', 'client'];
  return server && client ? ['server', 'client'] : ['server'];
}

async function names(directory: string): Promise<string[]> {
  try { return (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name); }
  catch { return []; }
}
async function exists(file: string): Promise<boolean> {
  try { await lstat(file); return true; } catch { return false; }
}
const newest = (versions: string[]) => versions.filter(isGameVersion)
  .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0] ?? null;

/** NeoForge numbers releases after the Minecraft version: 21.1.x is 1.21.1, 21.0.x is 1.21, 26.x.y.z is 26.x (or 26.x.y when y > 0). */
function neoforgeGameVersion(version: string): string | null {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(version);
  if (!match) return null;
  const major = Number(match[1]), minor = Number(match[2]);
  if (major >= 26) return match[3] && match[3] !== '0' ? `${major}.${minor}.${match[3]}` : `${major}.${minor}`;
  if (major < 20) return null;
  return minor === 0 ? `1.${major}` : `1.${major}.${minor}`;
}

/** Best-effort detection of the mod loader and Minecraft version from a server folder's launcher layout. */
export async function detectModTarget(serverDir: string): Promise<ModTarget> {
  const libraries = path.join(serverDir, 'libraries');
  const neoforgeDirs = await names(path.join(libraries, 'net', 'neoforged', 'neoforge'));
  if (neoforgeDirs.length) {
    const parsed = neoforgeDirs
      .filter((v) => neoforgeGameVersion(v) !== null)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    const neoforge = parsed[0] ?? neoforgeDirs[0]!;
    return { loader: 'neoforge', gameVersion: neoforgeGameVersion(neoforge) };
  }
  const forge = (await names(path.join(libraries, 'net', 'minecraftforge', 'forge'))).map((v) => v.split('-')[0]!);
  if (forge.length) return { loader: 'forge', gameVersion: newest(forge) };
  const cacheJars = await readdir(path.join(serverDir, 'cache')).catch(() => [] as string[]);
  const cacheVersions = cacheJars.map((f) => /^mojang_([0-9]+\.[0-9]+(?:\.[0-9]+)?)\.jar$/i.exec(f)?.[1]).filter((v): v is string => Boolean(v));
  const vanilla = newest([
    ...await names(path.join(serverDir, '.fabric', 'server')),
    ...await names(path.join(serverDir, 'versions')),
    ...await names(path.join(libraries, 'net', 'minecraft', 'server')),
    ...cacheVersions,
  ]);
  if (await exists(path.join(serverDir, 'purpur-server.jar')) || await exists(path.join(serverDir, 'purpur.yml'))) {
    return { loader: 'purpur', gameVersion: vanilla };
  }
  if (await exists(path.join(serverDir, 'paper-server.jar')) || await exists(path.join(serverDir, 'config', 'paper-global.yml')) || await exists(path.join(serverDir, 'paper.yml')) || await exists(path.join(serverDir, '.paper-remapped'))) {
    return { loader: 'paper', gameVersion: vanilla };
  }
  if (await exists(path.join(serverDir, 'quilt-server-launcher.properties')) || await exists(path.join(serverDir, '.quilt'))) {
    return { loader: 'quilt', gameVersion: vanilla };
  }
  if (await exists(path.join(serverDir, '.fabric')) || await exists(path.join(serverDir, 'fabric-server-launcher.properties')) ||
      await exists(path.join(serverDir, 'fabric-server-launch.jar'))) {
    return { loader: 'fabric', gameVersion: vanilla };
  }
  return { loader: null, gameVersion: null };
}

/** How a project says it runs on each side, as published on Modrinth ('unknown' when absent or unrecognised). */
export type ModSideSupport = 'required' | 'optional' | 'unsupported' | 'unknown';
export interface ModSearchHit {
  projectId: string; slug: string; title: string; author: string; description: string; downloads: number;
  iconUrl: string | null; placement: ModSide[];
  /** Sides the project can run on at all, and the raw support values the page uses to explain refused choices. */
  sides?: ModSide[]; clientSide?: ModSideSupport; serverSide?: ModSideSupport;
}
/** Modrinth categories offered as browser filters (a fixed list; nothing free-form reaches the search facets). */
export const MOD_CATEGORIES = ['optimization', 'adventure', 'magic', 'technology', 'storage', 'utility', 'decoration', 'worldgen', 'mobs', 'food', 'equipment', 'transportation', 'game-mechanics', 'economy', 'management', 'library'] as const;
export type ModCategory = typeof MOD_CATEGORIES[number];
/** "Works on": mods that run on the server, mods only for players' games, or mods both sides need. */
export const MOD_ENVIRONMENTS = ['server', 'client', 'both'] as const;
export type ModEnvironment = typeof MOD_ENVIRONMENTS[number];
export interface ModSearchFilters { category?: ModCategory; environment?: ModEnvironment }
export function validateModCategory(value: unknown): ModCategory {
  if (typeof value !== 'string' || !(MOD_CATEGORIES as readonly string[]).includes(value)) throw new Error('Invalid mod category');
  return value as ModCategory;
}
export function validateModEnvironment(value: unknown): ModEnvironment {
  if (typeof value !== 'string' || !(MOD_ENVIRONMENTS as readonly string[]).includes(value)) throw new Error('Invalid "works on" (environment) filter');
  return value as ModEnvironment;
}
const sideSupport = (value: unknown): ModSideSupport => value === 'required' || value === 'optional' || value === 'unsupported' ? value : 'unknown';
/** Sides a project can run on; unknown support is not refused here (the installer checks the project itself). */
export function supportedSidesFor(clientSide: ModSideSupport, serverSide: ModSideSupport): ModSide[] {
  const sides: ModSide[] = [];
  if (serverSide !== 'unsupported') sides.push('server');
  if (clientSide !== 'unsupported') sides.push('client');
  return sides.length ? sides : ['server', 'client'];
}
export interface ModVersionFile { url: string; filename: string; size: number; sha512: string }
export interface ModDependency { projectId: string | null; versionId: string | null }
export interface ModVersion { id: string; projectId: string; versionNumber: string; file: ModVersionFile; loaders: string[]; gameVersions: string[]; requiredProjects: ModDependency[]; incompatibleProjects: ModDependency[] }
export interface ModProject { id: string; slug: string; title: string; placement: ModSide[]; supportedSides: ModSide[] }

export function assertModTarget(target: ModTarget): asserts target is { loader: ModLoader; gameVersion: string } {
  if (!isModLoader(target.loader) || !isGameVersion(target.gameVersion)) throw new Error('Set the mod loader and Minecraft version before browsing mods');
}
export function versionCompatible(version: ModVersion, target: { loader: ModLoader; gameVersion: string }): boolean {
  const allowed = compatibleModrinthLoaders(target.loader);
  return version.gameVersions.includes(target.gameVersion) && version.loaders.some((loader) => allowed.includes(loader));
}

const MAX_DOWNLOAD_BYTES = 512 * 1024 ** 2;
const MAX_JSON_BYTES = 8 * 1024 ** 2;
const ICON_HOSTS = new Set(['cdn.modrinth.com']);
const str = (value: unknown, max: number) => typeof value === 'string' ? value.slice(0, max) : '';
const isSha512 = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{128}$/.test(value);

/** release 0, beta 1, alpha (or anything unknown) 2: lower is more stable. */
const channelRank = (type: unknown) => type === 'release' ? 0 : type === 'beta' ? 1 : 2;
const publishedTimestamp = (v: Record<string, unknown>) => {
  const parsed = Date.parse(str(v.date_published, 40));
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * The one "what should this mod update to" rule, for raw Modrinth versions. Only versions for this loader and
 * Minecraft version with a file, on the installed version's channel or a more stable one (a release install is offered
 * releases only; a beta install betas and releases; an alpha install anything), published after the installed one.
 * The newest of those wins; null means up to date.
 */
export function chooseModUpdate(versions: Array<Record<string, unknown>>, installed: Record<string, unknown>, target: { loader: ModLoader; gameVersion: string }): Record<string, unknown> | null {
  const loaders = compatibleModrinthLoaders(target.loader);
  const time = (v: Record<string, unknown>) => Date.parse(str(v.date_published, 40));
  const since = time(installed);
  if (!Number.isFinite(since)) return null;
  const rank = channelRank(installed.version_type);
  return versions
    .filter((v) => v && v.id !== installed.id && Array.isArray(v.files) && v.files.length && Array.isArray(v.game_versions) && v.game_versions.includes(target.gameVersion)
      && Array.isArray(v.loaders) && v.loaders.some((loader) => typeof loader === 'string' && loaders.includes(loader))
      && channelRank(v.version_type) <= rank && time(v) > since)
    .sort((a, b) => time(b) - time(a))[0] ?? null;
}

/**
 * Minimal Modrinth v2 client. Only HTTPS to api.modrinth.com and downloads from Modrinth's CDN are allowed by
 * default; every downloaded file is checked against the SHA-512 published in its version metadata.
 */
export class ModrinthClient {
  private readonly apiBase: string;
  private readonly downloadHosts: Set<string>;
  private readonly userAgent: string;
  private readonly timeoutMs: number;

  constructor({ apiBase = 'https://api.modrinth.com/v2', downloadHosts = ['cdn.modrinth.com'], userAgent = 'seedhost/seedhost/0.5.0 (github.com/seedhost/seedhost)', timeoutMs = 20000 } = {}) {
    const api = new URL(apiBase);
    const local = api.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(api.hostname);
    if (api.username || api.password || api.search || api.hash || api.pathname.replace(/\/$/, '') !== '/v2' ||
        !(local || api.origin === 'https://api.modrinth.com')) throw new Error('Invalid Modrinth API endpoint');
    if (downloadHosts.some((host) => host !== 'cdn.modrinth.com' && !(local && host === api.host))) throw new Error('Only Modrinth CDN or the injected loopback fixture is trusted');
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new Error('Invalid Modrinth timeout');
    this.apiBase = apiBase.replace(/\/$/, '');
    this.downloadHosts = new Set(downloadHosts);
    this.userAgent = userAgent;
    this.timeoutMs = timeoutMs;
  }

  private async request(url: string, body?: unknown): Promise<Response> {
    let response: Response;
    try {
      response = await fetchWithRetry(url, body === undefined
        ? { headers: { 'user-agent': this.userAgent, accept: 'application/json' }, redirect: 'error', timeoutMs: this.timeoutMs, retries: 2 }
        : { method: 'POST', body: JSON.stringify(body), headers: { 'user-agent': this.userAgent, accept: 'application/json', 'content-type': 'application/json' }, redirect: 'error', timeoutMs: this.timeoutMs, retries: 2 });
    } catch (error) {
      throw new Error(`Modrinth is unreachable (${(error as Error).message}). Check your internet connection.`, { cause: error });
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429) throw Object.assign(new Error('Modrinth rate limit reached. Wait a minute and try again.'), { status: 429 });
      if (response.status === 404) throw Object.assign(new Error('Mod not found on Modrinth (404)'), { code: 'ENOENT', status: 404 });
      throw Object.assign(new Error(`Modrinth returned HTTP ${response.status}`), { status: response.status });
    }
    return response;
  }

  private async json(pathAndQuery: string, body?: unknown): Promise<unknown> {
    const response = await this.request(this.apiBase + pathAndQuery, body);
    if (!response.body) throw new Error('Modrinth returned no JSON');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > MAX_JSON_BYTES) throw new Error('Modrinth response is unexpectedly large');
      chunks.push(Buffer.from(chunk));
    }
    const text = Buffer.concat(chunks).toString('utf8');
    try { return JSON.parse(text); } catch { throw new Error('Modrinth returned invalid JSON'); }
  }

  private static facets(target: Required<{ loader: ModLoader; gameVersion: string }>): string[][] {
    // Quilt runs Fabric mods; Paper/Purpur run server plugins (paper/spigot/bukkit).
    const loaders = compatibleModrinthLoaders(target.loader).map((loader) => `categories:${loader}`);
    const projectType = isPluginLoader(target.loader) ? 'project_type:plugin' : 'project_type:mod';
    return [loaders, [`versions:${target.gameVersion}`], [projectType]];
  }

  async search(query: string, offset: number, target: { loader: ModLoader; gameVersion: string }, limit = 20, sort: ModSort = query ? 'relevance' : 'downloads', filters: ModSearchFilters = {}): Promise<{ hits: ModSearchHit[]; total: number; sort: ModSort; sortScope: 'page' | 'catalogue' }> {
    assertModTarget(target);
    sort = validateModSort(sort);
    const facets = ModrinthClient.facets(target);
    if (filters.category !== undefined) facets.push([`categories:${validateModCategory(filters.category)}`]);
    if (filters.environment !== undefined) {
      const environment = validateModEnvironment(filters.environment);
      // Plugins only ever run on the server, so "works on" never narrows a plugin search.
      if (!isPluginLoader(target.loader)) {
        if (environment === 'server') facets.push(['server_side:required', 'server_side:optional']);
        else if (environment === 'client') facets.push(['server_side:unsupported'], ['client_side:required', 'client_side:optional']);
        else facets.push(['server_side:required'], ['client_side:required']);
      }
    }
    if (typeof query !== 'string' || query.length > 200 || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid mod query or offset');
    const index = sort === 'popularity' ? 'follows' : sort.startsWith('title-') ? 'downloads' : sort;
    const params = new URLSearchParams({ query, offset: String(offset), limit: String(limit), index,
      facets: JSON.stringify(facets) });
    const value = await this.json(`/search?${params}`) as { hits?: unknown[]; total_hits?: unknown };
    if (!value || !Array.isArray(value.hits)) throw new Error('Modrinth returned an unexpected search response');
    const hits: ModSearchHit[] = [];
    for (const raw of value.hits) {
      if (!raw || typeof raw !== 'object') continue;
      const hit = raw as Record<string, unknown>;
      if (!isProjectKey(hit.project_id) || !isProjectKey(hit.slug)) continue;
      let iconUrl: string | null = null;
      try {
        const icon = new URL(String(hit.icon_url));
        if (icon.protocol === 'https:' && !icon.username && !icon.password && ICON_HOSTS.has(icon.host)) iconUrl = icon.href;
      } catch { /* no icon */ }
      const clientSide = sideSupport(hit.client_side), serverSide = sideSupport(hit.server_side);
      hits.push({ projectId: hit.project_id, slug: hit.slug, title: str(hit.title, 120) || hit.slug, author: str(hit.author, 80),
        description: str(hit.description, 300), downloads: Number.isSafeInteger(hit.downloads) ? hit.downloads as number : 0, iconUrl,
        placement: placementFor(str(hit.client_side, 20), str(hit.server_side, 20)), sides: supportedSidesFor(clientSide, serverSide), clientSide, serverSide });
    }
    if (sort === 'title-asc' || sort === 'title-desc') {
      const compare = new Intl.Collator('en', { sensitivity: 'base', numeric: true }).compare;
      hits.sort((a, b) => (sort === 'title-desc' ? -1 : 1) * (compare(a.title, b.title) || a.projectId.localeCompare(b.projectId, 'en')));
    }
    return { hits, total: Number.isSafeInteger(value.total_hits) ? value.total_hits as number : hits.length, sort, sortScope: sort.startsWith('title-') ? 'page' : 'catalogue' };
  }

  async project(key: string, expectedType: 'mod' | 'plugin' = 'mod'): Promise<ModProject> {
    if (!isProjectKey(key)) throw new Error('Invalid Modrinth project id');
    const value = await this.json(`/project/${encodeURIComponent(key)}`) as Record<string, unknown>;
    if (!isProjectKey(value?.id) || !isProjectKey(value.slug)) throw new Error('Modrinth returned an unexpected project');
    if (value.project_type !== undefined && value.project_type !== expectedType && !(expectedType === 'plugin' && value.project_type === 'mod')) {
      throw new Error(`${str(value.title, 80)} is not a ${expectedType}`);
    }
    if (expectedType === 'plugin') {
      return { id: value.id, slug: value.slug, title: str(value.title, 120) || value.slug, placement: ['server'], supportedSides: ['server'] };
    }
    const supportedSides: ModSide[] = [];
    if (value.server_side !== 'unsupported') supportedSides.push('server');
    if (value.client_side !== 'unsupported') supportedSides.push('client');
    if (!supportedSides.length) throw new Error('Mod supports neither server nor client');
    return { id: value.id, slug: value.slug, title: str(value.title, 120) || value.slug, placement: placementFor(str(value.client_side, 20), str(value.server_side, 20)), supportedSides };
  }

  /** Newest compatible version, preferring releases over betas and alphas. */
  async compatibleVersion(key: string, target: { loader: ModLoader; gameVersion: string }, title = key): Promise<ModVersion> {
    assertModTarget(target);
    if (!isProjectKey(key)) throw new Error('Invalid Modrinth project id');
    const loaders = compatibleModrinthLoaders(target.loader);
    const params = new URLSearchParams({ loaders: JSON.stringify(loaders), game_versions: JSON.stringify([target.gameVersion]) });
    const versions = await this.json(`/project/${encodeURIComponent(key)}/version?${params}`);
    if (!Array.isArray(versions)) throw new Error('Modrinth returned an unexpected version list');
    const rank = (type: unknown) => type === 'release' ? 0 : type === 'beta' ? 1 : 2;
    const chosen = versions.map((v) => v as Record<string, unknown>)
      .filter((v) => v && Array.isArray(v.files) && v.files.length && Array.isArray(v.game_versions) && v.game_versions.includes(target.gameVersion) && Array.isArray(v.loaders) && v.loaders.some((loader) => typeof loader === 'string' && loaders.includes(loader)))
      .sort((a, b) => rank(a.version_type) - rank(b.version_type) || publishedTimestamp(b) - publishedTimestamp(a))[0];
    if (!chosen) throw new Error(`${title} has no version for ${target.loader} ${target.gameVersion}`);
    return parseVersion(chosen);
  }

  /**
   * The version an installed mod should update to, or null: the one rule both the Update banner and the Update button
   * use (see chooseModUpdate). One request for the project's versions on this loader and Minecraft version; the
   * installed version is looked up by id only when it isn't among them.
   */
  async updateFor(projectId: string, installedVersionId: string, target: { loader: ModLoader; gameVersion: string }): Promise<ModVersion | null> {
    assertModTarget(target);
    if (!isProjectKey(projectId) || !isProjectKey(installedVersionId)) throw new Error('Invalid Modrinth project or version id');
    const params = new URLSearchParams({ loaders: JSON.stringify(compatibleModrinthLoaders(target.loader)), game_versions: JSON.stringify([target.gameVersion]) });
    const versions = await this.json(`/project/${encodeURIComponent(projectId)}/version?${params}`);
    if (!Array.isArray(versions)) throw new Error('Modrinth returned an unexpected version list');
    const list = versions.filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === 'object');
    let installed = list.find((v) => v.id === installedVersionId);
    if (!installed) {
      const value = await this.json(`/version/${encodeURIComponent(installedVersionId)}`) as Record<string, unknown>;
      if (!value || value.id !== installedVersionId || value.project_id !== projectId) throw new Error('Modrinth returned an unexpected version');
      installed = value;
    }
    const chosen = chooseModUpdate(list, installed, target);
    if (!chosen) return null;
    const version = parseVersion(chosen);
    if (version.projectId !== projectId) throw new Error('Modrinth version identity mismatch');
    return version;
  }

  /** Identify files by SHA-512: which Modrinth version (and project) each installed jar is. Unknown hashes are absent. */
  async versionsFromHashes(hashes: string[]): Promise<Record<string, { id: string; projectId: string; versionNumber: string }>> {
    const wanted = [...new Set(hashes)].filter(isSha512);
    if (!wanted.length) return {};
    const out: Record<string, { id: string; projectId: string; versionNumber: string }> = {};
    for (let i = 0; i < wanted.length; i += 100) {
      const chunk = wanted.slice(i, i + 100);
      const value = await this.json('/version_files', { hashes: chunk, algorithm: 'sha512' }) as Record<string, Record<string, unknown>>;
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Modrinth returned an unexpected hash lookup');
      for (const hash of chunk) {
        const version = value[hash];
        if (version && isProjectKey(version.id) && isProjectKey(version.project_id)) out[hash] = { id: version.id, projectId: version.project_id, versionNumber: str(version.version_number, 64) };
      }
    }
    return out;
  }

  /** Newest version for each installed file that matches the server's loader and Minecraft version. */
  async latestFromHashes(hashes: string[], target: { loader: ModLoader; gameVersion: string }): Promise<Record<string, { id: string; versionNumber: string }>> {
    const wanted = [...new Set(hashes)].filter(isSha512);
    if (!wanted.length || !isModLoader(target.loader) || !isGameVersion(target.gameVersion)) return {};
    const loaders = compatibleModrinthLoaders(target.loader);
    const out: Record<string, { id: string; versionNumber: string }> = {};
    for (let i = 0; i < wanted.length; i += 100) {
      const chunk = wanted.slice(i, i + 100);
      const value = await this.json('/version_files/update', { hashes: chunk, algorithm: 'sha512', loaders, game_versions: [target.gameVersion] }) as Record<string, Record<string, unknown>>;
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Modrinth returned an unexpected update lookup');
      for (const hash of chunk) {
        const version = value[hash];
        if (version && isProjectKey(version.id)) out[hash] = { id: version.id, versionNumber: str(version.version_number, 64) };
      }
    }
    return out;
  }

  /** Display metadata for installed mods: title, summary and Modrinth-hosted icon only. */
  async projects(ids: string[]): Promise<Array<{ id: string; slug: string; title: string; description: string; iconUrl: string | null; downloads: number }>> {
    const wanted = [...new Set(ids)].filter(isProjectKey);
    const out: Array<{ id: string; slug: string; title: string; description: string; iconUrl: string | null; downloads: number }> = [];
    for (let i = 0; i < wanted.length; i += 100) {
      const chunk = wanted.slice(i, i + 100);
      const value = await this.json(`/projects?ids=${encodeURIComponent(JSON.stringify(chunk))}`);
      if (!Array.isArray(value)) throw new Error('Modrinth returned an unexpected project list');
      for (const project of value as Record<string, unknown>[]) {
        if (!project || !isProjectKey(project.id) || !isProjectKey(project.slug) || !chunk.includes(project.id)) continue;
        let iconUrl: string | null = null;
        try {
          const icon = new URL(String(project.icon_url));
          if (icon.protocol === 'https:' && !icon.username && !icon.password && ICON_HOSTS.has(icon.host)) iconUrl = icon.href;
        } catch { /* no icon */ }
        out.push({ id: project.id, slug: project.slug, title: str(project.title, 120) || project.slug, description: str(project.description, 300),
          iconUrl, downloads: Number.isSafeInteger(project.downloads) ? project.downloads as number : 0 });
      }
    }
    return out;
  }

  async version(id: string): Promise<ModVersion> {
    if (!isProjectKey(id)) throw new Error('Invalid Modrinth version id');
    return parseVersion(await this.json(`/version/${encodeURIComponent(id)}`) as Record<string, unknown>);
  }

  /** Search Modrinth modpacks (project_type:modpack). */
  async searchModpacks(query: string, offset: number, options: { gameVersion?: string; loader?: ModLoader; limit?: number; sort?: ModSort } = {}): Promise<{ hits: Array<ModSearchHit & { gameVersions: string[]; loaders: string[] }>; total: number; sort: ModSort }> {
    const limit = options.limit ?? 20;
    const sort = validateModSort(options.sort ?? (query ? 'relevance' : 'downloads'));
    if (typeof query !== 'string' || query.length > 200 || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('Invalid modpack query or offset');
    }
    const facets: string[][] = [['project_type:modpack']];
    if (options.gameVersion) {
      if (!isGameVersion(options.gameVersion)) throw new Error('Invalid Minecraft version filter');
      facets.push([`versions:${options.gameVersion}`]);
    }
    if (options.loader) {
      if (!isModLoader(options.loader)) throw new Error('Invalid loader filter');
      facets.push([`categories:${options.loader}`]);
    }
    const index = sort === 'popularity' ? 'follows' : sort.startsWith('title-') ? 'downloads' : sort;
    const params = new URLSearchParams({ query, offset: String(offset), limit: String(limit), index, facets: JSON.stringify(facets) });
    const value = await this.json(`/search?${params}`) as { hits?: unknown[]; total_hits?: unknown };
    if (!value || !Array.isArray(value.hits)) throw new Error('Modrinth returned an unexpected modpack search response');
    const hits: Array<ModSearchHit & { gameVersions: string[]; loaders: string[] }> = [];
    for (const raw of value.hits) {
      if (!raw || typeof raw !== 'object') continue;
      const hit = raw as Record<string, unknown>;
      if (!isProjectKey(hit.project_id) || !isProjectKey(hit.slug)) continue;
      if (hit.server_side === 'unsupported') continue;
      let iconUrl: string | null = null;
      try {
        const icon = new URL(String(hit.icon_url));
        if (icon.protocol === 'https:' && !icon.username && !icon.password && ICON_HOSTS.has(icon.host)) iconUrl = icon.href;
      } catch { /* no icon */ }
      const categories = Array.isArray(hit.categories) ? hit.categories.filter((c): c is string => typeof c === 'string') : [];
      const loaders = categories.filter((c) => ['fabric', 'neoforge', 'forge', 'quilt'].includes(c));
      const gameVersions = Array.isArray(hit.versions) ? hit.versions.filter(isGameVersion).slice(-8) : [];
      hits.push({
        projectId: hit.project_id, slug: hit.slug, title: str(hit.title, 120) || hit.slug, author: str(hit.author, 80),
        description: str(hit.description, 300), downloads: Number.isSafeInteger(hit.downloads) ? hit.downloads as number : 0,
        iconUrl, placement: ['server', 'client'], gameVersions, loaders,
      });
    }
    return { hits, total: Number.isSafeInteger(value.total_hits) ? value.total_hits as number : hits.length, sort };
  }

  /** Fetch the newest .mrpack version metadata for a Modrinth modpack project. */
  async latestModpackVersion(projectId: string, gameVersion?: string): Promise<{ id: string; projectId: string; versionNumber: string; gameVersions: string[]; loaders: string[]; file: ModVersionFile }> {
    if (!isProjectKey(projectId)) throw new Error('Invalid Modrinth modpack id');
    if (gameVersion !== undefined && !isGameVersion(gameVersion)) throw new Error('Invalid Minecraft version');
    const query = gameVersion ? `?game_versions=${encodeURIComponent(JSON.stringify([gameVersion]))}` : '';
    const versions = await this.json(`/project/${encodeURIComponent(projectId)}/version${query}`);
    if (!Array.isArray(versions)) throw new Error('Modrinth returned an unexpected modpack version list');
    const rank = (type: unknown) => type === 'release' ? 0 : type === 'beta' ? 1 : 2;
    const chosen = versions.map((v) => v as Record<string, unknown>)
      .filter((v) => v && Array.isArray(v.files) && v.files.some((f) => f && typeof f === 'object' && /\.mrpack$/i.test(String((f as Record<string, unknown>).filename))))
      .sort((a, b) => rank(a.version_type) - rank(b.version_type) || publishedTimestamp(b) - publishedTimestamp(a))[0];
    if (!chosen) throw new Error('No verifiable .mrpack file is available for this modpack');
    const files = (chosen.files as Record<string, unknown>[]).filter((f) => /\.mrpack$/i.test(String(f.filename)));
    const raw = files.find((f) => f.primary === true) ?? files[0]!;
    const hashes = raw.hashes as Record<string, unknown> | undefined;
    const filename = String(raw.filename);
    if (!/^[A-Za-z0-9._+-]{1,180}\.mrpack$/i.test(filename) || filename.includes('..') || typeof raw.url !== 'string' || !isSha512(hashes?.sha512) || !Number.isSafeInteger(raw.size) || (raw.size as number) < 22 || (raw.size as number) > MAX_DOWNLOAD_BYTES) {
      throw new Error('Modrinth returned a modpack without a verifiable .mrpack file');
    }
    return {
      id: String(chosen.id), projectId: String(chosen.project_id), versionNumber: str(chosen.version_number, 64),
      gameVersions: Array.isArray(chosen.game_versions) ? chosen.game_versions.filter((v): v is string => typeof v === 'string') : [],
      loaders: Array.isArray(chosen.loaders) ? chosen.loaders.filter((v): v is string => typeof v === 'string') : [],
      file: { url: raw.url, filename, size: raw.size as number, sha512: hashes!.sha512 },
    };
  }

  /** Download a verified .mrpack from Modrinth CDN into `directory`. */
  async downloadMrpack(file: ModVersionFile, directory: string): Promise<string> {
    if (!file || !/^[A-Za-z0-9._+-]{1,180}\.mrpack$/i.test(file.filename) || file.filename.includes('..')) throw new Error('Unsafe .mrpack filename');
    if (typeof file.url !== 'string' || file.url.length > 4096 || !isSha512(file.sha512) || !Number.isSafeInteger(file.size) || file.size < 22 || file.size > MAX_DOWNLOAD_BYTES) {
      throw new Error('Invalid .mrpack file metadata');
    }
    let url: URL;
    try { url = new URL(file.url); } catch { throw new Error('Invalid .mrpack download URL'); }
    if (url.username || url.password || !this.downloadHosts.has(url.host)) throw new Error(`${url.host} is not an allowed download host; only Modrinth's CDN is trusted`);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))) {
      throw new Error('Modpack downloads must use HTTPS');
    }
    await mkdir(directory, { recursive: true });
    const st = await lstat(directory);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('Download folder must be an ordinary directory');
    const temporary = path.join(directory, `${randomUUID()}.mrpack.download`);
    try {
      let result;
      try {
        result = await streamDownloadToFile(url, temporary, {
          maxBytes: Math.min(file.size, MAX_DOWNLOAD_BYTES),
          expectedSize: file.size,
          stallMs: 30_000,
          retries: 2,
          redirect: 'error',
          headers: { 'user-agent': this.userAgent },
          hashAlgorithms: ['sha512'],
          mode: 0o644,
          sync: true,
        });
      } catch (error) {
        const message = (error as Error).message ?? '';
        if (/exceeded allowed size|does not match expected metadata/i.test(message)) {
          throw new Error(`${file.filename} failed its SHA-512 integrity check and was discarded`, { cause: error });
        }
        throw error;
      }
      if (result.bytes !== file.size || result.hashes.sha512 !== file.sha512) {
        throw new Error(`${file.filename} failed its SHA-512 integrity check and was discarded`);
      }
      const verified = path.join(directory, file.filename);
      await publishExclusive(temporary, verified);
      return verified;
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  /** Download into `directory` under a temporary name, verify size and SHA-512, and return the verified path. */
  async download(file: ModVersionFile, directory: string): Promise<string> {
    validateVersionFile(file);
    let url: URL;
    try { url = new URL(file.url); } catch { throw new Error('Modrinth returned an invalid download URL'); }
    if (url.username || url.password || !this.downloadHosts.has(url.host)) throw new Error(`${url.host} is not an allowed download host; only Modrinth's CDN is trusted`);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))) {
      throw new Error('Mod downloads must use HTTPS');
    }
    if (file.size > MAX_DOWNLOAD_BYTES) throw new Error(`${file.filename} is larger than 512 MiB`);
    await mkdir(directory, { recursive: true });
    const stat = await lstat(directory);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Download folder must be an ordinary directory');
    const temporary = path.join(directory, `${randomUUID()}.download`);
    try {
      let result;
      try {
        result = await streamDownloadToFile(url, temporary, {
          maxBytes: Math.min(file.size, MAX_DOWNLOAD_BYTES),
          expectedSize: file.size,
          stallMs: 30_000,
          retries: 2,
          redirect: 'error',
          headers: { 'user-agent': this.userAgent },
          hashAlgorithms: ['sha512'],
          mode: 0o644,
          sync: true,
        });
      } catch (error) {
        const message = (error as Error).message ?? '';
        if (/exceeded allowed size|does not match expected metadata/i.test(message)) {
          throw new Error(`${file.filename} failed its integrity check (SHA-512 or size mismatch); it was discarded`, { cause: error });
        }
        throw error;
      }
      if (result.bytes !== file.size || result.hashes.sha512 !== file.sha512) {
        throw new Error(`${file.filename} failed its integrity check (SHA-512 or size mismatch); it was discarded`);
      }
      const verified = path.join(directory, file.filename);
      await publishExclusive(temporary, verified);
      return verified;
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }
}

function parseVersion(value: Record<string, unknown>): ModVersion {
  if (!isProjectKey(value?.id) || !isProjectKey(value.project_id) || !Array.isArray(value.files)) throw new Error('Modrinth returned an unexpected version');
  const files = value.files.filter((f) => f && typeof f === 'object').map((f) => f as Record<string, unknown>);
  const raw = files.find((f) => f.primary === true) ?? files[0]!;
  if (!raw) throw new Error('Modrinth returned a version without a verifiable file');
  const hashes = raw.hashes as Record<string, unknown> | undefined;
  const filename = raw.filename;
  if (typeof raw.url !== 'string' || !filename || !/^[a-f0-9]{128}$/.test(String(hashes?.sha512)) || !Number.isSafeInteger(raw.size)) {
    throw new Error('Modrinth returned a version without a verifiable file');
  }
  if (!Array.isArray(value.dependencies) || value.dependencies.length > 200 || value.dependencies.some((d) => !d || typeof d !== 'object')) throw new Error('Invalid or excessive mod dependency metadata');
  const dependencies = value.dependencies as Record<string, unknown>[];
  const parseDependency = (d: Record<string, unknown>): ModDependency => {
    if ((d.project_id != null && !isProjectKey(d.project_id)) || (d.version_id != null && !isProjectKey(d.version_id)) || (!d.project_id && !d.version_id)) throw new Error('Unresolvable required mod dependency or conflict');
    return { projectId: (d.project_id as string | null) ?? null, versionId: (d.version_id as string | null) ?? null };
  };
  return {
    id: value.id, projectId: value.project_id, versionNumber: str(value.version_number, 64),
    loaders: Array.isArray(value.loaders) ? value.loaders.filter((v): v is string => typeof v === 'string') : [],
    gameVersions: Array.isArray(value.game_versions) ? value.game_versions.filter((v): v is string => typeof v === 'string') : [],
    file: checkedFile({ url: raw.url, filename: filename as string, size: raw.size as number, sha512: String(hashes!.sha512) }),
    requiredProjects: dependencies.filter((d) => d.dependency_type === 'required').map(parseDependency),
    incompatibleProjects: dependencies.filter((d) => d.dependency_type === 'incompatible').map(parseDependency),
  };
}

function validateVersionFile(file: ModVersionFile): void {
  if (!file || !isModName(file.filename)) throw new Error('Modrinth returned an unsafe mod filename');
  if (typeof file.url !== 'string' || file.url.length > 4096 || !/^[a-f0-9]{128}$/.test(file.sha512) || !Number.isSafeInteger(file.size) || file.size < 4 || file.size > MAX_DOWNLOAD_BYTES) throw new Error('Modrinth returned a file without verifiable size or SHA-512');
}
function checkedFile(file: ModVersionFile): ModVersionFile { validateVersionFile(file); return file; }
