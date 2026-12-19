import { cpus, freemem, totalmem } from 'node:os';
import { readFileSync } from 'node:fs';

/**
 * Live statistics a hosting PC shares with its group while someone is viewing its server page. Numbers only: no
 * hostname, user name, path, address or process list ever travels in this record.
 */
export interface HostStats {
  /** Whole-machine CPU use, 0..100. Null until two readings give a delta. */
  cpuPercent: number | null;
  memoryUsedMiB: number | null;
  memoryTotalMiB: number | null;
  /** Resident memory of the hosted Minecraft server process tree. */
  serverMemoryMiB: number | null;
  playersOnline: number | null;
  playersMax: number | null;
  /** How long the hosted server process has been running. */
  uptimeSeconds: number | null;
}
export const HOST_STATS_KEYS: readonly (keyof HostStats)[] = Object.freeze(['cpuPercent', 'memoryUsedMiB', 'memoryTotalMiB', 'serverMemoryMiB', 'playersOnline', 'playersMax', 'uptimeSeconds']);

/**
 * The full live picture, the same for a server hosted on this PC and one hosted by a group member. `HostStats` stays
 * the original seven numbers older apps and relays understand; these four are added on top.
 */
export interface LiveStats extends HostStats {
  /** The Minecraft server's process tree as a share of the WHOLE PC (all logical cores), 0..100. */
  serverCpuPercent: number | null;
  /** The configured maximum heap (-Xmx) the server memory is measured against. */
  serverMemoryMaxMiB: number | null;
  /** Ticks per second reported by the server itself (20 is full speed). */
  tps: number | null;
  /** Milliseconds per tick reported by the server itself (under 50 keeps up). */
  mspt: number | null;
}
/** Fixed order: the compact frame is positional. Append only, never reorder. */
export const LIVE_STATS_KEYS: readonly (keyof LiveStats)[] = Object.freeze([...HOST_STATS_KEYS, 'serverCpuPercent', 'serverMemoryMaxMiB', 'tps', 'mspt']);

/** The host samples this often while viewed. */
export const HOST_STATS_INTERVAL_MS = 1000;
/** One viewer request keeps the host sampling this long; viewers ask again every second or so while the page is open. */
export const HOST_STATS_DEMAND_MS = 8000;
/** The relay forwards at most one demand signal per host session in this window, however many viewers ask. */
export const HOST_STATS_SIGNAL_MS = 2000;
/** The relay answers each viewer's live-stats request at most this often (viewers poll about once a second). */
export const HOST_STATS_MIN_ASK_MS = 300;
/** While someone watches, the server is asked for its tick speed (TPS/MSPT) this often; nobody watching, never. */
export const TICK_PROBE_INTERVAL_MS = 5000;

const MAX_MIB = 16 * 1024 * 1024; // 16 TiB
const MAX_PLAYERS = 100000;
const MAX_UPTIME = 10 * 365 * 86400;
const MAX_MSPT = 60000;
const nullableNumber = (value: unknown, max: number, integer = false): boolean =>
  value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max && (!integer || Number.isSafeInteger(value)));

export function validHostStats(value: unknown): value is HostStats {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== [...HOST_STATS_KEYS].sort().join(',')) return false;
  return validNumbers(record);
}

function validNumbers(record: Record<string, unknown>): boolean {
  return nullableNumber(record.cpuPercent, 100) && nullableNumber(record.memoryUsedMiB, MAX_MIB) && nullableNumber(record.memoryTotalMiB, MAX_MIB) &&
    nullableNumber(record.serverMemoryMiB, MAX_MIB) && nullableNumber(record.playersOnline, MAX_PLAYERS, true) &&
    nullableNumber(record.playersMax, MAX_PLAYERS, true) && nullableNumber(record.uptimeSeconds, MAX_UPTIME, true);
}

export function validLiveStats(value: unknown): value is LiveStats {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== [...LIVE_STATS_KEYS].sort().join(',')) return false;
  return validNumbers(record) && nullableNumber(record.serverCpuPercent, 100) && nullableNumber(record.serverMemoryMaxMiB, MAX_MIB, true) &&
    nullableNumber(record.tps, 20) && nullableNumber(record.mspt, MAX_MSPT);
}

/** The positional compact frame (about 60 bytes instead of about 250). */
export function encodeLiveStats(stats: LiveStats): Array<number | null> {
  return LIVE_STATS_KEYS.map((key) => stats[key]);
}

export function decodeLiveStats(value: unknown): LiveStats | null {
  if (!Array.isArray(value) || value.length !== LIVE_STATS_KEYS.length) return null;
  const record = Object.fromEntries(LIVE_STATS_KEYS.map((key, index) => [key, value[index]]));
  return validLiveStats(record) ? record : null;
}

/** The original seven numbers, for older relays and viewers. */
export function legacyHostStats(stats: LiveStats | HostStats): HostStats {
  return { cpuPercent: stats.cpuPercent, memoryUsedMiB: stats.memoryUsedMiB, memoryTotalMiB: stats.memoryTotalMiB, serverMemoryMiB: stats.serverMemoryMiB,
    playersOnline: stats.playersOnline, playersMax: stats.playersMax, uptimeSeconds: stats.uptimeSeconds };
}

/** An older host shares only the seven numbers: the rest is unknown, never zero. */
export function liveFromLegacy(stats: HostStats): LiveStats {
  return { ...legacyHostStats(stats), serverCpuPercent: null, serverMemoryMaxMiB: null, tps: null, mspt: null };
}

/** Logical processors on this PC (what Task Manager divides by). */
export function logicalCores(): number | null {
  const count = cpus().length;
  return Number.isSafeInteger(count) && count > 0 ? count : null;
}

/** A process's CPU as a percent of ONE core (may exceed 100) turned into its share of the whole PC, 0..100. */
export function serverCpuShare(perCorePercent: number | null, cores: number | null): number | null {
  if (typeof perCorePercent !== 'number' || !Number.isFinite(perCorePercent) || perCorePercent < 0) return null;
  if (typeof cores !== 'number' || !Number.isSafeInteger(cores) || cores <= 0) return null;
  return Math.round(Math.min(100, perCorePercent / cores) * 10) / 10;
}

const VALUE_OPTIONS = new Set(['-cp', '-classpath', '--class-path', '-p', '--module-path', '--add-modules', '--add-opens', '--add-exports', '--add-reads', '--upgrade-module-path', '--limit-modules']);
/** The JVM's maximum heap from launch arguments, in MiB: the last -Xmx before the main class or -jar (as java reads it). */
export function parseMaxHeapMiB(args: readonly string[] | undefined | null): number | null {
  if (!Array.isArray(args)) return null;
  let found: number | null = null;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (typeof arg !== 'string' || arg === '-jar') break;
    if (VALUE_OPTIONS.has(arg)) { index++; continue; }
    if (!arg.startsWith('-') && !arg.startsWith('@')) break;
    const match = /^-Xmx(\d{1,15})([kKmMgGtT]?)$/.exec(arg);
    if (!match) continue;
    const scale = { '': 1 / 1048576, k: 1 / 1024, m: 1, g: 1024, t: 1024 * 1024 }[match[2]!.toLowerCase() as '' | 'k' | 'm' | 'g' | 't'];
    const mib = Math.round(Number(match[1]) * scale);
    if (Number.isSafeInteger(mib) && mib > 0 && mib <= MAX_MIB) found = mib;
  }
  return found;
}

/** Whole-machine CPU use from successive os.cpus() readings. */
export class MachineCpu {
  private previous: { idle: number; total: number; at: number } | null = null;
  /**
   * `maxGapMs`: a reading taken longer than this after the previous one only starts a new measurement. Otherwise
   * the first number of a new viewing session would be the average since the last one (minutes or hours ago).
   */
  constructor(private readonly read: () => Array<{ times: Record<string, number> }> = cpus, private readonly now: () => number = Date.now, private readonly maxGapMs = 10_000) {}
  /** True when the next sample() can measure (a recent previous reading exists). */
  primed(): boolean { const at = this.now(); return !!this.previous && at >= this.previous.at && at - this.previous.at <= this.maxGapMs; }
  sample(): number | null {
    let idle = 0, total = 0;
    for (const core of this.read()) {
      for (const [kind, value] of Object.entries(core.times)) { if (Number.isFinite(value)) { total += value; if (kind === 'idle') idle += value; } }
    }
    const previous = this.previous, at = this.now();
    this.previous = { idle, total, at };
    if (!previous || total <= previous.total || at - previous.at > this.maxGapMs || at < previous.at) return null;
    const busy = 1 - (idle - previous.idle) / (total - previous.total);
    return Math.round(Math.min(1, Math.max(0, busy)) * 1000) / 10;
  }
}

/** Parse `MemAvailable` from Linux `/proc/meminfo` in bytes, or null when missing/malformed. */
export function parseLinuxMemAvailableBytes(meminfo: string): number | null {
  if (typeof meminfo !== 'string') return null;
  const match = /^MemAvailable:\s+(\d+)\s+kB\s*$/m.exec(meminfo);
  if (!match) return null;
  const kib = Number(match[1]);
  if (!Number.isSafeInteger(kib) || kib < 0) return null;
  const bytes = kib * 1024;
  return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
}

export function machineMemory(options?: {
  platform?: string;
  meminfo?: string | null;
  totalBytes?: number;
  freeBytes?: number;
}): { memoryUsedMiB: number | null; memoryTotalMiB: number | null } {
  const platform = options?.platform ?? process.platform;
  const total = options?.totalBytes ?? totalmem();
  const free = options?.freeBytes ?? freemem();
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(free) || free < 0) {
    return { memoryUsedMiB: null, memoryTotalMiB: null };
  }
  let available = free;
  if (platform === 'linux') {
    let info = options?.meminfo;
    if (info === undefined) {
      try { info = readFileSync('/proc/meminfo', 'utf8'); } catch { info = null; }
    }
    const parsed = typeof info === 'string' ? parseLinuxMemAvailableBytes(info) : null;
    if (parsed !== null) available = parsed;
  }
  return { memoryUsedMiB: Math.round(Math.max(0, total - available) / 1048576), memoryTotalMiB: Math.round(total / 1048576) };
}

const round = (value: number | null | undefined, max: number, digits = 0): number | null => {
  if (value === null || value === undefined || typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  const scale = 10 ** digits;
  return Math.min(max, Math.round(value * scale) / scale);
};
const int = (value: number | null | undefined, max: number): number | null => { const v = round(value, max); return v === null ? null : Math.round(v); };

/** Rounds and clamps a raw sample into the exact shared shape; anything not measurable becomes null. */
export function hostStatsRecord(input: { cpuPercent: number | null; memoryUsedMiB: number | null; memoryTotalMiB: number | null; serverMemoryMiB: number | null; playersOnline: number | null; playersMax: number | null; uptimeSeconds: number | null }): HostStats {
  return {
    cpuPercent: round(input.cpuPercent, 100, 1), memoryUsedMiB: int(input.memoryUsedMiB, MAX_MIB), memoryTotalMiB: int(input.memoryTotalMiB, MAX_MIB),
    serverMemoryMiB: int(input.serverMemoryMiB, MAX_MIB), playersOnline: int(input.playersOnline, MAX_PLAYERS), playersMax: int(input.playersMax, MAX_PLAYERS),
    uptimeSeconds: int(input.uptimeSeconds, MAX_UPTIME),
  };
}

/** The same rounding for the full live record. */
export function liveStatsRecord(input: Partial<Record<keyof LiveStats, number | null>>): LiveStats {
  const base = hostStatsRecord({ cpuPercent: input.cpuPercent ?? null, memoryUsedMiB: input.memoryUsedMiB ?? null, memoryTotalMiB: input.memoryTotalMiB ?? null,
    serverMemoryMiB: input.serverMemoryMiB ?? null, playersOnline: input.playersOnline ?? null, playersMax: input.playersMax ?? null, uptimeSeconds: input.uptimeSeconds ?? null });
  return { ...base, serverCpuPercent: round(input.serverCpuPercent, 100, 1), serverMemoryMaxMiB: int(input.serverMemoryMaxMiB, MAX_MIB),
    tps: round(input.tps, 20, 1), mspt: round(input.mspt, MAX_MSPT, 1) };
}
