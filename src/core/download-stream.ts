import { createHash } from 'node:crypto';
import { open, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

export const RETRYABLE_HTTP_STATUS = new Set([408, 429, 500, 502, 503, 504]);

/** Compute a bounded retry delay honoring HTTP Retry-After or Modrinth X-Ratelimit-Reset headers. */
export function retryDelayMs(attempt: number, headers?: Headers, maxDelayMs = 10_000): number {
  const retryAfter = headers?.get('retry-after')?.trim();
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(maxDelayMs, Math.max(100, Math.round(seconds * 1000)));
    const at = Date.parse(retryAfter);
    if (Number.isFinite(at)) return Math.min(maxDelayMs, Math.max(100, at - Date.now()));
  }
  const rlReset = headers?.get('x-ratelimit-reset')?.trim();
  if (rlReset) {
    const seconds = Number(rlReset);
    if (Number.isFinite(seconds) && seconds > 0 && seconds <= 60) return Math.min(maxDelayMs, Math.max(100, Math.round(seconds * 1000)));
  }
  const base = Math.min(maxDelayMs, 300 * (2 ** attempt));
  return Math.round(base * (0.75 + Math.random() * 0.5));
}

export function isAbortOrCancel(error: unknown, externalSignal?: AbortSignal): boolean {
  if (externalSignal?.aborted) return true;
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

export interface StallWatch {
  signal: AbortSignal;
  progressed: () => void;
  wasStalled: () => boolean;
  dispose: () => void;
}

/**
 * Abort an operation only when no response or data arrives for `stallMs`, instead of killing
 * healthy slow downloads with a fixed total wall-clock timeout.
 */
export function createStallWatch(stallMs: number, externalSignal?: AbortSignal): StallWatch {
  const controller = new AbortController();
  let stalled = false;
  let timer: NodeJS.Timeout | undefined;
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(externalSignal.reason);
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const progressed = () => {
    clearTimeout(timer);
    if (controller.signal.aborted) return;
    timer = setTimeout(() => {
      stalled = true;
      controller.abort(new Error(`Download stalled for ${Math.round(stallMs / 1000)}s`));
    }, stallMs);
    timer.unref?.();
  };
  progressed();
  return {
    signal: controller.signal,
    progressed,
    wasStalled: () => stalled,
    dispose: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export interface StreamDownloadOptions {
  /** Max allowed bytes before aborting. */
  maxBytes: number;
  /** Idle stall window per chunk / header (default 30_000 ms). */
  stallMs?: number;
  /** Number of retries on transient 429/5xx/network errors (default 2 -> 3 total attempts). */
  retries?: number;
  /** Optional external abort signal. */
  signal?: AbortSignal;
  /** Request headers. */
  headers?: Record<string, string>;
  /** Custom fetch function (defaults to global fetch). */
  fetchFn?: typeof fetch;
  /** Redirect mode (default 'manual'). */
  redirect?: RequestRedirect;
  /** Validate every initial and redirect URL before fetching. */
  validateUrl?: (url: URL, hop: number) => void;
  /** Max redirect hops (default 5). */
  maxRedirects?: number;
  /** Optional hash algorithms to compute incrementally while streaming. */
  hashAlgorithms?: ReadonlyArray<'sha1' | 'sha256' | 'sha512' | 'md5'>;
  /** File mode for destination (default 0o644). */
  mode?: number;
  /** Whether to fsync the written file before closing (default false). */
  sync?: boolean;
  /** Optional progress callback. */
  onProgress?: (received: number) => void;
  /** Optional exact declared size check (rejects early if Content-Length disagrees). */
  expectedSize?: number;
}

export interface StreamDownloadResult {
  bytes: number;
  hashes: Record<string, string>;
  finalUrl: URL;
}

/**
 * Stream a remote artifact directly to a new exclusive file (`wx`) with per-hop URL validation,
 * per-chunk idle stall detection, incremental cryptographic hashing, short-write handling,
 * and bounded retries on transient 429/5xx/network failures.
 */
export async function streamDownloadToFile(
  rawUrl: string | URL,
  destination: string,
  options: StreamDownloadOptions,
): Promise<StreamDownloadResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const stallMs = options.stallMs ?? 30_000;
  const retries = options.retries ?? 2;
  const maxRedirects = options.maxRedirects ?? 5;
  const initialUrl = rawUrl instanceof URL ? rawUrl : new URL(rawUrl);

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (options.signal?.aborted) throw options.signal.reason ?? new Error('Download cancelled');
    const watch = createStallWatch(stallMs, options.signal);
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let retryWaitMs: number | null = null;
    try {
      let current = new URL(initialUrl.href);
      options.validateUrl?.(current, 0);
      let response: Response | null = null;
      for (let hop = 0; hop <= maxRedirects; hop++) {
        const candidate = await fetchFn(current.href, {
          redirect: options.redirect ?? 'manual',
          signal: watch.signal,
          headers: options.headers,
        });
        watch.progressed();
        if ((options.redirect ?? 'manual') === 'manual' && candidate.status >= 300 && candidate.status < 400) {
          const location = candidate.headers.get('location');
          await candidate.body?.cancel().catch(() => undefined);
          if (!location) throw new Error('Download redirect is missing its destination');
          if (hop >= maxRedirects) throw new Error('Download redirected too many times');
          current = new URL(location, current);
          options.validateUrl?.(current, hop + 1);
          continue;
        }
        response = candidate;
        break;
      }
      if (!response) throw new Error('Download redirected too many times');
      if (!response.ok || !response.body) {
        const status = response.status;
        const headers = response.headers;
        await response.body?.cancel().catch(() => undefined);
        const err = Object.assign(new Error(`HTTP ${status}`), { status });
        if (attempt < retries && RETRYABLE_HTTP_STATUS.has(status)) {
          retryWaitMs = retryDelayMs(attempt, headers);
          lastError = err;
          continue;
        }
        throw err;
      }
      const declared = Number(response.headers.get('content-length') ?? '0');
      if (Number.isFinite(declared) && declared > options.maxBytes) {
        await response.body.cancel().catch(() => undefined);
        throw new Error('Download exceeded allowed size');
      }
      if (options.expectedSize !== undefined && Number.isFinite(declared) && declared > 0 && declared !== options.expectedSize) {
        await response.body.cancel().catch(() => undefined);
        throw new Error('Download size does not match expected metadata');
      }

      handle = await open(destination, 'wx', options.mode ?? 0o644);
      const hashers = (options.hashAlgorithms ?? []).map((alg) => [alg, createHash(alg)] as const);
      reader = response.body.getReader();
      let bytes = 0;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        watch.progressed();
        const buf = chunk.value;
        bytes += buf.byteLength;
        if (bytes > options.maxBytes || (options.expectedSize !== undefined && bytes > options.expectedSize)) {
          throw new Error('Download exceeded allowed size');
        }
        for (const [, h] of hashers) h.update(buf);
        let written = 0;
        while (written < buf.byteLength) {
          const { bytesWritten } = await handle.write(buf, written, buf.byteLength - written);
          if (!bytesWritten) throw new Error('Write made no progress');
          written += bytesWritten;
        }
        options.onProgress?.(bytes);
      }
      if (options.expectedSize !== undefined && bytes !== options.expectedSize) {
        throw new Error('Download size does not match expected metadata');
      }
      if (options.sync) await handle.sync();
      await handle.close();
      handle = undefined;
      const hashes: Record<string, string> = {};
      for (const [alg, h] of hashers) hashes[alg] = h.digest('hex');
      return { bytes, hashes, finalUrl: current };
    } catch (error) {
      if (reader) await reader.cancel().catch(() => undefined);
      if (handle) {
        await handle.close().catch(() => undefined);
        await rm(destination, { force: true }).catch(() => undefined);
      }
      if (options.signal?.aborted) throw options.signal.reason ?? error;
      const err = watch.wasStalled() ? new Error(`Download stalled for ${Math.round(stallMs / 1000)}s`) : error;
      const status = (error as { status?: number })?.status;
      const retryable = watch.wasStalled()
        || (typeof status === 'number' ? RETRYABLE_HTTP_STATUS.has(status) : error instanceof TypeError || /ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR|fetch failed|socket/i.test(String(error)));
      if (attempt < retries && retryable) {
        lastError = err;
        retryWaitMs = retryDelayMs(attempt);
      } else {
        throw err;
      }
    } finally {
      watch.dispose();
    }
    if (retryWaitMs !== null) {
      await delay(retryWaitMs, undefined, { signal: options.signal }).catch(() => {
        throw options.signal?.reason ?? new Error('Download cancelled');
      });
    }
  }
  throw lastError ?? new Error('Download failed');
}

/**
 * Fetch a small JSON/text response with bounded retries on transient 429/5xx/network errors
 * and a per-attempt timeout.
 */
export async function fetchWithRetry(
  url: string | URL,
  init: RequestInit & { timeoutMs?: number; retries?: number; fetchFn?: typeof fetch } = {},
): Promise<Response> {
  const { timeoutMs = 20_000, retries = 2, fetchFn = fetch, signal, ...rest } = init;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) throw signal.reason ?? new Error('Request cancelled');
    const attemptSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
    let waitMs: number | null = null;
    try {
      const response = await fetchFn(url, { ...rest, signal: attemptSignal });
      if (attempt < retries && RETRYABLE_HTTP_STATUS.has(response.status)) {
        const headers = response.headers;
        await response.body?.cancel().catch(() => undefined);
        waitMs = retryDelayMs(attempt, headers);
        lastError = new Error(`HTTP ${response.status}`);
      } else {
        return response;
      }
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      if (attempt < retries) {
        lastError = error;
        waitMs = retryDelayMs(attempt);
      } else {
        throw error;
      }
    }
    if (waitMs !== null) {
      await delay(waitMs, undefined, { signal: signal ?? undefined }).catch(() => {
        throw signal?.reason ?? new Error('Request cancelled');
      });
    }
  }
  throw lastError ?? new Error('Request failed');
}
