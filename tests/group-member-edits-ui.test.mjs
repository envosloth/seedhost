import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

// Headed Electron + REAL renderer, TEST-ONLY deterministic bridge; no backend/network/Minecraft claims.
let app, page;
const errors = [];
before(async () => {
  const scratch = process.env.TMPDIR;
  if (!scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch')) throw new Error('Hermes scratch TMPDIR required');
  const root = await mkdtemp(path.join(scratch, 'seed-member-edits-ui-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow(); page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.message));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } assert.deepEqual(errors, []); });
async function reset() {
  await page.bringToFront(); await page.evaluate(() => window.dashboardFixture.reset()); await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
}
async function click(selector) { await page.bringToFront(); await page.locator(selector).click(); }
const fixture = () => page.evaluate(() => window.dashboardFixture.read());
const pin = 'c'.repeat(64);

/** The selected world is a group world parked on the always-on PC: this PC is a member holding only a copy. */
async function memberCopy(relayStatus) {
  await reset();
  await page.evaluate(({ pin, relayStatus }) => {
    const f = window.dashboardFixture.read();
    f.state.relay = { name: 'Group', fingerprint: pin, parkOnStop: true };
    f.state.server.group = { name: 'Group', fingerprint: pin, parkOnStop: true, endpoint: { host: '192.168.1.5', port: 8443 } };
    f.state.server.ownership = { state: 'transferred', owner: pin };
    f.state.server.mods = { server: [{ name: 'Lithium.jar', size: 2048 }], client: [] };
    window.dashboardFixture.set({ state: f.state, relayStatus,
      friends: { members: [{ name: 'Member', fingerprint: f.state.deviceId, you: true }], canManage: false, owner: 'd'.repeat(64), custody: 'parked', holder: null } });
    document.dispatchEvent(new Event('visibilitychange'));
  }, { pin, relayStatus });
  await click('#server-list [data-action="open"][data-id="alpha"]');
}
const parked = { owner: pin, state: 'owned', generation: 4, snapshotId: 'alpha-backup', pendingTarget: null, ownerName: null, pendingName: null, hosting: null, pendingStart: false, holderEndpoint: null, stuckHosting: null };

test('a member can add, remove and update mods and change the version on a parked group world', async () => {
  await memberCopy(parked);
  await click('#mods-tab');
  await page.waitForFunction(() => !document.querySelector('#add-server-mods').disabled);
  for (const id of ['#add-server-mods', '#add-client-mods', '#mod-loader', '#mod-game-version']) assert.equal(await page.locator(id).isEnabled(), true, id);
  assert.equal(await page.locator('#server-mods button').first().isEnabled(), true, 'remove/update on installed mods');
  assert.match(await page.locator('#group-edit-hint').textContent(), /Shared with your hosting group/i);
  assert.match(await page.locator('#group-edit-hint').getAttribute('data-hint'), /shared with everyone in your hosting group/);
});

test('a member can change shared server properties and the version/type, and its own RAM', async () => {
  await memberCopy(parked);
  await click('#world-settings-tab'); await click('#server-settings-tab');
  await page.waitForFunction(() => !document.querySelector('#property-motd').disabled);
  assert.equal(await page.locator('#property-motd').isEnabled(), true);
  await page.locator('#property-motd').fill('Member motd');
  assert.equal(await page.locator('#properties-save').isEnabled(), true);
  await click('#properties-save');
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'saveServerSettings'));
  assert.equal(await page.locator('#settings-memory-slider').isEnabled(), true, 'RAM is this PC’s own setting');
  assert.equal(await page.locator('#upgrade-check').isEnabled(), true, 'version/type changes are shared edits too');
});

test('while another member hosts, shared edits are disabled with their name; this PC’s RAM stays editable', async () => {
  await memberCopy({ ...parked, owner: 'e'.repeat(64), state: 'transferred', ownerName: 'Bob', hosting: true });
  await click('#mods-tab');
  await page.waitForFunction(() => /Bob is hosting right now — try again when they stop/.test(document.querySelector('#group-edit-hint').textContent));
  for (const id of ['#add-server-mods', '#add-client-mods', '#mod-loader']) assert.equal(await page.locator(id).isDisabled(), true, id);
  await click('#world-settings-tab'); await click('#server-settings-tab');
  assert.equal(await page.locator('#property-motd').isDisabled(), true);
  assert.match(await page.locator('#properties-help').textContent(), /Bob is hosting right now — try again when they stop/);
  assert.equal(await page.locator('#upgrade-check').isDisabled(), true);
  assert.equal(await page.locator('#settings-memory-slider').isEnabled(), true);
});

test('a PC that holds the world without hosting it (a stuck Start) never disables Remove; a failed change is always shown', async () => {
  // The user's report: pugsy's Start failed and left the world with his PC; the owner's Remove button "was not working".
  await memberCopy({ ...parked, owner: 'e'.repeat(64), state: 'transferred', ownerName: 'pugsy', hosting: null, pendingStart: true });
  await click('#mods-tab');
  await page.waitForFunction(() => /pugsy’s PC has the world/.test(document.querySelector('#group-edit-hint').textContent));
  assert.doesNotMatch(await page.locator('#group-edit-hint').textContent(), /is hosting right now/);
  for (const id of ['#add-server-mods', '#add-client-mods', '#mod-loader']) assert.equal(await page.locator(id).isEnabled(), true, id);
  assert.equal(await page.locator('#server-mods button.mod-remove').first().isEnabled(), true, 'Remove stays usable');
  await page.evaluate(() => { const f = window.dashboardFixture.read(); window.dashboardFixture.set({ responses: { ...(f.responses ?? {}), removeMod: { error: 'pugsy’s PC has the world but isn’t hosting it, and it hasn’t handed it back. Nothing was changed.' } } }); });
  await click('#server-mods button.mod-remove');
  await page.waitForFunction(() => !document.querySelector('#error-banner').hidden);
  assert.match(await page.locator('#error-banner').textContent(), /Couldn’t remove the mod: pugsy’s PC has the world but isn’t hosting it/);
});

test('a stale copy of the group world is synced quietly once when the group has a newer revision', async () => {
  await memberCopy({ ...parked, snapshotId: 'newer-revision' });
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'syncGroupWorld'));
  await page.waitForTimeout(500);
  assert.equal((await fixture()).calls.filter(c => c.method === 'syncGroupWorld').length, 1);
});
