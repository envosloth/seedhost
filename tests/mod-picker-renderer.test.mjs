// The mod browsers' Filters dropdown and the "where should this mod go?" choice, in the setup guide and on the Mods
// tab, in a real Electron window with the real renderer and the TEST-ONLY fixture bridge (no backend, Modrinth,
// network or Minecraft). Dark theme at the minimum 1000×700 window and light theme at 1440×900. The full 2 × 2 matrix
// with screenshots for review: node tools/mod-picker-qa.mjs --profile-root=<scratch dir>.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { launch, context } from '../tools/desktop-feature-qa-check.mjs';
import { HITS, SCENARIOS } from '../tools/mod-picker-qa.mjs';

const scratch = process.env.TMPDIR;
let app, page, errors, root;
before(async () => {
  if (!scratch) throw new Error('Disposable scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-mod-picker-'));
  ({ app, page, errors } = await launch(root));
  console.log('Screenshots: ' + path.join(root, 'shots'));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } assert.deepEqual(errors, []); });

// Local artwork stands in for project icons; include a missing icon and long project names too.
async function openPicker(qa, loader) {
  const hits = loader === 'paper' ? [
    { projectId: 'Vebnzrzj', title: 'LuckPerms', author: 'lucko', description: 'A permissions plugin for Minecraft servers', iconUrl: 'alpine.png' },
    { projectId: 'fALzjamp', title: 'Chunky', author: 'pop4959', description: 'Pre-generates chunks, quickly and efficiently', iconUrl: 'grove.png' },
  ] : [
    ...HITS.map((hit, i) => ({ ...hit, iconUrl: ['lagoon.png', 'grove.png', 'mesa.png', 'alpine.png'][i] })),
    ...['Cloth Config API', 'Simple Voice Chat', 'YetAnotherConfigLib (YACL)', 'Waystones', 'JourneyMap', 'ModernFix',
      'Better Statistics Screen', 'FerriteCore', 'Architectury API', 'Iris Shaders', 'Continuity', 'Mod Menu'].map(title => ({
      ...HITS[1], title, projectId: title.replace(/\W/g, ''), description: '',
    })),
  ];
  await qa.reset(f => {
    f.responses = {
      searchSetupMods: { value: { hits, total: hits.length } },
      discoverJava: { value: [{ executable: 'fixture-java', major: 21, version: '21.0.1' }] },
      listServerVersions: { value: { latest: '1.21.1', versions: [{ id: '1.21.1' }] } },
    };
  });
  await page.locator('#home-tab').click();
  await page.locator('#add-server').click();
  await page.locator('#setup-choose-create').click();
  await page.locator(`input[name="setup-loader-choice"][value="${loader}"]`).check({ force: true });
  await page.locator('#setup-mod-list > li').last().waitFor();
  await qa.show('#setup-mods');
}

for (const [size, theme] of [[[1000, 700], 'dark'], [[1440, 900], 'light']]) {
  test(`Create a world: switch results layout without losing picks or position (${theme})`, async () => {
    const qa = context({ app, page, root, size, theme });
    await openPicker(qa, 'fabric');
    const results = page.locator('#setup-mod-list');
    const columns = () => results.evaluate(list => [...list.children].filter(item => item.offsetTop === list.firstElementChild.offsetTop).length);
    await qa.shot('setup-mod-grid');
    assert.ok(await columns() >= 2, 'starts in a multi-column grid');
    const grid = page.getByRole('button', { name: 'Grid view', exact: true });
    const list = page.getByRole('button', { name: 'List view', exact: true });
    assert.equal(await grid.getAttribute('aria-pressed'), 'true');
    assert.equal(await list.getAttribute('aria-controls'), 'setup-mod-list');
    await results.getByRole('button', { name: 'Add Lithium' }).click();
    await results.locator('.mod-placement-confirm').click();
    const selected = results.getByRole('button', { name: 'Remove Lithium' });
    await selected.waitFor();
    await qa.show('#setup-mods');
    const calls = (await qa.calls('searchSetupMods')).length;
    await results.evaluate(el => { el.scrollTop = 135; });
    const scroll = () => results.evaluate(el => [el.scrollTop, el.closest('.setup-body').scrollTop]);
    const before = await scroll();
    assert.ok(before[0] > 0);
    await page.locator('#setup-mod-query').press('Tab');
    assert.ok(await grid.evaluate(el => el === document.activeElement));
    await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    assert.equal(await list.getAttribute('aria-pressed'), 'true');
    assert.equal(await grid.getAttribute('aria-pressed'), 'false');
    assert.equal(await columns(), 1);
    assert.deepEqual(await scroll(), before);
    assert.equal(await selected.getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'setup-mod-search');
    await results.evaluate(el => { el.scrollTop = 0; });
    await qa.shot('setup-mod-list');
    await grid.press('Enter');
    assert.ok(await columns() >= 2);
    assert.equal((await qa.calls('searchSetupMods')).length, calls);
    assert.match(await qa.text('#setup-mod-picked'), /Lithium \(server\)/);
    await qa.audit({ clip: ['#setup-mods .mod-toolbar', '#setup-mod-list > li', '#setup-mod-list button'],
      contrast: { '#setup-mod-list strong': 4.5, '#setup-mod-list button': 4.5 } });
  });
  test(`Create a world: stable plugin search states and no redundant success line (${theme})`, async () => {
    const qa = context({ app, page, root, size, theme });
    await openPicker(qa, 'paper');
    const status = page.locator('#setup-mod-status');
    const results = page.locator('#setup-mod-list');
    const geometry = () => results.evaluate(list => [list.clientHeight, document.querySelector('#setup-mod-next').offsetTop]);
    const full = await geometry();
    assert.equal(await status.textContent(), '');
    assert.equal(await results.getAttribute('aria-label'), 'Plugins');
    const query = page.getByRole('searchbox', { name: 'Search plugins' });
    await results.getByRole('button', { name: 'Add LuckPerms' }).click();
    assert.equal(await results.locator('.mod-placement-chooser').count(), 0);
    await qa.show('#setup-mods');
    await qa.shot('setup-plugin-grid');
    await query.fill('ranks');
    await page.evaluate(() => window.dashboardFixture.set({ holdCalls: ['searchSetupMods'] }));
    await query.press('Enter');
    await results.and(page.locator('[aria-busy="true"]')).waitFor({ state: 'attached' });
    assert.equal(await status.innerText(), 'Searching Modrinth…');
    assert.deepEqual(await geometry(), full);
    await page.evaluate(() => {
      window.dashboardFixture.set({ holdCalls: [], responses: { searchSetupMods: { value: { hits: [], total: 0 } } } });
      window.dashboardFixture.releaseCall('searchSetupMods');
    });
    await status.filter({ hasText: 'No Paper plugins' }).waitFor();
    assert.deepEqual(await geometry(), full);
    await page.evaluate(() => window.dashboardFixture.set({ responses: { searchSetupMods: { error: 'Offline' } } }));
    await query.press('Enter');
    await status.filter({ hasText: 'Couldn’t reach Modrinth: Offline' }).waitFor();
    assert.deepEqual(await geometry(), full);
    assert.match(await qa.text('#setup-mod-picked'), /1 plugin will be installed: LuckPerms/);
    assert.ok(await page.locator('#setup-mod-next').isDisabled());
  });
  for (const scenario of SCENARIOS) {
    test(`${scenario.name} (${theme}, ${size.join('×')})`, { timeout: 120000 }, async () => {
      await scenario.run(context({ app, page, root, size, theme }));
    });
  }
}
