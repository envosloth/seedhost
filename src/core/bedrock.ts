import { constants } from 'node:fs';
import { createSocket } from 'node:dgram';
import { lstat, mkdir, mkdtemp, open, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { durableWriteJson } from './atomic-fs.js';
import { streamDownloadToFile } from './download-stream.js';
import { addModBatch, isModName, listMods, modsDirectory, removeMod } from './mods.js';
import { modTarget, readModIndex, writeModIndex } from './mod-index.js';
import { installMod } from './mod-install.js';
import { assertModInstallComplete } from './mod-transaction.js';
import { isGameVersion, type ModLoader, type ModrinthClient, type ModVersion } from './modrinth.js';

/*
 * "Let Bedrock players join": GeyserMC's Geyser translates Bedrock Edition to Java Edition inside the server, and
 * Floodgate lets Bedrock players join without a Java account while online-mode stays on.
 *
 * Sources (each file is checked before it is installed):
 * - Geyser, every platform, and Floodgate for Paper/Purpur: GeyserMC's official download API
 *   (download.geysermc.org), SHA-256 from the build's own metadata.
 * - Which Geyser build fits a Minecraft version: GeyserMC's own Modrinth listing (its version number is the
 *   GeyserMC version and build); the download API publishes no Minecraft versions itself.
 * - Floodgate for Fabric/NeoForge (GeyserMC publishes it only on Modrinth) and Fabric API (Geyser-Fabric needs it):
 *   through the app's verified Modrinth installer (SHA-512), recorded in the mod index like any other mod.
 *
 * What was installed is recorded in seedhost-bedrock.json inside the server folder, so the switch travels with the
 * world (snapshots, handoffs and the hosting group's revisions) and turning it off removes exactly those files.
 */

export type BedrockPlatform = 'spigot' | 'fabric' | 'neoforge';
export const BEDROCK_FILE = 'seedhost-bedrock.json';
export const GEYSER_MODRINTH_PROJECT = 'wKkoqHrH';
export const FLOODGATE_MODRINTH_PROJECT = 'bWrNNfkb';
export const FABRIC_API_PROJECT = 'P7dR8mSH';
export const DEFAULT_BEDROCK_PORT = 19132;
const UNSUPPORTED = 'Bedrock players need a Paper, Purpur, Fabric or NeoForge server.';
const PLATFORMS: Record<string, BedrockPlatform> = { paper: 'spigot', purpur: 'spigot', fabric: 'fabric', neoforge: 'neoforge' };
const LOADER_NAMES: Record<string, string> = { paper: 'Paper', purpur: 'Purpur', fabric: 'Fabric', neoforge: 'NeoForge' };
/** Folders Geyser and Floodgate create on first start; turning Bedrock off removes them with the jars. */
const CONFIG_DIRS: Record<BedrockPlatform, string[]> = {
  spigot: ['plugins/Geyser-Spigot', 'plugins/floodgate'],
  fabric: ['config/Geyser-Fabric', 'config/floodgate'],
  neoforge: ['config/Geyser-NeoForge', 'config/floodgate'],
};

export interface BedrockSupport { supported: boolean; platform: BedrockPlatform | null; reason: string | null }
export function bedrockSupport(loader: unknown): BedrockSupport {
  const platform = typeof loader === 'string' && Object.hasOwn(PLATFORMS, loader) ? PLATFORMS[loader]! : null;
  return platform ? { supported: true, platform, reason: null } : { supported: false, platform: null, reason: UNSUPPORTED };
}

// ---------------------------------------------------------------- GeyserMC download API

export interface GeyserArtifact { project: 'geyser' | 'floodgate'; version: string; build: number; platform: BedrockPlatform; name: string; sha256: string }
const versionOK = (value: unknown): value is string => typeof value === 'string' && /^\d{1,4}(?:\.\d{1,4}){1,3}(?:-SNAPSHOT)?$/.test(value);
const buildOK = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0 && (value as number) < 1e7;
const MAX_JSON = 4 * 1024 * 1024;
const MAX_JAR = 256 * 1024 * 1024;

/** download.geysermc.org only: HTTPS, no redirects, bounded bodies. Tests pass an explicit loopback origin. */
export class GeyserDownloads {
  private readonly origin: string;
  private readonly timeoutMs: number;
  constructor(options: { testOnly?: { origin: string }; timeoutMs?: number } = {}) {
    if (options.testOnly) {
      const url = new URL(options.testOnly.origin);
      if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
        throw new Error('The GeyserMC test origin must be an explicit numeric loopback http origin');
      }
      this.origin = url.origin;
    } else this.origin = 'https://download.geysermc.org';
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  private async get(route: string, limit: number): Promise<Buffer> {
    let response: Response;
    try { response = await fetch(this.origin + route, { redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs), headers: { 'user-agent': 'seedhost/seedhost (github.com/seedhost/seedhost)' } }); }
    catch (error) { throw new Error(`GeyserMC’s download site can’t be reached (${(error as Error).message}). Check your internet connection.`, { cause: error }); }
    if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error(`GeyserMC’s download site answered HTTP ${response.status}.`); }
    const chunks: Buffer[] = []; let size = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > limit) throw new Error('GeyserMC’s answer is larger than expected, so it was not used.');
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  private async json(route: string): Promise<any> {
    try { return JSON.parse((await this.get(route, MAX_JSON)).toString('utf8')); }
    catch (error) { if (error instanceof SyntaxError) throw new Error('GeyserMC’s download site returned something unexpected.'); throw error; }
  }
  private static artifact(project: GeyserArtifact['project'], version: string, build: number, platform: BedrockPlatform, value: any): GeyserArtifact {
    const entry = value?.downloads?.[platform];
    if (!entry || !isModName(entry.name) || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) throw new Error(`GeyserMC publishes no verifiable ${project} download for this server type.`);
    return { project, version, build, platform, name: entry.name, sha256: entry.sha256 };
  }

  /** One exact build's download for a platform, with its published SHA-256. */
  async build(project: GeyserArtifact['project'], version: string, build: number, platform: BedrockPlatform): Promise<GeyserArtifact> {
    if (!versionOK(version) || !buildOK(build)) throw new Error('Invalid GeyserMC version');
    const value = await this.json(`/v2/projects/${project}/versions/${version}/builds/${build}`);
    if (value?.version !== undefined && value.version !== version || value?.build !== undefined && value.build !== build) throw new Error('GeyserMC returned a different build than asked for.');
    return GeyserDownloads.artifact(project, version, build, platform, value);
  }

  /** The newest build of a project's newest version that has a download for this platform. */
  async latest(project: GeyserArtifact['project'], platform: BedrockPlatform): Promise<GeyserArtifact> {
    const listing = await this.json(`/v2/projects/${project}`);
    const versions = Array.isArray(listing?.versions) ? listing.versions.filter(versionOK) : [];
    const version = versions.at(-1);
    if (!version) throw new Error(`GeyserMC lists no ${project} versions.`);
    const builds = await this.json(`/v2/projects/${project}/versions/${version}/builds`);
    const list = Array.isArray(builds?.builds) ? builds.builds.filter((entry: any) => buildOK(entry?.build) && entry?.downloads?.[platform]) : [];
    const newest = list.sort((a: any, b: any) => a.build - b.build).at(-1);
    if (!newest) throw new Error(`GeyserMC publishes no ${project} download for this server type.`);
    return GeyserDownloads.artifact(project, version, newest.build, platform, newest);
  }

  /** Stream download directly to disk inside `directory` and refuse anything whose SHA-256 differs from GeyserMC's. */
  async download(artifact: GeyserArtifact, directory: string): Promise<string> {
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, artifact.name);
    const url = new URL(`/v2/projects/${artifact.project}/versions/${artifact.version}/builds/${artifact.build}/downloads/${artifact.platform}`, this.origin);
    let result;
    try {
      result = await streamDownloadToFile(url, file, {
        maxBytes: MAX_JAR,
        stallMs: this.timeoutMs,
        retries: 1,
        redirect: 'error',
        headers: { 'user-agent': 'seedhost/seedhost (github.com/seedhost/seedhost)' },
        hashAlgorithms: ['sha256'],
        mode: 0o644,
        sync: true,
      });
    } catch (error) {
      await rm(file, { force: true }).catch(() => undefined);
      const status = (error as { status?: number })?.status;
      if (typeof status === 'number') throw new Error(`GeyserMC’s download site answered HTTP ${status}.`, { cause: error });
      if (/exceeded allowed size/i.test(String((error as Error)?.message ?? ''))) {
        throw new Error('GeyserMC’s answer is larger than expected, so it was not used.', { cause: error });
      }
      throw new Error(`GeyserMC’s download site can’t be reached (${(error as Error).message}). Check your internet connection.`, { cause: error });
    }
    if (result.hashes.sha256 !== artifact.sha256) {
      await rm(file, { force: true }).catch(() => undefined);
      throw new Error(`${artifact.name} failed its GeyserMC checksum, so it was not installed. Nothing was changed; try again later.`);
    }
    return file;
  }
}

// ---------------------------------------------------------------- what is installed in a server folder

export interface BedrockFile { name: string; project: 'geyser' | 'floodgate'; source: 'geysermc' | 'modrinth'; version: string; sha256?: string }
export interface BedrockEndpointRecord { address: string; port: number }
export interface BedrockState { enabled: boolean; platform: BedrockPlatform | null; files: BedrockFile[]; groupAddress?: BedrockEndpointRecord | null }
/** `groupAddress`: the hosting group's Bedrock address as the last PC that hosted it published it (shown to members). */
interface Saved { version: 1; platform: BedrockPlatform; files: BedrockFile[]; groupAddress?: BedrockEndpointRecord | null }
const OFF: BedrockState = { enabled: false, platform: null, files: [] };

function validate(value: any): Saved {
  if (value?.version !== 1 || !['spigot', 'fabric', 'neoforge'].includes(value.platform) || !Array.isArray(value.files) || value.files.length > 4) throw new Error('Damaged Bedrock settings');
  for (const file of value.files) {
    if (!isModName(file?.name) || !['geyser', 'floodgate'].includes(file.project) || !['geysermc', 'modrinth'].includes(file.source) || typeof file.version !== 'string' || file.version.length > 64 ||
        (file.sha256 !== undefined && !/^[a-f0-9]{64}$/.test(file.sha256))) throw new Error('Damaged Bedrock settings');
  }
  const address = value.groupAddress;
  if (address != null && (typeof address.address !== 'string' || !/^[a-z0-9.-]{1,253}$/.test(address.address) || !Number.isInteger(address.port) || address.port < 1 || address.port > 65535)) throw new Error('Damaged Bedrock settings');
  return { version: 1, platform: value.platform, files: value.files.map((file: BedrockFile) => ({ ...file })), groupAddress: address ? { address: address.address, port: address.port } : null };
}

export async function readBedrock(serverDir: string): Promise<BedrockState> {
  let handle;
  try { handle = await open(path.join(serverDir, BEDROCK_FILE), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...OFF, files: [] }; throw error; }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 65536) throw new Error('Damaged Bedrock settings');
    const saved = validate(JSON.parse(await handle.readFile('utf8')));
    return { enabled: true, platform: saved.platform, files: saved.files, groupAddress: saved.groupAddress ?? null };
  } finally { await handle.close(); }
}

/** The hosting PC records the group's Bedrock address in the world, so every member's copy can show it. */
export async function saveBedrockGroupAddress(serverDir: string, endpoint: BedrockEndpointRecord | null): Promise<void> {
  const current = await readBedrock(serverDir);
  if (!current.enabled || JSON.stringify(current.groupAddress ?? null) === JSON.stringify(endpoint)) return;
  await writeSaved(serverDir, { version: 1, platform: current.platform!, files: current.files, groupAddress: endpoint });
}

async function writeSaved(serverDir: string, saved: Saved): Promise<void> {
  const file = path.join(serverDir, BEDROCK_FILE);
  await durableWriteJson(file, validate(saved), { mode: 0o644 });
}

/** Remove a Modrinth-installed mod and its index record (best effort for files already gone). */
async function removeIndexed(serverDir: string, name: string, loader: ModLoader): Promise<void> {
  if ((await listMods(serverDir, 'server', loader)).some((mod) => mod.name === name)) await removeMod(serverDir, 'server', name, loader);
  const index = await readModIndex(serverDir);
  if (index.mods.some((mod) => mod.kind === 'server' && mod.name === name)) await writeModIndex(serverDir, { ...index, mods: index.mods.filter((mod) => !(mod.kind === 'server' && mod.name === name)) });
}

export interface BedrockSources { geyser: GeyserDownloads; modrinth: ModrinthClient }

/** Which GeyserMC build supports this Minecraft version on this server type (from GeyserMC's Modrinth listing). */
async function geyserBuildFor(modrinth: ModrinthClient, loader: ModLoader, gameVersion: string): Promise<{ build: { version: string; build: number } | null; modrinthVersion: ModVersion }> {
  const unsupported = `Geyser doesn’t support Minecraft ${gameVersion} on ${LOADER_NAMES[loader] ?? loader} yet. Bedrock players can join once Geyser does, or on a newer Minecraft version.`;
  let modrinthVersion: ModVersion;
  try { modrinthVersion = await modrinth.compatibleVersion(GEYSER_MODRINTH_PROJECT, { loader, gameVersion }, 'Geyser'); }
  catch (error) { if (/has no version for/.test(String((error as Error)?.message))) throw new Error(unsupported); throw error; }
  const match = /^(\d{1,4}(?:\.\d{1,4}){1,3}(?:-SNAPSHOT)?)-b(\d{1,7})$/.exec(modrinthVersion.versionNumber);
  if (!match) return { build: null, modrinthVersion };
  return { build: { version: match[1]!, build: Number(match[2]) }, modrinthVersion };
}

/**
 * Install Geyser and Floodgate for the server's type and Minecraft version. Everything is resolved and verified
 * before the server folder changes; a failure part-way removes what this call added.
 */
export async function enableBedrock(serverDir: string, stagingRoot: string, sources: BedrockSources): Promise<BedrockState> {
  await assertModInstallComplete(serverDir);
  const current = await readBedrock(serverDir);
  if (current.enabled) return current;
  const target = await modTarget(serverDir);
  const support = bedrockSupport(target.loader);
  if (!support.supported) throw new Error(support.reason!);
  const loader = target.loader as ModLoader, platform = support.platform!;
  if (!isGameVersion(target.gameVersion)) throw new Error('Set this server’s Minecraft version before letting Bedrock players join.');
  const gameVersion = target.gameVersion;

  const pick = await geyserBuildFor(sources.modrinth, loader, gameVersion);
  let geyser: GeyserArtifact | null = null;
  if (pick.build) {
    try {
      geyser = await sources.geyser.build('geyser', pick.build.version, pick.build.build, platform);
    } catch {
      // Fall back to Modrinth's verified Geyser jar if the GeyserMC build API does not carry this build.
      geyser = null;
    }
  }
  const geyserName = geyser ? geyser.name : pick.modrinthVersion.file.filename;
  const floodgate = platform === 'spigot' ? await sources.geyser.latest('floodgate', 'spigot') : null;
  const existing = new Set((await listMods(serverDir, 'server', loader)).map((mod) => mod.name.toLowerCase()));
  for (const name of [geyserName, floodgate?.name]) {
    if (name && existing.has(name.toLowerCase())) throw new Error(`${name} is already in this server’s ${platform === 'spigot' ? 'plugins' : 'mods'} folder. Remove it first, then turn Bedrock on again.`);
  }

  await mkdir(stagingRoot, { recursive: true });
  const stage = await mkdtemp(path.join(stagingRoot, 'bedrock-'));
  const added: Array<{ name: string; indexed: boolean }> = [];
  try {
    // Verified downloads first: a checksum failure changes nothing in the server folder.
    const geyserFile = geyser
      ? await sources.geyser.download(geyser, path.join(stage, 'geyser'))
      : await sources.modrinth.download(pick.modrinthVersion.file, path.join(stage, 'geyser'));
    const floodgateFile = floodgate ? await sources.geyser.download(floodgate, path.join(stage, 'floodgate')) : null;
    const files: BedrockFile[] = [
      geyser
        ? { name: geyser.name, project: 'geyser', source: 'geysermc', version: `${geyser.version}-b${geyser.build}`, sha256: geyser.sha256 }
        : { name: pick.modrinthVersion.file.filename, project: 'geyser', source: 'modrinth', version: pick.modrinthVersion.versionNumber },
    ];
    if (floodgate) files.push({ name: floodgate.name, project: 'floodgate', source: 'geysermc', version: `${floodgate.version}-b${floodgate.build}`, sha256: floodgate.sha256 });
    else {
      const result = await installMod(serverDir, stage, sources.modrinth, { projectId: FLOODGATE_MODRINTH_PROJECT, targets: ['server'] });
      const installed = result.installed.find((mod) => mod.projectId === FLOODGATE_MODRINTH_PROJECT);
      for (const mod of result.installed) added.push({ name: mod.filename, indexed: true });
      if (!installed) throw new Error('Floodgate is already installed in this server. Remove it first, then turn Bedrock on again.');
      files.push({ name: installed.filename, project: 'floodgate', source: 'modrinth', version: installed.versionNumber });
    }
    if (platform === 'fabric') {
      const index = await readModIndex(serverDir);
      const hasFabricApi = index.mods.some((mod) => mod.source.projectId === FABRIC_API_PROJECT) ||
        (await listMods(serverDir, 'server', loader)).some((mod) => /^fabric-api[-_.+\d]/i.test(mod.name));
      if (!hasFabricApi) {
        const result = await installMod(serverDir, stage, sources.modrinth, { projectId: FABRIC_API_PROJECT, targets: ['server'] });
        for (const mod of result.installed) added.push({ name: mod.filename, indexed: true });
      }
    }
    const items = [{ kind: 'server' as const, source: geyserFile }, ...(floodgateFile ? [{ kind: 'server' as const, source: floodgateFile }] : [])];
    const saved: Saved = { version: 1, platform, files, groupAddress: null };
    await addModBatch(serverDir, items, () => writeSaved(serverDir, saved), loader);
    return { enabled: true, platform, files, groupAddress: null };
  } catch (error) {
    // Only roll back if no incomplete mod-install fence is active; otherwise leave explicit repair intact.
    const fenceClear = await assertModInstallComplete(serverDir).then(() => true, () => false);
    if (fenceClear) {
      for (const mod of added.reverse()) await removeIndexed(serverDir, mod.name, loader).catch(() => undefined);
    }
    throw error;
  } finally { await rm(stage, { recursive: true, force: true }); }
}

/** Remove Geyser, Floodgate and their config folders. Fabric API stays: other mods often need it too. */
export async function disableBedrock(serverDir: string): Promise<BedrockState> {
  await assertModInstallComplete(serverDir);
  const current = await readBedrock(serverDir);
  if (!current.enabled) return current;
  // Removing files is always checked against the platform recorded at install time, not a later loader change.
  const installLoader = (current.platform === 'spigot' ? 'paper' : current.platform!) as ModLoader;
  const directory = modsDirectory(serverDir, 'server', installLoader);
  for (const file of current.files) {
    if (file.source === 'modrinth') await removeIndexed(serverDir, file.name, installLoader);
    else await rm(path.join(directory, file.name), { force: true });
  }
  for (const relative of CONFIG_DIRS[current.platform!]) {
    const folder = path.join(serverDir, ...relative.split('/'));
    const stat = await lstat(folder).catch(() => null);
    if (stat && (stat.isDirectory() || stat.isSymbolicLink())) await rm(folder, { recursive: true, force: true });
  }
  for (const parent of ['config']) {
    const folder = path.join(serverDir, parent);
    if ((await readdir(folder).catch(() => null))?.length === 0) await rm(folder, { recursive: true, force: true });
  }
  await rm(path.join(serverDir, BEDROCK_FILE), { force: true });
  return { ...OFF, files: [] };
}

// ---------------------------------------------------------------- launch: Geyser's UDP port

/** Whether a launch executable is Java itself (java, javaw, java.exe, javaw.exe). */
export function launchesJava(executable: string): boolean {
  return /^javaw?(?:\.exe)?$/i.test(path.basename(executable.replaceAll('\\', '/')));
}

const JVM_VALUE_FLAGS = new Set([
  '--add-opens', '--add-exports', '--add-modules', '--add-reads',
  '--upgrade-module-path', '--limit-modules', '--patch-module',
  '-cp', '-classpath', '--class-path', '-p', '--module-path',
]);
const LAUNCH_TERMINATORS = new Set(['-jar', '-m', '--module', '--']);

/**
 * Geyser reads `-DgeyserUdpPort` at start (GeyserImpl); it goes before the launcher (`-jar`, an `@argfile` or
 * the main class), skipping value-taking JVM flags so flag/value pairs are never split, and never enters program arguments.
 * With a known non-Java `executable` (a test fixture) nothing is added.
 */
export function withBedrockPort(args: readonly string[], port: number | null, executable?: string): string[] {
  if (executable !== undefined && !launchesJava(executable)) return [...args];
  if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Invalid Bedrock port');
  let split = args.length;
  const jvm: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (LAUNCH_TERMINATORS.has(arg) || !arg.startsWith('-')) {
      split = i;
      break;
    }
    if (JVM_VALUE_FLAGS.has(arg)) {
      jvm.push(arg);
      if (i + 1 < args.length) jvm.push(args[++i]!);
      continue;
    }
    if (!arg.startsWith('-DgeyserUdpPort=')) jvm.push(arg);
  }
  return [...jvm, ...(port === null ? [] : [`-DgeyserUdpPort=${port}`]), ...args.slice(split)];
}

/** Whether nothing on this PC holds the UDP port (IPv4 wildcard, which is what Geyser binds). */
export function isUdpPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createSocket({ type: 'udp4', reuseAddr: false });
    socket.once('error', () => { socket.close(); resolve(false); });
    socket.bind({ port, address: '0.0.0.0', exclusive: true }, () => socket.close(() => resolve(true)));
  });
}

/**
 * Each world's own Bedrock port, derived from its Java port (distinct per world on a PC): 19132 for a world on 25565,
 * 19133 for 25566, and so on. A world's public Bedrock tunnel keeps pointing at its own port, so while another world
 * runs, the first world's Bedrock address can never lead into it.
 */
export function preferredBedrockPort(javaPort: unknown): number {
  if (!Number.isInteger(javaPort) || (javaPort as number) < 1 || (javaPort as number) > 65535) return DEFAULT_BEDROCK_PORT;
  return DEFAULT_BEDROCK_PORT + ((((javaPort as number) - 25565) % 256) + 256) % 256;
}

/** The world's own Bedrock port when free (19132 by default), otherwise the next free UDP port close to it. */
export async function chooseBedrockPort(isFree: (port: number) => Promise<boolean> = isUdpPortFree, preferred: number = DEFAULT_BEDROCK_PORT): Promise<number> {
  if (Number.isInteger(preferred) && preferred >= 1 && preferred <= 65535 && preferred !== DEFAULT_BEDROCK_PORT && await isFree(preferred)) return preferred;
  for (let port = DEFAULT_BEDROCK_PORT; port < DEFAULT_BEDROCK_PORT + 64; port++) if (await isFree(port)) return port;
  throw new Error(`No free UDP port near ${DEFAULT_BEDROCK_PORT} for Bedrock players. Close the program using it and start again.`);
}
