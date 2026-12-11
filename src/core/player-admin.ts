import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const ROUTINE_PLAYER_ACTIONS = [
  'kick',
  'ban',
  'pardon',
  'whitelist-add',
  'whitelist-remove',
  'whitelist-on',
  'whitelist-off',
  'gamemode-survival',
  'gamemode-creative',
  'gamemode-adventure',
  'gamemode-spectator',
] as const;
export type RoutinePlayerAction = typeof ROUTINE_PLAYER_ACTIONS[number];

export const OPERATOR_PLAYER_ACTIONS = ['op', 'deop'] as const;
export type OperatorPlayerAction = typeof OPERATOR_PLAYER_ACTIONS[number];

export const MINECRAFT_NAME_PATTERN = /^[A-Za-z0-9_]{1,16}$/;
export const MAX_PLAYER_REASON_LENGTH = 120;
const MAX_LIST_BYTES = 1024 * 1024;

export interface WhitelistEntry { name: string; uuid: string }
export interface OperatorEntry { name: string; uuid: string; level: number; bypassesPlayerLimit?: boolean }
export interface BannedPlayerEntry { name: string; uuid: string; created?: string; reason?: string; expires?: string }
export interface KnownPlayerEntry { name: string; uuid: string; lastSeen?: string }

export interface ServerPlayerLists {
  whitelist: WhitelistEntry[];
  ops: OperatorEntry[];
  banned: BannedPlayerEntry[];
  known: KnownPlayerEntry[];
}

export function isRoutinePlayerAction(value: unknown): value is RoutinePlayerAction {
  return typeof value === 'string' && (ROUTINE_PLAYER_ACTIONS as readonly string[]).includes(value);
}

export function isOperatorPlayerAction(value: unknown): value is OperatorPlayerAction {
  return typeof value === 'string' && (OPERATOR_PLAYER_ACTIONS as readonly string[]).includes(value);
}

export function isMinecraftPlayerName(value: unknown): value is string {
  return typeof value === 'string' && MINECRAFT_NAME_PATTERN.test(value);
}

export function requiresPlayerName(action: RoutinePlayerAction): boolean {
  return action !== 'whitelist-on' && action !== 'whitelist-off';
}

export function sanitizePlayerReason(reason: unknown): string {
  if (typeof reason !== 'string') return '';
  return reason.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_PLAYER_REASON_LENGTH);
}

export function buildRoutinePlayerCommand(action: RoutinePlayerAction, name: string, reason?: string): string {
  if (action === 'whitelist-on') return 'whitelist on';
  if (action === 'whitelist-off') return 'whitelist off';
  if (!isMinecraftPlayerName(name)) throw new Error('Invalid player action or Minecraft name');
  const cleanReason = sanitizePlayerReason(reason);
  switch (action) {
    case 'kick': return cleanReason ? `kick ${name} ${cleanReason}` : `kick ${name}`;
    case 'ban': return cleanReason ? `ban ${name} ${cleanReason}` : `ban ${name}`;
    case 'pardon': return `pardon ${name}`;
    case 'whitelist-add': return `whitelist add ${name}`;
    case 'whitelist-remove': return `whitelist remove ${name}`;
    case 'gamemode-survival': return `gamemode survival ${name}`;
    case 'gamemode-creative': return `gamemode creative ${name}`;
    case 'gamemode-adventure': return `gamemode adventure ${name}`;
    case 'gamemode-spectator': return `gamemode spectator ${name}`;
  }
}

export function buildOperatorPlayerCommand(action: OperatorPlayerAction, name: string): string {
  if (!isOperatorPlayerAction(action) || !isMinecraftPlayerName(name)) {
    throw new Error('Invalid operator action or Minecraft name');
  }
  return `${action} ${name}`;
}

/** Deterministic Minecraft offline-mode UUID v3 for a player name when no UUID is cached yet. */
export function offlinePlayerUuid(name: string): string {
  const bytes = createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x30;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type PlayerLogEvent =
  | { kind: 'uuid'; name: string; uuid: string }
  | { kind: 'join'; name: string }
  | { kind: 'leave'; name: string };

/** Parse standard Vanilla / Fabric / Paper / Forge / NeoForge player join, leave and UUID log lines. */
export function parsePlayerLogLine(line: string): PlayerLogEvent | null {
  if (typeof line !== 'string' || !line) return null;
  const uuidMatch = /UUID of player ([A-Za-z0-9_]{1,16}) is ([0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12})/.exec(line);
  if (uuidMatch && uuidMatch[1] && uuidMatch[2]) {
    const raw = uuidMatch[2].replace(/-/g, '').toLowerCase();
    const formatted = `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`;
    return { kind: 'uuid', name: uuidMatch[1], uuid: formatted };
  }
  const joinMatch = /:\s+([A-Za-z0-9_]{1,16})\s+joined the game\b/.exec(line);
  if (joinMatch && joinMatch[1]) return { kind: 'join', name: joinMatch[1] };
  const leaveMatch = /:\s+([A-Za-z0-9_]{1,16})\s+left the game\b/.exec(line);
  if (leaveMatch && leaveMatch[1]) return { kind: 'leave', name: leaveMatch[1] };
  return null;
}

async function readJsonArray(serverDir: string, filename: string): Promise<Array<Record<string, unknown>>> {
  const full = path.join(serverDir, filename);
  let st;
  try { st = await lstat(full); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; return []; }
  if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_LIST_BYTES) return [];
  let handle;
  try { handle = await open(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); }
  catch { return []; }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_LIST_BYTES) return [];
    const buf = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < info.size) {
      const { bytesRead } = await handle.read(buf, offset, info.size - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const parsed = JSON.parse(buf.subarray(0, offset).toString('utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, 500).filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)));
  } catch {
    return [];
  } finally {
    await handle.close();
  }
}

async function writeJsonArrayAtomic(serverDir: string, filename: string, entries: unknown[]): Promise<void> {
  const full = path.join(serverDir, filename);
  try {
    const existing = await lstat(full);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error(`Refusing to overwrite non-regular file ${filename}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const tmp = path.join(serverDir, `.${filename}.${process.pid}.${Date.now()}.tmp`);
  try {
    await writeFile(tmp, JSON.stringify(entries, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    await rename(tmp, full);
  } catch (error) {
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
}

const cleanStr = (v: unknown, max: number) => typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, '').slice(0, max) : '';

export async function readServerPlayerLists(serverDir: string): Promise<ServerPlayerLists> {
  const [rawWhitelist, rawOps, rawBanned, rawUsercache] = await Promise.all([
    readJsonArray(serverDir, 'whitelist.json'),
    readJsonArray(serverDir, 'ops.json'),
    readJsonArray(serverDir, 'banned-players.json'),
    readJsonArray(serverDir, 'usercache.json'),
  ]);
  const whitelist: WhitelistEntry[] = [];
  for (const row of rawWhitelist) {
    const name = cleanStr(row.name, 32);
    if (name) whitelist.push({ name, uuid: cleanStr(row.uuid, 64) });
  }
  const ops: OperatorEntry[] = [];
  for (const row of rawOps) {
    const name = cleanStr(row.name, 32);
    if (name) {
      const level = typeof row.level === 'number' && Number.isInteger(row.level) ? row.level : 4;
      ops.push({ name, uuid: cleanStr(row.uuid, 64), level, bypassesPlayerLimit: row.bypassesPlayerLimit === true });
    }
  }
  const banned: BannedPlayerEntry[] = [];
  for (const row of rawBanned) {
    const name = cleanStr(row.name, 32);
    if (name) {
      banned.push({
        name,
        uuid: cleanStr(row.uuid, 64),
        ...(typeof row.created === 'string' ? { created: cleanStr(row.created, 64) } : {}),
        ...(typeof row.reason === 'string' ? { reason: cleanStr(row.reason, 200) } : {}),
        ...(typeof row.expires === 'string' ? { expires: cleanStr(row.expires, 64) } : {}),
      });
    }
  }
  const knownByKey = new Map<string, KnownPlayerEntry>();
  const recordKnown = (name: string, uuid: string, lastSeen?: string) => {
    if (!name) return;
    const key = name.toLowerCase();
    const prev = knownByKey.get(key);
    if (!prev) {
      knownByKey.set(key, { name, uuid, ...(lastSeen ? { lastSeen } : {}) });
    } else {
      if (!prev.uuid && uuid) prev.uuid = uuid;
      if (!prev.lastSeen && lastSeen) prev.lastSeen = lastSeen;
    }
  };
  for (const row of rawUsercache) {
    const name = cleanStr(row.name, 32);
    if (name) recordKnown(name, cleanStr(row.uuid, 64), typeof row.expiresOn === 'string' ? cleanStr(row.expiresOn, 64) : undefined);
  }
  for (const entry of ops) recordKnown(entry.name, entry.uuid);
  for (const entry of banned) recordKnown(entry.name, entry.uuid);
  for (const entry of whitelist) recordKnown(entry.name, entry.uuid);
  return { whitelist, ops, banned, known: [...knownByKey.values()] };
}

function minecraftTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} +0000`;
}

export interface OfflinePlayerOptions {
  onlineMode?: boolean;
  fetchImpl?: (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
}

const MOJANG_LOOKUP_TIMEOUT_MS = 2500;

async function lookupMojangUuid(name: string, fetchImpl?: OfflinePlayerOptions['fetchImpl']): Promise<string | null> {
  const fn = fetchImpl ?? ((url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => fetch(url, init));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MOJANG_LOOKUP_TIMEOUT_MS);
  timer.unref?.();
  try {
    const res = await fn(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(name)}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': 'SeedHost' },
    });
    if (!res.ok) return null;
    const data = await res.json() as Record<string, unknown> | null;
    const raw = typeof data?.id === 'string' ? data.id.replace(/-/g, '').toLowerCase() : '';
    if (!/^[0-9a-f]{32}$/.test(raw)) return null;
    return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveKnownUuid(serverDir: string, name: string, options?: OfflinePlayerOptions): Promise<string> {
  const lists = await readServerPlayerLists(serverDir);
  const lower = name.toLowerCase();
  const match = lists.known.find((entry) => entry.name.toLowerCase() === lower && entry.uuid);
  if (match?.uuid) return match.uuid;
  if (options?.onlineMode === true) {
    const remote = await lookupMojangUuid(name, options.fetchImpl);
    if (remote) return remote;
  }
  return offlinePlayerUuid(name);
}

/** Edit whitelist.json or banned-players.json safely while the server is stopped. */
export async function editOfflinePlayerList(serverDir: string, action: RoutinePlayerAction, name: string, reason?: string, options?: OfflinePlayerOptions): Promise<void> {
  if (!isMinecraftPlayerName(name)) throw new Error('Invalid player action or Minecraft name');
  const lower = name.toLowerCase();
  if (action === 'ban') {
    const rows = await readJsonArray(serverDir, 'banned-players.json');
    const uuid = await resolveKnownUuid(serverDir, name, options);
    const filtered = rows.filter((row) => cleanStr(row.name, 32).toLowerCase() !== lower);
    filtered.push({
      uuid,
      name,
      created: minecraftTimestamp(),
      source: 'Seed Hosting',
      expires: 'forever',
      reason: sanitizePlayerReason(reason) || 'Banned by an operator.',
    });
    await writeJsonArrayAtomic(serverDir, 'banned-players.json', filtered);
    return;
  }
  if (action === 'pardon') {
    const rows = await readJsonArray(serverDir, 'banned-players.json');
    const filtered = rows.filter((row) => cleanStr(row.name, 32).toLowerCase() !== lower);
    await writeJsonArrayAtomic(serverDir, 'banned-players.json', filtered);
    return;
  }
  if (action === 'whitelist-add') {
    const rows = await readJsonArray(serverDir, 'whitelist.json');
    if (rows.some((row) => cleanStr(row.name, 32).toLowerCase() === lower)) return;
    const uuid = await resolveKnownUuid(serverDir, name, options);
    rows.push({ uuid, name });
    await writeJsonArrayAtomic(serverDir, 'whitelist.json', rows);
    return;
  }
  if (action === 'whitelist-remove') {
    const rows = await readJsonArray(serverDir, 'whitelist.json');
    const filtered = rows.filter((row) => cleanStr(row.name, 32).toLowerCase() !== lower);
    await writeJsonArrayAtomic(serverDir, 'whitelist.json', filtered);
    return;
  }
  throw new Error('This action only works while the server is running.');
}

/** Edit ops.json safely while the server is stopped. */
export async function editOfflineOperatorList(serverDir: string, action: OperatorPlayerAction, name: string, options?: OfflinePlayerOptions): Promise<void> {
  if (!isOperatorPlayerAction(action) || !isMinecraftPlayerName(name)) {
    throw new Error('Invalid operator action or Minecraft name');
  }
  const lower = name.toLowerCase();
  const rows = await readJsonArray(serverDir, 'ops.json');
  if (action === 'op') {
    if (rows.some((row) => cleanStr(row.name, 32).toLowerCase() === lower)) return;
    const uuid = await resolveKnownUuid(serverDir, name, options);
    rows.push({ uuid, name, level: 4, bypassesPlayerLimit: false });
    await writeJsonArrayAtomic(serverDir, 'ops.json', rows);
    return;
  }
  const filtered = rows.filter((row) => cleanStr(row.name, 32).toLowerCase() !== lower);
  await writeJsonArrayAtomic(serverDir, 'ops.json', filtered);
}
