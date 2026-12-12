// Visible Electron QA of every screen and state the 0.7.3 features changed: the rename form, the RAM slider, sounds,
// the Bedrock switch, the hosting pill/banner, member edits, hosting invitations, leaving a group and the group's
// shared address. Real renderer (index.html + every renderer script) in a real Electron window, driven through the
// TEST-ONLY deterministic bridge tools/dashboard-fixture-preload.cjs: no backend, network, playit or Minecraft.
// Every state is asserted (layout, contrast, copy, keyboard, busy/disabled/error), and a screenshot is saved for a
// person to look at. tests/desktop-feature-qa.test.mjs runs the same scenarios in the suite.
// Usage: node tools/desktop-feature-qa-check.mjs --profile-root=<absolute disposable dir>
//        (all scenarios at 1000×700 and 1440×900, dark and light; screenshots in <root>/shots)
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { deflateSync, crc32 } from 'node:zlib';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SIZES = [[1000, 700], [1440, 900]];
export const THEMES = ['dark', 'light'];
const PIN = 'c'.repeat(64), BOB = 'e'.repeat(64), OWNER = 'd'.repeat(64);
const HOUR = 3600_000;
// Redesign 2/7: Group/Addresses sit under the Sharing tab and Server/Automation/Storage under the world Settings tab.
// A sub-tab is only on screen while its group is open, so navigation opens the group first (as a person would).
export const SUBTAB_GROUP = { 'peers-tab': 'sharing-tab', 'tunnels-tab': 'sharing-tab', 'server-settings-tab': 'world-settings-tab', 'scheduler-tab': 'world-settings-tab', 'server-files-tab': 'world-settings-tab' };
export async function openTab(page, id) {
  const sub = page.locator('#' + id);
  if (SUBTAB_GROUP[id] && !(await sub.isVisible())) await page.locator('#' + SUBTAB_GROUP[id]).click();
  await sub.click();
}

export async function launch(root, extraArgs = []) {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [...extraArgs, path.join(project, 'tools/dashboard-fixture-main.cjs'), '--profile-root=' + path.join(root, 'profile')], env, cwd: project });
  const page = await app.firstWindow(); page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  return { app, page, errors };
}

/** One QA context per (window size, theme); scenarios drive the fixture through it. */
export function context({ app, page, root, size, theme, log = () => {} }) {
  const qa = {
    app, page, size, theme,
    async reset(mutate) {
      await page.bringToFront();
      await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
      await page.waitForFunction(() => document.querySelector('#splash').hidden);
      await app.evaluate(({ BrowserWindow }, [w, h]) => { const win = BrowserWindow.getAllWindows()[0]; win.setFullScreen(false); if (win.isMaximized()) win.unmaximize(); win.setSize(w, h); }, size);
      await page.waitForFunction(([w]) => Math.abs(innerWidth - w) < 40, size);
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      if (mutate) {
        const f = await page.evaluate(() => window.dashboardFixture.read());
        mutate(f);
        await page.evaluate(f => { window.dashboardFixture.set(f); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('seedhost-account-changed')); }, f);
      }
      await page.waitForTimeout(350);
    },
    async open(id = 'alpha') { await page.locator(`#server-list [data-action="open"][data-id="${id}"]`).first().click(); await page.waitForFunction(() => document.body.classList.contains('in-workspace')); await page.waitForTimeout(250); },
    async tab(id) { await openTab(page, id); await page.waitForTimeout(350); },
    async page_(id) { await openTab(page, id); await page.waitForTimeout(350); },
    async show(selector) { await page.locator(selector).first().evaluate(el => el.scrollIntoView({ block: 'center' })); await page.waitForTimeout(150); },
    async shot(name) {
      if (!root) return null;
      await page.waitForTimeout(150);
      const file = path.join(root, 'shots', `${theme}-${size[0]}x${size[1]}-${name}.png`);
      await mkdir(path.dirname(file), { recursive: true });
      await page.screenshot({ path: file }); log('SCREENSHOT ' + file); return file;
    },
    text: selector => page.locator(selector).first().evaluate(el => el.textContent.replace(/\s+/g, ' ').trim()),
    visible: selector => page.locator(selector).first().isVisible(),
    /** How a value is painted: its colour next to the app's accent (success/link) colour, its size and element. */
    look: selector => page.locator(selector).first().evaluate(el => {
      const probe = document.createElement('span'); probe.style.color = 'var(--accent-text)'; el.append(probe);
      const accent = getComputedStyle(probe).color; probe.remove();
      const leaf = [...el.querySelectorAll('*')].find(n => n.textContent.trim() && !n.children.length) ?? el, s = getComputedStyle(leaf);
      return { colour: s.color, accent, size: parseFloat(s.fontSize), tag: leaf.tagName, button: Boolean(el.closest('button') || el.querySelector('button')) };
    }),
    /** The whole value is on screen: not clipped, not cut short with an ellipsis. */
    whole: selector => page.locator(selector).first().evaluate(el => ({ fits: el.scrollWidth <= el.clientWidth + 1 && [...el.querySelectorAll('*')].every(n => n.scrollWidth <= n.clientWidth + 1 || getComputedStyle(n).display === 'inline'), text: el.textContent.trim() })),
    calls: async method => (await page.evaluate(() => window.dashboardFixture.read().calls)).filter(c => c.method === method),
    /** Layout + contrast audit: nothing visible is clipped (unless it ellipsises on purpose), outside the window or
     * low-contrast. `contrast` maps selectors to the minimum ratio for their text. */
    async audit({ clip = [], contrast = {} }) {
      const problems = await page.evaluate(({ clip, contrast }) => {
        const out = [];
        const parse = value => {
          let m = /rgba?\(([^)]+)\)/.exec(value);
          if (m) { const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; }
          m = /color\(srgb ([^)]+)\)/.exec(value);
          if (m) { const p = m[1].split(/[ /]+/).filter(Boolean).map(Number); return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1]; }
          return [0, 0, 0, 0];
        };
        const over = (top, under) => { const a = top[3] + under[3] * (1 - top[3]); if (!a) return [0, 0, 0, 0]; return [0, 1, 2].map(i => (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / a).concat(a); };
        const background = el => {
          const layers = [];
          for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c[3] > 0) { layers.push(c); if (c[3] >= 1) break; } }
          let colour = [255, 255, 255, 1]; for (const layer of layers.reverse()) colour = over(layer, colour); return colour;
        };
        const lum = c => { const [r, g, b] = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
        const shown = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
        for (const selector of clip) for (const el of document.querySelectorAll(selector)) {
          if (!shown(el) || el.classList.contains('sr-only')) continue;
          const r = el.getBoundingClientRect();
          if (r.left < -1 || r.right > innerWidth + 1) out.push(`${selector} is outside the window (${Math.round(r.left)}..${Math.round(r.right)} of ${innerWidth})`);
          if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow !== 'ellipsis' && getComputedStyle(el).overflowX !== 'auto') out.push(`${selector} clips "${el.textContent.trim().slice(0, 50)}"`);
        }
        for (const [selector, min] of Object.entries(contrast)) for (const el of document.querySelectorAll(selector)) {
          if (!shown(el) || !el.textContent.trim() && el.tagName !== 'INPUT') continue;
          const fg = parse(getComputedStyle(el).color), bg = background(el), value = ratio(over(fg, bg), bg);
          if (value < min) out.push(`${selector} "${(el.value ?? el.textContent).trim().slice(0, 40)}" contrast ${value.toFixed(2)} < ${min}`);
        }
        return out;
      }, { clip, contrast });
      assert.deepEqual(problems, [], `layout/contrast at ${theme} ${size.join('×')}`);
    },
  };
  return qa;
}

// ------------------------------------------------------------------ fixture states
const groupWorld = (f, { role = 'member', hosting = null } = {}) => {
  f.state.relay = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true };
  f.state.server.group = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true, endpoint: { host: '192.168.1.5', port: 8443 } };
  f.state.servers[0].group = { fingerprint: PIN, parkOnStop: true };
  f.state.servers[0].publicJoinAddress = null; // a group's address is the group's shared one (set per scenario)
  f.state.server.bedrock = { supported: true, enabled: false };
  f.responses = { ...(f.responses ?? {}), groupRecoveryStatus: { value: { serverId: 'alpha', groupFingerprint: PIN, admission: null, remote: null } } };
  if (role === 'owner') {
    f.friends = { members: [{ name: 'You', fingerprint: f.state.deviceId, you: true }, { name: 'Bob', fingerprint: BOB }], canManage: true, owner: f.state.deviceId, custody: 'parked', holder: null };
  } else {
    f.state.server.ownership = { state: 'transferred', owner: PIN };
    f.friends = { members: [{ name: 'You', fingerprint: f.state.deviceId, you: true }, { name: 'Bob', fingerprint: BOB }], canManage: false, owner: OWNER, custody: 'parked', holder: null };
  }
  f.relayStatus = { owner: PIN, state: 'owned', generation: 4, snapshotId: 'alpha-backup', pendingTarget: null, ownerName: null, pendingName: null, hosting: null, pendingStart: false, holderEndpoint: null, stuckHosting: null };
  if (hosting === 'bob' || hosting === 'bob-offline') {
    f.relayStatus = { ...f.relayStatus, owner: BOB, state: 'transferred', ownerName: 'Bob', hosting: true };
    // Bob holds the world he hosts, so the Multi-host tab agrees with the header (as the real relay reports it).
    f.friends = { ...f.friends, custody: 'held', holder: 'Bob' };
    f.responses.groupHostingOverview = { value: [{ serverId: 'alpha', hosting: true, holder: BOB, holderName: 'Bob', holderIsThisPc: false }] };
    f.responses.groupHostStats = hosting === 'bob-offline' ? { error: 'Bob’s PC did not answer.' } : { value: { serverId: 'alpha', hosting: true, holderName: 'Bob', holderIsThisPc: false, hostingForMs: 65 * 60_000, endpoint: { address: 'friends-smp.joinmc.link' }, statsAgeMs: 1000,
      stats: { cpuPercent: 23.4, memoryUsedMiB: 9011, memoryTotalMiB: 16_000, serverMemoryMiB: 3020, playersOnline: 3, playersMax: 20, uptimeSeconds: 3700 } } };
  } else f.responses.groupHostingOverview = { value: [{ serverId: 'alpha', hosting: false, holder: null, holderName: null, holderIsThisPc: false }] };
  return f;
};
const solo = f => { f.state.server.bedrock = { supported: true, enabled: false }; return f; };
const memoryPc = (gb, xmx = '2G') => f => { solo(f); f.state.system = { totalMemoryMiB: gb * 1024 }; f.state.server.profile.args = ['-Xmx' + xmx, '-jar', 'server.jar', 'nogui']; f.serverMap.alpha.profile.args = f.state.server.profile.args; };
/** AudioContext stand-in: counts every note the app would play. */
const listen = page => page.evaluate(() => {
  window.qaNotes = 0;
  class FakeAudio { constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
    createGain() { return { gain: { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() { window.qaNotes++; return { type: '', frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} }; }
    resume() { return Promise.resolve(); } }
  window.AudioContext = FakeAudio; window.webkitAudioContext = FakeAudio;
});
const notes = page => page.evaluate(() => window.qaNotes);

/** A group world this PC has nothing to recover for shows no recovery line, and never the journal jargon. */
const noRecoveryJargon = async qa => {
  assert.equal(await qa.page.locator('#group-recovery-status').isHidden(), true, 'nothing to recover: no recovery line under the header');
  assert.doesNotMatch(await qa.page.evaluate(() => document.body.innerText), /recovery journal|acknowledged local hosting|identifier was guessed|recovery evidence/i, 'no internal recovery jargon');
};
const HEADER_CLIP = ['#server-name', '#server-status', '.server-identity-actions .button', '#rename-server-form label', '#rename-server-hint', '#rename-server-count', '#rename-server-error', '#rename-server-form .button'];
const READ = { '#rename-server-input': 4.5, '#rename-server-form label': 4.5, '#rename-server-hint': 3.5, '#rename-server-error': 3.5 };

/** A generated stand-in picture (no real person): a gradient with a light head-and-shoulders silhouette, as PNG. */
function portrait(from, to, width = 96, height = width, silhouette = true) {
  const row = width * 3 + 1, raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const t = (x / width + y / height) / 2, s = Math.min(width, height);
    const person = silhouette && (Math.hypot(x - width / 2, y - height * 0.4) < s * 0.19 || Math.hypot((x - width / 2) * 0.75, y - height * 1.02) < s * 0.36);
    for (let c = 0; c < 3; c++) raw[y * row + 1 + x * 3 + c] = person ? 236 : Math.round(from[c] * (1 - t) + to[c] * t);
  }
  const chunk = (type, data) => { const head = Buffer.alloc(4); head.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0); return Buffer.concat([head, body, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const photoUrl = bytes => 'data:image/png;base64,' + bytes.toString('base64');
const PORTRAIT_A = photoUrl(portrait([47, 111, 214], [123, 85, 217])), PORTRAIT_B = photoUrl(portrait([22, 143, 138], [100, 128, 44]));
const LANDSCAPE = portrait([207, 85, 43], [168, 119, 12], 640, 400);
const PROFILE_LOOKS = { pugsy: { username: 'pugsy', color: 'ocean', bio: 'Redstone tinkerer · hosting Fridays', photo: PORTRAIT_A },
  envo_sloth: { username: 'envo_sloth', color: 'teal', bio: 'Builds castles', photo: PORTRAIT_B }, dave_digs: { username: 'dave_digs', color: 'gold', bio: '', photo: null },
  bob: { username: 'bob', color: 'violet', bio: '', photo: PORTRAIT_B } };
const profileAccount = f => {
  f.accountStatus = { configured: true, signedIn: true, online: true, username: 'pugsy', detail: 'Signed in · accounts.seedhost.example' };
  f.accountFriends = [{ username: 'envo_sloth', since: 1720000000000 }, { username: 'bob_builder', since: 1720000000000 }];
  f.accountFriendRequests = [{ id: '11111111-2222-4333-8444-555555555555', from: 'dave_digs', expiresAt: Date.now() + 100 * HOUR }];
  f.accountRequests = [{ id: '66666666-7777-4888-9999-000000000000', from: 'envo_sloth', group: 'envo_sloth’s group', sentAt: Date.now() - HOUR, expiresAt: Date.now() + 23 * HOUR, controlEndpoint: { host: '100.64.0.7', port: 47625, privateRoute: true } }];
  f.accountProfiles = structuredClone(PROFILE_LOOKS);
  return f;
};
const PROFILE_CLIP = ['#profile-card-name', '#profile-card-bio', '#profile-look-note', '#profile-dialog .field-help', '#profile-dialog .button', '#profile-dialog .text-button', '#profile-dialog label', '#profile-dialog .profile-field-label', '#profile-colors'];
const PROFILE_READ = { '#profile-card-name': 4.5, '#profile-card-bio': 4.5, '#profile-dialog .profile-field-label': 4.5, '#profile-dialog h2': 4.5, '#profile-dialog .field-help': 3.5, '#profile-bio': 4.5, '#profile-look-note': 4.5 };
const profileFits = async qa => {
  // The sheet slides in (translateX 24px → 0): measure where it comes to rest, not a frame of its entrance.
  await qa.page.locator('#profile-dialog').evaluate(d => Promise.all(d.getAnimations().map(a => a.finished.catch(() => null))));
  const fit = await qa.page.locator('#profile-dialog').evaluate(d => { const r = d.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, sideways: d.scrollWidth > d.clientWidth + 1 }; });
  assert.ok(fit.left >= 0 && fit.right <= qa.size[0] && fit.top >= 0 && fit.bottom <= qa.size[1], 'the Profile page fits in the window: ' + JSON.stringify(fit));
  assert.equal(fit.sideways, false, 'no sideways scrolling in Profile');
};

// ------------------------------------------------------------------ scenarios
export const SCENARIOS = [
  { name: 'rename-solo', async run(qa) {
    const { page } = qa;
    await qa.reset(solo); await qa.open();
    assert.equal(await page.locator('#server-name.is-renamable').isVisible(), true, 'a solo world can be renamed by clicking its name');
    await page.locator('#server-name').click();
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'rename-server-input', 'the name box takes focus');
    await page.keyboard.press('End'); await page.keyboard.type(' Two');
    const geometry = await page.evaluate(() => {
      const box = id => { const r = document.getElementById(id).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width }; };
      const label = document.querySelector('#rename-server-form label').getBoundingClientRect(), input = box('rename-server-input');
      const style = getComputedStyle(document.getElementById('rename-server-input'));
      return { label: { top: label.top, bottom: label.bottom }, input, save: box('rename-server-save'), cancel: box('rename-server-cancel'), hintShown: document.getElementById('rename-server-hint').getClientRects().length > 0,
        value: document.getElementById('rename-server-input').value, padding: parseFloat(style.paddingLeft) + parseFloat(style.paddingRight), focusRing: style.boxShadow !== 'none' || style.outlineStyle !== 'none', textWidth: (() => { const c = document.createElement('canvas').getContext('2d'); c.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`; return c.measureText(document.getElementById('rename-server-input').value).width; })() };
    });
    assert.equal(geometry.value, 'Mossy Hollow Two');
    assert.ok(geometry.input.width >= 200, `the name box is wide enough to read (${Math.round(geometry.input.width)} px)`);
    assert.ok(geometry.input.width - geometry.padding >= geometry.textWidth, 'the whole typed name is visible');
    assert.ok(geometry.label.bottom <= geometry.input.top + 1, 'the label sits above the box');
    assert.ok((geometry.save.top < geometry.input.bottom && geometry.save.left >= geometry.input.right - 1) || geometry.save.top >= geometry.input.bottom - 1, 'Save sits beside the box (or under it in a narrow header), never over it');
    assert.ok(geometry.cancel.left >= geometry.save.right - 1 && Math.abs(geometry.cancel.top - geometry.save.top) < 2, 'Save and Cancel stay together on one row');
    assert.equal(geometry.hintShown, false, 'no group hint for a solo world');
    assert.equal(geometry.focusRing, true, 'focus is visible on the name box');
    assert.match(await qa.text('#rename-server-count'), /^\d+ characters? left$/);
    await qa.audit({ clip: HEADER_CLIP, contrast: READ });
    await qa.shot('rename-solo-typing');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#rename-server-form').isHidden(), true, 'Escape cancels');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'server-name', 'focus returns to the server name');
    assert.equal((await qa.calls('renameServer')).length, 0, 'Escape saves nothing');
    assert.equal(await qa.text('#server-name'), 'Mossy Hollow');
    await page.locator('#server-name').click();
    await page.locator('#rename-server-input').fill('Mossy Hollow Two'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#rename-server-form').hidden);
    assert.deepEqual((await qa.calls('renameServer')).map(c => c.payload), [{ id: 'alpha', name: 'Mossy Hollow Two' }], 'Enter saves');
    await page.waitForFunction(() => document.querySelector('#server-name').textContent === 'Mossy Hollow Two');
    await qa.shot('rename-solo-saved');
  } },
  { name: 'rename-limits-and-errors', async run(qa) {
    const { page } = qa;
    await qa.reset(solo); await qa.open();
    await page.locator('#server-name').click();
    await page.locator('#rename-server-input').fill('');
    await page.keyboard.press('Enter');
    assert.match(await qa.text('#rename-server-error'), /Enter a name/);
    assert.equal(await page.locator('#rename-server-input').getAttribute('aria-invalid'), 'true');
    // 60 accented letters are 120 bytes: the app refuses names over 100 bytes, so say so before saving.
    await page.locator('#rename-server-input').fill('é'.repeat(60));
    assert.match(await qa.text('#rename-server-count'), /too long/i);
    assert.equal(await page.locator('#rename-server-save').isDisabled(), true, 'an over-long name cannot be saved');
    await page.locator('#rename-server-input').fill('x'.repeat(100));
    assert.match(await qa.text('#rename-server-count'), /^0 characters left$/);
    assert.equal(await page.locator('#rename-server-input').getAttribute('maxlength'), '100');
    await page.locator('#rename-server-input').fill('Taken name');
    await page.evaluate(() => window.dashboardFixture.set({ fail: 'renameServer' }));
    await page.locator('#rename-server-save').click();
    await page.waitForFunction(() => /TEST failure for renameServer/.test(document.querySelector('#rename-server-error').textContent));
    assert.equal(await page.locator('#rename-server-form').isVisible(), true, 'the form stays open with the error');
    assert.match(await qa.text('#error-text'), /^Couldn’t rename the server: /, 'no raw method name in the banner');
    assert.equal(await page.locator('#rename-server-input').inputValue(), 'Taken name', 'the typed name is kept');
    await qa.audit({ clip: HEADER_CLIP, contrast: READ });
    await qa.shot('rename-error');
    // The form belongs to one world: opening another world closes it, so a typed name never renames the wrong one.
    await page.evaluate(() => window.dashboardFixture.set({ fail: null }));
    await page.locator('#home-tab').click(); await qa.open('bravo');
    assert.equal(await page.locator('#rename-server-form').isHidden(), true, 'switching worlds closes the rename form');
    assert.equal((await qa.calls('renameServer')).some(c => c.payload?.id === 'bravo'), false);
  } },
  { name: 'rename-group-owner', async run(qa) {
    const { page } = qa;
    await qa.reset(f => groupWorld(f, { role: 'owner' })); await qa.open();
    await page.locator('#server-name.is-renamable').waitFor();
    await page.locator('#server-name').click();
    const hint = await qa.text('#rename-server-hint');
    assert.match(hint, /Everyone in .*hosting group/i);
    assert.doesNotMatch(hint, /only the group owner/i, 'only the owner sees this form: no rule they already meet');
    const layout = await page.evaluate(() => { const l = document.querySelector('#rename-server-form label').getBoundingClientRect(), h = document.getElementById('rename-server-hint'), r = h.getBoundingClientRect(), i = document.getElementById('rename-server-input').getBoundingClientRect();
      return { hintBelowLabel: r.top >= l.bottom - 1, inputBelowHint: i.top >= r.bottom - 1, hintColour: getComputedStyle(h).color, labelColour: getComputedStyle(document.querySelector('#rename-server-form label')).color, hintSize: parseFloat(getComputedStyle(h).fontSize), labelSize: parseFloat(getComputedStyle(document.querySelector('#rename-server-form label')).fontSize) }; });
    assert.equal(layout.hintBelowLabel, true, 'the hint has its own line under the label');
    assert.equal(layout.inputBelowHint, true);
    assert.notEqual(layout.hintColour, layout.labelColour, 'the hint is muted, not label text');
    assert.ok(layout.hintSize <= layout.labelSize);
    await qa.audit({ clip: HEADER_CLIP, contrast: READ });
    await noRecoveryJargon(qa);
    await qa.shot('rename-group-owner');
  } },
  { name: 'rename-group-member', async run(qa) {
    await qa.reset(f => groupWorld(f, { role: 'member' })); await qa.open();
    await qa.page.waitForTimeout(500);
    assert.equal(await qa.page.locator('#server-name.is-renamable').count(), 1, 'confirmed group members can rename inline');
    await qa.page.locator('#server-name').click();
    assert.equal(await qa.page.locator('#rename-server-form').isVisible(), true);
    await qa.page.keyboard.press('Escape');
    await qa.audit({ clip: HEADER_CLIP, contrast: {} });
    await qa.shot('rename-group-member');
  } },
  { name: 'ram-zones-16gb', async run(qa) {
    const { page } = qa;
    await qa.reset(memoryPc(16)); await qa.open(); await qa.tab('server-settings-tab'); await qa.show('#server-memory-card');
    for (const [mib, zone] of [[1024, 'low'], [4096, 'good'], [12288, 'high'], [16384, 'high']]) {
      await page.locator('#settings-memory-slider').fill(String(mib));
      assert.equal(await page.locator('#settings-memory-zone').getAttribute('data-zone'), zone, `${mib} MiB is ${zone}`);
      await qa.audit({ clip: ['#server-memory-card .ram-preset', '#settings-memory-value', '#settings-memory-zone', '#settings-memory-help'], contrast: { '#settings-memory-zone': 3, '#settings-memory-value': 3 } });
      await qa.shot('ram-16gb-' + zone + '-' + mib);
    }
    assert.equal(await page.locator('#settings-memory-slider').getAttribute('max'), '16384', 'the slider ends at this PC’s memory');
  } },
  { name: 'ram-4gb-pc', async run(qa) {
    const { page } = qa;
    await qa.reset(memoryPc(4)); await qa.open(); await qa.tab('server-settings-tab'); await qa.show('#server-memory-card');
    const zones = await page.evaluate(() => { const s = getComputedStyle(document.getElementById('settings-memory-slider')); return { low: parseFloat(s.getPropertyValue('--ram-low-end')), high: parseFloat(s.getPropertyValue('--ram-high-start')) }; });
    assert.ok(zones.high - zones.low >= 8, `the recommended (green) band is visible on a 4 GB PC (${zones.low}%..${zones.high}%)`);
    assert.equal(await page.locator('#settings-memory-zone').getAttribute('data-zone'), 'good');
    for (const gb of [6, 8, 12]) assert.equal(await page.locator(`#settings-memory-presets [data-ram="${gb * 1024}"]`).isDisabled(), true, `${gb} GB is more than this PC has`);
    await qa.shot('ram-4gb-settings');
    await page.locator('#nav-setup').click(); await page.locator('[data-setup-step="runtime"]').click(); await page.waitForTimeout(300);
    const setup = await page.evaluate(() => { const s = getComputedStyle(document.getElementById('setup-runtime-memory')); return { max: document.getElementById('setup-runtime-memory').max, low: parseFloat(s.getPropertyValue('--ram-low-end')), high: parseFloat(s.getPropertyValue('--ram-high-start')) }; });
    assert.equal(setup.max, '4096');
    assert.ok(setup.high - setup.low >= 8, 'the setup guide shows the green band too');
    await qa.audit({ clip: ['#setup-memory-value', '#setup-memory-zone', '.ram-presets[data-ram-target="setup-runtime-memory"] .ram-preset'], contrast: { '#setup-memory-zone': 3 } });
    await qa.shot('ram-4gb-setup-guide');
    await page.keyboard.press('Escape');
  } },
  { name: 'ram-8gb-above-cap', async run(qa) {
    const { page } = qa;
    await qa.reset(memoryPc(8, '12G')); await qa.open(); await qa.tab('server-settings-tab'); await qa.show('#server-memory-card');
    assert.match(await qa.text('#settings-memory-value'), /^12 GB/, 'the readout shows what is configured, not the clamped slider');
    assert.match(await qa.text('#settings-memory-zone'), /more than this PC has/i);
    assert.equal(await page.locator('#settings-memory-value').evaluate(el => el.classList.contains('is-over')), true, 'the over-cap readout is shown as a problem');
    assert.equal(await page.locator('#settings-memory-presets .is-selected').count(), 0, 'no preset claims to be the configured 12 GB');
    assert.match(await qa.text('#settings-memory-feedback'), /Configured: 12 GB, more than this PC has/);
    assert.equal(await page.locator('#settings-memory-save').isEnabled(), true, 'saving a smaller amount is offered');
    await qa.audit({ clip: ['#settings-memory-value', '#settings-memory-zone', '#settings-memory-feedback'], contrast: { '#settings-memory-zone': 3 } });
    await qa.shot('ram-8gb-above-cap');
    await page.locator('#settings-memory-presets [data-ram="4096"]').click();
    assert.match(await qa.text('#settings-memory-value'), /^4 GB/);
    assert.equal(await page.locator('#settings-memory-zone').getAttribute('data-zone'), 'good');
  } },
  { name: 'ram-32gb-pc', async run(qa) {
    await qa.reset(memoryPc(32)); await qa.open(); await qa.tab('server-settings-tab'); await qa.show('#server-memory-card');
    assert.equal(await qa.page.locator('#settings-memory-slider').getAttribute('max'), '32768');
    assert.match(await qa.text('#settings-memory-help'), /This PC has 32 GB/);
    await qa.audit({ clip: ['#settings-memory-value', '#settings-memory-zone', '#server-memory-card .ram-preset'], contrast: { '#settings-memory-zone': 3 } });
    await qa.shot('ram-32gb-settings');
  } },
  { name: 'sounds-settings', async run(qa) {
    const { page } = qa;
    await qa.reset(); await listen(page);
    await page.waitForTimeout(600);
    assert.equal(await notes(page), 0, 'no sound on load');
    // Armed by a real click, a background refresh the user did not ask for is still silent.
    await page.locator('#home-panel h1').click();
    await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('seedhost-account-changed')); });
    await page.waitForTimeout(600);
    assert.equal(await notes(page), 0, 'no sound on a background refresh');
    await qa.page_('settings-tab'); await qa.show('#sound-enabled');
    await qa.audit({ clip: ['#sound-volume-value', 'label[for="sound-volume"]'], contrast: { 'label[for="sound-volume"]': 4.5, '#sound-volume-value': 3 } });
    await qa.shot('sounds-on');
    await page.locator('label[for="sound-enabled"]').click();
    assert.equal(await page.locator('#sound-volume').isDisabled(), true);
    const dimmed = await page.evaluate(() => { let o = 1; for (let n = document.getElementById('sound-volume-value'); n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return o; });
    assert.ok(dimmed < 0.8, 'with sounds off the volume control reads as disabled, readout included');
    const before = await notes(page);
    await page.evaluate(() => window.seedSounds.action('startServer'));
    assert.equal(await notes(page), before, 'no sound with sounds off');
    await qa.shot('sounds-off');
    await page.locator('label[for="sound-enabled"]').click();
    assert.ok(await notes(page) > before, 'turning sounds back on ticks once');
  } },
  { name: 'bedrock-states', async run(qa) {
    const { page } = qa;
    const bedrock = async (value, name, extra = {}) => {
      await qa.reset(f => { solo(f); f.state.server.bedrock = value; Object.assign(f, extra); });
      await qa.open(); await qa.tab('server-settings-tab'); await qa.show('#server-bedrock-card');
      await qa.audit({ clip: ['#settings-bedrock-help', '#settings-bedrock-feedback', '#settings-bedrock-address code', '#server-bedrock-card .setting-label'], contrast: { '#settings-bedrock-help': 3.5, '#server-bedrock-card .setting-label': 4.5, '#settings-bedrock-address code': 3 } });
      await qa.shot('bedrock-' + name);
    };
    await bedrock({ supported: false, enabled: false, reason: 'Bedrock players need a Paper, Purpur, Fabric or NeoForge server.' }, 'unsupported-loader');
    assert.equal(await page.locator('#settings-bedrock-switch').isDisabled(), true);
    assert.match(await qa.text('#settings-bedrock-help'), /need a Paper, Purpur, Fabric or NeoForge server/);
    await bedrock({ supported: true, enabled: false }, 'off');
    assert.match(await qa.text('#settings-bedrock-help'), /^Off\./);
    await bedrock({ supported: true, enabled: true, port: 19132 }, 'on-no-address');
    assert.doesNotMatch(await qa.text('#settings-bedrock-help'), /below/, 'never points at an address that is not shown');
    assert.equal(await page.locator('#settings-bedrock-address').isHidden(), true);
    await bedrock({ supported: true, enabled: true, port: 19133, public: { address: 'bedrock.joinmc.link', port: 41234 } }, 'on-with-address');
    assert.equal(await page.locator('#settings-bedrock-address').isVisible(), true);
    assert.match(await qa.text('#settings-bedrock-address'), /bedrock\.joinmc\.link.*41234/);
    await bedrock({ supported: true, enabled: false }, 'installing-before', { holdCalls: ['setBedrock'] });
    await page.locator('#settings-bedrock-switch').click({ force: true });
    await page.waitForFunction(() => window.dashboardFixture.read().heldCalls?.setBedrock);
    try {
      const help = await qa.text('#settings-bedrock-help');
      assert.doesNotMatch(help, /^Off\./, 'while installing the help does not say Off');
      assert.doesNotMatch(help, /Stop the server/, 'a stopped server is not told to stop while it installs');
      assert.match(await qa.text('#settings-bedrock-feedback'), /Downloading and checking Geyser and Floodgate/);
      assert.equal(await page.locator('#settings-bedrock-switch').isDisabled(), true, 'busy switch is disabled');
      assert.doesNotMatch(await qa.text('#settings-memory-feedback'), /Stop this owned server/, 'busy is not reported as running');
      await qa.shot('bedrock-installing');
    } finally { await page.evaluate(() => window.dashboardFixture.releaseCall('setBedrock')); }
    await page.waitForFunction(() => /next start/.test(document.querySelector('#settings-bedrock-feedback').textContent));
    await bedrock({ supported: true, enabled: false }, 'error-before', { fail: 'setBedrock' });
    await page.locator('#settings-bedrock-switch').click({ force: true });
    await page.waitForFunction(() => /Not changed/.test(document.querySelector('#settings-bedrock-feedback').textContent));
    assert.equal(await page.locator('#settings-bedrock-switch').isChecked(), false, 'the switch returns to Off');
    assert.match(await qa.text('#error-text'), /^Couldn’t change Bedrock players: /, 'no raw method name in the banner');
    await qa.shot('bedrock-error');
  } },
  { name: 'bedrock-setup-guide', async run(qa) {
    const { page } = qa;
    await qa.reset(solo); await qa.open();
    await page.locator('#nav-setup').click(); await page.locator('[data-setup-step="address"]').click(); await page.waitForTimeout(300);
    await qa.show('#setup-bedrock');
    const gap = await page.evaluate(() => { const s = document.getElementById('setup-bedrock').getBoundingClientRect(), n = document.querySelector('.setup-address-fine').getBoundingClientRect(); return n.top - s.bottom; });
    assert.ok(gap >= 8, `the Bedrock block and the fine print below it are separated (${gap}px)`);
    await qa.audit({ clip: ['#setup-bedrock-help', '#setup-bedrock .setting-label'], contrast: { '#setup-bedrock .setting-label': 4.5, '#setup-bedrock-help': 3.5 } });
    await qa.shot('bedrock-setup-guide');
    await page.keyboard.press('Escape');
  } },
  { name: 'hosting-this-pc', async run(qa) {
    const { page } = qa;
    await qa.reset(f => { groupWorld(f, { role: 'owner' }); f.state.server.state = 'running'; f.state.server.processAlive = true; f.state.servers[0].state = 'running'; });
    await page.locator('#server-list .hosting-indicator.is-here').waitFor();
    assert.equal(await qa.text('#server-list .server-row[data-server-id="alpha"] .hosting-label'), 'Running on this PC');
    await qa.audit({ clip: ['#server-list .hosting-indicator', '#server-list .server-card-meta'], contrast: { '#server-list .hosting-indicator': 3 } });
    await qa.shot('hosting-this-pc-home');
    await qa.open();
    assert.equal(await qa.text('#server-status'), 'Hosting', 'the header agrees: this PC is hosting');
    assert.equal(await page.locator('#hosted-elsewhere').isHidden(), true);
    await qa.shot('hosting-this-pc-server');
  } },
  { name: 'hosting-another-member', async run(qa) {
    const { page } = qa;
    await qa.reset(f => { groupWorld(f, { role: 'member', hosting: 'bob' }); f.state.servers[0].publicJoinAddress = { address: 'friends-smp.joinmc.link', reachability: 'unverified', source: 'playit', targetServerId: 'alpha', shared: true, hosting: true }; });
    await page.locator('#server-list .hosting-indicator.is-elsewhere').waitFor({ timeout: 10000 });
    assert.equal(await qa.text('#server-list .server-row[data-server-id="alpha"] .hosting-label'), 'Hosted by Bob');
    const readiness = await qa.text('#server-list .server-row[data-server-id="alpha"] .server-address-readiness');
    assert.doesNotMatch(readiness, /Start the server/, 'Home does not ask you to start a world Bob is hosting');
    assert.match(readiness, /Bob is hosting/);
    await qa.audit({ clip: ['#server-list .hosting-indicator', '#server-list .server-card-meta', '#server-list .server-address-readiness'], contrast: { '#server-list .hosting-indicator': 3, '#server-list .server-address-readiness': 3.5 } });
    await qa.shot('hosting-bob-home');
    await qa.open();
    await page.locator('#hosted-elsewhere-updated').filter({ hasText: /^Live/ }).waitFor({ timeout: 10000 });
    assert.equal(await qa.text('#server-status'), 'Hosted by Bob');
    assert.notEqual(await qa.text('#overview-players'), 'Offline', 'the overview does not call a world Bob is hosting offline');
    assert.equal(await page.locator('#start-server').isDisabled(), true, 'Start is not offered while Bob hosts');
    assert.equal(await qa.text('#server-action-hint'), 'Bob is hosting right now; you can host after they stop.');
    // Redesign 3/7: on Overview the Performance card shows the host's numbers; the strip's quick stats show on the other tabs.
    await openTab(page, 'console-tab');
    assert.equal(await page.evaluate(() => new Set([...document.querySelectorAll('#hosted-elsewhere-stats .metric')].map(m => Math.round(m.getBoundingClientRect().top))).size), 1, 'the five live stats sit on one row, so the banner does not push the page down');
    await qa.audit({ clip: ['#hosted-elsewhere strong', '#hosted-elsewhere dd', '#hosted-elsewhere dt', '#hosted-elsewhere-updated', '#server-status'], contrast: { '#hosted-elsewhere dd': 4.5, '#hosted-elsewhere dt': 3.5, '#hosted-elsewhere strong': 4.5, '#hosted-elsewhere-updated': 3.5 } });
    await openTab(page, 'operate-tab');
    const address = await qa.whole('#header-address-value');
    assert.equal(address.text, 'friends-smp.joinmc.link');
    assert.equal(address.fits, true, 'the join address is shown in full, never cut off with “…”');
    const oneLine = await page.waitForFunction(() => document.querySelector('#header-address-value')?.getClientRects().length === 1, null, { timeout: 3000 }).then(() => true, () => false);
    assert.equal(oneLine, true, 'a typical playit address fits on one line, not split at its hyphen');
    assert.doesNotMatch(await qa.text('#tick-health-detail'), /Start the server/, 'Tick health does not ask you to start a world Bob is hosting');
    assert.match(await qa.text('#tick-health-detail'), /Bob is hosting/);
    assert.notEqual(await qa.text('#tick-health-badge'), 'Offline');
    assert.equal(await qa.text('#performance-cpu'), 'Unavailable');
    const missing = await qa.look('#performance-cpu');
    assert.notEqual(missing.colour, missing.accent, 'a missing measurement is not painted in the success colour');
    assert.ok(missing.size <= 16, `a missing measurement is not a big headline value (${missing.size}px)`);
    await qa.shot('hosting-bob-server');
    await qa.show('#tick-health-detail'); await qa.shot('hosting-bob-performance');
    await qa.tab('tunnels-tab');
    const scope = await qa.text('#tunnels-scope');
    const scopeHint = (await page.locator('#tunnels-scope').getAttribute('data-hint')) || '';
    assert.doesNotMatch(scope, /Each server has its own Playit address|do not follow multi-host handoffs/, 'the Tunnels intro does not contradict the group address');
    assert.match(scope, /Group worlds share one address/);
    assert.match(scopeHint, /own address below.*whoever hosts/);
    assert.equal(await qa.text('#public-title'), 'Hosted by Bob', 'Tunnels agrees: not “Resting with the group”');
    assert.doesNotMatch(await qa.text('#public-detail'), /Nobody is hosting/);
    // A member sees the group's one shared address in the group panel too (only a remote world's shared address reaches this PC).
    assert.equal(await qa.text('#group-address-value'), 'friends-smp.joinmc.link');
    await qa.shot('hosting-bob-tunnels');
  } },
  { name: 'hosting-nobody', async run(qa) {
    const { page } = qa;
    await qa.reset(f => groupWorld(f, { role: 'member' }));
    await page.locator('#server-list .server-row[data-server-id="alpha"] .hosting-indicator.is-stopped').waitFor();
    assert.equal(await qa.text('#server-list .server-row[data-server-id="alpha"] .hosting-label'), 'Stopped');
    await qa.shot('hosting-nobody-home');
    await qa.open();
    assert.equal(await qa.text('#server-status'), 'Stopped');
    assert.equal(await page.locator('#hosted-elsewhere').isHidden(), true);
    await noRecoveryJargon(qa);
    assert.equal(await page.locator('#start-server').isEnabled(), true);
    await qa.shot('hosting-nobody-server');
  } },
  { name: 'hosting-host-offline', async run(qa) {
    const { page } = qa;
    await qa.reset(f => groupWorld(f, { role: 'member', hosting: 'bob-offline' })); await page.waitForTimeout(400); await qa.open();
    await page.locator('#hosted-elsewhere-message').filter({ hasText: /unavailable/ }).waitFor({ timeout: 10000 });
    assert.equal(await qa.text('#hosted-elsewhere-updated'), 'Stats unavailable');
    assert.notEqual(await qa.text('#overview-players'), 'Offline', 'the overview does not call a world Bob is hosting offline');
    assert.equal(await qa.text('#header-address-value'), 'No public address', 'members without a group address see muted missing address in the header bubble');
    const none = await qa.look('#header-address-value');
    assert.notEqual(none.colour, none.accent, 'a missing address is muted, not the success/link colour');
    assert.equal(await page.locator('#hosted-elsewhere-stats').isHidden(), true, 'no stale numbers when the host does not answer');
    assert.equal(await page.locator('#start-server').isDisabled(), true);
    await qa.audit({ clip: ['#hosted-elsewhere strong', '#hosted-elsewhere-updated', '#hosted-elsewhere-message'], contrast: { '#hosted-elsewhere-message': 3.5, '#hosted-elsewhere-updated': 3 } });
    await qa.shot('hosting-host-offline');
  } },
  { name: 'member-edits', async run(qa) {
    const { page } = qa;
    await qa.reset(f => { groupWorld(f, { role: 'member' }); f.state.server.mods = { server: [{ name: 'Lithium.jar', size: 2048 }], client: [] }; });
    await qa.open(); await qa.tab('mods-tab');
    await page.waitForFunction(() => !document.querySelector('#add-server-mods').disabled);
    assert.match(await qa.text('#group-edit-hint'), /Shared with your hosting group/);
    assert.match((await page.locator('#group-edit-hint').getAttribute('data-hint')) || '', /shared with everyone in your hosting group/);
    await qa.audit({ clip: ['#group-edit-hint'], contrast: { '#group-edit-hint': 3.5 } });
    await qa.shot('member-mods');
    await qa.tab('server-settings-tab');
    await page.waitForFunction(() => !document.querySelector('#property-motd').disabled);
    assert.match(await qa.text('#properties-help'), /Shared with your group/);
    assert.match((await page.locator('#properties-help').getAttribute('data-hint')) || '', /shared with everyone in your hosting group/);
    await qa.shot('member-settings');
    await qa.reset(f => groupWorld(f, { role: 'member', hosting: 'bob' })); await page.waitForTimeout(300);
    await qa.open(); await qa.tab('mods-tab');
    await page.waitForFunction(() => /Bob is hosting right now/.test(document.querySelector('#group-edit-hint').textContent));
    assert.equal(await page.locator('#add-server-mods').isDisabled(), true);
    await qa.audit({ clip: ['#group-edit-hint'], contrast: { '#group-edit-hint': 3.5 } });
    await qa.shot('member-mods-bob-hosting');
  } },
  { name: 'invitations', async run(qa) {
    const { page } = qa;
    const now = Date.now();
    const invite = (id, hoursAgo, port) => ({ id, from: 'envo_sloth', group: 'envo_sloth’s group', sentAt: now - hoursAgo * HOUR, expiresAt: now - hoursAgo * HOUR + 24 * HOUR, controlEndpoint: { host: '100.64.0.7', port, privateRoute: true } });
    // An older directory lists the oldest first: the app still shows the newest first.
    await qa.reset(f => { f.accountStatus = { configured: true, signedIn: true, online: true, username: 'pugsy', detail: 'Signed in' }; f.accountFriends = [{ username: 'envo_sloth', since: 1720000000000 }];
      f.accountRequests = [invite('oldest', 20, 47625), invite('stale', 13, 47626), invite('fresh', 2, 47627)]; f.refuseAccept = ['stale']; f.refuseMessage = 'That invitation was for a group @envo_sloth has since closed, so it was removed. Accept the newer invitation from @envo_sloth.'; });
    await qa.page_('friends-tab');
    await page.locator('#hosting-request-list li[data-hosting-request="fresh"]').waitFor();
    assert.deepEqual(await page.locator('#hosting-request-list li[data-hosting-request]').evaluateAll(n => n.map(c => c.dataset.hostingRequest)), ['fresh', 'stale', 'oldest'], 'newest first');
    assert.match(await qa.text('#hosting-request-list li[data-hosting-request="fresh"] .invitation-sent'), /Sent 2 h ago · newest of 3 invitations from @envo_sloth/);
    assert.match(await qa.text('#hosting-request-list li[data-hosting-request="oldest"] .invitation-sent'), /older invitation/);
    await qa.show('#hosting-request-list');
    await qa.audit({ clip: ['#hosting-request-list .invitation-sent', '#hosting-request-list button'], contrast: { '#hosting-request-list .invitation-sent': 3.5, '#hosting-request-list li > p:first-child': 4.5 } });
    await qa.shot('invitations-newest-first');
    await page.locator('#hosting-request-list [data-account-accept="stale"]').click();
    await page.waitForFunction(() => !document.querySelector('#hosting-request-list li[data-hosting-request="stale"]'));
    await page.locator('#hosting-request-feedback').filter({ hasText: /has since closed/ }).waitFor();
    assert.deepEqual(await page.locator('#hosting-request-list li[data-hosting-request]').evaluateAll(n => n.map(c => c.dataset.hostingRequest)), ['fresh', 'oldest']);
    await qa.show('#hosting-request-feedback');
    await qa.shot('invitations-refused-removed');
  } },
  { name: 'invite-accept-failure', async run(qa) {
    // A friend on another network presses Accept while the owner's always-on PC is offline: one plain reason, a Copy
    // details button, and the invitation stays to retry.
    const { page } = qa;
    const now = Date.now();
    const offline = 'The group’s always-on PC isn’t reachable from the internet right now. Ask @envo_sloth to open Seed Hosting on the PC that runs the group and keep it online, then press Accept again.';
    await qa.reset(f => { f.accountStatus = { configured: true, signedIn: true, online: true, username: 'pugsy', detail: 'Signed in' }; f.accountFriends = [{ username: 'envo_sloth', since: 1720000000000 }];
      f.accountRequests = [{ id: 'fresh', from: 'envo_sloth', group: 'envo_sloth’s group', sentAt: now - 2 * HOUR, expiresAt: now + 22 * HOUR, controlEndpoint: { host: '100.116.194.120', port: 47628, privateRoute: true, alternateHost: '192.168.1.20' } }];
      f.responses = { ...(f.responses ?? {}), accountAccept: { value: { joined: false, failure: { kind: 'owner-offline', message: offline, details: 'Seed Hosting: accepting a hosting invitation failed\nReason code: owner-offline' } } } }; });
    await qa.page_('friends-tab');
    await page.locator('#hosting-request-list [data-account-accept="fresh"]').click();
    await page.locator('#hosting-request-feedback [data-copy-accept-details]').waitFor();
    assert.equal(await qa.text('#hosting-request-feedback'), offline + ' Copy details');
    assert.equal(await page.locator('#hosting-request-list li[data-hosting-request="fresh"]').count(), 1, 'the invitation stays');
    await qa.show('#hosting-request-feedback');
    await qa.audit({ clip: ['#hosting-request-feedback', '#hosting-request-feedback button', '#hosting-request-list button'], contrast: { '#hosting-request-feedback span': 4.5, '#hosting-request-feedback button': 4.5 } });
    await qa.shot('invite-accept-failure');
    // The owner inviting a friend whose app is too old to report its version is told so with the confirmation.
    const warning = '@pugsy’s Seed Hosting is older than 0.8.2. Older versions may not be able to accept your invitation or host with your group. Ask them to update Seed Hosting (Settings → App → Updates), then accept.';
    await qa.reset(f => { groupWorld(f, { role: 'owner' }); f.accountStatus = { configured: true, signedIn: true, online: true, username: 'envo_sloth', detail: 'Signed in' }; f.accountFriends = [{ username: 'pugsy', since: 1720000000000 }];
      f.responses.accountSend = { value: { username: 'pugsy', group: PIN, friendVersion: null, versionWarning: warning } }; });
    await qa.open('alpha'); await qa.tab('peers-tab');
    await page.locator('#hosting-friend-list [data-host-invite="pugsy"]').click();
    await page.locator('#hosting-friend-feedback').filter({ hasText: /older than 0\.8\.2/ }).waitFor();
    assert.ok((await qa.text('#hosting-friend-feedback')).endsWith(warning));
    await qa.show('#hosting-friend-feedback');
    await qa.audit({ clip: ['#hosting-friend-feedback'], contrast: { '#hosting-friend-feedback': 4.5 } });
    await qa.shot('invite-old-friend-warning');
  } },
  { name: 'leave-group', async run(qa) {
    const { page } = qa;
    await qa.reset(f => groupWorld(f, { role: 'member' })); await qa.open(); await qa.tab('peers-tab');
    await page.locator('#leave-group:not([hidden])').waitFor();
    await qa.show('#leave-group');
    assert.equal(await page.locator('#leave-group').isEnabled(), true);
    await qa.shot('leave-before');
    await page.locator('#leave-group').click();
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'leave-confirm-no', 'the safe choice has focus');
    assert.match(await qa.text('#leave-confirm-title'), /Leave “Friends SMP” and delete this world from this PC\?/);
    await qa.audit({ clip: ['#leave-confirm .button', '#leave-confirm-title', '#leave-confirm-text'], contrast: { '#leave-confirm-title': 4.5, '#leave-confirm-text': 3.5, '#leave-confirm-yes': 3.5 } });
    await qa.shot('leave-confirm');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#leave-confirm').isHidden(), true, 'Escape cancels');
    assert.equal((await qa.calls('leaveGroup')).length, 0);
    await page.locator('#leave-group').click(); await page.locator('#leave-confirm-yes').click();
    await page.locator('#toast-stack .toast').filter({ hasText: /Left the group/ }).waitFor();
    assert.equal(await page.locator('#home-panel').isVisible(), true, 'back to the library');
    assert.equal(await page.locator('#server-list [data-server-id="alpha"]').count(), 0, 'the copy is gone from the list');
    await qa.shot('leave-result');
  } },
  // Where a server's files are saved: the Files tab location row, the move dialog, the move's progress and result,
  // and the location prompt for a shared world that is not on this PC yet.
  { name: 'storage-location', async run(qa) {
    const { page } = qa;
    const appData = 'C:\\Users\\Alex\\AppData\\Roaming\\SeedHost', dir = appData + '\\managed\\servers\\0f6c1d2e-8a4b-4c3d-9e5f-1a2b3c4d5e6f', store = appData + '\\managed\\store';
    const moved = 'D:\\Minecraft\\Seed Hosting servers\\7d2e9c10-5b4a-4f3e-8d2c-6b5a4f3e2d1c', movedStore = 'D:\\Minecraft\\Seed Hosting servers\\backups\\3c9d1e7a5b2f4a60';
    const at = (f, folder, storeFolder, chosenFolder) => {
      for (const s of [f.state.server, f.serverMap.alpha]) Object.assign(s, { serverDir: folder, storeDir: storeFolder, location: { folder, storeFolder, chosenFolder, isDefault: chosenFolder === null } });
    };
    const moveInfo = { serverId: 'alpha', serverName: 'Mossy Hollow', serverDir: dir, storeDir: store, chosenFolder: null, isDefault: true, defaultFolder: appData + '\\managed\\servers',
      defaultFreeBytes: 41.5 * 1024 ** 3, last: null, worldBytes: 812 * 1024 ** 2, reserveBytes: 1024 ** 3, blocker: null };
    const read = { '#file-current-path': 4.5, '#file-store-path': 4.5, '#server-files-panel .field-help': 3.5, '#file-location-badge': 3 };
    const clip = ['#file-current-path', '#file-store-path', '#server-files-panel .location-card-actions .button', '#file-move-hint', '#file-move-feedback'];
    await qa.reset(f => { solo(f); at(f, dir, store, null); f.responses = { ...(f.responses ?? {}), serverMoveInfo: { value: moveInfo },
      pickServerLocation: { value: { folder: 'D:\\Minecraft', serverFolder: 'D:\\Minecraft\\Seed Hosting servers', freeBytes: 386 * 1024 ** 3, problem: null, token: '11111111-2222-4333-8444-555555555555' } },
      moveServerFiles: { value: { serverId: 'alpha', serverDir: moved, storeDir: movedStore, chosenFolder: 'D:\\Minecraft', files: 1843, snapshots: 3, bytes: 812 * 1024 ** 2, oldFolderRemoved: true, oldStoreRemoved: true, leftover: null } } }; });
    await qa.open(); await qa.tab('server-files-tab');
    assert.equal(await qa.text('#file-location-badge'), 'Default folder');
    assert.equal((await qa.whole('#file-current-path')).fits, true, 'the whole folder path wraps instead of being cut off');
    assert.equal(await page.locator('#file-move-default').isHidden(), true, 'already in the default folder');
    await qa.audit({ clip, contrast: read });
    await qa.shot('files-location-default');
    await page.locator('#file-change-location').click();
    await page.locator('#server-location-dialog[open]').waitFor();
    assert.equal(await page.locator('#location-confirm').isDisabled(), true, 'nothing to confirm until a folder is chosen');
    await qa.audit({ clip: ['#server-location-dialog h2', '#location-choice-path', '#location-dialog-lead', '#server-location-dialog .button'], contrast: { '#location-dialog-title': 4.5, '#location-dialog-lead': 3.5, '#location-choice-path': 4.5 } });
    await qa.shot('move-dialog-choose');
    await page.locator('#location-browse').click();
    await page.waitForFunction(() => document.querySelector('#location-choice-path').textContent.includes('D:\\Minecraft'));
    assert.match(await qa.text('#location-choice-free'), /386\.0 GB free/);
    assert.equal(await page.locator('#location-confirm').isEnabled(), true);
    await qa.audit({ clip: ['#location-choice-path', '#location-choice-free', '#server-location-dialog .button'], contrast: { '#location-choice-path': 4.5, '#location-choice-free': 3.5 } });
    await qa.shot('move-dialog-picked');
    // The move finishes: the library now points at the new folder.
    await page.evaluate(([folder, storeFolder]) => { const f = window.dashboardFixture.read();
      for (const s of [f.state.server, f.serverMap.alpha]) Object.assign(s, { serverDir: folder, storeDir: storeFolder, location: { folder, storeFolder, chosenFolder: 'D:\\Minecraft', isDefault: false } });
      window.dashboardFixture.set({ state: f.state, serverMap: f.serverMap }); }, [moved, movedStore]);
    await page.locator('#location-confirm').click();
    await page.waitForFunction(() => /Moved 1843 files and 3 backups/.test(document.querySelector('#file-move-feedback').textContent));
    await page.waitForFunction(() => document.querySelector('#file-current-path').textContent.includes('D:\\Minecraft'));
    assert.equal(await qa.text('#file-location-badge'), 'Custom folder');
    assert.equal(await page.locator('#file-move-default').isVisible(), true);
    await qa.audit({ clip, contrast: { ...read, '#file-move-feedback': 3.5 } });
    await qa.shot('files-location-moved');
    // Mid-move: the progress bar with plain-English words.
    await qa.reset(f => { solo(f); at(f, dir, store, null); });
    await qa.open(); await qa.tab('server-files-tab');
    await page.evaluate(() => { const f = window.dashboardFixture.read(); f.state.busy = 'moveServerFiles';
      f.state.serverMove = { serverId: 'alpha', phase: 'copying', doneBytes: 517 * 1024 ** 2, totalBytes: 812 * 1024 ** 2, doneFiles: 1204, totalFiles: 1843 };
      window.dashboardFixture.set({ state: f.state }); document.dispatchEvent(new Event('visibilitychange')); });
    await page.locator('#file-move-progress:not([hidden])').waitFor();
    assert.match(await qa.text('#file-move-phase'), /Copying and checking|Copying and verifying/);
    assert.equal(await qa.text('#file-move-percent'), '64%');
    assert.equal(await page.locator('#file-change-location').isDisabled(), true, 'one move at a time');
    await qa.audit({ clip: [...clip, '#file-move-detail', '#file-move-phase'], contrast: { '#file-move-phase': 4.5, '#file-move-detail': 3.5, '#file-move-percent': 3 } });
    await qa.shot('files-move-progress');
    // A running server can't be moved: the reason is said in words, not just a greyed-out button.
    await qa.reset(f => { solo(f); at(f, dir, store, null); f.state.server.state = 'running'; f.state.server.processAlive = true; f.state.servers[0].state = 'running'; f.state.server.ownership = { state: 'hosting', owner: f.state.deviceId }; });
    await qa.open(); await qa.tab('server-files-tab');
    assert.equal(await page.locator('#file-change-location').isDisabled(), true);
    assert.match(await qa.text('#file-move-hint'), /Stop the server/);
    await qa.audit({ clip, contrast: { ...read, '#file-move-hint': 3.5 } });
    await qa.shot('files-location-running');
  } },
  { name: 'shared-world-location-prompt', async run(qa) {
    const { page } = qa;
    await qa.reset(f => { solo(f); f.accountStatus = { configured: true, signedIn: true, online: true, username: 'pugsy', detail: 'Signed in' };
      f.responses = { ...(f.responses ?? {}), listHostingGroups: { value: [{ fingerprint: PIN, name: 'Weekend SMP', serverId: null, serverName: null, pending: true, localAuthority: false }] },
        sharedInstallLocation: { value: { defaultFolder: 'C:\\Users\\Alex\\AppData\\Roaming\\SeedHost\\managed\\servers', defaultFreeBytes: 41.5 * 1024 ** 3,
          last: { folder: 'E:\\Small drive', serverFolder: 'E:\\Small drive\\Seed Hosting servers', freeBytes: 900 * 1024 ** 2, problem: null, token: '11111111-2222-4333-8444-555555555555' },
          worldBytes: 1.4 * 1024 ** 3, requiredBytes: 2.8 * 1024 ** 3, reserveBytes: 1024 ** 3, groupName: 'Weekend SMP' } } }; });
    await qa.page_('friends-tab');
    const start = page.locator(`[data-hosting-group="${PIN}"] button`).first();
    await start.waitFor();
    await start.click();
    await page.locator('#server-location-dialog[open]').waitFor();
    assert.match(await qa.text('#location-dialog-title'), /Weekend SMP/);
    assert.match(await qa.text('#location-dialog-size'), /1\.4 GB/);
    assert.match(await qa.text('#location-dialog-problem'), /Not enough free space/);
    assert.equal(await page.locator('#location-confirm').isDisabled(), true, 'a too-full drive is refused before downloading');
    await qa.audit({ clip: ['#server-location-dialog h2', '#location-choice-path', '#location-dialog-size', '#location-dialog-problem', '#server-location-dialog .button'], contrast: { '#location-dialog-title': 4.5, '#location-dialog-problem': 4.5, '#location-dialog-size': 4.5 } });
    await qa.shot('shared-prompt-drive-full');
    await page.locator('#location-use-default').click();
    assert.equal(await qa.text('#location-choice-badge'), 'Default folder');
    assert.equal(await page.locator('#location-confirm').isEnabled(), true, 'Use default is one click away');
    await qa.audit({ clip: ['#location-choice-path', '#location-choice-free', '#server-location-dialog .button'], contrast: { '#location-choice-path': 4.5, '#location-choice-free': 3.5 } });
    await qa.shot('shared-prompt-default');
    await page.locator('#location-cancel').click();
    assert.equal((await qa.calls('startGroup')).length, 0, 'Cancel downloads nothing');
    // Seed Hosting's own folder on a tight drive: a warning, never a blocked button (the download checks again).
    await qa.reset(f => { solo(f); f.accountStatus = { configured: true, signedIn: true, online: true, username: 'pugsy', detail: 'Signed in' };
      f.responses = { ...(f.responses ?? {}), listHostingGroups: { value: [{ fingerprint: PIN, name: 'Weekend SMP', serverId: null, serverName: null, pending: true, localAuthority: false }] },
        sharedInstallLocation: { value: { defaultFolder: 'C:\\Users\\Alex\\AppData\\Roaming\\SeedHost\\managed\\servers', defaultFreeBytes: 2.2 * 1024 ** 3, last: null,
          worldBytes: 1.4 * 1024 ** 3, requiredBytes: 2.8 * 1024 ** 3, reserveBytes: 1024 ** 3, groupName: 'Weekend SMP' } } }; });
    await qa.page_('friends-tab');
    await page.locator(`[data-hosting-group="${PIN}"] button`).first().click();
    await page.locator('#server-location-dialog[open]').waitFor();
    assert.match(await qa.text('#location-dialog-problem'), /may not have enough free space/);
    assert.equal(await page.locator('#location-confirm').isEnabled(), true, 'accepting the default is never blocked');
    await qa.audit({ clip: ['#location-choice-path', '#location-dialog-problem', '#server-location-dialog .button'], contrast: { '#location-dialog-problem': 4.5 } });
    await qa.shot('shared-prompt-default-tight');
    await page.locator('#location-cancel').click();
  } },
  { name: 'overview-long-address', async run(qa) {
    const long = 'mossy-hollow-survival-smp.gl.joinmc.link';
    await qa.reset(f => { solo(f); f.state.servers[0].publicJoinAddress = { address: long, reachability: 'verified', source: 'playit', targetServerId: 'alpha' }; });
    await qa.open();
    const address = await qa.whole('#header-address-value');
    assert.equal(address.text, long);
    assert.equal(address.fits, true, 'a long join address fits cleanly in the header bubble');
    await qa.audit({ clip: ['#header-address-value', '#overview-facts dt'], contrast: { '#header-address-value': 4.5 } });
    await qa.shot('overview-long-address');
  } },
  { name: 'bedrock-setup-guide-bob-hosting', async run(qa) {
    const { page } = qa;
    await qa.reset(f => groupWorld(f, { role: 'member', hosting: 'bob' })); await page.waitForTimeout(300); await qa.open();
    await page.locator('#nav-setup').click(); await page.locator('[data-setup-step="address"]').click(); await page.waitForTimeout(400);
    await qa.show('#setup-bedrock');
    assert.equal(await page.locator('#setup-bedrock-switch').isDisabled(), true, 'the setup guide does not offer a change Bob’s hold would refuse');
    assert.match(await qa.text('#setup-bedrock-help'), /Bob is hosting right now/);
    await qa.shot('bedrock-setup-guide-bob-hosting');
    await page.keyboard.press('Escape');
  } },
  { name: 'group-address', async run(qa) {
    const { page } = qa;
    const tunnels = async (mutate, name) => {
      await qa.reset(mutate); await qa.open(); await qa.tab('tunnels-tab');
      // No window focus event: the section must follow the open world from the app's own state reads.
      await page.evaluate(() => { document.querySelector('#playit-panel').open = true; });
      await page.waitForTimeout(400); await qa.show('#group-address');
      await qa.audit({ clip: ['#group-address-value', '#group-address-status', '#group-address .button'], contrast: { '#group-address-status': 3.5, '#group-address-value': 4.5, '#group-address h3': 4.5 } });
      await qa.shot('group-address-' + name);
    };
    await tunnels(solo, 'solo');
    assert.equal(await page.locator('#group-address').isHidden(), true, 'a solo world has no group-address section');
    assert.match(await qa.text('#tunnels-scope'), /Each world gets its own free address/, 'solo worlds keep the per-world explanation');
    await tunnels(f => groupWorld(f, { role: 'owner' }), 'not-set-owner');
    assert.equal(await page.locator('#group-address').isVisible(), true, 'shown as soon as a group world is open (not only after a window focus)');
    assert.match(await qa.text('#group-address-status'), /No public address is shared with this group yet/);
    assert.equal(await page.locator('#group-address-setup').isVisible(), true, 'the owner can set it up');
    await tunnels(f => groupWorld(f, { role: 'member' }), 'not-set-member');
    assert.equal(await page.locator('#group-address-setup').isHidden(), true, 'members are not offered a setup only the owner can do');
    assert.match((await page.locator('#group-address-status').getAttribute('data-hint')) || '', /group owner/);
    // A group world with no shared address keeps this PC's own playit address (0.7.3-test.1 lost it): the overview
    // and the address card show it, and the group panel never presents it as the group's.
    const OWN = 'mossy-hollow.ply.gg';
    const ownAddress = role => f => {
      groupWorld(f, { role }); f.state.server.ownership = { state: 'owned', owner: f.state.deviceId };
      f.state.servers[0].publicJoinAddress = { address: OWN, reachability: 'unverified', source: 'playit', targetServerId: 'alpha' };
      f.publicStatus = { state: 'reserved', address: OWN, reservedAddress: OWN, joinAddress: null, detail: '', approveUrl: null, readiness: 'reserved' };
      f.state.server.playerPort = 25570; // a new port is a new address context: the card reads publicAddressStatus again
    };
    await qa.reset(ownAddress('owner')); await qa.open();
    assert.equal(await qa.text('#header-address-value'), OWN, 'the header address bubble shows this PC’s own address, not “No public address”');
    await qa.shot('group-own-address-overview');
    await tunnels(ownAddress('owner'), 'own-address-owner');
    assert.equal(await qa.text('#group-address-value'), '', 'this PC’s own address is never shown as the group’s');
    assert.match((await page.locator('#group-address-status').getAttribute('data-hint')) || '', /own address/);
    await qa.show('#public-card'); await qa.shot('group-own-address-card-owner');
    assert.equal(await qa.text('#public-value'), OWN, 'the address card keeps this PC’s own address');
    assert.match(await qa.text('#public-detail'), /this PC’s own address/);
    assert.match(await qa.text('#public-detail'), /“Group address” below/, 'the owner is pointed at the section with the setup button');
    await tunnels(ownAddress('member'), 'own-address-member');
    await qa.show('#public-card'); await qa.shot('group-own-address-card-member');
    assert.equal(await qa.text('#public-value'), OWN);
    assert.doesNotMatch(await qa.text('#public-detail'), /below|Advanced/, 'a member is not sent to a setup button they do not have');
    assert.match(await qa.text('#public-detail'), /group owner can set up one address/);
    await tunnels(f => { groupWorld(f, { role: 'member' }); f.state.servers[0].publicJoinAddress = { address: 'friends-smp.joinmc.link', reachability: 'unverified', source: 'playit', targetServerId: 'alpha', shared: true, hosting: false }; }, 'set-not-live');
    assert.equal(await qa.text('#group-address-value'), 'friends-smp.joinmc.link');
    assert.match(await qa.text('#group-address-status'), /Reserved for this group/);
    assert.match((await page.locator('#group-address-status').getAttribute('data-hint')) || '', /whenever someone hosts/);
    assert.equal(await page.locator('#group-address-setup').isHidden(), true, 'no setup once the address exists');
    await tunnels(f => { groupWorld(f, { role: 'member', hosting: 'bob' }); f.state.servers[0].publicJoinAddress = { address: 'friends-smp.joinmc.link', reachability: 'verified', source: 'playit', targetServerId: 'alpha', shared: true, hosting: true }; }, 'set-live');
    assert.match(await qa.text('#group-address-status'), /Verified: answering now/);
    // The owner's setup while it waits on playit: the panel names the step (here: the new agent coming online).
    const STEP = 'Waiting for playit to see the group’s agent come online (this can take up to a minute)…';
    await tunnels(f => { groupWorld(f, { role: 'owner' }); f.holdCalls = ['groupAddressSetup']; f.state.groupAddressSetup = { serverId: 'alpha', detail: STEP }; }, 'setup-before-click');
    await page.locator('#group-address-setup').click();
    await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await page.waitForTimeout(400);
    assert.equal(await qa.text('#group-address-status'), STEP, 'the running setup shows the step it is on');
    assert.equal(await page.locator('#group-address-setup').isDisabled(), true);
    await qa.show('#group-address');
    await qa.audit({ clip: ['#group-address-status', '#group-address .button'], contrast: { '#group-address-status': 3.5 } });
    await qa.shot('group-address-setup-waiting');
    // A setup that ran out of time says what to do next, and that the approval is kept.
    const SLOW = 'playit is still preparing the group’s address. Wait a minute, then press “Set up the group’s address…” again. Seed Hosting picks up the same address, so no new approval is needed.';
    await tunnels(f => { groupWorld(f, { role: 'owner' }); f.responses = { ...(f.responses ?? {}), groupAddressSetup: { error: SLOW } }; }, 'setup-before-error');
    await page.locator('#group-address-setup').click(); await page.waitForTimeout(500);
    assert.equal(await qa.text('#group-address-status'), SLOW);
    await qa.show('#group-address');
    await qa.audit({ clip: ['#group-address-status', '#group-address .button'], contrast: { '#group-address-status': 3.5 } });
    await qa.shot('group-address-setup-slow');
    assert.equal(await page.evaluate(() => document.getElementById('playit-panel').contains(document.getElementById('group-address'))), false, 'the group address is its own section, not wedged inside your personal agent’s panel');
  } },
  { name: 'profile-page', async run(qa) {
    const { page } = qa;
    await qa.reset(profileAccount);
    await page.locator('#profile-open').click();
    await page.waitForFunction(() => document.querySelector('#profile-card')?.dataset.profileColor === 'ocean' && document.querySelector('#profile-card-avatar').dataset.profilePhoto === 'true');
    assert.equal(await qa.text('#profile-card-name'), '@pugsy');
    assert.equal(await qa.text('#profile-card-bio'), 'Redstone tinkerer · hosting Fridays');
    assert.equal(await page.locator('#profile-avatar').getAttribute('data-profile-photo'), 'true', 'the sidebar chip shows the photo too');
    await profileFits(qa); await qa.audit({ clip: PROFILE_CLIP, contrast: PROFILE_READ });
    await qa.shot('profile-look');
    await page.locator('#profile-colors [data-color="berry"]').click(); await page.locator('#profile-bio').fill('Hosting the Saturday build night');
    assert.equal(await qa.text('#profile-card-bio'), 'Hosting the Saturday build night', 'the preview follows the typing');
    assert.equal(await page.locator('#profile-card').getAttribute('data-profile-color'), 'berry');
    await qa.audit({ clip: PROFILE_CLIP, contrast: PROFILE_READ });
    await qa.shot('profile-look-editing');
    await page.locator('#profile-photo-file').setInputFiles({ name: 'landscape.png', mimeType: 'image/png', buffer: LANDSCAPE });
    await page.locator('#profile-cropper').waitFor({ state: 'visible' });
    await page.locator('#profile-crop-zoom').fill('1.6');
    await qa.show('#profile-cropper'); await profileFits(qa); await qa.audit({ clip: PROFILE_CLIP, contrast: PROFILE_READ });
    await qa.shot('profile-photo-crop');
    await page.locator('#profile-crop-save').click(); await page.waitForFunction(() => document.querySelector('#profile-cropper').hidden);
    assert.equal((await qa.calls('accountProfilePhoto')).length, 1);
    await page.locator('#profile-look-save').click(); await page.locator('#profile-look-feedback').filter({ hasText: /^Saved/ }).waitFor();
    assert.deepEqual((await qa.calls('accountProfileSave')).map(c => c.payload), [{ color: 'berry', bio: 'Hosting the Saturday build night' }]);
    await qa.show('#profile-account'); await qa.audit({ clip: PROFILE_CLIP, contrast: PROFILE_READ });
    assert.equal(await qa.visible('#profile-account #account-signout'), true, 'Sign out is in Account settings');
    await qa.shot('profile-account-settings');
    await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('#profile-dialog').open);
    await qa.page_('friends-tab');
    await page.waitForFunction(() => document.querySelector('#account-friends-list [data-friend-username="envo_sloth"]')?.dataset.profilePhoto === 'true');
    await page.waitForFunction(() => document.querySelector('#friend-request-list [data-friend-request]')?.dataset.profileColor === 'gold');
    assert.equal(await page.locator('#account-friends-list [data-friend-username="bob_builder"]').getAttribute('data-profile-color'), null, 'no look yet: the initial on the default colour');
    await qa.audit({ clip: ['#account-friends-list .friend-name', '#friend-request-list p', '#hosting-request-list li > p'], contrast: { '#account-friends-list .friend-name': 4.5, '#friend-request-list li > p:first-child': 4.5 } });
    await qa.shot('friends-with-faces');
    await qa.reset(f => { profileAccount(f); f.profilesSupported = false; });
    await page.locator('#profile-open').click(); await page.locator('#profile-look-note').filter({ hasText: /hasn’t been updated/ }).waitFor();
    assert.equal(await page.locator('#profile-look-save').isDisabled(), true);
    assert.equal(await page.locator('#profile-username').isEnabled(), true, 'account settings still work');
    await profileFits(qa); await qa.audit({ clip: PROFILE_CLIP, contrast: PROFILE_READ });
    await qa.shot('profile-old-directory');
    await page.keyboard.press('Escape');
  } },
  { name: 'faces-in-groups', async run(qa) {
    const { page } = qa;
    await qa.reset(f => { groupWorld(f, { role: 'member', hosting: 'bob' }); profileAccount(f); f.accountRequests = []; });
    await page.waitForFunction(() => document.querySelector('#server-list .hosting-indicator.is-elsewhere .profile-avatar')?.dataset.profilePhoto === 'true', null, { timeout: 10000 });
    assert.equal(await qa.text('#server-list .server-row[data-server-id="alpha"] .hosting-label'), 'Hosted by Bob');
    await qa.audit({ clip: ['#server-list .hosting-indicator'], contrast: { '#server-list .hosting-indicator': 3 } });
    await qa.shot('faces-hosted-by-home');
    await qa.open();
    await page.waitForFunction(() => document.querySelector('#server-status .profile-avatar')?.dataset.profilePhoto === 'true', null, { timeout: 10000 });
    assert.equal(await qa.text('#server-status'), 'Hosted by Bob', 'the status reads exactly as before');
    // Redesign 7/7: the live-host banner goes under the title row; Start/Stop stay on the title row beside the name.
    const rows = await page.evaluate(() => ({ title: document.querySelector('.server-workspace-header > .server-identity').getBoundingClientRect().top, toolbar: document.getElementById('server-toolbar').getBoundingClientRect().top, banner: document.getElementById('hosted-elsewhere').getBoundingClientRect().top }));
    assert.ok(rows.toolbar < rows.banner, 'Start/Stop sit on the title row, above the banner: ' + JSON.stringify(rows));
    await qa.audit({ clip: HEADER_CLIP, contrast: {} });
    await qa.shot('faces-hosted-by-server');
    await qa.page_('peers-tab');
    await page.waitForFunction(() => [...document.querySelectorAll('#friend-list li')].filter(li => li.dataset.profilePhoto === 'true').length === 2, null, { timeout: 10000 });
    assert.equal(await page.locator('#friend-list li').first().getAttribute('data-profile-user'), 'pugsy', '“You” wears your own look');
    await qa.show('#friend-list');
    // The members list tells the same story as the header: Bob is hosting it right now (Always-on 2/2 wording).
    assert.equal(await qa.text('#friend-holder'), 'Hosting: Bob · live now');
    await qa.audit({ clip: ['#friend-list .friend-name', '#friend-list .subtle-label'], contrast: { '#friend-list .friend-name': 4.5 } });
    await qa.shot('faces-group-members');
  } },
];

export async function runScenario(qa, scenario) { await scenario.run(qa); }

// ------------------------------------------------------------------ CLI
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const option = name => process.argv.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3);
  const root = option('profile-root');
  if (!root || !path.isAbsolute(root) || /[\0\r\n]/.test(root)) throw new Error('An explicit absolute disposable --profile-root is required');
  const only = option('only');
  await mkdir(root, { recursive: true });
  const { app, page, errors } = await launch(await mkdtemp(path.join(root, 'app-')));
  const failures = [];
  try {
    for (const size of SIZES) for (const theme of THEMES) {
      const qa = context({ app, page, root, size, theme, log: console.log });
      for (const scenario of SCENARIOS) {
        if (only && !scenario.name.includes(only)) continue;
        try { await scenario.run(qa); console.log(`PASS ${scenario.name} ${theme} ${size.join('×')}`); }
        catch (error) { failures.push(`${scenario.name} ${theme} ${size.join('×')}: ${error.message}`); console.log(`FAIL ${scenario.name} ${theme} ${size.join('×')}: ${error.message}`); await page.screenshot({ path: path.join(root, `failure-${theme}-${size[0]}-${scenario.name}.png`) }).catch(() => {}); }
      }
    }
    assert.deepEqual(errors, [], 'page errors');
  } catch (error) { failures.push(error.message); }
  finally { console.log('ARTIFACT_DIR=' + root); app.process().kill(); await app.close().catch(() => {}); }
  if (failures.length) { console.error(`${failures.length} failing state(s):\n` + failures.join('\n')); process.exitCode = 1; }
  else console.log('PASS: every feature state at 1000×700 and 1440×900, dark and light.');
  process.exit(process.exitCode ?? 0);
}
