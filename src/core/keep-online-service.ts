import { randomUUID } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { PeerIdentity } from './peer-transport.js';
import type { IdentityVault } from './identity-store.js';
import type { RelayNode } from './relay.js';
import type { AlwaysOnHost } from './always-on.js';
import { AlwaysOnRunner, finishHomeMove, migrateAlwaysOn, readPendingHome, receiveGroupHome, relayAlwaysOnStatus, relayKeepOnlineApprove,
  relayKeepOnlineRequest, type AlwaysOnRunnerApp, type AlwaysOnView } from './keep-online.js';
import type { AlwaysOnMode } from './relay-friends-store.js';

/*
 * "Keep this group online" inside one PC's Seed Hosting (docs/always-on.md): ties the group helpers this PC runs, its
 * own playit agent and the app together. Electron-free; the desktop main process creates one and forwards IPC to it.
 */

export interface KeepOnlineApp extends AlwaysOnRunnerApp {
  readonly identity: PeerIdentity;
  getState(): Promise<Awaited<ReturnType<AlwaysOnRunnerApp['getState']>> & { peers: Array<{ fingerprint: string; host: string; port: number; name?: string }> }>;
}
export interface KeepOnlineHelpers {
  readonly groupsDir: string;
  list(): Array<{ fingerprint: string; host: AlwaysOnHost }>;
  adopt(root: string): Promise<{ fingerprint: string; host: AlwaysOnHost }>;
}
export interface KeepOnlinePublic {
  agentApproved(): Promise<boolean>;
  enableGroupGateway(groupFingerprint: string, port: number): Promise<unknown>;
  groupGatewayStatus(groupFingerprint: string): { state: string; address: string | null; detail: string };
}
export interface KeepOnlineDeps {
  app: KeepOnlineApp;
  helpers: KeepOnlineHelpers;
  publicAddress: KeepOnlinePublic;
  vault: IdentityVault;
  /** Why this PC cannot run Minecraft (Address + server), in plain words; null when it can. */
  javaProblem: () => Promise<string | null>;
  log?: (line: string) => void;
  /** How old a committed move's marker must be before this PC serves the group without the old PC's answer. */
  giveUpAfterMs?: number;
}
export type KeepOnlineSetting = AlwaysOnMode | 'off';
export interface KeepOnlineStatus {
  fingerprint: string;
  mode: KeepOnlineSetting;
  keptBy: string | null;
  keptByThisPc: boolean;
  /** This PC asked to keep the group online and the owner has not allowed it yet. */
  waitingForOwner: boolean;
  /** Another member asks to keep the group online (shown to the owner, who can allow or decline). */
  request: { device: string; deviceName: string; mode: AlwaysOnMode; approved: boolean } | null;
  youOwn: boolean;
  /** The group's address (only known on the PC that keeps it online). */
  address: string | null;
  addressState: string | null;
  addressDetail: string | null;
  /** Why "Address + server" can't run the world here right now, if it tried. */
  problem: string | null;
  /** The setting was turned on by the 0.9 upgrade (the group already stored its world on that PC), not by a person. */
  migrated: boolean;
}

export class KeepOnlineService {
  private readonly runners = new Map<string, AlwaysOnRunner>();
  /** Groups this PC asked to keep online (group fingerprint → mode), moved here once the owner allows it. */
  private readonly asked = new Map<string, AlwaysOnMode>();
  private timer?: NodeJS.Timeout;
  private ticking?: Promise<string>;
  constructor(private readonly deps: KeepOnlineDeps) {}

  private get me(): string { return this.deps.app.identity.fingerprint; }
  private log(line: string): void { this.deps.log?.(line); }

  /** Every group authority running on this PC, by group fingerprint. */
  private localGroups(): Map<string, { host: AlwaysOnHost; relay: RelayNode }> {
    const found = new Map<string, { host: AlwaysOnHost; relay: RelayNode }>();
    for (const entry of this.deps.helpers.list()) for (const fingerprint of entry.host.localGroupFingerprints()) {
      const host = entry.host.forGroupFingerprint(fingerprint), relay = host?.groupRelay;
      if (host && relay && !relay.movedAway) found.set(fingerprint, { host, relay });
    }
    return found;
  }

  /** Whether this PC keeps any group online (its group address runs on this PC's own playit agent). */
  keepsAGroupOnline(): boolean {
    for (const { relay } of this.localGroups().values()) if (relay.alwaysOn?.device === this.me) return true;
    return false;
  }

  private async peer(fingerprint: string) {
    const peer = (await this.deps.app.getState()).peers.find(entry => entry.fingerprint === fingerprint);
    if (!peer) throw new Error('This PC is not in that hosting group');
    return peer;
  }

  /**
   * Finish one received move (docs/always-on.md, failure table): ask the old PC again, or, once a committed marker is
   * `giveUpAfterMs` old, serve without its answer. Serves the group here on 'serving'.
   */
  private async finishMove(root: string): Promise<'serving' | 'cancelled' | 'waiting'> {
    const pending = await readPendingHome(root).catch(() => null);
    if (!pending) return 'waiting';
    const age = Date.now() - (await stat(path.join(root, 'home-pending.json')).then(info => info.mtimeMs).catch(() => Date.now()));
    const result = await finishHomeMove(this.deps.app.identity, root, { markerAgeMs: age, giveUpAfterMs: this.deps.giveUpAfterMs }).catch(() => 'waiting' as const);
    if (result === 'serving') {
      await this.deps.helpers.adopt(root);
      this.asked.delete(pending.from.fingerprint);
      await this.apply(pending.from.fingerprint).catch(error => this.log('Keeping the group online: ' + String((error as Error)?.message ?? error)));
      this.log('This PC now keeps the group online.');
    }
    return result;
  }

  /** Every received move still waiting on this PC; returns the groups that are still on their way here. */
  private async finishPendingMoves(): Promise<{ moved: boolean; waiting: Set<string> }> {
    const waiting = new Set<string>();
    let moved = false;
    for (const name of await readdir(this.deps.helpers.groupsDir).catch(() => [] as string[])) {
      if (name.endsWith('.staging')) continue;
      const root = path.join(this.deps.helpers.groupsDir, name);
      const pending = await readPendingHome(root).catch(() => null);
      if (!pending) continue;
      const result = await this.finishMove(root).catch(error => {
        this.log('Keeping the group online on this PC: ' + String((error as Error)?.message ?? error));
        return 'waiting' as const;
      });
      if (result === 'serving') moved = true;
      else if (result === 'waiting') waiting.add(pending.from.fingerprint);
    }
    return { moved, waiting };
  }

  /** At start-up: finish moves that reached this PC, decide the 0.9 upgrade once per group, and apply every setting. */
  async restore(): Promise<void> {
    await this.finishPendingMoves();
    for (const [fingerprint, { relay }] of this.localGroups()) {
      if (await migrateAlwaysOn(relay, this.me).catch(() => false)) this.log('This group was already kept online by this PC; it is now “Address + hand-offs” here.');
      await this.apply(fingerprint).catch(error => this.log('Keeping the group online: ' + String((error as Error)?.message ?? error)));
    }
  }

  /** Make this PC match the group's setting: player port, address tunnel and (Address + server) the runner. */
  private async apply(fingerprint: string): Promise<void> {
    const local = this.localGroups().get(fingerprint);
    const runner = this.runners.get(fingerprint);
    if (!local) { runner?.stop(); this.runners.delete(fingerprint); return; }
    const port = await local.host.ensureKeepOnlineListener();
    const on = local.relay.alwaysOn;
    if (port !== null && await this.deps.publicAddress.agentApproved()) {
      const current = this.deps.publicAddress.groupGatewayStatus(fingerprint);
      if (current.state === 'off' || current.state === 'error') await this.deps.publicAddress.enableGroupGateway(fingerprint, port);
    }
    if (on?.mode === 'server' && on.device === this.me) {
      if (!runner) { const next = new AlwaysOnRunner(this.deps.app, local.relay, { log: line => this.log(line) }); next.start(); this.runners.set(fingerprint, next); void next.tick().catch(() => undefined); }
    } else if (runner) { this.runners.delete(fingerprint); await runner.retire(); }
  }

  async status(fingerprint: string): Promise<KeepOnlineStatus> {
    const local = this.localGroups().get(fingerprint);
    let view: AlwaysOnView;
    if (local) {
      await local.relay.reload();
      const on = local.relay.alwaysOn, ask = local.relay.keepOnlineRequest;
      const name = (device: string) => local.relay.trusted.find(member => member.fingerprint === device)?.name ?? 'a PC that left';
      view = { alwaysOn: on ? { mode: on.mode, device: on.device, deviceName: name(on.device), since: on.since, migrated: on.migrated === true } : null,
        request: ask ? { device: ask.device, deviceName: name(ask.device), mode: ask.mode, approved: ask.approved, at: ask.at } : null,
        moving: false, youKeepItOnline: on?.device === this.me, youOwn: local.relay.owner === this.me };
    } else view = await relayAlwaysOnStatus(this.deps.app.identity, await this.peer(fingerprint));
    const here = Boolean(local && view.alwaysOn?.device === this.me);
    const address = here ? this.deps.publicAddress.groupGatewayStatus(fingerprint) : null;
    return {
      fingerprint, mode: view.alwaysOn?.mode ?? 'off', keptBy: view.alwaysOn?.deviceName ?? null, keptByThisPc: here,
      waitingForOwner: Boolean(view.request && view.request.device === this.me && !view.request.approved),
      request: view.request && view.request.device !== this.me ? { device: view.request.device, deviceName: view.request.deviceName, mode: view.request.mode, approved: view.request.approved } : null,
      youOwn: view.youOwn, address: address?.address ?? null, addressState: address?.state ?? null, addressDetail: address?.detail ?? null,
      problem: this.runners.get(fingerprint)?.lastError ?? null,
      migrated: view.alwaysOn?.migrated === true,
    };
  }

  /** The switch, on this PC. */
  async set(fingerprint: string, setting: KeepOnlineSetting): Promise<KeepOnlineStatus> {
    if (setting !== 'off' && setting !== 'address' && setting !== 'server') throw new Error('Unknown setting');
    if (setting === 'server') {
      const problem = await this.deps.javaProblem();
      if (problem) throw new Error(`Address + server needs Java on this PC: ${problem} Choose “Address + hand-offs”, or set up Java first.`);
    }
    const local = this.localGroups().get(fingerprint);
    if (local) {
      await local.relay.reload();
      const on = local.relay.alwaysOn;
      if (local.relay.owner !== this.me && on?.device !== this.me) throw new Error('Only the group owner, or the PC that keeps the group online, can change this');
      await local.relay.setAlwaysOn(this.me, setting === 'off' ? null : setting);
      this.asked.delete(fingerprint);
      await this.apply(fingerprint);
      return this.status(fingerprint);
    }
    if (setting === 'off') { this.asked.delete(fingerprint); return this.status(fingerprint); }
    const view = await relayKeepOnlineRequest(this.deps.app.identity, await this.peer(fingerprint), setting);
    this.asked.set(fingerprint, setting);
    if (view.request?.approved) await this.tick();
    return this.status(fingerprint);
  }

  /** The owner allows (or declines) another member's PC to keep the group online. */
  async approve(fingerprint: string, device: string, allow: boolean): Promise<KeepOnlineStatus> {
    await relayKeepOnlineApprove(this.deps.app.identity, await this.peer(fingerprint), device, allow);
    return this.status(fingerprint);
  }

  /** Background step: move allowed groups here; re-apply settings (a playit approval that arrived later, a mode change). */
  tick(): Promise<string> {
    this.ticking ??= this.tickOnce().finally(() => { this.ticking = undefined; });
    return this.ticking;
  }

  private async tickOnce(): Promise<string> {
    // A group already on its way here (the old PC's answer was lost, or it went offline after the commit) is finished
    // first, every tick; it is never fetched a second time.
    const pending = await this.finishPendingMoves();
    let result = pending.moved ? 'moved' : 'idle';
    for (const [fingerprint] of this.asked) {
      if (this.localGroups().has(fingerprint)) { this.asked.delete(fingerprint); continue; }
      if (pending.waiting.has(fingerprint)) continue;
      const peer = await this.peer(fingerprint).catch(() => null);
      if (!peer) { this.asked.delete(fingerprint); continue; }
      const view = await relayAlwaysOnStatus(this.deps.app.identity, peer).catch(() => null);
      if (!view?.request || view.request.device !== this.me) { if (view) this.asked.delete(fingerprint); continue; }
      if (!view.request.approved) continue;
      try {
        const root = path.join(this.deps.helpers.groupsDir, randomUUID());
        await receiveGroupHome(this.deps.app.identity, peer, root, this.deps.vault);
        if (await this.finishMove(root) === 'serving') result = 'moved';
      } catch (error) { this.log('Keeping the group online on this PC: ' + String((error as Error)?.message ?? error)); result = 'failed'; }
    }
    for (const fingerprint of this.localGroups().keys()) await this.apply(fingerprint).catch(() => undefined);
    return result;
  }

  start(intervalMs = 15_000): void {
    this.stop();
    this.timer = setInterval(() => { void this.tick().catch(() => undefined); }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer); this.timer = undefined;
    for (const runner of this.runners.values()) runner.stop();
    this.runners.clear();
  }
}
