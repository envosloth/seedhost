import { randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const WINDOWS_RENAME_DELAYS_MS = [10, 20, 40, 80, 160, 320];
const WINDOWS_LOCK_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** Flush directory metadata on POSIX so renames and newly linked entries survive power loss. */
export async function syncDirectory(directory: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(directory, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

/**
 * Windows briefly denies replacing a file that another process (antivirus, Search Indexer, or a
 * concurrent reader without delete-sharing) holds open. Retry only those transient lock codes;
 * lasting permission or path errors still fail closed.
 */
export async function renameRetryingWindowsLock(from: string, to: string): Promise<void> {
  const delays = process.platform === 'win32' ? WINDOWS_RENAME_DELAYS_MS : [];
  for (let attempt = 0; ; attempt++) {
    try { await rename(from, to); return; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (attempt >= delays.length || !WINDOWS_LOCK_CODES.has(code)) throw error;
      await delay(delays[attempt]);
    }
  }
}

export interface DurableWriteOptions {
  /** POSIX file permissions mode (default 0o600). */
  mode?: number;
  /** Sync parent directory after rename on POSIX (default true). */
  dirSync?: boolean;
  /** Create parent directories before writing (default false). */
  ensureDir?: boolean;
}

/**
 * Atomic, crash-safe file replacement: exclusive temp file (`wx`), full write + `fsync`,
 * Windows transient lock-retrying `rename`, and POSIX parent-directory `fsync`.
 */
export async function durableWriteFile(
  file: string,
  data: string | Uint8Array,
  options: DurableWriteOptions = {},
): Promise<void> {
  const dir = path.dirname(file);
  if (options.ensureDir) await mkdir(dir, { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx', options.mode ?? 0o600);
  try {
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameRetryingWindowsLock(temporary, file);
    if (options.dirSync !== false) await syncDirectory(dir);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

export async function durableWriteJson(
  file: string,
  value: unknown,
  options: DurableWriteOptions & { space?: number } = {},
): Promise<void> {
  const text = options.space !== undefined ? JSON.stringify(value, null, options.space) : JSON.stringify(value);
  await durableWriteFile(file, text, options);
}
