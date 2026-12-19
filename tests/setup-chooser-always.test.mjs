import test from 'node:test';
import assert from 'node:assert/strict';
import { renderer, appState, server, settled } from '../tools/ui-renderer-fixture.mjs';

async function assertAllFourChoicesVisible(page, context) {
  await page.waitForFunction(() => document.querySelector('#setup-dialog').open);
  assert.equal(await page.locator('#setup-choices').isVisible(), true, `${context}: 4-option chooser must be visible`);
  for (const id of ['#setup-choose-create', '#setup-choose-modpack', '#setup-import', '#setup-choose-join']) {
    assert.equal(await page.locator(id).isVisible(), true, `${context}: ${id} must be visible`);
  }
  assert.equal(await page.locator('#setup-create-form').isVisible(), false, `${context}: create form stays hidden until chosen`);
  assert.equal(await page.locator('#setup-modpack-form').isVisible(), false, `${context}: modpack form stays hidden until chosen`);
}

test('4-option setup chooser appears every time via New server, rail +, Ctrl+N, and Create a server', async t => {
  // 1. Empty state: Create a server button shows all 4 options.
  const emptyState = appState();
  emptyState.onboarding.dismissed = true;
  const emptyPage = await renderer(t, emptyState);
  await emptyPage.locator('#create-server-empty').click();
  await assertAllFourChoicesVisible(emptyPage, 'empty state Create a server');
  await emptyPage.locator('#setup-save-close').click();
  await emptyPage.waitForFunction(() => !document.querySelector('#setup-dialog').open);

  // 2. Existing server: New server…, sidebar rail +, and Ctrl+N all show all 4 options.
  const existing = server();
  const withServer = {
    ...appState(existing),
    onboarding: { version: 1, step: 'ready', dismissed: true, completed: true, skipped: ['friends'], draft: { name: existing.name, loader: 'vanilla', gameVersion: '1.21.1', memoryMiB: 2048 }, error: null },
    newServerOnboarding: { version: 1, step: 'server', dismissed: false, completed: false, skipped: [], draft: { name: 'Saved Second World', loader: 'fabric', gameVersion: '1.21.1', memoryMiB: 4096 }, error: null },
  };
  const page = await renderer(t, withServer);

  await page.locator('#add-server').click();
  await assertAllFourChoicesVisible(page, 'Home New server button (even with saved draft)');
  assert.equal(await page.locator('#setup-title').textContent(), 'Add a server');
  // Clicking Create a new world reveals the form with the saved draft still intact.
  await page.locator('#setup-choose-create').click();
  assert.equal(await page.locator('#setup-create-form').isVisible(), true);
  assert.equal(await page.locator('#setup-name').inputValue(), 'Saved Second World');
  // Going back shows the 4 choices again; Install a modpack opens modpack view and Back returns to chooser.
  await page.locator('#setup-back').click();
  await assertAllFourChoicesVisible(page, 'Back from create form');
  await page.locator('#setup-choose-modpack').click();
  assert.equal(await page.locator('#setup-modpack-form').isVisible(), true);
  await page.locator('#setup-modpack-back').click();
  await assertAllFourChoicesVisible(page, 'Back from modpack form');
  await page.locator('#setup-save-close').click();
  await page.waitForFunction(() => !document.querySelector('#setup-dialog').open);

  // Sidebar Worlds + button
  await page.locator('#rail-add-server').click();
  await assertAllFourChoicesVisible(page, 'sidebar rail + button');
  await page.locator('#setup-save-close').click();
  await page.waitForFunction(() => !document.querySelector('#setup-dialog').open);

  // Ctrl+N shortcut
  await page.keyboard.press('Control+n');
  await assertAllFourChoicesVisible(page, 'Ctrl+N shortcut');
  await page.locator('#setup-save-close').click();
  await page.waitForFunction(() => !document.querySelector('#setup-dialog').open);
});

test('reopening setup with a saved uncreated draft still starts on the 4-option chooser while keeping draft values', async t => {
  const saved = {
    version: 1,
    step: 'server',
    dismissed: false,
    completed: false,
    skipped: [],
    draft: { name: 'Valley', loader: 'vanilla', gameVersion: '1.21.1', memoryMiB: 2048, seed: '9876', worldType: 'flat', hardcore: true },
    error: null,
  };
  const page = await renderer(t, { ...appState(), onboarding: saved });
  await assertAllFourChoicesVisible(page, 'auto-opened setup with saved draft');
  assert.equal(await page.locator('#setup-title').textContent(), 'Welcome to Seed Hosting');
  await page.locator('#setup-choose-create').click();
  assert.equal(await page.locator('#setup-name').inputValue(), 'Valley');
  assert.equal(await page.locator('#setup-seed').inputValue(), '9876');
  assert.equal(await page.locator('#setup-type').inputValue(), 'flat');
  assert.equal(await page.locator('#setup-hardcore').isChecked(), true);
  await page.locator('#setup-save-close').click();
  await page.waitForFunction(() => !document.querySelector('#setup-dialog').open);
  await settled(page);

  await page.locator('#nav-setup').click();
  await assertAllFourChoicesVisible(page, 'reopened Setup guide with saved draft');
});
