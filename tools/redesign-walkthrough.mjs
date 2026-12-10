// Redesign 7/7: the brief's section 10C journeys, walked KEYBOARD-FIRST through the real renderer (index.html + every
// renderer script) in a real Electron window via the TEST-ONLY bridge tools/dashboard-fixture-preload.cjs. No backend,
// network, playit or Minecraft: each step checks what the renderer shows and which IPC call it made.
// Also: a Tab-order walk on the main pages that reports any focusable control without a visible focus indicator, and
// every console error / page error seen on the way.
// Usage: node tools/redesign-walkthrough.mjs --profile-root=<absolute disposable dir> [--out=<dir for screenshots>]
//        [--size=1000x700] [--theme=dark] [--reduced-motion]
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, context, openTab } from './desktop-feature-qa-check.mjs';
import { solo, running, empty, account, quietAccount, ownerGroups } from './redesign-baseline.mjs';

const option = name => process.argv.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3);

/** Tab through the page from the top; every stop must show a focus indicator (outline or ring). */
async function focusWalk(page, label, max = 80) {
  await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); });
  await page.locator('body').focus().catch(() => {});
  const seen = [], missing = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const el = document.activeElement; if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      const ring = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== 'none');
      const r = el.getBoundingClientRect();
      const name = (el.id ? '#' + el.id : el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/)[0] : '')) + ' "' + (el.getAttribute('aria-label') || el.textContent || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 40) + '"';
      return { name, ring, onScreen: r.width > 0 && r.height > 0 };
    });
    if (!stop) continue;
    if (seen.includes(stop.name)) break; // wrapped around
    seen.push(stop.name);
    if (!stop.ring && stop.onScreen) missing.push(stop.name);
  }
  return { label, stops: seen.length, missing };
}

const steps = [];
async function step(name, run) {
  try { const detail = await run(); steps.push({ name, ok: true, detail: detail ?? '' }); console.log('PASS ' + name + (detail ? ' — ' + detail : '')); }
  catch (error) { steps.push({ name, ok: false, detail: error.message.split('\n')[0] }); console.log('FAIL ' + name + ' — ' + error.message.split('\n')[0]); }
}
const expect = (ok, message) => { if (!ok) throw new Error(message); };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = option('profile-root'), out = option('out');
  if (!root || !path.isAbsolute(root)) throw new Error('Explicit absolute --profile-root is required');
  const size = (option('size') ?? '1000x700').split('x').map(Number), theme = option('theme') ?? 'dark';
  const reduced = process.argv.includes('--reduced-motion');
  await mkdir(root, { recursive: true }); if (out) await mkdir(out, { recursive: true });
  const { app, page, errors } = await launch(await mkdtemp(path.join(root, 'walk-')));
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
  const qa = context({ app, page, root, size, theme });
  await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const calls = method => page.evaluate(m => window.dashboardFixture.read().calls.filter(c => c.method === m), method);
  const shot = async name => { if (out) await page.screenshot({ path: path.join(out, `walk-${name}--${theme}-${size.join('x')}${reduced ? '-reduced' : ''}.png`) }); };
  const key = async (combo, wait = 350) => { await page.keyboard.press(combo); await page.waitForTimeout(wait); };
  const visible = sel => page.locator(sel).first().isVisible();
  try {
    // 1. Opening and navigating: palette, page shortcuts, world tabs, world switching, back.
    await step('open and navigate with the keyboard', async () => {
      await qa.reset(solo);
      await key('Control+k'); expect(await visible('#command-palette, .command-palette, [role=dialog][aria-label*="Search"]'), 'Ctrl+K opens the palette');
      await page.keyboard.type('Mossy'); await key('Enter', 600);
      expect(await page.evaluate(() => document.body.classList.contains('in-workspace')), 'Enter in the palette opens the world');
      await key('Alt+2'); expect(await visible('#console-panel'), 'Alt+2 opens Console');
      await key('Alt+6'); expect(await visible('#peers-panel') || await visible('#tunnels-panel'), 'Alt+6 opens Sharing');
      await key('Alt+1'); expect(await visible('#operate-panel'), 'Alt+1 back to Overview');
      await key('Alt+ArrowDown', 600); const second = (await page.locator('#server-name').textContent()).trim();
      await key('Alt+ArrowUp', 600); const first = (await page.locator('#server-name').textContent()).trim();
      expect(second !== first, `Alt+↓/↑ switch worlds (${first} → ${second})`);
      await key('Control+2'); expect(await visible('#friends-panel'), 'Ctrl+2 opens Friends');
      await key('Control+,'); expect(await visible('#settings-panel'), 'Ctrl+, opens App settings');
      await key('Alt+ArrowLeft'); expect(await visible('#friends-panel'), 'Alt+← goes back');
      await key('Control+1'); expect(await visible('#home-panel'), 'Ctrl+1 opens Home');
      await shot('navigate');
      return `${first} ⇄ ${second}`;
    });
    // 2. Creating a world from the setup guide (Ctrl+N), keyboard only.
    await step('create a world with Ctrl+N and the keyboard', async () => {
      await qa.reset(f => { empty(f); f.responses = { ...(f.responses ?? {}), listServerVersions: { value: { latest: '1.21.1', versions: [{ id: '1.21.1' }, { id: '1.20.6' }] } }, discoverJava: { value: [] } }; });
      await key('Control+n', 600); expect(await visible('#setup-dialog'), 'Ctrl+N opens the setup guide');
      if (!(await visible('#setup-create-form'))) { await page.locator('#setup-choose-create').focus(); await key('Enter', 500); }
      await page.locator('#setup-name').focus(); await page.keyboard.type('Keyboard Test');
      await page.waitForFunction(() => document.querySelector('#setup-version')?.options?.length > 0, null, { timeout: 8000 });
      await page.locator('#setup-create').focus(); await key('Enter', 1200);
      const made = await calls('createServer');
      expect(made.length === 1, 'createServer was called once (got ' + made.length + ')');
      await shot('create');
      return JSON.stringify({ name: made[0].payload?.name, loader: made[0].payload?.loader ?? made[0].payload?.kind ?? null });
    });
    // 3. Starting and stopping a world.
    await step('start with Ctrl+Enter, then stop', async () => {
      await qa.reset(solo); await qa.open('alpha');
      await key('Control+Enter', 700);
      expect((await calls('startServer')).length === 1, 'Ctrl+Enter starts the open world');
      await qa.reset(f => running(f)); await qa.open('alpha');
      await page.locator('#stop-server').focus(); await key('Enter', 700);
      expect((await calls('stopServer')).length === 1, 'Enter on Stop server stops it');
      await shot('stop');
    });
    // 4. Server information: Overview facts and copying the join address.
    await step('copy the join address with Ctrl+Shift+C', async () => {
      await qa.reset(solo); await qa.open('alpha');
      await key('Control+Shift+C', 600);
      const toast = await page.locator('#toast-stack').textContent();
      expect(/Copied/i.test(toast), 'a Copied toast confirms it (toast: ' + toast.trim().slice(0, 60) + ')');
      return toast.trim().slice(0, 60);
    });
    // 5. Creating a hosting group from Friends → New group, keyboard only.
    await step('create a hosting group from Friends → New group', async () => {
      await qa.reset(quietAccount); await key('Control+2', 800);
      await page.locator('#friends-new-group').focus(); await key('Enter', 400);
      expect(await visible('#friends-new-group-menu'), 'the world menu opens');
      await key('Enter', 1200); // the first free world is focused
      const opened = await page.evaluate(() => document.body.classList.contains('in-workspace') && !document.getElementById('peers-panel').hidden);
      expect(opened, 'choosing a world opens its Sharing → Group page');
      await page.locator('#hosting-start-group').focus(); await key('Enter', 1200);
      expect((await calls('accountStartGroup')).length === 1, 'Enter on “Create a group for this world” creates the group');
      await shot('new-group');
      return 'world chosen → Sharing → Group → group created';
    });
    // 6. Inviting a friend to host.
    await step('invite a friend to host from Sharing → Group', async () => {
      await qa.reset(ownerGroups); await qa.open('alpha'); await openTab(page, 'peers-tab'); await page.waitForTimeout(600);
      const invite = page.locator('#hosting-friend-list [data-host-invite="bob_builder"]');
      await invite.scrollIntoViewIfNeeded(); await invite.focus(); await key('Enter', 900);
      const sent = (await calls('accountSend')).length;
      expect(sent === 1, 'accountSend was called once (got ' + sent + ')');
      await shot('invite');
    });
    // 7. Settings: categories with arrow keys, a toggle with Space, Save with Enter.
    await step('App settings with arrows, Space and Enter', async () => {
      await qa.reset(solo); await key('Control+,', 500);
      await page.locator('#settings-cat-appearance').focus(); await key('ArrowRight');
      expect(await visible('#start-at-login'), 'ArrowRight moves to App');
      await page.locator('#start-at-login').focus(); await key('Space');
      await page.locator('#save-settings').focus(); await key('Enter', 700);
      const saved = (await calls('saveAppHostingPrefs')).length + (await calls('saveSettings')).length;
      expect(saved > 0, 'Save settings saved the change');
      await key('ArrowRight'); // no-op outside the tablist; Advanced via the tab row:
      await page.locator('#settings-cat-advanced').focus(); await key('Enter');
      expect(await visible('#advanced-peers'), 'Advanced holds direct transfers');
      await shot('settings');
    });
    // 8. Loading, error and empty states.
    await step('error banner: Dismiss by keyboard', async () => {
      await qa.reset(f => { solo(f); f.fail = 'selectServer'; }); await page.locator('#server-list [data-action="open"][data-id="bravo"]').first().focus(); await key('Enter', 700);
      expect(await visible('#error-banner'), 'the error banner shows');
      await page.locator('#dismiss-error').focus(); await key('Enter');
      expect(!(await visible('#error-banner')), 'Enter on Dismiss closes it');
    });
    await step('Escape closes dialogs and menus', async () => {
      await qa.reset(account); await page.locator('#profile-open').focus(); await key('Enter', 600);
      expect(await page.evaluate(() => document.querySelector('#profile-dialog').open), 'Enter opens Profile');
      await key('Escape', 400);
      expect(!(await page.evaluate(() => document.querySelector('#profile-dialog').open)), 'Escape closes Profile');
      expect(await page.evaluate(() => document.activeElement?.id === 'profile-open'), 'focus returns to the Profile button');
    });
    // Tab order and visible focus on the main pages.
    const focus = [];
    await qa.reset(solo); focus.push(await focusWalk(page, 'Home'));
    await qa.open('alpha'); focus.push(await focusWalk(page, 'World overview'));
    await qa.reset(quietAccount); await key('Control+2', 700); focus.push(await focusWalk(page, 'Friends'));
    await key('Control+,', 500); focus.push(await focusWalk(page, 'App settings'));
    for (const f of focus) console.log(`FOCUS ${f.label}: ${f.stops} stops, ${f.missing.length} without a visible indicator${f.missing.length ? ': ' + f.missing.join(', ') : ''}`);
    const report = { size, theme, reduced, steps, focus, pageErrors: errors, consoleErrors };
    if (out) await writeFile(path.join(out, `walk-${theme}-${size.join('x')}${reduced ? '-reduced' : ''}.json`), JSON.stringify(report, null, 1));
    console.log(`DONE ${steps.filter(s => s.ok).length}/${steps.length} journeys passed, ${errors.length} page errors, ${consoleErrors.length} console errors`);
    if (errors.length) console.log('PAGE ERRORS\n' + errors.join('\n'));
    if (consoleErrors.length) console.log('CONSOLE ERRORS\n' + [...new Set(consoleErrors)].join('\n'));
  } finally { app.process().kill(); await app.close().catch(() => {}); }
  process.exit(0);
}
