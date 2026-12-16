import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { syncDirectory } from './snapshots.js';
import { isValidEndpointHost } from './endpoints.js';
import { validateSharedAddressRecord, type SharedAddressRecord } from './group-address.js';

export interface FriendMember { name: string; fingerprint: string }
/** The group's one public playit address: a dedicated agent approved by the owner, usable only by the lease holder. */
export interface RelaySharedAddress extends SharedAddressRecord { owner: string; keyEncrypted: string }
export interface RelayConfig {
  version: 1;
  trusted: FriendMember[];
  history: string[];
  name?: string;
  memberInvites?: boolean;
  /** Owner-only group setting: whether non-owner members may reset the world (default false). */
  membersCanResetWorld?: boolean;
  /** Appointed locally; never inferred from invitation order or the current world holder. */
  owner?: string;
  /** Canonical world title, appointed-owner-authored; never local aliases or executable settings. */
  serverMetadata?: { owner: string; name: string };
  /** One public address for the whole group; the key is vault-encrypted at rest and handed only to the lease holder. */
  sharedAddress?: RelaySharedAddress;
  /** Permanent revocation tombstone; only this former owner may read disband status. */
  disbandedBy?: string;
  disbandNotice?: { owner: string; recipients: string[] };
  /** Certificate-bound durable self-leave receipts; never confer group authority. */
  leftMembers?: string[];
  advertise?: { host: string; port: number };
  /** Token digests only, for same-certificate retry after a lost join response. */
  redeemed?: Record<string, { fingerprint: string; expiresAt: number }>;
  /** "Keep this group online": which member's PC keeps it online (this authority's own PC) and how. Absent = off. */
  alwaysOn?: AlwaysOnSetting;
  /** Set once the 0.9 upgrade decided the always-on setting, so a later "off" is never undone. */
  alwaysOnDecided?: true;
  /** A member's PC asked to keep this group online; the owner approves it. */
  keepOnline?: KeepOnlineRequest;
  /** The authority is being copied to another member's PC: every member operation waits. */
  moving?: { to: string; id: string; at: number };
  /** Commit point of a move: this PC never serves the group again (except the move's own status questions). */
  movedTo?: { device: string; id: string; at: number; done: boolean };
}
export type AlwaysOnMode = 'address' | 'server';
export interface AlwaysOnSetting { mode: AlwaysOnMode; device: string; since: number; migrated?: true }
export interface KeepOnlineRequest { device: string; mode: AlwaysOnMode; at: number; approved: boolean }
export const alwaysOnModeOK = (value: unknown): value is AlwaysOnMode => value === 'address' || value === 'server';
const uuidOK = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const timeOK = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
function alwaysOnFieldsOK(value: RelayConfig): boolean {
  const on = value.alwaysOn, ask = value.keepOnline, moving = value.moving, moved = value.movedTo;
  return (on === undefined || (alwaysOnModeOK(on?.mode) && fingerprintOK(on.device) && timeOK(on.since) && (on.migrated === undefined || on.migrated === true))) &&
    (value.alwaysOnDecided === undefined || value.alwaysOnDecided === true) &&
    (ask === undefined || (alwaysOnModeOK(ask?.mode) && fingerprintOK(ask.device) && timeOK(ask.at) && typeof ask.approved === 'boolean')) &&
    (moving === undefined || (fingerprintOK(moving?.to) && uuidOK(moving.id) && timeOK(moving.at))) &&
    (moved === undefined || (fingerprintOK(moved?.device) && uuidOK(moved.id) && timeOK(moved.at) && typeof moved.done === 'boolean'));
}
export interface PendingInvite { version: 1; expiresAt: number; issuer: string | null; recipient?: string }
export const fingerprintOK = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function friendName(value: unknown, max = 60): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /\p{Cc}/u.test(value)) throw new Error(`Friend name must be 1–${max} characters with no controls`);
  return value.trim();
}
export function validateServerMetadata(value: unknown, owner: unknown): { owner: string; name: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid server metadata');
  const row = value as Record<string, unknown>;
  if (Object.keys(row).sort().join(',') !== 'name,owner' || !fingerprintOK(owner) || row.owner !== owner) throw new Error('Invalid server metadata owner or fields');
  const name = friendName(row.name, 100);
  if (name !== row.name) throw new Error('Invalid canonical server name');
  return { owner, name };
}
export function validAdvertise(value: unknown): value is { host: string; port: number } {
  const endpoint = value as { host: string; port: number } | undefined;
  return !!endpoint && isValidEndpointHost(endpoint.host) && endpoint.host !== '0.0.0.0' && Number.isInteger(endpoint.port) && endpoint.port >= 1 && endpoint.port <= 65535;
}
/** The group's shared address must be the exact owner-approved binding; a damaged one is never used. */
export function validRelaySharedAddress(value: unknown, config: { owner?: string; trusted?: FriendMember[] }): value is RelaySharedAddress {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).sort().join(',') !== 'address,agentId,keyEncrypted,owner,port,tunnelId,tunnelName,version') return false;
  if (!fingerprintOK(row.owner) || (config.owner !== undefined && row.owner !== config.owner) ||
      !(config.trusted ?? []).some((member) => member.fingerprint === row.owner)) return false;
  // Only the vault's ciphertext is stored; a plain hexadecimal agent key is refused here.
  if (typeof row.keyEncrypted !== 'string' || row.keyEncrypted.length < 16 || row.keyEncrypted.length > 8192 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(row.keyEncrypted)) return false;
  try { validateSharedAddressRecord({ ...row, version: row.version }); } catch { return false; }
  return true;
}
export async function readRelayConfig(root: string, defaultName: string): Promise<RelayConfig> {
  let value: RelayConfig;
  try { value = JSON.parse(await readFile(path.join(root, 'relay.json'), 'utf8')) as RelayConfig; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    // New groups: only the owner invites until they opt members in (members could otherwise add people who host the world).
    return { version: 1, trusted: [], history: [], name: defaultName, memberInvites: false, redeemed: {} };
  }
  try {
    if (value?.version !== 1 || !Array.isArray(value.trusted) || !Array.isArray(value.history) ||
        value.trusted.length > 200 || value.trusted.some((member) => !fingerprintOK(member?.fingerprint) || !friendName(member.name, 100)) ||
        new Set(value.trusted.map((member) => member.fingerprint)).size !== value.trusted.length ||
        value.history.some((id) => !fingerprintOK(id)) || (value.name !== undefined && !friendName(value.name, 100)) ||
        (value.memberInvites !== undefined && typeof value.memberInvites !== 'boolean') ||
        (value.membersCanResetWorld !== undefined && typeof value.membersCanResetWorld !== 'boolean') ||
        (value.owner !== undefined && (!fingerprintOK(value.owner) || !value.trusted.some(m => m.fingerprint === value.owner))) ||
        (value.disbandNotice !== undefined && (!value.disbandedBy || !friendName(value.disbandNotice.owner, 100) || !Array.isArray(value.disbandNotice.recipients) || value.disbandNotice.recipients.some(id => !fingerprintOK(id) || id === value.disbandedBy))) ||
        (value.disbandedBy !== undefined && (!fingerprintOK(value.disbandedBy) || value.trusted.length !== 0 || value.owner !== undefined)) ||
        (value.leftMembers !== undefined && (!Array.isArray(value.leftMembers) || value.leftMembers.some(id => !fingerprintOK(id) || value.trusted.some(m => m.fingerprint === id)) || new Set(value.leftMembers).size !== value.leftMembers.length)) ||
        (value.serverMetadata !== undefined && !validateServerMetadata(value.serverMetadata, value.owner ?? value.disbandedBy)) ||
        (value.sharedAddress !== undefined && !validRelaySharedAddress(value.sharedAddress, value)) ||
        (value.advertise !== undefined && !validAdvertise(value.advertise)) ||
        (value.redeemed !== undefined && (!value.redeemed || Array.isArray(value.redeemed) || typeof value.redeemed !== 'object' ||
          Object.entries(value.redeemed).some(([hash, entry]) => !fingerprintOK(hash) || !fingerprintOK(entry?.fingerprint) || !Number.isSafeInteger(entry.expiresAt)))) ||
        !alwaysOnFieldsOK(value)) throw new Error();
  } catch { throw new Error('Invalid relay.json; it was left unchanged'); }
  return { ...value, name: value.name ?? defaultName, memberInvites: value.memberInvites ?? true, membersCanResetWorld: value.membersCanResetWorld === true, redeemed: value.redeemed ?? {} };
}

/** Atomic replace plus file and parent-directory sync; no bearer token is stored in relay config. */
export async function durableJSON(file: string, value: unknown): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); }
    finally { await handle.close(); }
    // Windows denies replacing a file that another process (an antivirus or indexer scan, or a reader without
    // delete-sharing) briefly holds open. Retry only that transient denial, as onboarding does; a lasting one still fails.
    const delays = process.platform === 'win32' ? [10, 20, 40, 80, 160] : [];
    for (let attempt = 0; ; attempt++) {
      try { await rename(temporary, file); break; }
      catch (error) {
        if (attempt >= delays.length || !['EPERM', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        await delay(delays[attempt]);
      }
    }
    await syncDirectory(path.dirname(file));
  }
  finally { await rm(temporary, { force: true }); }
}

/** Cross-process serialization. Never guess that a lock is stale and allow two writers. */
export async function withRelayLock<T>(root: string, work: () => Promise<T>): Promise<T> {
  await mkdir(root, { recursive: true });
  const lock = path.join(root, '.friends-mutation.lock');
  const deadline = Date.now() + 5000;
  for (;;) {
    try { await mkdir(lock, { mode: 0o700 }); break; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Windows can report EPERM/EACCES/EBUSY while another process is releasing a directory
      // lock (delete-pending); treat those as contention on Windows, never as permission to skip the lock.
      const contention = code === 'EEXIST' || (process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(code ?? ''));
      if (!contention) throw error;
      if (Date.now() >= deadline) throw new Error('Relay configuration is locked; after a crash, stop all relay processes before removing .friends-mutation.lock');
      await delay(15);
    }
  }
  try { return await work(); }
  finally { await rm(lock, { recursive: true, force: true, maxRetries: process.platform === 'win32' ? 8 : 0, retryDelay: 25 }); }
}
