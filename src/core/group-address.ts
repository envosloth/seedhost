import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { IdentityVault } from './identity-store.js';
import { AGENT_CHECK_IN_MS, PublicAddress, agentLogRefusal, createOnceAgentCheckedIn, playitAgentMissing, tunnelEndpoints, type PublicAddressDeps, type PublicStatus } from './public-address.js';
import { ensureBedrockTunnel, removeBedrockTunnels, type BedrockEndpoint } from './bedrock-tunnel.js';
import { PlayitApiRefusal } from './playit-network.js';

/** The group's one Bedrock (UDP) tunnel, on the group's own agent next to its Java tunnel. */
export const GROUP_BEDROCK_TUNNEL = 'Seed Hosting Bedrock group';

/*
 * One public playit.gg address for a whole hosting group.
 *
 * A group owns exactly one dedicated playit agent, approved once by the group owner: its key belongs to the group,
 * never to a person's main agent. Whichever PC holds the hosting lease runs that agent, so the tunnel answers from
 * the PC that is actually hosting instead of being routed through the owner's PC. The tunnel forwards to the
 * hosting PC's own Minecraft port; when a copy listens on a different port, the hosting PC re-points the same
 * tunnel through playit's API (same tunnel, same address).
 *
 * Only the lease holder can ask the relay for the key, and the key only ever travels over the group's pinned TLS
 * channel. A PC keeps it (OS-encrypted through the app's vault, in the group's own folder under the app root, never
 * in a server folder) only while it hosts: Stop, a handoff, leaving, removal and a restart all delete it. The
 * owner's PC additionally keeps it between approving the agent and the group saving it.
 */

const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const fingerprintOK = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hostName = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,62}\.(?:tun\.ply\.gg|(?:[a-z0-9]{1,8}\.)?joinmc\.link)$/.test(value);
const portOK = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;

/** What every member has to agree on: which agent, which tunnel, which name, which local port. */
export interface SharedAddressRecord {
  version: 1;
  agentId: string;
  tunnelId: string;
  tunnelName: string;
  address: string;
  port: number;
}
/** What the server page shows: identical on every PC of the group. */
export interface SharedAddressStatus {
  configured: boolean;
  address: string | null;
  port: number | null;
  hosting: boolean;
  detail: string;
  /** When Minecraft last answered through the address (a real status ping from this PC), else null. */
  verifiedAt?: number | null;
  /** The group's agent or tunnel was deleted on playit.gg: the owner sets the address up again (one press). */
  needsSetup?: boolean;
  /** With needsSetup: playit confirmed the deletion (not merely an address that is off or still being set up). */
  deleted?: boolean;
  /** With deleted: whether this PC's user owns the group (and so can set it up again); absent when unknown. */
  youOwn?: boolean;
}

/**
 * Whether an error is the group's own refusal of this PC: removed from the group, or the group disbanded. Only that
 * deletes what this PC kept for the group's address; a network or TLS failure never does, whatever its text.
 */
export function groupMembershipRefused(message: unknown): boolean {
  return /^Relay refused: (?:Invite required; untrusted (?:device|request) refused|This group is permanently disbanded|Invite has been revoked: group disbanded)/.test(String(message ?? ''));
}

/** How long one answer through the group's address counts as "players can join now". */
export const SHARED_VERIFIED_MS = 30_000;

/**
 * The join-address record the server card and Server page show for a group world with a shared address. It is the
 * same address on every member's PC; it is only "verified" when Minecraft answered through it recently, never just
 * because the group says someone is hosting.
 */
export function sharedJoinRecord(serverId: string, view: SharedAddressStatus, now = Date.now()) {
  const verified = view.hosting && typeof view.verifiedAt === 'number' && view.verifiedAt > 0 && now - view.verifiedAt <= SHARED_VERIFIED_MS;
  return { address: view.address, reachability: verified ? 'verified' as const : 'unverified' as const, source: 'playit' as const,
    targetServerId: serverId, numericAddress: null, nameReady: null, shared: true as const, hosting: view.hosting,
    ...(view.needsSetup ? { needsSetup: true as const, detail: view.detail } : {}),
    ...(view.needsSetup && view.deleted ? { deleted: true as const, ...(typeof view.youOwn === 'boolean' ? { youOwn: view.youOwn } : {}) } : {}) };
}
export interface SharedAddressDeps {
  vault: IdentityVault;
  api: (key: string, route: string, payload?: unknown) => Promise<any>;
  claim: PublicAddressDeps['claim'];
  probe: PublicAddressDeps['probe'];
  openBrowser?: PublicAddressDeps['openBrowser'];
  /** Closes the group's own approval window once its approval step has ended. */
  closeBrowser?: PublicAddressDeps['closeBrowser'];
  adoptKey?: PublicAddressDeps['adoptKey'];
  binary?: PublicAddressDeps['binary'];
  binaryDir?: PublicAddressDeps['binaryDir'];
  fetchBinary?: PublicAddressDeps['fetchBinary'];
  pollMs?: number;
  createVisibleMs?: number;
  /** How long the group's new agent may take to come online at playit before its tunnel can be made. */
  agentReadyMs?: number;
  /** How long playit may take to assign the group's new address. */
  addressReadyMs?: number;
  /** Called with each step of the owner's setup (so the UI can show what it is waiting for). */
  onSetupProgress?: (detail: string) => void;
  /** One line per setup step for the approval trace (never keys or full claim codes). */
  trace?: (line: string) => void;
  /** Plain-English startup timing log callback (never keys or secrets). */
  log?: (line: string) => void;
}

/** Where the owner's setup got to: the group's agent and the one tunnel it reserved for the group. */
interface SetupReservation { version: 1; agentId: string; tunnelName: string; tunnelId: string | null; port: number }
/** How long playit may take to assign a new tunnel's address. */
const ADDRESS_READY_MS = 120_000;
const AGAIN = 'press “Set up the group’s address…” again';
/** playit turned the group's new agent off: the owner's playit account has more agents than its plan allows. */
export const GROUP_AGENT_OVER_LIMIT = 'playit turned off the group’s new playit agent because your playit.gg account has more agents than its plan allows. Delete old agents you no longer use at playit.gg/account/agents, then press Set up the group’s address… again. Your approval is kept, so you won’t need to approve again.';
export const GROUP_AGENT_OFFLINE = `playit hasn’t seen the group’s new agent come online yet, so it can’t make the address. Check this PC’s internet connection, then ${AGAIN}. Your approval is kept, so you won’t need to approve again.`;
export const GROUP_ADDRESS_SLOW = `playit is still preparing the group’s address. Wait a minute, then ${AGAIN}. Seed Hosting picks up the same address, so no new approval is needed.`;

/** `hosting` marks a copy held only for the current hosting session (any leftover is deleted at the next start). */
interface Stored { version: 1; record: SharedAddressRecord; encryptedKey: string; hosting: boolean }

export function validateSharedAddressRecord(value: unknown): SharedAddressRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid group public address');
  const row = value as Record<string, unknown>;
  if (row.version !== 1 || !uuid(row.agentId) || !uuid(row.tunnelId) || typeof row.tunnelName !== 'string' ||
      !row.tunnelName.trim() || row.tunnelName.length > 100 || /[a-fA-F0-9]{32,}/.test(row.tunnelName) ||
      !hostName(row.address) || !portOK(row.port)) throw new Error('Invalid group public address');
  return { version: 1, agentId: row.agentId, tunnelId: row.tunnelId, tunnelName: row.tunnelName, address: row.address, port: row.port };
}

/** Where one group's credential lives on this PC: under the app root, never inside a server folder. */
export function groupAddressDir(root: string, fingerprint: string): string {
  if (!fingerprintOK(fingerprint)) throw new Error('Invalid hosting group');
  return path.join(root, 'group-address', createHash('sha256').update(fingerprint).digest('hex').slice(0, 32));
}

/** The group's address stopped working because its playit agent or tunnel was deleted on playit.gg. */
export const GROUP_ADDRESS_DELETED = 'The group’s address stopped working: its playit agent or tunnel was deleted on playit.gg. The group owner can set it up again.';
/** The same, as a member sees it: only the owner can set the group's address up again. */
export const GROUP_ADDRESS_DELETED_MEMBER = 'The group address was deleted on playit.gg. The owner needs to set it up again.';

/** Whether starting the group's address failed because playit no longer has the group's agent or its tunnel. */
export function groupAddressGoneAtPlayit(error: unknown): boolean {
  return playitAgentMissing(error) || /^The group’s playit tunnel is gone\b/.test(String((error as Error)?.message ?? error));
}

/**
 * The group was closed (or its owner deleted the group's world): delete the group's Java tunnel and its Bedrock tunnel
 * from playit.gg with the group's own key. Resolves once playit no longer lists them, or when playit no longer knows
 * the group's agent at all (its tunnels went with it). Throws when playit can't be reached or still lists them, so
 * the caller retries later. playit's API cannot delete an agent itself; the owner removes it on playit.gg.
 */
export async function removeGroupAddress(api: SharedAddressDeps['api'], key: string, target: { agentId: string; tunnelId: string }, pollMs = 1500): Promise<void> {
  if (!uuid(target.agentId) || !uuid(target.tunnelId)) throw new Error('Invalid group public address');
  const listed = async (): Promise<boolean> => {
    const answer = await api(key, '/v1/tunnels/list');
    if (!Array.isArray(answer?.tunnels) || answer.tunnels.length > 1000) throw new Error('Unexpected playit tunnel list');
    return answer.tunnels.some((entry: any) => entry?.id === target.tunnelId && entry?.origin?.details?.agent_id === target.agentId);
  };
  try {
    if (await listed()) {
      try { await api(key, '/tunnels/delete', { tunnel_id: target.tunnelId }); }
      catch (error) { if (!(error instanceof PlayitApiRefusal && error.code === 'TunnelNotFound')) throw error; }
    }
    await removeBedrockTunnels(api, key, { agentId: target.agentId, name: GROUP_BEDROCK_TUNNEL, pollMs });
    // The list lags a few seconds behind a deletion: confirm it before the job is dropped.
    for (let attempt = 0; ; attempt++) {
      if (!await listed()) return;
      if (attempt >= 10) throw new Error('playit still lists the group’s address. Seed Hosting tries again later.');
      await new Promise((resolve) => setTimeout(resolve, Math.max(1, pollMs)));
    }
  } catch (error) {
    if (playitAgentMissing(error)) return;
    throw error;
  }
}

export class GroupSharedAddress {
  private readonly dir: string;
  private credential?: PublicAddress;
  private running = false;
  private bedrock: BedrockEndpoint | null = null;
  /** Why the group's Bedrock address could not be published by this PC (the Java address is unaffected). */
  bedrockError: string | null = null;

  constructor(readonly root: string, readonly fingerprint: string, private readonly deps: SharedAddressDeps) {
    this.dir = groupAddressDir(root, fingerprint);
  }

  private get storedFile(): string { return path.join(this.dir, 'shared.json'); }

  /**
   * The playit agent process for this group while this PC hosts: it runs with exactly the group's key and can never
   * fall back to a playit approval, so a member never has to sign in. (The owner's one-time setup has its own agent
   * process, see setupCredentialFor.)
   */
  private credentialFor(port: number, key: string, agentId?: string): PublicAddress {
    if (this.credential) return this.credential;
    const refuse = async () => { throw new Error('The group’s own playit agent is used here; no playit sign-in is needed or asked for.'); };
    this.credential = new PublicAddress(this.dir, {
      vault: this.deps.vault, api: this.deps.api, probe: this.deps.probe, binary: this.deps.binary, binaryDir: this.deps.binaryDir,
      fetchBinary: this.deps.fetchBinary, pollMs: this.deps.pollMs, createVisibleMs: this.deps.createVisibleMs, trace: this.deps.trace,
      log: this.deps.log, knownAgentId: agentId,
      claim: refuse, openBrowser: refuse, adoptKey: async () => key, claimTimeoutMs: 1,
      agentOnly: true, target: () => ({ host: '127.0.0.1', port }),
    });
    return this.credential;
  }

  async read(): Promise<Stored | null> {
    try {
      const value = JSON.parse(await readFile(this.storedFile, 'utf8')) as Stored;
      const record = validateSharedAddressRecord(value?.record);
      if (typeof value?.encryptedKey !== 'string' || !value.encryptedKey || value.encryptedKey.length > 8192) throw new Error('Invalid group public address credential');
      return { version: 1, record, encryptedKey: value.encryptedKey, hosting: value.hosting === true };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Error('The group’s saved public address cannot be read or is damaged.');
    }
  }

  /** The owner's approved-but-not-yet-published credential, decrypted only in memory. */
  async pending(): Promise<{ record: SharedAddressRecord; key: string } | null> {
    const stored = await this.read();
    if (!stored || stored.hosting) return null;
    return { record: stored.record, key: this.deps.vault.decrypt(Buffer.from(stored.encryptedKey, 'base64')) };
  }

  private async write(record: SharedAddressRecord, key: string, hosting: boolean): Promise<void> {
    if (typeof key !== 'string' || !/^[a-fA-F0-9]{32,256}$/.test(key)) throw new Error('The group’s playit key has an unexpected shape');
    const stored: Stored = { version: 1, record: validateSharedAddressRecord(record), encryptedKey: this.deps.vault.encrypt(key).toString('base64'), hosting };
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const temporary = `${this.storedFile}.${randomUUID()}.tmp`;
    const handle = await open(temporary, 'wx', 0o600);
    try { try { await handle.writeFile(JSON.stringify(stored)); await handle.sync(); } finally { await handle.close(); } await rename(temporary, this.storedFile); }
    finally { await rm(temporary, { force: true }); }
  }

  /**
   * Delete every copy of the group key on this PC (the saved credential, the agent's own encrypted binding, its
   * short-lived secret file and its log). The verified playit download in `bin` holds no secret and is kept.
   */
  async forget(): Promise<void> {
    if (this.credential) throw new Error('The group’s playit agent is still running on this PC');
    await rm(this.storedFile, { force: true });
    const agentDir = path.join(this.dir, 'public-address');
    let names: string[] = [];
    try { names = await readdir(agentDir); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    for (const name of names) if (name !== 'bin') await rm(path.join(agentDir, name), { recursive: true, force: true });
  }

  /**
   * The owner's one-time setup: approve ONE dedicated playit agent for this group (its own claim, so the owner's
   * personal agent key is never shared) and create the single tunnel every member will use.
   *
   * Everything the setup has achieved so far is kept in its own folder (`setup/`) until the group has saved the
   * address, so pressing the button again after a failure carries on where it stopped: the same approved agent (no
   * second approval, no agent left behind on the owner's playit account) and the same tunnel (so the same address).
   * Hosting a world in between never touches that folder. The agent runs while the setup runs (playit only makes a
   * tunnel for an agent it has seen online) and is stopped again before this returns.
   */
  async provision(port: number): Promise<{ record: SharedAddressRecord; key: string }> {
    if (!portOK(port)) throw new Error('Invalid Minecraft port for a group public address');
    const existing = await this.pending();
    if (existing) return existing;
    if (this.credential) throw new Error('The group’s playit agent is running on this PC; stop hosting first');
    if (this.setupCredential) throw new Error('The group’s address is already being set up on this PC.');
    await this.forget();
    const trace = (line: string) => { try { this.deps.trace?.('group address: ' + line); } catch { /* tracing never breaks the setup */ } };
    try {
      trace('setup started');
      let key: string, agentId: string, tunnel: any, reservation: SetupReservation;
      // A saved approval playit no longer knows (the agent was deleted on playit.gg) can still pass playit's agent
      // check for a while and only fail when the tunnel is made. Wherever that shows, the dead approval is thrown away
      // and the approval window opens again in the same press: at most once, so a press never loops.
      for (let attempt = 0; ; attempt++) {
        const reused = await this.setupCredentialFor(port).hasSaved();
        try {
          ({ key, agentId } = await this.setupAgent(port, trace));
          ({ tunnel, reservation } = await this.setupTunnel(key, agentId, port, trace));
          break;
        } catch (error) {
          if (!reused || attempt > 0 || !playitAgentMissing(error)) throw error;
          trace('playit no longer knows the agent approved earlier; approving a new one');
          await this.clearSetup();
        }
      }
      const { hostname } = tunnelEndpoints(tunnel);
      const record = validateSharedAddressRecord({ version: 1, agentId, tunnelId: tunnel.id, tunnelName: reservation.tunnelName, address: hostname, port: reservation.port });
      await this.stopSetupAgent();
      await this.write(record, key, false);
      trace('tunnel ready: ' + hostname);
      return { record, key };
    } catch (error) {
      trace('failed: ' + String((error as Error)?.message ?? error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 300));
      throw error;
    } finally {
      this.setupProgress = null;
      await this.stopSetupAgent();
    }
  }

  private setupProgress: { detail: string } | null = null;
  private setupCredential?: PublicAddress;
  private get setupDir(): string { return path.join(this.dir, 'setup'); }
  private get setupFile(): string { return path.join(this.setupDir, 'setup.json'); }

  /** What the owner's setup is doing right now (shown under the setup button), or null when no setup runs. */
  setupStatus(): { detail: string } | null { return this.setupProgress ? { ...this.setupProgress } : null; }

  private step(detail: string): void {
    this.setupProgress = { detail };
    try { this.deps.onSetupProgress?.(detail); } catch { /* the UI is told on its next look instead */ }
  }

  /** The setup's own agent process: the owner's approval for the group, kept in `setup/` until the group saved it. */
  private setupCredentialFor(port: number): PublicAddress {
    this.setupCredential ??= new PublicAddress(this.setupDir, {
      vault: this.deps.vault, api: this.deps.api, probe: this.deps.probe, binary: this.deps.binary, binaryDir: this.deps.binaryDir,
      fetchBinary: this.deps.fetchBinary, pollMs: this.deps.pollMs, trace: this.deps.trace,
      // The group's approval window has no other way back: closing it ends the setup with a clear message, and the
      // setup closes the window it opened when the approval step ends.
      claim: this.deps.claim, openBrowser: this.deps.openBrowser, closeBrowser: this.deps.closeBrowser, cancelOnBrowserClose: true, adoptKey: this.deps.adoptKey,
      agentOnly: true, target: () => ({ host: '127.0.0.1', port }),
    });
    return this.setupCredential;
  }

  private async stopSetupAgent(): Promise<void> {
    const credential = this.setupCredential;
    this.setupCredential = undefined;
    if (credential) await credential.close();
  }

  /**
   * Start the group's agent for the setup: the one the owner already approved (an earlier attempt), else a new one
   * approved in the playit window. provision() replaces one that playit no longer knows (deleted on playit.gg) once.
   */
  private async setupAgent(port: number, trace: (line: string) => void): Promise<{ key: string; agentId: string }> {
    const credential = this.setupCredentialFor(port);
    const reused = await credential.hasSaved();
    this.step(reused ? 'Starting the group’s playit agent again (your earlier approval is reused)…'
      : 'Waiting for you to approve the group’s agent in the playit.gg window: sign in, then press Create agent…');
    if (reused) trace('reusing the agent approved earlier');
    const key = await credential.approvedKey();
    trace(reused ? 'agent started' : 'approved; key received');
    this.step('Checking the group’s new agent with playit…');
    const data = await this.deps.api(key, '/v1/agents/rundata');
    if (!uuid(data?.agent_id)) throw new Error('playit did not return a valid agent');
    trace('playit knows the new agent');
    return { key, agentId: data.agent_id };
  }

  /**
   * The group's one tunnel: the one an earlier attempt created (found by its saved id or unique name), else a new
   * one. Waits for playit to see the agent online before creating it, and for playit to assign its address.
   */
  private async setupTunnel(key: string, agentId: string, port: number, trace: (line: string) => void): Promise<{ tunnel: any; reservation: SetupReservation }> {
    const fastSteps = [300, 500, 750, 1000, 1500, 2000];
    const stepDelay = (attempt: number) => this.deps.pollMs !== undefined ? Math.max(1, this.deps.pollMs) : fastSteps[Math.min(attempt, fastSteps.length - 1)]!;
    const list = async (): Promise<any[]> => {
      const answer = await this.deps.api(key, '/v1/tunnels/list');
      if (!Array.isArray(answer?.tunnels) || answer.tunnels.length > 1000) throw new Error('Unexpected playit tunnel list');
      return answer.tunnels;
    };
    const ours = (tunnels: any[], reservation: SetupReservation) => {
      const mine = tunnels.filter((entry: any) => uuid(entry?.id) && entry?.origin?.details?.agent_id === agentId && entry?.tunnel_type === 'minecraft-java');
      return mine.find((entry: any) => reservation.tunnelId && entry.id === reservation.tunnelId) ?? mine.find((entry: any) => entry.name === reservation.tunnelName);
    };
    let reservation = await this.readSetup();
    if (reservation && reservation.agentId !== agentId) reservation = null;
    let tunnel = reservation ? ours(await list(), reservation) : undefined;
    if (reservation && tunnel) trace('found the tunnel created earlier');
    if (!tunnel) {
      // Saved before the request: if the answer is lost, the next attempt finds the tunnel by this unique name.
      reservation = { version: 1, agentId, tunnelName: reservation?.tunnelName ?? `Seed Hosting ${randomUUID()}`, tunnelId: null, port };
      await this.writeSetup(reservation);
      this.step('Creating the group’s address…');
      let waiting = false;
      const request = { name: reservation.tunnelName, tunnel_type: 'minecraft-java', port_type: 'tcp', port_count: 1,
        origin: { type: 'agent', data: { agent_id: agentId, local_ip: '127.0.0.1', local_port: port } }, enabled: true,
        alloc: { type: 'region', details: { region: 'global' } }, firewall_id: null, proxy_protocol: null };
      const created = await createOnceAgentCheckedIn(() => this.deps.api(key, '/tunnels/create', request), {
        waitMs: this.deps.agentReadyMs ?? AGENT_CHECK_IN_MS, pollMs: this.deps.pollMs,
        waiting: () => {
          if (waiting) return;
          waiting = true;
          this.step('Waiting for playit to see the group’s agent come online (this can take up to a minute)…');
          trace('waiting for playit to see the group’s agent come online');
        },
        message: GROUP_AGENT_OFFLINE,
        refusal: () => agentLogRefusal(path.join(this.setupDir, 'public-address', 'agent.log'), GROUP_AGENT_OVER_LIMIT),
      });
      if (uuid(created?.id)) { reservation = { ...reservation, tunnelId: created.id }; await this.writeSetup(reservation); }
      trace('tunnel created');
    }
    this.step('playit is assigning the group’s address (usually under a minute)…');
    const deadline = Date.now() + (this.deps.addressReadyMs ?? ADDRESS_READY_MS);
    let announced = false;
    for (let attempt = 0; ; attempt++) {
      tunnel = ours(await list(), reservation!);
      if (tunnel && tunnelEndpoints(tunnel).hostname) {
        if (tunnel.id !== reservation!.tunnelId) { reservation = { ...reservation!, tunnelId: tunnel.id }; await this.writeSetup(reservation); }
        return { tunnel, reservation: reservation! };
      }
      if (tunnel && !announced) { announced = true; trace('playit is assigning the group’s address'); }
      if (Date.now() >= deadline) throw new Error(GROUP_ADDRESS_SLOW);
      await new Promise((resolve) => setTimeout(resolve, Math.max(1, Math.min(stepDelay(attempt), deadline - Date.now()))));
    }
  }

  private async readSetup(): Promise<SetupReservation | null> {
    try {
      const row = JSON.parse(await readFile(this.setupFile, 'utf8'));
      if (row?.version !== 1 || !uuid(row.agentId) || typeof row.tunnelName !== 'string' || !/^Seed Hosting [a-f0-9-]{36}$/.test(row.tunnelName) ||
        (row.tunnelId !== null && !uuid(row.tunnelId)) || !portOK(row.port)) return null;
      return { version: 1, agentId: row.agentId, tunnelName: row.tunnelName, tunnelId: row.tunnelId, port: row.port };
    } catch { return null; }
  }

  private async writeSetup(reservation: SetupReservation): Promise<void> {
    await mkdir(this.setupDir, { recursive: true, mode: 0o700 });
    const temporary = `${this.setupFile}.${randomUUID()}.tmp`;
    const handle = await open(temporary, 'wx', 0o600);
    try { try { await handle.writeFile(JSON.stringify(reservation)); await handle.sync(); } finally { await handle.close(); } await rename(temporary, this.setupFile); }
    finally { await rm(temporary, { force: true }); }
  }

  /**
   * The group has saved its address (or the approval is gone at playit): delete the setup's leftovers on this PC,
   * its approved key included. The verified playit download is kept.
   */
  async clearSetup(): Promise<void> {
    await this.stopSetupAgent();
    await rm(this.setupFile, { force: true });
    const agentDir = path.join(this.setupDir, 'public-address');
    let names: string[] = [];
    try { names = await readdir(agentDir); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    for (const name of names) if (name !== 'bin') await rm(path.join(agentDir, name), { recursive: true, force: true });
  }

  /** The group's tunnel as playit lists it, checked against the record; re-pointed to `port` on this PC if needed. */
  private async verify(key: string, record: SharedAddressRecord, port: number): Promise<any[]> {
    const [data, initialList] = await Promise.all([
      this.deps.api(key, '/v1/agents/rundata'),
      this.deps.api(key, '/v1/tunnels/list'),
    ]);
    if (data?.agent_id !== record.agentId) throw new Error('The group’s playit key belongs to a different agent. It was not used; ask the group owner to set the address up again.');
    const inspect = (list: any) => {
      if (!Array.isArray(list?.tunnels) || list.tunnels.length > 1000) throw new Error('Unexpected playit tunnel list');
      const tunnel = list.tunnels.find((entry: any) => entry?.id === record.tunnelId);
      if (!tunnel) throw new Error('The group’s playit tunnel is gone. Ask the group owner to set the group address up again.');
      const fields = tunnel?.origin?.details?.config_data?.fields;
      if (tunnel?.tunnel_type !== 'minecraft-java' || tunnel?.origin?.details?.agent_id !== record.agentId || !Array.isArray(fields)) throw new Error('The group’s playit tunnel was changed outside Seed Hosting. It was not used.');
      if (tunnel.user_enabled === false || tunnel.disabled_by_admin === true) throw new Error('The group’s playit tunnel is disabled in the playit account.');
      const { hostname } = tunnelEndpoints(tunnel);
      if (hostname !== record.address) throw new Error('The group’s public address changed at playit. No different address is advertised; ask the group owner to set it up again.');
      const localIp = fields.filter((field: any) => field?.name === 'local_ip'), localPort = fields.filter((field: any) => field?.name === 'local_port');
      return { ok: localIp.length === 1 && localPort.length === 1 && localIp[0].value === '127.0.0.1' && localPort[0].value === String(port), tunnels: list.tunnels as any[] };
    };
    const first = inspect(initialList);
    if (first.ok) return first.tunnels;
    // Same tunnel, same address: only where it forwards changes, to this PC's own Minecraft port.
    await this.deps.api(key, '/tunnels/update', { tunnel_id: record.tunnelId, local_ip: '127.0.0.1', local_port: port, agent_id: record.agentId, enabled: true });
    const second = inspect(await this.deps.api(key, '/v1/tunnels/list'));
    if (!second.ok) throw new Error('playit did not re-point the group’s tunnel to this PC’s Minecraft port. The address was not started here.');
    return second.tunnels;
  }

  /**
   * This PC holds the hosting lease: keep the key (encrypted) only for this session, verify the tunnel still fronts
   * the group's address, point it at this PC's Minecraft port, then run the group's agent here.
   */
  async startHosting(record: SharedAddressRecord, key: string, port: number, bedrockPort: number | null = null): Promise<SharedAddressRecord> {
    if (!portOK(port) || bedrockPort !== null && !portOK(bedrockPort)) throw new Error('Invalid Minecraft port for a group public address');
    const valid = validateSharedAddressRecord(record);
    await this.stopHosting();
    await this.write(valid, key, true);
    try {
      const tunnels = await this.verify(key, valid, port);
      const startAgent = async () => {
        const credential = this.credentialFor(port, key, valid.agentId);
        await credential.enable();
        await credential.settled();
        const status = credential.status();
        if (status.state === 'error') throw new Error(status.detail);
      };
      await Promise.all([this.syncBedrock(key, valid, bedrockPort, tunnels), startAgent()]);
      this.running = true;
      return valid;
    } catch (error) {
      await this.stopHosting().catch(() => undefined);
      throw error;
    }
  }

  /**
   * Bedrock on: the group's agent also carries one UDP tunnel to this PC's Geyser port (created once, re-pointed to
   * whichever PC hosts). Bedrock off: that tunnel is deleted. A Bedrock failure never stops the Java address.
   */
  private async syncBedrock(key: string, record: SharedAddressRecord, bedrockPort: number | null, existingTunnels?: any[]): Promise<void> {
    this.bedrock = null; this.bedrockError = null;
    try {
      if (bedrockPort === null) {
        const hasBedrock = !existingTunnels || existingTunnels.some((entry: any) =>
          entry?.tunnel_type === 'minecraft-bedrock' && entry?.name === GROUP_BEDROCK_TUNNEL && entry?.origin?.details?.agent_id === record.agentId);
        if (hasBedrock) await removeBedrockTunnels(this.deps.api, key, { agentId: record.agentId, name: GROUP_BEDROCK_TUNNEL, pollMs: this.deps.pollMs });
      } else {
        this.bedrock = (await ensureBedrockTunnel(this.deps.api, key, { agentId: record.agentId, name: GROUP_BEDROCK_TUNNEL, localPort: bedrockPort, pollMs: this.deps.pollMs, createVisibleMs: this.deps.createVisibleMs })).endpoint;
      }
    } catch (error) { this.bedrockError = String((error as Error)?.message ?? error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 300); }
  }

  /** The group's Bedrock address and port while this PC hosts with Bedrock on, else null. */
  get bedrockEndpoint(): BedrockEndpoint | null { return this.running ? this.bedrock : null; }

  private async stopAgent(): Promise<void> {
    const credential = this.credential;
    if (!credential) return;
    await credential.close();
    this.credential = undefined;
  }

  /** Hosting stopped or is moving: stop the agent here first (errors propagate: fail closed), then delete the key. */
  async stopHosting(): Promise<void> {
    this.running = false;
    this.bedrock = null;
    await this.stopAgent();
    await this.forget();
  }

  get hosting(): boolean { return this.running; }

  /** Leaving or being removed from the group deletes everything this PC kept for the group's address. */
  async purge(): Promise<void> {
    this.running = false;
    await this.stopAgent().catch(() => undefined);
    await this.stopSetupAgent().catch(() => undefined);
    this.credential = undefined;
    await rm(this.dir, { recursive: true, force: true });
  }
}

export type { PublicStatus };
