import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { copyFile, realpath, stat, lstat, mkdtemp, mkdir, writeFile, rm, rename, readFile, symlink, readdir } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { renameRetryingWindowsLock } from './atomic-fs.js';
import { RETRYABLE_HTTP_STATUS, createStallWatch, retryDelayMs, streamDownloadToFile } from './download-stream.js';
import { writeZip } from './zip.js';
import { validateLaunchProfile, type LaunchProfile } from './saved-state.js';
import { compareFabricVersions, isLoaderVersion as isFabricLoaderVersion } from './fabric-loader.js';
import { isGameVersion } from './modrinth.js';
import { compareGameVersions } from './server-upgrade.js';

const inFlightJavaRuntimes = new Map<string, Promise<JavaRuntime>>();

function parseNeoForgeVersion(raw: string): { gameVersion: string; unstable: boolean } | null {
  // 21.1.77 is Minecraft 1.21.1 and 20.4.x is 1.20.4; from 26.x NeoForge is the Minecraft version plus a build (26.4.0.16 is 26.4, 26.4.1.5 is 26.4.1).
  const m = /^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(?:-(beta|alpha)(?:[.-][0-9A-Za-z.]+)?)?$/.exec(raw);
  if (!m) return null;
  const [, major, minor, patch, build, unstable] = m;
  const gameVersion = build !== undefined
    ? `${major}.${minor}${patch === '0' ? '' : '.' + patch}`
    : Number(major) < 26
      ? `1.${major}${minor === '0' ? '' : '.' + minor}`
      : null;
  if (!gameVersion) return null;
  return { gameVersion, unstable: Boolean(unstable) };
}

export type ServerLoader = 'vanilla' | 'fabric' | 'paper' | 'purpur' | 'neoforge' | 'forge';
export const SUPPORTED_SERVER_LOADERS: readonly ServerLoader[] = ['vanilla', 'fabric', 'paper', 'purpur', 'neoforge', 'forge'];

export interface CreateServerInput {
  name: string;
  loader: ServerLoader;
  gameVersion: string;
  javaExecutable: string;
  memoryMiB: number;
  eulaAccepted: boolean;
}
export interface PreparedServer {
  sourceDir: string;
  /** Captured download-directory identities stay valid through adoption awaits. */
  assertSource: () => Promise<void>;
  profile: LaunchProfile;
  loader: ServerLoader;
  gameVersion: string;
}

export interface JavaRuntime { executable: string; major: number; version: string }

type JsonObject = Record<string, unknown>;
function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid official metadata object');
  return value as JsonObject;
}
const versionId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(value) && !value.includes('..');
const isHash = (value: unknown, length: number): value is string => typeof value === 'string' && new RegExp(`^[a-f0-9]{${length}}$`).test(value);
type Release = { id: string; url: string; sha1: string; test?: boolean };
export interface ServerSetupOptions {
  /** Unit tests only: explicit numeric loopback origin, never exposed via IPC or saved settings. */
  testOnly?: { origin: string; timeoutMs?: number; operationTimeoutMs?: number; maxMetadataBytes?: number; maxArtifactBytes?: number };
}
function validateJavaExecutable(executable: unknown): asserts executable is string {
  if (typeof executable !== 'string' || !path.isAbsolute(executable) || executable.length > 4096 || /[\0\r\n]/.test(executable) || /\.(?:cmd|bat)$/i.test(executable)) throw new Error('Choose an absolute native-selected Java executable, not a shell command');
}
function validateCreateInput(input: CreateServerInput): void {
  object(input);
  if (Object.keys(input).sort().join(',') !== 'eulaAccepted,gameVersion,javaExecutable,loader,memoryMiB,name' ||
      typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100 || /[\x00-\x1f\x7f<>:"/\\|?*]/.test(input.name) || /[ .]$/.test(input.name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(input.name) ||
      !versionId(input.gameVersion) || !(SUPPORTED_SERVER_LOADERS as readonly string[]).includes(input.loader) || !Number.isInteger(input.memoryMiB) || input.memoryMiB < 256 || input.memoryMiB > 1048576 || typeof input.eulaAccepted !== 'boolean') throw new Error('Invalid new-server input');
  // An empty Java choice means "automatic": Seed Hosting finds or installs a matching official runtime.
  if (input.javaExecutable !== '') validateJavaExecutable(input.javaExecutable);
}

/** Mojang's launcher platform key for the official Java runtime manifests (the same runtimes the Minecraft launcher installs). */
export function mojangRuntimePlatform(platform: string = process.platform, arch: string = process.arch): string {
  if (platform === 'win32') return arch === 'arm64' ? 'windows-arm64' : arch === 'ia32' ? 'windows-x86' : 'windows-x64';
  if (platform === 'darwin') return arch === 'arm64' ? 'mac-os-arm64' : 'mac-os';
  if (platform === 'linux') return arch === 'ia32' ? 'linux-i386' : arch === 'x64' ? 'linux' : '';
  return '';
}
const RUNTIME_LIST = '/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json';
const RUNTIME_MARKER = '.seedhost-runtime.json';
const MAX_RUNTIME_BYTES = 768 * 1024 ** 2;
const runtimeComponent = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value);
function runtimeJavaPath(platform: string): string {
  return platform.startsWith('windows') ? 'bin/java.exe' : platform.startsWith('mac') ? 'jre.bundle/Contents/Home/bin/java' : 'bin/java';
}
/** A manifest entry name must stay inside the runtime folder: relative, forward-slash, no `.`/`..` segments. */
function runtimeEntryPath(name: string): string {
  if (typeof name !== 'string' || !name || name.length > 512 || name.startsWith('/') || /[\0\\:]/.test(name) || name.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Unsafe Java runtime manifest entry');
  return name;
}
const UNOBFUSCATED_INTERMEDIARY = 'net.fabricmc:intermediary:0.0.0';
/** Requires exactly the mappings Fabric's loader metadata declares. Releases from Minecraft 26.1 on are
 * unobfuscated: Fabric declares the placeholder intermediary 0.0.0 and the server profile carries none.
 * Older releases declare (or, in older metadata, imply) `intermediary:<gameVersion>`, which must be present.
 * Anything else fails closed. */
export function checkFabricMappings(declared: unknown, names: ReadonlySet<string>, loaderVersion: string, gameVersion: string): void {
  if (!names.has(`net.fabricmc:fabric-loader:${loaderVersion}`)) throw new Error(`Fabric profile is missing its loader ${loaderVersion}`);
  const intermediaries = [...names].filter(name => name.startsWith('net.fabricmc:intermediary:'));
  if (declared === UNOBFUSCATED_INTERMEDIARY) {
    if (intermediaries.length) throw new Error('Fabric profile lists intermediary mappings for an unobfuscated release');
    return;
  }
  const expected = `net.fabricmc:intermediary:${gameVersion}`;
  if (declared !== undefined && declared !== expected) throw new Error('Fabric loader metadata declares unexpected intermediary mappings');
  if (intermediaries.length !== 1 || intermediaries[0] !== expected) throw new Error('Fabric profile is missing its intermediary mappings for this release');
}
export class ServerSetupClient {
  private readonly timeoutMs: number;
  private readonly operationTimeoutMs: number;
  private readonly maxMetadataBytes: number;
  private readonly maxArtifactBytes: number;
  private readonly testOrigin?: string;
  private readonly origin: string;
  constructor(options: ServerSetupOptions = {}) {
    if (!options || Object.keys(options).some(key => key !== 'testOnly')) throw new Error('Invalid server setup options');
    if (options.testOnly !== undefined) {
      if (!options.testOnly || Object.keys(options.testOnly).some(key => !['origin', 'timeoutMs', 'operationTimeoutMs', 'maxMetadataBytes', 'maxArtifactBytes'].includes(key))) throw new Error('Invalid test options');
      const url = new URL(options.testOnly.origin);
      if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || !url.port || url.origin !== options.testOnly.origin) throw new Error('Tests require an explicit numeric loopback origin');
      this.testOrigin = url.origin;
    }
    this.origin = this.testOrigin ?? 'https://piston-meta.mojang.com';
    const lowerBound = (value: number | undefined, maximum: number) => {
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 1 || value > maximum)) throw new Error('Invalid test limit options');
      return value ?? maximum;
    };
    this.timeoutMs = lowerBound(options.testOnly?.timeoutMs, 30000);
    this.operationTimeoutMs = lowerBound(options.testOnly?.operationTimeoutMs, 600000);
    this.maxMetadataBytes = lowerBound(options.testOnly?.maxMetadataBytes, 8 * 1024 ** 2);
    this.maxArtifactBytes = lowerBound(options.testOnly?.maxArtifactBytes, 256 * 1024 ** 2);
  }
  private allowed(raw: unknown, hosts: string[]): string {
    if (typeof raw !== 'string' || raw.length > 2048) throw new Error('URL is not allowed');
    const url = new URL(raw);
    if (url.username || url.password || url.hash || url.search || (this.testOrigin ? url.origin !== this.testOrigin : url.protocol !== 'https:' || url.port !== '' || !hosts.includes(url.hostname))) throw new Error('URL is not an allowed official HTTPS endpoint');
    return url.href;
  }
  private async bytes(raw: unknown, hosts: string[], maxBytes = this.maxMetadataBytes, operation?: AbortSignal): Promise<Buffer> {
    const url = this.allowed(raw, hosts);
    const retries = 2;
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (operation?.aborted) throw operation.reason ?? new Error('Official download aborted');
      const watch = createStallWatch(this.timeoutMs, operation);
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      let retryWaitMs: number | null = null;
      try {
        const response = await fetch(url, { redirect: 'manual', signal: watch.signal, headers: { 'user-agent': 'SeedHost/0.7.0 (github.com/seedhost/seedhost)' } });
        watch.progressed();
        if (!response.ok) {
          const status = response.status;
          const headers = response.headers;
          await response.body?.cancel().catch(() => undefined);
          if (attempt < retries && RETRYABLE_HTTP_STATUS.has(status)) {
            retryWaitMs = retryDelayMs(attempt, headers);
            lastError = new Error(`Official metadata request failed (HTTP ${status})`);
            continue;
          }
          throw new Error('Official metadata request failed (redirects are refused)');
        }
        const length = response.headers.get('content-length');
        if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) { await response.body?.cancel(); throw new Error('Official response is too large'); }
        if (!response.body) throw new Error('Empty official response');
        reader = response.body.getReader();
        const chunks: Buffer[] = []; let total = 0;
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          watch.progressed();
          total += chunk.value.length;
          if (total > maxBytes) throw new Error('Official response is too large');
          chunks.push(Buffer.from(chunk.value));
        }
        return Buffer.concat(chunks, total);
      } catch (error) {
        await reader?.cancel().catch(() => undefined);
        if (operation?.aborted) throw operation.reason ?? error;
        if (watch.wasStalled()) throw new Error('Official download timeout', { cause: error });
        const retryable = error instanceof TypeError || /ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR|fetch failed|socket/i.test(String(error));
        if (attempt < retries && retryable) {
          lastError = error;
          retryWaitMs = retryDelayMs(attempt);
        } else {
          throw error;
        }
      } finally {
        watch.dispose();
      }
      if (retryWaitMs !== null) {
        await delay(retryWaitMs, undefined, { signal: operation }).catch(() => {
          throw operation?.reason ?? new Error('Official download aborted');
        });
      }
    }
    throw lastError ?? new Error('Official metadata request failed');
  }
  private async downloadToFile(
    raw: unknown,
    hosts: string[],
    destination: string,
    opts: {
      maxBytes: number;
      expectedSize?: number;
      hashAlgorithm: 'sha1' | 'sha256' | 'md5';
      expectedHash: string;
      mode?: number;
      operation?: AbortSignal;
      integrityError: string;
      assertDestination?: () => Promise<void>;
    },
  ): Promise<number> {
    const url = this.allowed(raw, hosts);
    if (opts.operation?.aborted) throw opts.operation.reason ?? new Error('Official download aborted');
    // Compatibility for tests that replace `client.bytes` directly on an instance.
    if (Object.hasOwn(this, 'bytes')) {
      const buf = await this.bytes(url, hosts, opts.maxBytes, opts.operation);
      if ((opts.expectedSize !== 0 && !buf.length)
          || (opts.expectedSize !== undefined && buf.length !== opts.expectedSize)
          || createHash(opts.hashAlgorithm).update(buf).digest('hex') !== opts.expectedHash) {
        throw new Error(opts.integrityError);
      }
      if (opts.operation?.aborted) throw opts.operation.reason ?? new Error('Official download aborted');
      await opts.assertDestination?.();
      await mkdir(path.dirname(destination), { recursive: true });
      if (opts.operation?.aborted) throw opts.operation.reason ?? new Error('Official download aborted');
      await writeFile(destination, buf, { flag: 'wx', mode: opts.mode ?? 0o600 });
      return buf.length;
    }
    // Stream into an isolated OS temp file first, verify size + hash, and ONLY THEN re-verify `assertDestination`
    // and publish to `destination` so a replaced ancestor junction during the network await can never receive bytes.
    const stagedTemp = path.join(tmpdir(), `seedhost-dl-${randomUUID()}.tmp`);
    try {
      const result = await streamDownloadToFile(url, stagedTemp, {
        maxBytes: opts.maxBytes,
        expectedSize: opts.expectedSize,
        stallMs: this.timeoutMs,
        retries: 2,
        signal: opts.operation,
        headers: { 'user-agent': 'SeedHost/0.7.0 (github.com/seedhost/seedhost)' },
        redirect: 'manual',
        maxRedirects: 0,
        hashAlgorithms: [opts.hashAlgorithm],
        mode: opts.mode ?? 0o600,
        validateUrl: (candidate, hop) => {
          if (hop > 0) throw new Error('Official metadata request failed (redirects are refused)');
          this.allowed(candidate.href, hosts);
        },
      });
      if ((opts.expectedSize !== 0 && !result.bytes)
          || (opts.expectedSize !== undefined && result.bytes !== opts.expectedSize)
          || result.hashes[opts.hashAlgorithm] !== opts.expectedHash) {
        throw new Error(opts.integrityError);
      }
      if (opts.operation?.aborted) throw opts.operation.reason ?? new Error('Official download aborted');
      await opts.assertDestination?.();
      await mkdir(path.dirname(destination), { recursive: true });
      await opts.assertDestination?.();
      if (opts.operation?.aborted) throw opts.operation.reason ?? new Error('Official download aborted');
      try {
        await rename(stagedTemp, destination);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'EXDEV') {
          await copyFile(stagedTemp, destination, fsConstants.COPYFILE_EXCL);
          await rm(stagedTemp, { force: true }).catch(() => undefined);
        } else {
          throw err;
        }
      }
      return result.bytes;
    } catch (error) {
      await rm(stagedTemp, { force: true }).catch(() => undefined);
      await rm(destination, { force: true }).catch(() => undefined);
      if (opts.operation?.aborted) throw opts.operation.reason ?? error;
      const message = error instanceof Error ? error.message : String(error);
      if (/stalled/i.test(message)) throw new Error(`Official download timeout (${message})`, { cause: error });
      if (/does not match expected metadata/i.test(message)) throw new Error(opts.integrityError, { cause: error });
      if (/exceeded allowed size/i.test(message)) {
        if (opts.expectedSize !== undefined && opts.maxBytes >= opts.expectedSize) {
          throw new Error(opts.integrityError, { cause: error });
        }
        throw new Error('Official response is too large (download budget exceeded)', { cause: error });
      }
      throw error;
    }
  }
  /** Official releases, plus (`withTests`) the snapshots, pre-releases and release candidates Seed Hosting can name. */
  private async releases(operation?: AbortSignal, withTests = false): Promise<{ latest: string; versions: Release[] }> {
    const manifest = object(JSON.parse((await this.bytes(this.origin + '/mc/game/version_manifest_v2.json', ['piston-meta.mojang.com'], this.maxMetadataBytes, operation)).toString('utf8')));
    const latest = object(manifest.latest).release;
    if (!versionId(latest) || !Array.isArray(manifest.versions) || manifest.versions.length > 10000) throw new Error('Invalid official release manifest');
    const versions: Release[] = []; const ids = new Set<string>();
    for (const raw of manifest.versions) {
      const entry = object(raw);
      if (entry.type !== 'release' && !(withTests && entry.type === 'snapshot' && isGameVersion(entry.id))) continue;
      if (!versionId(entry.id) || ids.has(entry.id) || !isHash(entry.sha1, 40)) throw new Error('Invalid official release manifest');
      const url = this.allowed(entry.url, ['piston-meta.mojang.com', 'launchermeta.mojang.com']);
      ids.add(entry.id); versions.push({ id: entry.id, url, sha1: entry.sha1, test: entry.type !== 'release' });
    }
    if (!ids.has(latest)) throw new Error('Latest version is missing from release manifest');
    return { latest, versions };
  }
  private async metadataJson(url: string, hosts: string[]): Promise<unknown> {
    return JSON.parse((await this.bytes(url, hosts)).toString('utf8')) as unknown;
  }
  /**
   * The Minecraft versions a server of this type can be switched to, newest first: what the loader publishes, limited
   * to versions Mojang lists (Seed Hosting reads the Java requirement from there). `test` marks snapshots,
   * pre-releases, release candidates and loader builds that are only published as betas.
   */
  async listLoaderVersions(loader: ServerLoader): Promise<Array<{ id: string; test: boolean }>> {
    if (!(SUPPORTED_SERVER_LOADERS as readonly string[]).includes(loader)) throw new Error('Unsupported server loader');
    const official = (await this.releases(undefined, true)).versions;
    const mojangTest = new Map(official.map(v => [v.id, v.test === true]));
    const offered = new Map<string, boolean>(); // id -> test
    const offer = (id: unknown, test: boolean) => {
      if (typeof id !== 'string' || !isGameVersion(id) || !mojangTest.has(id)) return;
      const isTest = test || mojangTest.get(id)!;
      offered.set(id, offered.has(id) ? offered.get(id)! && isTest : isTest);
    };
    if (loader === 'vanilla') for (const v of official) offer(v.id, false);
    else if (loader === 'fabric') {
      const list = await this.metadataJson(`${this.testOrigin ?? 'https://meta.fabricmc.net'}/v2/versions/game`, ['meta.fabricmc.net']);
      if (!Array.isArray(list) || list.length > 10000) throw new Error('Invalid Fabric version list');
      for (const raw of list) { const entry = object(raw); offer(entry.version, entry.stable !== true); }
    } else if (loader === 'paper') {
      const project = object(await this.metadataJson(`${this.testOrigin ?? 'https://fill.papermc.io'}/v3/projects/paper`, ['fill.papermc.io']));
      for (const group of Object.values(object(project.versions))) if (Array.isArray(group)) for (const id of group.slice(0, 500)) offer(id, false);
    } else if (loader === 'purpur') {
      const project = object(await this.metadataJson(`${this.testOrigin ?? 'https://api.purpurmc.org'}/v2/purpur`, ['api.purpurmc.org']));
      if (!Array.isArray(project.versions) || project.versions.length > 10000) throw new Error('Invalid Purpur version list');
      for (const id of project.versions) offer(id, false);
    } else if (loader === 'neoforge') {
      const listObj = object(await this.metadataJson(`${this.testOrigin ?? 'https://maven.neoforged.net'}/api/maven/versions/releases/net/neoforged/neoforge`, ['maven.neoforged.net']));
      if (!Array.isArray(listObj.versions) || listObj.versions.length > 20000) throw new Error('Invalid NeoForge release list');
      for (const raw of listObj.versions) {
        const parsed = typeof raw === 'string' ? parseNeoForgeVersion(raw) : null;
        if (!parsed) continue;
        offer(parsed.gameVersion, parsed.unstable);
      }
    } else if (loader === 'forge') {
      const promos = object(object(await this.metadataJson(`${this.testOrigin ?? 'https://files.minecraftforge.net'}/net/minecraftforge/forge/promotions_slim.json`, ['files.minecraftforge.net'])).promos);
      for (const key of Object.keys(promos).slice(0, 5000)) { const m = /^(.+)-(?:latest|recommended)$/.exec(key); if (m) offer(m[1], false); }
    }
    return [...offered].map(([id, test]) => ({ id, test })).sort((a, b) => compareGameVersions(b.id, a.id));
  }
  /** Mirrors Fabric's ServerInstaller data-only manifest bootstrap; executable code remains
   * in checksum-verified Maven jars. The Meta /server/jar endpoint has no published checksum.
   * https://github.com/FabricMC/fabric-installer/blob/master/src/main/java/net/fabricmc/installer/server/ServerInstaller.java
   */
  private async prepareFabric(sourceDir: string, gameVersion: string, javaMajor: number | null, remainingBytes: number, operation: AbortSignal, assertDestination: () => Promise<void>, choose?: (candidates: Array<{ version: string; stable: boolean }>) => string | null): Promise<string> {
    const meta = this.testOrigin ?? 'https://meta.fabricmc.net';
    const maven = this.testOrigin ?? 'https://maven.fabricmc.net';
    // The loader is chosen from Fabric's own list (newest stable, or what the mods need); what is audited and fails
    // closed is the launcher LAYOUT below: launcherMeta v2, the KnotServer main class, official-Maven libraries
    // with SHA-256 checksums, and the exact mappings Fabric declares. A pinned version went stale within weeks:
    // current mods (Fabric API included) refused the old pin, so every modded Fabric server failed to start.
    const loaders: unknown = JSON.parse((await this.bytes(`${meta}/v2/versions/loader/${gameVersion}`, ['meta.fabricmc.net'], this.maxMetadataBytes, operation)).toString('utf8'));
    if (!Array.isArray(loaders) || loaders.length > 1024) throw new Error('Invalid Fabric loader metadata');
    const entries = loaders.map(object);
    const candidates = entries
      .map(entry => ({ version: String(object(entry.loader).version ?? ''), stable: object(entry.loader).stable === true }))
      .filter(candidate => isFabricLoaderVersion(candidate.version))
      .sort((a, b) => compareFabricVersions(b.version, a.version));
    const loaderVersion = choose ? choose(candidates) : candidates.find(candidate => candidate.stable)?.version ?? null;
    if (!loaderVersion) throw new Error(choose ? `No Fabric Loader for Minecraft ${gameVersion} suits these mods` : `No stable Fabric Loader is published for Minecraft ${gameVersion}`);
    const selected = entries.find(entry => object(entry.loader).version === loaderVersion)!;
    const launcher = object(selected.launcherMeta);
    if (launcher.version !== 2 || typeof launcher.min_java_version !== 'number' || !Number.isInteger(launcher.min_java_version) || launcher.min_java_version < 8 || launcher.min_java_version > 100) throw new Error('Unsupported Fabric launcher metadata');
    if (javaMajor !== null && javaMajor < launcher.min_java_version) throw new Error(`Fabric requires Java ${launcher.min_java_version} or newer`);
    const profile = object(JSON.parse((await this.bytes(`${meta}/v2/versions/loader/${gameVersion}/${loaderVersion}/server/json`, ['meta.fabricmc.net'], this.maxMetadataBytes, operation)).toString('utf8')));
    if (profile.id !== `fabric-loader-${loaderVersion}-${gameVersion}` || profile.inheritsFrom !== gameVersion || profile.mainClass !== 'net.fabricmc.loader.impl.launch.knot.KnotServer' || !Array.isArray(profile.libraries) || profile.libraries.length < 2 || profile.libraries.length > 64) throw new Error('Unsupported Fabric server profile');
    const names = new Set<string>();
    const libraries = profile.libraries.map((raw, index) => {
      const library = object(raw);
      if (typeof library.name !== 'string' || !/^[a-z0-9]+(?:\.[a-z0-9]+)*:[A-Za-z0-9_-]+:[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(library.name) || library.name.includes('..') || names.has(library.name)) throw new Error('Unsafe Fabric Maven coordinate');
      names.add(library.name);
      if (this.allowed(library.url, ['maven.fabricmc.net']) !== maven + '/') throw new Error('Fabric library is not from official Maven');
      const [group, artifact, version] = library.name.split(':') as [string, string, string];
      const url = `${maven}/${group.replaceAll('.', '/')}/${artifact}/${version}/${artifact}-${version}.jar`;
      const size = library.size;
      if (size !== undefined && (!Number.isSafeInteger(size) || (size as number) < 1 || (size as number) > this.maxArtifactBytes)) throw new Error('Invalid Fabric library size');
      if (library.sha256 !== undefined && !isHash(library.sha256, 64)) throw new Error('Invalid Fabric library integrity metadata');
      return { url, size, checksum: library.sha256 as string | undefined, filename: `libraries/lib-${index}.jar` };
    });
    checkFabricMappings(selected.intermediary === undefined ? undefined : object(selected.intermediary).maven, names, loaderVersion, gameVersion);
    await assertDestination();
    await mkdir(path.join(sourceDir, 'libraries'));
    for (const library of libraries) {
      const checksum = library.checksum ?? (await this.bytes(library.url + '.sha256', ['maven.fabricmc.net'], 256, operation)).toString('utf8').trim();
      if (!isHash(checksum, 64)) throw new Error('Fabric Maven SHA-256 checksum is missing or invalid; no unverified fallback');
      if (remainingBytes < 1 || library.size !== undefined && (library.size as number) > remainingBytes) throw new Error('Server executable download budget exceeded');
      const downloaded = await this.downloadToFile(library.url, ['maven.fabricmc.net'], path.join(sourceDir, library.filename), {
        maxBytes: Math.min((library.size as number | undefined) ?? this.maxArtifactBytes, remainingBytes),
        expectedSize: library.size as number | undefined,
        hashAlgorithm: 'sha256',
        expectedHash: checksum,
        mode: 0o600,
        operation,
        integrityError: 'Fabric library integrity check failed',
        assertDestination,
      });
      remainingBytes -= downloaded;
    }
    const header = (name: string, value: string) => {
      let line = `${name}: ${value}`; const lines: string[] = [];
      while (line.length > 72) { lines.push(line.slice(0, 72)); line = ' ' + line.slice(72); }
      return [...lines, line].join('\r\n') + '\r\n';
    };
    const manifest = 'Manifest-Version: 1.0\r\n' + header('Main-Class', 'net.fabricmc.loader.impl.launch.server.FabricServerLauncher') + header('Class-Path', libraries.map(library => library.filename).join(' ')) + '\r\n';
    await assertDestination();
    await writeZip(path.join(sourceDir, 'fabric-server-launch.jar'), [
      { name: 'META-INF/MANIFEST.MF', data: Buffer.from(manifest) },
      { name: 'fabric-server-launch.properties', data: Buffer.from(`launch.mainClass=${profile.mainClass}\n`) },
    ]);
    return loaderVersion;
  }

  /**
   * Download a Fabric Loader for an EXISTING server into a fresh private folder (launcher jar + `libraries/`), the
   * same verified way a new server gets one. `choose` picks from Fabric's list (newest first); the caller swaps the
   * files into the server. Nothing in the server folder is touched here.
   */
  async prepareFabricLoader(stagingParent: string, input: { gameVersion: string; javaMajor: number | null; choose: (candidates: Array<{ version: string; stable: boolean }>) => string | null }): Promise<{ sourceDir: string; loaderVersion: string }> {
    if (!versionId(input.gameVersion)) throw new Error('Invalid Minecraft version');
    if (typeof stagingParent !== 'string' || !path.isAbsolute(stagingParent)) throw new Error('Invalid trusted staging parent');
    const operation = AbortSignal.timeout(this.operationTimeoutMs);
    const sourceDir = await mkdtemp(path.join(stagingParent, 'fabric-loader-'));
    const source = await lstat(sourceDir);
    const assertSource = async () => {
      const current = await lstat(sourceDir);
      if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== source.dev || current.ino !== source.ino) throw new Error('Download source directory changed');
    };
    try {
      const loaderVersion = await this.prepareFabric(sourceDir, input.gameVersion, input.javaMajor, this.maxArtifactBytes, operation, assertSource, input.choose);
      return { sourceDir, loaderVersion };
    } catch (error) {
      await rm(sourceDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  private async preparePaper(sourceDir: string, gameVersion: string, operation: AbortSignal, assertDestination: () => Promise<void>): Promise<void> {
    const apiBase = this.testOrigin ?? 'https://fill.papermc.io';
    const raw = JSON.parse((await this.bytes(`${apiBase}/v3/projects/paper/versions/${encodeURIComponent(gameVersion)}/builds`, ['fill.papermc.io'], this.maxMetadataBytes, operation)).toString('utf8')) as unknown;
    if (!Array.isArray(raw) || !raw.length) throw new Error(`Paper has no builds available for Minecraft ${gameVersion}`);
    const builds = raw.map(object);
    const chosen = builds.find((b) => b.channel === 'STABLE') ?? builds[0]!;
    const downloads = object(chosen.downloads);
    const serverDl = object(downloads['server:default']);
    const checksums = object(serverDl.checksums);
    const sha256 = checksums.sha256;
    const size = serverDl.size;
    if (!isHash(sha256, 64) || !Number.isSafeInteger(size) || (size as number) < 1 || (size as number) > this.maxArtifactBytes) {
      throw new Error('Paper build metadata is missing a verifiable SHA-256 checksum or size');
    }
    await this.downloadToFile(serverDl.url, ['fill-data.papermc.io', 'fill.papermc.io'], path.join(sourceDir, 'paper-server.jar'), {
      maxBytes: size as number,
      expectedSize: size as number,
      hashAlgorithm: 'sha256',
      expectedHash: sha256,
      mode: 0o600,
      operation,
      integrityError: 'Paper server jar integrity check failed (SHA-256 mismatch)',
      assertDestination,
    });
  }

  private async preparePurpur(sourceDir: string, gameVersion: string, operation: AbortSignal, assertDestination: () => Promise<void>): Promise<void> {
    const apiBase = this.testOrigin ?? 'https://api.purpurmc.org';
    const buildMeta = object(JSON.parse((await this.bytes(`${apiBase}/v2/purpur/${encodeURIComponent(gameVersion)}/latest`, ['api.purpurmc.org'], this.maxMetadataBytes, operation)).toString('utf8')));
    const build = typeof buildMeta.build === 'string' && /^[0-9]{1,12}$/.test(buildMeta.build) ? buildMeta.build : null;
    const md5 = buildMeta.md5;
    if (!build || !isHash(md5, 32)) throw new Error(`Purpur build metadata for Minecraft ${gameVersion} is missing a verifiable checksum`);
    await this.downloadToFile(`${apiBase}/v2/purpur/${encodeURIComponent(gameVersion)}/${build}/download`, ['api.purpurmc.org'], path.join(sourceDir, 'purpur-server.jar'), {
      maxBytes: this.maxArtifactBytes,
      hashAlgorithm: 'md5',
      expectedHash: md5,
      mode: 0o600,
      operation,
      integrityError: 'Purpur server jar integrity check failed (MD5 mismatch)',
      assertDestination,
    });
  }

  private runInstaller(javaExecutable: string, installerJar: string, cwd: string, operation: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const env = { ...process.env };
      delete env.JAVA_TOOL_OPTIONS; delete env.JDK_JAVA_OPTIONS; delete env._JAVA_OPTIONS;
      const child = execFile(javaExecutable, ['-jar', installerJar, '--installServer'], {
        cwd, shell: false, windowsHide: true, timeout: 300_000, maxBuffer: 32 * 1024 * 1024, env,
      }, (error, _stdout, stderr) => {
        if (error) {
          const tail = String(stderr || '').trim().split(/\r?\n/).slice(-6).join(' ');
          reject(new Error(`Mod loader installer failed: ${tail || error.message}`, { cause: error }));
        } else resolve();
      });
      const onAbort = () => { child.kill('SIGKILL'); };
      operation.addEventListener('abort', onAbort, { once: true });
      child.once('exit', () => operation.removeEventListener('abort', onAbort));
    });
  }

  private async prepareNeoForge(sourceDir: string, gameVersion: string, javaExecutable: string, memoryMiB: number, operation: AbortSignal, assertDestination: () => Promise<void>): Promise<string[]> {
    const mavenBase = this.testOrigin ?? 'https://maven.neoforged.net';
    const listObj = object(JSON.parse((await this.bytes(`${mavenBase}/api/maven/versions/releases/net/neoforged/neoforge`, ['maven.neoforged.net'], this.maxMetadataBytes, operation)).toString('utf8')));
    if (!Array.isArray(listObj.versions)) throw new Error('Invalid NeoForge release list');
    const matching = listObj.versions
      .filter((v): v is string => typeof v === 'string' && versionId(v) && parseNeoForgeVersion(v)?.gameVersion === gameVersion)
      .sort(compareFabricVersions);
    if (!matching.length) throw new Error(`NeoForge has no release for Minecraft ${gameVersion}`);
    const stable = matching.filter((v) => !parseNeoForgeVersion(v)?.unstable);
    const nfVersion = (stable.length ? stable : matching).at(-1)!;
    const installerUrl = `${mavenBase}/releases/net/neoforged/neoforge/${encodeURIComponent(nfVersion)}/neoforge-${encodeURIComponent(nfVersion)}-installer.jar`;
    const sha256 = (await this.bytes(installerUrl + '.sha256', ['maven.neoforged.net'], 256, operation)).toString('utf8').trim().split(/\s+/)[0];
    if (!isHash(sha256, 64)) throw new Error('NeoForge installer SHA-256 checksum is missing or invalid');
    const installerPath = path.join(sourceDir, `neoforge-${nfVersion}-installer.jar`);
    await this.downloadToFile(installerUrl, ['maven.neoforged.net'], installerPath, {
      maxBytes: this.maxArtifactBytes,
      hashAlgorithm: 'sha256',
      expectedHash: sha256,
      mode: 0o600,
      operation,
      integrityError: 'NeoForge installer integrity check failed (SHA-256 mismatch)',
      assertDestination,
    });
    try {
      await this.runInstaller(javaExecutable, installerPath, sourceDir, operation);
    } finally {
      await rm(installerPath, { force: true }).catch(() => undefined);
      await rm(`${installerPath}.log`, { force: true }).catch(() => undefined);
    }
    await assertDestination();
    const argsFile = `libraries/net/neoforged/neoforge/${nfVersion}/${process.platform === 'win32' ? 'win_args.txt' : 'unix_args.txt'}`;
    const argsStat = await stat(path.join(sourceDir, ...argsFile.split('/'))).catch(() => null);
    if (!argsStat?.isFile()) throw new Error('NeoForge installer did not produce its expected launch arguments file');
    return [`-Xms${Math.min(512, memoryMiB)}M`, `-Xmx${memoryMiB}M`, `@${argsFile}`, 'nogui'];
  }

  private async prepareForge(sourceDir: string, gameVersion: string, javaExecutable: string, memoryMiB: number, operation: AbortSignal, assertDestination: () => Promise<void>): Promise<string[]> {
    const promosBase = this.testOrigin ?? 'https://files.minecraftforge.net';
    const mavenBase = this.testOrigin ?? 'https://maven.minecraftforge.net';
    const promosObj = object(JSON.parse((await this.bytes(`${promosBase}/net/minecraftforge/forge/promotions_slim.json`, ['files.minecraftforge.net'], this.maxMetadataBytes, operation)).toString('utf8')));
    const promos = object(promosObj.promos);
    const forgeVer = promos[`${gameVersion}-recommended`] ?? promos[`${gameVersion}-latest`];
    if (typeof forgeVer !== 'string' || !versionId(forgeVer)) throw new Error(`Forge has no release for Minecraft ${gameVersion}`);
    const fullVer = `${gameVersion}-${forgeVer}`;
    const installerUrl = `${mavenBase}/net/minecraftforge/forge/${encodeURIComponent(fullVer)}/forge-${encodeURIComponent(fullVer)}-installer.jar`;
    const sha1 = (await this.bytes(installerUrl + '.sha1', ['maven.minecraftforge.net'], 256, operation)).toString('utf8').trim().split(/\s+/)[0];
    if (!isHash(sha1, 40)) throw new Error('Forge installer SHA-1 checksum is missing or invalid');
    const installerPath = path.join(sourceDir, `forge-${fullVer}-installer.jar`);
    await this.downloadToFile(installerUrl, ['maven.minecraftforge.net'], installerPath, {
      maxBytes: this.maxArtifactBytes,
      hashAlgorithm: 'sha1',
      expectedHash: sha1,
      mode: 0o600,
      operation,
      integrityError: 'Forge installer integrity check failed (SHA-1 mismatch)',
      assertDestination,
    });
    try {
      await this.runInstaller(javaExecutable, installerPath, sourceDir, operation);
    } finally {
      await rm(installerPath, { force: true }).catch(() => undefined);
      await rm(`${installerPath}.log`, { force: true }).catch(() => undefined);
    }
    await assertDestination();
    const argsFile = `libraries/net/minecraftforge/forge/${fullVer}/${process.platform === 'win32' ? 'win_args.txt' : 'unix_args.txt'}`;
    const argsStat = await stat(path.join(sourceDir, ...argsFile.split('/'))).catch(() => null);
    if (argsStat?.isFile()) {
      return [`-Xms${Math.min(512, memoryMiB)}M`, `-Xmx${memoryMiB}M`, `@${argsFile}`, 'nogui'];
    }
    const legacyJar = `forge-${fullVer}.jar`;
    const legacyStat = await stat(path.join(sourceDir, legacyJar)).catch(() => null);
    if (legacyStat?.isFile()) {
      return [`-Xms${Math.min(512, memoryMiB)}M`, `-Xmx${memoryMiB}M`, '-jar', legacyJar, 'nogui'];
    }
    throw new Error('Forge installer did not produce its expected server launcher files');
  }
  async prepare(stagingParent: string, input: CreateServerInput, options: { runtimeRoot?: string } = {}): Promise<PreparedServer> {
    validateCreateInput(input);
    input = { ...input }; // Consent and selected runtime/version cannot change while downloads await.
    const runtimeRoot = options?.runtimeRoot;
    if (runtimeRoot !== undefined && (typeof runtimeRoot !== 'string' || !path.isAbsolute(runtimeRoot) || /[\0\r\n]/.test(runtimeRoot) || runtimeRoot.length > 4096)) throw new Error('Invalid trusted Java runtime folder');
    if (!input.javaExecutable && !runtimeRoot) throw new Error('Choose a Java runtime, or let Seed Hosting set up Java automatically');
    const operation = AbortSignal.timeout(this.operationTimeoutMs);
    if (typeof stagingParent !== 'string' || !path.isAbsolute(stagingParent) || /[\0\r\n]/.test(stagingParent) || stagingParent.length > 4096) throw new Error('Invalid trusted staging parent');
    const stage = await lstat(stagingParent).catch(() => null);
    if (!stage?.isDirectory() || stage.isSymbolicLink()) throw new Error('Choose an existing non-symlink staging directory');
    const assertStage = async () => {
      const current = await lstat(stagingParent), actual = await realpath(stagingParent);
      const samePath = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
      if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== stage.dev || current.ino !== stage.ino || !samePath(actual, path.resolve(stagingParent))) {
        throw new Error('Download staging directory changed or passes through links or junctions');
      }
    };
    await assertStage();
    const release = (await this.releases(operation, true)).versions.find(version => version.id === input.gameVersion);
    if (!release) throw new Error('Choose a supported official release version');
    const raw = await this.bytes(release.url, ['piston-meta.mojang.com', 'launchermeta.mojang.com'], this.maxMetadataBytes, operation);
    if (createHash('sha1').update(raw).digest('hex') !== release.sha1) throw new Error('Version metadata integrity check failed');
    const metadata = object(JSON.parse(raw.toString('utf8')));
    if (metadata.id !== input.gameVersion) throw new Error('Version metadata does not match selected release');
    let required: unknown; let component: unknown;
    try { ({ majorVersion: required, component } = object(metadata.javaVersion)); } catch { throw new Error('Official Java requirement is missing or unsupported; use Import for this release'); }
    if (typeof required !== 'number' || !Number.isInteger(required) || required < 8 || required > 100) throw new Error('Official Java requirement is missing or unsupported');
    let java: JavaRuntime;
    if (input.javaExecutable) {
      java = await probeJava(input.javaExecutable);
      if (java.major < required) throw new Error(`Minecraft ${input.gameVersion} requires Java ${required} or newer; selected Java is ${java.major}`);
    } else java = await this.ensureJava(runtimeRoot!, required, component, operation);
    const needsMojangJar = input.loader === 'vanilla' || input.loader === 'fabric';
    let mojangServerDownload: { url: string; size: number; sha1: string } | null = null;
    if (needsMojangJar) {
      const download = object(object(metadata.downloads).server);
      if (!Number.isSafeInteger(download.size) || (download.size as number) < 1 || (download.size as number) > this.maxArtifactBytes || !isHash(download.sha1, 40)) throw new Error('Missing verifiable official server download');
      const allowedUrl = this.allowed(download.url, ['piston-data.mojang.com', 'launcher.mojang.com']);
      mojangServerDownload = { url: allowedUrl, size: download.size as number, sha1: download.sha1 };
    }
    // Official metadata/runtime/artifact reads can take minutes. Revalidate the
    // captured directory identity at publication, not only before those awaits.
    await assertStage();
    const sourceDir = await mkdtemp(path.join(stagingParent, 'seedhost-setup-'));
    const source = await lstat(sourceDir);
    const assertSource = async () => {
      await assertStage();
      const current = await lstat(sourceDir);
      if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== source.dev || current.ino !== source.ino) throw new Error('Download source directory changed');
    };
    try {
      await assertSource();
      let launchArgs: string[];
      if (needsMojangJar && mojangServerDownload) {
        const downloaded = await this.downloadToFile(mojangServerDownload.url, ['piston-data.mojang.com', 'launcher.mojang.com'], path.join(sourceDir, 'server.jar'), {
          maxBytes: mojangServerDownload.size,
          expectedSize: mojangServerDownload.size,
          hashAlgorithm: 'sha1',
          expectedHash: mojangServerDownload.sha1,
          mode: 0o600,
          operation,
          integrityError: 'Server download integrity check failed',
          assertDestination: assertSource,
        });
        if (input.loader === 'fabric') await this.prepareFabric(sourceDir, input.gameVersion, java.major, this.maxArtifactBytes - downloaded, operation, assertSource);
        const jarName = input.loader === 'fabric' ? 'fabric-server-launch.jar' : 'server.jar';
        launchArgs = [`-Xms${Math.min(512, input.memoryMiB)}M`, `-Xmx${input.memoryMiB}M`, '-jar', jarName, 'nogui'];
      } else if (input.loader === 'paper') {
        await this.preparePaper(sourceDir, input.gameVersion, operation, assertSource);
        launchArgs = [`-Xms${Math.min(512, input.memoryMiB)}M`, `-Xmx${input.memoryMiB}M`, '-jar', 'paper-server.jar', 'nogui'];
      } else if (input.loader === 'purpur') {
        await this.preparePurpur(sourceDir, input.gameVersion, operation, assertSource);
        launchArgs = [`-Xms${Math.min(512, input.memoryMiB)}M`, `-Xmx${input.memoryMiB}M`, '-jar', 'purpur-server.jar', 'nogui'];
      } else if (input.loader === 'neoforge') {
        launchArgs = await this.prepareNeoForge(sourceDir, input.gameVersion, java.executable, input.memoryMiB, operation, assertSource);
      } else if (input.loader === 'forge') {
        launchArgs = await this.prepareForge(sourceDir, input.gameVersion, java.executable, input.memoryMiB, operation, assertSource);
      } else {
        throw new Error('Unsupported server loader');
      }
      operation.throwIfAborted();
      await assertSource();
      if (input.eulaAccepted === true) await writeFile(path.join(sourceDir, 'eula.txt'), 'eula=true\n', { flag: 'wx', mode: 0o600 });
      return { sourceDir, assertSource, loader: input.loader, gameVersion: input.gameVersion, profile: validateLaunchProfile({ executable: java.executable, args: launchArgs }) };
    } catch (error) {
      // Never remove a directory reached through a replaced ancestor on failure.
      try { await assertSource(); await rm(sourceDir, { recursive: true, force: true }); } catch { /* preserve uncertain evidence */ }
      throw error;
    }
  }
  /**
   * Java for an existing (imported) server: Mojang's own requirement for `gameVersion`, found on this PC or installed
   * from the official runtimes like a new server's. Without the official metadata (offline, or a version Mojang
   * doesn't list) the built-in table decides, and only Java already on this PC or installed by Seed Hosting is used.
   */
  async javaForRelease(gameVersion: string, runtimeRoot: string): Promise<JavaRuntime> {
    if (!versionId(gameVersion)) throw new Error('Invalid Minecraft version');
    if (typeof runtimeRoot !== 'string' || !path.isAbsolute(runtimeRoot)) throw new Error('Invalid trusted Java runtime folder');
    const operation = AbortSignal.timeout(this.operationTimeoutMs);
    let official: { required: number; component: unknown } | null = null;
    try {
      const release = (await this.releases(operation, true)).versions.find(version => version.id === gameVersion);
      if (release) {
        const raw = await this.bytes(release.url, ['piston-meta.mojang.com', 'launchermeta.mojang.com'], this.maxMetadataBytes, operation);
        if (createHash('sha1').update(raw).digest('hex') !== release.sha1) throw new Error('Version metadata integrity check failed');
        const java = object(object(JSON.parse(raw.toString('utf8'))).javaVersion);
        if (typeof java.majorVersion === 'number' && Number.isInteger(java.majorVersion) && java.majorVersion >= 8 && java.majorVersion <= 100) official = { required: java.majorVersion, component: java.component };
      }
    } catch { official = null; }
    if (official) return this.ensureJava(runtimeRoot, official.required, official.component, operation);
    const required = requiredJavaMajor(gameVersion);
    const fits = (java: JavaRuntime) => required < 17 ? java.major === required : java.major >= required;
    const found = (await discoverJava(runtimeRoot)).filter(fits).sort((a, b) => a.major - b.major)[0];
    if (found) return found;
    throw new Error(`Minecraft ${gameVersion} needs Java ${required}. Connect to the internet to install it, or install Java ${required}.`);
  }
  async listVersions(): Promise<{ latest: string; versions: Array<{ id: string }> }> {
    const manifest = await this.releases();
    return { latest: manifest.latest, versions: manifest.versions.map(({ id }) => ({ id })) };
  }
  /** Automatic Java: reuse an installed managed runtime, else a compatible Java already on this PC, else
   * download Mojang's official runtime (the one the Minecraft launcher uses), verifying every file's SHA-1
   * against its SHA-1-pinned manifest. Installs atomically into `runtimeRoot/<component>`; never system-wide. */
  private async ensureJava(runtimeRoot: string, required: number, component: unknown, operation: AbortSignal): Promise<JavaRuntime> {
    // Servers older than Java 17 (Minecraft 1.16 and earlier) can break on newer Java; require an exact match there.
    const fits = (java: JavaRuntime) => required < 17 ? java.major === required : java.major >= required;
    if (!runtimeComponent(component)) {
      const system = (await discoverJava()).filter(fits).sort((a, b) => a.major - b.major);
      if (system[0]) return system[0];
      throw new Error(`Minecraft needs Java ${required}, and no official runtime is published for this release`);
    }
    const key = `${process.platform === 'win32' ? path.resolve(runtimeRoot).toLowerCase() : path.resolve(runtimeRoot)}::${component}`;
    for (;;) {
      operation.throwIfAborted();
      const inflight = inFlightJavaRuntimes.get(key);
      if (inflight) {
        const runtime = await Promise.race([
          inflight,
          new Promise<never>((_resolve, reject) => {
            const onAbort = () => reject(operation.reason ?? new Error('Official download aborted'));
            if (operation.aborted) onAbort();
            else operation.addEventListener('abort', onAbort, { once: true });
            void inflight.then(
              () => operation.removeEventListener('abort', onAbort),
              () => operation.removeEventListener('abort', onAbort),
            );
          }),
        ]);
        if (fits(runtime)) return runtime;
        throw new Error(`Official runtime reports Java ${runtime.major}; Minecraft needs Java ${required}`);
      }
      const task = this.ensureJavaExclusive(runtimeRoot, required, component, operation);
      inFlightJavaRuntimes.set(key, task);
      try {
        return await task;
      } finally {
        if (inFlightJavaRuntimes.get(key) === task) inFlightJavaRuntimes.delete(key);
      }
    }
  }
  private async ensureJavaExclusive(runtimeRoot: string, required: number, component: string, operation: AbortSignal): Promise<JavaRuntime> {
    const fits = (java: JavaRuntime) => required < 17 ? java.major === required : java.major >= required;
    const managed = await readManagedRuntime(runtimeRoot, component);
    if (managed && fits(managed)) return managed;
    const system = (await discoverJava()).filter(fits).sort((a, b) => a.major - b.major);
    if (system[0]) return system[0];
    const platform = mojangRuntimePlatform();
    if (!platform) throw new Error(`Automatic Java isn’t available for this computer; install Java ${required} and choose it`);
    const list = object(JSON.parse((await this.bytes(this.origin + RUNTIME_LIST, ['piston-meta.mojang.com', 'launchermeta.mojang.com'], this.maxMetadataBytes, operation)).toString('utf8')));
    const offers = object(list[platform] ?? {})[component];
    if (!Array.isArray(offers) || !offers.length) throw new Error(`No official Java ${required} runtime is published for this computer`);
    const offer = object(object(offers[0]).manifest);
    if (!isHash(offer.sha1, 40)) throw new Error('Invalid Java runtime list');
    const manifestBytes = await this.bytes(offer.url, ['piston-meta.mojang.com', 'launchermeta.mojang.com'], this.maxMetadataBytes, operation);
    if (createHash('sha1').update(manifestBytes).digest('hex') !== offer.sha1) throw new Error('Java runtime manifest integrity check failed');
    const files = object(object(JSON.parse(manifestBytes.toString('utf8'))).files);
    // Validate the whole manifest before writing anything.
    const entries = Object.entries(files).map(([name, raw]) => {
      const entry = object(raw); runtimeEntryPath(name);
      if (entry.type === 'directory') return { name, type: 'directory' as const };
      if (entry.type === 'link') {
        const target = entry.target;
        if (typeof target !== 'string' || !target || target.length > 512 || /[\0\\:]/.test(target) || target.startsWith('/')) throw new Error('Unsafe Java runtime manifest entry');
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(name), target));
        if (resolved === '..' || resolved.startsWith('../') || resolved.startsWith('/')) throw new Error('Unsafe Java runtime manifest entry');
        return { name, type: 'link' as const, target };
      }
      if (entry.type !== 'file') throw new Error('Unsupported Java runtime manifest entry');
      const download = object(object(entry.downloads).raw);
      if (!isHash(download.sha1, 40) || !Number.isSafeInteger(download.size) || (download.size as number) < 0 || (download.size as number) > MAX_RUNTIME_BYTES) throw new Error('Invalid Java runtime file metadata');
      return { name, type: 'file' as const, url: this.allowed(download.url, ['piston-data.mojang.com', 'launcher.mojang.com']), sha1: download.sha1 as string, size: download.size as number, executable: entry.executable === true };
    });
    const javaPath = runtimeJavaPath(platform);
    if (!entries.some(entry => entry.type === 'file' && entry.name === javaPath)) throw new Error('Official Java runtime has no Java executable');
    if (entries.reduce((total, entry) => total + (entry.type === 'file' ? entry.size : 0), 0) > MAX_RUNTIME_BYTES) throw new Error('Official Java runtime is too large');
    await mkdir(runtimeRoot, { recursive: true });
    const temporary = path.join(runtimeRoot, `.download-${randomUUID()}`);
    const final = path.join(runtimeRoot, component);
    try {
      await mkdir(temporary);
      for (const entry of entries) if (entry.type === 'directory') await mkdir(path.join(temporary, ...entry.name.split('/')), { recursive: true });
      const queue = entries.filter(entry => entry.type === 'file');
      // One failure cancels the other workers and every one is drained BEFORE the catch removes staging: a worker
      // still awaiting bytes would otherwise recreate the directory and keep writing after setup already failed.
      const cancel = new AbortController();
      const signal = AbortSignal.any([operation, cancel.signal]);
      let firstError: unknown;
      const worker = async () => {
        for (;;) {
          if (cancel.signal.aborted) return;
          const entry = queue.shift();
          if (!entry || entry.type !== 'file') { if (!entry) return; continue; }
          try {
            const target = path.join(temporary, ...entry.name.split('/'));
            const mode = entry.executable ? 0o755 : 0o644;
            if (!entry.size) {
              if (createHash('sha1').update(Buffer.alloc(0)).digest('hex') !== entry.sha1) throw new Error('Java runtime integrity check failed');
              if (cancel.signal.aborted) return;
              await mkdir(path.dirname(target), { recursive: true });
              if (cancel.signal.aborted) return;
              await writeFile(target, Buffer.alloc(0), { flag: 'wx', mode });
            } else {
              await this.downloadToFile(entry.url, ['piston-data.mojang.com', 'launcher.mojang.com'], target, {
                maxBytes: entry.size,
                expectedSize: entry.size,
                hashAlgorithm: 'sha1',
                expectedHash: entry.sha1,
                mode,
                operation: signal,
                integrityError: 'Java runtime integrity check failed',
              });
            }
          } catch (error) {
            if (!firstError) { firstError = error; cancel.abort(error); }
            return;
          }
        }
      };
      await Promise.all(Array.from({ length: 6 }, worker));
      if (firstError) throw firstError;
      if (process.platform !== 'win32') for (const entry of entries) if (entry.type === 'link') {
        const target = path.join(temporary, ...entry.name.split('/'));
        await mkdir(path.dirname(target), { recursive: true });
        await symlink(entry.target, target);
      }
      const java = await probeJava(path.join(temporary, ...javaPath.split('/')));
      if (!fits(java)) throw new Error(`Official runtime reports Java ${java.major}; Minecraft needs Java ${required}`);
      await writeFile(path.join(temporary, RUNTIME_MARKER), JSON.stringify({ version: 1, component, platform, java: javaPath }) + '\n', { flag: 'wx', mode: 0o644 });
      operation.throwIfAborted();
      await rm(final, { recursive: true, force: true }); // Only an unmarked/incompatible leftover of our own runtime folder can be here.
      await renameRetryingWindowsLock(temporary, final);
    } catch (error) {
      await rm(temporary, { recursive: true, force: true });
      throw error;
    }
    const installed = await readManagedRuntime(runtimeRoot, component);
    if (!installed || !fits(installed)) throw new Error('Installed Java runtime could not be verified');
    return installed;
  }
}

async function readManagedRuntime(runtimeRoot: string, component: string): Promise<JavaRuntime | null> {
  try {
    const marker = object(JSON.parse(await readFile(path.join(runtimeRoot, component, RUNTIME_MARKER), 'utf8')));
    if (marker.component !== component || typeof marker.java !== 'string') return null;
    return await probeJava(path.join(runtimeRoot, component, ...runtimeEntryPath(marker.java).split('/')));
  } catch { return null; }
}

/** The Java a Minecraft release needs when Mojang's metadata can't be read (offline or unlisted versions). */
export function requiredJavaMajor(gameVersion: string): number {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(gameVersion);
  if (!match) return 21;
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  if (major >= 26) return 25;
  if (major !== 1) return 21;
  if (minor <= 16) return 8;
  if (minor === 17) return 16;
  if (minor < 20 || (minor === 20 && patch <= 4)) return 17;
  return 21;
}

/** Bounded environment discovery; no recursive disk scan, shell, registry or Java installation.
 * At most 32 directories, 16 unique executables, four concurrent three-second probes.
 * An unlisted runtime can be selected by the parent's native file picker.
 */
export async function discoverJava(runtimeRoot?: string): Promise<JavaRuntime[]> {
  const managed: JavaRuntime[] = [];
  if (runtimeRoot && path.isAbsolute(runtimeRoot)) {
    const names = await readdir(runtimeRoot).catch(() => [] as string[]);
    for (const name of names.filter(runtimeComponent).slice(0, 16)) {
      const runtime = await readManagedRuntime(runtimeRoot, name);
      if (runtime) managed.push(runtime);
    }
  }
  const filename = process.platform === 'win32' ? 'java.exe' : 'java';
  const home = process.env.JAVA_HOME;
  const directories = [home && path.isAbsolute(home) ? path.join(home, 'bin') : '', ...(process.env.PATH ?? '').slice(0, 32768).split(path.delimiter)].filter(dir => dir && path.isAbsolute(dir)).slice(0, 32);
  const candidates = new Map<string, string>();
  for (const dir of directories) {
    try {
      const executable = await realpath(path.join(dir, filename));
      if ((await stat(executable)).isFile()) candidates.set(process.platform === 'win32' ? executable.toLowerCase() : executable, executable);
    } catch { /* Missing/unreadable entries do not block a native selection. */ }
    if (candidates.size >= 16) break;
  }
  const paths = [...candidates.values()].filter(executable => !managed.some(runtime => runtime.executable === executable));
  const found: JavaRuntime[] = [...managed];
  for (let index = 0; index < paths.length; index += 4) {
    const batch = await Promise.all(paths.slice(index, index + 4).map(executable => probeJava(executable).catch(() => null)));
    found.push(...batch.filter((runtime): runtime is JavaRuntime => runtime !== null));
  }
  return found;
}

/** Runs only the native-selected executable; never passes a command to a shell.
 * https://nodejs.org/api/child_process.html#child_processexecfilefile-args-options-callback
 */
/** A legal create-style staging label for an existing world's display name (the name is only validated by prepare). */
export function setupNameForExistingServer(name: string): string {
  const cleaned = String(name ?? '').replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '-').replace(/[ .]+$/g, '').trim().slice(0, 100).replace(/[ .]+$/g, '');
  return cleaned && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(cleaned) ? cleaned : 'Minecraft server';
}

export async function probeJava(executable: string): Promise<JavaRuntime> {
  validateJavaExecutable(executable);
  const output = await new Promise<string>((resolve, reject) => {
    const env = { ...process.env };
    // Environment-injected JVM agents/options must not run during discovery.
    delete env.JAVA_TOOL_OPTIONS; delete env.JDK_JAVA_OPTIONS; delete env._JAVA_OPTIONS;
    execFile(executable, ['-version'], { shell: false, windowsHide: true, timeout: 3000, killSignal: 'SIGKILL', maxBuffer: 16384, env }, (error, stdout, stderr) => {
      if (error) reject(new Error('Java probe failed', { cause: error }));
      else resolve(stderr + '\n' + stdout);
    });
  });
  const version = /^(?:openjdk|java)(?: version)? ["']?(\d+(?:\.\d+)*(?:_\d+)?(?:[-+][A-Za-z0-9.-]+)?)(?:["']|\s|$)/m.exec(output)?.[1];
  if (!version) throw new Error('Java version could not be determined');
  const parts = version.split('.');
  const major = Number(parts[0] === '1' ? parts[1] : parts[0]);
  if (!Number.isInteger(major) || major < 2 || major > 100) throw new Error('Invalid Java version');
  return { executable, major, version };
}
