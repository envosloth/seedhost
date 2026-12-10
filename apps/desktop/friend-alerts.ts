// Friend requests and hosting group invitations, made hard to miss outside the window: the tray tooltip and icon show
// that something is waiting, and a Windows notification announces a new one when the window is out of sight.
// Electron-free: main.ts passes in the tray, window and notification calls.

export interface FriendAlert { kind: 'friend' | 'hosting'; from: string; group?: string }
export interface FriendAlertDeps {
  setTooltip(text: string): void;
  /** Show (count > 0) or clear (0) the "something is waiting" mark on the tray icon and taskbar button. */
  setBadge(count: number): void;
  /** True when the person can't see the app: hidden in the tray, minimised, or behind another window. */
  windowHidden(): boolean;
  /** Shows one notification; `onClick` runs when it is clicked. Returns false when notifications are unavailable. */
  notify(message: { title: string; body: string }, onClick: () => void): boolean;
  /** Brings the window back and opens the Friends page at the request ('friends') or invitation ('hosting'). */
  openFriends(destination: 'friends' | 'hosting'): void;
}

const IDLE_TOOLTIP = 'Seed Hosting — Minecraft servers you share with friends';

export function alertMessage(alert: FriendAlert): { title: string; body: string } {
  return alert.kind === 'hosting'
    ? { title: 'Hosting group invitation', body: `${alert.from} invited you to their hosting group “${alert.group ?? ''}”` }
    : { title: 'New friend request', body: `${alert.from} wants to be friends` };
}

export function trayTooltip(count: number): string {
  if (!count) return IDLE_TOOLTIP;
  return count === 1 ? 'Seed Hosting — 1 friend request or invitation waiting' : `Seed Hosting — ${count} friend requests or invitations waiting`;
}

/**
 * A copy of a BGRA bitmap (the layout Electron's nativeImage uses on Windows and Linux) with a red dot and a white
 * ring in its bottom-right corner, sized to the icon. The original is never changed.
 */
export function paintBadge(bitmap: Buffer, width: number, height: number): Buffer {
  const out = Buffer.from(bitmap);
  const radius = Math.max(3, Math.round(Math.min(width, height) * 0.24));
  const cx = width - radius - 1, cy = height - radius - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const distance = Math.hypot(x + 0.5 - (cx + 0.5), y + 0.5 - (cy + 0.5));
      if (distance > radius + 1) continue;
      const at = (y * width + x) * 4;
      // BGRA: a white ring keeps the dot visible on a red or dark taskbar, then the red dot itself.
      const [b, g, r] = distance > radius - 0.5 ? [255, 255, 255] : [48, 59, 229];
      out[at] = b; out[at + 1] = g; out[at + 2] = r; out[at + 3] = 255;
    }
  }
  return out;
}

export function createFriendAlerts(deps: FriendAlertDeps) {
  let shown = -1;
  return {
    update(input: { count: number; alert: FriendAlert | null }): { count: number; notified: boolean } {
      const count = input.count;
      if (count !== shown) {
        shown = count;
        deps.setTooltip(trayTooltip(count));
        deps.setBadge(count);
      }
      let notified = false;
      // A visible window already shows its own toast and plays the sound; a notification would only repeat it.
      if (input.alert && deps.windowHidden()) {
        const destination = input.alert.kind === 'hosting' ? 'hosting' : 'friends';
        notified = deps.notify(alertMessage(input.alert), () => deps.openFriends(destination)) === true;
      }
      return { count, notified };
    },
  };
}
