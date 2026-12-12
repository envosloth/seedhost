import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { launch, context } from '../tools/desktop-feature-qa-check.mjs';

function makePng(width, height, rgba = [62, 207, 142, 255]) {
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0, 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const row = Buffer.alloc(1 + width * 4);
  row[0] = 0;
  for (let x = 0; x < width; x++) {
    row[1 + x * 4] = rgba[0]; row[2 + x * 4] = rgba[1]; row[3 + x * 4] = rgba[2]; row[4 + x * 4] = rgba[3];
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const scratch = process.env.TMPDIR;
let app, page, errors, root;
before(async () => {
  if (!scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch')) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-overview-header-'));
  ({ app, page, errors } = await launch(root));
});
after(async () => { if (app) { app.process().kill(); await app.close().catch(() => {}); } assert.deepEqual(errors, []); });

const PIN = 'c'.repeat(64);
const openWorld = async (id = 'alpha') => {
  await page.locator(`#server-list [data-action="open"][data-id="${id}"]`).click();
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
};

test('inline click-to-rename replaces Rename button, handles Enter/Esc/blur, and enforces group owner rule', async () => {
  const qa = context({ app, page, root, size: [1440, 900], theme: 'dark' });
  await qa.reset();
  await openWorld('alpha');
  assert.equal(await page.locator('#rename-server').count(), 0, 'no separate Rename button');
  assert.equal(await page.locator('#server-name').getAttribute('role'), 'button');
  // Click name -> inline field opens, Esc cancels.
  await page.locator('#server-name').click();
  await page.locator('#rename-server-input').waitFor({ state: 'visible' });
  await page.locator('#rename-server-input').fill('Temp Name');
  await page.keyboard.press('Escape');
  await page.locator('#rename-server-form').waitFor({ state: 'hidden' });
  assert.equal((await page.locator('#server-name').textContent()).trim(), 'Mossy Hollow');

  // Click name -> Enter saves.
  await page.locator('#server-name').click();
  await page.locator('#rename-server-input').fill('Clover Valley');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#server-name')?.textContent?.trim() === 'Clover Valley');

  // Click name -> blur saves.
  await page.locator('#server-name').click();
  await page.locator('#rename-server-input').fill('Birch Ridge');
  await page.locator('#server-name').evaluate(() => document.querySelector('#rename-server-input').blur());
  await page.waitForFunction(() => document.querySelector('#server-name')?.textContent?.trim() === 'Birch Ridge');

  // Confirmed non-owner member in a group world can also rename the world.
  await qa.reset(f => {
    f.state.relay = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true };
    f.state.server.group = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true };
    f.state.servers[0].group = { fingerprint: PIN, parkOnStop: true };
    f.responses = { listFriends: { value: { owner: 'f'.repeat(64), canManage: false, custody: 'parked', holder: null, members: [{ fingerprint: 'f'.repeat(64), name: 'Owner', you: false }, { fingerprint: f.state.deviceId, name: 'You', you: true }] } } };
  });
  await openWorld('alpha');
  await page.waitForTimeout(300);
  await page.locator('#server-name').click();
  assert.equal(await page.locator('#rename-server-form').isVisible(), true, 'confirmed group member can open inline rename');
  await page.locator('#rename-server-input').fill('Member Grove');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#server-name')?.textContent?.trim() === 'Member Grove');
});

test('no visible Stopped/Online pill; Start sits right next to name and follows length; address bubble sits top-right', async () => {
  const qa = context({ app, page, root, size: [1000, 700], theme: 'dark' });
  await qa.reset();
  await openWorld('alpha');

  // #server-status must not be visibly painted as a pill (sr-only accessible live region).
  const pillBox = await page.locator('#server-status').boundingBox();
  assert.ok(!pillBox || (pillBox.width <= 2 && pillBox.height <= 2), `expected sr-only status, got ${JSON.stringify(pillBox)}`);
  assert.equal(await page.locator('#server-status').getAttribute('role'), 'status');

  // Start button sits immediately to the right of short name, and address bubble sits top-right.
  const shortLayout = await page.evaluate(() => {
    const name = document.querySelector('#server-name').getBoundingClientRect();
    const start = document.querySelector('#start-server').getBoundingClientRect();
    const bubble = document.querySelector('#header-address-bubble').getBoundingClientRect();
    const header = document.querySelector('#server-workspace-header').getBoundingClientRect();
    return { name, start, bubble, header };
  });
  assert.ok(shortLayout.start.left >= shortLayout.name.right - 2 && shortLayout.start.left - shortLayout.name.right < 48, `Start should sit next to short name: ${JSON.stringify(shortLayout)}`);
  assert.ok(shortLayout.bubble.left > shortLayout.start.right, 'address bubble sits to the right of Start');
  assert.ok(shortLayout.header.right - shortLayout.bubble.right < 40, 'address bubble sits at top-right');

  // Longer name moves Start further right without pushing Start off-screen.
  await qa.reset(f => { f.state.server.name = 'A Much Longer Minecraft World Name For Everyone'; f.state.servers[0].name = f.state.server.name; });
  await openWorld('alpha');
  const longLayout = await page.evaluate(() => {
    const name = document.querySelector('#server-name').getBoundingClientRect();
    const start = document.querySelector('#start-server').getBoundingClientRect();
    const bubble = document.querySelector('#header-address-bubble').getBoundingClientRect();
    const header = document.querySelector('#server-workspace-header').getBoundingClientRect();
    return { name, start, bubble, header };
  });
  assert.ok(longLayout.start.left > shortLayout.start.left + 20, 'Start follows server name length');
  assert.ok(longLayout.start.right <= longLayout.bubble.left + 2, 'Start does not overlap address bubble');
  assert.ok(longLayout.bubble.right <= longLayout.header.right + 2, 'address bubble stays inside header at 1000x700');
});

test('address bubble shows address and status, copies on click, and opens Addresses when Not set up', async () => {
  const qa = context({ app, page, root, size: [1440, 900], theme: 'dark' });
  await qa.reset(f => {
    f.state.server.state = 'running'; f.state.server.processAlive = true; f.state.servers[0].state = 'running';
    f.state.servers[0].publicJoinAddress = { source: 'playit', targetServerId: 'alpha', address: 'mossy-hollow.playit.gg:25565', reachability: 'verified' };
  });
  await openWorld('alpha');
  const bubble = page.locator('#header-address-bubble');
  assert.equal(await bubble.getAttribute('data-state'), 'online');
  assert.match(await bubble.textContent(), /mossy-hollow\.playit\.gg:25565/);
  assert.match(await page.locator('#header-address-status').textContent(), /Online/);
  await bubble.click();
  await page.waitForFunction(async () => (await window.dashboardFixture.clipboardText()) === 'mossy-hollow.playit.gg:25565');
  await page.locator('#header-address-status').filter({ hasText: /Copied/ }).waitFor({ timeout: 3000 });

  // Not set up -> clicking opens Sharing -> Addresses (tunnels-panel).
  await qa.reset(f => { f.state.servers[0].publicJoinAddress = null; });
  await openWorld('alpha');
  assert.equal(await bubble.getAttribute('data-state'), 'not-set');
  assert.match(await page.locator('#header-address-status').textContent(), /Not set up/);
  await bubble.click();
  await page.locator('#tunnels-panel').waitFor({ state: 'visible' });
});

test('server photo: upload with square drag cropper saves 64x64 PNG, shows in header/Home/sidebar, and removes cleanly', async () => {
  const qa = context({ app, page, root, size: [1440, 900], theme: 'dark' });
  const sample = path.join(root, 'sample-photo.png');
  await writeFile(sample, makePng(160, 100, [40, 160, 220, 255]));
  await qa.reset();
  await openWorld('alpha');
  await page.locator('#server-photo-trigger').click();
  await page.locator('#server-photo-dialog').waitFor({ state: 'visible' });
  await page.locator('#server-photo-file').setInputFiles(sample);
  await page.locator('#server-photo-cropper').waitFor({ state: 'visible' });
  // Drag the square crop box slightly.
  const canvasBox = await page.locator('#server-photo-canvas').boundingBox();
  await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(canvasBox.x + canvasBox.width / 2 + 24, canvasBox.y + canvasBox.height / 2 + 10);
  await page.mouse.up();
  await page.locator('#server-photo-save').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some(c => c.method === 'setServerIcon'));
  const savedCall = (await page.evaluate(() => window.dashboardFixture.read().calls.find(c => c.method === 'setServerIcon')));
  assert.equal(savedCall.payload.id, 'alpha');
  const bytes = Buffer.from(savedCall.payload.data, 'base64');
  assert.equal(bytes.readUInt32BE(16), 64, 'saved PNG width must be 64');
  assert.equal(bytes.readUInt32BE(20), 64, 'saved PNG height must be 64');

  // Icon appears in header, sidebar rail, and Home card.
  await page.locator('#server-photo-trigger img.server-photo-img').waitFor({ state: 'visible' });
  await page.locator('#rail-servers .rail-server[data-server-id="alpha"] img.server-photo-img').waitFor({ state: 'visible' });
  await page.locator('#home-tab').click();
  await page.locator('#server-list .server-row[data-server-id="alpha"] .server-card-art img.server-photo-img').waitFor({ state: 'visible' });

  // Remove photo calls setServerIcon with data: null.
  await openWorld('alpha');
  await page.locator('#server-photo-trigger').click();
  await page.locator('#server-photo-remove').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.filter(c => c.method === 'setServerIcon').length === 2);
  const removeCall = (await page.evaluate(() => window.dashboardFixture.read().calls.filter(c => c.method === 'setServerIcon').at(-1)));
  assert.equal(removeCall.payload.data, null);
});

test('Keep this group online hides the two mode options when off and shows them when on', async () => {
  const qa = context({ app, page, root, size: [1440, 900], theme: 'dark' });
  const base = { fingerprint: PIN, mode: 'off', keptBy: null, keptByThisPc: false, waitingForOwner: false, request: null, youOwn: true, address: null, addressState: null, addressDetail: null, problem: null, migrated: false };
  await qa.reset(f => {
    f.state.relay = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true };
    f.state.server.group = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true };
    f.state.servers[0].group = { fingerprint: PIN, parkOnStop: true };
    f.responses = { keepOnlineStatus: { value: base } };
  });
  await openWorld('alpha');
  await page.locator('#sharing-tab').click();
  await page.locator('#keep-online-card').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#keep-online-modes').isVisible(), false, 'modes hidden when Keep this group online is off');

  await qa.reset(f => {
    f.state.relay = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true };
    f.state.server.group = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true };
    f.state.servers[0].group = { fingerprint: PIN, parkOnStop: true };
    f.responses = { keepOnlineStatus: { value: { ...base, mode: 'address', keptBy: 'This PC', keptByThisPc: true, address: 'friends.playit.gg', addressState: 'reachable' } } };
  });
  await openWorld('alpha');
  await page.locator('#sharing-tab').click();
  await page.locator('#keep-online-card').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#keep-online-modes').isVisible(), true, 'modes visible when Keep this group online is on');
});
