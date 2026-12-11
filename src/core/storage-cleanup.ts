// "Free up space": the categories of disk space Seed Hosting can clear, and the small file helpers that size them.
// Deciding WHAT is safe to delete (worlds, backups, ownership) lives in application.ts; this module only measures.
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';

export const STORAGE_CATEGORIES = [
  'old-backups', 'unused-store', 'old-server-copies', 'unfinished', 'mod-downloads',
  'java-runtimes', 'old-updates', 'old-logs', 'startup-cache',
] as const;
export type StorageCategoryId = typeof STORAGE_CATEGORIES[number];
export type StorageScope = 'world' | 'app';

/** Ticked unless the user unticks it. Java is downloaded again only when a world needs it, so it is opt-in. */
export function selectedByDefault(id: StorageCategoryId): boolean { return id !== 'java-runtimes'; }
export function isStorageCategory(value: unknown): value is StorageCategoryId {
  return typeof value === 'string' && (STORAGE_CATEGORIES as readonly string[]).includes(value);
}
export function isStorageScope(value: unknown): value is StorageScope { return value === 'world' || value === 'app'; }

/** Leftovers touched more recently than this may still be in use (a download, an install, a transfer). */
export const LEFTOVER_AGE_MS = 10 * 60 * 1000;

export interface StorageCategoryView { id: StorageCategoryId; bytes: number; items: number; selected: boolean }
export interface StorageScan { scope: StorageScope; serverId: string | null; categories: StorageCategoryView[]; totalBytes: number }
export interface FreeUpSpaceResult { scope: StorageScope; freedBytes: number; categories: Array<{ id: StorageCategoryId; freedBytes: number; items: number }> }

/** Size and newest change time of a file or folder tree. Links are never followed (and count as nothing). Null if missing. */
export async function treeInfo(target: string): Promise<{ bytes: number; newestMs: number } | null> {
  const top = await lstat(target).catch(() => null);
  if (!top || top.isSymbolicLink()) return null;
  if (!top.isDirectory()) return { bytes: top.size, newestMs: top.mtimeMs };
  let bytes = 0, newestMs = top.mtimeMs;
  const walk = async (dir: string): Promise<void> => {
    let names: string[];
    try { names = await readdir(dir); } catch { return; }
    for (const name of names) {
      const full = path.join(dir, name);
      const info = await lstat(full).catch(() => null);
      if (!info || info.isSymbolicLink()) continue;
      newestMs = Math.max(newestMs, info.mtimeMs);
      if (info.isDirectory()) await walk(full); else bytes += info.size;
    }
  };
  await walk(target);
  return { bytes, newestMs };
}

/** Entries of a folder (empty when it is missing). */
export async function entriesOf(dir: string): Promise<string[]> {
  try { return await readdir(dir); } catch { return []; }
}
