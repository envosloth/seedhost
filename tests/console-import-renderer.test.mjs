import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

// Console Clear + reset on Start, and ONE Import button (folder or .zip) with the name dialog for both.
// Headed Electron + REAL renderer through the TEST-ONLY fixture bridge; no backend, network or Minecraft.
let app, page, root;
const errors = [];
before(async () => {
  const scratch = process.env.TMPDIR || (process.platform === 'win32' && path.join(process.env.LOCALAPPDATA, 'hermes/cache/scratch'));
  if (!scratch) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-console-import-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForSelector('#splash', { state: 'attached', timeout: 20000 });
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } });
async function reset(mutate) {
  await page.bringToFront(); await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash')?.hidden);
  if (mutate) {
    const f = await page.evaluate(() => window.dashboardFixture.read());
    mutate(f);
    await page.evaluate(f => { window.dashboardFixture.set(f); document.dispatchEvent(new Event('visibilitychange')); }, f);
    await page.waitForTimeout(400);
  }
}
const calls = method => page.evaluate(m => window.dashboardFixture.read().calls.filter(c => c.method === m).map(c => c.payload), method);
const LOGS = ['[12:00:01] [Server thread/INFO]: Starting minecraft server', '[12:00:02] [Server thread/WARN]: Something odd', '[12:00:03] [Server thread/INFO]: Done (3.2s)!'];
const withLogs = f => { f.state.logs = LOGS.slice(); f.dashboard.alpha.logs = LOGS.slice(); };
async function openConsole() {
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
  await page.locator('#console-tab').click();
  await page.waitForFunction(() => /Done/.test(document.querySelector('#console-lines').textContent));
}
const FOLDER = { token: '0123abcd-0123-4abc-8def-0123456789ac', filename: 'my_old-server', kind: 'folder' };
const ZIP = { token: '0123abcd-0123-4abc-8def-0123456789ab', filename: 'Survival SMP.zip', bytes: 1024 };

test('console: Clear empties the view at once, asks the app to clear, and Follow/Jump keep working', async () => {
  await reset(withLogs);
  await openConsole();
  const clear = page.locator('#console-clear');
  assert.equal(await clear.isVisible(), true, 'a Clear button sits in the console toolbar');
  assert.ok(await clear.getAttribute('data-hint'), 'Clear has a hover/focus description');
  assert.ok(await clear.locator('svg.icon').count() >= 1, 'Clear has an icon');
  await clear.click();
  assert.equal(await page.locator('#console-lines').textContent(), '', 'the view is empty right away');
  assert.equal(await page.locator('#console-counts').isHidden(), true, 'warning counts are reset');
  assert.deepEqual(await calls('clearConsole'), [{ id: 'alpha' }]);
  // The app answers with an empty log; new output then appears and Follow keeps it in view.
  await page.evaluate(() => { const f = window.dashboardFixture.read(); f.state.logs = ['[12:01:00] [Server thread/INFO]: After clear']; f.dashboard.alpha.logs = f.state.logs.slice(); window.dashboardFixture.set({ state: f.state, dashboard: f.dashboard }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForFunction(() => /After clear/.test(document.querySelector('#console-lines').textContent));
  assert.equal(await page.locator('#follow-logs').isChecked(), true);
  assert.equal(await page.locator('#console-jump').isHidden(), true);
  await page.locator('#follow-logs').uncheck();
  assert.equal(await page.locator('#console-jump').isVisible(), true);
  await page.locator('#console-jump').click();
  assert.equal(await page.locator('#follow-logs').isChecked(), true, 'Jump to latest resumes following after a clear');
});

test('console: pressing Start clears the previous run’s output from the view', async () => {
  await reset(f => { withLogs(f); f.holdCalls = ['startServer']; });
  await openConsole();
  await page.locator('#operate-tab').click();
  await page.locator('#start-server').click();
  await page.locator('#console-tab').click();
  await page.waitForFunction(() => document.querySelector('#console-lines').textContent === '');
  assert.equal(await page.locator('#console-lines').textContent(), '');
  await page.evaluate(() => window.dashboardFixture.releaseCall('startServer'));
});

test('a log-clear push event empties that world’s console', async () => {
  await reset(withLogs);
  await openConsole();
  assert.equal(await page.evaluate(() => typeof window.seedDashboard?.clearLogs), 'function');
  await page.evaluate(() => window.seedDashboard.clearLogs('bravo'));
  assert.match(await page.locator('#console-lines').textContent(), /Done/, 'another world’s clear leaves this one alone');
  await page.evaluate(() => window.seedDashboard.clearLogs('alpha'));
  assert.equal(await page.locator('#console-lines').textContent(), '');
});

test('one Import button: no separate .zip buttons anywhere', async () => {
  await reset();
  for (const id of ['import-server-zip', 'import-zip-empty', 'setup-import-zip']) assert.equal(await page.locator('#' + id).count(), 0, id + ' is gone');
  assert.equal(await page.locator('#import-server').count(), 1);
  assert.ok(await page.locator('#import-server').getAttribute('data-hint'), 'Import says it takes a folder or a .zip on hover');
  // Command palette: a single import entry, and Ctrl+Shift+O opens the same chooser.
  await page.locator('#home-tab').focus();
  await page.keyboard.press('Control+k'); await page.keyboard.type('import');
  const options = await page.locator('#command-list [role="option"]').allTextContents();
  assert.equal(options.filter(o => /import/i.test(o)).length, 1, 'one Import entry: ' + options.join(' | '));
  assert.doesNotMatch(options.join(' '), /\.zip/);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#zip-import-dialog[open]');
  await page.locator('#zip-import-cancel').click();
  await page.locator('#home-tab').focus();
  await page.keyboard.press('Control+Shift+O');
  await page.waitForSelector('#zip-import-dialog[open]');
  assert.equal(await page.locator('#import-pick-folder').isVisible(), true);
  assert.equal(await page.locator('#import-pick-zip').isVisible(), true);
});

test('import a folder: the chooser takes a folder, the name dialog is prefilled, and the folder import runs', async () => {
  await reset(f => { f.responses = { chooseServerFolder: { value: FOLDER } }; });
  await page.locator('#import-server').click();
  await page.waitForSelector('#zip-import-dialog[open]');
  assert.equal(await page.locator('#zip-import-name').isVisible(), false, 'no name field until something is chosen');
  assert.equal(await page.locator('#zip-import-go').isDisabled(), true);
  await page.locator('#import-pick-folder').click();
  await page.waitForFunction(() => document.querySelector('#zip-import-name').offsetParent !== null);
  assert.deepEqual(await calls('chooseServerFolder'), [{}]);
  assert.equal(await page.locator('#zip-import-name').inputValue(), 'my old server', 'folder name, cleaned up');
  assert.match(await page.locator('#zip-import-file').textContent(), /my_old-server/);
  await page.locator('#zip-import-name').fill('Old SMP');
  await page.locator('#zip-import-go').click();
  await page.waitForFunction(() => !document.querySelector('#zip-import-dialog').open);
  assert.deepEqual(await calls('importServerFolder'), [{ token: FOLDER.token, name: 'Old SMP', eulaAccepted: true }]);
  assert.deepEqual(await calls('importServer'), [], 'the old nameless folder import is not used');
});

test('import a .zip from the same chooser, and from the empty Home and the setup guide', async () => {
  await reset(f => { f.state.server = null; f.state.servers = []; f.serverMap = {}; f.responses = { chooseServerZip: { value: ZIP } }; });
  await page.locator('#import-server-empty').click();
  await page.waitForSelector('#zip-import-dialog[open]');
  await page.locator('#import-pick-zip').click();
  await page.waitForFunction(() => document.querySelector('#zip-import-name').offsetParent !== null);
  assert.equal(await page.locator('#zip-import-name').inputValue(), 'Survival SMP');
  await page.locator('#zip-import-go').click();
  await page.waitForFunction(() => !document.querySelector('#zip-import-dialog').open);
  assert.deepEqual(await calls('importServerZip'), [{ token: ZIP.token, name: 'Survival SMP', eulaAccepted: true }]);
  // The setup guide's "Use a server I already have" opens the same chooser.
  await reset(f => { f.state.server = null; f.state.servers = []; f.serverMap = {}; });
  await page.locator('#nav-setup').click(); await page.waitForTimeout(300);
  await page.locator('[data-setup-step="server"]').click().catch(() => {}); await page.waitForTimeout(200);
  if (!(await page.locator('#setup-choices').isVisible())) await page.locator('#setup-back').click().catch(() => {});
  await page.locator('#setup-import').click();
  await page.waitForSelector('#zip-import-dialog[open]');
  assert.equal(await page.locator('#setup-dialog').evaluate(d => d.open), false, 'the guide steps aside for the chooser');
  assert.deepEqual(await calls('importServer'), []);
});

test('drag and drop: a dropped folder or .zip opens the name dialog', async () => {
  await reset(f => { f.responses = { chooseServerFolder: { value: FOLDER }, chooseServerZip: { value: ZIP } }; f.dropPaths = { 'my_old-server': 'C:\\Users\\me\\my_old-server', 'Survival SMP.zip': 'C:\\Users\\me\\Survival SMP.zip' }; });
  const drop = name => page.evaluate(name => {
    const dt = new DataTransfer(); dt.items.add(new File([''], name));
    window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
    window.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, name);
  await drop('my_old-server');
  await page.waitForSelector('#zip-import-dialog[open]');
  assert.deepEqual(await calls('chooseServerFolder'), [{ path: 'C:\\Users\\me\\my_old-server' }]);
  assert.equal(await page.locator('#zip-import-name').inputValue(), 'my old server');
  await page.locator('#zip-import-cancel').click();
  await drop('Survival SMP.zip');
  await page.waitForSelector('#zip-import-dialog[open]');
  assert.deepEqual(await calls('chooseServerZip'), [{ path: 'C:\\Users\\me\\Survival SMP.zip' }]);
  assert.deepEqual(errors, []);
});
