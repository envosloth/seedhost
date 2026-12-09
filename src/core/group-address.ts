import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { IdentityVault } from './identity-store.js';
import { PublicAddress, tunnelEndpoints, type PublicAddressDeps, type PublicStatus } from './public-address.js';
import { ensureBedrockTunnel, removeBedrockTunnels, type BedrockEndpoint } from './bedrock-tunnel.js';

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
    targetServerId: serverId, numericAddress: null, nameReady: null, shared: true as const, hosting: view.hosting };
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
  fetchBinary?: PublicAddressDeps['fetchBinary'];
  pollMs?: number;
  createVisibleMs?: number;
  /** One line per setup step for the approval trace (never keys or full claim codes). */
  trace?: (line: string) => void;
}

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
   * The playit agent process for this group. With a `key` (hosting), the agent runs with exactly the group's key and
   * can never fall back to a playit approval, so a member never has to sign in. Without one (the owner's one-time
   * setup), playit's normal claim flow approves a NEW dedicated agent for the group.
   */
  private credentialFor(port: number, key: string | null): PublicAddress {
    if (this.credential) return this.credential;
    const refuse = async () => { throw new Error('The group’s own playit agent is used here; no playit sign-in is needed or asked for.'); };
    this.credential = new PublicAddress(this.dir, {
      vault: this.deps.vault, api: this.deps.api, probe: this.deps.probe, binary: this.deps.binary,
      fetchBinary: this.deps.fetchBinary, pollMs: this.deps.pollMs, createVisibleMs: this.deps.createVisibleMs, trace: this.deps.trace,
      ...(key === null
        // The group's approval window has no other way back: closing it ends the setup with a clear message, and
        // the setup closes the window it opened when the approval step ends.
        ? { claim: this.deps.claim, openBrowser: this.deps.openBrowser, closeBrowser: this.deps.closeBrowser, cancelOnBrowserClose: true, adoptKey: this.deps.adoptKey }
        : { claim: refuse, openBrowser: refuse, adoptKey: async () => key, claimTimeoutMs: 1 }),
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
   * personal agent key is never shared) and create the single tunnel every member will use. The agent is stopped
   * again before this returns; the key stays here only until the group has saved it.
   */
  async provision(port: number): Promise<{ record: SharedAddressRecord; key: string }> {
    if (!portOK(port)) throw new Error('Invalid Minecraft port for a group public address');
    const existing = await this.pending();
    if (existing) return existing;
    if (this.credential) throw new Error('The group’s playit agent is running on this PC; stop hosting first');
    await this.forget();
    const credential = this.credentialFor(port, null);
    const trace = (line: string) => { try { this.deps.trace?.('group address: ' + line); } catch { /* tracing never breaks the setup */ } };
    try {
      trace('setup started');
      const key = await credential.approvedKey();
      trace('approved; key received');
      const data = await this.deps.api(key, '/v1/agents/rundata');
      if (!uuid(data?.agent_id)) throw new Error('playit did not return a valid agent');
      trace('playit knows the new agent');
      const tunnelName = `Seed Hosting ${randomUUID()}`;
      const created = await this.deps.api(key, '/tunnels/create', {
        name: tunnelName, tunnel_type: 'minecraft-java', port_type: 'tcp', port_count: 1,
        origin: { type: 'agent', data: { agent_id: data.agent_id, local_ip: '127.0.0.1', local_port: port } }, enabled: true,
        alloc: { type: 'region', details: { region: 'global' } }, firewall_id: null, proxy_protocol: null,
      });
      const deadline = Date.now() + (this.deps.createVisibleMs ?? 60_000);
      let tunnel: any;
      for (;;) {
        const list = await this.deps.api(key, '/v1/tunnels/list');
        if (!Array.isArray(list?.tunnels) || list.tunnels.length > 1000) throw new Error('Unexpected playit tunnel list');
        tunnel = list.tunnels.find((entry: any) => entry?.id === (uuid(created?.id) ? created.id : undefined) ||
          (entry?.name === tunnelName && entry?.origin?.details?.agent_id === data.agent_id));
        if (tunnel) break;
        if (Date.now() >= deadline) throw new Error('playit accepted the group address but has not listed it yet. Try again in a minute.');
        await new Promise((resolve) => setTimeout(resolve, Math.max(1, this.deps.pollMs ?? 2000)));
      }
      const { hostname } = tunnelEndpoints(tunnel);
      if (!hostname) throw new Error('playit has not assigned the group’s address yet. Try again in a minute.');
      const record = validateSharedAddressRecord({ version: 1, agentId: data.agent_id, tunnelId: tunnel.id, tunnelName, address: hostname, port });
      await this.stopAgent();
      await this.write(record, key, false);
      trace('tunnel ready: ' + hostname);
      return { record, key };
    } catch (error) {
      trace('failed: ' + String((error as Error)?.message ?? error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 300));
      throw error;
    } finally {
      await this.stopAgent();
    }
  }

  /** The group's tunnel as playit lists it, checked against the record; re-pointed to `port` on this PC if needed. */
  private async verify(key: string, record: SharedAddressRecord, port: number): Promise<void> {
    const data = await this.deps.api(key, '/v1/agents/rundata');
    if (data?.agent_id !== record.agentId) throw new Error('The group’s playit key belongs to a different agent. It was not used; ask the group owner to set the address up again.');
    const find = async () => {
      const list = await this.deps.api(key, '/v1/tunnels/list');
      if (!Array.isArray(list?.tunnels) || list.tunnels.length > 1000) throw new Error('Unexpected playit tunnel list');
      const tunnel = list.tunnels.find((entry: any) => entry?.id === record.tunnelId);
      if (!tunnel) throw new Error('The group’s playit tunnel is gone. Ask the group owner to set the group address up again.');
      const fields = tunnel?.origin?.details?.config_data?.fields;
      if (tunnel?.tunnel_type !== 'minecraft-java' || tunnel?.origin?.details?.agent_id !== record.agentId || !Array.isArray(fields)) throw new Error('The group’s playit tunnel was changed outside Seed Hosting. It was not used.');
      if (tunnel.user_enabled === false || tunnel.disabled_by_admin === true) throw new Error('The group’s playit tunnel is disabled in the playit account.');
      const { hostname } = tunnelEndpoints(tunnel);
      if (hostname !== record.address) throw new Error('The group’s public address changed at playit. No different address is advertised; ask the group owner to set it up again.');
      const localIp = fields.filter((field: any) => field?.name === 'local_ip'), localPort = fields.filter((field: any) => field?.name === 'local_port');
      return localIp.length === 1 && localPort.length === 1 && localIp[0].value === '127.0.0.1' && localPort[0].value === String(port);
    };
    if (await find()) return;
    // Same tunnel, same address: only where it forwards changes, to this PC's own Minecraft port.
    await this.deps.api(key, '/tunnels/update', { tunnel_id: record.tunnelId, local_ip: '127.0.0.1', local_port: port, agent_id: record.agentId, enabled: true });
    if (!await find()) throw new Error('playit did not re-point the group’s tunnel to this PC’s Minecraft port. The address was not started here.');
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
      await this.verify(key, valid, port);
      await this.syncBedrock(key, valid, bedrockPort);
      const credential = this.credentialFor(port, key);
      await credential.enable();
      await credential.settled();
      const status = credential.status();
      if (status.state === 'error') throw new Error(status.detail);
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
  private async syncBedrock(key: string, record: SharedAddressRecord, bedrockPort: number | null): Promise<void> {
    this.bedrock = null; this.bedrockError = null;
    try {
      if (bedrockPort === null) await removeBedrockTunnels(this.deps.api, key, { agentId: record.agentId, name: GROUP_BEDROCK_TUNNEL, pollMs: this.deps.pollMs });
      else this.bedrock = (await ensureBedrockTunnel(this.deps.api, key, { agentId: record.agentId, name: GROUP_BEDROCK_TUNNEL, localPort: bedrockPort, pollMs: this.deps.pollMs, createVisibleMs: this.deps.createVisibleMs })).endpoint;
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
    this.credential = undefined;
    await rm(this.dir, { recursive: true, force: true });
  }
}

export type { PublicStatus };
