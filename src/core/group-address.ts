import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { IdentityVault } from './identity-store.js';
import { PublicAddress, tunnelEndpoints, type PublicAddressDeps, type PublicStatus } from './public-address.js';

/*
 * One public playit.gg address for a whole hosting group.
 *
 * A group owns exactly one dedicated playit agent, approved once by the group owner: its key belongs to the group,
 * never to a person's main agent. Whichever PC holds the hosting lease runs that agent, so the tunnel answers from
 * the PC that is actually hosting instead of being routed through the owner's PC. The tunnel's target is the
 * group's Minecraft port, which is part of the copied world — every copy of the same group server listens on the
 * same port, so the address needs no rebinding when hosting moves.
 *
 * Only the lease holder can ask the relay for the key, and the key only ever travels over the group's pinned TLS
 * channel. On each PC it is kept OS-encrypted through the app's vault, in the group's own folder under the app
 * root — never in a server folder, so it cannot reach a snapshot, a zip, or a transfer payload.
 */

const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const fingerprintOK = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hostName = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,62}\.(?:tun\.ply\.gg|(?:[a-z0-9]{1,8}\.)?joinmc\.link)$/.test(value);
const portOK = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;
const redact = (text: string) => text.replace(/[a-fA-F0-9]{32,}/g, '[redacted]');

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
}
export interface SharedAddressDeps {
  vault: IdentityVault;
  api: (key: string, route: string, payload?: unknown) => Promise<any>;
  claim: PublicAddressDeps['claim'];
  probe: PublicAddressDeps['probe'];
  openBrowser?: PublicAddressDeps['openBrowser'];
  adoptKey?: PublicAddressDeps['adoptKey'];
  binary?: PublicAddressDeps['binary'];
  fetchBinary?: PublicAddressDeps['fetchBinary'];
  pollMs?: number;
  createVisibleMs?: number;
}

interface Stored { version: 1; record: SharedAddressRecord; encryptedKey: string }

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

  constructor(readonly root: string, readonly fingerprint: string, private readonly deps: SharedAddressDeps) {
    this.dir = groupAddressDir(root, fingerprint);
  }

  private get storedFile(): string { return path.join(this.dir, 'shared.json'); }

  private credentialFor(port: number): PublicAddress {
    this.credential ??= new PublicAddress(this.dir, {
      vault: this.deps.vault, api: this.deps.api, claim: this.deps.claim, probe: this.deps.probe,
      openBrowser: this.deps.openBrowser, adoptKey: this.deps.adoptKey, binary: this.deps.binary,
      fetchBinary: this.deps.fetchBinary, pollMs: this.deps.pollMs, createVisibleMs: this.deps.createVisibleMs,
      agentOnly: true, target: () => ({ host: '127.0.0.1', port }),
    });
    return this.credential;
  }

  async read(): Promise<Stored | null> {
    try {
      const value = JSON.parse(await readFile(this.storedFile, 'utf8')) as Stored;
      const record = validateSharedAddressRecord(value?.record);
      if (typeof value?.encryptedKey !== 'string' || !value.encryptedKey || value.encryptedKey.length > 8192) throw new Error('Invalid group public address credential');
      return { version: 1, record, encryptedKey: value.encryptedKey };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Error('The group’s saved public address cannot be read or is damaged.');
    }
  }

  async configured(): Promise<boolean> { return (await this.read().catch(() => null)) !== null; }

  /** The group's agent key, decrypted only in memory (the owner publishes it to the group once). */
  async key(): Promise<string> {
    const stored = await this.read();
    if (!stored) throw new Error('This PC has no copy of the group’s public address yet');
    return this.deps.vault.decrypt(Buffer.from(stored.encryptedKey, 'base64'));
  }

  private async write(stored: Stored): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const temporary = `${this.storedFile}.${randomUUID()}.tmp`;
    const handle = await open(temporary, 'wx', 0o600);
    try { try { await handle.writeFile(JSON.stringify(stored)); await handle.sync(); } finally { await handle.close(); } await rename(temporary, this.storedFile); }
    finally { await rm(temporary, { force: true }); }
  }

  /**
   * Store the group credential this PC received over the pinned group channel. The plaintext key exists only inside
   * the vault's encryption; the agent runs from the encrypted copy, never from a file in the clear.
   */
  async adopt(record: SharedAddressRecord, key: string): Promise<void> {
    const valid = validateSharedAddressRecord(record);
    if (typeof key !== 'string' || !/^[a-fA-F0-9]{32,256}$/.test(key)) throw new Error('The group’s playit key has an unexpected shape');
    const encryptedKey = this.deps.vault.encrypt(key).toString('base64');
    await this.write({ version: 1, record: valid, encryptedKey });
    // The provider agent reads its own saved binding; keep the two consistent and stopped until this PC hosts.
    this.credentialFor(valid.port);
    await (this.credential as PublicAddress & { close(): Promise<void> }).close();
  }

  /**
   * The owner's one-time setup: approve ONE dedicated playit agent for this group (its own claim, so the owner's
   * personal agent key is never shared) and create the single tunnel every member will use.
   */
  async provision(port: number): Promise<SharedAddressRecord> {
    if (!portOK(port)) throw new Error('Invalid Minecraft port for a group public address');
    const existing = await this.read();
    if (existing) return existing.record;
    const credential = this.credentialFor(port);
    const key = await credential.approvedKey();
    try {
      const data = await this.deps.api(key, '/v1/agents/rundata');
      if (!uuid(data?.agent_id)) throw new Error('playit did not return a valid agent');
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
      await this.adopt(record, key);
      return record;
    } finally {
      await credential.disable().catch(() => undefined);
    }
  }

  /** The verified tunnel, or a refusal. The address is never re-pointed: every copy uses the group's own port. */
  private async verify(key: string, record: SharedAddressRecord, port: number): Promise<void> {
    if (record.port !== port) throw new Error(`The group’s public address is set up for Minecraft port ${record.port}, but this copy listens on ${port}. Set the same server-port, or ask the group owner to set the group address up again.`);
    const list = await this.deps.api(key, '/v1/tunnels/list');
    if (!Array.isArray(list?.tunnels) || list.tunnels.length > 1000) throw new Error('Unexpected playit tunnel list');
    const tunnel = list.tunnels.find((entry: any) => entry?.id === record.tunnelId);
    if (!tunnel) throw new Error('The group’s playit tunnel is gone. Ask the group owner to set the group address up again.');
    const fields = tunnel?.origin?.details?.config_data?.fields;
    if (tunnel?.tunnel_type !== 'minecraft-java' || tunnel?.origin?.details?.agent_id !== record.agentId || !Array.isArray(fields)) throw new Error('The group’s playit tunnel was changed outside Seed Hosting. It was not used.');
    const localIp = fields.filter((field: any) => field?.name === 'local_ip'), localPort = fields.filter((field: any) => field?.name === 'local_port');
    if (localIp.length !== 1 || localPort.length !== 1 || localIp[0].value !== '127.0.0.1' || localPort[0].value !== String(record.port)) throw new Error('The group’s playit tunnel points somewhere else; it was not used. Ask the group owner to check it.');
    if (tunnel.user_enabled === false || tunnel.disabled_by_admin === true) throw new Error('The group’s playit tunnel is disabled in the playit account.');
    const { hostname } = tunnelEndpoints(tunnel);
    if (hostname !== record.address) throw new Error('The group’s public address changed at playit. No different address is advertised; ask the group owner to set it up again.');
  }

  /** This PC has the lease: run the group's agent, verifying first that it still fronts the group's address. */
  async startHosting(port: number): Promise<SharedAddressRecord> {
    const stored = await this.read();
    if (!stored) throw new Error('This PC has no copy of the group’s public address yet');
    const key = this.deps.vault.decrypt(Buffer.from(stored.encryptedKey, 'base64'));
    await this.verify(key, stored.record, port);
    const credential = this.credentialFor(stored.record.port);
    await credential.enable();
    await credential.settled();
    const status = credential.status();
    if (status.state === 'error') throw new Error(status.detail);
    this.running = true;
    return stored.record;
  }

  /** Hosting stopped or moved: the group agent stops here before anything else runs. */
  async stopHosting(): Promise<void> {
    this.running = false;
    const credential = this.credential;
    if (!credential) return;
    await credential.disable().catch(() => undefined);
    await credential.close().catch(() => undefined);
    this.credential = undefined;
  }

  async status(remote?: { address: string | null; port: number | null; hosting: boolean } | null): Promise<SharedAddressStatus> {
    const stored = await this.read().catch(() => null);
    const address = stored?.record.address ?? remote?.address ?? null;
    if (!address) return { configured: false, address: null, port: remote?.port ?? null, hosting: false, detail: 'No public address is shared with this group yet.' };
    const local = this.credential?.status();
    const hosting = Boolean(remote?.hosting ?? this.running);
    const detail = local?.state === 'error' ? redact(local.detail)
      : hosting ? `Live from the PC that is hosting right now.`
      : 'Reserved for this group. It answers whenever someone is hosting.';
    return { configured: true, address, port: stored?.record.port ?? remote?.port ?? null, hosting, detail };
  }

  /** Leaving or being removed from the group deletes this PC's only copy of the group credential. */
  async purge(): Promise<void> {
    await this.stopHosting();
    await rm(path.join(this.root, 'group-address', path.basename(this.dir)), { recursive: true, force: true });
  }
}

export type { PublicStatus };
