import { execFile } from 'node:child_process';
import { readlink } from 'node:fs/promises';
import { uptime } from 'node:os';
import path from 'node:path';

/**
 * Telling whether a recorded process id still names the server this PC launched. Process ids are reused: after a
 * restart Windows hands old ids to new programs, so a live id alone never proves a server is still running.
 */

/** Launches recorded within this long before the estimated boot time still count as "after the boot" (clock drift). */
export const BOOT_SLACK_MS = 120_000;

/** When this PC last started, in ms since 1970. */
export function bootedAt(now = Date.now()): number {
  return now - uptime() * 1000;
}

/** True when a process launched at `launchedAt` must have ended because this PC restarted since. */
export function launchedBeforeBoot(launchedAt: number, now = Date.now()): boolean {
  return launchedAt + BOOT_SLACK_MS < bootedAt(now);
}

/** The program file name a live process runs ("java.exe"), or null when it can't be told on this PC. */
export async function processImageName(pid: number): Promise<string | null> {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;
  if (process.platform === 'win32') {
    const output = await new Promise<string | null>((resolve) => {
      execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 5000 }, (error, stdout) => {
        resolve(error ? null : String(stdout));
      });
    });
    // A matching row looks like: "java.exe","1234","Console","1","512,000 K"
    for (const line of (output ?? '').split(/\r?\n/)) {
      const match = /^"([^"]+)","(\d+)"/.exec(line.trim());
      if (match && Number(match[2]) === pid) return match[1]!;
    }
    return null;
  }
  if (process.platform === 'linux') {
    try { return path.basename(await readlink(`/proc/${pid}/exe`)); } catch { return null; }
  }
  return null;
}

/** The comparable name of a program: its file name, lower case, without ".exe". */
function programName(file: string): string {
  return path.basename(file.replaceAll('\\', '/')).toLowerCase().replace(/\.exe$/, '');
}

/** True when a running image ("java.exe") is the program a launch named ("C:\\...\\bin\\java.exe" or "java"). */
export function sameProgram(image: string, executable: string): boolean {
  return programName(image) === programName(executable);
}
