// Headed real Electron, preload, IPC policy and backend, with its own --profile-root under Hermes scratch.
// Only native dialog answers are substituted. The imported folder and Java are disposable fixtures, NOT Minecraft.
// Checks that both memory sliders end at this PC's memory and show too little / recommended / too much, and that
// the backend refuses more memory than this PC has. Screenshots land in the printed ARTIFACT_DIR.
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { totalmem } from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { javaProbeFixture } from '../tests/java-probe-fixture.mjs';
import { dismissInitialSetup, openSelectedServer } from './desktop-test-setup.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
assert.ok(process.env.TMPDIR?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'Use isolated Hermes scratch, not live profiles or OS Temp');
const root = await mkdtemp(path.join(process.env.TMPDIR, 'seedhost-memory-ui-'));
const profile = path.join(root, 'profile'), source = path.join(root, 'Disposable folder - NOT Minecraft');
await mkdir(profile); await mkdir(source);
await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
await writeFile(path.join(source, 'server.jar'), 'fixture bytes - NOT Minecraft');
const java = await javaProbeFixture(root);
const env = { ...process.env, SEEDHOST_TEST_LOOPBACK: '1' }; delete env.ELECTRON_RUN_AS_NODE; delete env.SEEDHOST_ACCOUNT_SERVICE;
const linuxKeyring = process.platform === 'linux' ? ['--password-store=gnome-libsecret'] : [];
const pcMiB = Math.floor(totalmem() / 1048576), pcMax = Math.floor(pcMiB / 512) * 512;
let app, page; const errors = [];
const call = (method, payload) => page.evaluate(({ method, payload }) => window.seedhost.call(method, payload), { method, payload });
const settled = () => page.waitForFunction(() => document.querySelector('#activity-message').textContent.startsWith('Ready'));
async function click(selector) { await page.bringToFront(); await page.locator(selector).click(); await settled(); }
async function screenshot(name) { await page.bringToFront(); const file = path.join(root, name + '.png'); await page.screenshot({ path: file, animations: 'disabled' }); console.log('SCREENSHOT=' + file); }
const rgb = hex => `rgb(${hex.match(/\w\w/g).map(pair => parseInt(pair, 16)).join(', ')})`;
async function zonedTrack(selector) {
  const [track, colours] = await page.evaluate(selector => [getComputedStyle(document.querySelector(selector)).backgroundImage,
    ['--warning', '--success', '--danger'].map(name => getComputedStyle(document.documentElement).getPropertyValue(name).trim())], selector);
  for (const colour of colours) assert.ok(track.includes(rgb(colour)), `${selector} track shows ${colour}: ${track}`);
}
try {
  console.log('STEP 1: Launch visible real Electron with an isolated profile and import a disposable stopped folder.');
  app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [...linuxKeyring, path.join(project, 'dist/apps/desktop/main.js'), '--profile-root=' + profile], env });
  page = await app.firstWindow(); page.setDefaultTimeout(20000); page.on('pageerror', e => errors.push(e.message));
  await page.bringToFront(); await page.waitForFunction(() => document.querySelector('#splash').hidden); await settled();
  await app.evaluate(({ dialog }, source) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] }); dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); }, source);
  await dismissInitialSetup(page);
  await click('#import-server');
  await page.waitForFunction(() => document.querySelector('#server-list .is-current[data-action="open"]'));
  await call('configureSimpleProfile', { javaExecutable: java, memoryMiB: 2048 });
  let state = await call('getState');
  assert.equal(state.system.totalMemoryMiB, pcMiB, 'state reports this PC\u2019s physical memory');
  assert.ok(state.server.profile.args.includes('-Xmx2048M'));

  console.log('STEP 2: The backend refuses more memory than this PC has, before anything changes.');
  if (pcMax + 512 <= 65536) {
    const refused = await call('configureSimpleProfile', { javaExecutable: java, memoryMiB: pcMax + 512 }).then(() => null, error => String(error.message));
    assert.match(refused ?? '', /This PC has [\d.]+ GB of memory/);
    assert.deepEqual((await call('getState')).server.profile, state.server.profile, 'launch profile unchanged');
  } else console.log('SKIP: this PC has 64 GB or more; the IPC limit is lower than its memory.');

  console.log(`STEP 3: Setup guide Memory slider ends at this PC's ${pcMax} MiB and shows its three zones.`);
  await click('#nav-setup'); await click('[data-setup-step="runtime"]');
  await page.waitForFunction(() => !document.getElementById('setup-runtime').hidden);
  const slider = page.locator('#setup-runtime-memory');
  assert.equal(await slider.getAttribute('max'), String(pcMax), 'the slider cannot go past this PC\u2019s memory');
  assert.equal(await slider.inputValue(), '2048', 'opening the guide shows the saved memory');
  assert.match(await page.locator('#setup-memory-help').textContent(), /^This PC has [\d.]+ GB\. Recommended: 2–[\d.]+ GB/);
  assert.equal(await page.locator('.ram-presets[data-ram-target="setup-runtime-memory"] [data-ram="12288"]').isDisabled(), pcMax < 12288, 'a preset is offered only when this PC has that much');
  for (const [mib, zone, label, file] of [[1024, 'low', /Too little/, 'too-little'], [2048, 'good', /Recommended/, 'recommended'], [pcMax, 'high', /Too much/, 'too-much']]) {
    await slider.fill(String(mib));
    assert.equal(await page.locator('#setup-memory-zone').getAttribute('data-zone'), zone, mib + ' MiB');
    assert.match(await page.locator('#setup-memory-zone').textContent(), label);
    assert.equal(await page.locator('#setup-memory-zone').isVisible(), true);
    await zonedTrack('#setup-runtime-memory');
    await screenshot('setup-memory-' + file);
  }
  assert.ok((await call('getState')).server.profile.args.includes('-Xmx2048M'), 'moving the slider saves nothing');
  await slider.fill('2048'); await click('#setup-save-close');

  console.log('STEP 4: Settings memory card uses the same limit and zones.');
  await openSelectedServer(page); await click('#server-settings-tab');
  const settings = page.locator('#settings-memory-slider');
  await page.waitForFunction(() => !document.getElementById('settings-memory-slider').disabled);
  assert.equal(await settings.getAttribute('max'), String(pcMax));
  await settings.fill(String(pcMax));
  assert.equal(await page.locator('#settings-memory-zone').getAttribute('data-zone'), 'high');
  assert.match(await page.locator('#settings-memory-zone').textContent(), /Too much/);
  await zonedTrack('#settings-memory-slider');
  await page.locator('#server-memory-card').scrollIntoViewIfNeeded(); await screenshot('settings-memory-too-much');
  state = await call('getState');
  assert.ok(state.server.profile.args.includes('-Xmx2048M'), 'moving the slider saves nothing');
  assert.deepEqual(errors, []);
  console.log('PASS: real Electron memory sliders end at this PC\u2019s memory (' + pcMax + ' MiB of ' + pcMiB + ' MiB), show too little / recommended / too much, and the backend refuses more. Fixtures only; nothing started.');
  console.log('ARTIFACT_DIR=' + root);
} catch (error) {
  process.exitCode = 1; console.error('FAIL', error);
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
  console.log('ARTIFACT_DIR=' + root);
} finally {
  if (app) { await call('quitApp').catch(() => {}); await app.close().catch(() => {}); }
}
