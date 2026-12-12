import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import vm from 'node:vm';
import { launch, context } from '../tools/desktop-feature-qa-check.mjs';

function makePngDataUrl(rgba = [62, 207, 142, 255]) {
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0, 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(64, 4); ihdr[8] = 8; ihdr[9] = 6;
  const row = Buffer.alloc(1 + 64 * 4);
  for (let x = 0; x < 64; x++) { row[1 + x * 4] = rgba[0]; row[2 + x * 4] = rgba[1]; row[3 + x * 4] = rgba[2]; row[4 + x * 4] = rgba[3]; }
  const raw = Buffer.concat(Array.from({ length: 64 }, () => row));
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return 'data:image/png;base64,' + png.toString('base64');
}

const ICON_A = makePngDataUrl([62, 207, 142, 255]);
const ICON_B = makePngDataUrl([98, 168, 255, 255]);
const PIN = 'c'.repeat(64);
const PIN2 = 'd'.repeat(64);
const scratch = process.env.TMPDIR;

let app, page, errors, root;
before(async () => {
  if (!scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch')) throw new Error('Hermes scratch TMPDIR required');
  root = await mkdtemp(path.join(scratch, 'seed-no-flicker-'));
  ({ app, page, errors } = await launch(root));
});
after(async () => {
  if (app) { app.process().kill(); await app.close().catch(() => {}); }
  assert.deepEqual(errors, []);
});

function populateRichFixture(f, opts = {}) {
  const { withPublicAddress = true, running = false, hostedElsewhere = false, keepOnline = true } = opts;
  f.state.server.icon = ICON_A;
  f.state.server.state = running ? 'running' : 'offline';
  f.state.server.processAlive = running;
  f.state.server.group = { name: 'Mossy Group', fingerprint: PIN, parkOnStop: true };
  f.state.server.mods = {
    loader: 'fabric', gameVersion: '1.21.1',
    server: [{ name: 'lithium-0.13.jar', size: 512000, source: { projectId: 'gvQqBUqZ', slug: 'lithium', title: 'Lithium', versionNumber: '0.13.0' } }, { name: 'ferritecore-7.0.jar', size: 128000, source: { projectId: 'uXXizFIs', slug: 'ferrite-core', title: 'FerriteCore', versionNumber: '7.0.0' } }],
    client: [{ name: 'iris-1.8.jar', size: 800000, source: { projectId: 'YL57xq9U', slug: 'iris', title: 'Iris Shaders', versionNumber: '1.8.0' } }],
  };
  f.state.server.bedrock = { enabled: true, platform: 'fabric', public: withPublicAddress ? { address: 'mossy-hollow.playit.gg', port: 19132 } : null };
  f.state.relay = { name: 'Mossy Group', fingerprint: PIN, parkOnStop: true };
  f.state.peers = [{ name: 'Mini PC', fingerprint: 'e'.repeat(64), host: '10.0.0.5', port: 47625 }];
  f.state.logs = [
    '[12:00:01] [Server thread/INFO]: Starting minecraft server version 1.21.1',
    '[12:00:02] [Server thread/WARN]: Can’t keep up!',
    '[12:00:03] [Server thread/ERROR]: Example error line',
    '[12:00:04] [Server thread/INFO]: Done (1.2s)! For help, type "help"',
  ];
  f.state.servers[0].icon = ICON_A;
  f.state.servers[0].state = running ? 'running' : 'offline';
  f.state.servers[0].group = { name: 'Mossy Group', fingerprint: PIN, parkOnStop: true };
  f.state.servers[0].publicJoinAddress = withPublicAddress ? { address: 'mossy-hollow.playit.gg:25565', reachability: 'verified', source: 'playit', targetServerId: 'alpha', shared: true, hosting: running } : null;
  f.state.servers[1].icon = ICON_B;
  f.state.servers[1].publicJoinAddress = null;
  f.serverMap.alpha = f.state.server;
  f.serverMap.bravo.icon = ICON_B;
  f.dashboard.alpha.state = running ? 'running' : 'offline';
  f.dashboard.alpha.logs = f.state.logs.slice();
  f.dashboard.alpha.players = { online: running ? 2 : null, max: 20, sample: running ? [{ name: 'Alex' }, { name: 'Sam' }] : [], error: null };
  f.dashboard.alpha.playerLists = { whitelist: [{ name: 'Alex' }, { name: 'Sam' }], ops: [{ name: 'Alex', level: 4 }], banned: [{ name: 'Griefer', reason: 'TNT' }] };
  f.dashboard.alpha.schedules = [{ id: 'job-1', name: 'Nightly backup', action: 'backup', enabled: true, cron: '0 4 * * *', nextRunAt: Date.now() + 3600000, lastRunAt: null, lastOutcome: null }];
  f.dashboard.alpha.performance = running ? { pid: 4242, cpuPercent: 18.5, memoryMiB: 1420, uptimeSeconds: 320, sampledAt: Date.now(), error: null } : { pid: null, cpuPercent: null, memoryMiB: null, uptimeSeconds: null, sampledAt: null, error: null };
  f.dashboard.alpha.tickHealth = running ? { status: 'healthy', tps: 20, mspt: 12.4, lastSampledAt: Date.now(), overloadCount: 0, lastOverloadMs: null, source: 'spark' } : { status: 'offline', tps: null, mspt: null, lastSampledAt: null, overloadCount: 0, lastOverloadMs: null, source: null };
  f.publicStatus = withPublicAddress ? { state: 'reachable', address: 'mossy-hollow.playit.gg:25565', detail: 'Reachable' } : { state: 'off', address: null, detail: 'Off' };
  f.accountStatus = { configured: true, signedIn: true, online: true, username: 'alex', detail: 'Signed in as @alex' };
  f.accountFriends = [{ username: 'bob', since: 1720000000000 }, { username: 'carol', since: 1720000000000 }];
  f.accountFriendRequests = [{ id: 'fr-1', from: 'dana' }, { id: 'fr-2', from: 'erin' }];
  f.accountRequests = [{ id: 'hr-1', from: 'bob', group: 'Sky Crew', sentAt: Date.now() - 120000 }];
  f.presence = { supported: true, online: ['bob'] };
  f.groups = [
    { fingerprint: PIN, name: 'Mossy Group', serverId: 'alpha', serverName: 'Mossy Hollow', pending: false, localAuthority: true },
    { fingerprint: PIN2, name: 'Weekend Realm', serverId: 'bravo', serverName: 'Sky Islands', pending: false, localAuthority: false },
  ];
  f.checkedGroups = [
    { fingerprint: PIN, reachable: true, members: [{ name: 'alex', you: true, owner: true }, { name: 'bob', you: false, owner: false }] },
    { fingerprint: PIN2, reachable: true, members: [{ name: 'carol', you: false, owner: true }, { name: 'alex', you: true, owner: false }] },
  ];
  f.friends = { owner: f.state.deviceId, canManage: true, custody: 'parked', holder: null, members: [{ name: 'alex', fingerprint: f.state.deviceId, you: true }, { name: 'bob', fingerprint: 'b'.repeat(64), you: false }] };
  f.modDetails = {
    serverId: 'alpha', error: null,
    mods: [
      { kind: 'server', name: 'lithium-0.13.jar', title: 'Lithium', description: 'Fast server optimization', versionNumber: '0.13.0', downloads: 1200000, slug: 'lithium', origin: 'modrinth', iconUrl: null, update: null },
      { kind: 'server', name: 'ferritecore-7.0.jar', title: 'FerriteCore', description: 'Memory optimization', versionNumber: '7.0.0', downloads: 900000, slug: 'ferrite-core', origin: 'modrinth', iconUrl: null, update: null },
      { kind: 'client', name: 'iris-1.8.jar', title: 'Iris Shaders', description: 'Shaders for Fabric', versionNumber: '1.8.0', downloads: 2000000, slug: 'iris', origin: 'modrinth', iconUrl: null, update: null },
    ],
  };
  f.responses = {
    ...(keepOnline ? { keepOnlineStatus: { value: { mode: 'address', keptByThisPc: true, keptBy: 'This PC', youOwn: true, address: 'mossy-hollow.playit.gg:25565', addressState: 'reachable', waitingForOwner: false, migrated: false, holder: null } } } : {}),
    groupHostingOverview: { value: hostedElsewhere ? [{ serverId: 'alpha', hosting: true, holder: 'b'.repeat(64), holderName: 'bob', holderIsThisPc: false }] : [] },
    groupHostStats: { value: hostedElsewhere ? { serverId: 'alpha', hosting: true, holder: 'b'.repeat(64), holderName: 'bob', holderIsThisPc: false, hostingForMs: 120000, endpoint: { address: 'bob-host.playit.gg:25565' }, statsAgeMs: 500, stats: { cpuPercent: 14, memoryUsedMiB: 6144, memoryTotalMiB: 16384, serverMemoryMiB: 1500, playersOnline: 2, playersMax: 20, uptimeSeconds: 120 } } : { serverId: 'alpha', hosting: false } },
    getServerPerformance: { value: running ? { serverId: 'alpha', pid: 4242, cpuPercent: 18.5, memoryMiB: 1420, hostCpuPercent: 22, hostMemoryUsedMiB: 7200, hostMemoryTotalMiB: 16384, uptimeSeconds: 320, sampledAt: Date.now(), playersOnline: 2, playersMax: 20, tickHealth: f.dashboard.alpha.tickHealth } : null },
  };
}

async function triggerStateRefreshes(count = 3) {
  for (let i = 0; i < count; i++) {
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('seedhost-account-changed'));
    });
    await page.waitForTimeout(160);
  }
}

async function measureMutationsDuringRefreshes(panelSelector, count = 3) {
  await page.evaluate((sel) => {
    const root = sel ? document.querySelector(sel) : document.body;
    window.__flickerReport = { addedElements: [], removedElements: [], imgReloads: [] };
    const describe = n => n.nodeType === 1
      ? `${n.tagName.toLowerCase()}${n.id ? '#' + n.id : ''}${typeof n.className === 'string' && n.className.trim() ? '.' + n.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}`
      : `#text(${String(n.nodeValue || '').slice(0, 24)})`;
    window.__flickerObserver?.disconnect();
    window.__flickerObserver = new MutationObserver(records => {
      for (const rec of records) {
        if (rec.type === 'childList') {
          if (rec.target instanceof Element && rec.target.closest('#toast-stack, #action-loading, #splash')) continue;
          for (const n of rec.addedNodes) if (n.nodeType === 1) window.__flickerReport.addedElements.push(`${describe(rec.target)} -> +${describe(n)}`);
          for (const n of rec.removedNodes) if (n.nodeType === 1) window.__flickerReport.removedElements.push(`${describe(rec.target)} -> -${describe(n)}`);
        } else if (rec.type === 'attributes' && rec.target.tagName === 'IMG' && rec.attributeName === 'src') {
          window.__flickerReport.imgReloads.push(describe(rec.target));
        }
      }
    });
    window.__flickerObserver.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  }, panelSelector);
  await triggerStateRefreshes(count);
  return page.evaluate(() => {
    window.__flickerObserver?.disconnect();
    return window.__flickerReport;
  });
}

test('identical consecutive state events cause zero replaced element nodes on every page', async () => {
  const qa = context({ app, page, root, size: [1280, 820], theme: 'dark' });
  await qa.reset(f => populateRichFixture(f, { withPublicAddress: false, running: false, hostedElsewhere: false, keepOnline: true }));
  await page.waitForTimeout(450);

  // Check global pages first (Home, Friends, App settings), then open world and check every world page.
  const globalPages = [
    ['home', '#home-panel'],
    ['friends', '#friends-panel'],
    ['settings', '#settings-panel'],
  ];
  const failures = [];
  for (const [name, sel] of globalPages) {
    await page.evaluate(p => window.seedNav.select(p), name);
    await page.waitForTimeout(250);
    const rep = await measureMutationsDuringRefreshes(sel, 3);
    if (rep.addedElements.length || rep.removedElements.length || rep.imgReloads.length) {
      failures.push(`${name}: +${rep.addedElements.length} -${rep.removedElements.length} imgs=${rep.imgReloads.length} sample=${JSON.stringify(rep.removedElements.slice(0, 5))}`);
    }
  }

  // Open world alpha and check every world tab + workspace header + sidebar rail.
  await page.evaluate(() => window.seedNav.select('home'));
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
  await page.waitForTimeout(350);

  const worldPages = [
    ['operate', 'main'],
    ['console', '#console-panel'],
    ['players', '#players-panel'],
    ['mods', '#mods-panel'],
    ['backups', '#backups-panel'],
    ['peers', '#peers-panel'],
    ['tunnels', '#tunnels-panel'],
    ['server-settings', '#server-settings-panel'],
    ['scheduler', '#scheduler-panel'],
    ['server-files', '#server-files-panel'],
  ];
  for (const [name, sel] of worldPages) {
    await page.evaluate(p => window.seedNav.select(p), name);
    await page.waitForTimeout(300);
    const rep = await measureMutationsDuringRefreshes(sel, 3);
    if (rep.addedElements.length || rep.removedElements.length || rep.imgReloads.length) {
      failures.push(`${name}: +${rep.addedElements.length} -${rep.removedElements.length} imgs=${rep.imgReloads.length} sample=${JSON.stringify(rep.removedElements.slice(0, 5))}`);
    }
  }

  // Also test Overview while hosted-elsewhere (exercises #server-status and #hosted-elsewhere banner).
  await qa.reset(f => populateRichFixture(f, { withPublicAddress: true, running: false, hostedElsewhere: true, keepOnline: true }));
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
  await page.waitForTimeout(450);
  const hostedRep = await measureMutationsDuringRefreshes('#server-workspace-header', 3);
  if (hostedRep.addedElements.length || hostedRep.removedElements.length) {
    failures.push(`hosted-elsewhere-header: +${hostedRep.addedElements.length} -${hostedRep.removedElements.length} sample=${JSON.stringify(hostedRep.removedElements.slice(0, 5))}`);
  }

  assert.deepEqual(failures, [], `DOM replacements on identical state events:\n${failures.join('\n')}`);
});

test('partial updates keep unchanged sibling DOM nodes, images, open menus, focus, and scroll intact', async () => {
  const qa = context({ app, page, root, size: [1280, 820], theme: 'dark' });
  await qa.reset(f => populateRichFixture(f, { withPublicAddress: true, running: true, hostedElsewhere: false, keepOnline: true }));
  await page.waitForTimeout(400);

  // 1) Home #server-list & sidebar #rail-servers: update alpha, verify bravo DOM node & <img> survive unchanged.
  await page.evaluate(() => {
    window.__bravoCard = document.querySelector('#server-list .server-row[data-server-id="bravo"]');
    window.__bravoImg = window.__bravoCard?.querySelector('img.server-photo-img');
    window.__bravoRail = document.querySelector('#rail-servers .rail-server[data-server-id="bravo"]');
    window.__bravoRailImg = window.__bravoRail?.querySelector('img.server-photo-img');
    window.__bravoCard?.focus();
    const f = window.dashboardFixture.read();
    f.state.server.state = 'offline';
    f.state.server.processAlive = false;
    f.state.servers[0].state = 'offline';
    window.dashboardFixture.set({ state: f.state });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(250);
  const homeKeep = await page.evaluate(() => ({
    cardSame: document.querySelector('#server-list .server-row[data-server-id="bravo"]') === window.__bravoCard,
    imgSame: document.querySelector('#server-list .server-row[data-server-id="bravo"] img.server-photo-img') === window.__bravoImg,
    railSame: document.querySelector('#rail-servers .rail-server[data-server-id="bravo"]') === window.__bravoRail,
    railImgSame: document.querySelector('#rail-servers .rail-server[data-server-id="bravo"] img.server-photo-img') === window.__bravoRailImg,
    focusKept: document.activeElement === window.__bravoCard,
  }));
  assert.deepEqual(homeKeep, { cardSame: true, imgSame: true, railSame: true, railImgSame: true, focusKept: true }, 'unchanged Home & rail items must reuse DOM nodes and keep images + focus');

  // 2) Friends page: presence change for bob must NOT replace carol's card or close carol's open menu;
  //    removing one friend request must NOT replace or re-animate the remaining friend request.
  await page.evaluate(() => window.seedNav.select('friends'));
  await page.waitForTimeout(350);
  await page.evaluate(() => {
    window.__carolRow = document.querySelector('#account-friends-list [data-friend-username="carol"]');
    const carolMenu = window.__carolRow?.querySelector('details.card-menu');
    if (carolMenu) carolMenu.open = true;
    window.__erinReq = document.querySelector('#friend-request-list [data-friend-request="fr-2"]');
    window.__group2 = document.querySelector('#hosting-group-list [data-hosting-group="' + 'd'.repeat(64) + '"]');
    const f = window.dashboardFixture.read();
    f.presence = { supported: true, online: [] }; // bob goes offline
    f.accountFriendRequests = [{ id: 'fr-2', from: 'erin' }]; // fr-1 removed
    f.checkedGroups[0].reachable = false; // group 1 changes, group 2 unchanged
    window.dashboardFixture.set({ presence: f.presence, accountFriendRequests: f.accountFriendRequests, checkedGroups: f.checkedGroups });
    window.dispatchEvent(new Event('seedhost-account-changed'));
  });
  await page.waitForTimeout(350);
  const friendsKeep = await page.evaluate(() => ({
    carolSame: document.querySelector('#account-friends-list [data-friend-username="carol"]') === window.__carolRow,
    carolMenuOpen: Boolean(document.querySelector('#account-friends-list [data-friend-username="carol"] details.card-menu')?.open),
    erinReqSame: document.querySelector('#friend-request-list [data-friend-request="fr-2"]') === window.__erinReq,
    group2Same: document.querySelector('#hosting-group-list [data-hosting-group="' + 'd'.repeat(64) + '"]') === window.__group2,
  }));
  assert.deepEqual(friendsKeep, { carolSame: true, carolMenuOpen: true, erinReqSame: true, group2Same: true }, 'unchanged Friends/Requests/Groups cards must reuse DOM nodes');

  // 3) Sharing -> Group (#friend-list): changing custody/holder without changing members keeps member nodes.
  await page.locator('#rail-servers .rail-server[data-server-id="alpha"]').click();
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
  await page.evaluate(() => window.seedNav.select('peers'));
  await page.waitForTimeout(350);
  await page.evaluate(() => {
    window.__memberNode = document.querySelector('#friend-list .friend-item');
    const f = window.dashboardFixture.read();
    f.friends.custody = 'held';
    f.friends.holder = 'bob';
    window.dashboardFixture.set({ friends: f.friends });
    document.querySelector('#refresh-friends')?.click();
  });
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.querySelector('#friend-list .friend-item') === window.__memberNode), true, 'unchanged group member rows must not be replaced when custody changes');

  // 4) Mods (#server-mods): removing one mod keeps the sibling mod DOM node intact & does not re-add .is-entering.
  await page.evaluate(() => window.seedNav.select('mods'));
  await page.waitForTimeout(350);
  await page.evaluate(() => {
    window.__lithiumCard = [...document.querySelectorAll('#server-mods .mod-card')].find(n => n.textContent.includes('Lithium'));
    const f = window.dashboardFixture.read();
    f.state.server.mods.server = [f.state.server.mods.server[0]];
    window.dashboardFixture.set({ state: f.state });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(300);
  const modKeep = await page.evaluate(() => ({
    same: [...document.querySelectorAll('#server-mods .mod-card')].find(n => n.textContent.includes('Lithium')) === window.__lithiumCard,
    entering: document.querySelector('#server-mods')?.classList.contains('is-entering'),
  }));
  assert.deepEqual(modKeep, { same: true, entering: false }, 'unchanged mod cards must keep DOM node and not re-animate');

  // 5) Players (#players-list): adding a player keeps existing player row node intact.
  await qa.reset(f => populateRichFixture(f, { withPublicAddress: true, running: true, hostedElsewhere: false, keepOnline: true }));
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
  await page.evaluate(() => window.seedNav.select('players'));
  await page.waitForTimeout(350);
  await page.evaluate(() => {
    window.__alexPlayer = [...document.querySelectorAll('#players-list li')].find(n => n.textContent.includes('Alex'));
    const f = window.dashboardFixture.read();
    f.dashboard.alpha.players.sample.push({ name: 'Jordan' });
    f.dashboard.alpha.players.online = 3;
    window.dashboardFixture.set({ dashboard: f.dashboard });
    document.querySelector('#dashboard-refresh')?.click();
  });
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('#players-list li')].find(n => n.textContent.includes('Alex')) === window.__alexPlayer), true, 'unchanged player rows must keep DOM node');

  // 6) Console (#console-lines): appending a new log line while scrolled up preserves existing line nodes AND scrollTop.
  await page.evaluate(() => {
    const f = window.dashboardFixture.read();
    const lines = Array.from({ length: 80 }, (_, i) => `[12:00:${String(i % 60).padStart(2, '0')}] [Server thread/INFO]: Line ${i}`);
    f.state.logs = lines;
    f.dashboard.alpha.logs = lines.slice();
    window.dashboardFixture.set({ state: f.state, dashboard: f.dashboard });
    window.seedNav.select('console');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(() => document.querySelectorAll('#console-lines .log-line').length >= 80);
  const consoleKeep = await page.evaluate(async () => {
    const out = document.getElementById('console-output');
    out.scrollTop = 120;
    out.dispatchEvent(new Event('scroll'));
    const beforeTop = out.scrollTop;
    const firstLine = document.querySelector('#console-lines .log-line');
    const f = window.dashboardFixture.read();
    f.state.logs.push('[12:01:20] [Server thread/INFO]: Appended line');
    f.dashboard.alpha.logs = f.state.logs.slice();
    window.dashboardFixture.set({ state: f.state, dashboard: f.dashboard });
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise(r => setTimeout(r, 250));
    return {
      firstLineSame: document.querySelector('#console-lines .log-line') === firstLine,
      scrollKept: Math.abs(out.scrollTop - beforeTop) <= 1,
      followOff: !document.getElementById('follow-logs').checked,
    };
  });
  assert.deepEqual(consoleKeep, { firstLineSame: true, scrollKept: true, followOff: true }, 'console log append while scrolled up must keep existing line nodes and scroll position');
});

test('spinners are delayed (~300 ms) so fast actions never flash the loading bar, while slow actions show it', async () => {
  const qa = context({ app, page, root, size: [1280, 820], theme: 'dark' });
  await qa.reset();
  await page.waitForFunction(() => document.querySelector('#action-loading').hidden);

  // Fast action (< 100 ms): must NEVER flip #action-loading visible.
  const flashedFast = await page.evaluate(async () => {
    const bar = document.getElementById('action-loading');
    let sawVisible = !bar.hidden;
    const obs = new MutationObserver(() => { if (!bar.hidden) sawVisible = true; });
    obs.observe(bar, { attributes: true, attributeFilter: ['hidden'] });
    await window.seedLoading.run('Fast task…', () => new Promise(r => setTimeout(r, 80)));
    await new Promise(r => setTimeout(r, 60));
    obs.disconnect();
    return sawVisible;
  });
  assert.equal(flashedFast, false, 'fast action (< 100 ms) must not flash #action-loading');

  // Slow action (> 350 ms): MUST become visible after delay and hide when done.
  const slowResult = await page.evaluate(async () => {
    const bar = document.getElementById('action-loading');
    const finish = window.seedLoading.begin('Slow task…');
    const immediateHidden = bar.hidden;
    await new Promise(r => setTimeout(r, 380));
    const afterDelayHidden = bar.hidden;
    const label = bar.querySelector('.loading-label')?.textContent || '';
    finish();
    const afterFinishHidden = bar.hidden;
    return { immediateHidden, afterDelayHidden, label, afterFinishHidden };
  });
  assert.deepEqual(slowResult, { immediateHidden: true, afterDelayHidden: false, label: 'Slow task…', afterFinishHidden: true });
});

test('background playitCheck does not blank an already-shown address while checking', async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, { textContent: '', hidden: false, disabled: false, handlers: {}, addEventListener(k, v) { this.handlers[k] = v; } });
    return elements.get(id);
  };
  let release, tick;
  const ctx = {
    document: { getElementById: get },
    navigator: { clipboard: { writeText: async () => {} } },
    setInterval: cb => { tick = cb; return 0; },
    window: {
      seedhost: {
        call: async method => {
          if (method === 'playitCheck') await new Promise(resolve => { release = resolve; });
          return { connected: true, address: 'stable.tun.ply.gg', detail: 'Answered' };
        },
      },
    },
  };
  vm.runInNewContext(await readFile(new URL('../apps/desktop/playit.js', import.meta.url), 'utf8'), ctx);
  await new Promise(r => setImmediate(r));
  assert.equal(get('playit-address').textContent, 'stable.tun.ply.gg');
  // Periodic background check starts: address must NOT blank out while awaiting response.
  tick();
  assert.equal(get('playit-address').textContent, 'stable.tun.ply.gg', 'background playitCheck must not clear address while in flight');
  assert.equal(get('playit-copy').disabled, false, 'background playitCheck must not disable copy button while in flight');
  release?.();
  await new Promise(r => setImmediate(r));
});

test('no layout shift when async values arrive on Overview and hosted-elsewhere banner', async () => {
  const qa = context({ app, page, root, size: [1280, 820], theme: 'dark' });
  // 1) Hosted-elsewhere banner: waiting for stats -> stats arrive must not shift #operate-panel top.
  await qa.reset(f => {
    populateRichFixture(f, { withPublicAddress: true, running: false, hostedElsewhere: true, keepOnline: true });
    f.responses.groupHostStats = { value: { serverId: 'alpha', hosting: true, holder: 'b'.repeat(64), holderName: 'bob', holderIsThisPc: false, hostingForMs: 60000, endpoint: null, stats: null } };
  });
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
  await page.waitForFunction(() => !document.querySelector('#hosted-elsewhere').hidden);
  const beforeRect = await page.evaluate(() => ({
    panelTop: document.querySelector('#operate-panel .page-inner').getBoundingClientRect().top,
    bannerBottom: document.querySelector('#hosted-elsewhere').getBoundingClientRect().bottom,
  }));
  await page.evaluate(() => {
    const f = window.dashboardFixture.read();
    f.responses.groupHostStats = { value: { serverId: 'alpha', hosting: true, holder: 'b'.repeat(64), holderName: 'bob', holderIsThisPc: false, hostingForMs: 65000, endpoint: { address: 'bob-host.playit.gg:25565' }, statsAgeMs: 400, stats: { cpuPercent: 18, memoryUsedMiB: 6144, memoryTotalMiB: 16384, serverMemoryMiB: 1500, playersOnline: 2, playersMax: 20, uptimeSeconds: 65 } } };
    window.dashboardFixture.set({ responses: f.responses });
  });
  await page.waitForFunction(() => document.querySelector('#hosted-elsewhere-cpu')?.textContent?.includes('%'));
  const afterRect = await page.evaluate(() => ({
    panelTop: document.querySelector('#operate-panel .page-inner').getBoundingClientRect().top,
    bannerBottom: document.querySelector('#hosted-elsewhere').getBoundingClientRect().bottom,
  }));
  assert.ok(Math.abs(afterRect.panelTop - beforeRect.panelTop) <= 4, `hosted-elsewhere stats arrival shifted Overview vertically by ${afterRect.panelTop - beforeRect.panelTop}px`);

  // 2) Overview public address arrival (No address -> Verified address) must not shift performance card below Overview facts.
  await qa.reset(f => populateRichFixture(f, { withPublicAddress: false, running: false, hostedElsewhere: false, keepOnline: false }));
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
  await page.waitForTimeout(250);
  const beforePerfTop = await page.evaluate(() => ({
    perfTop: document.querySelector('#performance-card').getBoundingClientRect().top,
    startLeft: document.querySelector('#start-server').getBoundingClientRect().left,
    headerHeight: document.querySelector('#server-workspace-header').getBoundingClientRect().height,
  }));
  await page.evaluate(() => {
    const f = window.dashboardFixture.read();
    f.state.servers[0].publicJoinAddress = { address: 'mossy-hollow.playit.gg:25565', reachability: 'verified', source: 'playit', targetServerId: 'alpha', shared: true, hosting: false };
    f.publicStatus = { state: 'reachable', address: 'mossy-hollow.playit.gg:25565', detail: 'Reachable' };
    window.dashboardFixture.set({ state: f.state, publicStatus: f.publicStatus });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(() => document.querySelector('#header-address-value')?.textContent === 'mossy-hollow.playit.gg:25565');
  const afterPerfTop = await page.evaluate(() => ({
    perfTop: document.querySelector('#performance-card').getBoundingClientRect().top,
    startLeft: document.querySelector('#start-server').getBoundingClientRect().left,
    headerHeight: document.querySelector('#server-workspace-header').getBoundingClientRect().height,
  }));
  assert.ok(Math.abs(afterPerfTop.perfTop - beforePerfTop.perfTop) <= 4, `address arrival shifted performance card by ${afterPerfTop.perfTop - beforePerfTop.perfTop}px`);
  assert.ok(Math.abs(afterPerfTop.headerHeight - beforePerfTop.headerHeight) <= 2, `address arrival shifted header height by ${afterPerfTop.headerHeight - beforePerfTop.headerHeight}px`);
});

test('window starts with matching theme background and applies saved theme before first paint (zero dark-to-light flash)', async () => {
  // 1) Main process window creation must match theme backgroundColor (#0B0D0C dark / #F6F7F6 light) and wait for ready-to-show.
  const mainSrc = await readFile(new URL('../apps/desktop/main.ts', import.meta.url), 'utf8');
  assert.match(mainSrc, /#0B0D0C/i, 'main.ts dark window background must match --c-canvas (#0B0D0C)');
  assert.match(mainSrc, /#F6F7F6/i, 'main.ts must support light theme window background (#F6F7F6)');
  assert.match(mainSrc, /show\s*:\s*false[\s\S]{0,600}ready-to-show|ready-to-show[\s\S]{0,400}window\.show|show\(\)/, 'main.ts must create main BrowserWindow hidden until ready-to-show');

  // 2) Synchronous theme init before defer scripts: saved light theme must be applied BEFORE renderer.js runs.
  const html = await readFile(new URL('../apps/desktop/index.html', import.meta.url), 'utf8');
  assert.match(html, /<script\s+src="theme-init\.js"><\/script>/, 'index.html must load synchronous theme-init.js before stylesheets paint');

  // Live Electron verification: save light theme, reload, and verify documentElement.dataset.theme was already 'light'
  // during DOM parsing (captured before defer scripts run).
  await page.evaluate(() => {
    localStorage.setItem('seedhost.appearance', JSON.stringify({ theme: 'light', accent: 'ocean', density: 'compact', depth: 'soft', motion: 'reduced', close: 'tray' }));
  });
  await page.addInitScript(() => {
    // Runs before any page script; watch for theme-init setting data-theme during head parse vs dark paint.
    const transitions = [];
    const check = phase => transitions.push({ phase, theme: document.documentElement?.dataset?.theme ?? null, accent: document.documentElement?.dataset?.accent ?? null });
    document.addEventListener('readystatechange', () => check(document.readyState));
    window.__themeBoot = transitions;
  });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  const boot = await page.evaluate(() => window.__themeBoot);
  const interactive = boot.find(x => x.phase === 'interactive');
  assert.equal(interactive?.theme, 'light', `expected light theme already applied by interactive phase (got ${JSON.stringify(boot)})`);
  assert.equal(interactive?.accent, 'ocean', `expected ocean accent already applied by interactive phase`);
  // Clean up preference for subsequent tests.
  await page.evaluate(() => localStorage.removeItem('seedhost.appearance'));
});

test('Sharing -> Group and Friends group cards do not flicker or shift vertically during background polls', async () => {
  const qa = context({ app, page, root, size: [1280, 820], theme: 'dark' });
  await qa.reset(f => populateRichFixture(f, { withPublicAddress: true, running: false, hostedElsewhere: false, keepOnline: true }));
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
  await page.evaluate(() => window.seedNav.select('peers'));
  await page.waitForFunction(() => document.querySelector('#disband-group') && !document.querySelector('#disband-group').hidden);
  await page.waitForFunction(() => document.querySelector('#group-settings-open') && !document.querySelector('#group-settings-open').hidden);
  await page.waitForTimeout(250);

  // Hold listFriends briefly while triggering background refreshes to simulate real network latency (80 ms).
  await page.evaluate(() => {
    const watched = ['#group-settings-open', '#disband-group', '#leave-group', '#group-danger', '#group-status', '#friend-holder', '#refresh-friends'];
    const rects = () => ({
      dangerTop: Math.round(document.querySelector('#group-danger').getBoundingClientRect().top),
      keepTop: Math.round(document.querySelector('#keep-online-card').getBoundingClientRect().top),
      membersTop: Math.round(document.querySelector('.members-card').getBoundingClientRect().top),
    });
    window.__groupFlicker = { baseline: rects(), hiddenFlips: [], textFlips: [], maxShiftPx: 0 };
    const sampleShift = () => {
      const now = rects();
      const base = window.__groupFlicker.baseline;
      const shift = Math.max(Math.abs(now.dangerTop - base.dangerTop), Math.abs(now.keepTop - base.keepTop), Math.abs(now.membersTop - base.membersTop));
      if (shift > window.__groupFlicker.maxShiftPx) window.__groupFlicker.maxShiftPx = shift;
    };
    window.__groupObs?.disconnect();
    window.__groupObs = new MutationObserver(records => {
      for (const rec of records) {
        const el = rec.target.nodeType === 1 ? rec.target : rec.target.parentElement;
        if (!el) continue;
        if (rec.type === 'attributes' && rec.attributeName === 'hidden') {
          window.__groupFlicker.hiddenFlips.push(`${el.id}:${el.hidden}`);
        } else {
          const text = el.textContent?.trim().slice(0, 40) || '';
          if (/Checking members|Refreshing…|Hosting group membership|Refresh group members/.test(text)) {
            window.__groupFlicker.textFlips.push(`${el.id || el.tagName}:${text}`);
          }
        }
      }
      sampleShift();
    });
    for (const sel of watched) {
      const node = document.querySelector(sel);
      if (node) window.__groupObs.observe(node, { attributes: true, attributeFilter: ['hidden'], childList: true, characterData: true, subtree: true });
    }
    const f = window.dashboardFixture.read();
    f.holdCalls = ['listFriends'];
    window.dashboardFixture.set({ holdCalls: f.holdCalls });
  });

  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.dispatchEvent(new Event('seedhost-account-changed')));
    await page.waitForTimeout(90);
    await page.evaluate(() => window.dashboardFixture.releaseCall('listFriends'));
    await page.waitForTimeout(120);
  }
  const groupRep = await page.evaluate(() => {
    window.__groupObs?.disconnect();
    window.dashboardFixture.set({ holdCalls: [] });
    return window.__groupFlicker;
  });
  assert.deepEqual(groupRep.hiddenFlips, [], `Group controls flipped hidden during background refresh: ${JSON.stringify(groupRep.hiddenFlips)}`);
  assert.deepEqual(groupRep.textFlips, [], `Group labels flickered to loading/placeholder text: ${JSON.stringify(groupRep.textFlips)}`);
  assert.equal(groupRep.maxShiftPx, 0, `Group cards shifted vertically by ${groupRep.maxShiftPx}px during background refresh`);

  // Friends page: presence toggles on group members must update dots in-place without replacing group cards.
  await page.evaluate(() => window.seedNav.select('friends'));
  await page.waitForFunction(() => document.querySelectorAll('#hosting-group-list li.group-card').length >= 1);
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    window.__friendsCardReplaced = 0;
    const card = document.querySelector('#hosting-group-list li.group-card');
    window.__firstGroupCard = card;
    const obs = new MutationObserver(records => {
      for (const rec of records) for (const n of rec.removedNodes) if (n.nodeType === 1 && n.matches?.('li.group-card')) window.__friendsCardReplaced++;
    });
    obs.observe(document.querySelector('#hosting-group-list'), { childList: true });
    window.__friendsCardObs = obs;
    const f = window.dashboardFixture.read();
    f.presence = { supported: true, online: [] };
    window.dashboardFixture.set({ presence: f.presence });
    window.dispatchEvent(new Event('seedhost-account-changed'));
  });
  await page.waitForTimeout(250);
  const friendsRep = await page.evaluate(() => {
    window.__friendsCardObs?.disconnect();
    const cardNow = document.querySelector('#hosting-group-list li.group-card');
    return { replaced: window.__friendsCardReplaced, sameNode: cardNow === window.__firstGroupCard };
  });
  assert.equal(friendsRep.replaced, 0, 'presence update must not replace li.group-card nodes');
  assert.equal(friendsRep.sameNode, true, 'existing li.group-card node stays mounted across presence changes');
});
