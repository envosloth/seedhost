import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { MAX_PROFILE_PHOTO_BYTES, validateProfilePhoto } from './account-profile.js';

/** Minecraft reads a 64x64 PNG named server-icon.png from the server folder for its multiplayer server list. */
export const SERVER_ICON_FILE = 'server-icon.png';
export const SERVER_ICON_SIDE = 64;
export const MAX_SERVER_ICON_BYTES = MAX_PROFILE_PHOTO_BYTES;

interface CachedIcon { mtimeMs: number; size: number; dataUrl: string | null }
const iconCache = new Map<string, CachedIcon>();

/**
 * Validates server-icon bytes strictly: complete, non-animated 64x64 PNG with no trailing or metadata chunks,
 * fully decompressed, at most 128 KB.
 */
export function validateServerIcon(bytes: Buffer): { type: 'png'; width: number; height: number } {
  if (!Buffer.isBuffer(bytes) || bytes.length < 16) throw new Error('Choose a valid 64 × 64 PNG server photo.');
  if (bytes.length > MAX_SERVER_ICON_BYTES) throw new Error('The server photo must be 128 KB or smaller.');
  const found = validateProfilePhoto(bytes);
  if (found.type !== 'png') throw new Error('The server photo must be a PNG image.');
  if (found.width !== SERVER_ICON_SIDE || found.height !== SERVER_ICON_SIDE) {
    throw new Error(`The server photo must be ${SERVER_ICON_SIDE} × ${SERVER_ICON_SIDE} pixels.`);
  }
  return { type: 'png', width: found.width, height: found.height };
}

/** Reads and validates server-icon.png as a PNG data URL, cached by file mtime+size so polling stays fast. */
export async function readServerIconDataUrl(serverDir: string): Promise<string | null> {
  const file = path.join(serverDir, SERVER_ICON_FILE);
  let info;
  try { info = await lstat(file); } catch { iconCache.delete(file); return null; }
  if (info.isSymbolicLink() || !info.isFile() || info.size < 16 || info.size > MAX_SERVER_ICON_BYTES) {
    iconCache.delete(file);
    return null;
  }
  const cached = iconCache.get(file);
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.dataUrl;
  try {
    const bytes = await readFile(file);
    validateServerIcon(bytes);
    const dataUrl = `data:image/png;base64,${bytes.toString('base64')}`;
    iconCache.set(file, { mtimeMs: info.mtimeMs, size: info.size, dataUrl });
    return dataUrl;
  } catch {
    iconCache.set(file, { mtimeMs: info.mtimeMs, size: info.size, dataUrl: null });
    return null;
  }
}

/** Atomically writes a validated 64x64 server-icon.png, or deletes it when `bytes` is null. Refuses symlinks. */
export async function writeServerIcon(serverDir: string, bytes: Buffer | null): Promise<void> {
  const dirInfo = await lstat(serverDir);
  if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) throw new Error('Server folder is not an ordinary directory.');
  const target = path.join(serverDir, SERVER_ICON_FILE);
  const existing = await lstat(target).catch(() => null);
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) throw new Error('Refusing to overwrite an unsafe server-icon.png link.');
  if (bytes === null) {
    await rm(target, { force: true });
    iconCache.delete(target);
    return;
  }
  validateServerIcon(bytes);
  const temp = path.join(serverDir, `.${SERVER_ICON_FILE}.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, bytes, { flag: 'wx' });
    await rename(temp, target);
    iconCache.delete(target);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
