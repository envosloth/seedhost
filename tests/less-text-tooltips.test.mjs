import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { launch, context } from '../tools/desktop-feature-qa-check.mjs';

function makePngDataUrl(rgba) {
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0, 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(64, 4); ihdr[8] = 8; ihdr[9] = 6;
  const row = Buffer.alloc(1 + 64 * 4);
  for (let x = 0; x < 64; x++) { row[1 + x * 4] = rgba[0]; row[2 + x * 4] = rgba[1]; row[3 + x * 4] = rgba[2]; row[4 + x * 4] = rgba[3]; }
  const raw = Buffer.concat(Array.from({ length: 64 }, () => row));
  return 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

const PIN = 'c'.repeat(64);
const scratch = process.env.TMPDIR;

let app, page, errors, root;
before(async () => {
  if (!scratch) throw new Error('Disposable scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-less-text-'));
  ({ app, page, errors } = await launch(root));
});
after(async () => {
  if (app) { app.process().kill(); await app.close().catch(() => {}); }
  assert.deepEqual(errors, []);
});

function populate(f) {
  f.state.server.icon = makePngDataUrl([62, 207, 142, 255]);
  f.state.servers[0].icon = f.state.server.icon;
  f.state.servers[1].icon = makePngDataUrl([98, 168, 255, 255]);
  f.state.server.group = { name: 'Mossy Group', fingerprint: PIN, parkOnStop: true };
  f.state.servers[0].group = f.state.server.group;
  f.state.relay = f.state.server.group;
  f.state.server.bedrock = { enabled: false, platform: null, public: null };
  f.state.logs = ['[12:00:01] [Server thread/INFO]: Done (1.2s)!'];
  f.dashboard.alpha.logs = f.state.logs.slice();
  f.dashboard.alpha.schedules = [{ id: 'job-1', name: 'Nightly backup', action: 'backup', enabled: true, dailyTime: '04:00', nextRunAt: Date.now() + 3600000, lastRunAt: null, lastOutcome: null }];
  f.accountStatus = { configured: true, signedIn: true, online: true, username: 'alex', detail: 'Signed in as @alex' };
  f.accountFriends = [{ username: 'bob', since: 1720000000000 }];
  f.presence = { supported: true, online: ['bob'] };
  f.friends = { owner: f.state.deviceId, canManage: true, custody: 'parked', holder: null, members: [{ name: 'alex', fingerprint: f.state.deviceId, you: true }, { name: 'bob', fingerprint: 'b'.repeat(64), you: false }] };
  f.groups = [{ fingerprint: PIN, name: 'Mossy Group', serverId: 'alpha', serverName: 'Mossy Hollow', pending: false, localAuthority: true }];
  f.checkedGroups = [{ fingerprint: PIN, reachable: true, members: [{ name: 'alex', you: true, owner: true }, { name: 'bob', you: false, owner: false }] }];
  f.responses = {
    keepOnlineStatus: { value: { mode: 'off', keptByThisPc: false, keptBy: null, youOwn: true, address: null, addressState: 'off', waitingForOwner: false, migrated: false, holder: null } },
  };
}

test('tooltip component: ~400 ms hover delay, keyboard focus, Esc dismiss, aria-describedby, viewport clamping, and reduced motion', async () => {
  const qa = context({ app, page, root, size: [1000, 700], theme: 'dark' });
  await qa.reset(populate);
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
  await page.waitForTimeout(250);

  // Tooltip element must exist with role="tooltip" and start hidden.
  const tip = page.locator('#seed-tooltip');
  assert.equal(await tip.count(), 1, '#seed-tooltip must be mounted by the shared tooltip component');
  assert.equal(await tip.getAttribute('role'), 'tooltip');
  assert.equal(await tip.isVisible(), false, 'tooltip starts hidden');

  // Hover delay: hovering over #header-address-bubble does NOT show at 100 ms, DOES show after ~400 ms.
  const bubble = page.locator('#header-address-bubble');
  assert.equal(await bubble.getAttribute('title'), null, 'no competing native title attribute when data-hint is present');
  await bubble.hover();
  await page.waitForTimeout(120);
  assert.equal(await tip.isVisible(), false, 'tooltip must wait ~400 ms before showing on hover');
  await page.waitForTimeout(380);
  assert.equal(await tip.isVisible(), true, 'tooltip appears after ~400 ms hover');
  assert.match(await tip.textContent(), /copy|address/i);
  assert.equal(await bubble.getAttribute('aria-describedby'), 'seed-tooltip');

  // Viewport clamping: #header-address-bubble is near the top-right edge; tooltip must stay strictly inside viewport.
  const box = await tip.boundingBox();
  assert.ok(box && box.x >= 4 && box.y >= 4 && box.x + box.width <= 996 && box.y + box.height <= 696,
    `tooltip escaped viewport at 1000x700: ${JSON.stringify(box)}`);

  // Mouse leave hides it and cleans aria-describedby.
  await page.mouse.move(4, 4);
  await page.waitForTimeout(80);
  assert.equal(await tip.isVisible(), false, 'mouseleave dismisses tooltip');
  assert.equal(await bubble.getAttribute('aria-describedby'), null);

  // Keyboard focus shows tooltip and Escape dismisses it.
  await page.locator('#quit-app').focus();
  await tip.waitFor({ state: 'visible', timeout: 800 });
  assert.equal(await page.locator('#quit-app').getAttribute('aria-describedby'), 'seed-tooltip');
  const quitBox = await tip.boundingBox();
  assert.ok(quitBox && quitBox.x >= 4 && quitBox.y >= 4 && quitBox.x + quitBox.width <= 996 && quitBox.y + quitBox.height <= 696,
    `bottom-left tooltip escaped viewport: ${JSON.stringify(quitBox)}`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(50);
  assert.equal(await tip.isVisible(), false, 'Escape dismisses tooltip');
  assert.equal(await page.locator('#quit-app').getAttribute('aria-describedby'), null);

  // Reduced motion: zero transition/animation duration.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('#quit-app').blur();
  await page.locator('#quit-app').focus();
  await tip.waitFor({ state: 'visible', timeout: 800 });
  const dur = await tip.evaluate(el => getComputedStyle(el).transitionDuration);
  assert.ok(dur === '0s' || dur === '0ms', `reduced motion tooltip transition should be 0s, got ${dur}`);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.keyboard.press('Escape');

  // Wide setting label after scrolling: tooltip still appears after hover delay and aligns with the label text (not mid-row).
  await page.evaluate(() => window.seedNav.select('server-settings'));
  await page.waitForTimeout(200);
  const vd = page.locator('label[for="property-view-distance"]');
  await vd.scrollIntoViewIfNeeded();
  await page.waitForTimeout(80);
  const vdBox = await vd.boundingBox();
  await vd.hover({ position: { x: 40, y: 8 } });
  await tip.waitFor({ state: 'visible', timeout: 1200 });
  const vdTipBox = await tip.boundingBox();
  assert.ok(vdBox && vdTipBox && Math.abs(vdTipBox.x - vdBox.x) <= 16,
    `wide setting label tooltip should left-align near label (${vdBox?.x}), got ${vdTipBox?.x}`);
  await page.mouse.move(4, 4);
});

test('UI hints can be switched off immediately, persist across reload and reset with Appearance', async () => {
  const qa = context({ app, page, root, size: [1000, 700], theme: 'light' });
  await qa.reset();
  await page.locator('#settings-tab').click();
  const hints = page.locator('#settings-appearance').getByRole('switch', { name: 'UI hints' });
  const tip = page.locator('#seed-tooltip');
  const quit = page.locator('#quit-app');
  assert.equal(await hints.count(), 1, 'Appearance includes a UI hints switch');
  assert.ok(await hints.isChecked());
  await quit.focus();
  await tip.waitFor({ state: 'visible' });
  // Toggle without moving focus or pointer: the preference itself must cancel the hint.
  await hints.evaluate(input => input.click());
  assert.equal(await tip.isVisible(), false);
  assert.equal(await quit.getAttribute('aria-describedby'), null);
  assert.equal(await quit.getAttribute('aria-label'), 'Quit safely');
  await hints.check();
  await quit.hover();
  await hints.evaluate(input => { input.click(); input.click(); });
  await page.waitForTimeout(520);
  assert.equal(await tip.isVisible(), false, 're-enabling must not revive a pending hint');
  await hints.uncheck();
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.locator('#settings-tab').click();
  assert.equal(await hints.isChecked(), false);
  assert.equal(await page.locator('[data-layout="grid"][title]').count(), 0, 'static titles cannot surface native hints');
  await page.locator('#sidebar-collapse').click();
  assert.equal(await page.locator('#sidebar-collapse').getAttribute('title'), null, 'dynamic titles are suppressed');
  assert.equal(await page.locator('#sidebar-collapse').getAttribute('aria-label'), 'Expand sidebar');
  await page.locator('#sidebar-collapse').click();
  await quit.focus();
  assert.equal(await tip.isVisible(), false);
  await quit.hover();
  await page.waitForTimeout(520);
  assert.equal(await tip.isVisible(), false);
  await page.locator('#reset-appearance').click();
  assert.ok(await hints.isChecked());
  await quit.focus();
  await tip.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  assert.equal(await tip.isVisible(), false);
});

test('opening notifications stays quiet; intentional hover renders a compact hint above the dialog', async () => {
  await context({ app, page, root, size: [1000, 700], theme: 'dark' }).reset();
  const tip = page.locator('#seed-tooltip');
  await page.locator('#notifications-open').click();
  await page.locator('#notifications-dialog').waitFor();
  assert.equal(await tip.isVisible(), false, 'no hint on mouse-driven autofocus');
  const close = page.locator('#notifications-close');
  await close.hover();
  await tip.waitFor({ state: 'visible' });
  const box = await tip.boundingBox();
  assert.ok(box.height <= 28 && box.y + box.height < (await close.boundingBox()).y);
  assert.ok(await tip.evaluate(el => el.matches(':popover-open')));
  await page.keyboard.press('Escape');
  assert.equal(await tip.isVisible(), false);
  assert.ok(await page.locator('#notifications-dialog').isVisible());
  await close.click();
});

test('word budget: every main screen trims verbose explanation paragraphs to <= 10 words and uses hover hints', async () => {
  const qa = context({ app, page, root, size: [1440, 900], theme: 'dark' });
  await qa.reset(populate);
  await page.waitForTimeout(350);

  // Allow-list strictly for dynamic status/error/memory-advice/data-protection lines that must stay visible.
  const ALLOW_IDS = new Set([
    'settings-memory-help',
    'relay-help',
    'mod-search-status',
    'upgrade-downgrade-text',
    'leave-confirm-text',
    'disband-confirm-text',
    'error-text',
  ]);

  const auditPanel = async (sel) => page.evaluate(({ sel, allow }) => {
    const allowSet = new Set(allow);
    const panel = document.querySelector(sel);
    if (!panel) return { words: 0, hints: 0, violations: [] };
    const isVisible = el => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      for (let n = el; n; n = n.parentElement) {
        if (n.hidden) return false;
        const s = getComputedStyle(n);
        if (s.display === 'none' || s.visibility === 'hidden') return false;
        if (n.tagName === 'DETAILS' && !n.open && !n.querySelector(':scope > summary')?.contains(el)) return false;
      }
      return !el.classList.contains('sr-only');
    };
    const wordsOf = s => (s || '').trim().split(/\s+/).filter(Boolean).length;
    const violations = [];
    for (const node of panel.querySelectorAll('p.field-help, span.field-help, p.page-lead, p.alpha-note, p.account-intro, p.multi-host-scope, .keep-online-explain')) {
      if (!isVisible(node)) continue;
      if (node.id && allowSet.has(node.id)) continue;
      if (node.closest('.inline-confirm, .delete-confirm, [data-essential-warning]')) continue;
      // Schedule next/last timestamp metadata row is a live value, not an explanation paragraph.
      if (node.closest('#schedule-list')) continue;
      const t = (node.innerText || '').trim();
      const w = wordsOf(t);
      if (w > 10) violations.push(`[${w}w] ${node.id || node.className}: ${t.slice(0, 120)}`);
    }
    const hints = [...panel.querySelectorAll('[data-hint]')].filter(n => n.dataset.hint?.trim() && isVisible(n)).length;
    return { words: wordsOf(panel.innerText || ''), hints, violations };
  }, { sel, allow: [...ALLOW_IDS] });

  const allViolations = [];
  let totalWords = 0;
  let totalHints = 0;

  for (const [name, sel] of [['home', '#home-panel'], ['friends', '#friends-panel'], ['settings', '#settings-panel']]) {
    await page.evaluate(p => window.seedNav.select(p), name);
    await page.waitForTimeout(220);
    const res = await auditPanel(sel);
    totalWords += res.words;
    totalHints += res.hints;
    for (const v of res.violations) allViolations.push(`${name}: ${v}`);
  }

  // Also check App settings App & Advanced sub-categories!
  for (const cat of ['app', 'advanced', 'storage']) {
    await page.locator(`#settings-cat-${cat}`).click();
    await page.waitForTimeout(120);
    const res = await auditPanel('#settings-panel');
    for (const v of res.violations) allViolations.push(`settings(${cat}): ${v}`);
  }
  await page.locator('#settings-cat-appearance').click();

  await page.evaluate(() => window.seedNav.select('home'));
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
  await page.waitForTimeout(250);

  for (const [name, sel] of [
    ['operate', '#operate-panel'],
    ['console', '#console-panel'],
    ['players', '#players-panel'],
    ['mods', '#mods-panel'],
    ['backups', '#backups-panel'],
    ['peers', '#peers-panel'],
    ['tunnels', '#tunnels-panel'],
    ['server-settings', '#server-settings-panel'],
    ['scheduler', '#scheduler-panel'],
    ['server-files', '#server-files-panel'],
  ]) {
    await page.evaluate(p => window.seedNav.select(p), name);
    await page.waitForTimeout(220);
    const res = await auditPanel(sel);
    totalWords += res.words;
    totalHints += res.hints;
    for (const v of res.violations) allViolations.push(`${name}: ${v}`);
  }

  assert.deepEqual(allViolations, [], `Verbose help paragraphs exceeding word budget:\n${allViolations.join('\n')}`);
  assert.ok(totalWords <= 1150, `Expected total visible words across 13 screens <= 1150 (before was 1771), got ${totalWords}`);
  assert.ok(totalHints >= 25, `Expected explanations moved into hover hints (>= 25 visible [data-hint] anchors), got ${totalHints}`);
});
