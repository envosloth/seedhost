// The one notification system, main-process side. Every event has a level: important ones (the user's own list:
// friend requests and group invitations, requests that need them, their server crashing / failing to start / a backup
// failing, someone starting or stopping their group's world) get a Windows notification with its sound while the
// window is out of sight, or the in-app sound while it is in view; quiet ones only go to the bell list in the window.
// One event is announced once, whichever code path or PC reports it, and that is remembered across restarts.
// Electron-free: main.ts passes in the notification, window and file calls.
import { execFile } from 'node:child_process';

import { NOTIFY_KINDS, notifyLevel, type NotifyDestination, type NotifyLevel } from '../../src/core/notify-kinds.js';
export { NOTIFY_KINDS, notifyLevel, type NotifyDestination, type NotifyLevel };

export interface NotifyEvent { key: string; kind: string; title: string; body: string; destination: NotifyDestination; serverId?: string | null; fingerprint?: string | null }
export interface NotifySettings { windows: boolean; sound: boolean }
export interface NotifyResult { level: NotifyLevel; duplicate: boolean; shown: boolean; sound: boolean }
export interface NotifyCenterDeps {
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
  /** True when the person can't see the app: hidden in the tray, minimised, or behind another window. */
  windowHidden(): boolean;
  /** Windows Focus Assist / Do Not Disturb is on. */
  doNotDisturb(): Promise<boolean>;
  /** Shows one Windows notification (`silent` mutes its sound); `onClick` runs when it is clicked. */
  notify(message: { title: string; body: string }, options: { silent: boolean }, onClick: () => void): boolean;
  /** Brings the window back at the place the event is about. */
  open(target: { destination: NotifyDestination; serverId?: string; fingerprint?: string }): void;
  /** Plays the in-app notification sound in the window (for events the main process reports itself). */
  playSound(): void;
  now?(): number;
}

/** A repeat of the same key within a day is the same event (several code paths, several PCs, a restart). */
export const DEDUP_MS = 24 * 3600_000;
const SEEN_MAX = 500;
const DEFAULTS: NotifySettings = Object.freeze({ windows: true, sound: true });

export function createNotifyCenter(deps: NotifyCenterDeps) {
  const now = () => (deps.now ? deps.now() : Date.now());
  let settings: NotifySettings = { ...DEFAULTS };
  let seen = new Map<string, number>();
  let writing: Promise<void> = Promise.resolve();
  const persist = () => {
    const text = JSON.stringify({ version: 1, settings, seen: [...seen.entries()] });
    writing = writing.then(() => deps.write(text)).catch(() => { /* Announcing matters more than remembering. */ });
    return writing;
  };
  const prune = () => {
    const cutoff = now() - DEDUP_MS;
    for (const [key, at] of seen) if (at < cutoff) seen.delete(key);
    while (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value as string);
  };
  return {
    async load(): Promise<void> {
      let value: unknown = null;
      try { value = JSON.parse((await deps.read()) ?? 'null'); } catch { value = null; }
      const record = value && typeof value === 'object' ? value as Record<string, unknown> : {};
      const s = record.settings as Record<string, unknown> | undefined;
      settings = { windows: typeof s?.windows === 'boolean' ? s.windows : true, sound: typeof s?.sound === 'boolean' ? s.sound : true };
      seen = new Map();
      if (Array.isArray(record.seen)) for (const entry of record.seen) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && entry[0].length <= 300 && Number.isFinite(entry[1])) seen.set(entry[0], entry[1]);
      }
      prune();
    },
    settings: (): NotifySettings => ({ ...settings }),
    async saveSettings(next: unknown): Promise<NotifySettings> {
      const n = next as Record<string, unknown> | null;
      if (!n || typeof n !== 'object' || typeof n.windows !== 'boolean' || typeof n.sound !== 'boolean') throw new Error('Invalid notification settings');
      settings = { windows: n.windows, sound: n.sound };
      await persist();
      return { ...settings };
    },
    async post(event: NotifyEvent, options: { push?: boolean } = {}): Promise<NotifyResult> {
      const level = notifyLevel(event.kind);
      if (level === 'quiet') return { level, duplicate: false, shown: false, sound: false };
      // Claimed before any await, so reports arriving together are still one event.
      prune();
      const at = seen.get(event.key);
      if (at !== undefined && now() - at < DEDUP_MS) return { level, duplicate: true, shown: false, sound: false };
      seen.delete(event.key); seen.set(event.key, now());
      void persist();
      let shown = false;
      if (settings.windows && deps.windowHidden()) {
        const target = { destination: event.destination, ...(event.serverId ? { serverId: event.serverId } : {}), ...(event.fingerprint ? { fingerprint: event.fingerprint } : {}) };
        // Windows plays the notification's own sound and holds it quietly under Focus Assist.
        try { shown = deps.notify({ title: event.title, body: event.body }, { silent: !settings.sound }, () => deps.open(target)) === true; } catch { shown = false; }
      }
      let sound = false;
      if (!shown && settings.sound) {
        let quiet = false;
        try { quiet = await deps.doNotDisturb(); } catch { quiet = false; }
        sound = !quiet;
      }
      if (sound && options.push) deps.playSound();
      return { level, duplicate: false, shown, sound };
    },
  };
}

export interface HostingReading { serverId: string; hosting: boolean | null; holder: string | null; holderName: string | null; holderIsThisPc: boolean }
interface HostingKnown { hosting: boolean; holder: string | null; holderName: string | null; thisPc: boolean }
const plainName = (value: unknown, fallback: string): string => {
  const text = String(value ?? '').replace(/<[^>]*>/g, '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return text || fallback;
};
/**
 * Someone else starting or stopping a group world, from two readings of the group hosting overview. The first reading
 * of a world is the baseline; an unknown reading (the group couldn't be asked) keeps the last known one; this PC's own
 * start and stop are the user's own actions and never notify.
 */
export function hostingTransitions(previous: Map<string, HostingKnown>, readings: HostingReading[], names: Map<string, string>, now: number) {
  const next = new Map(previous);
  const events: NotifyEvent[] = [];
  for (const r of Array.isArray(readings) ? readings : []) {
    if (!r || typeof r.serverId !== 'string' || typeof r.hosting !== 'boolean') continue;
    const current: HostingKnown = { hosting: r.hosting, holder: r.hosting ? r.holder : null, holderName: r.hosting ? r.holderName : null, thisPc: r.hosting && r.holderIsThisPc === true };
    const old = previous.get(r.serverId);
    next.set(r.serverId, current);
    if (!old) continue;
    const world = plainName(names.get(r.serverId), 'your group’s world');
    const bucket = Math.floor(now / 60000);
    if (current.hosting && !current.thisPc && (!old.hosting || old.holder !== current.holder)) {
      events.push({ key: `group-host:${r.serverId}:${current.holder ?? 'unknown'}:started:${bucket}`, kind: 'group-host-started', title: `${plainName(current.holderName, 'Someone')} started hosting ${world}`, body: 'Your group’s world is online.', destination: 'server', serverId: r.serverId });
    } else if (!current.hosting && old.hosting && !old.thisPc) {
      events.push({ key: `group-host:${r.serverId}:${old.holder ?? 'unknown'}:stopped:${bucket}`, kind: 'group-host-stopped', title: `${plainName(old.holderName, 'Someone')} stopped hosting ${world}`, body: 'Your group’s world is offline.', destination: 'server', serverId: r.serverId });
    }
  }
  return { next, events };
}

/** Output of FOCUS_ASSIST_SCRIPT: the quiet-hours profile (0 off, 1 priority only, 2 alarms only); anything else is off. */
export function focusAssistFromOutput(output: string): boolean {
  const value = Number.parseInt(String(output ?? '').trim(), 10);
  return value === 1 || value === 2;
}
// Reads Windows' Focus Assist state (WNF_SHEL_QUIETHOURS_ACTIVE_PROFILE_CHANGED). Read-only; ~0.3 s.
const FOCUS_ASSIST_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class SeedFocusAssist{[DllImport(\"ntdll.dll\")]static extern int NtQueryWnfStateData(ref ulong n,IntPtr t,IntPtr s,out uint st,byte[] b,ref uint z);public static int Read(){ulong n=0x0D83063EA3BF1C75UL;uint st;byte[] b=new byte[4];uint z=4;return NtQueryWnfStateData(ref n,IntPtr.Zero,IntPtr.Zero,out st,b,ref z)!=0?-1:BitConverter.ToInt32(b,0);}}'",
  '[SeedFocusAssist]::Read()',
].join(';');
/** Focus Assist on this PC, cached for 30 s; false off Windows or on any failure. */
export function createFocusAssistProbe(platform = process.platform) {
  let cached: { at: number; value: boolean } | null = null;
  let running: Promise<boolean> | null = null;
  return (): Promise<boolean> => {
    if (platform !== 'win32') return Promise.resolve(false);
    if (cached && Date.now() - cached.at < 30_000) return Promise.resolve(cached.value);
    return running ??= new Promise<boolean>(resolve => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', FOCUS_ASSIST_SCRIPT], { windowsHide: true, timeout: 4000 }, (error, stdout) => {
        const value = error ? false : focusAssistFromOutput(String(stdout));
        cached = { at: Date.now(), value }; resolve(value);
      });
    }).finally(() => { running = null; });
  };
}
