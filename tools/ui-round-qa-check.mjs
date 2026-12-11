// Visual QA for the console (Clear, reset on start), the one Import button (folder or .zip, name dialog) and the
// world-name dice. Real renderer in a real Electron window through the TEST-ONLY fixture bridge; no backend, files,
// network or Minecraft.
// Usage: node tools/ui-round-qa-check.mjs --profile-root=<absolute scratch dir> --out=<shots dir> [--phase=before|after]
//        [--sizes=1000x700,1440x900] [--themes=dark,light] [--reduced-motion]
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
async function launch(root, extraArgs = []) {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [...extraArgs, path.join(project, 'tools/dashboard-fixture-main.cjs'), '--profile-root=' + path.join(root, 'profile')], env, cwd: project });
  const page = await app.firstWindow(); page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // The window can exist before index.html has loaded: wait for the splash to be in the page first.
  await page.waitForSelector('#splash', { state: 'attached', timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('#splash')?.hidden);
  return { app, page, errors };
}

const arg = (name, fallback) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const rootArg = arg('profile-root');
if (!rootArg || !path.isAbsolute(rootArg)) throw new Error('--profile-root=<absolute disposable dir> is required');
const out = arg('out', path.join(rootArg, 'shots'));
const phase = arg('phase', 'after');
const sizes = arg('sizes', '1000x700,1440x900').split(',').map(s => s.split('x').map(Number));
const themes = arg('themes', 'dark,light').split(',');
const reduced = process.argv.includes('--reduced-motion');
await mkdir(rootArg, { recursive: true });
const root = await mkdtemp(path.join(rootArg, 'uiround-qa-'));
const { app, page, errors } = await launch(root, reduced ? ['--force-prefers-reduced-motion'] : []);
const problems = [];
const check = (ok, message) => { if (!ok) problems.push(message); };
if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' });

async function reset(size, theme, mutate) {
  await page.bringToFront();
  await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await app.evaluate(({ BrowserWindow }, [w, h]) => { const win = BrowserWindow.getAllWindows()[0]; if (win.isMaximized()) win.unmaximize(); win.setSize(w, h); }, size);
  await page.waitForFunction(([w]) => Math.abs(innerWidth - w) < 40, size);
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
  if (mutate) {
    const f = await page.evaluate(() => window.dashboardFixture.read());
    mutate(f);
    await page.evaluate(f => { window.dashboardFixture.set(f); document.dispatchEvent(new Event('visibilitychange')); }, f);
  }
  await page.waitForTimeout(400);
}
const empty = f => { f.state.server = null; f.state.servers = []; f.serverMap = {}; };
const LOGS = Array.from({ length: 40 }, (_, i) => i === 12 ? '[12:00:12] [Server thread/WARN]: Can\'t keep up! Is the server overloaded?' : i === 30 ? '[12:00:30] [Server thread/ERROR]: Failed to load mod config' : `[12:00:${String(i).padStart(2, '0')}] [Server thread/INFO]: Preparing spawn area: ${i * 2}%`);
const withLogs = f => { f.state.logs = LOGS.slice(); f.dashboard.alpha.logs = LOGS.slice(); };
async function shot(size, theme, name) {
  const file = path.join(out, `${theme}-${size[0]}x${size[1]}${reduced ? '-reduced' : ''}-${name}.png`);
  await mkdir(path.dirname(file), { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: file }); console.log('SCREENSHOT ' + file);
}
const fits = selector => page.locator(selector).first().evaluate(el => el.scrollWidth <= el.clientWidth + 1);
async function openConsole() {
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
  await page.locator('#console-tab').click();
  await page.waitForTimeout(300);
}
async function openSetupChoices() {
  await page.locator('#nav-setup').click().catch(() => {}); await page.waitForTimeout(300);
  await page.locator('[data-setup-step="server"]').click().catch(() => {}); await page.waitForTimeout(200);
  if (!(await page.locator('#setup-choices').isVisible())) await page.locator('#setup-back').click().catch(() => {});
  await page.waitForTimeout(400);
}
const ZIP = { token: '0123abcd-0123-4abc-8def-0123456789ab', filename: 'Survival SMP (Fabric 1.21.1).zip', bytes: 734003200 };
const FOLDER = { token: '0123abcd-0123-4abc-8def-0123456789ac', filename: 'my_old-server', kind: 'folder' };

for (const size of sizes) for (const theme of themes) {
  // Console with output, Home (library and empty) and the setup guide's choices.
  await reset(size, theme, withLogs);
  await openConsole();
  await shot(size, theme, 'console');
  await reset(size, theme);
  await shot(size, theme, 'home-library');
  await reset(size, theme, empty);
  await shot(size, theme, 'home-empty');
  await openSetupChoices();
  await shot(size, theme, 'setup-choices');
  if (phase === 'before') {
    await reset(size, theme, f => { empty(f); f.responses = { chooseServerZip: { value: ZIP } }; });
    await page.locator('#import-zip-empty').click();
    await page.waitForSelector('#zip-import-dialog[open]');
    await shot(size, theme, 'zip-dialog');
    continue;
  }

  // Console: Clear empties the view at once; Jump to latest and Follow still work afterwards.
  await reset(size, theme, withLogs);
  await openConsole();
  check(await page.locator('#console-clear').isVisible(), `${theme} ${size}: Clear button missing`);
  await page.locator('#console-clear').hover(); await page.waitForTimeout(500);
  await shot(size, theme, 'console-clear-hover');
  await page.locator('#console-clear').focus();
  check(await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return document.activeElement.id === 'console-clear' && (s.outlineStyle !== 'none' || s.boxShadow !== 'none'); }), `${theme} ${size}: Clear has no focus ring`);
  await page.locator('#console-clear').click(); await page.waitForTimeout(300);
  check((await page.locator('#console-lines').textContent()) === '', `${theme} ${size}: console not cleared`);
  check(await page.evaluate(() => window.dashboardFixture.read().calls.some(c => c.method === 'clearConsole' && c.payload?.id === 'alpha')), 'Clear asks the app to clear this world');
  await shot(size, theme, 'console-cleared');

  // One Import button: a small chooser (folder or .zip), then the name dialog for either.
  await reset(size, theme);
  check(await page.locator('#import-server-zip').count() === 0, 'no separate .zip button on Home');
  await page.locator('#import-server').hover(); await page.waitForTimeout(500);
  await shot(size, theme, 'home-import-hover');
  await reset(size, theme, f => { f.responses = { chooseServerFolder: { value: FOLDER }, chooseServerZip: { value: ZIP } }; f.holdCalls = ['importServerFolder']; });
  await page.locator('#import-server').click();
  await page.waitForSelector('#zip-import-dialog[open]');
  check(await page.locator('#import-pick-folder').isVisible() && await page.locator('#import-pick-zip').isVisible(), `${theme} ${size}: chooser buttons missing`);
  check(!(await page.locator('#zip-import-name').isVisible()), 'name field waits for a choice');
  await shot(size, theme, 'import-chooser');
  const order = [];
  await page.locator('#zip-import-close').focus();
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Tab'); order.push(await page.evaluate(() => [document.activeElement.id, getComputedStyle(document.activeElement).outlineStyle !== 'none' || getComputedStyle(document.activeElement).boxShadow !== 'none'])); }
  check(order.every(o => o[1]), `chooser focus ring missing: ${order.filter(o => !o[1]).map(o => o[0])}`);
  await page.locator('#import-pick-folder').click();
  await page.waitForFunction(() => document.querySelector('#zip-import-name') && !document.querySelector('#zip-import-name').closest('[hidden]'));
  check(await page.locator('#zip-import-name').inputValue() === 'my old server', `folder name prefilled: ${await page.locator('#zip-import-name').inputValue()}`);
  check(await fits('#zip-import-file'), `${theme} ${size}: folder name cut off`);
  await shot(size, theme, 'import-name-folder');
  await page.locator('#zip-import-go').click();
  await page.evaluate(() => { const f = window.dashboardFixture.read(); f.state.busy = 'importServerFolder'; f.state.zipImport = { phase: 'copying', doneBytes: 0, totalBytes: 0, doneFiles: 0, totalFiles: 0 }; window.dashboardFixture.set({ state: f.state }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(1200);
  check(await page.locator('#zip-import-progress').isVisible(), 'progress shown while importing a folder');
  await shot(size, theme, 'import-folder-progress');
  await page.evaluate(() => { const f = window.dashboardFixture.read(); f.state.busy = null; f.state.zipImport = null; window.dashboardFixture.set({ state: f.state }); window.dashboardFixture.releaseCall('importServerFolder'); });
  await page.waitForTimeout(800);

  await reset(size, theme, f => { empty(f); f.responses = { chooseServerZip: { value: ZIP }, importServerZip: { error: 'This .zip holds a world save, not a whole server folder.' } }; });
  await page.locator('#create-server-empty').waitFor();
  await page.locator('#import-server-empty').click();
  await page.waitForSelector('#zip-import-dialog[open]');
  await page.locator('#import-pick-zip').click();
  await page.waitForFunction(() => !document.querySelector('#zip-import-name').closest('[hidden]'));
  check(await page.locator('#zip-import-name').inputValue() === 'Survival SMP (Fabric 1.21.1)', 'zip name prefilled');
  await shot(size, theme, 'import-name-zip');
  await page.locator('#zip-import-go').click(); await page.waitForTimeout(800);
  check(await page.locator('#zip-import-error').isVisible(), 'error shown in the dialog');
  await shot(size, theme, 'import-error');

  // Setup guide: its import choice opens the same chooser.
  await reset(size, theme, empty);
  await openSetupChoices();
  check(await page.locator('#setup-import-zip').count() === 0, 'no separate .zip choice in the setup guide');
  await page.locator('#setup-import').click(); await page.waitForTimeout(400);
  check(await page.locator('#zip-import-dialog').evaluate(d => d.open), 'setup import opens the chooser');
  await shot(size, theme, 'setup-import-chooser');

  // Dice: a funny name in the setup guide's Create form.
  await reset(size, theme, empty);
  await page.locator('#create-server-empty').click(); await page.waitForTimeout(400);
  if (await page.locator('#setup-random-name').isVisible()) {
    await page.locator('#setup-random-name').click(); await page.waitForTimeout(300);
    check(Boolean(await page.locator('#setup-name').inputValue()), 'dice filled a name');
    check(await fits('#setup-name'), `${theme} ${size}: rolled name cut off in the field`);
    await shot(size, theme, 'setup-dice');
  } else problems.push('Create form dice not reachable');
}
check(!errors.length, 'page errors: ' + errors.join(' | '));
await app.close();
if (problems.length) { console.log('PROBLEMS\n' + problems.join('\n')); process.exitCode = 1; } else console.log('UI ROUND QA PASSED');
