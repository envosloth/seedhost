import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import type { IdentityVault } from './identity-store.js';
import { removeGroupAddress } from './group-address.js';
import { PlayitApiRefusal } from './playit-network.js';
import { durableWriteJson } from './atomic-fs.js';

/*
 * playit.gg removals that could not finish right away (playit unreachable when a group was closed or its owner
 * deleted the group's world). Each one is saved before it is tried, so it survives a restart, and it is retried until
 * playit confirms the removal or says the item no longer exists. The group's key needed for it is kept only here,
 * encrypted with the app's vault, and is deleted with the job.
 */

const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);

const MAX_PERMANENT_ATTEMPTS = 10;
const MAX_CLEANUP_JOBS = 1000;

interface Job { id: string; kind: 'group-address'; agentId: string; tunnelId: string; encryptedKey: string; since: number; attempts?: number }

export interface PlayitCleanupDeps {
  vault: IdentityVault;
  api: (key: string, route: string, payload?: unknown) => Promise<any>;
  pollMs?: number;
}

export type GroupAddressRemoval = 'removed' | 'pending' | 'unknown' | 'none';

/**
 * What the app says after a world was deleted or a group closed, about playit.gg: only what is left to do or still
 * pending, in plain words; null when everything is gone. `agents` shows the Manage agents on playit.gg button: playit's
 * API can't delete an agent, so an agent nothing uses any more is removed by the user there.
 */
export function playitCleanupNotice(what: string, parts: { tunnel?: 'removed' | 'later'; agentRetired?: boolean; groupAddress?: GroupAddressRemoval }): { text: string; agents: boolean } | null {
  const lines: string[] = [];
  let agents = false;
  if (parts.tunnel === 'later') lines.push('Its playit.gg address is removed once playit can be reached.');
  if (parts.agentRetired) { lines.push('This PC’s playit agent is no longer used: remove it on playit.gg.'); agents = true; }
  const group = /^The group\b/.test(what) ? 'Its' : 'The group’s';
  if (parts.groupAddress === 'removed') { lines.push(`${group} playit.gg address was removed; remove the group’s agent on playit.gg.`); agents = true; }
  if (parts.groupAddress === 'pending') { lines.push(`${group} playit.gg address is removed once playit can be reached; remove the group’s agent on playit.gg.`); agents = true; }
  if (parts.groupAddress === 'unknown') { lines.push(`${group} playit.gg address couldn’t be removed: remove the group’s agent on playit.gg.`); agents = true; }
  return lines.length ? { text: [what, ...lines].join(' '), agents } : null;
}

export class PlayitCleanupJobs {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly root: string, private readonly deps: PlayitCleanupDeps) {}

  private get file(): string { return path.join(this.root, 'playit-cleanup.json'); }

  /** Saved jobs; a damaged entry is skipped (never guessed at). */
  private async read(): Promise<Job[]> {
    let value: any;
    try { value = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw new Error('The saved playit clean-up list cannot be read.'); }
    if (value?.version !== 1 || !Array.isArray(value.jobs)) throw new Error('The saved playit clean-up list cannot be read.');
    return value.jobs.slice(0, 10_000).filter((job: any): job is Job => job?.kind === 'group-address' && typeof job.id === 'string' && uuid(job.agentId) &&
      uuid(job.tunnelId) && typeof job.encryptedKey === 'string' && job.encryptedKey.length > 0 && job.encryptedKey.length <= 8192 && Number.isSafeInteger(job.since) &&
      (job.attempts === undefined || (Number.isSafeInteger(job.attempts) && job.attempts >= 0)));
  }

  private async write(jobs: Job[]): Promise<void> {
    if (!jobs.length) { await rm(this.file, { force: true }); return; }
    await durableWriteJson(this.file, { version: 1, jobs }, { ensureDir: true, mode: 0o600 });
  }

  /** One change to the saved list at a time. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => undefined).then(work);
    this.queue = next;
    return next;
  }

  async pending(): Promise<number> { return (await this.read()).length; }

  /** Save the removal of a group's address (its Java and Bedrock tunnels) for retrying; returns its id. */
  add(target: { agentId: string; tunnelId: string }, key: string): Promise<string> {
    if (!uuid(target.agentId) || !uuid(target.tunnelId) || typeof key !== 'string' || !/^[a-fA-F0-9]{32,256}$/.test(key)) throw new Error('Invalid group public address');
    return this.serial(async () => {
      const jobs = await this.read();
      const existing = jobs.find((job) => job.tunnelId === target.tunnelId && job.agentId === target.agentId);
      if (existing) return existing.id;
      if (jobs.length >= MAX_CLEANUP_JOBS) throw new Error('Too many pending playit clean-up jobs.');
      const job: Job = { id: randomUUID(), kind: 'group-address', agentId: target.agentId, tunnelId: target.tunnelId,
        encryptedKey: this.deps.vault.encrypt(key).toString('base64'), since: Date.now() };
      await this.write([...jobs, job]);
      return job.id;
    });
  }

  /** Try every saved removal (or only `only`). Finished ones (or zombie jobs past 10 permanent failures) are dropped; the rest wait for the next try. */
  run(only?: string): Promise<{ removed: number; waiting: number }> {
    return this.serial(async () => {
      const jobs = await this.read();
      let removed = 0;
      const left: Job[] = [];
      for (const job of jobs) {
        if (only !== undefined && job.id !== only) { left.push(job); continue; }
        let key: string;
        try {
          key = this.deps.vault.decrypt(Buffer.from(job.encryptedKey, 'base64'));
        } catch {
          const attempts = (job.attempts ?? 0) + 1;
          if (attempts < MAX_PERMANENT_ATTEMPTS) left.push({ ...job, attempts });
          continue;
        }
        try {
          await removeGroupAddress(this.deps.api, key, job, this.deps.pollMs);
          removed++;
        } catch (error) {
          const permanent = error instanceof PlayitApiRefusal
            || /Invalid group public address/i.test(String((error as Error)?.message ?? error));
          if (permanent) {
            const attempts = (job.attempts ?? 0) + 1;
            if (attempts < MAX_PERMANENT_ATTEMPTS) left.push({ ...job, attempts });
          } else {
            left.push(job);
          }
        }
      }
      await this.write(left);
      return { removed, waiting: left.length };
    });
  }
}
