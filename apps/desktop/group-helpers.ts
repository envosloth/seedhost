import { mkdir, readdir, access, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { AlwaysOnHost, type AlwaysOnStatus } from '../../src/core/always-on.js';
import { readRelayConfig } from '../../src/core/relay-friends-store.js';
import { readIdentityFingerprint } from '../../src/core/identity-store.js';
import type { PeerIdentity } from '../../src/core/peer-transport.js';
import type { AccountEndpoint } from '../../src/core/accounts.js';
import type { IdentityVault } from '../../src/core/identity-store.js';
import { readPendingHome, removeStagedHomes } from '../../src/core/keep-online.js';

/*
 * Per-group always-on helpers.
 *
 * A hosting group is one world lineage served by one relay identity, so each group's world gets its OWN helper
 * (identity, relay store, listeners) instead of aliasing every group onto a single shared helper:
 * - the primary helper under `baseRoot` keeps the historic role (the app-wide always-on PC, pairing codes) and
 *   hosts the first group created on this PC, preserving existing installs;
 * - every further group gets a fresh durable root at `baseRoot/groups/<uuid>` with its own encrypted identity.
 *
 * The filesystem is the registry: a root is a helper exactly when it contains `identity.json`. Nothing is ever
 * rebound: a root that has served a group is never reused for a different one.
 */

export interface GroupHelperRole {
  port?: number;
  gamePorts?: number[];
  reservedGamePorts?: number[];
  discoveryPort?: number;
  host?: string;
}
export interface GroupHelper { root: string; fingerprint: string; host: AlwaysOnHost }
export interface GroupHelpersDeps {
  /** Loads the OS-encrypted identity in a helper root, creating one the first time a root is used. */
  loadIdentity(root: string): Promise<PeerIdentity>;
  publishStoppedInitial?: (group: string, owner: string) => Promise<void>;
  /** Role options for a helper; `extra` helpers never answer the app-wide LAN pairing discovery. */
  role(extra: boolean): GroupHelperRole | Promise<GroupHelperRole>;
  /** The SeedHost account directory every helper registers with, so friends on other networks can reach it. */
  directory?: AccountEndpoint;
  /** OS-backed vault, so each group's helper can keep the group's one shared playit key encrypted at rest. */
  vault?: IdentityVault;
  /** The Seed Hosting device on this PC ("keep this group online" listens only where this device keeps a group online). */
  localDevice?: () => string | undefined;
}

export class GroupHelpers {
  private readonly entries = new Map<string, GroupHelper>();
  /** Within one process a primary root is handed out at most once, even before its relay store records the group. */
  private primaryTaken = false;
  constructor(readonly baseRoot: string, private readonly deps: GroupHelpersDeps) {}

  get groupsDir(): string { return path.join(this.baseRoot, 'groups'); }

  private async load(root: string, extra: boolean): Promise<GroupHelper> {
    const identity = await this.deps.loadIdentity(root);
    const role = await this.deps.role(extra);
    const options = { ...role, loadGroupIdentity: this.deps.loadIdentity, publishStoppedInitial: this.deps.publishStoppedInitial, ...(this.deps.directory ? { directory: this.deps.directory } : {}), ...(this.deps.vault ? { vault: this.deps.vault } : {}), ...(this.deps.localDevice ? { localDevice: this.deps.localDevice } : {}) };
    const host = new AlwaysOnHost(root, identity, extra ? { ...options, discoveryPort: role.discoveryPort ?? 0 } : options);
    return { root, fingerprint: identity.fingerprint, host };
  }

  private async hasIdentity(root: string): Promise<boolean> {
    try { await access(path.join(root, 'identity.json')); return true; } catch { return false; }
  }

  private async isMovedAway(root: string): Promise<boolean> {
    try { return (await readRelayConfig(root, 'Always-on PC')).movedTo?.done === true; }
    catch { return false; }
  }

  private async groupRoots(): Promise<string[]> {
    let names: string[];
    try { names = await readdir(this.groupsDir); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    return names.map((name) => path.join(this.groupsDir, name));
  }

  /**
   * Restore the primary helper plus every additional helper that is still referenced by the app state.
   * The primary identity is created on first run exactly like the historic single helper; additional roots are
   * only touched when they already carry an identity and some world (or pending group) still points at them.
   */
  async restoreAll(keep: (fingerprint: string) => boolean): Promise<void> {
    await mkdir(this.baseRoot, { recursive: true });
    const primary = await this.load(this.baseRoot, false);
    this.entries.set(primary.root, primary);
    await primary.host.restore();
    await removeStagedHomes(this.groupsDir);
    for (const root of await this.groupRoots()) {
      if (!await this.hasIdentity(root)) continue;
      // A group received from another PC serves only after that PC confirmed the move (finishHomeMove, then adopt).
      if (await readPendingHome(root).catch(() => true)) continue;
      // A folder whose group permanently moved away must never be restored or shadow a newer copy moved back here.
      if (await this.isMovedAway(root)) continue;
      const identity = await this.deps.loadIdentity(root);
      // A generation already served by a loaded helper (a rotated group inside the primary, or the same root
      // reached twice) must never be restored a second time: the duplicate cannot bind the same relay port and
      // would shadow the working entry by fingerprint.
      if (this.list().some(entry => entry.host.localGroupFingerprints().includes(identity.fingerprint))) continue;
      if (!keep(identity.fingerprint) && !await this.referencedGeneration(root, keep)) continue;
      const helper = await this.load(root, true);
      this.entries.set(helper.root, helper);
      await helper.host.restore();
    }
  }

  /** Inspect published generation pins without starting unreferenced listeners or inventing missing keys. */
  private async referencedGeneration(root: string, keep: (fingerprint: string) => boolean, depth = 0): Promise<boolean> {
    if (depth > 20) throw new Error('Too many nested group generations');
    let saved: Record<string, unknown>;
    try { saved = JSON.parse(await readFile(path.join(root, 'always-on.json'), 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
    for (const field of ['groupGeneration', 'retainedRoleGeneration']) {
      const generation = saved[field];
      if (generation === undefined) continue;
      if (typeof generation !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(generation)) throw new Error('Invalid saved group generation');
      const child = path.join(root, 'groups', generation);
      await access(path.join(child, 'identity.json'));
      const identity = await this.deps.loadIdentity(child);
      if (keep(identity.fingerprint) || await this.referencedGeneration(child, keep, depth + 1)) return true;
    }
    return false;
  }

  /** Whether the primary helper has never served a group (its relay store carries no owner, members or history). */
  private async primaryIsFree(): Promise<boolean> {
    try {
      const config = await readRelayConfig(this.baseRoot, 'Always-on PC');
      return config.trusted.length === 0 && config.history.length === 0 && config.owner === undefined;
    } catch { return false; }
  }

  /**
   * Reserve a helper for a NEW group: the free primary root when it has never served a group (continuity with
   * existing installs), otherwise a fresh durable root. The returned helper is not started yet; the caller
   * enables it. A root that already serves any group is never rebound, and the primary root is handed out at
   * most once per process run.
   */
  async create(): Promise<GroupHelper> {
    if (!this.primaryTaken && await this.primaryIsFree() && !this.primaryTaken) {
      this.primaryTaken = true;
      for (const entry of this.list()) if (entry.root === this.baseRoot) return entry;
      const primary = await this.load(this.baseRoot, false);
      this.entries.set(primary.root, primary);
      return primary;
    }
    const root = path.join(this.groupsDir, randomUUID());
    await mkdir(root, { recursive: true });
    const helper = await this.load(root, true);
    this.entries.set(helper.root, helper);
    return helper;
  }

  /**
   * Serve a group that moved to this PC ("keep this group online"): `root` is the folder receiveGroupHome wrote under
   * groupsDir, already confirmed by the old PC (finishHomeMove returned 'serving').
   */
  async adopt(root: string): Promise<GroupHelper> {
    if (path.dirname(path.resolve(root)) !== path.resolve(this.groupsDir)) throw new Error('A received group must live in this PC’s group folder');
    if (await readPendingHome(root)) throw new Error('This group is still moving to this PC');
    const fingerprint = await readIdentityFingerprint(root);
    if (!fingerprint) throw new Error('The received group has no identity');
    const existing = this.forFingerprint(fingerprint);
    const existingHost = existing?.host.forGroupFingerprint(fingerprint);
    if (existing && existingHost && !existingHost.movedAway && existingHost.groupRelay) return existing;
    try { await access(path.join(root, 'always-on.json')); }
    catch { await writeFile(path.join(root, 'always-on.json'), JSON.stringify({ version: 1, enabled: false, groupEnabled: true }), { mode: 0o600 }); }
    const helper = await this.load(root, true);
    this.entries.set(helper.root, helper);
    await helper.host.restore();
    return helper;
  }

  list(): GroupHelper[] { return [...this.entries.values()]; }
  primary(): GroupHelper | undefined { return this.list().find((entry) => entry.root === this.baseRoot); }

  /**
   * Every group served from this PC whose relay was disbanded, including replaced generations nested under a helper,
   * read straight from disk. Read-only: no identity key is loaded or created and no listener opens. An unreadable
   * group store is skipped (its own recovery path reports it); the walk is bounded.
   */
  async disbandedGroupFingerprints(): Promise<string[]> {
    const found: string[] = [];
    let visited = 0;
    const visit = async (root: string, depth: number): Promise<void> => {
      if (depth > 20 || ++visited > 500) return;
      try {
        if ((await readRelayConfig(root, 'Always-on PC')).disbandedBy) {
          const fingerprint = await readIdentityFingerprint(root);
          if (fingerprint && !found.includes(fingerprint)) found.push(fingerprint);
        }
      } catch { /* left for its own recovery path */ }
      let names: string[];
      try { names = await readdir(path.join(root, 'groups')); } catch { return; }
      for (const name of names.sort()) await visit(path.join(root, 'groups', name), depth + 1);
    };
    await visit(this.baseRoot, 0);
    return found;
  }
  forFingerprint(fingerprint: string | undefined | null): GroupHelper | undefined {
    if (!fingerprint) return undefined;
    const matches = this.list().filter(entry => entry.host.localGroupFingerprints().includes(fingerprint));
    return matches.find(entry => Boolean(entry.host.forGroupFingerprint(fingerprint)?.groupRelay)) ?? matches[0];
  }

  async statuses(): Promise<AlwaysOnStatus[]> {
    const statuses: AlwaysOnStatus[] = [];
    for (const entry of this.list()) statuses.push(await entry.host.status());
    return statuses;
  }

  /** Gateway ports of every running helper: they must be treated as reserved by managed Minecraft servers. */
  async runningGamePorts(): Promise<number[]> {
    const ports = new Set<number>();
    for (const status of await this.statuses()) if (status.running && status.gamePort !== null) ports.add(status.gamePort);
    return [...ports];
  }

  async closeAll(): Promise<void> {
    for (const entry of this.list()) await entry.host.close().catch(() => undefined);
  }
}
