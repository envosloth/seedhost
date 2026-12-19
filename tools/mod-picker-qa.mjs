// Visible Electron QA of the mod browsers' Filters dropdown and the "where should this mod go?" choice, in the setup
// guide and on the Mods tab. Real renderer (index.html + every renderer script) in a real Electron window, driven
// through the TEST-ONLY bridge tools/dashboard-fixture-preload.cjs and its `responses` seam: no backend, Modrinth,
// network or Minecraft. Every state is asserted (layout, contrast, copy, keyboard) and a screenshot is saved.
// tests/mod-picker-renderer.test.mjs runs the same scenarios in the suite.
// Usage: node tools/mod-picker-qa.mjs --profile-root=<absolute disposable dir>
//        (every scenario at 1000×700 and 1440×900, dark and light; screenshots in <root>/shots)
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SIZES, THEMES, launch, context } from './desktop-feature-qa-check.mjs';

export const HITS = [
  { projectId: 'AANobbMI', slug: 'sodium', title: 'Sodium', author: 'jellysquid3', description: 'A modern rendering engine for Minecraft which greatly improves performance', downloads: 60000000, iconUrl: null, placement: ['client'], sides: ['client'], clientSide: 'required', serverSide: 'unsupported' },
  { projectId: 'gvQqBUqZ', slug: 'lithium', title: 'Lithium', author: 'jellysquid3', description: 'No-compromises game logic optimization mod', downloads: 40000000, iconUrl: null, placement: ['server'], sides: ['server', 'client'], clientSide: 'optional', serverSide: 'optional' },
  { projectId: 'P7dR8mSH', slug: 'fabric-api', title: 'Fabric API', author: 'modmuss50', description: 'Lightweight and modular API providing common hooks', downloads: 90000000, iconUrl: null, placement: ['server', 'client'], sides: ['server', 'client'], clientSide: 'required', serverSide: 'required' },
  { projectId: 'fALzjamp', slug: 'chunky', title: 'Chunky', author: 'pop4959', description: 'Pre-generates chunks, quickly and efficiently', downloads: 9000000, iconUrl: null, placement: ['server'], sides: ['server'], clientSide: 'unsupported', serverSide: 'required' },
];
const SEARCH = { value: { hits: HITS, total: HITS.length, sort: 'downloads', sortScope: 'catalogue' } };
const VERSIONS = { value: { latest: '1.21.1', versions: [{ id: '1.21.1' }, { id: '1.20.1' }] } };
const NEW_WORLD = { id: 'charlie', name: 'Modded Meadow', state: 'offline', serverDir: '/fixture/charlie', storeDir: '/fixture/store/charlie', snapshotId: 'charlie-backup', ownership: { state: 'owned', owner: 'a'.repeat(64) }, profile: { executable: 'fixture-java', args: ['-Xmx2048M', '-jar', 'server.jar', 'nogui'] }, mods: { server: [], client: [] }, modTarget: { loader: 'fabric', gameVersion: '1.21.1' } };
const fixtureMods = f => { f.responses = { ...(f.responses ?? {}), searchMods: SEARCH, searchSetupMods: SEARCH, listServerVersions: VERSIONS, discoverJava: { value: [{ executable: 'fixture-java', major: 21, version: '21.0.1' }] } }; f.createdServer = NEW_WORLD; return f; };
const CLIP = ['.mod-filters-button', '.mod-filters-panel h3', '.mod-filters-panel .filter-chip', '.mod-filters-reset', '.mod-filters-done', '.mod-placement-option', '.mod-placement-note', '.mod-placement-reason', '.mod-placement-chooser .button'];
const READ = { '.mod-filters-button': 4.5, '.mod-filters-panel h3': 4.5, '.mod-filters-panel .filter-chip span': 4.5, '.mod-placement-title': 4.5, '.mod-placement-option strong': 4.5, '.mod-placement-note': 3.5, '.mod-placement-reason': 3.5 };

const lastCall = async (qa, method) => (await qa.calls(method)).at(-1)?.payload;
/** The open dropdown sits fully inside the window and above everything else on screen. */
async function insideWindow(page, selector) {
  const box = await page.locator(selector).evaluate(el => { const r = el.getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, w: innerWidth, h: innerHeight }; });
  assert.ok(box.left >= 0 && box.top >= 0 && box.right <= box.w + 1 && box.bottom <= box.h + 1, `${selector} fits in the window: ${JSON.stringify(box)}`);
  const hit = await page.locator(selector).evaluate(el => { const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + 12); return el.contains(top); });
  assert.equal(hit, true, `${selector} is on top, not hidden behind other content`);
}
async function openModsTab(qa) {
  await qa.reset(fixtureMods); await qa.open(); await qa.tab('mods-tab');
  await qa.page.waitForFunction(() => document.querySelectorAll('#mod-results .mod-project').length === 4 && document.querySelector('#mod-results').getAttribute('aria-busy') === 'false');
}
async function openSetupMods(qa) {
  const { page } = qa;
  await qa.reset(fixtureMods); await page.locator('#home-tab').click(); await page.waitForTimeout(200);
  await page.locator('#add-server').click(); await page.waitForFunction(() => document.querySelector('#setup-dialog').open);
  await page.locator('#setup-choose-create').click();
  await page.locator('input[name="setup-loader-choice"][value="fabric"]').check({ force: true });
  await page.waitForFunction(() => document.querySelectorAll('#setup-mod-list .setup-mod').length === 4 && document.querySelector('#setup-mod-list').getAttribute('aria-busy') === 'false');
}
/** The two browsers build their dropdown from the same component: same parts, same order. */
const structure = (page, id) => page.locator('#' + id).evaluate(panel => ({
  role: panel.getAttribute('role'), classes: panel.className,
  sections: [...panel.querySelectorAll('.mod-filters-section')].map(s => [s.dataset.filter, s.querySelector('h3')?.textContent.trim()]),
  chips: Object.fromEntries([...panel.querySelectorAll('.mod-filters-section')].map(s => [s.dataset.filter, [...s.querySelectorAll('.filter-chip input')].map(i => i.value)])),
}));

async function filtersScenario(qa, { prefix, searchMethod, open, shotName }) {
  const { page } = qa;
  await open(qa);
  const button = `#${prefix}-filters-button`, panel = `#${prefix}-filters-panel`;
  const browser = prefix === 'mod' ? '#mod-browser' : '#setup-mods';
  await qa.show(button);
  assert.equal(await qa.visible(`${browser} input[type="search"]`), true, 'the search box stays out in the open');
  assert.equal(await page.locator(`${browser} .chip-option:visible, ${browser} .filter-chip:visible`).count(), 0, 'no filter chips crowd the browser until Filters is opened');
  assert.equal(await page.locator('#mod-placement-controls').count(), 0, 'the old page-wide placement switch is gone');
  assert.equal(await qa.text(button), 'Filters');
  assert.equal(await page.locator(button).getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator(`${button} .mod-filters-count`).isHidden(), true, 'no badge while nothing is filtered');
  await qa.audit({ clip: CLIP, contrast: READ });
  await qa.shot(`${shotName}-closed`);

  await page.locator(button).click();
  await page.waitForFunction(p => document.querySelector(p).matches(':popover-open'), panel);
  assert.equal(await page.locator(button).getAttribute('aria-expanded'), 'true');
  assert.equal(await page.evaluate(p => document.querySelector(p).contains(document.activeElement), panel), true, 'focus moves into the dropdown');
  await insideWindow(page, panel);
  const parts = await structure(page, `${prefix}-filters-panel`);
  assert.equal(parts.role, 'dialog');
  assert.deepEqual(parts.sections.slice(0, 3), [['sort', 'Sort by'], ['category', 'Category'], ['environment', 'Works on']]);
  if (prefix === 'mod') assert.deepEqual(parts.sections[3], ['version', 'Game version'], 'the Mods tab keeps its game version in the same dropdown');
  else assert.equal(parts.sections.length, 3, 'the setup guide takes its game version from the guide itself');
  assert.deepEqual(parts.chips.environment, ['', 'server', 'client', 'both']);

  await page.locator(`${panel} input[name="${prefix}-filters-category"][value="optimization"]`).check();
  await page.waitForFunction(([m]) => window.dashboardFixture.read().calls.some(c => c.method === m && c.payload.category === 'optimization'), [searchMethod]);
  await page.locator(`${panel} input[name="${prefix}-filters-environment"][value="client"]`).check();
  await page.waitForFunction(([m]) => window.dashboardFixture.read().calls.some(c => c.method === m && c.payload.environment === 'client' && c.payload.category === 'optimization'), [searchMethod]);
  await page.locator(`${panel} input[name="${prefix}-filters-sort"][value="newest"]`).check();
  await page.waitForFunction(([m]) => window.dashboardFixture.read().calls.some(c => c.method === m && c.payload.sort === 'newest' && c.payload.environment === 'client'), [searchMethod]);
  assert.equal(await page.locator(panel).evaluate(el => el.matches(':popover-open')), true, 'picking a filter keeps the dropdown open');
  assert.equal(await qa.text(`${button} .mod-filters-count`), '3');
  assert.match(await page.locator(button).getAttribute('aria-label'), /Filters, 3 active/);
  await qa.audit({ clip: CLIP, contrast: READ });
  await qa.shot(`${shotName}-open`);

  await page.keyboard.press('Escape');
  await page.waitForFunction(p => !document.querySelector(p).matches(':popover-open'), panel);
  assert.equal(await page.evaluate(() => document.activeElement?.id), `${prefix}-filters-button`, 'Esc closes the dropdown and focus returns to Filters');
  if (prefix === 'setup') assert.equal(await page.evaluate(() => document.querySelector('#setup-dialog').open), true, 'Esc closes only the dropdown, not the setup guide');
  assert.match(await qa.text(`#${prefix === 'mod' ? 'mod-search-status' : 'setup-mod-status'}`), /Performance · Players’ game only/, 'the results line says which filters are on');
  await qa.shot(`${shotName}-filtered`);

  await page.keyboard.press('Enter');
  await page.waitForFunction(p => document.querySelector(p).matches(':popover-open'), panel);
  const before = (await qa.calls(searchMethod)).length;
  await page.locator(`${panel} .mod-filters-reset`).click();
  await page.waitForFunction(([m, n]) => window.dashboardFixture.read().calls.filter(c => c.method === m).length > n, [searchMethod, before]);
  const reset = await lastCall(qa, searchMethod);
  assert.equal(reset.sort, 'downloads'); assert.equal('category' in reset, false); assert.equal('environment' in reset, false);
  assert.equal(await page.locator(`${button} .mod-filters-count`).isHidden(), true, 'Reset clears the badge');
  await page.waitForFunction(s => !/Performance|Players’ game only|· Any/.test(document.querySelector(s).textContent), `#${prefix === 'mod' ? 'mod-search-status' : 'setup-mod-status'}`);
  await page.locator(`${panel} .mod-filters-done`).click();
  await page.waitForFunction(p => !document.querySelector(p).matches(':popover-open'), panel);
  assert.equal(await page.evaluate(() => document.activeElement?.id), `${prefix}-filters-button`, 'Done returns focus to Filters');
  return parts;
}

async function chooser(qa, row) {
  const { page } = qa;
  const c = `${row} .mod-placement-chooser`;
  await page.locator(c).waitFor();
  return {
    c,
    checked: () => page.locator(`${c} input[type="radio"]:checked`).getAttribute('value'),
    disabled: value => page.locator(`${c} input[value="${value}"]`).isDisabled(),
    reason: value => page.locator(`${c} .mod-placement-option:has(input[value="${value}"]) .mod-placement-reason`).textContent(),
  };
}

export const SCENARIOS = [
  { name: 'mod-filters-mods-tab', async run(qa) {
    const parts = await filtersScenario(qa, { prefix: 'mod', searchMethod: 'searchMods', open: openModsTab, shotName: 'mod-filters-mods-tab' });
    qa.modsTabStructure = parts;
    const { page } = qa;
    // The game version form lives in the dropdown and still saves.
    await page.locator('#mod-filters-button').click();
    await page.locator('[data-bridge="mod-loader"] input[value="quilt"]').check();
    assert.equal(await page.locator('#save-mod-target').isEnabled(), true);
    await page.locator('#mod-game-version').fill('1.21.1');
    await page.locator('#save-mod-target').click();
    await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'saveModTarget' && c.payload.loader === 'quilt'));
    await page.keyboard.press('Escape');
  } },
  { name: 'mod-filters-setup-guide', async run(qa) {
    const parts = await filtersScenario(qa, { prefix: 'setup-mod', searchMethod: 'searchSetupMods', open: openSetupMods, shotName: 'mod-filters-setup-guide' });
    // Same component in both places: identical parts apart from the Mods tab's extra game version section.
    const modsTab = await openModsTab(qa).then(() => structure(qa.page, 'mod-filters-panel'));
    assert.deepEqual(parts.sections, modsTab.sections.slice(0, 3));
    assert.deepEqual(parts.chips.sort, modsTab.chips.sort); assert.deepEqual(parts.chips.category, modsTab.chips.category); assert.deepEqual(parts.chips.environment, modsTab.chips.environment);
    assert.equal(parts.classes, modsTab.classes);
  } },
  { name: 'mod-placement-mods-tab', async run(qa) {
    const { page } = qa;
    await openModsTab(qa);
    const row = id => `#mod-results .mod-project[data-project-id="${id}"]`;
    // Sodium only runs in players' games.
    await qa.show(`${row('AANobbMI')} button[data-install]`);
    await page.locator(`${row('AANobbMI')} button[data-install]`).click();
    let c = await chooser(qa, row('AANobbMI'));
    assert.equal(await c.checked(), 'client');
    assert.equal(await page.evaluate(() => document.activeElement?.value), 'client', 'focus goes to the chosen place');
    assert.equal(await c.disabled('server'), true); assert.equal(await c.disabled('both'), true);
    assert.match(await c.reason('server'), /Sodium only works in players’ games/);
    assert.match(await qa.text(`${c.c} .mod-placement-note`), /client pack/);
    assert.match(await qa.text(`${c.c} .mod-placement-title`), /Where should Sodium go\?/);
    await qa.show(c.c); await qa.audit({ clip: CLIP, contrast: READ });
    await qa.shot('mod-placement-mods-tab-client-only');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.mod-placement-chooser'));
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.install), 'AANobbMI', 'Esc cancels and focus returns to Install');
    assert.equal((await qa.calls('installMod')).length, 0, 'cancelling installs nothing');
    // Fabric API is needed on both sides: only "Both" is offered.
    await page.locator(`${row('P7dR8mSH')} button[data-install]`).click();
    c = await chooser(qa, row('P7dR8mSH'));
    assert.equal(await c.checked(), 'both'); assert.equal(await c.disabled('server'), true); assert.equal(await c.disabled('client'), true);
    assert.match(await c.reason('client'), /needed on the server and in players’ games/);
    await qa.show(c.c); await qa.shot('mod-placement-mods-tab-both-required');
    // Opening another mod's choice closes the first.
    await page.locator(`${row('fALzjamp')} button[data-install]`).click();
    c = await chooser(qa, row('fALzjamp'));
    assert.equal(await page.locator('.mod-placement-chooser').count(), 1, 'one choice open at a time');
    assert.equal(await c.checked(), 'server'); assert.equal(await c.disabled('client'), true);
    assert.match(await c.reason('client'), /Chunky only works on the server/);
    await page.locator(`${c.c} .mod-placement-cancel`).click();
    // Lithium runs anywhere: the player picks the client pack and installs.
    await page.locator(`${row('gvQqBUqZ')} button[data-install]`).click();
    c = await chooser(qa, row('gvQqBUqZ'));
    assert.equal(await c.checked(), 'server');
    await page.locator(`${c.c} input[value="client"]`).check();
    assert.match(await qa.text(`${c.c} .mod-placement-note`), /each player adds it/);
    await qa.show(c.c); await qa.audit({ clip: CLIP, contrast: READ }); await qa.shot('mod-placement-mods-tab-choose');
    assert.equal(await qa.text(`${c.c} .mod-placement-confirm`), 'Install');
    await page.locator(`${c.c} .mod-placement-confirm`).click();
    await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'installMod'));
    assert.deepEqual((await qa.calls('installMod')).map(c => c.payload), [{ projectId: 'gvQqBUqZ', targets: ['client'] }]);
    await page.waitForFunction(() => !document.querySelector('.mod-placement-chooser'));
  } },
  { name: 'mod-placement-setup-guide', async run(qa) {
    const { page } = qa;
    await openSetupMods(qa);
    const row = id => `#setup-mod-list .setup-mod:has(button[data-setup-mod="${id}"])`;
    await qa.show(`${row('AANobbMI')} button[data-setup-mod]`);
    await page.locator(`${row('AANobbMI')} button[data-setup-mod]`).click();
    let c = await chooser(qa, row('AANobbMI'));
    assert.equal(await c.checked(), 'client'); assert.equal(await c.disabled('server'), true);
    assert.equal(await qa.text(`${c.c} .mod-placement-confirm`), 'Add');
    await qa.show(c.c); await qa.audit({ clip: CLIP, contrast: READ }); await qa.shot('mod-placement-setup-guide-choose');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.mod-placement-chooser'));
    assert.equal(await page.evaluate(() => document.querySelector('#setup-dialog').open), true, 'Esc cancels the choice, not the setup guide');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.setupMod), 'AANobbMI', 'focus returns to Add');
    await page.locator(`${row('AANobbMI')} button[data-setup-mod]`).click();
    c = await chooser(qa, row('AANobbMI'));
    await page.locator(`${c.c} .mod-placement-confirm`).click();
    await page.waitForFunction(() => document.querySelector('button[data-setup-mod="AANobbMI"]')?.getAttribute('aria-pressed') === 'true');
    assert.match(await qa.text(row('AANobbMI')), /Players’ game/);
    await page.locator(`${row('gvQqBUqZ')} button[data-setup-mod]`).click();
    c = await chooser(qa, row('gvQqBUqZ'));
    await page.locator(`${c.c} input[value="both"]`).check(); await page.locator(`${c.c} .mod-placement-confirm`).click();
    await page.waitForFunction(() => document.querySelector('button[data-setup-mod="gvQqBUqZ"]')?.getAttribute('aria-pressed') === 'true');
    assert.match(await qa.text(row('gvQqBUqZ')), /Server \+ players’ game/);
    assert.match(await qa.text('#setup-mod-picked'), /Sodium \(players’ game\), Lithium \(server \+ players’ game\)/);
    await qa.show('#setup-mod-picked'); await qa.audit({ clip: [...CLIP, '.setup-mod-place', '#setup-mod-picked'], contrast: { ...READ, '.setup-mod-place': 3.5 } }); await qa.shot('mod-placement-setup-guide-picked');
    // Creating the world installs each pick where it was put.
    await page.locator('#setup-name').fill('Modded Meadow');
    await page.locator('#setup-create').click();
    await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'setupFabricMods'), null, { timeout: 15000 });
    assert.deepEqual((await qa.calls('setupFabricMods')).map(c => c.payload), [{ projectIds: ['AANobbMI', 'gvQqBUqZ'], targets: { AANobbMI: ['client'], gvQqBUqZ: ['server', 'client'] } }]);
    await page.keyboard.press('Escape');
  } },
];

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
  else console.log('PASS: every mod picker state at 1000×700 and 1440×900, dark and light.');
  process.exit(process.exitCode ?? 0);
}
