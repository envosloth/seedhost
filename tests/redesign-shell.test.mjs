import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

// Redesign 2/7: design tokens, app shell, 7 world tabs with sub-tabs, command palette and keyboard shortcuts.
// Headed Electron + REAL renderer through the TEST-ONLY fixture bridge; no backend, network or Minecraft.
let app, page, root;
const errors = [];
before(async () => {
  const scratch = process.env.TMPDIR || (process.platform === 'win32' && path.join(process.env.LOCALAPPDATA, 'hermes/cache/scratch'));
  if (!scratch) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-redesign-shell-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } });
async function reset() {
  await page.bringToFront(); await page.evaluate(() => { window.dashboardFixture.reset(); localStorage.removeItem('seedhost.sidebar'); }); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
}
async function click(selector) { await page.bringToFront(); await page.locator(selector).click(); }
const visibleIds = selector => page.locator(selector).evaluateAll(nodes => nodes.filter(n => !n.hidden && n.getClientRects().length).map(n => n.id));
const openWorld = async () => { await click('#server-list [data-action="open"][data-id="alpha"]'); await page.waitForFunction(() => document.body.classList.contains('in-workspace')); };
const shown = id => page.locator('#' + id).isVisible();

test('tokens: one set of design tokens for both themes, old variable names are aliases of them', async () => {
  await reset();
  const read = () => page.evaluate(() => { const s = getComputedStyle(document.documentElement); return Object.fromEntries(['--c-canvas', '--c-text', '--c-text-3', '--c-running', '--accent', '--accent-ring', '--d-base', '--ease-out', '--r-md', '--s-6', '--h-md', '--e-2'].map(k => [k, s.getPropertyValue(k).trim()])); });
  const dark = await read();
  for (const [k, v] of Object.entries(dark)) assert.ok(v, k + ' is defined');
  assert.equal(dark['--c-canvas'].toLowerCase(), '#0b0d0c');
  assert.equal(dark['--d-base'], '200ms');
  // The old names still resolve, but to the new token values (no parallel palette).
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.equal(bg, 'rgb(11, 13, 12)', 'body paints the canvas token');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  const light = await read();
  assert.equal(light['--c-canvas'].toLowerCase(), '#f6f7f6');
  assert.notEqual(light['--c-text'], dark['--c-text']);
  // Status colours never follow the accent.
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; document.documentElement.dataset.accent = 'rose'; });
  assert.equal((await read())['--c-running'], dark['--c-running']);
  await page.evaluate(() => { document.documentElement.dataset.accent = 'sprout'; });
});

test('sidebar: Home and Friends first, the Worlds rail, then Setup guide and App settings in the footer', async () => {
  await reset();
  assert.deepEqual(await visibleIds('.nav-tabs > button'), ['home-tab', 'friends-tab']);
  assert.equal(await page.locator('#rail-heading').textContent(), 'Worlds');
  assert.equal(await page.locator('.sidebar-footer #settings-tab').isVisible(), true, 'App settings lives in the sidebar footer');
  assert.equal((await page.locator('#settings-tab .nav-text').textContent()).trim(), 'App settings');
  assert.equal(await page.locator('.sidebar-footer #nav-setup').isVisible(), true);
  assert.equal(await page.locator('#command-open').isVisible(), true, 'the sidebar offers search / jump');
  // The three app places are still one keyboard group: arrows move between them.
  await page.locator('#friends-tab').focus(); await page.keyboard.press('ArrowDown');
  assert.equal(await shown('settings-panel'), true);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-tab');
  assert.equal(await page.locator('#settings-panel h1').first().textContent(), 'App settings');
});

test('world workspace: seven tabs; Sharing and Settings group the moved tools as sub-tabs with their old ids', async () => {
  await reset(); await openWorld();
  assert.deepEqual(await visibleIds('#server-tabs > [role="tab"]'), ['operate-tab', 'console-tab', 'players-tab', 'mods-tab', 'backups-tab', 'sharing-tab', 'world-settings-tab']);
  assert.deepEqual(await page.locator('#server-tabs > [role="tab"] .nav-text').allTextContents(), ['Overview', 'Console', 'Players', 'Mods', 'Backups', 'Sharing', 'Settings']);
  assert.equal(await page.locator('#peers-tab').isVisible(), false, 'sub-tabs only show inside their group');
  await click('#sharing-tab');
  assert.equal(await shown('peers-panel'), true, 'Sharing opens Group first');
  assert.deepEqual(await visibleIds('#sharing-subtabs [role="tab"]'), ['peers-tab', 'tunnels-tab']);
  assert.deepEqual(await page.locator('#sharing-subtabs [role="tab"] .nav-text').allTextContents(), ['Group', 'Addresses']);
  assert.equal(await page.locator('#sharing-tab').getAttribute('aria-selected'), 'true');
  await click('#tunnels-tab');
  assert.equal(await shown('tunnels-panel'), true); assert.equal(await shown('peers-panel'), false);
  assert.equal(await page.locator('#tunnels-tab').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#sharing-tab').getAttribute('aria-selected'), 'true', 'the group tab stays selected');
  await click('#world-settings-tab');
  assert.equal(await shown('server-settings-panel'), true);
  assert.deepEqual(await page.locator('#world-settings-subtabs [role="tab"] .nav-text').allTextContents(), ['Server', 'Automation', 'Storage']);
  assert.deepEqual(await visibleIds('#world-settings-subtabs [role="tab"]'), ['server-settings-tab', 'scheduler-tab', 'server-files-tab']);
  await click('#scheduler-tab'); assert.equal(await shown('scheduler-panel'), true);
  await click('#operate-tab'); await click('#world-settings-tab');
  assert.equal(await shown('scheduler-panel'), true, 'a group remembers its last sub-tab');
  await click('#sharing-tab'); assert.equal(await shown('tunnels-panel'), true);
  // Arrow keys move inside one tab row only.
  await page.locator('#tunnels-tab').focus(); await page.keyboard.press('ArrowLeft');
  assert.equal(await shown('peers-panel'), true);
  await page.locator('#sharing-tab').focus(); await page.keyboard.press('ArrowRight');
  assert.equal(await shown('scheduler-panel'), true);
  assert.deepEqual(errors, []);
});

test('keyboard: app and world shortcuts, never while typing', async () => {
  await reset();
  await page.keyboard.press('Control+2'); assert.equal(await shown('friends-panel'), true);
  await page.keyboard.press('Control+,'); assert.equal(await shown('settings-panel'), true);
  await page.keyboard.press('Control+1'); assert.equal(await shown('home-panel'), true);
  await openWorld();
  await page.keyboard.press('Alt+2'); assert.equal(await shown('console-panel'), true);
  await page.keyboard.press('Alt+6'); assert.equal(await shown('peers-panel'), true);
  await page.keyboard.press('Alt+7'); assert.equal(await shown('server-settings-panel'), true);
  await page.keyboard.press('Alt+ArrowLeft'); assert.equal(await shown('peers-panel'), true, 'back goes to the previous page');
  await page.keyboard.press('Alt+ArrowRight'); assert.equal(await shown('server-settings-panel'), true, 'forward returns');
  await page.keyboard.press('Alt+1'); assert.equal(await shown('operate-panel'), true);
  // Typing in a field never triggers shortcuts (except Esc / Ctrl+K).
  await page.keyboard.press('Alt+2'); await page.locator('#console-filter').focus(); await page.keyboard.type('?');
  await page.keyboard.press('Alt+1');
  assert.equal(await shown('console-panel'), true, 'Alt+1 inside an input does not switch tabs');
  assert.equal(await page.locator('#shortcuts-dialog').evaluate(d => d.open), false);
  await page.locator('#console-filter').fill(''); await page.locator('#console-tab').focus();
  await page.keyboard.press('?');
  assert.equal(await page.locator('#shortcuts-dialog').evaluate(d => d.open), true, '? opens the shortcuts sheet');
  assert.match(await page.locator('#shortcuts-dialog').textContent(), /Ctrl\s*K/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#shortcuts-dialog').evaluate(d => d.open), false);
  // Collapse / expand the sidebar, remembered.
  await page.keyboard.press('Control+\\');
  assert.equal(await page.evaluate(() => document.body.classList.contains('sidebar-collapsed')), true);
  assert.equal(await page.evaluate(() => localStorage.getItem('seedhost.sidebar')), 'collapsed');
  await page.keyboard.press('Control+\\');
  assert.equal(await page.evaluate(() => document.body.classList.contains('sidebar-collapsed')), false);
  assert.deepEqual(errors, []);
});

test('command palette: Ctrl+K finds pages, worlds and actions; Enter runs; Esc closes and returns focus', async () => {
  await reset();
  await page.locator('#home-tab').focus();
  await page.keyboard.press('Control+k');
  assert.equal(await page.locator('#command-palette').evaluate(d => d.open), true);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'command-input');
  await page.keyboard.type('friends');
  assert.match(await page.locator('#command-list [role="option"][aria-selected="true"]').textContent(), /Friends/);
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#command-palette').evaluate(d => d.open), false);
  assert.equal(await shown('friends-panel'), true);
  // Worlds are listed by name; choosing one opens it.
  await page.keyboard.press('Control+k'); await page.keyboard.type('mossy');
  assert.match(await page.locator('#command-list [role="option"][aria-selected="true"]').textContent(), /Mossy Hollow/);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
  assert.equal(await shown('operate-panel'), true);
  // World tabs are reachable from the palette once a world is open.
  await page.keyboard.press('Control+k'); await page.keyboard.type('addresses');
  await page.keyboard.press('Enter');
  assert.equal(await shown('tunnels-panel'), true);
  // Arrow keys move the selection; Esc closes and restores focus.
  await page.locator('#operate-tab').click();
  await page.locator('#operate-tab').focus();
  await page.keyboard.press('Control+k');
  const first = await page.locator('#command-list [aria-selected="true"]').textContent();
  await page.keyboard.press('ArrowDown');
  assert.notEqual(await page.locator('#command-list [aria-selected="true"]').textContent(), first);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#command-palette').evaluate(d => d.open), false);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'operate-tab');
  // No match says so in plain words.
  await page.keyboard.press('Control+k'); await page.keyboard.type('zzzz-nothing');
  assert.match(await page.locator('#command-empty').textContent(), /No matches/);
  await page.keyboard.press('Escape');
  assert.deepEqual(errors, []);
});

test('motion: pages fade in; reduced motion (OS or app setting) turns it off', async () => {
  await reset(); await openWorld();
  await click('#console-tab');
  assert.equal(await page.locator('#console-panel').evaluate(n => getComputedStyle(n).animationName), 'seed-page-enter');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await click('#players-tab');
  assert.equal(await page.locator('#players-panel').evaluate(n => getComputedStyle(n).animationName), 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => { document.documentElement.dataset.motion = 'reduced'; });
  await click('#mods-tab');
  assert.equal(await page.locator('#mods-panel').evaluate(n => getComputedStyle(n).animationName), 'none');
  await page.evaluate(() => { document.documentElement.dataset.motion = 'full'; });
});

test('focus: keyboard focus on navigation, tabs and buttons shows the accent ring', async () => {
  await reset(); await openWorld();
  for (const id of ['home-tab', 'operate-tab', 'rail-add-server', 'command-open', 'quit-app']) {
    await page.locator('#' + id).focus();
    await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
    const ring = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return { id: document.activeElement.id, shadow: s.boxShadow, outline: s.outlineStyle }; });
    assert.equal(ring.id, id);
    assert.ok(ring.shadow !== 'none' || ring.outline !== 'none', id + ' shows a focus ring');
  }
});
