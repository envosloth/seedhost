import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { probeJava, type JavaRuntime } from './server-setup.js';

const MAX_CACHED_ARCHIVES = 8;
const javaProbeCache = new Map<string, { sig: string; runtime: JavaRuntime | null }>();

async function cachedProbeJava(executable: string): Promise<JavaRuntime | null> {
  try {
    const st = await stat(executable, { bigint: true });
    if (!st.isFile()) return null;
    const sig = `${st.size}:${st.mtimeNs}`;
    const key = process.platform === 'win32' ? executable.toLowerCase() : executable;
    const existing = javaProbeCache.get(key);
    if (existing && existing.sig === sig) return existing.runtime;
    const runtime = await probeJava(executable).catch(() => null);
    if (javaProbeCache.size > 32) javaProbeCache.clear();
    javaProbeCache.set(key, { sig, runtime });
    return runtime;
  } catch {
    return null;
  }
}

function hasExistingAotOrCdsFlags(args: readonly string[]): boolean {
  return args.some((arg) =>
    /^-XX:(?:AOTCache|AOTCacheOutput|AOTConfiguration|AOTMode|SharedArchiveFile|ArchiveClassesAtExit)/i.test(arg)
    || /^-Xshare:/i.test(arg),
  );
}

async function listTree(root: string, limit: number): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    let names: string[];
    try { names = (await readdir(dir)).sort(); } catch { return; }
    for (const name of names) {
      if (out.length >= limit) return;
      const full = path.join(dir, name);
      const st = await lstat(full, { bigint: true }).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) await walk(full, `${prefix}${name}/`);
      else if (st.isFile()) out.push(`${prefix}${name}:${st.size}:${st.mtimeNs}`);
    }
  };
  await walk(root, '');
  return out;
}

async function fingerprintServerInputs(
  runtime: JavaRuntime,
  serverDir: string,
  jarArg: string,
  args: readonly string[],
): Promise<string> {
  const hash = createHash('sha256');
  hash.update(JSON.stringify({
    v: 2,
    exe: process.platform === 'win32' ? runtime.executable.toLowerCase() : runtime.executable,
    javaVersion: runtime.version,
    args,
    env: [
      process.env.JAVA_TOOL_OPTIONS ?? '',
      process.env.JDK_JAVA_OPTIONS ?? '',
      process.env._JAVA_OPTIONS ?? '',
    ],
  }));
  const jarPath = path.isAbsolute(jarArg) ? jarArg : path.join(serverDir, jarArg);
  const jarStat = await stat(jarPath, { bigint: true });
  hash.update(`|jar:${jarStat.size}:${jarStat.mtimeNs}`);
  // The launcher's libraries (Fabric Loader, Mixin, ASM, and the bundled game libraries): a loader update must
  // never reuse a cache made for the previous loader.
  for (const entry of await listTree(path.join(serverDir, 'libraries'), 4096)) hash.update(`|lib:${entry}`);
  const modsDir = path.join(serverDir, 'mods');
  try {
    const names = (await readdir(modsDir)).sort();
    for (const name of names) {
      const entryStat = await lstat(path.join(modsDir, name), { bigint: true }).catch(() => null);
      if (entryStat?.isFile()) hash.update(`|mod:${name}:${entryStat.size}:${entryStat.mtimeNs}`);
    }
  } catch {
    // Vanilla servers have no mods directory.
  }
  return hash.digest('hex');
}

async function pruneOldArchives(cacheRoot: string, keepName: string): Promise<void> {
  try {
    const names = (await readdir(cacheRoot)).filter((name) => name.endsWith('.aot') && name !== keepName);
    if (names.length < MAX_CACHED_ARCHIVES) return;
    const entries = await Promise.all(names.map(async (name) => {
      const full = path.join(cacheRoot, name);
      const st = await lstat(full).catch(() => null);
      return st?.isFile() ? { full, mtimeMs: st.mtimeMs } : null;
    }));
    const valid = entries.filter((e): e is { full: string; mtimeMs: number } => e !== null)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of valid.slice(MAX_CACHED_ARCHIVES - 1)) {
      await rm(stale.full, { force: true }).catch(() => undefined);
    }
  } catch { /* Best-effort cache cleanup only. */ }
}

export interface JavaAotPlan {
  mode: 'none' | 'record' | 'use';
  aotPath?: string;
  args: string[];
}

/**
 * On Java 25+ (JEP 483/514), transparently enables Ahead-of-Time class/linking caching stored
 * OUTSIDE the managed server folder so snapshots stay clean and subsequent launches start faster.
 * Never modifies saved launch profiles and fails open to the plain launch args on any mismatch.
 */
export async function resolveJavaAotArgs(options: {
  cacheRoot: string;
  serverDir: string;
  executable: string;
  args: readonly string[];
}): Promise<JavaAotPlan> {
  const baseArgs = [...options.args];
  try {
    const jarIndex = baseArgs.indexOf('-jar');
    if (jarIndex < 0 || jarIndex + 1 >= baseArgs.length) return { mode: 'none', args: baseArgs };
    const jarArg = baseArgs[jarIndex + 1];
    if (!jarArg || jarArg.startsWith('-')) return { mode: 'none', args: baseArgs };
    if (hasExistingAotOrCdsFlags(baseArgs)) return { mode: 'none', args: baseArgs };
    const runtime = await cachedProbeJava(options.executable);
    if (!runtime || runtime.major < 25) return { mode: 'none', args: baseArgs };

    const key = await fingerprintServerInputs(runtime, options.serverDir, jarArg, baseArgs);
    await mkdir(options.cacheRoot, { recursive: true });
    const filename = `mc-${key.slice(0, 24)}.aot`;
    const aotPath = path.join(options.cacheRoot, filename);
    const existing = await lstat(aotPath).catch(() => null);
    const prefix = baseArgs.slice(0, jarIndex);
    const suffix = baseArgs.slice(jarIndex);

    if (existing && existing.isFile() && !existing.isSymbolicLink() && existing.size > 0) {
      return {
        mode: 'use',
        aotPath,
        args: [...prefix, '-XX:AOTMode=auto', `-XX:AOTCache=${aotPath}`, ...suffix],
      };
    }
    void pruneOldArchives(options.cacheRoot, filename);
    return {
      mode: 'record',
      aotPath,
      args: [...prefix, `-XX:AOTCacheOutput=${aotPath}`, ...suffix],
    };
  } catch {
    return { mode: 'none', args: baseArgs };
  }
}

/**
 * A start that never reached "running" still makes the JVM write its AOT cache at exit: a training run of a failed
 * launch. Reusing it would pin the next starts to that useless cache, so it is removed (with its leftover config).
 */
export async function discardFailedAotRecording(plan: JavaAotPlan | undefined): Promise<void> {
  if (plan?.mode !== 'record' || !plan.aotPath) return;
  await rm(plan.aotPath, { force: true }).catch(() => undefined);
  await rm(`${plan.aotPath}.config`, { force: true }).catch(() => undefined);
}
