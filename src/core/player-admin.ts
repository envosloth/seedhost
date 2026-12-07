import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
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
const MAX_LIST_BYTES = 1024 * 1024;

export interface WhitelistEntry { name: string; uuid: string }
export interface OperatorEntry { name: string; uuid: string; level: number; bypassesPlayerLimit?: boolean }
export interface BannedPlayerEntry { name: string; uuid: string; created?: string; reason?: string; expires?: string }

export interface ServerPlayerLists {
  whitelist: WhitelistEntry[];
  ops: OperatorEntry[];
  banned: BannedPlayerEntry[];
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

export function buildRoutinePlayerCommand(action: RoutinePlayerAction, name: string): string {
  if (action === 'whitelist-on') return 'whitelist on';
  if (action === 'whitelist-off') return 'whitelist off';
  if (!isMinecraftPlayerName(name)) throw new Error('Invalid player action or Minecraft name');
  switch (action) {
    case 'kick': return `kick ${name}`;
    case 'ban': return `ban ${name}`;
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

const cleanStr = (v: unknown, max: number) => typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, '').slice(0, max) : '';

export async function readServerPlayerLists(serverDir: string): Promise<ServerPlayerLists> {
  const [rawWhitelist, rawOps, rawBanned] = await Promise.all([
    readJsonArray(serverDir, 'whitelist.json'),
    readJsonArray(serverDir, 'ops.json'),
    readJsonArray(serverDir, 'banned-players.json'),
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
  return { whitelist, ops, banned };
}
