import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { launch, context } from '../tools/desktop-feature-qa-check.mjs';

const scratch = process.env.TMPDIR;
const PNG_DATA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let app, page, errors, root;
before(async () => {
  if (!scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch')) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-ovp-ui-'));
  ({ app, page, errors } = await launch(root));
});
after(async () => {
  if (app) { app.process().kill(); await app.close().catch(() => {}); }
  assert.deepEqual(errors, []);
});

function populate(f, { running = true } = {}) {
  f.state.server.state = running ? 'running' : 'offline';
  f.state.server.ownership = { state: running ? 'hosting' : 'owned', owner: f.state.deviceId };
  f.state.servers[0].state = f.state.server.state;
  f.state.server.modTarget = { loader: 'fabric', loaderVersion: '0.16.10', gameVersion: '1.21.1', detected: true };
  f.dashboard.alpha.overview = {
    lastBackupAt: Date.now() - 5 * 60_000,
    lastBackupBytes: 148 * 1024 * 1024,
    worldBytes: 148 * 1024 * 1024,
    loader: 'fabric',
    loaderVersion: '0.16.10',
    gameVersion: '1.21.1',
  };
  f.dashboard.alpha.players = {
    online: running ? 2 : null,
    max: 20,
    sample: running ? [
      { name: 'Alex', id: '00000000-0000-0000-0000-000000000001' },
      { name: 'Steve', id: '00000000-0000-0000-0000-000000000002' },
    ] : [],
    error: running ? null : 'Server is not running',
  };
  f.dashboard.alpha.playerLists = {
    whitelist: [{ name: 'Alex', uuid: '00000000-0000-0000-0000-000000000001' }],
    ops: [{ name: 'Alex', uuid: '00000000-0000-0000-0000-000000000001', level: 4 }],
    banned: [{ name: 'Griefer99', uuid: '00000000-0000-0000-0000-000000000099', reason: 'TNT at spawn' }],
    known: [
      { name: 'Alex', uuid: '00000000-0000-0000-0000-000000000001' },
      { name: 'Steve', uuid: '00000000-0000-0000-0000-000000000002' },
      { name: 'Sam', uuid: '00000000-0000-0000-0000-000000000003' },
      { name: 'Griefer99', uuid: '00000000-0000-0000-0000-000000000099' },
    ],
  };
  f.responses = {
    getPlayerHead: { value: { dataUrl: PNG_DATA, source: 'cache' } },
  };
}

test('Overview replaces Join address tile with Version/Loader and Last backup + world size', async () => {
  const qa = context({ app, page, root, size: [1440, 900], theme: 'dark' });
  await qa.reset(f => populate(f, { running: true }));
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
  await page.waitForTimeout(300);

  assert.equal(await page.locator('#overview-address').count(), 0, 'redundant Join address tile is removed from Overview');
  assert.match(await page.locator('#overview-version').textContent(), /Fabric 0\.16\.10.*1\.21\.1/);
  assert.match(await page.locator('#overview-backup').textContent(), /5m ago.*148 MB/i);
  assert.equal(await page.locator('#overview-players').textContent(), '2 / 20');
  assert.equal(await page.locator('#overview-port').textContent(), '25565');
  assert.equal(await page.locator('#overview-mods').textContent(), '0');

  // Missing values must be muted
  await qa.reset(f => {
    populate(f, { running: false });
    f.state.server.modTarget = { loader: null, gameVersion: null, detected: false };
    f.dashboard.alpha.overview = { lastBackupAt: null, lastBackupBytes: null, worldBytes: null, loader: null, loaderVersion: null, gameVersion: null };
  });
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.waitForTimeout(250);
  assert.equal(await page.locator('#overview-version').evaluate(el => el.classList.contains('is-missing')), true);
  assert.equal(await page.locator('#overview-backup').evaluate(el => el.classList.contains('is-missing')), true);
});

test('Players tab: Online now shows heads + OP/Kick/Ban; Played before shows offline players + OP/Ban/Unban; compact Add bar has no dropdown', async () => {
  const qa = context({ app, page, root, size: [1440, 900], theme: 'dark' });
  await qa.reset(f => populate(f, { running: true }));
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.locator('#players-tab').click();
  await page.waitForFunction(() => document.querySelector('#players-list')?.textContent.includes('Alex'));
  await page.waitForTimeout(300);

  // Old big dropdown/operator form must be gone
  assert.equal(await page.locator('#player-action').count(), 0, 'no action dropdown');
  assert.equal(await page.locator('#operator-form').count(), 0, 'no separate operator form');

  // Online now: Alex (OP -> De-op) and Steve (not OP -> OP), both with heads, Kick, and Ban
  const alexRow = page.locator('#players-list li', { hasText: 'Alex' });
  const steveRow = page.locator('#players-list li', { hasText: 'Steve' });
  assert.equal(await alexRow.locator('img.player-head').count(), 1);
  assert.equal(await alexRow.locator('button', { hasText: 'De-op' }).count(), 1);
  assert.equal(await steveRow.locator('button', { hasText: /^OP$/ }).count(), 1);
  assert.equal(await steveRow.locator('button', { hasText: 'Kick' }).count(), 1);
  assert.equal(await steveRow.locator('button', { hasText: 'Ban' }).count(), 1);

  // Played before: Sam and Griefer99 (NOT Alex/Steve since they are online)
  const prev = page.locator('#players-previous-list');
  await prev.waitFor({ state: 'visible' });
  assert.equal(await prev.locator('li', { hasText: 'Alex' }).count(), 0, 'online players are not duplicated in Played before');
  const samRow = prev.locator('li', { hasText: 'Sam' });
  const grieferRow = prev.locator('li', { hasText: 'Griefer99' });
  assert.equal(await samRow.count(), 1);
  assert.equal(await samRow.locator('button', { hasText: 'Kick' }).count(), 0, 'offline players have no Kick button');
  assert.equal(await samRow.locator('button', { hasText: 'Ban' }).count(), 1);
  assert.equal(await grieferRow.locator('button', { hasText: 'Unban' }).count(), 1);

  // Inline Kick confirmation: Cancel sends nothing, Confirm sends managePlayer kick
  await steveRow.locator('button', { hasText: 'Kick' }).click();
  await page.locator('#player-confirm').waitFor({ state: 'visible' });
  await page.locator('#player-confirm-cancel').click();
  assert.equal((await page.evaluate(() => window.dashboardFixture.read().calls)).filter(c => c.method === 'managePlayer').length, 0);

  await steveRow.locator('button', { hasText: 'Ban' }).click();
  await page.locator('#player-confirm').waitFor({ state: 'visible' });
  await page.locator('#player-confirm-reason').fill('Griefing');
  await page.locator('#player-confirm-yes').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'managePlayer' && c.payload.action === 'ban'));
  const banCall = (await page.evaluate(() => window.dashboardFixture.read().calls)).find(c => c.method === 'managePlayer' && c.payload.action === 'ban');
  assert.deepEqual(banCall.payload, { id: 'alpha', action: 'ban', name: 'Steve', reason: 'Griefing' });

  // Stopped server: Played before OP/Ban/Unban still enabled when this PC holds the world
  await qa.reset(f => populate(f, { running: false }));
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.locator('#players-tab').click();
  await page.waitForFunction(() => document.querySelector('#players-previous-list')?.textContent.includes('Griefer99'));
  assert.equal(await page.locator('#players-previous-list li', { hasText: 'Griefer99' }).locator('button', { hasText: 'Unban' }).isEnabled(), true, 'offline unban works while stopped');

  // Stopped parked GROUP world: OP, De-op, Ban, Unban, and the Add-by-username OP/Ban/Whitelist bar must ALL be enabled!
  const RELAY_PIN = 'b'.repeat(64);
  await qa.reset(f => {
    populate(f, { running: false });
    f.state.server.group = { fingerprint: RELAY_PIN, parkOnStop: true };
    f.state.servers[0].group = { fingerprint: RELAY_PIN, parkOnStop: true };
    f.state.server.ownership = { state: 'transferred', owner: RELAY_PIN };
    f.state.servers[0].ownership = { state: 'transferred', owner: RELAY_PIN };
    f.state.relay = { fingerprint: RELAY_PIN, name: 'Test Group', host: '127.0.0.1', port: 47625 };
  });
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.locator('#players-tab').click();
  await page.waitForFunction(() => document.querySelector('#players-previous-list')?.textContent.includes('Steve'));
  assert.equal(await page.locator('#players-previous-list li', { hasText: 'Steve' }).locator('button', { hasText: /^OP$/ }).isEnabled(), true, 'offline OP enabled on stopped parked group world');
  assert.equal(await page.locator('#players-previous-list li', { hasText: 'Steve' }).locator('button', { hasText: 'Ban' }).isEnabled(), true, 'offline Ban enabled on stopped parked group world');
  assert.equal(await page.locator('#players-previous-list li', { hasText: 'Griefer99' }).locator('button', { hasText: 'Unban' }).isEnabled(), true, 'offline Unban enabled on stopped parked group world');
  assert.equal(await page.locator('#player-name').isEnabled(), true, 'Add player input enabled on stopped parked group world');
  assert.equal(await page.locator('#player-add-op').isEnabled(), true, 'Add OP button enabled on stopped parked group world');
  assert.equal(await page.locator('#player-add-ban').isEnabled(), true, 'Add Ban button enabled on stopped parked group world');
});
