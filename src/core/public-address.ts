import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { chmod, mkdir, open, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { IdentityVault } from './identity-store.js';
import { PlayitApiRefusal, safeDirectEndpoint, type DirectEndpoint } from './playit-network.js';
import { ensureBedrockTunnel, removeBedrockTunnels } from './bedrock-tunnel.js';
import { checkPlayitAddress, type HealthTarget } from './address-health.js';

/**
 * Windows denies replacing a file another process briefly holds open (an antivirus or indexer scan, or a reader
 * without delete-sharing). Retry only that transient denial, as the relay friends store does; a lasting one still fails.
 */
async function renameRetryingWindowsLock(from: string, to: string): Promise<void> {
  const delays = process.platform === 'win32' ? [10, 20, 40, 80, 160, 320] : [];
  for (let attempt = 0; ; attempt++) {
    try { await rename(from, to); return; }
    catch (error) {
      if (attempt >= delays.length || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

/*
 * One-click public address.
 *
 * Seed Hosting downloads playit.gg's official agent (pinned release, SHA-256 checked), asks playit to approve it
 * (the one step only the user can do: playit opens in their browser and they press Approve while signed in),
 * receives the agent key directly from playit, runs the agent hidden inside the app, and creates one Minecraft
 * tunnel to this always-on PC's player port. The key is kept OS-encrypted; it touches disk in plain form only
 * for the few seconds the agent needs to read it at start.
 */

export const PLAYIT_VERSION = '1.0.10';
const RELEASE = `https://github.com/playit-cloud/playit-agent/releases/download/v${PLAYIT_VERSION}/`;
/** SHA-256 digests published with the v1.0.10 release. */
const BINARIES: Record<string, { file: string; sha256: string }> = {
  'linux-x64': { file: 'playit-linux-amd64', sha256: '2df7d9f10227ab312b1ad341853db4e8a8243df5cfcdbae58713a4271711c339' },
  'linux-arm64': { file: 'playit-linux-aarch64', sha256: '4c0db3e7b3a8158e249441c2f0b73f54e83429395890c7b1ca45fd7a6303d763' },
  'linux-arm': { file: 'playit-linux-armv7', sha256: '92ec60988b1246e07ac090c663128bd04bdc0d7ff388db520e1ff7bb4e5003e0' },
  'linux-ia32': { file: 'playit-linux-i686', sha256: 'd7215f3995e486bc231b3b542aa5f1ac6b0d604f8dae97bb14a9a64b49b3ed50' },
  'win32-x64': { file: 'playit-windows-x86_64-signed.exe', sha256: '2dbdaad119844cbbc062cc9774b8b462afa5f1b4b7832a9fc5ef4676cae887cf' },
  'win32-ia32': { file: 'playit-windows-x86-signed.exe', sha256: '9cec088fa4ee9ad4d59acd27512cf914078bdb31742e9abc946b81ea705f9d35' },
};
const DOWNLOAD_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
const MAX_BINARY = 32 * 1024 * 1024;
const PLAYIT_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.(?:tun\.ply\.gg|(?:[a-z0-9]{1,8}\.)?joinmc\.link)$/;
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const hexKey = (v: unknown): v is string => typeof v === 'string' && /^[a-fA-F0-9]{32,256}$/.test(v);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type PublicState = 'off' | 'unsupported' | 'downloading' | 'approve' | 'starting' | 'creating' | 'pending' | 'reserved' | 'reachable' | 'error';
export type PublicReadiness = 'off' | 'checking' | 'reserved' | 'verified' | 'missing-binding' | 'route-changed' | 'dns-failure' | 'provider-failure' | 'agent-failure' | 'game-failure';
export type PublicRepairAction = 'review-provider-binding' | 'approve-new-agent' | 'provider-api-required';
export interface PublicStatus { state: PublicState; /** The server's own playit name (shown with a status, even before it is verified). */ address: string | null; detail: string; approveUrl: string | null; joinAddress?: string | null; reservedAddress?: string | null; verifiedAt?: number | null; readiness?: PublicReadiness; repairAction?: PublicRepairAction | null;
  /** The tunnel's numeric endpoint (ip:port) from playit; works before the name's DNS record has spread. */ numericAddress?: string | null;
  /** Whether playit's DNS already answers for the name (null = not checked yet). */ nameReady?: boolean | null }
class BindingFailure extends Error { constructor(message:string, readonly readiness:PublicReadiness, readonly repairAction:PublicRepairAction) { super(message); } }
const missingAgent = (error:unknown) => error instanceof PlayitApiRefusal && ['AgentNotFound','AgentDeleted','InvalidAgentKey'].includes(error.code ?? '');
/** playit answered that it no longer knows this agent (deleted or replaced on playit.gg). */
export const playitAgentMissing = missingAgent;
/** How long playit may take to see a newly started agent come online before a tunnel can be made for it. */
export const AGENT_CHECK_IN_MS = 90_000;

const FAST_POLL_STEPS = [300, 500, 750, 1000, 1500, 2000];
const CLAIM_POLL_STEPS = [400, 600, 800, 1000, 1200];
const EXCHANGE_POLL_STEPS = [250, 400, 600, 1000];
function pollDelayMs(overrideMs: number | undefined, attempt: number, steps = FAST_POLL_STEPS): number {
  if (overrideMs !== undefined) return Math.max(1, overrideMs);
  return steps[Math.min(attempt, steps.length - 1)]!;
}
/** Shared deduplication for concurrent binary downloads into the same target path. */
const inflightBinaries = new Map<string, Promise<string>>();

/**
 * Create a tunnel for an agent that may have only just started. playit learns an agent's version only when the
 * RUNNING agent registers itself with playit (playit-agent's proto_register, sent a few seconds after it starts and
 * reaches a tunnel server). Until then playit refuses /tunnels/create with AgentVersionTooOld. That refusal creates
 * nothing, so the same request is sent again while the agent comes online; after `waitMs` the refusal ends with
 * `message` (plain English: what to do next).
 */
export async function createOnceAgentCheckedIn<T>(create: () => Promise<T>, options: { waitMs: number; pollMs?: number; message: string; waiting?: () => void; guard?: () => void;
  /** A definitive reason the agent will never come online (read from its own log), checked on every refusal. */
  refusal?: () => Promise<Error | null> }): Promise<T> {
  const deadline = Date.now() + Math.max(0, options.waitMs);
  for (let attempt = 0; ; attempt++) {
    try { return await create(); }
    catch (error) {
      if (!(error instanceof PlayitApiRefusal) || error.code !== 'AgentVersionTooOld') throw error;
      const refused = options.refusal ? await options.refusal().catch(() => null) : null;
      if (refused) throw refused;
      if (Date.now() >= deadline) throw new PlayitApiRefusal(options.message, 'AgentVersionTooOld');
      options.waiting?.();
      await sleep(Math.max(1, Math.min(pollDelayMs(options.pollMs, attempt), deadline - Date.now())));
      options.guard?.();
    }
  }
}
/**
 * playit turns a newly started agent off when the playit.gg account already has more agents than its plan allows.
 * playit's API then only says the agent is not online yet (AgentVersionTooOld); the agent's own log says why, every
 * 30 s: "failed to sign and register error=Fail(AgentDisabledOverLimit)" / "agent disabled because the account is
 * over the agent limit".
 */
const OVER_LIMIT_LINE = /AgentDisabledOverLimit|over the agent limit/;
const AGENT_START_LINE = /Starting playitd/;
/** How recent that line must be to count: the agent retries every 30 s, so an older line is from before a fix. */
const OVER_LIMIT_FRESH_MS = 75_000;
export const AGENT_OVER_LIMIT_HELP = 'playit turned off this PC’s new playit agent because your playit.gg account has more agents than its plan allows. Delete old agents you no longer use at playit.gg/account/agents, then turn the public address on again. Your approval is kept, so you won’t need to approve again.';

/** The agent's own log says playit turned it off for being over the account's agent limit (recently, since its last start). */
export async function agentLogRefusal(logFile: string, message: string, now = Date.now()): Promise<PlayitApiRefusal | null> {
  let text: string;
  try {
    const handle = await open(logFile, 'r');
    try {
      const { size } = await handle.stat();
      const length = Math.min(size, 64 * 1024), buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      text = buffer.toString('utf8');
    } finally { await handle.close(); }
  } catch { return null; }
  const lines = text.split(/\r?\n/).map((line) => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''));
  let since = 0;
  lines.forEach((line, index) => { if (AGENT_START_LINE.test(line)) since = index + 1; });
  for (let i = lines.length - 1; i >= since; i--) {
    const line = lines[i] ?? '';
    if (!OVER_LIMIT_LINE.test(line)) continue;
    const at = Date.parse(line.trim().split(/\s/, 1)[0] ?? '');
    if (!Number.isFinite(at)) continue;
    if (Math.abs(now - at) <= OVER_LIMIT_FRESH_MS) return new PlayitApiRefusal(message, 'AgentDisabledOverLimit');
    return null;
  }
  return null;
}

export interface PublicAddressDeps {
  vault: IdentityVault;
  /** Exact world identity for a scoped binding. Legacy unscoped tunnels are never inferred as belonging to it. */
  serverId?: string;
  /** Where the tunnel forwards players (the always-on PC's player listener, or this PC's server), else null. */
  target: () => { host: string; port: number } | null;
  /** Revalidate a captured server route before external mutation/readback. */
  validateTarget?: () => Promise<void>;
  /** Authenticated playit API (allowlisted routes; throws on failure). */
  api: (key: string, route: string, payload?: unknown) => Promise<any>;
  /** Unauthenticated claim API; returns the raw {status, data} envelope. */
  claim: (route: '/claim/setup' | '/claim/exchange', payload: unknown) => Promise<{ status: string; data: unknown }>;
  probe: (endpoint: { host: string; port: number; serverName: string; direct?: DirectEndpoint | null }) => Promise<boolean | {ok:boolean;failure?:'dns-failure'|'game-failure';nameReady?:boolean}>;
  /** Opens playit's approval page. Optional: a headless always-on PC hands the URL to the gaming PC instead.
   *  `onClosed` is called if the user closes that window before the approval step ends. */
  openBrowser?: (url: string, onClosed?: () => void) => Promise<void>;
  /** Closes the approval page this flow opened, once its approval step has ended (approved, declined or failed). */
  closeBrowser?: (url: string) => void;
  /** End the approval step as soon as the user closes its window (a flow with no other way to reopen it). */
  cancelOnBrowserClose?: boolean;
  /** One line per approval step for the approval trace (never keys or full claim codes). */
  trace?: (line: string) => void;
  /** An agent key the owner already approved (e.g. an existing playit install). Skips the browser step. */
  adoptKey?: () => Promise<string | null>;
  /** The agent is run by something else (an existing service); only manage the tunnel and checks. */
  externalAgent?: boolean;
  /** Shared agent owner: prepare credentials/process without creating a tunnel. */
  agentOnly?: boolean;
  /** Tests only: a different binary source and its digest. */
  binary?: { url: string; sha256: string; file: string };
  fetchBinary?: (url: string) => Promise<Buffer>;
  claimTimeoutMs?: number;
  pollMs?: number;
  /** How long a newly created tunnel may take to appear in playit's list (it lags a few seconds). */
  createVisibleMs?: number;
  /** How long a newly started agent may take to come online at playit before a tunnel can be made for it. */
  agentReadyMs?: number;
  /** Live agent id already verified by the caller (skips a duplicate /v1/agents/rundata call). */
  knownAgentId?: string | (() => string | null);
  /** Called whenever status changes (for example when a fast reachability retry verifies the address). */
  onStatusChange?: (status: PublicStatus) => void;
  /** Plain-English timing / startup milestone log callback (never keys or secrets). */
  log?: (line: string) => void;
  /** Maximum grace wait for the agent binary to log startup before assuming it is alive (default 350 ms). */
  agentStartupGraceMs?: number;
  /** Shared verified binary directory (avoids re-downloading the 6 MB playit binary across owner/group dirs). */
  binaryDir?: string;
  /** Path to the running playit agent's log file (for over-limit refusal detection on externalAgent bindings). */
  agentLogPath?: string;
  /** Whether Minecraft reachability should be probed right now (false skips the slow probe when a world is stopped). */
  shouldProbe?: () => boolean | Promise<boolean>;
}
interface Saved { version: 1; enabled: boolean; agentId: string; encryptedKey: string; serverId?: string; tunnelId?: string; tunnelName?: string; target?: { host: string; port: number }; /** When the tunnelName reservation was made (ms). */ reservedAt?: number }
/** A reservation whose exact name is still absent from playit's list after this long was never created. */
const RESERVATION_SETTLE_MS = 120_000;
/** Both parts of a tunnel's public address: the name players type and its numeric endpoint. */
export function tunnelEndpoints(tunnel: any): { hostname: string | null; direct: DirectEndpoint | null } {
  const entries = Array.isArray(tunnel?.connect_addresses) ? tunnel.connect_addresses.slice(0, 32) : [];
  const hostname = entries.map((a: any) => a?.value?.address).find((a: unknown) => typeof a === 'string' && PLAYIT_HOST.test(a)) ?? null;
  let direct: DirectEndpoint | null = null;
  for (const entry of entries) {
    const value = entry?.value;
    if (entry?.type === 'addr4' && typeof value?.address === 'string') {
      const match = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(value.address);
      direct = match ? safeDirectEndpoint({ host: match[1], port: Number(match[2]) }) : null;
    } else if (entry?.type === 'ip4' && typeof value?.address === 'string') direct = safeDirectEndpoint({ host: value.address, port: value.default_port });
    if (direct) break;
  }
  return { hostname, direct };
}

/** Official binaries only: pinned URL, allowlisted redirect hosts, bounded size. Checked against SHA-256 by the caller. */
export async function fetchPlayitBinary(url: string): Promise<Buffer> {
  let current = new URL(url);
  for (let hop = 0; hop < 4; hop++) {
    if (current.protocol !== 'https:' || !DOWNLOAD_HOSTS.has(current.hostname)) throw new Error('playit download left the official GitHub release');
    const response = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(60000) });
    if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); current = new URL(response.headers.get('location') ?? '', current); continue; }
    if (!response.ok || !response.body) throw new Error(`playit download failed (HTTP ${response.status})`);
    const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
    try { for (;;) { const r = await reader.read(); if (r.done) break; size += r.value.length; if (size > MAX_BINARY) throw new Error('playit download is too large'); chunks.push(r.value); } }
    finally { await reader.cancel().catch(() => undefined); }
    return Buffer.concat(chunks);
  }
  throw new Error('Too many redirects downloading playit');
}

export async function playitClaim(route: '/claim/setup' | '/claim/exchange', payload: unknown): Promise<{ status: string; data: unknown }> {
  const response = await fetch('https://api.playit.gg' + route, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const text = await response.text();
  if (text.length > 65536) throw new Error('Unexpected playit reply');
  const value = JSON.parse(text);
  if (!value || typeof value.status !== 'string') throw new Error('Unexpected playit reply');
  return value;
}

/** How many more times playit is asked about an approval after its window closed, before the flow gives up. */
const APPROVAL_CHECKS_AFTER_CLOSE = 8;

/**
 * IPC control socket path for playit-agent.
 * Linux UNIX domain sockets cap `sun_path` at 108 bytes (107 bytes + NUL); group addresses under keep-online/
 * exceed that cap when placed inside the profile directory, causing playitd to exit immediately with code 1.
 * On POSIX, prefer `$XDG_RUNTIME_DIR` (private per-user tmpfs) and fall back to `os.tmpdir()` / `/tmp`.
 */
export function playitSocketPath(
  dir: string,
  options: { platform?: NodeJS.Platform; xdgRuntimeDir?: string; tmpDir?: string; uid?: number | null } = {},
): string {
  const platform = options.platform ?? process.platform;
  const tag = createHash('sha256').update(dir).digest('hex').slice(0, 12);
  if (platform === 'win32') return `\\\\.\\pipe\\seedhost-playit-${tag}`;
  const xdg = (options.xdgRuntimeDir ?? process.env.XDG_RUNTIME_DIR ?? '').trim();
  const uid = options.uid !== undefined ? options.uid : (typeof process.getuid === 'function' ? process.getuid() : null);
  if (xdg && path.posix.isAbsolute(xdg) && (options.xdgRuntimeDir !== undefined || existsSync(xdg))) {
    const candidate = path.posix.join(xdg, `seedhost-playit-${tag}.sock`);
    if (Buffer.byteLength(candidate) <= 100) return candidate;
  }
  const uidPart = uid !== null ? String(uid) : 'u';
  const scope = createHash('sha256').update(path.dirname(dir)).digest('hex').slice(0, 8);
  const subDir = `seedhost-playit-${uidPart}-${scope}`;
  for (const base of [options.tmpDir ?? os.tmpdir(), '/tmp']) {
    if (!base || !path.posix.isAbsolute(base)) continue;
    const candidate = path.posix.join(base, subDir, `${tag}.sock`);
    if (Buffer.byteLength(candidate) <= 100) return candidate;
  }
  return `/tmp/sh-p-${tag}.sock`;
}

export class PublicAddress {
  private readonly dir: string;
  private agent?: ChildProcess;
  private stopping = false;
  private restarts: number[] = [];
  private progress: PublicStatus = { state: 'off', address: null, detail: 'Off. One click gives your friends an address that works from anywhere.', approveUrl: null };
  private running?: Promise<void>;
  private cancelled = false;
  private lastCheck = 0;
  private epoch = 0;
  private checkGeneration = 0;
  private verifiedTarget?: {host:string;port:number};
  private writing: Promise<void> = Promise.resolve();
  private probeTimer?: NodeJS.Timeout;
  private probeStartedAt = 0;
  private lastAddress: string | null = null;
  private lastDirect: DirectEndpoint | null = null;
  private lastTunnelReady = false;
  private cachedAgentId: string | null = null;

  constructor(root: string, private readonly deps: PublicAddressDeps) { this.dir = path.join(root, 'public-address'); }

  private setProgress(next: PublicStatus): void {
    this.progress = next;
    this.emitStatus();
  }
  private emitStatus(): void {
    try { this.deps.onStatusChange?.(this.status()); } catch { /* listener never breaks the flow */ }
  }
  private stopFastProbe(): void {
    if (this.probeTimer) { clearTimeout(this.probeTimer); this.probeTimer = undefined; }
  }
  knownAgentId(): string | null { return this.cachedAgentId; }
  async prefetchBinary(): Promise<void> {
    if (this.deps.externalAgent || !this.binary) return;
    await this.ensureBinary(false);
  }

  private get savedFile(): string { return path.join(this.dir, 'playit.json'); }
  private get binary(): { url: string; sha256: string; file: string } | null {
    if (this.deps.binary) return this.deps.binary;
    const entry = BINARIES[`${process.platform}-${process.arch}`];
    return entry ? { url: RELEASE + entry.file, sha256: entry.sha256, file: entry.file } : null;
  }

  private async read(): Promise<Saved | null> {
    try {
      const value = JSON.parse(await readFile(this.savedFile, 'utf8'));
      if (this.deps.serverId !== undefined && value?.serverId !== this.deps.serverId) throw new Error('Saved binding belongs to another server');
      if (value?.version !== 1 || typeof value.enabled !== 'boolean' || !uuid(value.agentId) || typeof value.encryptedKey !== 'string' || !value.encryptedKey || value.encryptedKey.length > 8192 || (value.tunnelId !== undefined && !uuid(value.tunnelId)) ||
        (value.tunnelName !== undefined && (typeof value.tunnelName !== 'string' || !/^Seed Hosting [a-f0-9-]{36}$/.test(value.tunnelName))) ||
        (value.target !== undefined && (value.target?.host !== '127.0.0.1' || !Number.isInteger(value.target?.port) || value.target.port < 1 || value.target.port > 65535)) ||
        (value.reservedAt !== undefined && !Number.isSafeInteger(value.reservedAt))) throw new Error('Invalid saved binding');
      return value;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw new Error('The saved playit binding cannot be read or is damaged. No new tunnel was created.'); }
  }
  private write(saved: Saved, epoch = this.epoch): Promise<void> {
    const next = this.writing.catch(() => undefined).then(async () => {
      if (epoch !== this.epoch) return;
      await this.persist(saved, epoch);
    });
    this.writing = next; return next;
  }
  private guard(epoch: number): void { if (this.cancelled || epoch !== this.epoch) throw new Error('Public address operation cancelled'); }
  private async persist(saved: Saved, epoch: number): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const temporary = `${this.savedFile}.${randomUUID()}.tmp`;
    const handle = await open(temporary, 'wx', 0o600);
    try {
      try { await handle.writeFile(JSON.stringify(saved)); await handle.sync(); } finally { await handle.close(); }
      // Cancellation may happen at every filesystem await, not just when enqueued.
      if (epoch !== this.epoch) return;
      await renameRetryingWindowsLock(temporary, this.savedFile);
    } finally { await rm(temporary, { force: true }); }
  }

  /** Restore at app start: restart the agent if the public address was on. Never throws. */
  async restore(): Promise<void> {
    try {
      const saved = await this.read();
      if (!saved?.enabled) return;
      this.cancelled = false;
      const epoch = ++this.epoch;
      this.running = this.run(saved, epoch)
        .catch((error) => { if (epoch === this.epoch) this.fail(error); })
        .finally(() => { if (epoch === this.epoch && (this.progress.state === 'error' || this.cancelled)) this.running = undefined; });
    } catch (error) { this.fail(error); }
  }

  status(): PublicStatus {
    const target = this.deps.target();
    if (this.progress.verifiedAt != null && (!target || target.host !== this.verifiedTarget?.host || target.port !== this.verifiedTarget?.port)) {
      this.progress = {...this.progress,state:'reserved',verifiedAt:null,readiness:'route-changed',repairAction:'review-provider-binding'};
    }
    const verified = this.progress.state === 'reachable' && this.progress.verifiedAt != null && Date.now() - this.progress.verifiedAt <= 30_000;
    return { ...this.progress, state: this.progress.state === 'reachable' && !verified ? 'reserved' : this.progress.state, joinAddress: verified ? this.progress.address : null, reservedAddress: this.progress.address, verifiedAt: verified ? this.progress.verifiedAt : null, readiness: verified ? 'verified' : this.progress.state === 'reachable' ? 'reserved' : this.progress.readiness ?? (this.progress.state === 'off' ? 'off' : 'checking'), repairAction: this.progress.repairAction ?? null };
  }
  async validateSaved(): Promise<void> { await this.read(); }
  /** True once playit has approved this agent and its key is saved (readable) on this PC. */
  async hasSaved(): Promise<boolean> { try { return Boolean(await this.read()); } catch { return false; } }
  /** Whether playit still accepts the saved agent: 'ok', 'missing' (definitively gone) or 'none' saved. Throws when
   *  playit's answer is uncertain (network), so nothing is ever forgotten on a guess. */
  async agentCheck(): Promise<{ state: 'ok' | 'missing' | 'none'; agentId: string | null }> {
    const saved = await this.read();
    if (!saved) return { state: 'none', agentId: null };
    const key = this.deps.vault.decrypt(Buffer.from(saved.encryptedKey, 'base64'));
    // playit's rundata can still answer for a deleted agent for a while; the tunnel list refuses its key at once.
    try { await this.deps.api(key, '/v1/agents/rundata'); await this.deps.api(key, '/v1/tunnels/list'); return { state: 'ok', agentId: saved.agentId }; }
    catch (error) { if (missingAgent(error)) return { state: 'missing', agentId: saved.agentId }; throw error; }
  }
  /** playit no longer has the saved agent: stop it and forget its key and binding here, so the next enable approves
   *  a new agent (and creates a new tunnel). Only after agentCheck() said 'missing'. */
  async forgetMissingAgent(): Promise<void> {
    this.invalidateVerification('off');
    this.cachedAgentId = null;
    this.cancelled = true; ++this.epoch;
    await this.stopAgent();
    await this.writing.catch(() => undefined);
    await rm(this.savedFile, { force: true });
    this.running = undefined; this.cancelled = false;
    this.progress = { state: 'off', address: null, detail: 'The deleted playit agent was forgotten on this PC. Approve a new one to get an address.', approveUrl: null };
  }
  /** Nothing on this PC uses the agent any more: stop it and delete its key and every agent file here (the verified
   *  playit download in `bin` holds no secret and is kept). Returns the forgotten agent's id, or null if none was saved. */
  async retire(): Promise<string | null> {
    const saved = await this.read().catch(() => null);
    await this.forgetMissingAgent();
    for (const name of await readdir(this.dir).catch(() => [] as string[])) {
      if (name !== 'bin') await rm(path.join(this.dir, name), { recursive: true, force: true });
    }
    this.progress = { state: 'off', address: null, detail: 'No playit agent is set up on this PC.', approveUrl: null };
    return saved?.agentId ?? null;
  }
  /** Host session/process/route changed: no cached sample or older check may advertise readiness. */
  invalidateVerification(readiness: PublicReadiness = 'game-failure'): void {
    this.stopFastProbe();
    ++this.checkGeneration;
    this.verifiedTarget = undefined;
    this.progress = {...this.progress, state:this.progress.state === 'reachable' ? 'reserved' : this.progress.state, verifiedAt:null, readiness};
  }
  async settled(): Promise<void> { await this.running; }
  async approvedKey(): Promise<string> {
    await this.enable(); await this.settled();
    if (this.progress.state === 'error') throw new Error(this.progress.detail);
    const saved = await this.read();
    if (!saved) throw new Error('No approved playit agent');
    return this.deps.vault.decrypt(Buffer.from(saved.encryptedKey, 'base64'));
  }

  /** Starts (or resumes) the one-click flow in the background; the UI polls status(). */
  async enable(): Promise<PublicStatus> {
    if (!this.binary) { this.progress = { state: 'unsupported', address: null, detail: 'Automatic public addresses aren’t available on this kind of computer yet. Use playit.gg’s own app instead.', approveUrl: null }; return this.status(); }
    if (this.deps.target() === null) throw new Error('Create or join a world first, so the address has something to point at.');
    if (this.running) return this.status();
    this.cancelled = false;
    const epoch = ++this.epoch;
    const saved = await this.read();
    this.guard(epoch);
    this.setProgress({ state: 'starting', address: null, detail: 'Starting the public address…', approveUrl: null });
    this.running = this.run(saved, epoch).catch((error) => { if (epoch === this.epoch) this.fail(error); }).finally(() => { if (epoch === this.epoch && (this.progress.state === 'error' || this.cancelled)) this.running = undefined; });
    await sleep(0);
    return this.status();
  }

  /** Turn the public address off: stop the agent. The approved agent is remembered, so turning it back on is instant. */
  async disable(): Promise<PublicStatus> {
    this.invalidateVerification('off');
    this.cancelled = true; ++this.epoch;
    await this.stopAgent();
    // A rename already issued cannot be cancelled. Drain it before reading, then
    // publish off last; otherwise a first credential write can appear after ENOENT. An earlier save that failed was
    // already reported; it must not stop the person from turning the address off.
    await this.writing.catch(() => undefined);
    const saved = await this.read();
    if (saved) await this.write({ ...saved, enabled: false });
    this.running = undefined;
    this.progress = { state: 'off', address: null, detail: this.deps.externalAgent ? 'Disconnected in Seed Hosting only. The external playit tunnel may still forward players. Disable it in your playit account to stop public access.' : 'Off. The public agent on this PC is stopped.', approveUrl: null };
    return this.status();
  }

  /** Whether the last background failure is transient (network, a lagging provider list) rather than a refusal. */
  retryableFailure = false;
  private fail(error: unknown): void {
    this.stopFastProbe();
    if (this.cancelled) return;
    const message = String((error as Error)?.message ?? error);
    this.retryableFailure = !(error instanceof PlayitApiRefusal) && !(error instanceof BindingFailure) && !/port|conflict|changed|damaged|declined|timed out|reserv/i.test(message);
    if (missingAgent(error)) { this.progress = {...this.progress,state:'error',verifiedAt:null,readiness:'agent-failure',repairAction:'approve-new-agent',approveUrl:null,detail:'playit reports the approved agent is missing. Approve a new agent explicitly; existing world and old route reservations remain protected. No replacement was created.'}; this.emitStatus(); return; }
    this.progress = { state: 'error', address: this.progress.address, detail: String((error as Error)?.message ?? error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 300), approveUrl: null, verifiedAt: null, readiness: error instanceof BindingFailure ? error.readiness : 'provider-failure', repairAction: error instanceof BindingFailure ? error.repairAction : null };
    this.emitStatus();
  }

  private async run(saved: Saved | null, epoch = this.epoch): Promise<void> {
    const startedAt = performance.now();
    const executable = this.deps.externalAgent ? null : await this.ensureBinary();
    this.guard(epoch);
    let key: string;
    if (saved) {
      key = this.deps.vault.decrypt(Buffer.from(saved.encryptedKey, 'base64'));
      this.cachedAgentId = saved.agentId;
    } else {
      const adopted = await this.deps.adoptKey?.().catch(() => null) ?? null;
      this.guard(epoch);
      key = adopted && hexKey(adopted) ? adopted : await this.approve();
      this.guard(epoch);
      this.setProgress({ state: 'starting', address: null, detail: 'Approved. Starting the public address…', approveUrl: null });
      let agentId: string;
      const resolvedKnownAgentId = typeof this.deps.knownAgentId === 'function' ? this.deps.knownAgentId() : this.deps.knownAgentId;
      if (resolvedKnownAgentId && uuid(resolvedKnownAgentId)) {
        agentId = resolvedKnownAgentId;
      } else {
        const data = await this.deps.api(key, '/v1/agents/rundata');
        this.guard(epoch);
        if (!uuid(data?.agent_id)) throw new Error('playit did not return a valid agent');
        agentId = data.agent_id;
      }
      this.cachedAgentId = agentId;
      saved = { version: 1, enabled: true, serverId: this.deps.serverId, agentId, encryptedKey: this.deps.vault.encrypt(key).toString('base64') };
    }
    if (!hexKey(key)) throw new Error('The saved playit key is damaged. Turn the public address off and on again.');
    saved = { ...saved, enabled: true };
    await this.write(saved, epoch);
    this.guard(epoch);
    this.setProgress({ state: 'starting', address: this.progress.address, detail: 'Starting the public address…', approveUrl: null });
    if (executable) {
      await this.startAgent(executable, key, epoch);
      this.deps.log?.(`Public address: playit agent started in ${((performance.now() - startedAt) / 1000).toFixed(2)}s.`);
    }
    this.guard(epoch);
    this.setProgress({ state: 'creating', address: this.progress.address, detail: 'Reserving your public address…', approveUrl: null });
    if (this.deps.agentOnly) {
      this.setProgress({ state: 'reserved', address: null, detail: 'Approved agent ready.', approveUrl: null }); return;
    }
    const tunnel = await this.ensureTunnel(key, saved, epoch);
    this.guard(epoch);
    // Status polls must not validate the intermediate reservation without a tunnel ID.
    this.setProgress({ ...this.progress, state: 'pending' });
    await this.refresh(true, tunnel);
  }

  private async ensureBinary(reportProgress = true): Promise<string> {
    const binary = this.binary!;
    const binDir = this.deps.binaryDir ?? path.join(this.dir, 'bin');
    const target = path.join(binDir, binary.file);
    const ok = async () => createHash('sha256').update(await readFile(target)).digest('hex') === binary.sha256;
    if (await ok().catch(() => false)) return target;
    const inflight = inflightBinaries.get(target);
    if (inflight) {
      if (reportProgress) this.setProgress({ state: 'downloading', address: null, detail: 'Downloading playit.gg’s official app (about 6 MB)…', approveUrl: null });
      return inflight;
    }
    if (reportProgress) this.setProgress({ state: 'downloading', address: null, detail: 'Downloading playit.gg’s official app (about 6 MB)…', approveUrl: null });
    const download = (async () => {
      const bytes = await (this.deps.fetchBinary ?? fetchPlayitBinary)(binary.url);
      if (createHash('sha256').update(bytes).digest('hex') !== binary.sha256) throw new Error('The playit download failed its checksum, so it was not used. Try again later.');
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      const temporary = `${target}.${randomUUID()}.tmp`;
      try { await open(temporary, 'wx', 0o700).then(async (h) => { try { await h.writeFile(bytes); await h.sync(); } finally { await h.close(); } }); await chmod(temporary, 0o755); await renameRetryingWindowsLock(temporary, target); }
      finally { await rm(temporary, { force: true }); }
      return target;
    })();
    inflightBinaries.set(target, download);
    try { return await download; }
    finally { if (inflightBinaries.get(target) === download) inflightBinaries.delete(target); }
  }

  /** playit's claim flow: open the approval page, poll until the user approves, receive the key. */
  private trace(line: string): void { try { this.deps.trace?.(line); } catch { /* tracing never breaks a flow */ } }
  private async approve(): Promise<string> {
    const code = randomBytes(5).toString('hex');
    const approveUrl = `https://playit.gg/claim/${code}`;
    const deadline = Date.now() + (this.deps.claimTimeoutMs ?? 15 * 60_000);
    this.setProgress({ state: 'approve', address: null, detail: 'Sign in to playit.gg in the window that opened (or make a free account), then press Approve. This is needed once per PC.', approveUrl });
    let windowClosed = false;
    this.trace(`approval window opened (claim …${code.slice(-4)})`);
    await this.deps.openBrowser?.(approveUrl, () => { windowClosed = true; this.trace('approval window closed before playit confirmed'); }).catch(() => undefined);
    try { return await this.awaitApproval(code, deadline, this.deps.pollMs, () => windowClosed); }
    finally { try { this.deps.closeBrowser?.(approveUrl); } catch { /* the window may already be gone */ } }
  }

  private async awaitApproval(code: string, deadline: number, pollOverride: number | undefined, windowClosed: () => boolean): Promise<string> {
    // playit's own page may close the window the moment the user approves, before the next look at the claim. So a
    // closed window is only taken as "gave up" after playit has been asked a few more times (about 10 s by default).
    let checksSinceClosed = 0, lastAnswer = '';
    for (let attempt = 0; ; attempt++) {
      if (this.cancelled) throw new Error('Cancelled');
      if (this.deps.cancelOnBrowserClose && windowClosed() && checksSinceClosed++ >= APPROVAL_CHECKS_AFTER_CLOSE) {
        throw new Error('The playit window was closed before the approval finished. Press the button again to reopen it.');
      }
      if (Date.now() > deadline) throw new Error('playit approval timed out. Press the button again to get a new approval page.');
      const setup = await this.deps.claim('/claim/setup', { code, agent_type: 'self-managed', version: `playit ${PLAYIT_VERSION}` }).catch(() => null);
      const answer = setup ? String(typeof setup.data === 'string' ? setup.data : setup.status).slice(0, 40) : 'no answer';
      if (answer !== lastAnswer) { this.trace(`playit: ${answer}`); lastAnswer = answer; }
      if (setup?.status === 'success' && setup.data === 'UserRejected') throw new Error('The approval was declined on playit.gg.');
      if (setup?.status === 'success' && setup.data === 'UserAccepted') {
        for (let ex = 0; ex < 30; ex++) {
          const exchange = await this.deps.claim('/claim/exchange', { code }).catch(() => null);
          const secret = (exchange?.data as { secret_key?: unknown } | undefined)?.secret_key;
          if (exchange?.status === 'success' && hexKey(secret)) { this.trace('playit handed over the key'); return secret; }
          if (exchange?.status === 'fail' && exchange.data === 'UserRejected') throw new Error('The approval was declined on playit.gg.');
          await sleep(pollDelayMs(pollOverride, ex, EXCHANGE_POLL_STEPS));
        }
        throw new Error('playit approved the app but didn’t send its key. Try again.');
      }
      await sleep(pollDelayMs(pollOverride, attempt, CLAIM_POLL_STEPS));
    }
  }

  private async startAgent(executable: string, key: string, epoch = this.epoch): Promise<void> {
    this.guard(epoch);
    await this.stopAgent();
    this.guard(epoch);
    this.stopping = false;
    // Verify the binary again right before running it.
    if (createHash('sha256').update(await readFile(executable)).digest('hex') !== this.binary!.sha256) throw new Error('The playit app changed on disk and was not started.');
    this.guard(epoch);
    const secretFile = path.join(this.dir, 'agent-key.txt');
    await rm(secretFile, { force: true });
    this.guard(epoch);
    const handle = await open(secretFile, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try { await handle.writeFile(key); await handle.sync(); } finally { await handle.close(); }
    try { this.guard(epoch); } catch (error) { await rm(secretFile, { force: true }); throw error; }
    const socket = playitSocketPath(this.dir);
    if (process.platform !== 'win32') {
      await mkdir(path.dirname(socket), { recursive: true, mode: 0o700 }).catch(() => undefined);
      await rm(socket, { force: true }).catch(() => undefined);
    }
    const logFile = path.join(this.dir, 'agent.log');
    const priorLog = await stat(logFile).catch(() => null);
    const priorSize = priorLog?.size ?? -1;
    const priorMtime = priorLog?.mtimeMs ?? 0;
    const child = spawn(executable, ['--secret-path', secretFile, '--socket-path', socket, '-l', logFile], { stdio: 'ignore', windowsHide: true, detached: false });
    this.agent = child;
    child.once('exit', () => {
      if (this.agent !== child) return;
      this.agent = undefined;
      if (this.stopping || this.cancelled || epoch !== this.epoch) return;
      this.invalidateVerification('agent-failure');
      // Restart a crashed agent, at most 5 times in 10 minutes.
      const now = Date.now(); this.restarts = this.restarts.filter((t) => now - t < 600_000);
      if (this.restarts.length >= 5) { this.fail(new Error('The public address keeps stopping. Turn it off and on again.')); return; }
      this.restarts.push(now);
      void this.read().then((saved) => saved && this.startAgent(executable, this.deps.vault.decrypt(Buffer.from(saved.encryptedKey, 'base64')), epoch)).catch((error) => { if (epoch === this.epoch) this.fail(error); });
    });
    // The agent reads its key once at start; remove the plain copy shortly after.
    setTimeout(() => { if (this.agent === child || !this.agent && epoch === this.epoch) void rm(secretFile, { force: true }); }, 15000).unref();
    // Resolve as soon as the agent writes startup output to its log (with a brief sanity beat so immediate post-log
    // exits still reject), or after a short grace period while the process remains alive — no 1.5 s fixed sleep.
    const graceMs = Math.max(50, this.deps.agentStartupGraceMs ?? 350);
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let confirmTimer: NodeJS.Timeout | undefined;
      let pollTimer: NodeJS.Timeout | undefined;
      let graceTimer: NodeJS.Timeout | undefined;
      const cleanup = () => {
        if (confirmTimer) { clearTimeout(confirmTimer); confirmTimer = undefined; }
        if (pollTimer) { clearInterval(pollTimer); pollTimer = undefined; }
        if (graceTimer) { clearTimeout(graceTimer); graceTimer = undefined; }
        child.off('exit', early);
        child.off('error', onError);
      };
      const finishOk = () => { if (settled) return; settled = true; cleanup(); resolve(); };
      const finishErr = (err: Error) => { if (settled) return; settled = true; cleanup(); reject(err); };
      const early = (code: number | null) => finishErr(new Error(`The playit app stopped right away (code ${code}). See ${logFile}.`));
      const onError = (err: Error) => finishErr(err);
      child.once('error', onError);
      child.once('exit', early);
      pollTimer = setInterval(() => {
        if (settled || confirmTimer) return;
        void stat(logFile).then((info) => {
          if (settled || confirmTimer) return;
          if (info.size > 0 && (info.size !== priorSize || info.mtimeMs > priorMtime)) {
            confirmTimer = setTimeout(finishOk, 30);
            confirmTimer.unref();
          }
        }).catch(() => undefined);
      }, 25);
      pollTimer.unref();
      graceTimer = setTimeout(finishOk, graceMs);
      graceTimer.unref();
    });
  }

  private async stopAgent(): Promise<void> {
    const child = this.agent; this.agent = undefined;
    const cleanupSocket = () => (process.platform !== 'win32' ? rm(playitSocketPath(this.dir), { force: true }).catch(() => undefined) : Promise.resolve());
    if (!child || child.exitCode !== null) { await rm(path.join(this.dir, 'agent-key.txt'), { force: true }); await cleanupSocket(); return; }
    this.stopping = true;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 4000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      child.kill('SIGTERM');
    });
    await rm(path.join(this.dir, 'agent-key.txt'), { force: true });
    await cleanupSocket();
  }

  private matches(tunnel: any, agentId: string, target: { host: string; port: number }): boolean {
    const fields = tunnel?.origin?.details?.config_data?.fields;
    if (tunnel?.tunnel_type !== 'minecraft-java' || tunnel.origin?.type !== 'agent' || tunnel.origin.details?.agent_id !== agentId || !Array.isArray(fields)) return false;
    const ip = fields.filter((f: any) => f?.name === 'local_ip'), lp = fields.filter((f: any) => f?.name === 'local_port');
    return ip.length === 1 && lp.length === 1 && ip[0].value === target.host && lp[0].value === String(target.port);
  }

  private async listTunnels(key: string): Promise<any[]> {
    const list = await this.deps.api(key, '/v1/tunnels/list');
    if (!Array.isArray(list?.tunnels) || list.tunnels.length > 1000) throw new Error('Unexpected playit tunnel list');
    return list.tunnels;
  }

  /** playit lists a freshly created tunnel a few seconds after acknowledging it; wait for exactly that tunnel. */
  private async awaitCreated(key: string, saved: Saved, target: { host: string; port: number }, previousIds: Set<string>, epoch: number, budgetMs: number, createdId?: string): Promise<any | undefined> {
    const deadline = Date.now() + Math.max(0, budgetMs);
    for (let attempt = 0; ; attempt++) {
      const tunnels = await this.listTunnels(key);
      this.guard(epoch);
      const candidates = tunnels.filter((t: any) => uuid(t?.id) && (createdId ? t.id === createdId : !previousIds.has(t.id)) && t.name === saved.tunnelName && this.matches(t, saved.agentId, target));
      if (candidates.length === 1) return candidates[0];
      if (candidates.length > 1) throw new Error('playit lists more than one new tunnel for this reservation. Check your playit account; no address was advertised.');
      if (Date.now() >= deadline) return undefined;
      await sleep(Math.max(1, Math.min(pollDelayMs(this.deps.pollMs, attempt), deadline - Date.now())));
      this.guard(epoch);
    }
  }

  private async ensureTunnel(key: string, saved: Saved, epoch: number): Promise<any> {
    await this.deps.validateTarget?.(); this.guard(epoch);
    const target = this.deps.target();
    if (target === null) throw new Error('There is no world to point the address at right now');
    if (saved.target && (saved.target.host !== target.host || saved.target.port !== target.port)) throw new Error('The saved public binding targets a different Minecraft port. It was not rebound.');
    const tunnels = await this.listTunnels(key);
    this.guard(epoch);
    let tunnel = saved.tunnelId ? tunnels.find((t: any) => t.id === saved.tunnelId && this.matches(t, saved.agentId, target)) : undefined;
    if (saved.tunnelId && !tunnel) throw new BindingFailure('The saved playit tunnel is missing or its route changed. It was not replaced or rebound. Review the exact saved tunnel in playit; automatic replacement requires a provider identity and absence proof API.', tunnels.some((t:any)=>t.id===saved.tunnelId) ? 'route-changed' : 'missing-binding', 'provider-api-required');
    if (!tunnel && saved.tunnelName) {
      // An earlier create may or may not have landed. Its exact unique name decides: bind it if playit lists it;
      // never rebind a same-named tunnel whose route was changed by someone else.
      const named = tunnels.filter((t: any) => t.name === saved.tunnelName);
      tunnel = named.find((t: any) => this.matches(t, saved.agentId, target));
      if (!tunnel && named.length) throw new BindingFailure('The playit tunnel reserved for this server was changed outside Seed Hosting. It was not rebound. Review it in your playit account.', 'route-changed', 'review-provider-binding');
      if (!tunnel) {
        const age = saved.reservedAt === undefined ? Number.POSITIVE_INFINITY : Date.now() - saved.reservedAt;
        if (age < RESERVATION_SETTLE_MS) tunnel = await this.awaitCreated(key, saved, target, new Set(), epoch, Math.min(RESERVATION_SETTLE_MS - age, this.deps.createVisibleMs ?? 60_000));
        if (!tunnel) {
          if (Date.now() - (saved.reservedAt ?? 0) < RESERVATION_SETTLE_MS) throw new Error('playit has not listed this server’s new address yet. Seed Hosting checks again automatically; no duplicate will be created.');
          // Long enough that playit would list it: the old request never created anything. Reserve again.
          saved = { ...saved, tunnelName: undefined, reservedAt: undefined };
        }
      }
    }
    if (!tunnel) {
      const tunnelName = `Seed Hosting ${randomUUID()}`;
      // Persist the unique reservation before sending a mutation; an uncertain create is resolved by this name.
      saved = { ...saved, target, tunnelName, reservedAt: Date.now() };
      await this.write(saved, epoch);
      this.guard(epoch);
      await this.deps.validateTarget?.(); this.guard(epoch);
      const previousIds = new Set(tunnels.map((t: any) => t.id));
      let created: any;
      try {
        const request = { name: tunnelName, tunnel_type: 'minecraft-java', port_type: 'tcp', port_count: 1,
          origin: { type: 'agent', data: { agent_id: saved.agentId, local_ip: target.host, local_port: target.port } }, enabled: true,
          alloc: { type: 'region', details: { region: 'global' } }, firewall_id: null, proxy_protocol: null };
        // A just-approved agent is refused until it has come online at playit; nothing is created meanwhile.
        const agentLog = this.deps.agentLogPath ?? path.join(this.dir, 'agent.log');
        created = await createOnceAgentCheckedIn(() => this.deps.api(key, '/tunnels/create', request), {
          waitMs: this.deps.agentReadyMs ?? AGENT_CHECK_IN_MS, pollMs: this.deps.pollMs, guard: () => this.guard(epoch),
          refusal: () => agentLogRefusal(agentLog, AGENT_OVER_LIMIT_HELP),
          waiting: () => { this.setProgress({ state: 'creating', address: null, detail: 'Waiting for playit to see this PC’s playit agent come online (up to a minute)…', approveUrl: null }); },
          message: 'playit hasn’t seen this PC’s playit agent come online yet, so it can’t make the address. Check this PC’s internet connection, then turn the public address on again. Your approval is kept, so you won’t need to approve again.' });
      } catch (error) {
        // A definitive refusal created nothing: drop the reservation so the next attempt starts clean.
        if (error instanceof PlayitApiRefusal) await this.write({ ...saved, tunnelName: undefined, reservedAt: undefined }, epoch);
        throw error;
      }
      this.guard(epoch);
      tunnel = await this.awaitCreated(key, saved, target, previousIds, epoch, this.deps.createVisibleMs ?? 60_000, uuid(created?.id) ? created.id : undefined);
      if (!tunnel) throw new Error('playit accepted the new address but has not listed it yet. Seed Hosting checks again automatically; no duplicate will be created.');
    }
    if (!uuid(tunnel.id)) throw new Error('Invalid playit tunnel identity');
    if (tunnel.id !== saved.tunnelId || !saved.target) await this.write({ ...saved, target, tunnelId: tunnel.id }, epoch);
    return tunnel;
  }

  /** Fast short-backoff reachability retry after Start so the address flips Online seconds after Minecraft answers. */
  private scheduleFastProbe(epoch: number, check: number, target: { host: string; port: number }, attempt: number): void {
    this.stopFastProbe();
    if (epoch !== this.epoch || check !== this.checkGeneration || this.cancelled || this.stopping) return;
    if (attempt === 0) this.probeStartedAt = Date.now();
    if (Date.now() - this.probeStartedAt >= 30_000) return;
    const backoff = this.lastTunnelReady
      ? [200, 350, 550, 800, 1200, 1600, 2000]
      : [1000, 1500, 2000, 2500, 3000];
    const delay = backoff[Math.min(attempt, backoff.length - 1)]!;
    this.probeTimer = setTimeout(() => {
      this.probeTimer = undefined;
      void this.runFastProbe(epoch, check, target, attempt);
    }, delay);
    this.probeTimer.unref();
  }

  private async runFastProbe(epoch: number, check: number, target: { host: string; port: number }, attempt: number): Promise<void> {
    if (epoch !== this.epoch || check !== this.checkGeneration || this.cancelled || this.stopping) return;
    if (!['pending', 'reserved'].includes(this.progress.state)) return;
    if (!this.lastTunnelReady || !this.lastAddress) {
      await this.refresh(true);
      return;
    }
    const address = this.lastAddress, direct = this.lastDirect;
    const numericAddress = direct ? `${direct.host}:${direct.port}` : null;
    try {
      const result = await this.deps.probe({ host: address, port: 25565, serverName: address, direct });
      if (epoch !== this.epoch || check !== this.checkGeneration || this.cancelled || this.stopping) return;
      const currentTarget = this.deps.target();
      if (!currentTarget || currentTarget.host !== target.host || currentTarget.port !== target.port) {
        this.progress = { ...this.progress, state: 'reserved', verifiedAt: null, readiness: 'route-changed', repairAction: 'review-provider-binding' };
        this.emitStatus();
        return;
      }
      const answered = result === true || typeof result === 'object' && result?.ok === true;
      const nameReady = typeof result === 'object' && typeof result?.nameReady === 'boolean' ? result.nameReady : answered ? true : null;
      if (answered) {
        this.verifiedTarget = { ...target };
        this.progress = { state: 'reachable', address, numericAddress, nameReady, detail: 'Minecraft status verified through the public address from this PC.', approveUrl: null, verifiedAt: Date.now(), readiness: 'verified' };
        this.deps.log?.(`Public address: ${address} is online (${((Date.now() - this.probeStartedAt) / 1000).toFixed(1)}s after tunnel ready).`);
        this.emitStatus();
        return;
      }
      this.progress = { state: 'reserved', address, numericAddress, nameReady, detail: 'Address reserved; Minecraft did not answer. Recheck whenever someone is hosting the world.', approveUrl: null, verifiedAt: null, readiness: typeof result === 'object' && result?.failure === 'dns-failure' ? 'dns-failure' : 'game-failure' };
    } catch { /* retry on next backoff tick */ }
    this.scheduleFastProbe(epoch, check, target, attempt + 1);
  }

  /** Re-check the tunnel and whether Minecraft answers through it. Cheap enough to call from a UI poll. */
  async refresh(force = false, prefetchedTunnel?: any): Promise<PublicStatus> {
    const cooldown = this.progress.state === 'reachable' ? 10_000 : 1500;
    if (!force && Date.now() - this.lastCheck < cooldown) return this.status();
    if (!['pending', 'reserved', 'reachable'].includes(this.progress.state)) return this.status();
    this.stopFastProbe();
    this.lastCheck = Date.now();
    // Preserve verifiedAt & reachable state while an in-flight refresh checks, so status() never flaps Online -> Reserved mid-probe.
    if (this.progress.state !== 'reachable') {
      this.progress = { ...this.progress, readiness: 'checking' };
    }
    const epoch = this.epoch, check = ++this.checkGeneration;
    const saved = await this.read();
    const target = this.deps.target();
    if (!saved?.enabled || target === null) { this.progress = { ...this.progress, state: 'reserved', verifiedAt: null, readiness: 'game-failure' }; return this.status(); }
    try {
      let tunnel = prefetchedTunnel;
      let listedTunnels: any[] | null = null;
      if (!tunnel) {
        const key = this.deps.vault.decrypt(Buffer.from(saved.encryptedKey, 'base64'));
        const list = await this.deps.api(key, '/v1/tunnels/list');
        if (epoch !== this.epoch || check !== this.checkGeneration || this.cancelled) return this.status();
        if (!Array.isArray(list?.tunnels) || list.tunnels.length > 1000) throw new Error('Unexpected playit tunnel list');
        listedTunnels = list.tunnels;
        tunnel = list.tunnels.find((t: any) => t.id === saved.tunnelId && this.matches(t, saved.agentId, target));
      }
      if (!tunnel || saved.target && (saved.target.host !== target.host || saved.target.port !== target.port)) {
        this.lastTunnelReady = false;
        this.progress = { state: 'error', address: null, detail: 'The saved playit tunnel is missing or its route changed. It was not replaced or rebound. Review the saved binding in playit; verified replacement needs provider identity and absence proof.', approveUrl: null, verifiedAt: null, readiness: listedTunnels?.some((t:any)=>t.id===saved.tunnelId) ? 'route-changed' : 'missing-binding', repairAction: 'provider-api-required' }; this.emitStatus(); return this.status();
      }
      if (epoch !== this.epoch || check !== this.checkGeneration || this.cancelled) return this.status();
      const { hostname: address, direct } = tunnelEndpoints(tunnel);
      const numericAddress = direct ? `${direct.host}:${direct.port}` : null;
      const disabled = tunnel.user_enabled === false || tunnel.disabled_by_admin === true || Boolean(tunnel.origin?.details?.config_invalid);
      const offline = disabled || (tunnel.offline_reasons != null && (!Array.isArray(tunnel.offline_reasons) || tunnel.offline_reasons.length));
      this.lastAddress = address;
      this.lastDirect = direct;
      this.lastTunnelReady = Boolean(address && !offline);
      if (!address || offline) {
        this.progress = { state: 'pending', address, numericAddress, nameReady: null, detail: offline ? 'Connecting to playit…' : 'playit is assigning your address (usually under a minute)…', approveUrl: null, readiness: offline ? 'agent-failure' : 'reserved', verifiedAt: null };
        this.emitStatus();
        // Keep fast-probing while a brand-new tunnel is getting its address or transiently warming up (only stop if disabled).
        if (!disabled) this.scheduleFastProbe(epoch, check, target, 0);
        return this.status();
      }
      // If the caller knows Minecraft isn't running (e.g. first-time setup on a stopped world), publish the reserved
      // address immediately without blocking 8–13 s on an unreachable TCP/DNS probe.
      const probeAllowed = this.deps.shouldProbe ? await Promise.resolve(this.deps.shouldProbe()).catch(() => true) : true;
      if (epoch !== this.epoch || check !== this.checkGeneration || this.cancelled) return this.status();
      if (!probeAllowed) {
        this.verifiedTarget = undefined;
        this.progress = { state: 'reserved', address, numericAddress, nameReady: null, detail: 'Address reserved; Minecraft did not answer. Recheck whenever someone is hosting the world.', approveUrl: null, verifiedAt: null, readiness: 'game-failure' };
        this.deps.log?.(`Public address: ${address} reserved (server stopped).`);
        this.emitStatus();
        return this.status();
      }
      // Push the assigned address to the UI immediately before awaiting the network probe (never flapping reachable).
      if (this.progress.state !== 'reachable' && this.progress.address !== address) {
        this.progress = { ...this.progress, state: 'pending', address, numericAddress, detail: 'Address ready — checking connection…', approveUrl: null, readiness: 'checking' };
        this.emitStatus();
      }
      const result = await this.deps.probe({ host: address, port: 25565, serverName: address, direct });
      const answered = result === true || typeof result === 'object' && result?.ok === true;
      const nameReady = typeof result === 'object' && typeof result?.nameReady === 'boolean' ? result.nameReady : answered ? true : null;
      if (epoch !== this.epoch || check !== this.checkGeneration || this.cancelled) return this.status();
      const currentTarget = this.deps.target();
      if (!currentTarget || currentTarget.host !== target.host || currentTarget.port !== target.port) {
        this.progress = {...this.progress,state:'reserved',verifiedAt:null,readiness:'route-changed',repairAction:'review-provider-binding'}; this.emitStatus(); return this.status();
      }
      this.verifiedTarget = answered ? {...target} : undefined;
      this.progress = answered
        ? { state: 'reachable', address, numericAddress, nameReady, detail: 'Minecraft status verified through the public address from this PC.', approveUrl: null, verifiedAt: Date.now(), readiness: 'verified' }
        : { state: 'reserved', address, numericAddress, nameReady, detail: 'Address reserved; Minecraft did not answer. Recheck whenever someone is hosting the world.', approveUrl: null, verifiedAt: null, readiness: typeof result === 'object' && result?.failure === 'dns-failure' ? 'dns-failure' : 'game-failure' };
      if (answered) this.deps.log?.(`Public address: ${address} is online.`);
      else this.scheduleFastProbe(epoch, check, target, 0);
      this.emitStatus();
    } catch (error) { if (epoch !== this.epoch || check !== this.checkGeneration || this.cancelled) return this.status(); if (missingAgent(error)) this.fail(error); else { this.progress = { ...this.progress, state: this.progress.address ? 'reserved' : 'pending', detail: 'Couldn’t reach playit to check the address. Reachability is not verified; it will retry.', verifiedAt: null, readiness: 'provider-failure',repairAction:null }; this.emitStatus(); } }
    return this.status();
  }

  /**
   * The server was deleted: remove its playit tunnel for good. Resolves released=true only once playit no longer
   * lists the tunnel; otherwise the local reservation (and the port guard built on it) stays, so no other world can
   * inherit the route, and a later attempt retries.
   */
  async release(): Promise<{ released: boolean; detail: string }> {
    await this.close();
    const saved = await this.read();
    if (!saved) return { released: true, detail: 'No public address was saved for this server.' };
    if (saved.tunnelId || saved.tunnelName) {
      const key = this.deps.vault.decrypt(Buffer.from(saved.encryptedKey, 'base64'));
      const owned = (tunnels: any[]) => tunnels.filter((t: any) => uuid(t?.id) && t.origin?.details?.agent_id === saved.agentId &&
        (t.id === saved.tunnelId || (saved.tunnelName !== undefined && t.name === saved.tunnelName)));
      try {
        let remaining = owned(await this.listTunnels(key));
        for (const tunnel of remaining) {
          try { await this.deps.api(key, '/tunnels/delete', { tunnel_id: tunnel.id }); }
          catch (error) { if (!(error instanceof PlayitApiRefusal && error.code === 'TunnelNotFound')) throw error; }
        }
        // The list lags a few seconds behind mutations; confirm the absence before forgetting the reservation.
        for (let attempt = 0; remaining.length && attempt < 10; attempt++) {
          if (attempt) await sleep(this.deps.pollMs ?? 1500);
          remaining = owned(await this.listTunnels(key));
        }
        if (remaining.length) return { released: false, detail: 'playit still lists this server’s address. Seed Hosting keeps trying automatically.' };
      } catch (error) {
        // The agent was deleted on playit.gg: its tunnels went with it, so there is nothing left to remove.
        if (!missingAgent(error)) throw error;
      }
    }
    await rm(this.savedFile, { force: true });
    return { released: true, detail: 'The server’s playit address was deleted.' };
  }

  /** Runtime shutdown is not the user's off choice. Fence all continuations and
   * drain already-issued publication without clearing enabled or route ownership. */
  async close(): Promise<void> { this.invalidateVerification('off'); this.cancelled = true; ++this.epoch; this.running = undefined; await this.stopAgent(); await this.writing.catch(() => undefined); this.progress = { state: 'off', address: null, detail: 'Public agent stopped on this PC.', approveUrl: null }; }
}

/**
 * `sharedGroupAddress` marks a group world whose hosting group has its one shared address: it never gets a per-PC
 * address as well. A group world without one (every group from before shared addresses existed, and any group whose
 * owner has not set one up) keeps this PC's own address exactly like a solo world, so an upgrade never takes an
 * address away from anyone.
 */
export interface PublicServer { id: string; playerPort: number; state: string; group?: unknown; sharedGroupAddress?: boolean }
/** Binding id of a group's "keep this group online" address (never a library world id, which are UUID-like). */
export const groupGatewayId = (groupFingerprint: string): string => `group-${groupFingerprint.slice(0, 40)}`;
const isGroupGatewayId = (id: string): boolean => /^group-[a-f0-9]{40}$/.test(id);
const GROUP_SHARED_DETAIL = 'This world uses the hosting group’s one shared public address, not an address of its own.';
export type PerServerPublicDeps = Omit<PublicAddressDeps, 'target' | 'agentOnly' | 'validateTarget' | 'onStatusChange'> & {
  servers?: () => Promise<PublicServer[]>;
  reservedPorts?: () => Promise<number[]>;
  /** How long a failed Bedrock address waits before the app retries it while someone looks (default one minute). */
  bedrockRetryMs?: number;
  /** Called when a server's public address status changes (for immediate UI push). */
  onServerStatusChange?: (serverId: string, status: PublicStatus) => void;
  /** Called when this PC's playit agent status changes (for immediate Setup Guide / Keep-Online push). */
  onAgentStatusChange?: (status: PublicStatus) => void;
  /** Called immediately once this PC's playit agent finishes approval (wakes Keep-Online without waiting 15 s). */
  onAgentApproved?: () => void;
};

const OS_JUNK_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

/** One approved agent, independent pinned local-server tunnels. Never infers a world from a group/port. */
export class PerServerPublicAddresses {
  private readonly owner: PublicAddress;
  private readonly bindings = new Map<string, { port: number; lastState: string; public: PublicAddress; pending?: Promise<void>; error?: string; generation: number; attemptAt?: number; retryable?: boolean; healing?: boolean }>();
  private key?: Promise<string>;
  private closed = false;
  private reservationRevision = 0;
  constructor(private readonly root: string, private readonly deps: PerServerPublicDeps) {
    this.owner = new PublicAddress(root, {
      ...deps,
      agentOnly: true,
      target: () => ({ host: '127.0.0.1', port: 1 }),
      onStatusChange: (status) => { try { this.deps.onAgentStatusChange?.(status); } catch { /* listener never breaks the flow */ } },
    });
  }
  /** Shared verified playit binary directory for this profile (reused by group/keep-online addresses too). */
  get sharedBinaryDir(): string { return this.deps.binaryDir ?? path.join(this.root, 'public-address', 'bin'); }
  /** Best-effort background prefetch of the pinned playit binary so clicking connect skips the 6 MB wait. */
  async prefetchBinary(): Promise<void> {
    if (this.closed) return;
    await this.owner.prefetchBinary();
  }
  private binding(server: PublicServer) {
    let binding = this.bindings.get(server.id);
    if (!binding) {
      const port = server.playerPort;
      const id = server.id;
      const directory = createHash('sha256').update(server.id).digest('hex');
      const gateway = isGroupGatewayId(id);
      binding = { port, lastState: server.state, generation: 0, public: new PublicAddress(path.join(this.root, 'public-servers', directory), {
        ...this.deps, serverId: id, agentOnly: false, externalAgent: true, openBrowser: undefined,
        binaryDir: this.sharedBinaryDir,
        agentLogPath: path.join(this.root, 'public-address', 'agent.log'),
        knownAgentId: () => this.owner.knownAgentId(),
        shouldProbe: async () => {
          if (gateway) return true;
          const list = await this.deps.servers?.().catch(() => null);
          if (list) {
            const cur = list.find((s) => s.id === id);
            if (cur) { binding!.lastState = cur.state; return cur.state === 'running'; }
          }
          return binding!.lastState === 'running';
        },
        onStatusChange: () => {
          if (!gateway && this.deps.onServerStatusChange) {
            if (this.deps.servers) {
              void this.deps.servers().then((list) => {
                const cur = list.find((s) => s.id === id);
                if (cur) this.deps.onServerStatusChange?.(id, this.status(cur));
              }).catch(() => undefined);
            } else {
              this.deps.onServerStatusChange(id, this.status({ id, playerPort: port, state: binding!.lastState }));
            }
          }
        },
        adoptKey: () => this.agentKey(), target: () => ({ host: '127.0.0.1', port }),
        validateTarget: async () => {
          // The group address points at this PC's own loopback player port for that group, never at a world.
          if (gateway) { if (this.bindings.get(id)?.port !== port) throw new Error('The group address port changed. No public tunnel was rebound.'); return; }
          if (this.deps.servers) {
            const servers = await this.deps.servers(), current = servers.find(server => server.id === id);
            if (!current || current.playerPort !== port) throw new Error('The captured server or Minecraft port changed. No public tunnel was rebound.');
            if (servers.some(other => other.id !== id && other.playerPort === port)) throw new Error('This Minecraft port conflicts with another server. The public binding is not safe.');
          }
          if ((await this.deps.reservedPorts?.())?.includes(port)) throw new Error('This Minecraft port conflicts with the shared-hosting gateway. The public binding is not safe.');
        },
      }) };
      this.bindings.set(server.id, binding);
    } else {
      binding.lastState = server.state;
    }
    return binding;
  }
  /** Local disconnect is not provider deactivation. Retain every uncertain/created route,
   * including deleted worlds, across restart. Never assign its port to another identity. */
  async assertCanStart(server: Pick<PublicServer, 'id' | 'playerPort'>): Promise<void> {
    const revision = this.reservationRevision;
    for (const [id, binding] of this.bindings) {
      if (id !== server.id && binding.port === server.playerPort && binding.pending) throw new Error('Minecraft port is reserved by another public server operation');
    }
    const base = path.join(this.root, 'public-servers');
    const entries = await readdir(base, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return []; throw error;
    });
    if (entries.length > 10000) throw new Error('Too many saved public port reservations');
    for (const entry of entries) {
      if (!entry.isDirectory() && OS_JUNK_FILES.has(entry.name.toLowerCase())) continue;
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) throw new Error('Damaged public port reservation directory');
      let saved: Saved;
      try { saved = JSON.parse(await readFile(path.join(base, entry.name, 'public-address', 'playit.json'), 'utf8')); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw new Error('Damaged public port reservation; server launch refused'); }
      if (saved.version !== 1 || typeof saved.serverId !== 'string' || createHash('sha256').update(saved.serverId).digest('hex') !== entry.name) throw new Error('Damaged public port ownership reservation');
      if (!saved.tunnelName && !saved.tunnelId) continue;
      if (saved.target?.host !== '127.0.0.1' || !Number.isInteger(saved.target.port) || saved.target.port < 1 || saved.target.port > 65535) throw new Error('Damaged public port reservation target');
      if (saved.target.port === server.playerPort && saved.serverId !== server.id) throw new Error('Minecraft port is reserved by another public server tunnel (possibly retired or locally disconnected). Choose a different server-port.');
    }
    // Older singleton routes have no world ownership and cannot be safely inherited.
    const legacy = await readFile(path.join(this.root, 'public-address', 'playit.json'), 'utf8').then(JSON.parse).catch(error => {
      if (error.code === 'ENOENT') return null; throw new Error('Damaged legacy public port reservation');
    });
    if ((legacy?.tunnelName || legacy?.tunnelId) && (!legacy.target || legacy.target.port === server.playerPort)) throw new Error('Minecraft port is reserved by a legacy public tunnel without server ownership');
    // Setup runs in the background. If it started or completed during disk reads,
    // rescan; a finished operation must not escape both disk and pending checks.
    if (revision !== this.reservationRevision) await this.assertCanStart(server);
  }
  /** Allocate only a local Minecraft port. Never creates/repoints a provider tunnel. */
  async newServerPort(serverId: string, occupied: number[]): Promise<number> {
    if (this.closed) throw new Error('Public address manager is closed');
    const excluded = new Set([...occupied, ...await this.deps.reservedPorts?.() ?? []]);
    for (let port = 25565; port < 25821; port++) {
      if (excluded.has(port)) continue;
      try { await this.assertCanStart({ id: serverId, playerPort: port }); return port; }
      catch (error) {
        const message = (error as Error).message;
        if (!message.startsWith('Minecraft port is reserved by another public server') && !message.startsWith('Minecraft port is reserved by a legacy public tunnel')) throw error;
      }
    }
    throw new Error('No unreserved Minecraft port is available for a new server');
  }
  private agentKey(): Promise<string> {
    return this.key ??= this.owner.approvedKey().catch(error => { this.key = undefined; throw error; });
  }

  // ---- One approval per PC; every new server then gets its own address with no further steps. ----
  private connecting?: Promise<void>;
  private get pendingFile(): string { return path.join(this.root, 'public-pending.json'); }
  private async readPending(): Promise<string[]> {
    try {
      const value = JSON.parse(await readFile(this.pendingFile, 'utf8'));
      return Array.isArray(value?.ids) ? value.ids.filter((id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,128}$/.test(id)).slice(0, 1000) : [];
    } catch { return []; }
  }
  private async writePending(ids: string[]): Promise<void> {
    await mkdir(this.root, { recursive: true });
    const temporary = `${this.pendingFile}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify({ version: 1, ids })); await handle.sync(); } finally { await handle.close(); }
      await rename(temporary, this.pendingFile);
    } finally { await rm(temporary, { force: true }); }
  }
  /** A playit approval or an address setup is under way on this PC (the address checks wait for it to finish). */
  approving(): boolean {
    return Boolean(this.connecting) || this.owner.status().state === 'approve' || [...this.bindings.values()].some((binding) => binding.pending);
  }
  /** Whether this PC already has an approved playit agent (no browser or window will be needed). */
  agentApproved(): Promise<boolean> { return this.owner.hasSaved(); }
  agentStatus(): PublicStatus { return this.owner.status(); }
  /** A server created before playit was approved: it gets its address as soon as approval completes. */
  async markPending(serverId: string): Promise<void> {
    const ids = await this.readPending();
    if (!ids.includes(serverId)) await this.writePending([...ids, serverId]);
  }
  async pendingServers(): Promise<string[]> { return this.readPending(); }
  /**
   * Start the one-time playit approval for this PC (no server needed). Runs in the background; poll agentStatus().
   * When it completes, every server created while waiting gets its public address.
   */
  async connectAgent(): Promise<PublicStatus> {
    if (this.closed) throw new Error('Public address manager is closed');
    this.connecting ??= this.agentKey()
      .then(async () => {
        try { this.deps.onAgentApproved?.(); } catch { /* listener never breaks the flow */ }
        await this.enablePending();
      })
      .then(() => this.retryBedrock(true))
      .catch(() => undefined)
      .finally(() => { this.connecting = undefined; });
    await sleep(0);
    return this.owner.status();
  }
  async connected(): Promise<void> { await this.connecting; }
  private async enablePending(): Promise<void> {
    const ids = await this.readPending();
    if (!ids.length) return;
    const servers = await this.deps.servers?.() ?? [];
    for (const id of ids) {
      const server = servers.find(entry => entry.id === id);
      if (server) await this.enable(server, servers).catch(() => undefined);
    }
    const remaining = (await this.readPending()).filter(id => !ids.includes(id));
    await this.writePending(remaining);
  }
  invalidateVerification(serverId:string, readiness:PublicReadiness='game-failure'): void {
    this.bindings.get(serverId)?.public.invalidateVerification(readiness);
  }
  status(server:PublicServer):PublicStatus {
    const status=this.serverStatus(server);
    return {...status,joinAddress:status.state==='reachable' ? status.joinAddress ?? null : null,reservedAddress:status.reservedAddress ?? status.address,verifiedAt:status.state==='reachable' ? status.verifiedAt ?? null : null,readiness:status.readiness ?? (status.state==='off' ? 'off' : status.state==='error' ? 'provider-failure' : 'checking'),repairAction:status.repairAction ?? null};
  }
  private serverStatus(server: PublicServer): PublicStatus {
    if (server.sharedGroupAddress === true) return { state: 'off', address: null, detail: GROUP_SHARED_DETAIL, approveUrl: null, readiness: 'off' };
    const binding = this.bindings.get(server.id);
    if (!binding) return { state: 'off', address: null, detail: 'No public address is set for this server.', approveUrl: null };
    if (binding.error || binding.port !== server.playerPort) { const owner=this.owner.status(); return { state: 'error', address: null, detail: (binding.error ?? 'Minecraft port changed. The saved public tunnel was not rebound.').replace(/[a-fA-F0-9]{32,}/g,'[redacted]'), approveUrl: null,readiness:binding.port!==server.playerPort ? 'route-changed' : owner.readiness==='agent-failure' ? 'agent-failure' : 'provider-failure',repairAction:binding.port!==server.playerPort ? 'review-provider-binding' : owner.repairAction ?? null }; }
    let status = binding.public.status();
    if (status.address && [...this.bindings.entries()].some(([id, other]) => id !== server.id && other.public.status().address === status.address)) {
      return { state: 'error', address: null, detail: 'playit returned the same address for different server tunnels. No conflicting address is advertised. Check the provider bindings.', approveUrl: null };
    }
    if (binding.pending && (status.state === 'off' || binding.healing)) {
      status = this.owner.status();
      return { ...status, address: null, state: status.state === 'reserved' || status.state === 'off' ? 'starting' : status.state };
    }
    if (status.state === 'reachable' && server.state !== 'running') { binding.public.invalidateVerification('game-failure'); return { ...status, state: 'reserved', joinAddress: null, verifiedAt: null, readiness: 'game-failure', detail: 'Address reserved. No running Minecraft process is tracked for this server on this PC.' }; }
    if (status.state === 'reserved') return { ...status, detail: 'Address reserved, but this server is not reachable through it. Start Minecraft on this PC and check again.' };
    return status;
  }
  /**
   * `heal`: the user pressed the button. When playit no longer accepts this PC's saved agent (deleted on playit.gg),
   * the dead key is thrown away and the approval opens again in this same press, once; the world then gets its
   * address from the new agent. Without `heal` (automatic starts) the explicit “Approve a new playit agent” action is
   * offered instead, so no playit window ever opens on its own.
   */
  async enable(server: PublicServer, servers: PublicServer[], options: { heal?: boolean } = {}): Promise<PublicStatus> {
    if (this.closed) throw new Error('Public address manager is closed');
    // A group with its one shared address: this PC's own address for the world is retired (stopped and switched off,
    // its tunnel kept in the playit account), so the group never advertises two addresses.
    if (server.sharedGroupAddress === true) {
      if (this.bindings.has(server.id)) await this.disable(server);
      // The group's own agent carries its Bedrock tunnel too: this PC's Bedrock tunnel for the world is deleted.
      await this.disableBedrock(server.id).catch(() => undefined);
      return this.status(server);
    }
    if (!Number.isInteger(server.playerPort) || server.playerPort < 1 || server.playerPort > 65535) throw new Error('Invalid Minecraft port');
    if (servers.some(other => other.id !== server.id && other.playerPort === server.playerPort)) throw new Error('This Minecraft port is used by another server. Set a distinct server-port in Server settings first.');
    if ((await this.deps.reservedPorts?.())?.includes(server.playerPort)) throw new Error('This Minecraft port conflicts with the shared-hosting gateway. Set a distinct port first.');
    await this.assertCanStart(server);
    const binding = this.binding(server);
    if (binding.pending) return this.status(server);
    const generation = ++binding.generation;
    ++this.reservationRevision;
    binding.error = undefined; binding.attemptAt = Date.now(); binding.retryable = false;
    binding.pending = (async () => {
      for (let healed = false; ;) {
        await binding.public.validateSaved();
        if (this.closed || binding.generation !== generation) return;
        await this.agentKey();
        if (this.closed || binding.generation !== generation) return;
        await binding.public.enable(); await binding.public.settled();
        const settled = binding.public.status();
        if (options.heal && !healed && settled.state === 'error' && settled.repairAction === 'approve-new-agent' && !this.closed && binding.generation === generation) {
          healed = true; binding.healing = true;
          try { if (await this.forgetDeadAgent(server.id).catch(() => false)) continue; }
          finally { binding.healing = false; }
        }
        // A transient provider/network failure inside the background flow surfaces as an error state; retry it.
        if (settled.state === 'error' && binding.public.retryableFailure) binding.retryable = true;
        // Bedrock tunnels the deleted agent took with it are set up again on the new one.
        if (healed && settled.state !== 'error') void this.retryBedrock(true).catch(() => undefined);
        return;
      }
    })().catch(error => {
      if (binding.generation !== generation) return;
      binding.error = String((error as Error).message).slice(0, 300);
      // Definitive refusals and binding conflicts need the user; network hiccups and a lagging provider list do not.
      binding.retryable = !(error instanceof PlayitApiRefusal) && !(error instanceof BindingFailure) && !/port|reserv|conflict|changed|damaged/i.test(binding.error);
    })
      .finally(() => { ++this.reservationRevision; if (binding.generation === generation) binding.pending = undefined; });
    return this.status(server);
  }
  /**
   * The user deleted this PC's playit agent (playit answers its key with InvalidAgentKey): forget the dead key and
   * every server address made with it (its tunnels went with it on playit), then approve a new agent. The server gets
   * a new address once the approval completes. Refused while playit still has the agent, so a working address is
   * never thrown away; an uncertain answer (network) changes nothing either.
   */
  async reapprove(server: PublicServer, servers: PublicServer[]): Promise<PublicStatus> {
    if (this.closed) throw new Error('Public address manager is closed');
    if (server.sharedGroupAddress === true) throw new Error('This world uses its group’s shared address. Set that up in Group address on this tab.');
    const binding = this.binding(server);
    const [owner, own] = [await this.owner.agentCheck(), await binding.public.agentCheck()];
    if (owner.state !== 'missing' && own.state !== 'missing') throw new Error('playit still has this PC’s agent, so nothing was reset. Press Try again instead.');
    ++binding.generation; binding.pending = undefined; binding.error = undefined;
    await this.forgetDead(owner, own, null);
    // This PC's agent still works (only this server's record was from an older, deleted agent): a new tunnel is enough.
    if (owner.state === 'ok') return this.enable(server, servers);
    await this.markPending(server.id);
    return this.connectAgent();
  }
  private recordFile(serverId: string): string {
    return path.join(this.root, 'public-servers', createHash('sha256').update(serverId).digest('hex'), 'public-address', 'playit.json');
  }
  /** A world's saved own-address record (agent, key, tunnel), or null when there is none or it can't be read. */
  private async savedRecord(serverId: string): Promise<{ agentId: string; tunnelId: string; key: string; enabled: boolean } | null> {
    try {
      const saved = JSON.parse(await readFile(this.recordFile(serverId), 'utf8'));
      if (saved?.version !== 1 || saved.serverId !== serverId || !uuid(saved.agentId) || !uuid(saved.tunnelId) || typeof saved.encryptedKey !== 'string' || !saved.encryptedKey || saved.encryptedKey.length > 8192) return null;
      return { agentId: saved.agentId, tunnelId: saved.tunnelId, key: this.deps.vault.decrypt(Buffer.from(saved.encryptedKey, 'base64')), enabled: saved.enabled === true };
    } catch { return null; }
  }
  /**
   * Address health: one target per world whose own address is on, never for a world that uses its group's one
   * address or whose address is being set up right now. All worlds share one tunnel-list call per agent key.
   */
  async healthTargets(servers: PublicServer[]): Promise<HealthTarget[]> {
    if (this.closed) return [];
    const lists = new Map<string, Promise<any>>();
    const api: PerServerPublicDeps['api'] = (key, route, payload) => {
      if (route !== '/v1/tunnels/list') return this.deps.api(key, route, payload);
      let read = lists.get(key);
      if (!read) { read = this.deps.api(key, route, payload); lists.set(key, read); read.catch(() => undefined); }
      return read;
    };
    const targets: HealthTarget[] = [];
    for (const server of servers) {
      if (server.sharedGroupAddress === true || isGroupGatewayId(server.id) || this.bindings.get(server.id)?.pending) continue;
      const saved = await this.savedRecord(server.id);
      if (!saved?.enabled) continue;
      targets.push({ id: `own:${server.id}`, check: () => checkPlayitAddress(api, saved.key, saved) });
    }
    return targets;
  }
  /**
   * "Set up a new address" for a world whose address was deleted on playit.gg, in one press. playit is asked again
   * first: a deleted agent is replaced through reapprove() (one approval window); a deleted tunnel only loses this
   * world's dead record, and the world gets a new tunnel from this PC's working agent. Refused while playit still
   * has the address, and an uncertain answer (network) changes nothing.
   */
  async replaceDeleted(server: PublicServer, servers: PublicServer[]): Promise<PublicStatus> {
    if (this.closed) throw new Error('Public address manager is closed');
    if (server.sharedGroupAddress === true) throw new Error('This world uses its group’s shared address. Set that up in Group address on this tab.');
    const saved = await this.savedRecord(server.id);
    if (!saved) return this.enable(server, servers, { heal: true });
    const verdict = await checkPlayitAddress(this.deps.api, saved.key, saved);
    if (verdict.state === 'ok') throw new Error('playit still has this world’s address, so nothing was replaced. Press Try again instead.');
    if (verdict.what === 'agent') return this.reapprove(server, servers);
    const binding = this.bindings.get(server.id);
    if (binding) { ++binding.generation; binding.pending = undefined; await binding.public.close(); this.bindings.delete(server.id); }
    ++this.reservationRevision;
    await rm(this.recordFile(server.id), { force: true });
    return this.enable(server, servers);
  }
  private readonly leftoverNames = new Map<string, string>();
  /**
   * A world that now uses its group's one address but still has its own old address on this PC (its tunnel is
   * stopped, not deleted): that tunnel and its name, else null. `lookup: false` never calls playit (the name is then
   * only known once an earlier lookup found it).
   */
  async leftoverAddress(server: PublicServer, options: { lookup?: boolean } = {}): Promise<{ tunnelId: string; address: string | null } | null> {
    if (server.sharedGroupAddress !== true) return null;
    const saved = await this.savedRecord(server.id);
    if (!saved) return null;
    let address = this.leftoverNames.get(saved.tunnelId) ?? null;
    if (!address && options.lookup !== false && !this.closed) {
      try {
        const list = await this.deps.api(saved.key, '/v1/tunnels/list');
        const tunnel = Array.isArray(list?.tunnels) ? list.tunnels.find((entry: any) => entry?.id === saved.tunnelId) : undefined;
        address = tunnel ? tunnelEndpoints(tunnel).hostname : null;
        if (address) this.leftoverNames.set(saved.tunnelId, address);
      } catch { /* the name stays unknown; the address can still be removed */ }
    }
    return { tunnelId: saved.tunnelId, address };
  }
  /** The heal step of a pressed enable: forget the dead agent (and records made with it), keeping `keep`'s binding
   *  object so its running flow continues. False when playit still has the agent (nothing is forgotten). */
  private async forgetDeadAgent(keep: string): Promise<boolean> {
    const binding = this.bindings.get(keep);
    const [owner, own] = [await this.owner.agentCheck(), binding ? await binding.public.agentCheck() : { state: 'none' as const, agentId: null }];
    if (owner.state !== 'missing' && own.state !== 'missing') return false;
    await this.forgetDead(owner, own, keep);
    if (binding) await binding.public.forgetMissingAgent();
    return true;
  }
  private async forgetDead(owner: { state: string; agentId: string | null }, own: { state: string; agentId: string | null }, keep: string | null): Promise<void> {
    const dead = new Set([owner, own].filter((check) => check.state === 'missing').map((check) => check.agentId!));
    if (owner.state === 'missing') {
      await this.owner.forgetMissingAgent(); this.key = undefined;
      // The deleted agent took this PC's Bedrock tunnels with it: they are set up again on the new agent once it is
      // approved (connectAgent), so the old failure is not shown while the user approves.
      for (const [id, target] of this.bedrockTargets) {
        if (this.bedrockStatus(id).state === 'off') continue;
        target.awaitingAgent = true;
        this.bedrock.set(id, { state: 'pending', address: null, port: null, detail: 'Waiting for the new playit agent: the Bedrock address is set up again as soon as you approve it.' });
      }
    }
    // Every server record made with a deleted agent points at a tunnel playit deleted with it.
    const base = path.join(this.root, 'public-servers');
    for (const entry of await readdir(base, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      const file = path.join(base, entry.name, 'public-address', 'playit.json');
      const agentId = await readFile(file, 'utf8').then((text) => JSON.parse(text)?.agentId).catch(() => null);
      if (!dead.has(agentId)) continue;
      for (const [id, other] of this.bindings) {
        if (id === keep || createHash('sha256').update(id).digest('hex') !== entry.name) continue;
        ++other.generation; other.pending = undefined; await other.public.close(); this.bindings.delete(id);
      }
      await rm(file, { force: true });
    }
    ++this.reservationRevision;
  }
  async refresh(server: PublicServer, force = false): Promise<PublicStatus> {
    // A failed Bedrock address heals the same way (in the background, so the address card never waits on it).
    void this.retryBedrock(false).catch(() => undefined);
    if (server.sharedGroupAddress === true) return this.status(server);
    const binding = this.bindings.get(server.id);
    if (binding) binding.lastState = server.state;
    // Self-heal a transient setup failure (playit briefly unreachable, a new tunnel not listed yet) at most once a
    // minute while the UI is looking, instead of leaving the server without an address until someone notices.
    // Never from an unapproved PC: that path would reopen playit's sign-in window.
    if (binding && !binding.pending && binding.retryable && binding.port === server.playerPort && !this.closed && Date.now() - (binding.attemptAt ?? 0) >= 60_000 && await this.owner.hasSaved()) {
      const servers = await this.deps.servers?.().catch(() => null) ?? [server];
      if (servers.some(entry => entry.id === server.id)) await this.enable(server, servers).catch(() => undefined);
      return this.status(server);
    }
    if (binding && !binding.pending && !binding.error && binding.port === server.playerPort) await binding.public.refresh(force);
    return this.status(server);
  }
  /** Wait for an in-flight enable (if any) and run an immediate reachability check once the server is listening. */
  async probeNow(server: PublicServer): Promise<PublicStatus> {
    if (server.sharedGroupAddress === true) return this.status(server);
    const binding = this.bindings.get(server.id);
    if (!binding || binding.error || binding.port !== server.playerPort) return this.status(server);
    binding.lastState = server.state;
    if (binding.pending) await binding.pending.catch(() => undefined);
    if (this.bindings.get(server.id) !== binding || binding.error) return this.status(server);
    if (binding.public.status().state !== 'reachable') await binding.public.refresh(true);
    return this.status(server);
  }
  async disable(server: PublicServer): Promise<PublicStatus> {
    ++this.reservationRevision;
    const binding = this.bindings.get(server.id);
    if (binding) { ++binding.generation; binding.pending = undefined; await binding.public.disable(); binding.error = undefined; }
    return this.status(server);
  }
  /**
   * The server was deleted from this PC: delete its playit tunnel and free its Minecraft port. When playit cannot
   * confirm the deletion, the reservation stays (nothing can inherit the route) and releaseOrphans() retries later.
   */
  async release(serverId: string): Promise<{ released: boolean; detail: string }> {
    const directory = createHash('sha256').update(serverId).digest('hex');
    // A Bedrock tunnel goes with the server; a failure keeps its record, so releaseOrphans() retries it next launch.
    let bedrockFailure: string | null = null;
    await this.disableBedrock(serverId).catch((error) => { bedrockFailure = String((error as Error)?.message ?? error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 200); });
    const existing = this.bindings.get(serverId);
    if (existing) {
      // Let an in-flight create settle first so it cannot finish after the deletion and leave an untracked tunnel.
      if (existing.pending) await Promise.race([existing.pending.catch(() => undefined), sleep(20_000)]);
      ++existing.generation; existing.pending = undefined;
      await existing.public.close();
      this.bindings.delete(serverId);
    }
    ++this.reservationRevision;
    try {
      const binding = new PublicAddress(path.join(this.root, 'public-servers', directory), {
        ...this.deps, serverId, agentOnly: false, externalAgent: true, openBrowser: undefined, adoptKey: async () => null, target: () => null });
      const result = await binding.release();
      if (result.released) {
        await rm(path.join(this.root, 'public-servers', directory), { recursive: true, force: true });
        const pending = await this.readPending();
        if (pending.includes(serverId)) await this.writePending(pending.filter(id => id !== serverId));
      }
      if (bedrockFailure) return { released: false, detail: `The server’s Bedrock address could not be removed from playit yet (${bedrockFailure}). Seed Hosting keeps trying automatically.` };
      return result;
    } finally { ++this.reservationRevision; }
  }
  /**
   * The last world on this PC was deleted: stop this PC's playit agent and forget its key and files here, so nothing
   * of it stays behind. Only when nothing still needs it: no world left in `liveServerIds` (every world, group worlds
   * included, can use this agent), no address whose removal playit has not confirmed yet (its key is needed to retry),
   * no "Keep this group online" address and no Bedrock address. playit's API cannot delete an agent, so the caller
   * asks the user to remove it at playit.gg/account/agents. Anything uncertain keeps the agent.
   */
  async retireAgentIfUnused(liveServerIds: Iterable<string>): Promise<{ retired: boolean; agentId: string | null; detail: string }> {
    const kept = (detail: string) => ({ retired: false, agentId: null, detail });
    if (this.closed) return kept('Seed Hosting is closing.');
    if ([...liveServerIds].length) return kept('Other worlds on this PC still use its playit agent.');
    if ([...this.bindings.values()].some((binding) => binding.pending) || this.connecting) return kept('A playit address is being set up on this PC.');
    try {
      const servers = await readdir(path.join(this.root, 'public-servers')).catch((error) => { if (error.code === 'ENOENT') return [] as string[]; throw error; });
      if (servers.length) return kept('A playit address on this PC is still to be removed or still in use.');
      const bedrock = await readdir(path.join(this.root, 'public-bedrock')).catch((error) => { if (error.code === 'ENOENT') return [] as string[]; throw error; });
      if (bedrock.some((name) => name.endsWith('.json'))) return kept('A Bedrock address on this PC is still to be removed.');
    } catch { return kept('Seed Hosting could not check which playit addresses this PC still has.'); }
    if (!await this.owner.hasSaved()) return kept('No playit agent is saved on this PC.');
    const agentId = await this.owner.retire();
    this.key = undefined;
    await rm(this.pendingFile, { force: true }).catch(() => undefined);
    return { retired: true, agentId, detail: 'This PC’s playit agent was stopped and forgotten here.' };
  }
  /**
   * "Keep this group online": the group's one address, a tunnel on this PC's own approved agent to the loopback player
   * port where this PC forwards players to whoever hosts. No new agent is ever approved for it.
   */
  async enableGroupGateway(groupFingerprint: string, port: number): Promise<PublicStatus> {
    if (!/^[a-f0-9]{64}$/.test(groupFingerprint)) throw new Error('Invalid hosting group');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid player port');
    const server: PublicServer = { id: groupGatewayId(groupFingerprint), playerPort: port, state: 'running' };
    const existing = this.bindings.get(server.id);
    if (existing && existing.port !== port) { ++existing.generation; existing.pending = undefined; await existing.public.close(); this.bindings.delete(server.id); }
    const binding = this.binding(server);
    if (binding.pending) return this.groupGatewayStatus(groupFingerprint);
    const generation = ++binding.generation;
    ++this.reservationRevision;
    binding.error = undefined; binding.attemptAt = Date.now();
    binding.pending = (async () => {
      await binding.public.validateSaved();
      if (this.closed || binding.generation !== generation) return;
      await this.agentKey();
      if (this.closed || binding.generation !== generation) return;
      await binding.public.enable(); await binding.public.settled();
    })().catch(error => { if (binding.generation === generation) binding.error = String((error as Error).message).slice(0, 300); })
      .finally(() => { ++this.reservationRevision; if (binding.generation === generation) binding.pending = undefined; });
    return this.groupGatewayStatus(groupFingerprint);
  }

  groupGatewayStatus(groupFingerprint: string): PublicStatus {
    const id = groupGatewayId(groupFingerprint), binding = this.bindings.get(id);
    if (!binding) return { state: 'off', address: null, detail: 'The group address is off on this PC.', approveUrl: null };
    if (binding.error) return { state: 'error', address: null, detail: binding.error.replace(/[a-fA-F0-9]{32,}/g, '[redacted]'), approveUrl: null };
    const status = binding.public.status();
    if (binding.pending && status.state === 'off') return { ...this.owner.status(), address: null, state: 'starting' };
    return status;
  }

  async disableGroupGateway(groupFingerprint: string): Promise<void> {
    const binding = this.bindings.get(groupGatewayId(groupFingerprint));
    if (binding) { ++binding.generation; binding.pending = undefined; await binding.public.disable(); binding.error = undefined; }
  }

  /**
   * Guided recovery for a failed or deleted "Keep this group online" gateway address:
   * - If this PC's playit agent was deleted on playit.gg, forgets the dead agent and opens a fresh approval.
   * - If the group gateway tunnel was deleted/changed on playit.gg (or failed before getting a tunnel), clears the
   *   dead gateway binding record and provisions a fresh tunnel cleanly.
   * - Otherwise restarts/re-enables the existing gateway tunnel cleanly.
   */
  async recoverGroupGateway(groupFingerprint: string, port: number): Promise<PublicStatus> {
    if (this.closed) throw new Error('Public address manager is closed');
    if (!/^[a-f0-9]{64}$/.test(groupFingerprint)) throw new Error('Invalid hosting group');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid player port');
    const id = groupGatewayId(groupFingerprint);
    const ownerCheck = await this.owner.agentCheck().catch(() => null);
    if (ownerCheck?.state === 'missing') {
      const existing = this.bindings.get(id);
      if (existing) { ++existing.generation; existing.pending = undefined; await existing.public.close(); this.bindings.delete(id); }
      await this.forgetDead(ownerCheck, { state: 'none', agentId: null }, null);
      return this.connectAgent();
    }
    const saved = await this.savedRecord(id);
    if (saved) {
      const verdict = await checkPlayitAddress(this.deps.api, saved.key, saved).catch(() => null);
      if (verdict?.state === 'missing') {
        if (verdict.what === 'agent') {
          const existing = this.bindings.get(id);
          if (existing) { ++existing.generation; existing.pending = undefined; await existing.public.close(); this.bindings.delete(id); }
          await this.forgetDead({ state: 'missing', agentId: saved.agentId }, { state: 'missing', agentId: saved.agentId }, null);
          return this.connectAgent();
        }
        const existing = this.bindings.get(id);
        if (existing) { ++existing.generation; existing.pending = undefined; await existing.public.close(); this.bindings.delete(id); }
        ++this.reservationRevision;
        await rm(this.recordFile(id), { force: true });
        return this.enableGroupGateway(groupFingerprint, port);
      }
    }
    const existing = this.bindings.get(id);
    if (existing) {
      ++existing.generation;
      existing.pending = undefined;
      existing.error = undefined;
      await existing.public.close().catch(() => undefined);
      this.bindings.delete(id);
    }
    return this.enableGroupGateway(groupFingerprint, port);
  }

  /** Re-poll a keep-online group gateway tunnel (so a tunnel that started pending transitions to online). */
  async refreshGroupGateway(groupFingerprint: string, force = false): Promise<PublicStatus> {
    const id = groupGatewayId(groupFingerprint), binding = this.bindings.get(id);
    if (!binding) return this.groupGatewayStatus(groupFingerprint);
    if (binding.pending) {
      if (!force) return this.groupGatewayStatus(groupFingerprint);
      await binding.pending.catch(() => undefined);
    }
    if (this.bindings.get(id) !== binding || binding.error) return this.groupGatewayStatus(groupFingerprint);
    await binding.public.refresh(force);
    return this.groupGatewayStatus(groupFingerprint);
  }

  /** Remove addresses left behind by servers that no longer exist on this PC (deleted before automatic cleanup
   * existed, or a deletion playit could not confirm). Bindings of servers still in the library are never touched. */
  async releaseOrphans(liveServerIds: Iterable<string>): Promise<Array<{ serverId: string; released: boolean; detail: string }>> {
    if (this.closed) return [];
    const live = new Set(liveServerIds), base = path.join(this.root, 'public-servers');
    const entries = await readdir(base, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    const results: Array<{ serverId: string; released: boolean; detail: string }> = [];
    for (const entry of entries.slice(0, 1000)) {
      if (this.closed) break;
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
      const saved = await readFile(path.join(base, entry.name, 'public-address', 'playit.json'), 'utf8').then(JSON.parse).catch(() => null);
      const serverId = saved?.serverId;
      if (typeof serverId !== 'string' || !/^[\w-]{1,128}$/.test(serverId) || createHash('sha256').update(serverId).digest('hex') !== entry.name || live.has(serverId) || isGroupGatewayId(serverId)) continue;
      try { results.push({ serverId, ...await this.release(serverId) }); }
      catch (error) { results.push({ serverId, released: false, detail: String((error as Error)?.message ?? error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 300) }); }
    }
    // A deleted server's Bedrock tunnel whose deletion playit could not confirm (its Java address may be gone already).
    const bedrockBase = path.join(this.root, 'public-bedrock');
    const bedrockEntries = await readdir(bedrockBase).catch(error => { if (error.code === 'ENOENT') return [] as string[]; throw error; });
    for (const name of bedrockEntries.slice(0, 1000)) {
      if (this.closed) break;
      const match = /^([a-f0-9]{64})\.json$/.exec(name);
      if (!match) continue;
      const saved = await readFile(path.join(bedrockBase, name), 'utf8').then(JSON.parse).catch(() => null);
      const serverId = saved?.serverId;
      if (typeof serverId !== 'string' || !/^[\w-]{1,128}$/.test(serverId) || createHash('sha256').update(serverId).digest('hex') !== match[1] || live.has(serverId) || results.some(entry => entry.serverId === serverId)) continue;
      try { await this.disableBedrock(serverId); results.push({ serverId, released: true, detail: 'The deleted server’s Bedrock address was removed.' }); }
      catch (error) { results.push({ serverId, released: false, detail: String((error as Error)?.message ?? error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 300) }); }
    }
    return results;
  }
  async restore(servers: PublicServer[]): Promise<void> {
    for (const server of servers) {
      if (server.sharedGroupAddress === true) continue;
      const directory = createHash('sha256').update(server.id).digest('hex');
      const saved = await readFile(path.join(this.root, 'public-servers', directory, 'public-address', 'playit.json'), 'utf8').then(JSON.parse).catch(() => null);
      if (saved?.enabled === true) {
        try { await this.enable(server, servers); }
        catch (error) { this.binding(server).error = String((error as Error).message).slice(0, 300); }
      }
    }
  }
  // ---- Bedrock: a second, UDP tunnel per server on the same approved agent. ----
  private readonly bedrock = new Map<string, BedrockStatus>();
  private readonly bedrockPending = new Map<string, Promise<BedrockStatus>>();
  private bedrockFile(serverId: string): string { return path.join(this.root, 'public-bedrock', createHash('sha256').update(serverId).digest('hex') + '.json'); }
  private async agentIdentity(): Promise<{ key: string; agentId: string }> {
    const key = await this.agentKey();
    const cached = this.owner.knownAgentId();
    if (cached && uuid(cached)) return { key, agentId: cached };
    const data = await this.deps.api(key, '/v1/agents/rundata');
    if (!uuid(data?.agent_id)) throw new Error('playit did not return a valid agent');
    return { key, agentId: data.agent_id };
  }
  bedrockStatus(serverId: string): BedrockStatus {
    return { ...(this.bedrock.get(serverId) ?? { state: 'off', address: null, port: null, detail: 'Bedrock players have no public address for this server.' }) };
  }
  /** The app-wide banner for a Bedrock address that could not be set up, read from the CURRENT status (null once it works). */
  bedrockNotice(): string | null {
    for (const status of this.bedrock.values()) if (status.state === 'error') return 'Bedrock players can join on this network, but their public address could not be set up: ' + status.detail;
    return null;
  }
  /** Where each server's Bedrock tunnel should point (Geyser's UDP port), so a failed one can be set up again later. */
  private readonly bedrockTargets = new Map<string, { server: PublicServer; localPort: number; attemptAt: number; awaitingAgent?: boolean }>();
  /**
   * Set failed Bedrock addresses up again: right after a (new) agent is approved (`force`), otherwise at most once per
   * `bedrockRetryMs` while the app looks. Geyser keeps listening on its port, so this needs no server restart.
   */
  private async retryBedrock(force: boolean): Promise<void> {
    if (this.closed) return;
    const wait = this.deps.bedrockRetryMs ?? 60_000, now = Date.now();
    const due = [...this.bedrockTargets.entries()].filter(([id, target]) => {
      const state = this.bedrockStatus(id).state;
      return (state === 'error' || (target.awaitingAgent && state === 'pending')) && (force || now - target.attemptAt >= wait);
    });
    if (!due.length || !await this.owner.hasSaved()) return;
    const servers = await this.deps.servers?.().catch(() => null) ?? null;
    for (const [id, target] of due) {
      if (this.closed || this.bedrockTargets.get(id) !== target) continue;
      const current = servers ? servers.find(entry => entry.id === id) : target.server;
      if (!current || current.sharedGroupAddress === true) continue;
      target.attemptAt = Date.now();
      await this.enableBedrock(current, target.localPort).catch(() => undefined);
    }
  }
  /**
   * The server runs with Bedrock players allowed: point this server's Bedrock tunnel (created once, then reused) at
   * Geyser's UDP port on this PC. Only on a PC whose playit agent is already approved; never opens playit's sign-in.
   */
  async enableBedrock(server: PublicServer, localPort: number): Promise<BedrockStatus> {
    if (this.closed) throw new Error('Public address manager is closed');
    if (server.sharedGroupAddress === true) throw new Error('A group world’s Bedrock address is carried by the hosting group’s own agent.');
    const existing = this.bedrockPending.get(server.id);
    if (existing) return existing;
    const run = (async (): Promise<BedrockStatus> => {
      if (!await this.owner.hasSaved()) return this.bedrockStatus(server.id);
      this.bedrockTargets.set(server.id, { server, localPort, attemptAt: Date.now() });
      this.bedrock.set(server.id, { state: 'creating', address: null, port: null, detail: 'Reserving the Bedrock address…' });
      try {
        const { key, agentId } = await this.agentIdentity();
        const name = `Seed Hosting Bedrock ${server.id}`;
        await mkdir(path.dirname(this.bedrockFile(server.id)), { recursive: true });
        // Remember the reservation before creating it, so deleting the server always finds it again.
        await this.writeBedrockFile(server.id, { version: 1, serverId: server.id, agentId, name });
        const { endpoint } = await ensureBedrockTunnel(this.deps.api, key, { agentId, name, localPort, pollMs: this.deps.pollMs, createVisibleMs: this.deps.createVisibleMs });
        const status: BedrockStatus = endpoint
          ? { state: 'ready', address: endpoint.address, port: endpoint.port, detail: 'Bedrock players join with this address and port.' }
          : { state: 'pending', address: null, port: null, detail: 'playit is assigning the Bedrock address (usually under a minute)…' };
        this.bedrock.set(server.id, status);
        return { ...status };
      } catch (error) {
        const status: BedrockStatus = { state: 'error', address: null, port: null, detail: String((error as Error)?.message ?? error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 300) };
        this.bedrock.set(server.id, status);
        return { ...status };
      }
    })();
    this.bedrockPending.set(server.id, run);
    try { return await run; }
    finally { if (this.bedrockPending.get(server.id) === run) this.bedrockPending.delete(server.id); }
  }
  /** Bedrock was turned off (or the server deleted): delete its Bedrock tunnel. The Java address is untouched. */
  async disableBedrock(serverId: string): Promise<BedrockStatus> {
    const saved = await readFile(this.bedrockFile(serverId), 'utf8').then(JSON.parse).catch(() => null);
    if (saved?.serverId === serverId && uuid(saved.agentId) && typeof saved.name === 'string') {
      if (!await this.owner.hasSaved()) throw new Error('This PC’s playit agent is no longer approved, so the Bedrock tunnel could not be removed. Delete it in your playit account.');
      const key = await this.agentKey();
      await removeBedrockTunnels(this.deps.api, key, { agentId: saved.agentId, name: saved.name, pollMs: this.deps.pollMs });
    }
    await rm(this.bedrockFile(serverId), { force: true });
    this.bedrock.delete(serverId); this.bedrockTargets.delete(serverId);
    return this.bedrockStatus(serverId);
  }
  private async writeBedrockFile(serverId: string, value: unknown): Promise<void> {
    const file = this.bedrockFile(serverId), temporary = `${file}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); } finally { await handle.close(); }
      await rename(temporary, file);
    } finally { await rm(temporary, { force: true }); }
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const binding of this.bindings.values()) { ++binding.generation; await binding.public.close(); }
    await this.owner.close();
  }
}

export interface BedrockStatus { state: 'off' | 'creating' | 'pending' | 'ready' | 'error'; address: string | null; port: number | null; detail: string }
