import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

// Redesign 4/7: the world's tools (Console, Mods, Performance, Settings → Server / Automation / Storage, Backups).
// Headed Electron + REAL renderer through the TEST-ONLY fixture bridge; no backend, network or Minecraft.
let app, page, root;
const errors = [];
before(async () => {
  const scratch = process.env.TMPDIR || (process.platform === 'win32' && path.join(process.env.LOCALAPPDATA, 'hermes/cache/scratch'));
  if (!scratch) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-redesign-tools-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } });
async function reset(mutate) {
  await page.bringToFront(); await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  if (mutate) { const f = await fixture(); mutate(f); await set(f); }
}
async function click(selector) { await page.bringToFront(); await page.locator(selector).click(); }
const fixture = () => page.evaluate(() => window.dashboardFixture.read());
const settle = () => page.waitForFunction(() => document.querySelector('#activity-message').textContent === 'Ready');
async function set(value) { await page.evaluate(v => window.dashboardFixture.set(v), value); await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await settle(); }
const calls = method => page.evaluate(m => window.dashboardFixture.read().calls.filter(c => c.method === m), method);
const openWorld = async (id = 'alpha') => { await click(`#server-list [data-action="open"][data-id="${id}"]`); await page.waitForFunction(() => document.body.classList.contains('in-workspace')); };
const openSub = async (group, sub) => { await click('#' + group); await click('#' + sub); };
const colour = (selector, prop = 'color') => page.locator(selector).first().evaluate((n, p) => getComputedStyle(n)[p], prop);
const token = name => page.evaluate(n => { const probe = document.createElement('span'); probe.style.color = `var(${n})`; document.body.append(probe); const c = getComputedStyle(probe).color; probe.remove(); return c; }, name);
const LOGS = ['[12:00:01] [Server thread/INFO]: Starting minecraft server version 1.21.1', '[12:00:09] [Server thread/INFO]: Done (7.912s)! For help, type "help"'];
function running(f, logs = LOGS) {
  f.state.server.state = 'running'; f.state.server.processAlive = true; f.state.servers[0].state = 'running';
  f.dashboard.alpha.state = 'running'; f.state.logs = [...logs]; f.dashboard.alpha.logs = [...logs];
}

test('Storage: opening the tab never opens File Explorer; Open folder does, and the paths are copyable in full', async () => {
  await reset(); await openWorld();
  await openSub('world-settings-tab', 'server-files-tab');
  await page.waitForTimeout(400);
  assert.deepEqual(await calls('openServerFolder'), [], 'switching to Storage is navigation, not an OS side effect');
  assert.equal(await page.locator('#file-feedback').textContent(), '');
  await click('#file-open-folder');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'openServerFolder'));
  assert.deepEqual((await calls('openServerFolder'))[0].payload, { id: 'alpha' });
  // Both folders are copy fields: the whole path is visible (wraps, never an ellipsis) and Copy puts it on the clipboard.
  for (const id of ['file-current-path', 'file-store-path']) {
    assert.equal(await page.locator(`#${id}`).evaluate(n => n.closest('.copy-field') !== null), true, id + ' sits in a copy field');
    assert.equal(await page.locator(`#${id}`).evaluate(n => n.scrollWidth <= n.clientWidth + 1), true, id + ' is not cut');
  }
  await click('#file-copy-current');
  await page.waitForFunction(async () => (await window.dashboardFixture.clipboardText()) === '/fixture/alpha');
  await page.locator('#toast-stack .toast').filter({ hasText: /copied/i }).waitFor();
});

test('Keyboard: Storage copy buttons and Open folder are in Tab order with a visible focus ring', async () => {
  await reset(); await openWorld(); await openSub('world-settings-tab', 'server-files-tab');
  await page.locator('#file-copy-current').focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'file-copy-store');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'file-open-folder');
  assert.notEqual(await colour('#file-open-folder', 'outlineStyle'), 'none', 'focus ring is visible');
  assert.equal(await page.locator('#file-copy-current').getAttribute('aria-label'), 'Copy the server files folder');
});

test('Console: scrolling up pauses following with a Jump to latest button; new lines are appended without rebuilding the log', async () => {
  const many = Array.from({ length: 80 }, (_, i) => `[12:00:${String(i % 60).padStart(2, '0')}] [Server thread/INFO]: line ${i}`);
  await reset(f => running(f, many)); await openWorld(); await click('#console-tab');
  const out = page.locator('#console-output');
  await page.waitForFunction(() => { const o = document.querySelector('#console-output'); return o.scrollHeight > o.clientHeight && o.scrollTop + o.clientHeight >= o.scrollHeight - 4; });
  assert.equal(await page.locator('#console-jump').isVisible(), false);
  await out.evaluate(o => { o.scrollTop = 0; o.dispatchEvent(new Event('scroll')); });
  await page.locator('#console-jump').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#follow-logs').isChecked(), false, 'reading older output pauses following');
  // Mark the existing line nodes, then a new line arrives: the old nodes stay (no full rebuild at every refresh).
  await page.evaluate(() => { for (const n of document.querySelectorAll('#console-lines .log-line')) n.dataset.kept = '1'; });
  const f = await fixture(); const next = [...many, '[12:09:59] [Server thread/INFO]: brand new line'];
  f.state.logs = next; f.dashboard.alpha.logs = next; await set(f);
  await page.waitForFunction(() => document.querySelector('#console-lines').textContent.includes('brand new line'));
  assert.equal(await page.locator('#console-lines .log-line[data-kept="1"]').count(), 80, 'existing lines were kept');
  assert.equal(await out.evaluate(o => o.scrollTop), 0, 'a paused console does not jump while the person reads');
  await click('#console-jump');
  await page.waitForFunction(() => { const o = document.querySelector('#console-output'); return o.scrollTop + o.clientHeight >= o.scrollHeight - 4; });
  assert.equal(await page.locator('#follow-logs').isChecked(), true);
  assert.equal(await page.locator('#console-jump').isVisible(), false);
  // Copy confirms on the button itself as well as with a toast.
  await click('#console-copy');
  await page.waitForFunction(() => /Copied/.test(document.querySelector('#console-copy').textContent));
});

test('Performance: before the first reading the cards say Measuring… (muted), then live numbers replace them and keep updating', async () => {
  await reset(running); await openWorld();
  await page.waitForFunction(() => document.querySelector('#performance-cpu').textContent.length > 0);
  assert.equal(await page.locator('#performance-cpu').textContent(), 'Measuring…');
  assert.equal(await colour('#performance-cpu'), await token('--c-text-3'));
  const reading = cpu => ({ value: { serverId: 'alpha', state: 'running', sampledAt: Date.now(), pid: 4242, error: null,
    stats: { cpuPercent: 30, memoryUsedMiB: 9000, memoryTotalMiB: 16384, serverMemoryMiB: 2860, playersOnline: 1, playersMax: 20, uptimeSeconds: 120, serverCpuPercent: cpu, serverMemoryMaxMiB: 4096, tps: 20, mspt: 12 } } });
  await set({ responses: { getServerPerformance: reading(12.5) } });
  await page.waitForFunction(() => document.querySelector('#performance-cpu').textContent === '12.5%', null, { timeout: 5000 });
  assert.notEqual(await colour('#performance-cpu'), await token('--c-text-3'));
  await set({ responses: { getServerPerformance: reading(40) } });
  await page.waitForFunction(() => document.querySelector('#performance-cpu').textContent === '40%', null, { timeout: 5000 });
});

test('Server settings: grouped sections with plain labels; edits show an unsaved count and Save clears it', async () => {
  await reset(); await openWorld(); await openSub('world-settings-tab', 'server-settings-tab');
  const headings = await page.locator('#properties-form .settings-group-title').allTextContents();
  assert.deepEqual(headings, ['World', 'Players', 'Performance', 'Connection']);
  assert.equal((await page.locator('label[for="property-hardcore"] .setting-name').textContent()).trim(), 'Hardcore');
  assert.doesNotMatch(await page.locator('#properties-help').textContent(), /Indeterminate/);
  assert.equal(await page.locator('#properties-dirty').textContent(), '');
  await page.locator('#property-max-players').fill('12');
  assert.equal(await page.locator('#properties-dirty').textContent(), '1 unsaved change');
  await page.locator('#property-pvp').uncheck();
  assert.equal(await page.locator('#properties-dirty').textContent(), '2 unsaved changes');
  await click('#properties-save');
  await page.waitForFunction(() => document.querySelector('#properties-feedback').textContent.startsWith('Verified'));
  assert.deepEqual((await calls('saveServerSettings'))[0].payload, { id: 'alpha', settings: { 'max-players': 12, pvp: false } });
  assert.equal(await page.locator('#properties-dirty').textContent(), '');
});

test('Mods: adding a mod ends with a toast that offers Undo, and Undo puts back the mods that last worked', async () => {
  await reset(f => { f.simulateMods = true; }); await openWorld(); await click('#mods-tab');
  await click('#add-server-mods');
  const toast = page.locator('#toast-stack .toast').filter({ hasText: /Mods updated/ });
  await toast.waitFor();
  await page.locator('#server-mods').filter({ hasText: /fixture-mod/i }).waitFor();
  await toast.locator('button.toast-action', { hasText: 'Undo' }).click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'undoModChange'));
  await page.locator('#toast-stack .toast').filter({ hasText: /Put back the mods that last worked/ }).waitFor();
  await page.waitForFunction(() => !/fixture-mod/i.test(document.querySelector('#server-mods').textContent));
});

test('Automation: a deleted schedule can be brought back from the toast', async () => {
  await reset(f => { f.dashboard.alpha.schedules = [{ id: 'job-1', serverId: 'alpha', name: 'Nightly backup', action: 'backup', intervalMinutes: 1440, dailyTime: '04:00', enabled: true, nextRunAt: null, lastRunAt: null, lastOutcome: null }]; });
  await openWorld(); await openSub('world-settings-tab', 'scheduler-tab');
  assert.match(await page.locator('#schedule-list').textContent(), /Save backup · daily at 04:00/);
  await click('#schedule-list [data-job-action="delete"]');
  const toast = page.locator('#toast-stack .toast').filter({ hasText: /Deleted “Nightly backup”/ });
  await toast.waitFor();
  await toast.locator('button.toast-action', { hasText: 'Undo' }).click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.filter(c => c.method === 'saveServerSchedule').length === 1);
  const saved = (await calls('saveServerSchedule'))[0].payload.schedule;
  assert.deepEqual(saved, { name: 'Nightly backup', action: 'backup', dailyTime: '04:00', intervalMinutes: 1440, enabled: true });
  await page.waitForFunction(() => document.querySelector('#schedule-list').textContent.includes('Nightly backup'));
  // With no schedules the list says so in one plain line.
  await reset(); await openWorld(); await openSub('world-settings-tab', 'scheduler-tab');
  assert.equal((await page.locator('#schedule-list .empty-line').textContent()).trim(), 'No schedules yet. Add one below.');
});

test('Backups: no shouting labels; a missing mirror folder reads "Not set" in muted text', async () => {
  await reset(); await openWorld(); await click('#backups-tab');
  await page.locator('#snapshot-list li').first().waitFor();
  const label = await page.locator('#backup-policy-bar .backup-mirror-copy > span').first().textContent();
  assert.equal(label, 'Copy to another drive');
  assert.equal(await page.locator('#backup-mirror-path').textContent(), 'Not set');
  assert.equal(await colour('#backup-mirror-path'), await token('--c-text-3'));
  assert.deepEqual(errors, []);
});
