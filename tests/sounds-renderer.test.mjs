import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { reveal } from '../tools/desktop-test-setup.mjs';

// Renderer sound contract with a TEST-ONLY bridge and a recording AudioContext. This proves which renderer
// action asks for which cue, that mute/volume survive a reload, and that loading or polling stays silent.
// It is not audio-hardware, Electron, or Minecraft evidence.
let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

const INDEX = new URL('../apps/desktop/index.html', import.meta.url);
const CUES = ['click', 'confirm', 'success', 'error', 'start', 'stop', 'receive', 'transfer'];
const progress = () => ({ version: 1, step: 'server', dismissed: true, completed: false, skipped: [], draft: { name: 'My Minecraft server', loader: 'vanilla', gameVersion: '', memoryMiB: 2048 }, error: null });
const server = (state = 'offline') => ({
  id: 'sound-fixture', name: 'Sound world', state, serverDir: '/fixture/server', storeDir: '/fixture/store', snapshotId: 's1',
  ownership: { state: 'owned', owner: 'a'.repeat(64) },
  profile: { executable: '/fixture/java21', args: ['-Xmx2048M', '-jar', 'server.jar', 'nogui'] }, mods: { server: [], client: [] },
});
function appState(overrides = {}) {
  const s = server();
  return {
    version: 'test', deviceId: 'a'.repeat(64), server: s,
    servers: [{ id: s.id, name: s.name, active: true, state: s.state, configured: true }],
    peers: [], logs: [], settings: {}, relay: null,
    onboarding: progress(), gateway: { enabled: false, localPort: 25565, state: 'off', detail: '' }, lanAddresses: ['192.168.1.20'],
    ...overrides,
  };
}

// The recording context is installed before any renderer script runs, so no real audio device is needed.
function recordAudio() {
  window.__sound = { contexts: 0, notes: [] };
  class RecordingContext {
    constructor() { this.destination = {}; this.state = 'running'; this.currentTime = 0; window.__sound.contexts++; }
    createOscillator() {
      const note = { type: 'sine', freq: 0, at: 0 };
      window.__sound.notes.push(note);
      const param = {
        value: 0, setValueAtTime(v) { note.freq = v; }, setTargetAtTime(v) { note.freq = v; },
        linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, cancelScheduledValues() {},
      };
      return {
        get type() { return note.type; }, set type(v) { note.type = v; },
        frequency: param, connect() { return this; }, disconnect() { return this; },
        start(at) { note.at = Number(at) || 0; }, stop() {}, onended: null,
      };
    }
    createGain() {
      return {
        gain: { value: 0, setValueAtTime() {}, setTargetAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, cancelScheduledValues() {} },
        connect() { return this; }, disconnect() { return this; },
      };
    }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
  }
  window.AudioContext = RecordingContext;
  window.webkitAudioContext = RecordingContext;
}

async function openApp(t, { state = appState(), storage = null, fail = [] } = {}) {
  const page = await browser.newPage({ viewport: { width: 1240, height: 860 } });
  t.after(async () => {
    if (!page.isClosed() && process.env.TMPDIR) await page.screenshot({ path: process.env.TMPDIR + '/seedhost-sounds-' + t.name.replace(/[^a-z0-9]+/gi, '-').slice(0, 80) + '.png' });
    await page.close();
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, [], 'no renderer exceptions'));
  await page.route('https://**/*', (route) => route.abort());
  await page.addInitScript(recordAudio);
  if (storage) await page.addInitScript((entries) => { for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value); }, storage);
  await page.addInitScript(({ state, fail }) => {
    window.fixture = { state, reads: 0, fail: new Set(fail) };
    const failing = (method) => window.fixture.fail.has(method);
    window.seedhost = { call: async (method, payload) => {
      const f = window.fixture;
      if (method === 'getState') { f.reads++; if (failing(method)) throw new Error('TEST getState failure'); return structuredClone(f.state); }
      if (failing(method)) throw new Error('TEST ' + method + ' failure');
      // The foreground notification hub authorizes one local sound when the window is visible.
      if (method === 'notify') return { level: 'important', duplicate: false, shown: false, sound: true };
      if (method === 'startServer') { f.state.server.state = 'starting'; f.state.servers[0].state = 'starting'; return undefined; }
      if (method === 'stopServer') { f.state.server.state = 'stopping'; f.state.servers[0].state = 'stopping'; return undefined; }
      if (method === 'createSnapshot') return { id: 's2' };
      if (method === 'deleteServer') {
        f.state.server = null; f.state.servers = [];
        return undefined;
      }
      if (method === 'accountStatus') return { configured: false, signedIn: false };
      if (method === 'updateStatus') return structuredClone(f.update || { current: 'test', packaged: false });
      if (method === 'updateDownload') { f.update = { current: 'test', packaged: false, latest: f.update?.latest, downloading: { received: 1, total: 10 } }; return structuredClone(f.update); }
      return undefined;
    } };
  }, { state, fail });
  await page.goto('file://' + fileURLToPath(INDEX));
  await page.waitForFunction(() => !document.body.classList.contains('is-splashing'), undefined, { timeout: 15000 });
  return page;
}

// Any real key press arms the cues, as a user's first click or key press does.
const arm = (page) => page.keyboard.press('Shift');
const takeNotes = (page) => page.evaluate(() => { const notes = window.__sound.notes.splice(0); return notes; });
const signature = (notes) => notes.map((note) => `${note.type}:${note.freq}`).join(',');
async function cuesByName(page) {
  await arm(page);
  const marks = {};
  await page.waitForTimeout(450);
  for (const name of CUES) {
    await takeNotes(page);
    await page.evaluate((cue) => window.seedSounds.play(cue), name);
    marks[name] = signature(await takeNotes(page));
  }
  await page.waitForTimeout(450); // Let the same-cue coalescing window lapse before the test's own action.
  return marks;
}
async function openServer(page) {
  await page.locator('#home-tab').click();
  await page.locator('#server-list .is-current[data-action="open"]').click();
  await page.waitForFunction(() => !document.querySelector('#operate-panel').hidden && !document.querySelector('#operate-tab').hidden);
}

test('every cue is short, synthesised, distinct and drawn from the documented set', async (t) => {
  const page = await openApp(t);
  assert.deepEqual(await page.evaluate(() => window.seedSounds.names()), CUES, 'the documented cue set');
  const marks = await cuesByName(page);
  for (const name of CUES) assert.notEqual(marks[name], '', `${name} makes sound`);
  assert.equal(new Set(Object.values(marks)).size, CUES.length, 'each cue has its own signature');
  // No third-party audio asset and no media element: the CSP needs no media-src, so nothing is fetched.
  assert.equal(await page.locator('audio, video').count(), 0, 'no media elements');
  const html = await readFile(INDEX, 'utf8');
  assert.equal(/<audio|\.(?:mp3|wav|ogg|m4a)\b/i.test(html), false, 'no bundled audio asset');
  assert.match(html, /default-src 'self'/, 'the existing CSP is unchanged');
  assert.doesNotMatch(html, /media-src/, 'no extra CSP allowance for sound');
});

test('app load, splash and background polling stay silent', async (t) => {
  // A post-update toast or an early error toast can be on screen at load; neither may sound.
  const page = await openApp(t);
  assert.equal(await page.evaluate(() => window.__sound.contexts), 0, 'no audio context on load');
  await page.evaluate(() => { window.seedToast('Updated to Seed Hosting v9.9.9', 'success'); window.seedToast('Something failed', 'error'); });
  assert.deepEqual(await takeNotes(page), [], 'nothing sounds before the user has interacted');
  await arm(page);
  const before = await page.evaluate(() => window.fixture.reads);
  await page.waitForTimeout(3400);
  assert.ok(await page.evaluate(() => window.fixture.reads) >= before + 3, 'polling really ran');
  assert.deepEqual(await takeNotes(page), [], 'no cue from polling, even after the user has interacted');
  // A state change this PC did not cause (another host, a crash recovery) must not fire the lifecycle cues.
  await page.evaluate(() => { window.fixture.state.server.state = 'running'; window.fixture.state.servers[0].state = 'running'; });
  await page.waitForTimeout(1600);
  assert.deepEqual(await takeNotes(page), [], 'no cue from a background state refresh');
});

test('a background state read that fails shows the banner but stays silent', async (t) => {
  const page = await openApp(t);
  const marks = await cuesByName(page);
  await openServer(page);
  await takeNotes(page);
  await page.evaluate(() => { window.fixture.fail.add('getState'); });
  await page.waitForTimeout(2600);
  const shown = await page.evaluate(() => ({ hidden: document.getElementById('error-banner').hidden, panel: document.getElementById('operate-panel').hidden, text: document.getElementById('error-text').textContent, reads: window.fixture.reads }));
  assert.equal(await page.locator('#error-banner').isVisible(), true, 'the failure is shown ' + JSON.stringify(shown));
  assert.deepEqual(await takeNotes(page), [], 'a polling failure is shown, not sounded');
});

test('start and stop play their own cue once for the user’s own action', async (t) => {
  const page = await openApp(t);
  const marks = await cuesByName(page);
  await openServer(page);
  await takeNotes(page);
  await page.locator('#start-server').click();
  await page.waitForFunction(() => window.fixture.state.server.state === 'starting');
  await page.waitForTimeout(600);
  assert.equal(signature(await takeNotes(page)), marks.start, 'starting cue, once');
  await page.waitForTimeout(1600);
  assert.deepEqual(await takeNotes(page), [], 'the starting cue is not repeated by later polls');

  await page.evaluate(() => { window.fixture.state.server.state = 'running'; window.fixture.state.servers[0].state = 'running'; });
  await page.waitForTimeout(1200);
  await takeNotes(page);
  await page.locator('#stop-server').click();
  await page.waitForFunction(() => window.fixture.state.server.state === 'stopping');
  await page.waitForTimeout(600);
  assert.equal(signature(await takeNotes(page)), marks.stop, 'stopped cue, once');
  await page.waitForTimeout(1600);
  assert.deepEqual(await takeNotes(page), [], 'the stopped cue is not repeated by later polls');
});

test('actions map to the documented cue: success, deliberate confirm and finished download', async (t) => {
  const page = await openApp(t);
  const marks = await cuesByName(page);

  await openServer(page);
  await reveal(page, '#create-snapshot');
  await takeNotes(page);
  await page.locator('#create-snapshot').click();
  await page.waitForTimeout(900);
  assert.equal(signature(await takeNotes(page)), marks.success, 'a completed backup chimes success once (toast included)');

  await page.locator('#home-tab').click();
  await takeNotes(page);
  await page.locator('#server-list .server-row button[data-action="delete"]').first().click();
  await page.locator('#server-list .server-row .delete-confirm-go').first().click(); // redesign 3/7: in-app confirmation first
  await page.waitForFunction(() => !document.querySelector('#server-list .server-row'));
  await page.waitForTimeout(500);
  assert.equal(signature(await takeNotes(page)), marks.confirm, 'deleting a server chimes the confirmation cue');
});

test('a finished update download plays the transfer cue once; one already staged at load stays silent', async (t) => {
  const page = await openApp(t);
  const marks = await cuesByName(page);
  await page.evaluate(() => { window.fixture.update = { current: 'test', packaged: false, staged: { version: '9.9.8' } }; });
  await page.locator('#settings-tab').click();
  await page.locator('#settings-cat-app').click();
  await page.waitForFunction(() => !document.getElementById('update-restart').hidden);
  await page.waitForTimeout(300);
  assert.deepEqual(await takeNotes(page), [], 'an update staged by a background check is not announced');

  await page.evaluate(() => { window.fixture.update = { current: 'test', packaged: false, latest: { version: '9.9.9' } }; });
  await page.locator('#settings-cat-appearance').click();
  await page.locator('#settings-cat-app').click();
  await page.waitForFunction(() => !document.getElementById('update-download').hidden);
  await takeNotes(page);
  await page.locator('#update-download').click();
  await page.waitForTimeout(1500);
  assert.deepEqual(await takeNotes(page), [], 'nothing while it downloads');
  await page.evaluate(() => { window.fixture.update = { current: 'test', packaged: false, staged: { version: '9.9.9' } }; });
  await page.waitForFunction(() => !document.getElementById('update-restart').hidden, undefined, { timeout: 5000 });
  await page.waitForTimeout(2800);
  assert.equal(signature(await takeNotes(page)), marks.transfer, 'download finished, heard once across later polls');
});

test('account actions sound through the central table after the directory confirms them', async () => {
  // The account flows need a live directory, so this checks the wiring itself: each confirmed result is followed
  // by the table lookup for its own method, never by an ad-hoc cue name.
  const source = await readFile(new URL('../apps/desktop/accounts.js', import.meta.url), 'utf8');
  for (const method of ['accountFriendSend', 'accountFriendAccept', 'accountSend', 'accountAccept', 'accountStartGroup']) {
    const call = source.indexOf(`window.seedhost.call('${method}'`);
    assert.ok(call > 0, method + ' call');
    const cue = source.indexOf(`window.seedSounds?.action('${method}')`, call);
    assert.ok(cue > call, method + ' sounds after its own call');
    const next = source.indexOf('async function', call);
    assert.ok(next === -1 || cue < next || method === 'accountStartGroup', method + ' sounds inside the same flow');
  }
  assert.doesNotMatch(source, /seedSounds\?\.play\(/, 'accounts use the table, not raw cue names');
});

test('friend requests chime once and a shown error sounds', async (t) => {
  const page = await openApp(t, { fail: ['startServer'] });
  const marks = await cuesByName(page);
  await page.evaluate(() => { window.seedNotifications.setAccount({ configured: true, signedIn: true, username: 'tester', directory: '/fixture/directory', directoryFingerprint: 'f'.repeat(64) }); });
  await takeNotes(page);
  // The first sync after sign-in is the baseline: requests already pending at load are listed, not sounded.
  await page.evaluate(() => { window.seedNotifications.requests([{ id: 'req-0', from: 'bob' }], [{ id: 'inv-0', from: 'bob' }]); });
  await page.waitForTimeout(450);
  assert.deepEqual(await takeNotes(page), [], 'pending requests at load are silent');
  await page.evaluate(() => { window.seedNotifications.requests([{ id: 'req-0', from: 'bob' }, { id: 'req-1', from: 'alice' }], [{ id: 'inv-0', from: 'bob' }]); });
  await page.waitForTimeout(450);
  assert.equal(signature(await takeNotes(page)), marks.receive, 'a new request id sounds');
  await page.evaluate(() => { for (let i = 0; i < 3; i++) window.seedNotifications.requests([{ id: 'req-0', from: 'bob' }, { id: 'req-1', from: 'alice' }], [{ id: 'inv-0', from: 'bob' }]); });
  await page.waitForTimeout(450);
  assert.deepEqual(await takeNotes(page), [], 'refreshes re-reporting the same ids stay silent');
  await page.evaluate(() => { window.seedNotifications.requests([{ id: 'req-0', from: 'bob' }, { id: 'req-1', from: 'alice' }], [{ id: 'inv-0', from: 'bob' }, { id: 'inv-1', from: 'carol' }]); });
  await page.waitForTimeout(450);
  assert.equal(signature(await takeNotes(page)), marks.receive, 'a new hosting invitation sounds');

  await openServer(page);
  await takeNotes(page);
  await page.locator('#start-server').click();
  await page.waitForFunction(() => !document.querySelector('#error-banner').hidden);
  await page.waitForTimeout(600);
  assert.equal(signature(await takeNotes(page)), marks.error, 'a visible error sounds once (banner + failure notification)');
});

test('mute and volume are remembered, and muted actions stay silent', async (t) => {
  const page = await openApp(t);
  await page.locator('#settings-tab').click();
  assert.equal(await page.locator('#sound-enabled').isChecked(), true, 'sounds are on by default');
  assert.equal(await page.locator('#sound-volume').inputValue(), '40', 'modest default volume');
  const marks = await cuesByName(page);
  await page.locator('#sound-volume').fill('80');
  await page.locator('#sound-volume').dispatchEvent('change');
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('seedhost.sounds'))), { enabled: true, volume: 80 }, 'volume is saved as it changes');
  await page.locator('#sound-enabled').uncheck();
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('seedhost.sounds'))), { enabled: false, volume: 80 }, 'mute is saved');
  assert.equal(await page.locator('#sound-volume').isDisabled(), true, 'a muted app greys the volume slider');

  await page.reload();
  await page.waitForFunction(() => !document.body.classList.contains('is-splashing'), undefined, { timeout: 15000 });
  await page.locator('#settings-tab').click();
  assert.equal(await page.locator('#sound-enabled').isChecked(), false, 'mute survives a restart');
  assert.equal(await page.locator('#sound-volume').inputValue(), '80', 'volume survives a restart');

  await openServer(page);
  await takeNotes(page);
  await page.locator('#start-server').click();
  await page.waitForFunction(() => window.fixture.state.server.state === 'starting');
  await page.waitForTimeout(400);
  assert.deepEqual(await takeNotes(page), [], 'muted actions stay silent');

  await page.locator('#settings-tab').click();
  await takeNotes(page);
  await page.locator('#sound-enabled').check();
  await page.waitForTimeout(450);
  assert.equal(signature(await takeNotes(page)), marks.click, 'turning sound back on ticks once');
  await page.locator('#appearance-motion input[value="reduced"]').check();
  await page.waitForTimeout(450);
  assert.equal(signature(await takeNotes(page)), marks.click, 'changing a segmented setting ticks');
});
