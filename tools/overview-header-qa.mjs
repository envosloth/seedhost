// Visual QA screenshot runner for overview-header (before & after).
// Usage: TMPDIR=<scratch> PLAYWRIGHT_BROWSERS_PATH=<pw> node tools/overview-header-qa.mjs --phase=before|after
import path from 'node:path';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { crc32, deflateSync } from 'node:zlib';
import { launch, context } from './desktop-feature-qa-check.mjs';

const phase = process.argv.find(a => a.startsWith('--phase='))?.slice(8) || 'after';
const outDir = path.resolve(process.argv.find(a => a.startsWith('--out='))?.slice(6) || `.test-data/overview-header/${phase}`);
await mkdir(outDir, { recursive: true });
const root = await mkdtemp(path.join(process.env.TMPDIR, `qa-overview-header-${phase}-`));
const { app, page, errors } = await launch(root);

function makePng(width, height) {
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0, 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 4);
    for (let x = 0; x < width; x++) {
      const grass = y < height * 0.35;
      row[1 + x * 4] = grass ? 76 : 122; row[2 + x * 4] = grass ? 185 : 88; row[3 + x * 4] = grass ? 96 : 62; row[4 + x * 4] = 255;
    }
    rows.push(row);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
const samplePhoto = path.join(root, 'world-art.png');
const iconDataUrl = 'data:image/png;base64,' + makePng(64, 64).toString('base64');
await writeFile(samplePhoto, makePng(160, 100));

const PIN = 'c'.repeat(64);
const baseKeep = { fingerprint: PIN, mode: 'off', keptBy: null, keptByThisPc: false, waitingForOwner: false, request: null, youOwn: true, address: null, addressState: null, addressDetail: null, problem: null, migrated: false };
const openWorld = async (id = 'alpha') => { await page.locator(`#server-list [data-action="open"][data-id="${id}"]`).click(); await page.waitForFunction(() => document.body.classList.contains('in-workspace')); };
const save = async (name) => page.screenshot({ path: path.join(outDir, `${name}.png`) });

try {
  const combos = [
    ['dark', [1440, 900], false],
    ['light', [1440, 900], false],
    ['dark', [1000, 700], false],
    ['light', [1000, 700], false],
    ['dark', [1000, 700], true],
  ];
  for (const [theme, size, reduced] of combos) {
    const tag = `${theme}-${size[0]}x${size[1]}${reduced ? '-reduced' : ''}`;
    const qa = context({ app, page, root, size, theme });
    if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' });
    else await page.emulateMedia({ reducedMotion: 'no-preference' });

    // 1. Default overview header (online address + icon on after)
    await qa.reset(f => {
      f.state.server.state = 'running'; f.state.server.processAlive = true; f.state.servers[0].state = 'running';
      f.state.servers[0].publicJoinAddress = { source: 'playit', targetServerId: 'alpha', address: 'mossy-hollow.playit.gg:25565', reachability: 'verified' };
      if (phase === 'after') { f.state.server.icon = iconDataUrl; f.state.servers[0].icon = iconDataUrl; }
    });
    await openWorld('alpha');
    await save(`${tag}-overview-online`);

    // 2. Long server name + offline address
    await qa.reset(f => {
      f.state.server.name = 'The Grand Survival Realm of Mossy Hollow Valley'; f.state.servers[0].name = f.state.server.name;
      f.state.servers[0].publicJoinAddress = { source: 'playit', targetServerId: 'alpha', address: 'mossy-hollow.playit.gg:25565', reachability: 'unverified' };
      if (phase === 'after') { f.state.server.icon = iconDataUrl; f.state.servers[0].icon = iconDataUrl; }
    });
    await openWorld('alpha');
    await save(`${tag}-overview-long-name`);

    // 3. Keep online OFF (modes hidden on after)
    await qa.reset(f => {
      f.state.relay = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true };
      f.state.server.group = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true };
      f.state.servers[0].group = { fingerprint: PIN, parkOnStop: true };
      f.responses = { keepOnlineStatus: { value: baseKeep } };
    });
    await openWorld('alpha');
    await page.locator('#sharing-tab').click();
    await page.locator('#keep-online-card').waitFor({ state: 'visible' });
    await page.locator('#keep-online-card').scrollIntoViewIfNeeded();
    await save(`${tag}-keep-online-off`);

    if (phase === 'after' && !reduced && size[0] === 1440) {
      // 4. Inline rename open + photo cropper + Home with icon + keep-online ON
      await qa.reset(f => { f.state.server.icon = iconDataUrl; f.state.servers[0].icon = iconDataUrl; });
      await save(`${tag}-home-with-icon`);
      await openWorld('alpha');
      await page.locator('#server-name').click();
      await page.locator('#rename-server-input').waitFor({ state: 'visible' });
      await save(`${tag}-inline-rename`);
      await page.keyboard.press('Escape');
      await page.locator('#server-photo-trigger').click();
      await page.locator('#server-photo-file').setInputFiles(samplePhoto);
      await page.locator('#server-photo-cropper').waitFor({ state: 'visible' });
      await save(`${tag}-photo-cropper`);
      await page.locator('#server-photo-close').click();
    }
  }
  if (errors.length) throw new Error('Page errors: ' + errors.join('; '));
  console.log(`OVERVIEW HEADER QA (${phase}) PASSED -> ${outDir}`);
} finally {
  app.process().kill();
  await app.close().catch(() => {});
}
