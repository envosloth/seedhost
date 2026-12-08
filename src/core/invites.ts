import { createHash, timingSafeEqual } from 'node:crypto';
import { isValidEndpointHost } from './endpoints.js';

export interface Invite {
  relayFingerprint: string;
  host: string;
  port: number;
  token: Buffer;
  /** Unix seconds in the pasteable code; relay records and API replies use milliseconds. */
  expiresAt: number;
  relayName: string;
  /** Optional second route to the SAME pinned relay (e.g. LAN when the primary is Tailscale). Version-2 codes only. */
  alternateHost?: string;
}
export interface CreatedInvite { code: string; expiresAt: number }
/** Lifetime of every username invitation a group relay issues (`invite-for`). The code carries only its expiry, so
 *  an inbox shows when one was sent as expiry minus this lifetime. */
export const USERNAME_INVITE_HOURS = 24;
const PREFIX = 'SEEDHOST-';
const CHECKSUM_BYTES = 6;
const HEADER_BYTES = 57;
/** Version 2 appends one length byte and the alternate route after the relay name. */
const HEADER_BYTES_V2 = 58;

function validate(invite: Invite): void {
  if (!/^[a-f0-9]{64}$/.test(invite.relayFingerprint)) throw new Error('Invalid relay fingerprint');
  if (!isValidEndpointHost(invite.host) || invite.host === '0.0.0.0') throw new Error('Invite needs a reachable relay address');
  if (!Number.isInteger(invite.port) || invite.port < 1 || invite.port > 65535) throw new Error('Invalid invite port');
  if (!Buffer.isBuffer(invite.token) || invite.token.length !== 16) throw new Error('Invalid invite token');
  if (!Number.isInteger(invite.expiresAt) || invite.expiresAt < 0 || invite.expiresAt > 0xffffffff) throw new Error('Invalid invite expiry');
  if (typeof invite.relayName !== 'string' || !invite.relayName.trim() || Buffer.byteLength(invite.relayName) > 100 || /\p{Cc}/u.test(invite.relayName)) throw new Error('Invalid relay name');
  if (invite.alternateHost !== undefined && (!isValidEndpointHost(invite.alternateHost) || invite.alternateHost === '0.0.0.0' || invite.alternateHost === invite.host)) throw new Error('Invalid alternate relay address');
}
/** Every route the code names, primary first. The relay pin, not the address, authenticates each one. */
export function inviteRoutes(invite: Invite): string[] { return invite.alternateHost ? [invite.host, invite.alternateHost] : [invite.host]; }
const checksum = (data: Buffer): Buffer => createHash('sha256').update(data).digest().subarray(0, CHECKSUM_BYTES);

/** Compact versioned binary envelope. Checksum detects copy damage, not authenticity: TLS pins authenticate. */
export function encodeInvite(invite: Invite): string {
  validate(invite);
  const host = Buffer.from(invite.host), name = Buffer.from(invite.relayName);
  const alternate = invite.alternateHost === undefined ? null : Buffer.from(invite.alternateHost);
  const header = alternate ? HEADER_BYTES_V2 : HEADER_BYTES;
  const body = Buffer.alloc(header + host.length + name.length + (alternate?.length ?? 0));
  body[0] = alternate ? 2 : 1;
  Buffer.from(invite.relayFingerprint, 'hex').copy(body, 1);
  invite.token.copy(body, 33);
  body.writeUInt32BE(invite.expiresAt, 49);
  body.writeUInt16BE(invite.port, 53);
  body[55] = host.length; body[56] = name.length;
  if (alternate) body[57] = alternate.length;
  host.copy(body, header); name.copy(body, header + host.length);
  if (alternate) alternate.copy(body, header + host.length + name.length);
  return PREFIX + Buffer.concat([body, checksum(body)]).toString('base64url');
}

export function decodeInvite(code: string): Invite {
  if (typeof code !== 'string' || !code.trim().startsWith(PREFIX)) throw new Error('Not a SeedHost invite');
  const payload = code.trim().slice(PREFIX.length);
  const damaged = () => new Error('SeedHost invite is damaged or incomplete');
  if (!/^[A-Za-z0-9_-]+$/.test(payload) || payload.length > 900) throw damaged();
  const data = Buffer.from(payload, 'base64url');
  if (data.toString('base64url') !== payload || data.length < HEADER_BYTES + CHECKSUM_BYTES) throw damaged();
  const body = data.subarray(0, -CHECKSUM_BYTES);
  if (!timingSafeEqual(checksum(body), data.subarray(-CHECKSUM_BYTES)) || (body[0] !== 1 && body[0] !== 2)) throw damaged();
  const v2 = body[0] === 2, header = v2 ? HEADER_BYTES_V2 : HEADER_BYTES;
  if (body.length < header || body.length !== header + body[55]! + body[56]! + (v2 ? body[57]! : 0) || (v2 && body[57] === 0)) throw damaged();
  let invite: Invite;
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true });
    const nameEnd = header + body[55]! + body[56]!;
    invite = { relayFingerprint: body.subarray(1, 33).toString('hex'), token: Buffer.from(body.subarray(33, 49)),
      expiresAt: body.readUInt32BE(49), port: body.readUInt16BE(53),
      host: utf8.decode(body.subarray(header, header + body[55]!)),
      relayName: utf8.decode(body.subarray(header + body[55]!, nameEnd)),
      ...(v2 ? { alternateHost: utf8.decode(body.subarray(nameEnd)) } : {}) };
    validate(invite);
  } catch { throw damaged(); }
  // Expiry is the RELAY's decision: it owns the clock that issued the code and it is the only side that can
  // redeem it (relay.ts redeemInvite answers "Invite has expired"). A joining PC with a skewed clock must not
  // refuse a valid invitation locally; previewInvite reports the local suspicion instead.
  return invite;
}

/** Local parsing only: does not authenticate/reach the relay or redeem the invitation. Never exposes its token.
 *  `expired` is advisory: true when THIS PC's clock is past the invitation's expiry, which may mean a wrong clock. */
export function previewInvite(code: string): { relayName: string; host: string; port: number; relayFingerprint: string; expiresAt: number; expired: boolean; alternateHost?: string } {
  const invite = decodeInvite(code);
  return { relayName: invite.relayName, host: invite.host, port: invite.port,
    relayFingerprint: invite.relayFingerprint, expiresAt: invite.expiresAt * 1000,
    expired: invite.expiresAt <= Math.floor(Date.now() / 1000),
    ...(invite.alternateHost ? { alternateHost: invite.alternateHost } : {}) };
}
