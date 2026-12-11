// "When the user deletes a server it should also delete the playit.gg agent and tunnel": the in-app delete
// confirmation says, in plain words, what also goes from playit.gg; and after a delete, a notice with a
// "Manage agents on playit.gg" button covers what the app can't remove itself (playit's API can't delete agents).
// Real renderer in a real Electron window through the TEST-ONLY fixture bridge: no backend, network or playit.
// Screenshots (1440×900, dark and light) are saved under the run's scratch folder for review.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { launch, context } from '../tools/desktop-feature-qa-check.mjs';

const scratch = process.env.TMPDIR;
let app, page, errors, root;
before(async () => {
  if (!scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch')) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-playit-delete-'));
  ({ app, page, errors } = await launch(root));
  console.log('Screenshots: ' + path.join(root, 'shots'));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } assert.deepEqual(errors, []); });

const PIN = 'c'.repeat(64);
const row = (id) => `#server-list .server-row[data-server-id="${id}"]`;
async function openConfirm(qa, id) {
  await page.locator(`${row(id)} button[data-action="delete"]`).click();
  await page.locator(`${row(id)} .delete-confirm`).waitFor({ state: 'visible' });
  return qa.text(`${row(id)} .delete-confirm-playit`);
}
const inGroup = (entry, ownership) => { entry.group = { fingerprint: PIN, parkOnStop: true }; entry.ownership = ownership; };

for (const theme of ['dark', 'light']) {
  const size = [1440, 900];
  test(`the delete confirmation says what also goes from playit.gg (${theme}, 1440×900)`, { timeout: 120000 }, async () => {
    const qa = context({ app, page, root, size, theme });
    const checks = { clip: ['.delete-confirm-playit', '.delete-confirm-detail'], contrast: { '.delete-confirm-playit': 4.5 } };

    await qa.reset();
    assert.equal(await openConfirm(qa, 'bravo'), 'Also removed from playit.gg: its address.', 'another world still uses this PC’s agent');
    await qa.audit(checks); await qa.shot('delete-confirm-solo');

    await qa.reset((f) => { f.state.servers = f.state.servers.filter((entry) => entry.id === 'alpha'); });
    assert.equal(await openConfirm(qa, 'alpha'), 'Also removed from playit.gg: its address. This PC’s playit agent stops too (no other world uses it).');
    await qa.audit(checks); await qa.shot('delete-confirm-last-world');

    await qa.reset((f) => { inGroup(f.state.servers[1], { state: 'owned', owner: f.state.deviceId }); });
    assert.equal(await openConfirm(qa, 'bravo'), 'Also removed from playit.gg: its address, and the group’s address if you own the group.');
    await qa.audit(checks); await qa.shot('delete-confirm-group-world');

    await qa.reset((f) => { inGroup(f.state.servers[1], { state: 'transferred', owner: PIN }); });
    assert.equal(await openConfirm(qa, 'bravo'), 'Also removed from playit.gg: its address on this PC. The group keeps its own address.');
    await qa.audit(checks); await qa.shot('delete-confirm-member-copy');
  });
}

test('after a delete, the notice offers Manage agents on playit.gg only when something is left there', async () => {
  const qa = context({ app, page, root, size: [1440, 900], theme: 'dark' });
  const text = '“Sky Islands” was deleted. This PC’s playit agent is no longer used: remove it on playit.gg.';
  await qa.reset((f) => { f.state.appNotice = text; f.state.appNoticeAction = 'playit-agents'; });
  await qa.open();
  await page.locator('#app-notice-agents').waitFor({ state: 'visible' });
  assert.equal(await qa.text('#app-notice'), text);
  assert.equal(await qa.text('#app-notice-agents'), 'Manage agents on playit.gg');
  await qa.shot('delete-notice-agents');
  await page.locator('#app-notice-agents').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some((c) => c.method === 'openSetupLink'));
  assert.deepEqual((await qa.calls('openSetupLink')).map((c) => c.payload), [{ page: 'playit-agents' }]);
  await qa.reset((f) => { f.state.appNotice = 'Something else happened.'; f.state.appNoticeAction = null; });
  await qa.open();
  assert.equal(await page.locator('#app-notice-agents').isVisible(), false, 'no button for an unrelated notice');
});
