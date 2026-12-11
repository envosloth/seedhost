/**
 * Optimize: one plan, sized to the PC that hosts the world and to the world itself. Pure planning helpers (no I/O
 * except the Modrinth client passed in); the application applies a plan safely (backup, test start, rollback, Undo).
 *
 * Every PC is planned from its own readings: a 2-thread 4 GB laptop on a hard drive and a 32-thread 64 GB workstation
 * get different memory, Java flags and distances. Readings that are missing leave the matching setting alone.
 */
import { adviseMemory } from './memory-advice.js';
import type { ModLoader, ModVersion } from './modrinth.js';

export type DiskKind = 'ssd' | 'hdd' | 'unknown';
export interface OptimizeHardware {
  logicalCores: number | null;
  totalMiB: number | null;
  freeMiB: number | null;
  disk: DiskKind;
  javaMajor: number | null;
  cpuModel?: string | null;
}
export type OptimizeTier = 'low' | 'medium' | 'high';

const positive = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;

/** low: little memory or 2 threads; high: 8+ threads and 16 GB; medium otherwise (and when nothing could be read). */
export function hardwareTier(hw: OptimizeHardware): OptimizeTier {
  const cores = positive(hw.logicalCores), total = positive(hw.totalMiB);
  if (cores === null && total === null) return 'medium';
  if ((total !== null && total < 7 * 1024) || (cores !== null && cores <= 2)) return 'low';
  if ((cores === null || cores >= 8) && (total === null || total >= 15 * 1024)) return 'high';
  return 'medium';
}

/** A big PC (16+ threads, 32 GB) keeps Minecraft's full simulation distance. */
function strongPC(hw: OptimizeHardware): boolean {
  return (positive(hw.logicalCores) ?? 0) >= 16 && (positive(hw.totalMiB) ?? 0) >= 31 * 1024;
}

const gbText = (mib: number) => mib >= 4 * 1024 ? String(Math.round(mib / 1024)) : (Math.round(mib / 1024 * 10) / 10).toString();

/** "12 threads · 16 GB · SSD · Java 25" — what the plan was sized for. */
export function describeHardware(hw: OptimizeHardware): string {
  const cores = positive(hw.logicalCores), total = positive(hw.totalMiB);
  if (cores === null && total === null) return 'Hardware not detected';
  const parts: string[] = [];
  if (cores !== null) parts.push(`${cores} thread${cores === 1 ? '' : 's'}`);
  if (total !== null) parts.push(`${gbText(total)} GB`);
  if (hw.disk === 'ssd') parts.push('SSD'); else if (hw.disk === 'hdd') parts.push('hard drive');
  const java = positive(hw.javaMajor);
  if (java !== null) parts.push(`Java ${java}`);
  return parts.join(' · ');
}

// ---------------------------------------------------------------------------------------------- server.properties

export interface PropertyChange {
  key: string;
  from: string | null;
  to: string;
  title: string;
  /** What players notice, in a few words; null when they notice nothing. */
  notice: string | null;
  /** A short data-safety caution shown with the change; null when there is none. */
  caution: string | null;
  /** The hover description. */
  hint: string;
}

const PROPERTY_DEFAULTS: Record<string, string> = { 'view-distance': '10', 'simulation-distance': '10', 'sync-chunk-writes': 'true', 'network-compression-threshold': '256', 'entity-broadcast-range-percentage': '100' };
const VIEW_CAP: Record<OptimizeTier, number> = { low: 8, medium: 9, high: 12 };
const SIM_CAP: Record<OptimizeTier, number> = { low: 5, medium: 6, high: 8 };
const isPluginServer = (loader: string | null) => loader === 'paper' || loader === 'purpur';

/** Lowers only what this PC needs lowered (never raises a setting), and says what players will notice. */
export function planProperties(hw: OptimizeHardware, props: Record<string, string | undefined>, loader: string | null): PropertyChange[] {
  const tier = hardwareTier(hw);
  const value = (key: string) => props[key] ?? PROPERTY_DEFAULTS[key]!;
  const whole = (key: string) => /^\d{1,3}$/.test(value(key)) ? Number(value(key)) : null;
  const changes: PropertyChange[] = [];
  const viewCap = Math.max(4, VIEW_CAP[tier] - (hw.disk === 'hdd' ? 2 : 0));
  const view = whole('view-distance');
  if (view !== null && view > viewCap) {
    changes.push({ key: 'view-distance', from: String(view), to: String(viewCap), title: `View distance ${view} → ${viewCap}`,
      notice: `Players see ${viewCap} chunks instead of ${view}`, caution: null, hint: 'Fewer chunks to load and send to each player.' });
  }
  const simCap = tier === 'high' && strongPC(hw) ? 10 : SIM_CAP[tier];
  const sim = whole('simulation-distance');
  if (sim !== null && sim > simCap) {
    changes.push({ key: 'simulation-distance', from: String(sim), to: String(simCap), title: `Simulation distance ${sim} → ${simCap}`,
      notice: `Farms and mobs past ${simCap} chunks pause`, caution: null, hint: 'Fewer chunks tick around each player: the biggest saving on most servers.' });
  }
  if (!isPluginServer(loader) && value('sync-chunk-writes') !== 'false') {
    changes.push({ key: 'sync-chunk-writes', from: props['sync-chunk-writes'] ?? null, to: 'false', title: 'Faster chunk saving',
      notice: null, caution: 'A power cut can lose the last few seconds', hint: 'Saves chunks without waiting on the disk, like Paper does.' });
  }
  if (value('network-compression-threshold') === '256') {
    changes.push({ key: 'network-compression-threshold', from: props['network-compression-threshold'] ?? null, to: '512', title: 'Less network compression work',
      notice: null, caution: null, hint: 'Skips compressing small packets, saving CPU time.' });
  }
  if (tier === 'low' && value('entity-broadcast-range-percentage') === '100') {
    changes.push({ key: 'entity-broadcast-range-percentage', from: props['entity-broadcast-range-percentage'] ?? null, to: '75', title: 'Entity view range 100% → 75%',
      notice: 'Mobs show up a little closer', caution: null, hint: 'Sends far-away mobs and items to players less often.' });
  }
  return changes;
}

// ---------------------------------------------------------------------------------------------- memory and Java

export interface MemoryPlan { fromMiB: number | null; toMiB: number; low: number; high: number; reason: string; note: string | null }

/**
 * This world's heap on THIS PC: kept when it is already in the recommended range, raised to the ideal when it is too
 * small, lowered to the top of the range when it is far more than the world needs or this PC can spare.
 * No reading of this PC's memory: null (memory is left alone).
 */
export function planMemory(hw: OptimizeHardware, world: { loader: string | null; modCount: number; modBytes: number; maxPlayers: number | null; viewDistance: number | null; currentHeapMiB: number | null }): MemoryPlan | null {
  const advice = adviseMemory({ totalMiB: positive(hw.totalMiB), freeMiB: positive(hw.freeMiB), loader: world.loader, modCount: world.modCount,
    modBytes: world.modBytes, maxPlayers: world.maxPlayers, viewDistance: world.viewDistance });
  if (!advice) return null;
  const current = positive(world.currentHeapMiB);
  const toMiB = current === null || current < advice.low ? advice.ideal : current > advice.high ? advice.high : current;
  return { fromMiB: current, toMiB, low: advice.low, high: advice.high, reason: advice.reason, note: advice.note };
}

export type JavaCollector = 'G1' | 'ZGC' | 'Shenandoah' | 'Parallel' | 'Serial';
const COLLECTOR_FLAGS: Record<string, JavaCollector> = { UseG1GC: 'G1', UseZGC: 'ZGC', UseShenandoahGC: 'Shenandoah', UseParallelGC: 'Parallel', UseSerialGC: 'Serial' };

/**
 * The garbage collector this PC's Java environment variables already choose for every Java program (JAVA_TOOL_OPTIONS,
 * JDK_JAVA_OPTIONS, _JAVA_OPTIONS), or null. Choosing a second one on the command line stops Java from starting.
 */
export function javaOptionsCollector(env: Record<string, string | undefined>): JavaCollector | null {
  let found: JavaCollector | null = null;
  for (const name of ['JAVA_TOOL_OPTIONS', 'JDK_JAVA_OPTIONS', '_JAVA_OPTIONS']) {
    for (const match of String(env[name] ?? '').matchAll(/-XX:\+(Use(?:G1|Z|Shenandoah|Parallel|Serial)GC)\b/g)) found = COLLECTOR_FLAGS[match[1]!] ?? found;
  }
  return found;
}

/**
 * G1 tuned for a Minecraft server (the widely used Aikar flags), sized to the heap. Not pre-touched: a home PC keeps
 * memory the server doesn't use yet. Java 25's compact object headers make every object smaller. When this PC's Java
 * options already choose another collector, it is kept (generational on Java 21–22 for ZGC) without G1-only tuning.
 */
export function optimizedJvmFlags(heapMiB: number, javaMajor: number | null, envCollector: JavaCollector | null = null): string[] {
  const big = heapMiB >= 12 * 1024;
  const java = positive(javaMajor) ?? 0;
  if (envCollector && envCollector !== 'G1') {
    return ['-XX:+DisableExplicitGC', '-XX:+PerfDisableSharedMem', ...(envCollector === 'ZGC' && java >= 21 && java < 23 ? ['-XX:+ZGenerational'] : []),
      ...(java >= 25 ? ['-XX:+UseCompactObjectHeaders'] : [])];
  }
  return [
    '-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=200', '-XX:+UnlockExperimentalVMOptions', '-XX:+DisableExplicitGC',
    `-XX:G1NewSizePercent=${big ? 40 : 30}`, `-XX:G1MaxNewSizePercent=${big ? 50 : 40}`, `-XX:G1HeapRegionSize=${big ? '16M' : '8M'}`,
    `-XX:G1ReservePercent=${big ? 15 : 20}`, '-XX:G1HeapWastePercent=5', '-XX:G1MixedGCCountTarget=4',
    `-XX:InitiatingHeapOccupancyPercent=${big ? 20 : 15}`, '-XX:G1MixedGCLiveThresholdPercent=90', '-XX:G1RSetUpdatingPauseTimePercent=5',
    '-XX:SurvivorRatio=32', '-XX:+PerfDisableSharedMem', '-XX:MaxTenuringThreshold=1',
    ...(java >= 25 ? ['-XX:+UseCompactObjectHeaders'] : []),
  ];
}

const LAUNCHER_ARGS = new Set(['-jar', '-cp', '-classpath', '--class-path', '-p', '--module-path', '-m', '--module', '--']);
const COLLECTORS = new Set(['UseG1GC', 'UseZGC', 'UseShenandoahGC', 'UseParallelGC', 'UseSerialGC', 'ZGenerational', 'UseConcMarkSweepGC']);
const flagName = (arg: string) => /^-XX:[+-]?([A-Za-z][A-Za-z0-9]*)/.exec(arg)?.[1] ?? null;

/**
 * The launch args with this heap and these flags: heap first, the flags next, everything else kept in order. A null
 * heap keeps the heap the args already set.
 */
export function applyJvmPlan(args: readonly string[], heapMiB: number | null, flags: readonly string[]): string[] {
  let end = args.findIndex(arg => !arg.startsWith('-') || LAUNCHER_ARGS.has(arg) || /^(?:--class-path|--module-path|--module)=/.test(arg));
  if (end < 0) end = args.length;
  const replaced = new Set([...flags.map(flagName).filter((name): name is string => Boolean(name)), ...COLLECTORS]);
  const prefix = args.slice(0, end);
  const heap = heapMiB === null ? prefix.filter(arg => /^-Xm[sx]/.test(arg)) : [`-Xms${heapMiB}M`, `-Xmx${heapMiB}M`];
  const kept = prefix.filter(arg => !/^-Xm[sx]/.test(arg) && !replaced.has(flagName(arg) ?? ''));
  return [...heap, ...flags, ...kept, ...args.slice(end)];
}

// ---------------------------------------------------------------------------------------------- performance mods

export interface PerformanceMod {
  projectId: string;
  slug: string;
  title: string;
  /** The mod id inside its jar, to notice a copy someone added by hand. */
  modId: string;
  loaders: ModLoader[];
  /** Mod ids that already do this mod's job (they can't run together). */
  conflicts: string[];
  /** Only for worlds without other content mods (it rewrites world generation). */
  alone?: boolean;
  hint: string;
}

/** Server-side performance mods: players never need them, they keep vanilla gameplay. */
export const PERFORMANCE_MODS: readonly PerformanceMod[] = Object.freeze([
  { projectId: 'gvQqBUqZ', slug: 'lithium', title: 'Lithium', modId: 'lithium', loaders: ['fabric', 'quilt', 'neoforge'], conflicts: ['radium', 'canary'], hint: 'Faster game logic: mobs, blocks, physics. Same gameplay.' },
  { projectId: 'uXXizFIs', slug: 'ferrite-core', title: 'FerriteCore', modId: 'ferritecore', loaders: ['fabric', 'quilt', 'forge', 'neoforge'], conflicts: [], hint: 'Uses much less memory.' },
  { projectId: 'nmDcB62a', slug: 'modernfix', title: 'ModernFix', modId: 'modernfix', loaders: ['fabric', 'quilt', 'forge', 'neoforge'], conflicts: [], hint: 'Starts faster and uses less memory.' },
  { projectId: 'fQEb0iXm', slug: 'krypton', title: 'Krypton', modId: 'krypton', loaders: ['fabric', 'quilt'], conflicts: [], hint: 'Faster networking for many players.' },
  { projectId: 'VSNURh3q', slug: 'c2me-fabric', title: 'C2ME', modId: 'c2me', loaders: ['fabric', 'quilt'], conflicts: [], alone: true, hint: 'Generates new chunks on all CPU cores.' },
  { projectId: 'COlSi5iR', slug: 'c2me-neoforge', title: 'C2ME', modId: 'c2me', loaders: ['neoforge'], conflicts: [], alone: true, hint: 'Generates new chunks on all CPU cores.' },
  { projectId: 'Ps1zyz6x', slug: 'scalablelux', title: 'ScalableLux', modId: 'scalablelux', loaders: ['fabric', 'quilt', 'neoforge'], conflicts: ['starlight', 'phosphor'], hint: 'Faster lighting when chunks load.' },
  { projectId: 'wnEe9KBa', slug: 'vmp-fabric', title: 'Very Many Players', modId: 'vmp', loaders: ['fabric', 'quilt'], conflicts: [], hint: 'Less work per player.' },
  { projectId: 'qa2H4BS9', slug: 'canary', title: 'Canary', modId: 'canary', loaders: ['forge'], conflicts: ['lithium', 'radium'], hint: 'Faster game logic (Lithium for Forge).' },
] as PerformanceMod[]);

/** Mod ids that are libraries or the loader itself: they don't make a world "modded" for C2ME. */
export const LIBRARY_MOD_IDS: ReadonlySet<string> = new Set(['fabric-api', 'fabricloader', 'minecraft', 'java', 'quilted_fabric_api', 'qsl', 'cloth-config', 'architectury', 'fabric-language-kotlin', 'forge', 'neoforge']);
const MOD_NAMES: Record<string, string> = { radium: 'Radium', canary: 'Canary', lithium: 'Lithium', starlight: 'Starlight', phosphor: 'Phosphor' };

export interface PlannedMod { projectId: string; slug: string; title: string; modId: string; versionId: string; versionNumber: string; hint: string }
export interface ModPlan { add: PlannedMod[]; skipped: Array<{ title: string; reason: string }>; present: string[] }

/**
 * The performance mods with a build for exactly this loader and Minecraft version, minus ones the world already has,
 * ones that clash with its mods (known clashes and Modrinth's own incompatibility list), and C2ME next to other
 * content mods. Each left-out mod says why.
 */
export async function planPerformanceMods(
  client: { compatibleVersion(key: string, target: { loader: ModLoader; gameVersion: string }, title?: string): Promise<ModVersion> },
  target: { loader: string | null; gameVersion: string | null },
  installed: { projectIds: readonly string[]; modIds: readonly string[]; contentMods: number },
  catalog: readonly PerformanceMod[] = PERFORMANCE_MODS,
): Promise<ModPlan> {
  const plan: ModPlan = { add: [], skipped: [], present: [] };
  const loader = target.loader;
  if (!loader || !['fabric', 'quilt', 'forge', 'neoforge'].includes(loader) || !target.gameVersion) return plan;
  const gameVersion = target.gameVersion;
  const modIds = new Set(installed.modIds.map(id => id.toLowerCase()));
  const projectIds = new Set(installed.projectIds);
  let offline = false;
  for (const mod of catalog) {
    if (!mod.loaders.includes(loader as ModLoader)) continue;
    if (projectIds.has(mod.projectId) || modIds.has(mod.modId)) { if (!plan.present.includes(mod.title)) plan.present.push(mod.title); continue; }
    const clash = mod.conflicts.find(id => modIds.has(id) || plan.add.some(added => added.modId === id));
    if (clash) { plan.skipped.push({ title: mod.title, reason: `${MOD_NAMES[clash] ?? clash} already does this` }); continue; }
    if (mod.alone && installed.contentMods > 0) { plan.skipped.push({ title: mod.title, reason: 'Left out: can clash with other mods’ world generation' }); continue; }
    if (offline) { plan.skipped.push({ title: mod.title, reason: 'Couldn’t reach Modrinth. Try again later.' }); continue; }
    let version: ModVersion;
    try { version = await client.compatibleVersion(mod.projectId, { loader: loader as ModLoader, gameVersion }, mod.title); }
    catch (error) {
      const message = String((error as Error)?.message ?? error);
      if (/has no version for/.test(message)) plan.skipped.push({ title: mod.title, reason: `No build for Minecraft ${gameVersion} yet` });
      else { offline = /unreachable|rate limit|HTTP \d|invalid JSON|unexpected/i.test(message); plan.skipped.push({ title: mod.title, reason: offline ? 'Couldn’t reach Modrinth. Try again later.' : message.slice(0, 160) }); }
      continue;
    }
    if (version.incompatibleProjects.some(dep => dep.projectId !== null && projectIds.has(dep.projectId))) {
      plan.skipped.push({ title: mod.title, reason: 'Doesn’t work with a mod this world has' });
      continue;
    }
    plan.add.push({ projectId: mod.projectId, slug: mod.slug, title: mod.title, modId: mod.modId, versionId: version.id, versionNumber: version.versionNumber, hint: mod.hint });
  }
  return plan;
}

// ---------------------------------------------------------------------------------------------- Paper / Purpur

/** Change scalar values of existing keys (dotted paths) in a YAML file; every other byte is kept. Missing keys are skipped. */
export function patchYamlScalars(text: string, patch: Record<string, string>): { text: string; changed: Array<{ path: string; from: string; to: string }> } {
  const parts = text.split(/(\r\n|\n|\r)/);
  const stack: Array<{ indent: number; key: string }> = [];
  const changed: Array<{ path: string; from: string; to: string }> = [];
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i]!;
    if (!line.trim() || /^\s*#/.test(line) || /^\s*-\s/.test(line) || /^\s*-$/.test(line)) continue;
    const match = /^( *)([A-Za-z0-9_.-]+|"[^"]*"|'[^']*'):(?:( +)(.*))?$/.exec(line);
    if (!match) continue;
    const indent = match[1]!.length, key = match[2]!.replace(/^["']|["']$/g, ''), rest = match[4] ?? '';
    while (stack.length && stack.at(-1)!.indent >= indent) stack.pop();
    const fullPath = [...stack.map(entry => entry.key), key].join('.');
    if (!rest.trim() || /^#/.test(rest.trim())) { stack.push({ indent, key }); continue; }
    if (!(fullPath in patch)) continue;
    const scalar = /^([^#"'\s][^#]*?)(\s+#.*)?$/.exec(rest);
    if (!scalar) continue;
    const from = scalar[1]!, to = patch[fullPath]!;
    if (from === to) continue;
    parts[i] = `${match[1]}${match[2]}:${match[3]}${to}${scalar[2] ?? ''}`;
    changed.push({ path: fullPath, from, to });
  }
  return { text: parts.join(''), changed };
}

export interface PaperChange { file: string; path: string; from: string; to: string; title: string }
/** Each rule changes a setting only while it still has Paper's default, so a server owner's own choice is kept. */
const PAPER_RULES: Record<string, Array<{ path: string; from: string; to: string; title: string }>> = {
  'config/paper-world-defaults.yml': [
    { path: 'chunks.max-auto-save-chunks-per-tick', from: '24', to: '8', title: 'Spread out chunk saving' },
    { path: 'chunks.prevent-moving-into-unloaded-chunks', from: 'false', to: 'true', title: 'Stop players outrunning chunk loading' },
    { path: 'collisions.max-entity-collisions', from: '8', to: '2', title: 'Fewer mob-to-mob collision checks' },
    { path: 'environment.optimize-explosions', from: 'false', to: 'true', title: 'Faster explosions' },
    { path: 'tick-rates.mob-spawner', from: '1', to: '2', title: 'Mob spawners checked every 2 ticks' },
    { path: 'tick-rates.grass-spread', from: '1', to: '4', title: 'Grass spreads every 4 ticks' },
  ],
  'paper.yml': [
    { path: 'world-settings.default.max-auto-save-chunks-per-tick', from: '24', to: '8', title: 'Spread out chunk saving' },
    { path: 'world-settings.default.prevent-moving-into-unloaded-chunks', from: 'false', to: 'true', title: 'Stop players outrunning chunk loading' },
    { path: 'world-settings.default.max-entity-collisions', from: '8', to: '2', title: 'Fewer mob-to-mob collision checks' },
    { path: 'world-settings.default.optimize-explosions', from: 'false', to: 'true', title: 'Faster explosions' },
  ],
};
export const PAPER_CONFIG_FILES: readonly string[] = Object.keys(PAPER_RULES);

/** Paper/Purpur tuning for the config files this server already has (they appear after its first start). */
export function planPaperConfig(files: Record<string, string | undefined>): PaperChange[] {
  const changes: PaperChange[] = [];
  for (const [file, rules] of Object.entries(PAPER_RULES)) {
    const text = files[file];
    if (typeof text !== 'string') continue;
    const wanted = Object.fromEntries(rules.map(rule => [rule.path, rule.to]));
    const { changed } = patchYamlScalars(text, wanted);
    for (const change of changed) {
      const rule = rules.find(entry => entry.path === change.path)!;
      if (change.from !== rule.from) continue;
      changes.push({ file, path: change.path, from: change.from, to: change.to, title: rule.title });
    }
  }
  return changes;
}

/** Apply exactly the planned Paper changes to one file's text. */
export function applyPaperChanges(text: string, changes: readonly PaperChange[]): string {
  return patchYamlScalars(text, Object.fromEntries(changes.map(change => [change.path, change.to]))).text;
}

// ---------------------------------------------------------------------------------------------- benchmark results

export interface BenchmarkReading { startSeconds: number | null; mspt: number | null; memoryMiB: number | null }

/** Minecraft's `/tick sprint` report: "Sprint completed with 812.5 ticks per second, or 1.23 ms per tick". */
export function parseSprintReport(line: string): { tps: number; mspt: number } | null {
  const match = /Sprint completed with ([\d.,]+) ticks per second, or ([\d.,]+) ms per tick/i.exec(String(line ?? ''));
  if (!match) return null;
  const number = (value: string) => Number(value.includes('.') ? value.replace(/,/g, '') : value.replace(',', '.'));
  const tps = number(match[1]!), mspt = number(match[2]!);
  return Number.isFinite(tps) && Number.isFinite(mspt) ? { tps, mspt } : null;
}

/** "Ticks 38% faster · uses 1.1 GB less memory · starts 6 s sooner": only real gains, measured on the same test world. */
export function summarizeBenchmark(before: BenchmarkReading | null, after: BenchmarkReading | null): string | null {
  if (!before || !after) return null;
  const parts: string[] = [];
  if (positive(before.mspt) !== null && positive(after.mspt) !== null) {
    const pct = Math.round((before.mspt! - after.mspt!) / before.mspt! * 100);
    if (pct >= 5) parts.push(`ticks ${pct}% faster`);
  }
  if (positive(before.memoryMiB) !== null && positive(after.memoryMiB) !== null) {
    const saved = before.memoryMiB! - after.memoryMiB!;
    if (saved >= 100) parts.push(`uses ${saved >= 1024 ? `${(saved / 1024).toFixed(1)} GB` : `${Math.round(saved)} MB`} less memory`);
  }
  if (positive(before.startSeconds) !== null && positive(after.startSeconds) !== null) {
    const sooner = Math.round(before.startSeconds! - after.startSeconds!);
    if (sooner >= 1) parts.push(`starts ${sooner} s sooner`);
  }
  if (!parts.length) return 'No big change measured';
  const text = parts.join(' · ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
