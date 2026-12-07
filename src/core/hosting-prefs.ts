import { constants } from 'node:fs';
import { lstat, open, realpath, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isServerId } from './saved-state.js';
import { syncDirectory } from './snapshots.js';

export const DEFAULT_BACKUP_RETENTION = 1;
/** Hard product cap: SeedHost keeps at most this many backups per server, pinned ones included. */
export const MAX_BACKUP_RETENTION = 3;
export const RECOMMENDED_BACKUP_RETENTION = MAX_BACKUP_RETENTION;
export const MIN_BACKUP_RETENTION = 1;
/** The latest backup always survives, so pins may use every other slot under the cap. */
export const MAX_PINNED_BACKUPS = MAX_BACKUP_RETENTION - 1;
export const MAX_CRASH_RESTARTS_WINDOW = 3;
export const CRASH_RESTART_WINDOW_MS = 10 * 60 * 1000;

export interface ServerHostingPrefs {
  autoStart: boolean;
  autoRestartOnCrash: boolean;
  backupRetentionCount: number;
  protectManualBackups: boolean;
  pinnedSnapshots: string[];
  manualSnapshots: string[];
  /** Unpinned backups that may sit outside the latest backup's parent chain; the next cleanup reclaims them. */
  releasedSnapshots: string[];
  backupMirrorDir: string | null;
}

export interface HostingPrefsFile {
  version: 1;
  startMinimizedToTray: boolean;
  servers: Record<string, ServerHostingPrefs>;
}

export type ServerHostingPrefsPatch = Partial<Pick<
  ServerHostingPrefs,
  'autoStart' | 'autoRestartOnCrash' | 'backupRetentionCount' | 'protectManualBackups' | 'backupMirrorDir'
>>;

const SNAPSHOT_ID = /^[a-f0-9]{64}$/;
const MAX_FILE_BYTES = 512 * 1024;

export function defaultServerHostingPrefs(): ServerHostingPrefs {
  return {
    autoStart: false,
    // On by default: a crashed server comes back by itself (bounded to 3 tries per 10 minutes).
    autoRestartOnCrash: true,
    backupRetentionCount: DEFAULT_BACKUP_RETENTION,
    protectManualBackups: false,
    pinnedSnapshots: [],
    manualSnapshots: [],
    releasedSnapshots: [],
    backupMirrorDir: null,
  };
}

export function defaultHostingPrefs(): HostingPrefsFile {
  return { version: 1, startMinimizedToTray: false, servers: {} };
}

export function isValidMirrorPath(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 4096
    && path.isAbsolute(value)
    && !/[\0\r\n]/.test(value);
}

function validateSnapshotList(value: unknown, max: number): string[] {
  if (!Array.isArray(value) || value.length > max) throw new Error('Invalid snapshot protection list');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !SNAPSHOT_ID.test(item)) throw new Error('Invalid snapshot revision id');
    if (!seen.has(item)) { seen.add(item); out.push(item); }
  }
  return out;
}

export function validateServerHostingPrefs(input: unknown): ServerHostingPrefs {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid server hosting preferences');
  const p = input as Record<string, unknown>;
  const allowed = ['autoStart', 'autoRestartOnCrash', 'backupRetentionCount', 'protectManualBackups', 'pinnedSnapshots', 'manualSnapshots', 'releasedSnapshots', 'backupMirrorDir'];
  if (Object.keys(p).some(k => !allowed.includes(k))) throw new Error('Unexpected server hosting preference key');
  const defaults = defaultServerHostingPrefs();
  const autoStart = p.autoStart === undefined ? defaults.autoStart : p.autoStart;
  const autoRestartOnCrash = p.autoRestartOnCrash === undefined ? defaults.autoRestartOnCrash : p.autoRestartOnCrash;
  const backupRetentionCount = p.backupRetentionCount === undefined ? defaults.backupRetentionCount : p.backupRetentionCount;
  const protectManualBackups = p.protectManualBackups === undefined ? defaults.protectManualBackups : p.protectManualBackups;
  const pinnedSnapshots = p.pinnedSnapshots === undefined ? defaults.pinnedSnapshots : validateSnapshotList(p.pinnedSnapshots, MAX_PINNED_BACKUPS);
  const manualSnapshots = p.manualSnapshots === undefined ? defaults.manualSnapshots : validateSnapshotList(p.manualSnapshots, 200);
  const releasedSnapshots = p.releasedSnapshots === undefined ? defaults.releasedSnapshots : validateSnapshotList(p.releasedSnapshots, 50);
  const backupMirrorDir = p.backupMirrorDir === undefined ? defaults.backupMirrorDir : p.backupMirrorDir;
  if (typeof autoStart !== 'boolean' || typeof autoRestartOnCrash !== 'boolean' || typeof protectManualBackups !== 'boolean') {
    throw new Error('Hosting preference flags must be boolean');
  }
  if (typeof backupRetentionCount !== 'number' || !Number.isInteger(backupRetentionCount) || backupRetentionCount < MIN_BACKUP_RETENTION || backupRetentionCount > MAX_BACKUP_RETENTION) {
    throw new Error(`Backup retention count must be an integer from ${MIN_BACKUP_RETENTION} to ${MAX_BACKUP_RETENTION}`);
  }
  if (backupMirrorDir !== null && !isValidMirrorPath(backupMirrorDir)) {
    throw new Error('Backup mirror folder must be an absolute path or null');
  }
  return { autoStart, autoRestartOnCrash, backupRetentionCount, protectManualBackups, pinnedSnapshots, manualSnapshots, releasedSnapshots, backupMirrorDir };
}

export function validateServerHostingPrefsPatch(input: unknown): ServerHostingPrefsPatch {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid hosting preference update');
  const p = input as Record<string, unknown>;
  const allowed = ['autoStart', 'autoRestartOnCrash', 'backupRetentionCount', 'protectManualBackups', 'backupMirrorDir'];
  const keys = Object.keys(p);
  if (!keys.length || keys.some(k => !allowed.includes(k))) throw new Error('Invalid hosting preference keys');
  const patch: ServerHostingPrefsPatch = {};
  if ('autoStart' in p) {
    if (typeof p.autoStart !== 'boolean') throw new Error('autoStart must be boolean');
    patch.autoStart = p.autoStart;
  }
  if ('autoRestartOnCrash' in p) {
    if (typeof p.autoRestartOnCrash !== 'boolean') throw new Error('autoRestartOnCrash must be boolean');
    patch.autoRestartOnCrash = p.autoRestartOnCrash;
  }
  if ('backupRetentionCount' in p) {
    if (typeof p.backupRetentionCount !== 'number' || !Number.isInteger(p.backupRetentionCount) || p.backupRetentionCount < MIN_BACKUP_RETENTION || p.backupRetentionCount > MAX_BACKUP_RETENTION) {
      throw new Error(`Backup retention count must be an integer from ${MIN_BACKUP_RETENTION} to ${MAX_BACKUP_RETENTION}`);
    }
    patch.backupRetentionCount = p.backupRetentionCount;
  }
  if ('protectManualBackups' in p) {
    if (typeof p.protectManualBackups !== 'boolean') throw new Error('protectManualBackups must be boolean');
    patch.protectManualBackups = p.protectManualBackups;
  }
  if ('backupMirrorDir' in p) {
    if (p.backupMirrorDir !== null && !isValidMirrorPath(p.backupMirrorDir)) throw new Error('Backup mirror folder must be an absolute path or null');
    patch.backupMirrorDir = p.backupMirrorDir === null ? null : p.backupMirrorDir;
  }
  return patch;
}

/** Files written by earlier preview builds may exceed today's 3-backup cap; fold them into it instead of failing to load. */
function normalizeStoredServerPrefs(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const p = { ...(value as Record<string, unknown>) };
  if (typeof p.backupRetentionCount === 'number' && Number.isInteger(p.backupRetentionCount) && p.backupRetentionCount > MAX_BACKUP_RETENTION) {
    p.backupRetentionCount = MAX_BACKUP_RETENTION;
  }
  if (Array.isArray(p.pinnedSnapshots) && p.pinnedSnapshots.length > MAX_PINNED_BACKUPS) {
    const dropped = p.pinnedSnapshots.slice(0, -MAX_PINNED_BACKUPS);
    p.pinnedSnapshots = p.pinnedSnapshots.slice(-MAX_PINNED_BACKUPS);
    const released = Array.isArray(p.releasedSnapshots) ? p.releasedSnapshots : [];
    p.releasedSnapshots = [...new Set([...released, ...dropped])].slice(-50);
  }
  return p;
}

async function assertOrdinaryRoot(root: string, file: string): Promise<void> {
  const base = await lstat(root);
  if (!base.isDirectory() || base.isSymbolicLink() || path.resolve(await realpath(root)).toLowerCase() !== path.resolve(root).toLowerCase()) {
    throw new Error('Hosting preferences profile directory is not ordinary');
  }
  try {
    const st = await lstat(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_FILE_BYTES) {
      throw new Error('Hosting preferences file must be an ordinary bounded file');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function readHostingPrefs(root: string): Promise<HostingPrefsFile> {
  const file = path.join(root, 'hosting-preferences.json');
  await assertOrdinaryRoot(root, file);
  let handle;
  try { handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return defaultHostingPrefs(); throw error; }
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.size > MAX_FILE_BYTES) throw new Error('Hosting preferences file is oversized');
    const buf = Buffer.alloc(MAX_FILE_BYTES + 1);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    if (bytesRead > MAX_FILE_BYTES || bytesRead !== st.size) throw new Error('Hosting preferences file changed while reading');
    const parsed = JSON.parse(buf.subarray(0, bytesRead).toString('utf8')) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== 1 || typeof parsed.startMinimizedToTray !== 'boolean' || !parsed.servers || typeof parsed.servers !== 'object' || Array.isArray(parsed.servers)) {
      throw new Error('Invalid hosting preferences metadata');
    }
    const servers: Record<string, ServerHostingPrefs> = {};
    for (const [id, value] of Object.entries(parsed.servers as Record<string, unknown>)) {
      if (!isServerId(id)) throw new Error('Invalid server id in hosting preferences');
      servers[id] = validateServerHostingPrefs(normalizeStoredServerPrefs(value));
    }
    return { version: 1, startMinimizedToTray: parsed.startMinimizedToTray, servers };
  } finally { await handle.close(); }
}

export async function writeHostingPrefs(root: string, prefs: HostingPrefsFile): Promise<void> {
  if (prefs.version !== 1 || typeof prefs.startMinimizedToTray !== 'boolean') throw new Error('Invalid hosting preferences');
  const normalizedServers: Record<string, ServerHostingPrefs> = {};
  for (const [id, value] of Object.entries(prefs.servers)) {
    if (!isServerId(id)) throw new Error('Invalid server id in hosting preferences');
    normalizedServers[id] = validateServerHostingPrefs(value);
  }
  const file = path.join(root, 'hosting-preferences.json');
  await assertOrdinaryRoot(root, file);
  const payload = JSON.stringify({ version: 1, startMinimizedToTray: prefs.startMinimizedToTray, servers: normalizedServers });
  if (Buffer.byteLength(payload) > MAX_FILE_BYTES) throw new Error('Hosting preferences exceed size limit');
  const temp = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temp, 'wx', 0o600);
  try { await handle.writeFile(payload); await handle.sync(); } finally { await handle.close(); }
  try { await rename(temp, file); await syncDirectory(root); }
  finally { await rm(temp, { force: true }); }
}
