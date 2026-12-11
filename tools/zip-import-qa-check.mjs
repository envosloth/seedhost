// Visual QA for importing a server from a .zip (drop or pick): Home, the setup guide's choices, the drop target, the
// import dialog (ready, unpacking with progress, refused) and the new world's Overview afterwards. Real renderer in a
// real Electron window through the TEST-ONLY fixture bridge; no backend, files, network or Minecraft.
// Usage: node tools/zip-import-qa-check.mjs --profile-root=<absolute scratch dir> --out=<shots dir> [--phase=before|after]
//        [--sizes=1000x700,1440x900] [--themes=dark,light] [--reduced-motion]
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { launch } from './desktop-feature-qa-check.mjs';

const arg = (name, fallback) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const rootArg = arg('profile-root');
if (!rootArg || !path.isAbsolute(rootArg)) throw new Error('--profile-root=<absolute disposable dir> is required');
const out = arg('out', path.join(rootArg, 'shots'));
const phase = arg('phase', 'after');
const sizes = arg('sizes', '1000x700,1440x900').split(',').map(s => s.split('x').map(Number));
const themes = arg('themes', 'dark,light').split(',');
const reduced = process.argv.includes('--reduced-motion');
await mkdir(rootArg, { recursive: true });
const root = await mkdtemp(path.join(rootArg, 'zipqa-'));
const { app, page, errors } = await launch(root, reduced ? ['--force-prefers-reduced-motion'] : []);
const problems = [];
const check = (ok, message) => { if (!ok) problems.push(message); };
if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' });

async function reset(size, theme, mutate) {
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
async function shot(size, theme, name) {
  const file = path.join(out, `${theme}-${size[0]}x${size[1]}${reduced ? '-reduced' : ''}-${name}.png`);
  await mkdir(path.dirname(file), { recursive: true });
  await page.waitForTimeout(200);
  await page.screenshot({ path: file }); console.log('SCREENSHOT ' + file);
}
const fits = selector => page.locator(selector).first().evaluate(el => el.scrollWidth <= el.clientWidth + 1);
const ZIP = { token: '0123abcd-0123-4abc-8def-0123456789ab', filename: 'Survival SMP (Fabric 1.21.1).zip', bytes: 734003200 };
const created = { id: 'zipped', name: 'Survival SMP', state: 'offline', ownerName: 'This PC', serverDir: '/fixture/zipped', storeDir: '/fixture/store/zipped', snapshotId: 'zipped-backup', ownership: { state: 'owned', owner: 'a'.repeat(64) }, profile: { executable: 'C:/java/bin/java.exe', args: ['-Xmx4096M', '-jar', 'fabric-server-launch.jar', 'nogui'] }, mods: { server: [{ name: 'lithium.jar', size: 1000 }], client: [] }, modTarget: { loader: 'fabric', gameVersion: '1.21.1', detected: false }, playerPort: 25570 };

for (const size of sizes) for (const theme of themes) {
  // Home (library and empty) and the setup guide's choices.
  await reset(size, theme);
  await shot(size, theme, 'home-library');
  await reset(size, theme, empty);
  await shot(size, theme, 'home-empty');
  await page.locator('#nav-setup').click().catch(() => {}); await page.waitForTimeout(300); await page.locator('[data-setup-step="server"]').click().catch(() => {}); await page.waitForTimeout(200); if (!(await page.locator('#setup-choices').isVisible())) await page.locator('#setup-back').click().catch(() => {});
  await page.waitForTimeout(400);
  await shot(size, theme, 'setup-choices');
  if (phase === 'before') continue;

  // Dragging a file over Home shows the drop target.
  await reset(size, theme, empty);
  await page.evaluate(() => { const dt = new DataTransfer(); dt.items.add(new File(['x'], 'server.zip', { type: 'application/zip' })); window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true })); window.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true })); });
  await page.waitForTimeout(300);
  check(await page.locator('#zip-drop-overlay').isVisible(), `${theme} ${size}: drop target not shown while dragging`);
  await shot(size, theme, 'drop-target');
  await page.evaluate(() => window.dispatchEvent(new DragEvent('dragleave', { bubbles: true, clientX: 0, clientY: 0 })));
  await page.waitForTimeout(300);
  check(!(await page.locator('#zip-drop-overlay').isVisible()), `${theme} ${size}: drop target stays after leaving`);

  // Ready to import: picked .zip, name and EULA.
  await reset(size, theme, f => { empty(f); f.responses = { chooseServerZip: { value: ZIP } }; f.holdCalls = ['importServerZip']; f.createdServer = created; });
  await page.locator('#import-server-empty').click();
  await page.waitForSelector('#zip-import-dialog[open]');
  await page.locator('#import-pick-zip').click(); await page.waitForFunction(() => !document.querySelector('#import-details').hidden);
  check(await page.locator('#zip-import-name').inputValue() === 'Survival SMP (Fabric 1.21.1)', 'name prefilled from the file name');
  check(await fits('#zip-import-file'), `${theme} ${size}: file name cut off`);
  check(await page.locator('#zip-import-go').isEnabled(), 'Import is ready once a name is there');
  check(await page.locator('#zip-import-eula-link').isVisible(), 'EULA link shown');
  await shot(size, theme, 'dialog-ready');
  // Keyboard: Tab order name → EULA → Cancel → Import, each with a visible focus ring.
  await page.locator('#zip-import-name').focus();
  const order = [];
  for (let i = 0; i < 4; i++) { order.push(await page.evaluate(() => [document.activeElement.id, getComputedStyle(document.activeElement).outlineStyle !== 'none' || getComputedStyle(document.activeElement).boxShadow !== 'none'])); await page.keyboard.press('Tab'); }
  check(order.map(o => o[0]).join(',') === 'zip-import-name,zip-import-eula-link,zip-import-cancel,zip-import-go', `tab order ${order.map(o => o[0])}`);
  check(order.every(o => o[1]), `focus ring missing: ${order.filter(o => !o[1]).map(o => o[0])}`);
  await page.locator('#zip-import-go').hover();
  await shot(size, theme, 'dialog-ready-hover');
  // Unpacking: progress from state.zipImport while the call is held.
  await page.locator('#zip-import-go').click();
  await page.evaluate(() => { const f = window.dashboardFixture.read(); f.state.busy = 'importServerZip'; f.state.zipImport = { phase: 'extracting', doneBytes: 314572800, totalBytes: 734003200, doneFiles: 1200, totalFiles: 2900 }; window.dashboardFixture.set({ state: f.state }); });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(1200);
  check(await page.locator('#zip-import-progress').isVisible(), 'progress shown while importing');
  check(/42%/.test(await page.locator('#zip-import-percent').textContent()), 'percent shown');
  await shot(size, theme, 'dialog-unpacking');
  // Done: the new world's Overview.
  await page.evaluate(() => { const f = window.dashboardFixture.read(); f.state.busy = null; f.state.zipImport = null; const c = f.createdServer; f.serverMap[c.id] = c; f.state.server = c; f.state.servers.push({ id: c.id, name: c.name, active: true, state: 'offline', ownerName: 'This PC', configured: true, autoStart: false, publicJoinAddress: null }); window.dashboardFixture.set({ state: f.state, serverMap: f.serverMap, responses: {} }); window.dashboardFixture.releaseCall('importServerZip'); });
  await page.waitForTimeout(1200);
  check(!(await page.locator('#zip-import-dialog').evaluate(d => d.open)), 'dialog closes after import');
  check(await page.evaluate(() => document.body.classList.contains('in-workspace')), 'opens the new world');
  check(await page.locator('#operate-tab').getAttribute('aria-selected') === 'true', 'on Overview');
  await shot(size, theme, 'after-import-overview');

  // Refused zip: a plain error in the dialog, form kept.
  await reset(size, theme, f => { empty(f); f.responses = { chooseServerZip: { value: ZIP }, importServerZip: { error: 'This .zip holds a world save, not a whole server folder.' } }; });
  await page.locator('#import-server-empty').click();
  await page.waitForSelector('#zip-import-dialog[open]');
  await page.locator('#import-pick-zip').click(); await page.waitForFunction(() => !document.querySelector('#import-details').hidden);
  await page.locator('#zip-import-go').click();
  await page.waitForTimeout(800);
  check(await page.locator('#zip-import-error').isVisible(), 'error shown in the dialog');
  check(!/Error invoking/.test(await page.locator('#zip-import-error').textContent()), 'Electron prefix stripped');
  await shot(size, theme, 'dialog-error');

  // Setup guide: its import choice opens the same chooser, and the .zip option the name step.
  await reset(size, theme, f => { empty(f); f.responses = { chooseServerZip: { value: ZIP } }; });
  await page.locator('#nav-setup').click(); await page.waitForTimeout(300); await page.locator('[data-setup-step="server"]').click(); await page.waitForTimeout(300); if (!(await page.locator('#setup-choices').isVisible())) { await page.locator('#setup-back').click(); await page.waitForTimeout(300); }
  check(await page.locator('#setup-import').isVisible(), 'setup guide offers the import');
  await page.locator('#setup-import').hover(); await shot(size, theme, 'setup-choices-hover');
  await page.locator('#setup-import').click(); await page.waitForTimeout(400);
  await page.locator('#import-pick-zip').click(); await page.waitForTimeout(400);
  check(await page.locator('#zip-import-dialog').evaluate(d => d.open), 'setup import choice opens the import dialog');
  await shot(size, theme, 'setup-zip-dialog');
}
check(!errors.length, 'page errors: ' + errors.join(' | '));
await app.close();
if (problems.length) { console.log('PROBLEMS\n' + problems.join('\n')); process.exitCode = 1; } else console.log('ZIP IMPORT QA PASSED');
