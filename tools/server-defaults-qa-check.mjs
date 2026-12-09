// Visible Electron QA for the server-defaults lane: the setup guide's Difficulty + Hardcore controls, the Settings
// difficulty lock, the Players whitelist state/button, and the Tunnels card for a deleted playit agent. Real renderer in
// a real Electron window through the TEST-ONLY bridge tools/dashboard-fixture-preload.cjs (no backend, playit or
// Minecraft). Each state is checked and a screenshot saved for a person to look at.
// Usage: node tools/server-defaults-qa-check.mjs --profile-root=<absolute disposable dir>
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { launch, context, SIZES, THEMES } from './desktop-feature-qa-check.mjs';

const VERSIONS = { listServerVersions: { value: { latest: '1.21.1', versions: [{ id: '1.21.1' }, { id: '1.20.6' }] } }, discoverJava: { value: [] } };
async function openSetupCreate(qa) {
  await qa.reset(f => { f.responses = { ...(f.responses ?? {}), ...VERSIONS }; });
  await qa.page.locator('#add-server').first().click().catch(async () => { await qa.page.locator('#rail-add-server').click(); });
  await qa.page.waitForFunction(() => document.querySelector('#setup-dialog').open);
  if (await qa.page.locator('#setup-choose-create').isVisible()) await qa.page.locator('#setup-choose-create').click();
  await qa.page.waitForFunction(() => !document.querySelector('#setup-create-form').hidden);
  await qa.show('#setup-world-rules');
}
const visibleFits = (qa, selector) => qa.page.locator(selector).evaluate(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1; });

export const SCENARIOS = [
  { name: 'setup-difficulty-default', async run(qa) {
    await openSetupCreate(qa);
    assert.equal(await qa.page.locator('#setup-difficulty').inputValue(), 'easy');
    assert.equal(await qa.page.locator('#setup-difficulty').isDisabled(), false);
    assert.equal(await qa.visible('#setup-difficulty-lock'), false);
    assert.ok(await visibleFits(qa, '#setup-world-rules'));
    await qa.shot('setup-difficulty-default');
  } },
  { name: 'setup-hardcore-on', async run(qa) {
    await openSetupCreate(qa);
    await qa.page.locator('#setup-hardcore').check();
    assert.equal(await qa.page.locator('#setup-difficulty').inputValue(), 'hard');
    assert.equal(await qa.page.locator('#setup-difficulty').isDisabled(), true);
    assert.equal(await qa.text('#setup-difficulty-lock'), 'Hardcore worlds always use Hard difficulty');
    assert.ok(await visibleFits(qa, '#setup-world-rules'));
    await qa.shot('setup-hardcore-on');
  } },
  { name: 'settings-hardcore-lock', async run(qa) {
    await qa.reset(); await qa.open('alpha'); await qa.tab('server-settings-tab');
    await qa.page.locator('#property-hardcore').check();
    assert.equal(await qa.page.locator('#property-difficulty').isDisabled(), true);
    assert.equal(await qa.text('#property-difficulty-lock'), 'Hardcore worlds always use Hard difficulty');
    await qa.show('#property-difficulty');
    await qa.shot('settings-hardcore-lock');
  } },
  { name: 'players-whitelist-off', async run(qa) {
    await qa.reset(); await qa.open('alpha'); await qa.tab('players-tab');
    await qa.page.waitForFunction(() => document.querySelector('#whitelist-state').dataset.state === 'off');
    assert.equal(await qa.text('#whitelist-toggle'), 'Turn whitelist on');
    assert.ok(await visibleFits(qa, '#whitelist-state'));
    await qa.shot('players-whitelist-off');
  } },
  { name: 'players-whitelist-on', async run(qa) {
    await qa.reset(f => { f.dashboard.alpha.settings['white-list'] = 'true'; f.dashboard.alpha.playerLists.whitelist = [{ name: 'Alex', uuid: '' }]; });
    await qa.open('alpha'); await qa.tab('players-tab');
    await qa.page.waitForFunction(() => document.querySelector('#whitelist-state').dataset.state === 'on');
    assert.equal(await qa.text('#whitelist-toggle'), 'Turn whitelist off');
    await qa.shot('players-whitelist-on');
  } },
  { name: 'tunnels-deleted-agent', async run(qa) {
    await qa.reset(f => { f.responses = { ...(f.responses ?? {}), publicAddressStatus: { value: { state: 'error', address: null, approveUrl: null, readiness: 'agent-failure', repairAction: 'approve-new-agent', detail: 'playit reports the approved agent is missing. Approve a new agent explicitly; existing world bytes and saved routes were not changed.' } } }; f.state.server.playerPort = 25571; });
    await qa.open('alpha'); await qa.tab('tunnels-tab');
    await qa.page.waitForFunction(() => document.querySelector('#public-go').textContent === 'Approve a new playit agent');
    assert.equal(await qa.visible('#public-port-settings'), false, 'no Fix server port');
    assert.equal(await qa.visible('#public-off'), false);
    await qa.show('#public-card');
    await qa.shot('tunnels-deleted-agent');
  } },
];

const option = name => process.argv.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3);
const root = option('profile-root');
if (!root || !path.isAbsolute(root)) throw new Error('An explicit absolute disposable --profile-root is required');
await mkdir(root, { recursive: true });
const { app, page, errors } = await launch(await mkdtemp(path.join(root, 'app-')));
const failures = [];
try {
  for (const size of SIZES) for (const theme of THEMES) {
    const qa = context({ app, page, root, size, theme, log: console.log });
    for (const scenario of SCENARIOS) {
      try { await scenario.run(qa); console.log(`PASS ${scenario.name} ${theme} ${size.join('×')}`); }
      catch (error) { failures.push(`${scenario.name} ${theme} ${size.join('×')}: ${error.message}`); console.log(`FAIL ${scenario.name} ${theme} ${size.join('×')}: ${error.message}`); await page.screenshot({ path: path.join(root, `failure-${scenario.name}-${theme}-${size[0]}.png`) }).catch(() => {}); }
    }
  }
  assert.deepEqual(errors, [], 'page errors');
} catch (error) { failures.push(error.message); }
finally { app.process().kill(); await app.close().catch(() => {}); }
if (failures.length) { console.error(`${failures.length} failing state(s):\n` + failures.join('\n')); process.exitCode = 1; }
else console.log('PASS: every server-defaults state at 1000×700 and 1440×900, dark and light.');
process.exit(process.exitCode ?? 0);
