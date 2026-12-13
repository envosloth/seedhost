// Which events notify: the user's own list of important events gets a Windows notification with a sound, a banner and
// red badges; everything else is quiet (bell list only). The same table, as a JSON object literal, is in
// apps/desktop/notifications.js for the window (a test keeps them equal).
export type NotifyLevel = 'important' | 'quiet';
export const NOTIFY_KINDS: Readonly<Record<string, NotifyLevel>> = Object.freeze({
  'friend-request': 'important', 'group-invite': 'important', 'keep-online-request': 'important', 'handoff-request': 'important',
  'server-crashed': 'important', 'start-failed': 'important', 'backup-failed': 'important',
  'group-host-started': 'important', 'group-host-stopped': 'important',
  'server-started': 'quiet', 'server-stopped': 'quiet', 'stop-failed': 'quiet', 'info': 'quiet',
});
export const NOTIFY_DESTINATIONS = Object.freeze(['friends', 'hosting', 'server', 'group', 'home'] as const);
export type NotifyDestination = typeof NOTIFY_DESTINATIONS[number];
export function notifyLevel(kind: unknown): NotifyLevel {
  return typeof kind === 'string' && Object.hasOwn(NOTIFY_KINDS, kind) ? NOTIFY_KINDS[kind]! : 'quiet';
}
