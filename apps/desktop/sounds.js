// Interface sound cues for the Seed Hosting renderer. Every cue is synthesised with Web Audio at play time,
// so the app ships no audio asset and the page CSP needs no media source.
// Deliberately conservative: nothing sounds before the user's first click or key press (so app load is silent),
// background polls never call in here, one event never sounds twice, and only actions listed in ACTIONS sound.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const KEY = 'seedhost.sounds';
  const DEFAULTS = Object.freeze({ enabled: true, volume: 40 });
  const COALESCE_MS = 400; // One event that surfaces twice (banner + toast) is heard once.
  const ONCE_MAX = 500;
  // A cue is a short list of [waveform, frequency Hz, offset s, length s] notes, all under 300 ms.
  const CUES = Object.freeze({
    click: [['triangle', 660, 0, 0.05]],
    confirm: [['triangle', 523.25, 0, 0.08], ['triangle', 783.99, 0.08, 0.12]],
    success: [['sine', 659.25, 0, 0.09], ['sine', 987.77, 0.09, 0.16]],
    error: [['triangle', 311.13, 0, 0.11], ['triangle', 233.08, 0.11, 0.17]],
    start: [['sine', 392, 0, 0.08], ['sine', 587.33, 0.08, 0.14]],
    stop: [['sine', 587.33, 0, 0.08], ['sine', 392, 0.08, 0.16]],
    receive: [['sine', 880, 0, 0.11], ['sine', 1174.66, 0.11, 0.19]],
    transfer: [['sine', 659.25, 0, 0.06], ['sine', 880, 0.06, 0.06], ['sine', 1318.51, 0.12, 0.12]],
  });
  // The one action -> cue table. Keys are bridge method names, plus renderer events (errorShown, successShown,
  // requestReceived, toggle). Anything not listed is silent on purpose: no default chime.
  const ACTIONS = Object.freeze(Object.assign(Object.create(null), {
    startServer: 'start', startGroup: 'start',
    stopServer: 'stop', forceStopServer: 'stop',
    createServer: 'success', importServer: 'success', createSnapshot: 'success', accountStartGroup: 'success',
    accountAccept: 'success', accountFriendAccept: 'success', recoverStopped: 'success', recoverStuckHosting: 'success',
    saveSettings: 'success', saveProfile: 'success', saveAppHostingPrefs: 'success', saveModTarget: 'success', upgradeServer: 'success',
    deleteServer: 'confirm', restoreSnapshot: 'confirm', undoModChange: 'confirm', leaveGroup: 'confirm', disbandGroup: 'confirm',
    withdrawDirectHandoff: 'confirm', cleanUp: 'confirm', removeMod: 'confirm',
    accountSend: 'confirm', accountFriendSend: 'confirm',
    updateDownload: 'transfer', installMod: 'transfer', updateMod: 'transfer', addMods: 'transfer',
    exportClientPack: 'transfer', exportClientMrpack: 'transfer', mirrorLatestBackup: 'transfer',
    errorShown: 'error', successShown: 'success', requestReceived: 'receive', toggle: 'click',
  }));
  const actionSound = (action) => (typeof action === 'string' && Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null);

  const settings = { ...DEFAULTS };
  const clampVolume = (v) => Math.min(100, Math.max(0, Math.round(v)));
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (typeof saved?.enabled === 'boolean') settings.enabled = saved.enabled;
    if (Number.isFinite(saved?.volume)) settings.volume = clampVolume(saved.volume);
  } catch { /* Unreadable preference: keep the defaults. */ }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ enabled: settings.enabled, volume: settings.volume })); } catch { /* This session only. */ } };

  // Armed by the first real click or key press. Until then every cue is dropped, which keeps app load silent
  // whatever the first state read, a restored toast or a pending request would otherwise trigger.
  let armed = false;
  let context = null;
  function ensureContext() {
    if (context) return context;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (typeof Ctor !== 'function') return null;
    try { context = new Ctor(); } catch { return null; }
    return context;
  }
  function arm(event) {
    if (event && event.isTrusted === false) return;
    armed = true;
  }
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, arm, { capture: true });

  const lastPlayed = new Map();
  function play(name) {
    if (!armed || !settings.enabled || settings.volume <= 0) return false;
    const notes = Object.hasOwn(CUES, name) ? CUES[name] : null;
    if (!notes) return false;
    const now = Date.now();
    if (now - (lastPlayed.get(name) ?? -Infinity) < COALESCE_MS) return false;
    const ctx = ensureContext();
    if (!ctx) return false;
    lastPlayed.set(name, now);
    // A cue is decoration: an audio device that fails must never break the action that asked for it.
    try { synthesize(ctx, notes); } catch { return false; }
    return true;
  }
  function synthesize(ctx, notes) {
    if (ctx.state === 'suspended') void Promise.resolve(ctx.resume?.()).catch(() => {});
    const master = ctx.createGain();
    master.gain.value = 0.28 * (settings.volume / 100);
    master.connect(ctx.destination);
    const t0 = ctx.currentTime + 0.01;
    for (const [type, frequency, offset, length] of notes) {
      const oscillator = ctx.createOscillator();
      const envelope = ctx.createGain();
      oscillator.type = type;
      oscillator.frequency.setValueAtTime(frequency, t0 + offset);
      envelope.gain.setValueAtTime(0.0001, t0 + offset);
      envelope.gain.exponentialRampToValueAtTime(1, t0 + offset + 0.008);
      envelope.gain.exponentialRampToValueAtTime(0.0001, t0 + offset + length);
      oscillator.connect(envelope);
      envelope.connect(master);
      oscillator.start(t0 + offset);
      oscillator.stop(t0 + offset + length + 0.02);
    }
  }
  const action = (name) => { const cue = actionSound(name); return cue ? play(cue) : false; };
  // An important notification while the window is in view. The main process has already applied the user's
  // "Notification sound" switch and Focus Assist, so this plays even before the first click and with interface
  // sounds off; a volume of 0 still means silence.
  function notify() {
    if (settings.volume <= 0) return false;
    const ctx = ensureContext();
    if (!ctx) return false;
    const now = Date.now();
    if (now - (lastPlayed.get('receive') ?? -Infinity) < COALESCE_MS) return false;
    lastPlayed.set('receive', now);
    try { synthesize(ctx, CUES.receive); } catch { return false; }
    return true;
  }
  // Event identity dedupe: a refresh that re-reports the same id (a friend request, an invitation) stays silent.
  const heard = new Set();
  function once(key, name) {
    if (typeof key !== 'string' || !key || heard.has(key)) return false;
    heard.add(key);
    if (heard.size > ONCE_MAX) heard.delete(heard.values().next().value);
    return action(name);
  }

  function renderControls() {
    const toggle = $('sound-enabled');
    if (toggle) toggle.checked = settings.enabled;
    const volume = $('sound-volume');
    if (volume) {
      volume.value = String(settings.volume);
      volume.style?.setProperty('--range-pct', `${settings.volume}%`);
      volume.disabled = !settings.enabled;
    }
    const readout = $('sound-volume-value');
    if (readout) readout.textContent = `${settings.volume}%`;
  }
  function setEnabled(enabled) { settings.enabled = enabled === true; save(); renderControls(); }
  function setVolume(volume) {
    if (!Number.isFinite(volume)) return;
    settings.volume = clampVolume(volume);
    save();
    renderControls();
  }

  $('sound-enabled')?.addEventListener('change', (event) => { setEnabled(event.target.checked); action('toggle'); });
  $('sound-volume')?.addEventListener('input', (event) => setVolume(Number(event.target.value)));
  $('sound-volume')?.addEventListener('change', (event) => { setVolume(Number(event.target.value)); action('toggle'); });
  // Switches and segmented choices tick once per real change. `change` only fires for the user's own input,
  // never for a programmatic re-render, so state refreshes cannot reach this.
  document.addEventListener('change', (event) => {
    const target = event.target;
    if (!target || target.tagName !== 'INPUT' || target.id === 'sound-enabled' || target.id === 'sound-volume') return;
    const isSwitch = target.type === 'checkbox' && target.classList?.contains('switch');
    const isSegment = target.type === 'radio' && Boolean(target.closest?.('.segment'));
    if (isSwitch || isSegment) action('toggle');
  });
  renderControls();

  window.seedSounds = Object.freeze({
    names: () => Object.keys(CUES), actions: () => ({ ...ACTIONS }), actionSound, action, once, play, notify,
    enabled: () => settings.enabled, volume: () => settings.volume, setEnabled, setVolume,
  });
})();
