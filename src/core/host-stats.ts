import { cpus, freemem, totalmem } from 'node:os';

/**
 * Live statistics a hosting PC shares with its group while someone is viewing its server page. Numbers only: no
 * hostname, user name, path, address or process list ever travels in this record.
 */
export interface HostStats {
  /** Whole-machine CPU use, 0..100. Null until two readings give a delta. */
  cpuPercent: number | null;
  memoryUsedMiB: number | null;
  memoryTotalMiB: number | null;
  /** Resident memory of the hosted Minecraft server process. */
  serverMemoryMiB: number | null;
  playersOnline: number | null;
  playersMax: number | null;
  /** How long the hosted server process has been running. */
  uptimeSeconds: number | null;
}
export const HOST_STATS_KEYS: readonly (keyof HostStats)[] = Object.freeze(['cpuPercent', 'memoryUsedMiB', 'memoryTotalMiB', 'serverMemoryMiB', 'playersOnline', 'playersMax', 'uptimeSeconds']);

/** The host samples this often while viewed. */
export const HOST_STATS_INTERVAL_MS = 5000;
/** One viewer request keeps the host sampling this long; viewers ask again every few seconds while the page is open. */
export const HOST_STATS_DEMAND_MS = 20000;
/** The relay forwards at most one demand signal per host session in this window, however many viewers ask. */
export const HOST_STATS_SIGNAL_MS = 2000;

const MAX_MIB = 16 * 1024 * 1024; // 16 TiB
const MAX_PLAYERS = 100000;
const MAX_UPTIME = 10 * 365 * 86400;
const nullableNumber = (value: unknown, max: number, integer = false): boolean =>
  value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max && (!integer || Number.isSafeInteger(value)));

export function validHostStats(value: unknown): value is HostStats {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== [...HOST_STATS_KEYS].sort().join(',')) return false;
  return nullableNumber(record.cpuPercent, 100) && nullableNumber(record.memoryUsedMiB, MAX_MIB) && nullableNumber(record.memoryTotalMiB, MAX_MIB) &&
    nullableNumber(record.serverMemoryMiB, MAX_MIB) && nullableNumber(record.playersOnline, MAX_PLAYERS, true) &&
    nullableNumber(record.playersMax, MAX_PLAYERS, true) && nullableNumber(record.uptimeSeconds, MAX_UPTIME, true);
}

/** Whole-machine CPU use from successive os.cpus() readings. */
export class MachineCpu {
  private previous: { idle: number; total: number; at: number } | null = null;
  /**
   * `maxGapMs`: a reading taken longer than this after the previous one only starts a new measurement. Otherwise
   * the first number of a new viewing session would be the average since the last one (minutes or hours ago).
   */
  constructor(private readonly read: () => Array<{ times: Record<string, number> }> = cpus, private readonly now: () => number = Date.now, private readonly maxGapMs = 3 * HOST_STATS_INTERVAL_MS) {}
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

export function machineMemory(): { memoryUsedMiB: number | null; memoryTotalMiB: number | null } {
  const total = totalmem(), free = freemem();
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(free) || free < 0) return { memoryUsedMiB: null, memoryTotalMiB: null };
  return { memoryUsedMiB: Math.round(Math.max(0, total - free) / 1048576), memoryTotalMiB: Math.round(total / 1048576) };
}

/** Rounds and clamps a raw sample into the exact shared shape; anything not measurable becomes null. */
export function hostStatsRecord(input: { cpuPercent: number | null; memoryUsedMiB: number | null; memoryTotalMiB: number | null; serverMemoryMiB: number | null; playersOnline: number | null; playersMax: number | null; uptimeSeconds: number | null }): HostStats {
  const n = (value: number | null, max: number, digits = 0): number | null => {
    if (value === null || typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
    const scale = 10 ** digits;
    return Math.min(max, Math.round(value * scale) / scale);
  };
  const int = (value: number | null, max: number): number | null => { const v = n(value, max); return v === null ? null : Math.round(v); };
  return {
    cpuPercent: n(input.cpuPercent, 100, 1), memoryUsedMiB: int(input.memoryUsedMiB, MAX_MIB), memoryTotalMiB: int(input.memoryTotalMiB, MAX_MIB),
    serverMemoryMiB: int(input.serverMemoryMiB, MAX_MIB), playersOnline: int(input.playersOnline, MAX_PLAYERS), playersMax: int(input.playersMax, MAX_PLAYERS),
    uptimeSeconds: int(input.uptimeSeconds, MAX_UPTIME),
  };
}
