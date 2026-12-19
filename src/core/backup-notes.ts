import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * Names shown next to backups in Backups ("Before switching to Fabric 26.4"), kept in their own file beside the
 * app's other settings so an older app version, which doesn't know them, reads its own files unchanged.
 */
export type BackupNotes = Record<string, Record<string, string>>;
const FILE = 'backup-notes.json';
const MAX_PER_SERVER = 50;

export async function readBackupNotes(root: string): Promise<BackupNotes> {
  let raw: unknown;
  try { raw = JSON.parse(await readFile(path.join(root, FILE), 'utf8')); }
  catch { return {}; }
  const servers = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { servers?: unknown }).servers : null;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return {};
  const out: BackupNotes = {};
  for (const [serverId, notes] of Object.entries(servers as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(serverId) || !notes || typeof notes !== 'object' || Array.isArray(notes)) continue;
    const kept: Record<string, string> = {};
    for (const [snapshotId, note] of Object.entries(notes as Record<string, unknown>)) {
      if (/^[a-f0-9]{64}$/.test(snapshotId) && typeof note === 'string' && note.length <= 120) kept[snapshotId] = note;
    }
    out[serverId] = kept;
  }
  return out;
}

export async function saveBackupNote(root: string, serverId: string, snapshotId: string, note: string): Promise<void> {
  const notes = await readBackupNotes(root);
  const forServer = Object.entries({ ...(notes[serverId] ?? {}), [snapshotId]: note.slice(0, 120) }).slice(-MAX_PER_SERVER);
  notes[serverId] = Object.fromEntries(forServer);
  await mkdir(root, { recursive: true });
  const temp = path.join(root, `${FILE}.${randomUUID()}.tmp`);
  await writeFile(temp, JSON.stringify({ version: 1, servers: notes }, null, 2), { mode: 0o600 });
  await rename(temp, path.join(root, FILE));
}

export async function deleteBackupNotesForServer(root: string, serverId: string): Promise<void> {
  const notes = await readBackupNotes(root);
  if (!Object.prototype.hasOwnProperty.call(notes, serverId)) return;
  delete notes[serverId];
  await mkdir(root, { recursive: true });
  const temp = path.join(root, `${FILE}.${randomUUID()}.tmp`);
  await writeFile(temp, JSON.stringify({ version: 1, servers: notes }, null, 2), { mode: 0o600 });
  await rename(temp, path.join(root, FILE));
}
