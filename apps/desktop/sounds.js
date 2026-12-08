// Interface sound cues for the Seed Hosting renderer. Every cue is synthesised with Web Audio at play time,
// so the app ships no audio asset and the page CSP needs no media source.
// Deliberately conservative: sounds follow the user's own actions only, never the first state read, never a
// background poll, and never the same event twice.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const KEY = 'seedhost.sounds';
  const DEFAULTS = Object.freeze({ enabled: true, volume: 40 });
  // A cue is a short list of [waveform, frequency Hz, offset s, length s] notes. Two notes at most, under 300 ms.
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
  // Which cue a completed action asks for. null means the process lifecycle already covers it.
  const ACTION_SOUNDS = Object.freeze({
    deleteServer: 'confirm', forceStopServer: 'confirm', recoverStopped: 'confirm', restoreSnapshot: 'confirm',
    leaveGroup: 'confirm', disbandGroup: 'confirm', withdrawDirectHandoff: 'confirm', cleanUp: 'confirm',
    installMod: 'transfer', updateMod: 'transfer', addMods: 'transfer', exportClientPack: 'transfer',
    exportClientMrpack: 'transfer', mirrorLatestBackup: 'transfer', sendSnapshot: 'transfer',
    startServer: null, startGroup: null, stopServer: null,
  });
  const actionSound = (method) => (method in ACTION_SOUNDS ? ACTION_SOUNDS[method] : 'success');

  const settings = { ...DEFAULTS };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (typeof saved?.enabled === 'boolean') settings.enabled = saved.enabled;
    if (Number.isFinite(saved?.volume)) settings.volume = Math.min(100, Math.max(0, Math.round(saved.volume)));
  } catch { /* Unreadable preference: keep the defaults. */ }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* Applies for this session only. */ } };

  let context = null;
  function ensureContext() {
    if (context) return context;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (typeof Ctor !== 'function') return null;
    try { context = new Ctor(); } catch { return null; }
    return context;
  }
  // A context created before the first click starts suspended, so resume it on the way in and on the first gesture.
  function unlock() {
    const ctx = ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume?.();
  }
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, unlock, { once: true, capture: true });

  function play(name) {
    if (!settings.enabled || settings.volume <= 0) return false;
    const notes = CUES[name];
    if (!notes) return false;
    const ctx = ensureContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') void ctx.resume?.();
    const peak = 0.28 * (settings.volume / 100);
    const master = ctx.createGain();
    master.gain.value = peak;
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
    return true;
  }

  function renderControls() {
    const toggle = $('sound-enabled');
    if (toggle) toggle.checked = settings.enabled;
    const volume = $('sound-volume');
    if (volume) {
      volume.value = String(settings.volume);
      volume.style.setProperty('--range-pct', `${settings.volume}%`);
      volume.disabled = !settings.enabled;
    }
    const readout = $('sound-volume-value');
    if (readout) readout.textContent = `${settings.volume}%`;
  }
  function setEnabled(enabled) { settings.enabled = enabled === true; save(); renderControls(); }
  function setVolume(volume) {
    if (!Number.isFinite(volume)) return;
    settings.volume = Math.min(100, Math.max(0, Math.round(volume)));
    save();
    renderControls();
  }

  $('sound-enabled')?.addEventListener('change', (event) => {
    setEnabled(event.target.checked);
    play('click'); // Turning sound back on is worth hearing once.
  });
  $('sound-volume')?.addEventListener('input', (event) => setVolume(Number(event.target.value)));
  $('sound-volume')?.addEventListener('change', (event) => { setVolume(Number(event.target.value)); play('click'); });
  // Toggles and switch rows tick once per real change. Sound's own controls preview themselves above.
  $('settings-panel')?.addEventListener('change', (event) => {
    const target = event.target;
    if (!target || target.tagName !== 'INPUT' || target.id === 'sound-enabled' || target.id === 'sound-volume') return;
    if (target.type === 'radio' || target.type === 'checkbox') play('click');
  });
  renderControls();

  window.seedSounds = Object.freeze({
    names: () => Object.keys(CUES), actionSound, play,
    enabled: () => settings.enabled, volume: () => settings.volume, setEnabled, setVolume,
  });
})();
