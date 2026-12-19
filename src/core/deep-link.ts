import { previewInvite } from './invites.js';

export interface GroupJoinLinkPreview {
  code: string;
  relayName: string;
  host: string;
  port: number;
  relayFingerprint: string;
  expiresAt: number;
  expired: boolean;
  alternateHost?: string;
  world: string | null;
  from: string | null;
}

const MAX_LINK_INPUT_LENGTH = 4096;
const WEB_JOIN_ORIGIN = 'https://seedhost.org';
const WEB_JOIN_HOSTS = new Set(['seedhost.org', 'www.seedhost.org']);
const WEB_JOIN_PATHS = new Set(['/join', '/join/', '/join.html']);
const CODE_TOKEN_RE = /^SEEDHOST-[A-Za-z0-9_-]{40,900}$/;
const USERNAME_RE = /^[A-Za-z0-9_]{3,24}$/;
const EMBEDDED_URL_RE = /(?:seedhost:\/\/join[^\s<>"']*|https:\/\/(?:www\.)?seedhost\.org\/join(?:\.html)?\/?[^\s<>"']*)/i;

function cleanWorld(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
  return cleaned || null;
}

function cleanFrom(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/^@+/, '');
  return USERNAME_RE.test(cleaned) ? cleaned : null;
}

function parseParams(fragmentOrQuery: string): URLSearchParams {
  const raw = fragmentOrQuery.replace(/^[?#]+/, '');
  return new URLSearchParams(raw);
}

function buildPreview(code: string, world: string | null, from: string | null): GroupJoinLinkPreview | null {
  const trimmed = code.trim();
  if (!CODE_TOKEN_RE.test(trimmed)) return null;
  try {
    const info = previewInvite(trimmed);
    return {
      code: trimmed,
      relayName: info.relayName,
      host: info.host,
      port: info.port,
      relayFingerprint: info.relayFingerprint,
      expiresAt: info.expiresAt,
      expired: info.expired,
      ...(info.alternateHost ? { alternateHost: info.alternateHost } : {}),
      world,
      from,
    };
  } catch {
    return null;
  }
}

function parseSingleUrl(rawUrl: string): GroupJoinLinkPreview | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const scheme = url.protocol.toLowerCase();
  if (scheme === 'seedhost:') {
    const action = (url.hostname || url.pathname.replace(/^\/+/, '')).toLowerCase();
    if (action !== 'join') return null;
  } else if (scheme === 'https:') {
    if (!WEB_JOIN_HOSTS.has(url.hostname.toLowerCase())) return null;
    if (!WEB_JOIN_PATHS.has(url.pathname.toLowerCase())) return null;
  } else {
    return null;
  }
  const hashParams = parseParams(url.hash);
  const queryParams = url.searchParams;
  const code = hashParams.get('code') || queryParams.get('code') || '';
  if (!code) return null;
  const world = cleanWorld(hashParams.get('world') ?? queryParams.get('world'));
  const from = cleanFrom(hashParams.get('from') ?? queryParams.get('from'));
  return buildPreview(code, world, from);
}

/**
 * Parse a SeedHost group hosting invite link (`seedhost://join?...`, `https://seedhost.org/join?...#code=...`),
 * a shared message containing one, or a bare `SEEDHOST-...` invite code.
 * Never makes network calls and never redeems the invitation.
 */
export function parseGroupJoinLink(raw: string): GroupJoinLinkPreview | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_LINK_INPUT_LENGTH) return null;

  // Bare invite code
  if (CODE_TOKEN_RE.test(trimmed)) {
    return buildPreview(trimmed, null, null);
  }

  // Single URL token (no whitespace) — reject untrusted hosts strictly.
  if (!/\s/.test(trimmed) && /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    return parseSingleUrl(trimmed.replace(/[.,;:!?)\]]+$/, ''));
  }

  // Shared message text containing a trusted SeedHost join URL.
  const match = EMBEDDED_URL_RE.exec(trimmed);
  if (match) {
    const candidate = match[0].replace(/[.,;:!?)\]]+$/, '');
    return parseSingleUrl(candidate);
  }

  return null;
}

/**
 * Build the public web landing URL for a group hosting link.
 * Security invariant: the bearer `SEEDHOST-...` token is placed ONLY in the URL `#fragment`,
 * never in the HTTP query string, so web servers, proxies, and `Referer` headers never see it.
 */
export function buildGroupJoinWebUrl(input: { code?: string | null; world?: string | null; from?: string | null }): string {
  const url = new URL('/join', WEB_JOIN_ORIGIN);
  const world = cleanWorld(input.world);
  const from = cleanFrom(input.from);
  if (world) url.searchParams.set('world', world);
  if (from) url.searchParams.set('from', from);
  const code = typeof input.code === 'string' ? input.code.trim() : '';
  if (code) {
    // Keep spaces as %20 in query so share messages match standard URL encoding cleanly.
    const base = url.toString().replace(/\+/g, '%20');
    return `${base}#code=${encodeURIComponent(code)}`;
  }
  return url.toString().replace(/\+/g, '%20');
}

/** Build the native `seedhost://join?...` protocol deep link used by the `/join` landing page. */
export function buildGroupDeepLinkUrl(input: { code: string; world?: string | null; from?: string | null }): string {
  const params = new URLSearchParams();
  params.set('code', input.code.trim());
  const world = cleanWorld(input.world);
  const from = cleanFrom(input.from);
  if (world) params.set('world', world);
  if (from) params.set('from', from);
  return `seedhost://join?${params.toString().replace(/\+/g, '%20')}`;
}

/** Extract a `seedhost://` protocol URL from Electron/OS argv (cold launch or `second-instance`). */
export function extractProtocolUrlFromArgv(argv: readonly string[]): string | null {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv) {
    if (typeof arg !== 'string') continue;
    const trimmed = arg.trim();
    if (/^seedhost:\/\//i.test(trimmed)) return trimmed;
    if (/^--deep-link=seedhost:\/\//i.test(trimmed)) return trimmed.slice('--deep-link='.length);
  }
  return null;
}
