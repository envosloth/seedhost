import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// Pure contract of apps/desktop/sounds.js, loaded in a bare VM with a fake DOM, a fake localStorage and a recording
// AudioContext. Proves the action -> cue table, the persisted on/off + volume round trip and the spam guards.
// This is not audio-hardware, Electron or Minecraft evidence.
const SOURCE = await readFile(new URL('../apps/desktop/sounds.js', import.meta.url), 'utf8');

function load({ storage = new Map(), now = { t: 1000 }, broken = false } = {}) {
  const listeners = new Map();
  const notes = [];
  const contexts = [];
  class RecordingContext {
    constructor() { this.destination = {}; this.state = 'running'; this.currentTime = 0; contexts.push(this); }
    createOscillator() {
      const note = { type: 'sine', freq: 0 };
      notes.push(note);
      return {
        get type() { return note.type; }, set type(v) { note.type = v; },
        frequency: { setValueAtTime(v) { note.freq = v; } }, connect() {}, start() {}, stop() {},
      };
    }
    createGain() { if (broken) throw new Error('TEST audio graph failure'); return { gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    resume() { return Promise.resolve(); }
  }
  const document = {
    getElementById: () => null,
    addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
  };
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)); },
  };
  const context = { document, localStorage, AudioContext: RecordingContext, Date: { now: () => now.t } };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(SOURCE, context, { filename: 'sounds.js' });
  const gesture = () => { for (const fn of [...(listeners.get('pointerdown') || [])]) fn({ isTrusted: true }); };
  return { api: context.seedSounds, notes, contexts, storage, gesture, now, listeners };
}

test('the action table maps every real user action to one cue from the small set', () => {
  const { api } = load();
  assert.deepEqual([...api.names()], ['click', 'confirm', 'success', 'error', 'start', 'stop', 'receive', 'transfer']);
  const expected = {
    startServer: 'start', startGroup: 'start',
    stopServer: 'stop', forceStopServer: 'stop',
    createServer: 'success', importServer: 'success', accountStartGroup: 'success',
    deleteServer: 'confirm',
    accountSend: 'confirm', accountFriendSend: 'confirm',
    accountAccept: 'success', accountFriendAccept: 'success',
    updateDownload: 'transfer', installMod: 'transfer', addMods: 'transfer', exportClientPack: 'transfer',
    errorShown: 'error', successShown: 'success', requestReceived: 'receive', toggle: 'click',
  };
  for (const [action, cue] of Object.entries(expected)) assert.equal(api.actionSound(action), cue, action);
  // Every mapped cue exists, and anything not deliberately listed is silent (no default chime).
  for (const cue of Object.values(api.actions())) assert.ok(api.names().includes(cue), cue);
  for (const action of ['getState', 'saveOnboarding', 'selectServer', 'accountRequests', 'toString', '__proto__', '']) {
    assert.equal(api.actionSound(action), null, `${action || '(empty)'} is silent`);
  }
});

test('nothing plays before the first user gesture, so app load is always silent', () => {
  const { api, notes, contexts, gesture } = load();
  assert.equal(contexts.length, 0, 'no audio context at load');
  assert.equal(api.action('errorShown'), false);
  assert.equal(api.action('requestReceived'), false);
  assert.equal(api.play('success'), false);
  assert.equal(notes.length, 0, 'no cue while loading');
  gesture();
  assert.equal(api.action('startServer'), true);
  assert.ok(notes.length > 0, 'cues play once the user has interacted');
});

test('one event never sounds twice: identical cues fired together collapse, keyed events play once', () => {
  const { api, notes, gesture, now } = load();
  gesture();
  assert.equal(api.action('errorShown'), true);
  const one = notes.length;
  assert.equal(api.action('errorShown'), false, 'banner + toast for one failure collapse into one cue');
  assert.equal(notes.length, one);
  now.t += 1000;
  assert.equal(api.action('errorShown'), true, 'a later, separate failure sounds again');

  now.t += 1000;
  assert.equal(api.once('friend:req-1', 'requestReceived'), true);
  now.t += 5000;
  assert.equal(api.once('friend:req-1', 'requestReceived'), false, 'a refresh re-reporting the same id is silent');
  assert.equal(api.once('friend:req-2', 'requestReceived'), true, 'a new id sounds');
});

test('on/off and volume round-trip through localStorage and default to on at a modest volume', () => {
  const storage = new Map();
  const first = load({ storage });
  assert.equal(first.api.enabled(), true, 'on by default');
  assert.equal(first.api.volume(), 40, 'modest default volume');
  first.api.setVolume(75);
  first.api.setEnabled(false);
  assert.deepEqual(JSON.parse(storage.get('seedhost.sounds')), { enabled: false, volume: 75 });

  const restarted = load({ storage });
  assert.equal(restarted.api.enabled(), false, 'mute survives a restart');
  assert.equal(restarted.api.volume(), 75, 'volume survives a restart');
  restarted.gesture();
  assert.equal(restarted.api.action('startServer'), false, 'muted: silent');
  assert.equal(restarted.notes.length, 0);

  restarted.api.setEnabled(true);
  restarted.api.setVolume(0);
  assert.equal(restarted.api.action('startServer'), false, 'zero volume: silent');
  restarted.api.setVolume(250);
  assert.equal(restarted.api.volume(), 100, 'volume is clamped');

  const corrupt = load({ storage: new Map([['seedhost.sounds', '{not json']]) });
  assert.equal(corrupt.api.enabled(), true, 'unreadable preference falls back to defaults');
  assert.equal(corrupt.api.volume(), 40);
  const odd = load({ storage: new Map([['seedhost.sounds', JSON.stringify({ enabled: 'yes', volume: 'loud' })]]) });
  assert.equal(odd.api.enabled(), true);
  assert.equal(odd.api.volume(), 40);
});

test('a broken audio device never breaks the action that asked for a cue', () => {
  const { api, gesture } = load({ broken: true });
  gesture();
  assert.doesNotThrow(() => api.action('accountStartGroup'));
  assert.equal(api.action('startServer'), false, 'a failed cue reports false instead of throwing');
  assert.doesNotThrow(() => api.once('friend:x', 'requestReceived'));
});
