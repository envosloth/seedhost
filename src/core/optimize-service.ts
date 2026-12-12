/**
 * Optimize's I/O: reading this PC's hardware, measuring a server on a throwaway copy, and the Undo record that lets
 * Optimize be taken back byte for byte. Electron-free; the application decides when each runs.
 */
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, cp, lstat, mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { availableParallelism, cpus, freemem, totalmem } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { ServerProcess } from './launcher.js';
import { ServerMetrics } from './server-metrics.js';
import { loadManifest } from './snapshots.js';
import { compareGameVersions } from './server-upgrade.js';
import { readPropertyValues } from './server-properties.js';
import { parseSprintReport, type BenchmarkReading, type DiskKind, type OptimizeHardware } from './server-optimize.js';
import { windowsPowerShellPath } from './windows-probe.js';

const run = promisify(execFile);

// ---------------------------------------------------------------------------------------------- hardware

const diskCache = new Map<string, DiskKind>();

/** SSD or hard drive under `dir` (Windows: the physical disk of its drive letter; Linux: the block device). */
export async function detectDiskKind(dir: string): Promise<DiskKind> {
  try {
    if (process.platform === 'win32') {
      const letter = /^([A-Za-z]):/.exec(path.resolve(dir))?.[1]?.toUpperCase();
      if (!letter) return 'unknown';
      const cached = diskCache.get(letter);
      if (cached) return cached;
      const script = `$ErrorActionPreference='Stop';$n=(Get-Partition -DriveLetter ${letter}).DiskNumber;$d=Get-PhysicalDisk|Where-Object{$_.DeviceId -eq [string]$n}|Select-Object -First 1;[string]$d.MediaType+'|'+[string]$d.BusType`;
      const { stdout } = await run(windowsPowerShellPath(process.env.SystemRoot), ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000 });
      const [media, bus] = stdout.trim().split('|');
      const kind: DiskKind = /SSD|^4$/i.test(media ?? '') || /NVMe|^17$/i.test(bus ?? '') ? 'ssd' : /HDD|^3$/i.test(media ?? '') ? 'hdd' : 'unknown';
      diskCache.set(letter, kind);
      return kind;
    }
    if (process.platform === 'linux') {
      const { stdout } = await run('findmnt', ['-no', 'SOURCE', '-T', path.resolve(dir)], { timeout: 5000 });
      const device = path.basename(stdout.trim().split('[')[0]!);
      if (!/^[A-Za-z0-9_-]+$/.test(device)) return 'unknown';
      for (const candidate of [`/sys/class/block/${device}/queue/rotational`, `/sys/class/block/${device}/../queue/rotational`]) {
        const value = await readFile(candidate, 'utf8').catch(() => null);
        if (value !== null) return value.trim() === '0' ? 'ssd' : 'hdd';
      }
    }
  } catch { /* unknown */ }
  return 'unknown';
}

/** This PC's readings for the plan: CPU threads, total and free memory, the disk the world is on, and Java. */
export async function probeHardware(serverDir: string, javaMajor: number | null): Promise<OptimizeHardware> {
  const cores = typeof availableParallelism === 'function' ? availableParallelism() : cpus().length;
  return {
    logicalCores: cores > 0 ? cores : null,
    totalMiB: Math.floor(totalmem() / 1048576) || null,
    freeMiB: Math.floor(freemem() / 1048576) || null,
    disk: await detectDiskKind(serverDir),
    javaMajor,
    cpuModel: cpus()[0]?.model?.trim().slice(0, 120) ?? null,
  };
}

// ---------------------------------------------------------------------------------------------- what changed

/** The world folders (never read for Optimize's changes; never put back by Undo). */
export async function worldFolders(serverDir: string): Promise<Set<string>> {
  const level = readPropertyValues(await readFile(path.join(serverDir, 'server.properties'), 'utf8').catch(() => ''), ['level-name'])['level-name'] || 'world';
  const names = new Set([level, `${level}_nether`, `${level}_the_end`]);
  for (const entry of await readdir(serverDir, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory() && await lstat(path.join(serverDir, entry.name, 'level.dat')).then(() => true, () => false)) names.add(entry.name);
  }
  return names;
}

const SKIPPED_TOP = new Set(['logs', 'crash-reports', 'debug', '.seedhost-optimize', 'mods-turned-off']);
export type TreeStat = Map<string, { size: number; mtimeMs: number }>;

/** Size and time of every file except the world, logs and Optimize's own record. */
export async function statTree(serverDir: string): Promise<TreeStat> {
  const skip = new Set([...SKIPPED_TOP, ...await worldFolders(serverDir)]);
  const out: TreeStat = new Map();
  async function walk(sub: string): Promise<void> {
    for (const entry of await readdir(path.join(serverDir, sub), { withFileTypes: true })) {
      const rel = sub ? `${sub}/${entry.name}` : entry.name;
      if (!sub && skip.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await walk(rel);
      else if (entry.isFile()) { const st = await lstat(path.join(serverDir, rel)); out.set(rel, { size: st.size, mtimeMs: st.mtimeMs }); }
    }
  }
  await walk('');
  return out;
}

export function changedPaths(before: TreeStat, after: TreeStat): string[] {
  const all = new Set([...before.keys(), ...after.keys()]);
  return [...all].filter(rel => {
    const a = before.get(rel), b = after.get(rel);
    return !a || !b || a.size !== b.size || a.mtimeMs !== b.mtimeMs;
  }).sort();
}

async function sha256File(file: string): Promise<string | null> {
  try {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    return hash.digest('hex');
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}

export const UNDO_DIR = '.seedhost-optimize';
export interface WorldUndoFile { path: string; existed: boolean; afterHash: string | null }
export interface WorldUndoRecord {
  version: 1;
  at: number;
  switchedToFabric: boolean;
  /** Projects Optimize added (for the mod list when it was changed by hand since). */
  modsAdded: string[];
  /** server.properties keys Optimize set: [before (null = absent), after]. */
  properties: Record<string, [string | null, string]>;
  /** The mod list's target before Optimize. */
  previousTarget: unknown;
  files: WorldUndoFile[];
  summary: string | null;
  loader?: string | null;
  gameVersion?: string | null;
}

const safeRel = (rel: string) => typeof rel === 'string' && rel.length > 0 && rel.length < 1024 && !rel.split('/').some(part => !part || part === '.' || part === '..') && !/[\\:\u0000]/.test(rel);

/**
 * Keep what Optimize is about to leave changed: each changed file's previous bytes (from the backup taken first, checked
 * against its hash) and the hash it has now. The record travels with the world, so any PC in a group can undo it;
 * it never holds a PC's own launch settings.
 */
export async function writeWorldUndo(serverDir: string, storeDir: string, backupId: string, changed: readonly string[], meta: Omit<WorldUndoRecord, 'version' | 'files'>): Promise<WorldUndoRecord> {
  const manifest = await loadManifest(storeDir, backupId);
  const inBackup = new Map(manifest.files.map(file => [file.path, file]));
  const dir = path.join(serverDir, UNDO_DIR);
  await rm(dir, { recursive: true, force: true });
  await mkdir(path.join(dir, 'before'), { recursive: true });
  const files: WorldUndoFile[] = [];
  for (const rel of changed) {
    if (!safeRel(rel)) throw new Error('Unsafe path in Optimize’s change list');
    const previous = inBackup.get(rel);
    if (previous) {
      const target = path.join(dir, 'before', ...rel.split('/'));
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(path.join(storeDir, 'objects', previous.hash), target);
      if (await sha256File(target) !== previous.hash) throw new Error(`The backup copy of ${rel} doesn’t match; Optimize was stopped before changing it.`);
    }
    files.push({ path: rel, existed: Boolean(previous), afterHash: await sha256File(path.join(serverDir, ...rel.split('/'))) });
  }
  const record: WorldUndoRecord = { version: 1, files, ...meta };
  await writeFile(path.join(dir, 'undo.json'), JSON.stringify(record, null, 2), 'utf8');
  return record;
}

export async function readWorldUndo(serverDir: string): Promise<WorldUndoRecord | null> {
  const text = await readFile(path.join(serverDir, UNDO_DIR, 'undo.json'), 'utf8').catch(() => null);
  if (text === null) return null;
  const record = JSON.parse(text) as WorldUndoRecord;
  if (record?.version !== 1 || !Array.isArray(record.files) || record.files.some(file => !safeRel(file.path))) throw new Error('Optimize’s undo record is damaged; restore the “Before optimizing” backup instead.');
  return record;
}

async function atomicWrite(file: string, data: Buffer | string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.seedhost-${randomUUID()}.tmp`;
  try { await writeFile(temporary, data); await rename(temporary, file); }
  finally { await rm(temporary, { force: true }).catch(() => undefined); }
}

async function removeEmptyParents(serverDir: string, rel: string): Promise<void> {
  const parts = rel.split('/').slice(0, -1);
  while (parts.length) {
    const dir = path.join(serverDir, ...parts);
    if ((await readdir(dir).catch(() => ['x'])).length) return;
    await rmdir(dir).catch(() => undefined);
    parts.pop();
  }
}

/**
 * Put back every file Optimize changed. A file still exactly as Optimize left it gets its previous bytes back (or is
 * removed when Optimize added it). One changed since: server.properties gets back only the values Optimize set and
 * still has; the mod list drops only Optimize's mods; anything else is kept as it is now and listed.
 */
export async function undoWorld(serverDir: string, record: WorldUndoRecord, patchProperties: (text: string, patch: Record<string, string>) => string): Promise<{ restored: number; kept: string[] }> {
  let restored = 0;
  const kept: string[] = [];
  const before = (rel: string) => path.join(serverDir, UNDO_DIR, 'before', ...rel.split('/'));
  for (const file of record.files) {
    const target = path.join(serverDir, ...file.path.split('/'));
    const now = await sha256File(target);
    if (now === file.afterHash) {
      if (file.existed) await atomicWrite(target, await readFile(before(file.path)));
      else if (now !== null) { await rm(target, { force: true }); await removeEmptyParents(serverDir, file.path); }
      restored++;
      continue;
    }
    if (now === null) { if (!file.existed) restored++; else kept.push(file.path); continue; }
    if (file.path === 'server.properties') {
      const text = await readFile(target, 'utf8');
      const current = readPropertyValues(text, Object.keys(record.properties));
      const patch: Record<string, string> = {};
      for (const [key, [from, to]] of Object.entries(record.properties)) if (current[key] === to && from !== null) patch[key] = from;
      const absent = Object.entries(record.properties).filter(([key, [from, to]]) => from === null && current[key] === to).map(([key]) => key);
      let next = Object.keys(patch).length ? patchProperties(text, patch) : text;
      if (absent.length) next = next.split(/(?<=\r\n|\n)/).filter(line => !absent.some(key => new RegExp(`^${key.replace(/[.-]/g, '\\$&')}\\s*[=:]`).test(line))).join('');
      if (next !== text) await atomicWrite(target, next);
      restored++;
      continue;
    }
    if (file.path === 'seedhost-mods.json') {
      const index = JSON.parse(await readFile(target, 'utf8')) as { mods?: Array<{ source?: { projectId?: string } }>; target?: unknown };
      const added = new Set(record.modsAdded);
      const next = { ...index, mods: (index.mods ?? []).filter(mod => !added.has(String(mod.source?.projectId ?? ''))), ...(record.switchedToFabric ? { target: record.previousTarget } : {}) };
      await atomicWrite(target, JSON.stringify(next));
      restored++;
      continue;
    }
    kept.push(file.path);
  }
  if (record.switchedToFabric) await rm(path.join(serverDir, '.fabric'), { recursive: true, force: true }).catch(() => undefined);
  await rm(path.join(serverDir, UNDO_DIR), { recursive: true, force: true });
  return { restored, kept };
}

// ---------------------------------------------------------------------------------------------- this PC's record

export interface PcOptimizeRecord {
  version: 1;
  at: number;
  serverId: string;
  previousProfile: { executable: string; args: string[]; startTimeoutSeconds: number; stopTimeoutSeconds: number };
  appliedArgs: string[];
  summary: string | null;
  before: BenchmarkReading | null;
  after: BenchmarkReading | null;
  loader?: string | null;
  gameVersion?: string | null;
}
const pcRecordFile = (root: string, serverId: string) => path.join(root, 'optimize', `${serverId}.json`);
export async function readPcRecord(root: string, serverId: string): Promise<PcOptimizeRecord | null> {
  const text = await readFile(pcRecordFile(root, serverId), 'utf8').catch(() => null);
  if (text === null) return null;
  const record = JSON.parse(text) as PcOptimizeRecord;
  return record?.version === 1 && record.serverId === serverId && Array.isArray(record.previousProfile?.args) ? record : null;
}
export async function writePcRecord(root: string, record: PcOptimizeRecord): Promise<void> {
  await atomicWrite(pcRecordFile(root, record.serverId), JSON.stringify(record, null, 2));
}
export async function removePcRecord(root: string, serverId: string): Promise<void> {
  await rm(pcRecordFile(root, serverId), { force: true });
}

// ---------------------------------------------------------------------------------------------- benchmark

/** A free loopback TCP port picked by the OS (never a fixed Minecraft port). */
export async function freeLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()); });
  const port = (server.address() as { port: number }).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

function setProperties(text: string, values: Record<string, string>): string {
  const keys = Object.keys(values);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r\n|\n|\r/).filter(line => !keys.some(key => new RegExp(`^\\s*${key.replace(/[.-]/g, '\\$&')}\\s*[=:]`).test(line)));
  while (lines.at(-1) === '') lines.pop();
  return [...lines, ...keys.map(key => `${key}=${values[key]}`)].join(eol) + eol;
}

const BEDROCK_BRIDGE = /geyser|floodgate/i;
export const BENCHMARK_LEVEL = 'seedhost-benchmark';
export const SPRINT_SINCE = '1.20.3';

export interface BenchmarkOptions {
  serverDir: string;
  scratchParent: string;
  executable: string;
  args: readonly string[];
  gameVersion: string | null;
  startTimeoutMs: number;
  stopTimeoutMs: number;
  /** Server output, for the log. */
  onLine?: (line: string) => void;
  /** Tests: look at the copy before it is removed. */
  beforeCleanup?: (copyDir: string) => Promise<void>;
  sampleMemoryMiB?: (pid: number) => Promise<number | null>;
  mobs?: number;
  /** Tests: measure the prepared copy some other way (the copy is still made and removed). */
  runServer?: (copyDir: string) => Promise<BenchmarkReading>;
}

/**
 * Measure a server the same way before and after Optimize: a copy of its files (mods, configs, launch files) on a
 * fresh test world with a fixed seed, on a free loopback port, so the real world, its port and its players are never
 * touched. Reports the time to "Done", the average milliseconds per tick of a `/tick sprint` while chunks generate and
 * a herd of mobs moves (Minecraft 1.20.3+), and the Java process's memory at the end. The copy is always removed.
 */
export async function runBenchmark(options: BenchmarkOptions): Promise<BenchmarkReading & { tps: number | null }> {
  const copy = path.join(options.scratchParent, `seedhost-benchmark-${randomUUID()}`);
  const worlds = await worldFolders(options.serverDir);
  const source = path.resolve(options.serverDir);
  let process_: ServerProcess | null = null;
  try {
    await cp(source, copy, {
      recursive: true, errorOnExist: false, force: true, verbatimSymlinks: true,
      filter: (from: string) => {
        const rel = path.relative(source, from).split(path.sep);
        if (!rel[0]) return true;
        if (rel.length === 1 ? SKIPPED_TOP.has(rel[0]) || worlds.has(rel[0]) : false) return false;
        if ((rel[0] === 'mods' || rel[0] === 'plugins') && BEDROCK_BRIDGE.test(rel.at(-1)!)) return false;
        return true;
      },
    });
    const propertiesFile = path.join(copy, 'server.properties');
    const port = await freeLoopbackPort();
    await writeFile(propertiesFile, setProperties(await readFile(propertiesFile, 'utf8').catch(() => ''), {
      'level-name': BENCHMARK_LEVEL, 'level-seed': 'seedhost', 'server-port': String(port), 'server-ip': '127.0.0.1',
      'enable-rcon': 'false', 'enable-query': 'false', 'management-server-enabled': 'false', 'white-list': 'false',
    }));
    if (options.runServer) return { ...await options.runServer(copy), tps: null };
    const lines: string[] = [];
    const waiters = new Set<{ test: (line: string) => boolean; resolve: (line: string) => void }>();
    const server = new ServerProcess({ executable: options.executable, args: [...options.args], cwd: copy, startTimeoutMs: options.startTimeoutMs, stopTimeoutMs: options.stopTimeoutMs });
    process_ = server;
    server.on('line', (line: string) => {
      options.onLine?.(line);
      lines.push(line); if (lines.length > 200) lines.shift();
      for (const waiter of [...waiters]) if (waiter.test(line)) { waiters.delete(waiter); waiter.resolve(line); }
    });
    const waitFor = (test: (line: string) => boolean, timeoutMs: number) => new Promise<string | null>(resolve => {
      const waiter = { test, resolve: (line: string) => { clearTimeout(timer); resolve(line); } };
      const timer = setTimeout(() => { waiters.delete(waiter); resolve(null); }, timeoutMs);
      waiters.add(waiter);
    });
    const started = performance.now();
    await server.start();
    const startSeconds = Math.round((performance.now() - started) / 100) / 10;
    let mspt: number | null = null, tps: number | null = null;
    const sample = options.sampleMemoryMiB ?? (async (pid: number) => (await new ServerMetrics().sample(pid)).memoryMiB);
    if (options.gameVersion && compareGameVersions(options.gameVersion, SPRINT_SINCE) >= 0) {
      const send = (command: string) => server.sendCommand(command);
      const mobs = options.mobs ?? 200;
      send('forceload add -64 -64 63 63');
      await delay(1000);
      for (let i = 0; i < mobs; i++) send(`summon minecraft:${i % 4 === 0 ? 'villager' : i % 2 ? 'cow' : 'sheep'} 0 300 0 {NoGravity:1b}`);
      send('spreadplayers 0 0 2 56 false @e[type=!minecraft:player]');
      send('execute as @e[type=!minecraft:player] run data merge entity @s {NoGravity:0b}');
      const sprint = async (ticks: number) => {
        const report = waitFor(line => parseSprintReport(line) !== null, 240000);
        send(`tick sprint ${ticks}`);
        return parseSprintReport((await report) ?? '');
      };
      await sprint(200); // warm-up: the JIT, the mobs settling, the first chunks
      send('forceload add 256 256 383 383'); // new chunks to generate during the measured run
      const measured = await sprint(600);
      if (measured) { mspt = measured.mspt; tps = measured.tps; }
    } else {
      await delay(5000);
    }
    const memoryMiB = server.pid !== undefined ? await sample(server.pid).catch(() => null) : null;
    await server.stop().catch(async () => { await server.forceStop().catch(() => undefined); });
    process_ = null;
    return { startSeconds, mspt, tps, memoryMiB };
  } finally {
    if (process_) await process_.forceStop().catch(() => undefined);
    await options.beforeCleanup?.(copy).catch(() => undefined);
    for (let attempt = 0; attempt < 10; attempt++) {
      try { await rm(copy, { recursive: true, force: true }); break; }
      catch { await delay(500); }
    }
  }
}
