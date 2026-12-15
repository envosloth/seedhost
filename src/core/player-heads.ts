import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isMinecraftPlayerName } from './player-admin.js';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_HEAD_BYTES = 64 * 1024;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 3500;
const UUID_PATTERN = /^[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}$/;

export interface PlayerHeadResult {
  dataUrl: string | null;
  source: 'cache' | 'remote' | 'offline-mode' | 'fallback';
}

export interface PlayerHeadRequest {
  name: string;
  uuid?: string | null;
  onlineMode?: boolean;
}

interface HeadBodyReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(reason?: unknown): Promise<void>;
}

interface HeadFetchResponse {
  ok: boolean;
  body?: { getReader(): HeadBodyReader } | null;
}

export interface PlayerHeadCacheOptions {
  fetchImpl?: (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<HeadFetchResponse>;
  ttlMs?: number;
}

function isPng(buf: Buffer): boolean {
  return buf.length >= 24 && buf.length <= MAX_HEAD_BYTES && buf.subarray(0, 8).equals(PNG_MAGIC);
}

async function readBoundedBody(body: { getReader(): HeadBodyReader }, onLimit: () => void): Promise<Buffer | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > MAX_HEAD_BYTES) {
        onLimit();
        return null;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, total);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function cleanUuid(uuid: unknown): string | null {
  if (typeof uuid !== 'string') return null;
  const trimmed = uuid.trim();
  if (!UUID_PATTERN.test(trimmed)) return null;
  return trimmed.replace(/-/g, '').toLowerCase();
}

export class PlayerHeadCache {
  private readonly cacheDir: string;
  private readonly fetchImpl: NonNullable<PlayerHeadCacheOptions['fetchImpl']>;
  private readonly ttlMs: number;
  private readonly inflight = new Map<string, Promise<PlayerHeadResult>>();

  constructor(cacheDir: string, options: PlayerHeadCacheOptions = {}) {
    this.cacheDir = path.resolve(cacheDir);
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  }

  async getHead(request: PlayerHeadRequest): Promise<PlayerHeadResult> {
    if (request.onlineMode === false) return { dataUrl: null, source: 'offline-mode' };
    if (!isMinecraftPlayerName(request.name)) return { dataUrl: null, source: 'fallback' };
    const uuid = cleanUuid(request.uuid);
    const lookup = uuid ?? request.name;
    const key = uuid ?? `name-${request.name.toLowerCase()}`;
    const filePath = path.join(this.cacheDir, `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.png`);

    const cached = await this.readCached(filePath);
    if (cached && cached.fresh) return { dataUrl: cached.dataUrl, source: 'cache' };

    const running = this.inflight.get(key);
    if (running) return running;

    const pending = this.fetchAndCache(lookup, filePath, cached?.dataUrl ?? null)
      .finally(() => { this.inflight.delete(key); });
    this.inflight.set(key, pending);
    return pending;
  }

  private async readCached(filePath: string): Promise<{ dataUrl: string; fresh: boolean } | null> {
    let st;
    try { st = await lstat(filePath); } catch { return null; }
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_HEAD_BYTES) return null;
    let handle;
    try { handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); } catch { return null; }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_HEAD_BYTES) return null;
      const buf = Buffer.alloc(info.size);
      let off = 0;
      while (off < info.size) {
        const { bytesRead } = await handle.read(buf, off, info.size - off, off);
        if (!bytesRead) break;
        off += bytesRead;
      }
      const slice = buf.subarray(0, off);
      if (!isPng(slice)) return null;
      const fresh = this.ttlMs > 0 && Date.now() - info.mtimeMs < this.ttlMs;
      return { dataUrl: `data:image/png;base64,${slice.toString('base64')}`, fresh };
    } catch {
      return null;
    } finally {
      await handle.close();
    }
  }

  private async fetchAndCache(lookup: string, filePath: string, staleDataUrl: string | null): Promise<PlayerHeadResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    timer.unref?.();
    try {
      const url = `https://mc-heads.net/avatar/${encodeURIComponent(lookup)}/32`;
      const response = await this.fetchImpl(url, {
        signal: controller.signal,
        headers: { Accept: 'image/png', 'User-Agent': 'SeedHost' },
      });
      if (!response.ok) return staleDataUrl ? { dataUrl: staleDataUrl, source: 'cache' } : { dataUrl: null, source: 'fallback' };
      const buf = response.body ? await readBoundedBody(response.body, () => controller.abort()) : null;
      if (!buf || !isPng(buf)) return staleDataUrl ? { dataUrl: staleDataUrl, source: 'cache' } : { dataUrl: null, source: 'fallback' };
      await this.writeAtomic(filePath, buf).catch(() => undefined);
      return { dataUrl: `data:image/png;base64,${buf.toString('base64')}`, source: 'remote' };
    } catch {
      return staleDataUrl ? { dataUrl: staleDataUrl, source: 'cache' } : { dataUrl: null, source: 'fallback' };
    } finally {
      clearTimeout(timer);
    }
  }

  private async writeAtomic(filePath: string, buf: Buffer): Promise<void> {
    await mkdir(this.cacheDir, { recursive: true });
    const dirInfo = await stat(this.cacheDir);
    if (!dirInfo.isDirectory()) return;
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(tmp, buf, { flag: 'wx' });
      await rename(tmp, filePath);
    } catch {
      await unlink(tmp).catch(() => undefined);
    }
  }
}
