import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
// The one notification system, main-process side: which events are important, and what an important one does
// (a Windows notification with a sound, or the in-app sound while the window is in view). Quiet events never reach
// Windows. One event is announced once, whichever code path or PC reports it, and that survives a restart.
const load = () => import('../dist/apps/desktop/notify-center.js');

function rig({ hidden = true, dnd = false, stored = null, now = 1_000_000 } = {}) {
  const seen = { notes: [], opened: [], sounds: 0, writes: [], stored, hidden, dnd, now };
  const deps = {
    read: async () => seen.stored,
    write: async text => { seen.stored = text; seen.writes.push(text); },
    windowHidden: () => seen.hidden,
    doNotDisturb: async () => seen.dnd,
    notify: (message, options, onClick) => { seen.notes.push({ ...message, ...options }); seen.click = onClick; return true; },
    open: target => seen.opened.push(target),
    playSound: () => { seen.sounds++; },
    now: () => seen.now,
  };
  return { seen, deps };
}
const invite = { key: 'group-invite:envo_sloth:Weekend SMP', kind: 'group-invite', title: 'Group invitation', body: 'envo_sloth invited you to “Weekend SMP”', destination: 'hosting' };

test('classification table: exactly the user’s important list notifies, everything else is quiet', async () => {
  const { NOTIFY_KINDS, notifyLevel } = await load();
  assert.deepEqual(Object.entries(NOTIFY_KINDS).filter(([, level]) => level === 'important').map(([kind]) => kind).sort(), [
    'backup-failed', 'friend-request', 'group-host-started', 'group-host-stopped', 'group-invite', 'handoff-request',
    'keep-online-request', 'server-crashed', 'start-failed',
  ]);
  for (const kind of ['server-started', 'server-stopped', 'stop-failed', 'info']) assert.equal(notifyLevel(kind), 'quiet', kind);
  assert.equal(notifyLevel('something-new'), 'quiet', 'an unknown kind never interrupts anyone');
  assert.equal(notifyLevel('__proto__'), 'quiet');
});

test('the renderer and main process share one classification table', async () => {
  const { NOTIFY_KINDS } = await load();
  const source = await readFile(new URL('../apps/desktop/notifications.js', import.meta.url), 'utf8');
  const match = /const KINDS=Object\.freeze\((\{[^}]*\})\)/.exec(source);
  assert.ok(match, 'notifications.js declares its KINDS table (JSON object literal)');
  assert.deepEqual(JSON.parse(match[1]), { ...NOTIFY_KINDS });
});

test('important while the window is out of sight: one Windows notification with its sound; clicking opens the place', async () => {
  const { createNotifyCenter } = await load();
  const { seen, deps } = rig({ hidden: true });
  const center = createNotifyCenter(deps); await center.load();
  assert.deepEqual(await center.post(invite), { level: 'important', duplicate: false, shown: true, sound: false });
  assert.deepEqual(seen.notes, [{ title: 'Group invitation', body: 'envo_sloth invited you to “Weekend SMP”', silent: false }]);
  assert.equal(seen.sounds, 0, 'Windows plays the notification’s own sound; no second chime');
  seen.click();
  assert.deepEqual(seen.opened, [{ destination: 'hosting' }]);
});

test('important while the window is in view: no Windows notification, the in-app sound plays once', async () => {
  const { createNotifyCenter } = await load();
  const { seen, deps } = rig({ hidden: false });
  const center = createNotifyCenter(deps); await center.load();
  assert.deepEqual(await center.post(invite), { level: 'important', duplicate: false, shown: false, sound: true });
  assert.deepEqual(seen.notes, []);
  assert.equal(seen.sounds, 0, 'a renderer call plays the sound from the reply');
  await center.post({ ...invite, key: 'keep-online:x', kind: 'keep-online-request', destination: 'group' }, { push: true });
  assert.equal(seen.sounds, 1, 'a main-process event pushes the sound to the window');
});

test('quiet events go to the bell only: no Windows notification, no sound', async () => {
  const { createNotifyCenter } = await load();
  const { seen, deps } = rig({ hidden: true });
  const center = createNotifyCenter(deps); await center.load();
  assert.deepEqual(await center.post({ key: 'server:alpha:1', kind: 'server-started', title: 'Server started', body: '', destination: 'server', serverId: 'alpha' }, { push: true }),
    { level: 'quiet', duplicate: false, shown: false, sound: false });
  assert.deepEqual(seen.notes, []); assert.equal(seen.sounds, 0);
});

test('one event, one notification: a second report of the same key (another code path or PC) is a duplicate', async () => {
  const { createNotifyCenter } = await load();
  const { seen, deps } = rig({ hidden: true });
  const center = createNotifyCenter(deps); await center.load();
  await center.post(invite);
  assert.deepEqual(await center.post({ ...invite, title: 'Hosting group invitation' }, { push: true }), { level: 'important', duplicate: true, shown: false, sound: false });
  await Promise.all([1, 2, 3].map(() => center.post({ ...invite, key: 'group-host:alpha:bob:started:7', kind: 'group-host-started', title: 'Bob started Mossy Hollow', destination: 'server', serverId: 'alpha' })));
  assert.equal(seen.notes.length, 2, 'three PCs reporting one start = one notification');
});

test('dedup survives a restart, and an old key may notify again after a day', async () => {
  const { createNotifyCenter } = await load();
  const first = rig({ hidden: true });
  const a = createNotifyCenter(first.deps); await a.load();
  await a.post(invite);
  const second = rig({ hidden: true, stored: first.seen.stored, now: first.seen.now + 60_000 });
  const b = createNotifyCenter(second.deps); await b.load();
  assert.equal((await b.post(invite)).duplicate, true, 'still waiting after a restart: not announced again');
  second.seen.now += 25 * 3600_000;
  assert.equal((await b.post(invite)).shown, true, 'a day later the same key is a new event');
});

test('settings: Windows notifications off and Notification sound off are honoured and remembered', async () => {
  const { createNotifyCenter } = await load();
  const { seen, deps } = rig({ hidden: true });
  const center = createNotifyCenter(deps); await center.load();
  assert.deepEqual(center.settings(), { windows: true, sound: true }, 'both default on');
  assert.deepEqual(await center.saveSettings({ windows: true, sound: false }), { windows: true, sound: false });
  await center.post(invite);
  assert.deepEqual(seen.notes.at(-1).silent, true, 'sound off: the Windows notification is silent');
  await center.saveSettings({ windows: false, sound: true });
  assert.deepEqual(await center.post({ ...invite, key: 'friend-request:dave_digs', kind: 'friend-request', destination: 'friends' }),
    { level: 'important', duplicate: false, shown: false, sound: true }, 'Windows notifications off: the app sound still plays');
  assert.equal(seen.notes.length, 1);
  const again = rig({ stored: seen.stored });
  const reopened = createNotifyCenter(again.deps); await reopened.load();
  assert.deepEqual(reopened.settings(), { windows: false, sound: true }, 'remembered across restart');
  await assert.rejects(center.saveSettings({ windows: 'yes', sound: true }), /Invalid/);
});

test('Focus Assist / Do Not Disturb: no in-app sound; Windows decides about its own notification', async () => {
  const { createNotifyCenter } = await load();
  const { seen, deps } = rig({ hidden: false, dnd: true });
  const center = createNotifyCenter(deps); await center.load();
  assert.equal((await center.post(invite)).sound, false);
  seen.hidden = true;
  assert.equal((await center.post({ ...invite, key: 'k2' })).shown, true, 'Windows holds the notification quietly in Action Center under Focus Assist');
  assert.equal(seen.notes.at(-1).silent, false);
});

test('a broken or hostile store never stops notifications', async () => {
  const { createNotifyCenter } = await load();
  for (const stored of ['{not json', JSON.stringify({ settings: { windows: 'x' }, seen: 'nope' }), JSON.stringify({ seen: [['__proto__', 1], [5, 'x']] })]) {
    const { seen, deps } = rig({ stored });
    const center = createNotifyCenter(deps); await center.load();
    assert.deepEqual(center.settings(), { windows: true, sound: true });
    assert.equal((await center.post(invite)).shown, true, stored);
    assert.equal(seen.notes.length, 1);
  }
});

test('Focus Assist probe: reads the Windows quiet-hours profile and treats any failure as off', async () => {
  const { focusAssistFromOutput } = await load();
  assert.equal(focusAssistFromOutput('0\r\n'), false);
  assert.equal(focusAssistFromOutput('1\r\n'), true, 'priority only');
  assert.equal(focusAssistFromOutput('2'), true, 'alarms only');
  assert.equal(focusAssistFromOutput('-1'), false);
  assert.equal(focusAssistFromOutput(''), false);
  assert.equal(focusAssistFromOutput('garbage'), false);
});

test('group hosting changes: someone else starting or stopping the group’s world becomes one event each; this PC and unknown readings never do', async () => {
  const { hostingTransitions } = await load();
  const names = new Map([['alpha', 'Mossy Hollow']]);
  const at = 1_800_000_000_000;
  const read = (hosting, holder = null, holderName = null, holderIsThisPc = false) => [{ serverId: 'alpha', hosting, holder, holderName, holderIsThisPc, error: hosting === null ? 'offline' : null }];
  let step = hostingTransitions(new Map(), read(false), names, at);
  assert.deepEqual(step.events, [], 'the first reading is the baseline');
  step = hostingTransitions(step.next, read(true, 'b'.repeat(64), 'Bob'), names, at);
  assert.deepEqual(step.events, [{ key: `group-host:alpha:${'b'.repeat(64)}:started:${Math.floor(at / 60000)}`, kind: 'group-host-started', title: 'Bob started hosting Mossy Hollow', body: 'Your group’s world is online.', destination: 'server', serverId: 'alpha' }]);
  step = hostingTransitions(step.next, read(null), names, at + 1);
  assert.deepEqual(step.events, [], 'an unknown reading keeps the last known state');
  step = hostingTransitions(step.next, read(false), names, at + 2);
  assert.deepEqual(step.events.map(e => [e.kind, e.title]), [['group-host-stopped', 'Bob stopped hosting Mossy Hollow']]);
  step = hostingTransitions(step.next, read(true, 'a'.repeat(64), 'This PC', true), names, at + 3);
  assert.deepEqual(step.events, [], 'this PC starting it is the user’s own action');
  step = hostingTransitions(step.next, read(false), names, at + 4);
  assert.deepEqual(step.events, [], 'this PC stopping it too');
  step = hostingTransitions(step.next, read(true, 'b'.repeat(64), '<b>Bob</b>\u0007'), names, at + 5);
  assert.equal(step.events[0].title, 'Bob started hosting Mossy Hollow', 'names are plain text');
});
