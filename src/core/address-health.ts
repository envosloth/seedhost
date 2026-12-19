import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PlayitApiRefusal } from './playit-network.js';
import { durableWriteJson } from './atomic-fs.js';

/*
 * Address health: notice by itself when a public address was deleted on playit.gg (this PC's agent, a world's
 * tunnel, or a group's agent or tunnel) while the app is open, instead of only when hosting starts or a button is
 * pressed. Each address is checked with one cheap call (the tunnel list of its agent's key) on app start, when the
 * PC wakes up or the network comes back, and every few minutes. A deletion is reported only after a confirming
 * second check, so a network blip or a lagging list never raises a false alarm; while playit can't be reached the
 * checks back off; and nothing is checked while a playit approval is open.
 */

const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const agentGone = (error: unknown): boolean => error instanceof PlayitApiRefusal && ['AgentNotFound', 'AgentDeleted', 'InvalidAgentKey'].includes(error.code ?? '');

export type DeletedPart = 'agent' | 'tunnel';
export type HealthVerdict = { state: 'ok' } | { state: 'missing'; what: DeletedPart };
export type PlayitApi = (key: string, route: string, payload?: unknown) => Promise<any>;

export type PlayitListCache = Map<PlayitApi, Map<string, Promise<any>>>;

/**
 * Does playit still have the agent behind `key` and the tunnel `tunnelId`? One call: playit refuses a deleted
 * agent's key at once (AgentNotFound / InvalidAgentKey), and a deleted tunnel is simply absent from the list.
 * Throws when the answer is uncertain (network, an unexpected reply), so nothing is ever called deleted on a guess.
 */
export async function checkPlayitAddress(
  api: PlayitApi,
  key: string,
  target: { agentId: string; tunnelId: string },
  listCache?: PlayitListCache,
): Promise<HealthVerdict> {
  let list: any;
  try {
    if (listCache) {
      let byKey = listCache.get(api);
      if (!byKey) { byKey = new Map(); listCache.set(api, byKey); }
      let pending = byKey.get(key);
      if (!pending) {
        pending = api(key, '/v1/tunnels/list');
        byKey.set(key, pending);
        pending.catch(() => undefined);
      }
      list = await pending;
    } else {
      list = await api(key, '/v1/tunnels/list');
    }
  }
  catch (error) { if (agentGone(error)) return { state: 'missing', what: 'agent' }; throw error; }
  if (!Array.isArray(list?.tunnels) || list.tunnels.length > 1000) throw new Error('Unexpected playit tunnel list');
  const matched = list.tunnels.some((entry: any) =>
    entry?.id === target.tunnelId
    && (!target.agentId || entry?.origin === undefined || entry?.origin?.details?.agent_id === target.agentId),
  );
  return matched ? { state: 'ok' } : { state: 'missing', what: 'tunnel' };
}

export interface HealthCheckContext {
  listCache: PlayitListCache;
}

/** One address to watch. `onDeleted`/`onRestored` run once when the verdict changes. */
export interface HealthTarget {
  id: string;
  check(context?: HealthCheckContext): Promise<HealthVerdict>;
  onDeleted?(what: DeletedPart): void | Promise<void>;
  onRestored?(): void | Promise<void>;
}

export interface AddressHealthOptions {
  targets(): Promise<HealthTarget[]>;
  /** A playit approval (or address setup) is in progress: skip this round. */
  busy?(): boolean;
  /** Called after a round in which any verdict changed (deleted, restored, or a target went away). */
  onChange?(): void;
  /** Normal time between checks of one address (default 5 minutes). */
  intervalMs?: number;
  /** Delay before the confirming second check (default 30 seconds). */
  confirmMs?: number;
  /** Longest wait while playit keeps failing (default 30 minutes). */
  maxBackoffMs?: number;
  now?(): number;
  /** false: the caller drives tick() itself (tests); default true schedules the checks with timers. */
  timers?: boolean;
}

interface Entry { misses: number; failures: number; nextAt: number; deleted: DeletedPart | null; target: HealthTarget }

export class AddressHealthMonitor {
  private readonly entries = new Map<string, Entry>();
  private readonly intervalMs: number;
  private readonly confirmMs: number;
  private readonly maxBackoffMs: number;
  private readonly now: () => number;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;
  private wakeAll = false;

  constructor(private readonly options: AddressHealthOptions) {
    this.intervalMs = Math.max(1, options.intervalMs ?? 300_000);
    this.confirmMs = Math.max(1, options.confirmMs ?? 30_000);
    this.maxBackoffMs = Math.max(this.intervalMs, options.maxBackoffMs ?? 1_800_000);
    this.now = options.now ?? Date.now;
  }

  /** Start watching: the first round runs right away. */
  start(): void { this.stopped = false; this.wake(); }

  stop(): void { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = undefined; }

  /** App start, the PC woke up, or the network came back: check every address now. */
  wake(): void {
    this.wakeAll = true;
    for (const entry of this.entries.values()) entry.nextAt = 0;
    this.schedule(0);
  }

  isDeleted(id: string): boolean { return Boolean(this.entries.get(id)?.deleted); }
  deletedPart(id: string): DeletedPart | null { return this.entries.get(id)?.deleted ?? null; }
  deleted(): Array<{ id: string; what: DeletedPart }> {
    return [...this.entries].filter(([, entry]) => entry.deleted).map(([id, entry]) => ({ id, what: entry.deleted! }));
  }

  /** The address was set up again (or removed on purpose): drop its verdict and check it again later. */
  forget(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    if (entry.deleted) this.notify();
  }

  /** One round: check every address that is due. Rounds never overlap. */
  tick(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.round().finally(() => { this.running = undefined; });
    return this.running;
  }

  private notify(): void { try { this.options.onChange?.(); } catch { /* the UI catches up on its next look */ } }

  private async round(): Promise<void> {
    if (this.options.busy?.()) { this.schedule(this.confirmMs); return; }
    let targets: HealthTarget[];
    try { targets = await this.options.targets(); }
    catch { this.schedule(this.intervalMs); return; }
    const now = this.now();
    let changed = false;
    const ids = new Set(targets.map((target) => target.id));
    for (const [id, entry] of this.entries) {
      if (ids.has(id)) continue;
      this.entries.delete(id);
      if (entry.deleted) changed = true;
    }
    const wakeAll = this.wakeAll;
    this.wakeAll = false;
    const roundContext: HealthCheckContext = { listCache: new Map() };
    for (const target of targets) {
      let entry = this.entries.get(target.id);
      if (!entry) { entry = { misses: 0, failures: 0, nextAt: 0, deleted: null, target }; this.entries.set(target.id, entry); }
      entry.target = target;
      if (!wakeAll && entry.nextAt > now) continue;
      if (this.options.busy?.()) break;
      let verdict: HealthVerdict;
      try { verdict = await target.check(roundContext); }
      catch {
        // Uncertain: neither a deletion nor proof of health. Wait longer each time playit keeps failing.
        entry.failures++;
        entry.nextAt = this.now() + Math.min(this.maxBackoffMs, this.intervalMs * 2 ** (entry.failures - 1));
        continue;
      }
      entry.failures = 0;
      if (verdict.state === 'ok') {
        entry.misses = 0;
        entry.nextAt = this.now() + this.intervalMs;
        if (entry.deleted) {
          entry.deleted = null; changed = true;
          try { await target.onRestored?.(); } catch { /* checked again next round */ }
        }
        continue;
      }
      entry.misses++;
      if (entry.misses < 2) { entry.nextAt = this.now() + this.confirmMs; continue; }
      entry.nextAt = this.now() + this.intervalMs;
      if (entry.deleted !== verdict.what) {
        entry.deleted = verdict.what; changed = true;
        try { await target.onDeleted?.(verdict.what); } catch { /* the verdict stands; the UI still shows it */ }
      }
    }
    if (changed) this.notify();
    const next = Math.min(...[...this.entries.values()].map((entry) => entry.nextAt), this.now() + this.intervalMs);
    this.schedule(Math.max(0, next - this.now()));
  }

  private schedule(delayMs: number): void {
    if (this.options.timers === false || this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = undefined; void this.tick().catch(() => undefined); }, Math.max(0, delayMs));
    this.timer.unref?.();
  }
}

/** Anything that holds a group's address key (the group's relay on this PC): its saved credential and its flag. */
export interface GroupAddressHolder {
  sharedAddressCredential(): { record: { agentId: string; tunnelId: string }; key: string } | 'unreadable' | null;
  markSharedAddressGone(gone: boolean): void;
}

/**
 * Health targets for the groups whose address key this PC holds (the group's relay runs here). A confirmed deletion
 * is recorded on the group, so every member sees that the group's address needs setting up again; a working answer
 * clears it again.
 */
export function groupHealthTargets(groups: Iterable<{ fingerprint: string; holder: GroupAddressHolder }>, api: PlayitApi): HealthTarget[] {
  const targets: HealthTarget[] = [];
  for (const { fingerprint, holder } of groups) {
    if (!/^[a-f0-9]{64}$/.test(fingerprint)) continue;
    let credential: ReturnType<GroupAddressHolder['sharedAddressCredential']>;
    try { credential = holder.sharedAddressCredential(); } catch { continue; }
    if (!credential || credential === 'unreadable' || !uuid(credential.record?.agentId) || !uuid(credential.record?.tunnelId)) continue;
    const { key, record } = credential;
    targets.push({
      id: `group:${fingerprint}`,
      check: (context) => checkPlayitAddress(api, key, record, context?.listCache),
      onDeleted: () => holder.markSharedAddressGone(true),
      onRestored: () => holder.markSharedAddressGone(false),
    });
  }
  return targets;
}

/*
 * The "remove the old address?" offer. Once a world uses its group's one address, the world's own address on this PC
 * is redundant. The user is asked once per world: Keep is remembered (the old address stays listed under Sharing →
 * Addresses with a Remove button), and a Remove that playit could not confirm yet is remembered and retried.
 */
interface Choices { version: 1; kept: string[]; removing: string[] }
const serverIdOK = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);

export interface OldAddressOffer { serverId: string; name: string; groupAddress: string; oldAddress: string | null; kept: boolean; removing: boolean }

export class OldAddressChoices {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly root: string) {}
  private get file(): string { return path.join(this.root, 'old-address-choices.json'); }

  async read(): Promise<Choices> {
    try {
      const value = JSON.parse(await readFile(this.file, 'utf8'));
      const list = (raw: unknown) => Array.isArray(raw) ? [...new Set(raw.filter(serverIdOK))].slice(0, 1000) : [];
      return { version: 1, kept: list(value?.kept), removing: list(value?.removing) };
    } catch { return { version: 1, kept: [], removing: [] }; }
  }

  private change(mutate: (choices: Choices) => void): Promise<Choices> {
    const next = this.queue.catch(() => undefined).then(async () => {
      const choices = await this.read();
      mutate(choices);
      await durableWriteJson(this.file, choices, { ensureDir: true, mode: 0o600 });
      return choices;
    });
    this.queue = next;
    return next;
  }

  /** The user pressed Keep: never ask again for this world. */
  keep(serverId: string): Promise<Choices> {
    if (!serverIdOK(serverId)) throw new Error('Invalid server id');
    return this.change((choices) => { if (!choices.kept.includes(serverId)) choices.kept.push(serverId); });
  }

  /** The user pressed Remove: remembered until playit confirms it, so it is retried after a restart. */
  removing(serverId: string): Promise<Choices> {
    if (!serverIdOK(serverId)) throw new Error('Invalid server id');
    return this.change((choices) => { if (!choices.removing.includes(serverId)) choices.removing.push(serverId); });
  }

  /** The old address is gone (removed, or the world was deleted): nothing is left to ask about. */
  done(serverId: string): Promise<Choices> {
    return this.change((choices) => { choices.kept = choices.kept.filter((id) => id !== serverId); choices.removing = choices.removing.filter((id) => id !== serverId); });
  }
}

/** A deleted address the window prompts about: this world's own address, or its group's address. */
export interface DeletedAddressPrompt { serverId: string; name: string; kind: 'own' | 'group'; what: DeletedPart | null; owner: boolean | null }
export interface AddressHealthView { deleted: DeletedAddressPrompt[]; offers: OldAddressOffer[] }

/**
 * What the window is told: which worlds' addresses were deleted on playit.gg (own: confirmed by this PC's checks;
 * group: as the group reports it, with whether this PC's user owns the group), and which worlds that now use their
 * group's working address still have an old address of their own here (with the user's Keep/Remove choice).
 */
export async function addressHealthView<S extends { id: string; name: string; sharedGroupAddress?: boolean }>(input: {
  servers: S[];
  deleted: Array<{ id: string; what: DeletedPart }>;
  groupViews: Map<string, { configured: boolean; address: string | null; needsSetup?: boolean; deleted?: boolean; youOwn?: boolean }>;
  leftover(server: S): Promise<{ address: string | null } | null>;
  choices: { kept: string[]; removing: string[] };
}): Promise<AddressHealthView> {
  const deleted: DeletedAddressPrompt[] = [], offers: OldAddressOffer[] = [];
  for (const server of input.servers) {
    const own = input.deleted.find((entry) => entry.id === `own:${server.id}`);
    if (own && server.sharedGroupAddress !== true) { deleted.push({ serverId: server.id, name: server.name, kind: 'own', what: own.what, owner: null }); continue; }
    const group = input.groupViews.get(server.id);
    if (!group?.configured || !group.address) continue;
    if (group.needsSetup && group.deleted) { deleted.push({ serverId: server.id, name: server.name, kind: 'group', what: null, owner: typeof group.youOwn === 'boolean' ? group.youOwn : null }); continue; }
    if (group.needsSetup || server.sharedGroupAddress !== true) continue;
    const leftover = await input.leftover(server).catch(() => null);
    if (!leftover) continue;
    offers.push({ serverId: server.id, name: server.name, groupAddress: group.address, oldAddress: leftover.address,
      kept: input.choices.kept.includes(server.id), removing: input.choices.removing.includes(server.id) });
  }
  return { deleted, offers };
}

/** The address card's status for a world whose own address was deleted on playit.gg (confirmed by two checks). */
export function deletedOwnStatus(what: DeletedPart) {
  return { state: 'error' as const, address: null, reservedAddress: null, joinAddress: null, verifiedAt: null, approveUrl: null,
    readiness: what === 'agent' ? 'agent-failure' as const : 'missing-binding' as const, repairAction: 'replace-deleted' as const, deleted: what,
    detail: what === 'agent' ? 'This PC’s playit agent was deleted on playit.gg.' : 'This world’s address was deleted on playit.gg.' };
}

/**
 * Remove a world's old address once it uses its group's address: its tunnel goes from playit.gg, and this PC's agent
 * too once no other world here uses it (the same rule as deleting a world; a PC keeping a group online keeps it). A
 * removal playit can't confirm now is remembered and retried later.
 */
export async function removeOldAddress(serverId: string, deps: {
  publicAddress: { release(serverId: string): Promise<{ released: boolean }>; retireAgentIfUnused(liveServerIds: Iterable<string>): Promise<{ retired: boolean }> };
  choices: OldAddressChoices;
  servers(): Promise<Array<{ id: string; sharedGroupAddress?: boolean }>>;
  keepsAGroupOnline(): boolean;
}): Promise<{ removed: boolean; agentRetired: boolean }> {
  const world = (await deps.servers()).find((entry) => entry.id === serverId);
  if (!world) throw new Error('That server is no longer in the library. Refresh and try again.');
  if (world.sharedGroupAddress !== true) throw new Error('This world still uses its own address, so it was not removed.');
  await deps.choices.removing(serverId);
  let released = false;
  try { released = (await deps.publicAddress.release(serverId)).released; } catch { released = false; }
  if (!released) return { removed: false, agentRetired: false };
  await deps.choices.done(serverId);
  const usingOwnAgent = (await deps.servers()).filter((entry) => entry.sharedGroupAddress !== true).map((entry) => entry.id);
  const agentRetired = !deps.keepsAGroupOnline() && (await deps.publicAddress.retireAgentIfUnused(usingOwnAgent).catch(() => ({ retired: false }))).retired;
  return { removed: true, agentRetired };
}
