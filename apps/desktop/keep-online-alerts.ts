// "Keep this group online" requests, made hard to miss outside the window: a Windows notification tells the group owner
// that a PC asks to keep a group online (click opens that group), and every change to the list goes to the window for
// its banner and red badges. Electron-free: main.ts passes in the notification and window calls.

export interface KeepOnlineAlertEntry {
  role: 'owner' | 'requester';
  fingerprint: string;
  serverId: string | null;
  world: string;
  mode: string;
  at: number;
  device?: string;
  deviceName?: string;
  ownerName?: string;
}
export interface KeepOnlineAlertDeps {
  /** Shows one notification; `onClick` runs when it is clicked. Returns false when notifications are unavailable. */
  notify(message: { title: string; body: string }, onClick: () => void, entry: KeepOnlineAlertEntry): boolean;
  /** Brings the window back and opens the group's Sharing → Group page. */
  openGroup(fingerprint: string, serverId: string | null): void;
  /** Sends the current list to the window (banner and badges). */
  push(requests: KeepOnlineAlertEntry[]): void;
}

const plain = (value: unknown, fallback: string): string => {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  return text || fallback;
};

export function keepOnlineAlertMessage(entry: KeepOnlineAlertEntry): { title: string; body: string } {
  return { title: 'Keep this group online?', body: `${plain(entry.deviceName, 'A PC in your group')} wants to keep “${plain(entry.world, 'your world')}” online.` };
}

export function createKeepOnlineAlerts(deps: KeepOnlineAlertDeps) {
  const notified = new Set<string>();
  let last: string | null = null;
  return {
    update(requests: KeepOnlineAlertEntry[]): { notified: number } {
      const signature = JSON.stringify(requests);
      if (signature !== last) { last = signature; deps.push(requests); }
      let count = 0;
      for (const entry of requests) {
        // Only the owner answers; the asking PC already shows "Waiting for <owner>".
        if (entry.role !== 'owner') continue;
        const key = `${entry.fingerprint}:${entry.device ?? ''}:${entry.at}`;
        if (notified.has(key)) continue;
        notified.add(key);
        if (notified.size > 200) notified.delete(notified.values().next().value as string);
        if (deps.notify(keepOnlineAlertMessage(entry), () => deps.openGroup(entry.fingerprint, entry.serverId), entry) === true) count++;
      }
      return { notified: count };
    },
  };
}
