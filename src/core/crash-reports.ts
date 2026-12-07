import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { validateRelativePath } from './paths.js';

export type CrashCategory =
  | 'oom'
  | 'java-version'
  | 'mod-conflict'
  | 'port-conflict'
  | 'world-corrupt'
  | 'watchdog'
  | 'unknown';

export interface CrashDiagnosis {
  category: CrashCategory;
  headline: string;
  suggestion: string;
  description: string | null;
  exception: string | null;
  suspectedMods: string[];
}

export interface CrashReportSummary extends CrashDiagnosis {
  filename: string;
  timestampMs: number;
  sizeBytes: number;
}

const MAX_REPORT_BYTES = 256 * 1024;
const MAX_REPORTS_LISTED = 12;

export function isCrashReportFilename(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 160 || /[\\/]/.test(value) || !/\.txt$/i.test(value)) return false;
  try { return validateRelativePath(value) === value; } catch { return false; }
}

function extractSuspectedMods(text: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /Suspected Mods?:\s*([^\r\n]+)/gi,
    /Mod ID:\s*'([a-z0-9_.-]{2,48})'/gi,
    /Mod '([^']{2,64})' \(([a-z0-9_.-]{2,48})\)/gi,
    /from mod ([a-z0-9_.-]{2,48})/gi,
    /Mixin apply for mod ([a-z0-9_.-]{2,48})/gi,
    /Failed to load mod ([a-z0-9_.-]{2,48})/gi,
    /Missing or unsupported mandatory dependencies:[\s\S]{0,400}?Mod ID:\s*'([a-z0-9_.-]{2,48})'/gi,
  ];
  for (const rx of patterns) {
    let m: RegExpExecArray | null;
    while ((m = rx.exec(text)) !== null) {
      const raw = (m[2] ?? m[1] ?? '').trim();
      if (!raw || /^none$/i.test(raw) || /^minecraft$/i.test(raw)) continue;
      for (const piece of raw.split(/[,;]/)) {
        const clean = piece.replace(/\([^)]*\)/g, '').trim();
        if (clean && clean.length <= 64 && !/^(none|unknown|minecraft)$/i.test(clean)) {
          found.add(clean);
          if (found.size >= 8) return [...found];
        }
      }
    }
  }
  return [...found];
}

export function diagnoseCrashText(text: string): CrashDiagnosis {
  const bounded = text.slice(0, MAX_REPORT_BYTES);
  const descMatch = /^Description:\s*(.+)$/m.exec(bounded);
  const description = descMatch ? descMatch[1]!.trim().slice(0, 220) : null;
  const exMatch = /^([a-zA-Z0-9_$.]+(?:Error|Exception)(?::[^\r\n]{0,220})?)$/m.exec(bounded)
    ?? /Caused by:\s*([a-zA-Z0-9_$.]+(?:Error|Exception)(?::[^\r\n]{0,220})?)/m.exec(bounded);
  const exception = exMatch ? exMatch[1]!.trim().slice(0, 240) : null;
  const suspectedMods = extractSuspectedMods(bounded);

  if (/java\.lang\.OutOfMemoryError|GC overhead limit exceeded|Java heap space|Metaspace/i.test(bounded)) {
    return {
      category: 'oom',
      headline: 'Server ran out of memory (RAM)',
      suggestion: 'Increase Memory allocation in Server Settings (try 4–6 GB for modded servers) and restart.',
      description, exception, suspectedMods,
    };
  }
  if (/UnsupportedClassVersionError|compiled by a more recent version of the Java Runtime|class file version (\d+)/i.test(bounded)) {
    const ver = /class file version (\d+)/i.exec(bounded)?.[1];
    const hint = ver === '65' ? 'Java 21' : ver === '61' ? 'Java 17' : ver === '69' ? 'Java 25' : 'a newer Java runtime';
    return {
      category: 'java-version',
      headline: 'Java version is too old for this server or mod',
      suggestion: `Switch the server to ${hint} in Setup guide → Memory → Advanced Java settings.`,
      description, exception, suspectedMods,
    };
  }
  if (/FAILED TO BIND TO PORT|Address already in use|BindException/i.test(bounded)) {
    return {
      category: 'port-conflict',
      headline: 'Minecraft server port is already in use',
      suggestion: 'Stop any other Minecraft server using this port, or change server-port in Settings.',
      description, exception, suspectedMods,
    };
  }
  if (/Watching Server|A single server tick took|ServerHangWatchdog/i.test(bounded)) {
    return {
      category: 'watchdog',
      headline: 'Server froze on a single tick (watchdog timeout)',
      suggestion: 'A mod, redstone contraption, or heavy chunk generation stalled the tick loop. Check suspected mods, add RAM, or restore the previous backup.',
      description, exception, suspectedMods,
    };
  }
  if (/ModResolutionException|MixinApplyError|MixinTransformerError|ModLoadingException|Incompatible mods found|Duplicate mods found|NoClassDefFoundError|ClassNotFoundException|NoSuchMethodError/i.test(bounded) || suspectedMods.length > 0) {
    const modList = suspectedMods.length ? ` Suspected: ${suspectedMods.slice(0, 4).join(', ')}.` : '';
    return {
      category: 'mod-conflict',
      headline: 'Mod or plugin compatibility error',
      suggestion: `A mod/plugin crashed or is missing a dependency.${modList} Update or remove the conflicting jar in the Mods tab, or restore your last backup.`,
      description, exception, suspectedMods,
    };
  }
  if (/Ticking block entity|Ticking entity|Exception ticking world|RegionFile|Corrupt|MalformedInputException|EOFException|Failed to load level\.dat/i.test(bounded)) {
    return {
      category: 'world-corrupt',
      headline: 'World chunk or entity tick error',
      suggestion: 'A loaded chunk or entity threw a fatal tick error. Restore the last clean backup in the Backups tab to recover safely.',
      description, exception, suspectedMods,
    };
  }
  return {
    category: 'unknown',
    headline: description || 'Server stopped unexpectedly',
    suggestion: 'Review the crash report below or copy the summary to share when troubleshooting. Earlier backups remain safe in the Backups tab.',
    description, exception, suspectedMods,
  };
}

async function readBoundedText(file: string): Promise<{ text: string; sizeBytes: number; mtimeMs: number }> {
  const st = await lstat(file);
  if (!st.isFile() || st.isSymbolicLink()) throw new Error('Crash report must be an ordinary file');
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('Crash report must be an ordinary file');
    const toRead = Math.min(info.size, MAX_REPORT_BYTES);
    const buf = Buffer.alloc(toRead);
    let offset = 0;
    while (offset < toRead) {
      const { bytesRead } = await handle.read(buf, offset, toRead - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const suffix = info.size > MAX_REPORT_BYTES ? '\n... (truncated at 256 KiB)' : '';
    return { text: buf.subarray(0, offset).toString('utf8') + suffix, sizeBytes: info.size, mtimeMs: info.mtimeMs };
  } finally { await handle.close(); }
}

export async function listCrashReports(serverDir: string): Promise<CrashReportSummary[]> {
  const dir = path.join(serverDir, 'crash-reports');
  let dirStat;
  try { dirStat = await lstat(dir); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return [];
  const names = (await readdir(dir)).filter(isCrashReportFilename);
  const entries: Array<{ name: string; mtimeMs: number; size: number }> = [];
  for (const name of names) {
    try {
      const st = await lstat(path.join(dir, name));
      if (st.isFile() && !st.isSymbolicLink()) entries.push({ name, mtimeMs: st.mtimeMs, size: st.size });
    } catch { /* skip unreadable */ }
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  const reports: CrashReportSummary[] = [];
  for (const entry of entries.slice(0, MAX_REPORTS_LISTED)) {
    try {
      const { text, sizeBytes, mtimeMs } = await readBoundedText(path.join(dir, entry.name));
      reports.push({ filename: entry.name, timestampMs: Math.round(mtimeMs), sizeBytes, ...diagnoseCrashText(text) });
    } catch { /* skip unreadable */ }
  }
  return reports;
}

export async function readCrashReport(serverDir: string, filename: string): Promise<{ filename: string; text: string; summary: CrashReportSummary }> {
  if (!isCrashReportFilename(filename)) throw new Error('Invalid crash report filename');
  const dir = path.join(serverDir, 'crash-reports');
  const dirStat = await lstat(dir);
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) throw new Error('Crash reports folder is not an ordinary directory');
  const { text, sizeBytes, mtimeMs } = await readBoundedText(path.join(dir, filename));
  const diagnosis = diagnoseCrashText(text);
  return { filename, text, summary: { filename, timestampMs: Math.round(mtimeMs), sizeBytes, ...diagnosis } };
}

export function diagnoseConsoleLines(lines: readonly string[]): CrashDiagnosis | null {
  if (!lines.length) return null;
  const joined = lines.slice(-120).join('\n');
  const diag = diagnoseCrashText(joined);
  if (diag.category === 'unknown' && !diag.exception && !diag.description) return null;
  return diag;
}
