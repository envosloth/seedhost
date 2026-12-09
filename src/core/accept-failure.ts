import { PeerTransportError } from './peer-transport.js';
import { GROUP_MIN_LABEL, compareAppVersions, validAppVersion } from './app-version.js';

/** Why accepting a hosting invitation failed, in words a Minecraft player understands, plus details for the owner. */
export type AcceptFailureKind = 'owner-offline' | 'unreachable' | 'directory-unsupported' | 'version-mismatch' | 'expired' | 'replaced' | 'used'
  | 'other-device' | 'withdrawn' | 'closed' | 'group-full' | 'group-limit' | 'busy' | 'server-running' | 'signed-out' | 'unverified' | 'unknown';
export interface AcceptFailure { kind: AcceptFailureKind; message: string; details: string }
export interface AcceptContext {
  /** The friend who sent the invitation (account username), when known. */
  from?: string;
  /** The group's name from the invitation, when known. */
  group?: string;
  /** The sender's Seed Hosting version: a string, null when the directory knows it is too old to report one, undefined when unknown. */
  fromVersion?: string | null;
  appVersion?: string;
  platform?: string;
  endpoint?: { host: string; port: number; alternateHost?: string };
  now?: number;
}

/** Every message in the error and its causes, outermost first (bounded). */
function chain(error: unknown): string[] {
  const out: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current && depth < 6; depth++) {
    const message = current instanceof Error ? current.message : String(current);
    if (message && !out.includes(message)) out.push(message);
    current = current instanceof Error ? (current as Error & { cause?: unknown }).cause : undefined;
  }
  return out;
}

function classify(text: string, code: unknown): AcceptFailureKind {
  if (/Unsupported relay request|both ends must run the same/i.test(text)) return 'version-mismatch';
  if (/Only the intended friend/i.test(text)) return 'other-device';
  if (/Invite has been revoked: group disbanded|has since closed|refused this invitation/i.test(text)) return 'closed';
  if (/Invite has been revoked/i.test(text)) return 'withdrawn';
  if (/Invite has expired/i.test(text)) return 'expired';
  if (/Invite already used or not valid|Invitation not found/i.test(text)) return 'replaced';
  if (/could not be verified|could not be saved|could not be confirmed/i.test(text)) return 'unverified';
  if (/Invite already used/i.test(text)) return 'used';
  if (/friend limit reached/i.test(text)) return 'group-full';
  if (/maximum of \d+ hosting groups/i.test(text)) return 'group-limit';
  if (/operation is already in progress/i.test(text)) return 'busy';
  if (/Stop the server before/i.test(text)) return 'server-running';
  if (/^Sign in first$|Sign in again/im.test(text)) return 'signed-out';
  if (/cannot relay group connections yet/i.test(text)) return 'directory-unsupported';
  if (/host PC is offline|host PC did not answer|disconnected before the host answered/i.test(text)) return 'owner-offline';
  if (code === 'PEER_AUTHORIZATION_DENIED') return 'closed';
  if (/Couldn’t reach the other PC|Could not complete invitation acceptance|handshake timed out|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|ECONNRESET|disconnected/i.test(text)) return 'unreachable';
  return 'unknown';
}

function codeOf(error: unknown): unknown {
  let current: unknown = error;
  for (let depth = 0; current && depth < 6; depth++) {
    if (current instanceof PeerTransportError || (current as { code?: unknown })?.code === 'PEER_AUTHORIZATION_DENIED') return (current as { code?: unknown }).code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

export function explainAcceptFailure(error: unknown, ctx: AcceptContext = {}): AcceptFailure {
  const messages = chain(error), technical = messages.join(' → ').slice(0, 2000);
  const kind = classify(messages.join('\n'), codeOf(error));
  const them = ctx.from ? '@' + ctx.from : 'your friend', their = ctx.from ? `@${ctx.from}’s` : 'your friend’s';
  const again = 'then press Accept again.';
  const ownerOld = ctx.fromVersion === null || (typeof ctx.fromVersion === 'string' && validAppVersion(ctx.fromVersion) && validAppVersion(ctx.appVersion) && compareAppVersions(ctx.fromVersion, ctx.appVersion) < 0);
  const ownerVersionHint = ctx.fromVersion === null ? ` ${their} Seed Hosting is older than ${GROUP_MIN_LABEL}, so ask them to update it too.` : '';
  let message: string;
  switch (kind) {
    case 'owner-offline': message = `The group’s always-on PC isn’t reachable from the internet right now. Ask ${them} to open Seed Hosting on the PC that runs the group and keep it online, ${again}${ownerVersionHint}`; break;
    case 'unreachable': message = `Seed Hosting couldn’t connect to ${them}’s group from your network. Check your internet connection and ask ${them} to keep Seed Hosting open on the group’s always-on PC, ${again}${ownerVersionHint}`; break;
    case 'directory-unsupported': message = `The SeedHost directory can’t connect PCs on different networks yet, so this invitation only works on ${their} home network or VPN. Ask ${them} to update Seed Hosting, ${again}`; break;
    case 'version-mismatch': message = (ownerOld ? `${their.charAt(0).toUpperCase() + their.slice(1)} Seed Hosting is older than yours — both need ${GROUP_MIN_LABEL} or newer.` : `Your Seed Hosting and ${their} are different versions that can’t work together — both need ${GROUP_MIN_LABEL} or newer.`)
      + ` Update whichever is older (Settings → App → Updates), ${again}`; break;
    case 'expired': message = `This invitation expired. Ask ${them} to send a new one.`; break;
    case 'replaced': message = `This invitation was replaced by a newer one or already used. Accept the newest invitation from ${them}, or ask them to send a new one.`; break;
    case 'used': message = `This invitation was already used on another PC. Ask ${them} to send a new one to this PC.`; break;
    case 'other-device': message = `This invitation was sent to another PC signed in to your account. Accept it on that PC, or ask ${them} to invite you again from this PC.`; break;
    case 'withdrawn': message = `${them.charAt(0).toUpperCase() + them.slice(1)} withdrew this invitation. Ask them to send a new one if you still want to join.`; break;
    case 'closed': message = messages.find(m => /has since closed|refused this invitation/.test(m)) ?? `${them.charAt(0).toUpperCase() + them.slice(1)} closed this group, so the invitation no longer works. Ask them to send a new one.`; break;
    case 'group-full': message = `${their.charAt(0).toUpperCase() + their.slice(1)} group is full. Ask them to remove a PC they no longer use, ${again}`; break;
    case 'group-limit': message = messages.find(m => /maximum of \d+ hosting groups/i.test(m))!; break;
    case 'busy': message = `Seed Hosting is busy with another task right now. Wait for it to finish, ${again}`; break;
    case 'server-running': message = `Stop the server that’s running on this PC, ${again}`; break;
    case 'signed-out': message = 'Sign in to your account again, then accept the invitation.'; break;
    case 'unverified': message = messages.find(m => /could not be (verified|saved|confirmed)/i.test(m))!; break;
    default: message = `Seed Hosting couldn’t join ${them}’s group. Press Copy details and send them to ${them} so they can see what went wrong.`;
  }
  const route = ctx.endpoint ? `${ctx.endpoint.host}:${ctx.endpoint.port}${ctx.endpoint.alternateHost ? ` (also ${ctx.endpoint.alternateHost})` : ''}` : 'unknown';
  const theirVersion = ctx.fromVersion === undefined ? 'unknown' : ctx.fromVersion === null ? `older than ${GROUP_MIN_LABEL}` : ctx.fromVersion;
  const details = [
    'Seed Hosting: accepting a hosting invitation failed',
    `What happened: ${message}`,
    `Reason code: ${kind}`,
    `Invitation: from ${ctx.from ? '@' + ctx.from : 'unknown'} for “${ctx.group ?? 'unknown group'}”`,
    `Group connection: ${route}`,
    `This PC: Seed Hosting ${ctx.appVersion ?? 'unknown'}${ctx.platform ? ` on ${ctx.platform}` : ''}`,
    `${ctx.from ? '@' + ctx.from : 'Sender'}’s Seed Hosting: ${theirVersion}`,
    `Time: ${new Date(ctx.now ?? Date.now()).toISOString()}`,
    `Technical details: ${technical}`,
  ].join('\n');
  return { kind, message, details };
}

/** An Error carrying the structured failure: the desktop app hands `acceptFailure` to the screen as data. */
export function acceptFailureError(error: unknown, ctx: AcceptContext): Error & { acceptFailure: AcceptFailure } {
  if ((error as { acceptFailure?: AcceptFailure })?.acceptFailure) return error as Error & { acceptFailure: AcceptFailure };
  const failure = explainAcceptFailure(error, ctx);
  return Object.assign(new Error(failure.message, { cause: error }), { acceptFailure: failure });
}
