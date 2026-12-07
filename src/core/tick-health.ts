export type TickHealthStatus = 'offline' | 'healthy' | 'lagging' | 'overloaded';

export interface TickHealthSample {
  status: TickHealthStatus;
  tps1m: number | null;
  tps5m: number | null;
  tps15m: number | null;
  mspt: number | null;
  overloadCount5m: number;
  lastOverloadMs: number | null;
  lastOverloadAt: number | null;
  sampledAt: number | null;
}

const OVERLOAD_WINDOW_MS = 5 * 60 * 1000;

function clampTps(value: number): number {
  return Math.round(Math.max(0, Math.min(20, value)) * 10) / 10;
}

function clampMspt(value: number): number {
  return Math.round(Math.max(0, Math.min(60_000, value)) * 10) / 10;
}

/**
 * Passive + on-demand tick health tracker fed by server stdout lines.
 * Parses Vanilla /tick query, Paper/Spigot/Purpur /tps, Spark/Carpet summaries, and overload warnings.
 */
export class TickHealthTracker {
  private tps1m: number | null = null;
  private tps5m: number | null = null;
  private tps15m: number | null = null;
  private mspt: number | null = null;
  private sampledAt: number | null = null;
  private overloads: Array<{ at: number; ms: number }> = [];

  reset(): void {
    this.tps1m = null;
    this.tps5m = null;
    this.tps15m = null;
    this.mspt = null;
    this.sampledAt = null;
    this.overloads = [];
  }

  ingestLine(line: string, now = Date.now()): void {
    if (!line) return;
    // Strip Minecraft color codes (§a, etc.) and ANSI escapes.
    const clean = line.replace(/\[[0-9;]*m/g, '').replace(/§[0-9a-fk-or]/gi, '');

    // Standard Vanilla / Fabric / Paper overload warning.
    const overload = /Can't keep up!.*Running\s+(\d+)ms\s+or\s+(\d+)\s+ticks\s+behind/i.exec(clean);
    if (overload) {
      const ms = Number(overload[1]);
      if (Number.isFinite(ms) && ms >= 0) {
        this.overloads.push({ at: now, ms });
        this.pruneOverloads(now);
      }
      return;
    }

    // Paper / Purpur / Spigot `/tps`: "TPS from last 1m, 5m, 15m: *20.0, *20.0, *20.0"
    const tpsTriple = /TPS from last 1m,\s*5m,\s*15m:\s*\*?(\d+(?:\.\d+)?),\s*\*?(\d+(?:\.\d+)?),\s*\*?(\d+(?:\.\d+)?)/i.exec(clean);
    if (tpsTriple) {
      this.tps1m = clampTps(Number(tpsTriple[1]));
      this.tps5m = clampTps(Number(tpsTriple[2]));
      this.tps15m = clampTps(Number(tpsTriple[3]));
      this.sampledAt = now;
      return;
    }

    // Vanilla 1.20.3+ `/tick query`: "Average time per tick: 12.4ms"
    const avgTick = /Average time per tick:\s*(\d+(?:\.\d+)?)\s*ms/i.exec(clean);
    if (avgTick) {
      const mspt = Number(avgTick[1]);
      if (Number.isFinite(mspt) && mspt >= 0) {
        this.mspt = clampMspt(mspt);
        this.tps1m = clampTps(mspt <= 50 ? 20 : 1000 / mspt);
        this.sampledAt = now;
      }
      return;
    }

    // Paper `/mspt`: "Server tick times (avg/min/max) from last 5s, 1m, 5m:" followed by "◴ 12.3/4.1/25.0, ..."
    const paperMspt = /\b(\d+(?:\.\d+)?)\/\d+(?:\.\d+)?\/\d+(?:\.\d+)?,\s*(\d+(?:\.\d+)?)\/\d+(?:\.\d+)?\/\d+(?:\.\d+)?/.exec(clean);
    if (paperMspt) {
      const mspt = Number(paperMspt[2]);
      if (Number.isFinite(mspt) && mspt >= 0) {
        this.mspt = clampMspt(mspt);
        this.sampledAt = now;
      }
      return;
    }

    // Carpet / Spark style: "TPS: 20.0 MSPT: 14.2"
    const carpet = /TPS:\s*(\d+(?:\.\d+)?)\s+MSPT:\s*(\d+(?:\.\d+)?)/i.exec(clean);
    if (carpet) {
      this.tps1m = clampTps(Number(carpet[1]));
      this.mspt = clampMspt(Number(carpet[2]));
      this.sampledAt = now;
    }
  }

  private pruneOverloads(now: number): void {
    const cutoff = now - OVERLOAD_WINDOW_MS;
    while (this.overloads.length > 0 && this.overloads[0]!.at < cutoff) {
      this.overloads.shift();
    }
    if (this.overloads.length > 200) this.overloads.splice(0, this.overloads.length - 200);
  }

  snapshot(running: boolean, now = Date.now()): TickHealthSample {
    if (!running) {
      return { status: 'offline', tps1m: null, tps5m: null, tps15m: null, mspt: null, overloadCount5m: 0, lastOverloadMs: null, lastOverloadAt: null, sampledAt: null };
    }
    this.pruneOverloads(now);
    const last = this.overloads.at(-1) ?? null;
    const recentOverload = last !== null && now - last.at < 60_000;
    let status: TickHealthStatus = 'healthy';
    if ((this.tps1m !== null && this.tps1m < 15) || (this.mspt !== null && this.mspt > 75) || this.overloads.length >= 4 || (recentOverload && last!.ms >= 5000)) {
      status = 'overloaded';
    } else if ((this.tps1m !== null && this.tps1m < 18.5) || (this.mspt !== null && this.mspt > 50) || recentOverload) {
      status = 'lagging';
    }
    return {
      status,
      tps1m: this.tps1m,
      tps5m: this.tps5m,
      tps15m: this.tps15m,
      mspt: this.mspt,
      overloadCount5m: this.overloads.length,
      lastOverloadMs: last?.ms ?? null,
      lastOverloadAt: last?.at ?? null,
      sampledAt: this.sampledAt,
    };
  }
}
