import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import net from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import { GroupHelpers } from '../dist/apps/desktop/group-helpers.js';
import { loadIdentity } from '../dist/src/core/identity-store.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity, registerLocalPeer } from '../dist/src/core/peer-transport.js';
import { KeepOnlineService } from '../dist/src/core/keep-online-service.js';

const scratch = process.env.TMPDIR;
assert.ok(scratch, 'TMPDIR required');

const vault = { encrypt: (v) => Buffer.from(v, 'utf8').reverse(), decrypt: (b) => Buffer.from(b).reverse().toString('utf8') };
const fakeServer = path.resolve('tools/fake-java-server.mjs');
const healthy = { executable: process.execPath, args: [fakeServer, '--lifetime-ms=60000'] };

function fakePublic() {
  const enabled = new Map();
  return {
    enabled,
    agentApproved: async () => true,
    enableGroupGateway: async (fp, port) => { enabled.set(fp, port); return { state: 'reserved', address: 'group.tun.ply.gg' }; },
    disableGroupGateway: async (fp) => { enabled.delete(fp); },
    groupGatewayStatus: (fp) => enabled.has(fp) ? { state: 'reserved', address: 'group.tun.ply.gg', detail: 'Online' } : { state: 'off', address: null, detail: 'off' },
  };
}

async function tcpSwitch(t, target) {
  let down = false;
  let dropCount = 0;
  const sockets = new Set();
  const server = net.createServer((client) => {
    sockets.add(client);
    client.on('close', () => sockets.delete(client));
    client.on('error', () => {});
    if (down || dropCount > 0) {
      if (dropCount > 0) dropCount--;
      client.destroy();
      return;
    }
    const upstream = net.connect(target.port, target.host);
    sockets.add(upstream);
    upstream.on('close', () => sockets.delete(upstream));
    upstream.on('error', () => {});
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    client.pipe(upstream);
    upstream.pipe(client);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => server.close(() => resolve()));
  });
  return {
    port: server.address().port,
    setDown(v) { down = v; if (v) for (const s of sockets) s.destroy(); },
    dropNext(n) { dropCount = n; },
  };
}

test('KeepOnlineService: brief blip never reports offline, sustained outage reports offline with lastSeenAt, recovery clears cleanly, and owner can remotely turn off', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'keep-online-stable-'));
  const closers = [];
  t.after(async () => { for (const c of closers.reverse()) await c().catch(() => {}); await rm(root, { recursive: true, force: true }); });

  const makePc = async (name, extraService = {}) => {
    const app = new SeedHostApplication(path.join(root, name), await createIdentity(), { resolveGroupLaunchProfile: async () => healthy, groupHandbackCheckMs: 0 });
    await app.open(); closers.push(() => app.close());
    const helpers = new GroupHelpers(path.join(root, name, 'always-on'), {
      loadIdentity: (r) => loadIdentity(r, vault), vault, localDevice: () => app.identity.fingerprint,
      role: () => ({ host: '127.0.0.1', port: 0, gamePorts: [0], discoveryPort: 0 }),
    });
    await helpers.restoreAll(() => true); closers.push(() => helpers.closeAll());
    const publicAddress = fakePublic();
    const service = new KeepOnlineService({
      app, helpers, publicAddress, vault, javaProblem: async () => null,
      offlineThresholdMs: 350, statusRetryDelayMs: 40, ...extraService,
    });
    closers.push(async () => service.stop());
    return { app, helpers, publicAddress, service };
  };

  const owner = await makePc('owner');
  const mini = await makePc('mini');
  const helper = await owner.helpers.create();
  await helper.host.startGroup('Stable Group', true);
  const invite = await helper.host.ownerInvite('Angel', owner.app.identity.fingerprint);
  const src = path.join(root, 'source');
  await mkdir(src);
  await writeFile(path.join(src, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(src, 'server.properties'), 'server-port=0\n');
  await owner.app.importExisting(src, true);
  await owner.app.joinHostingGroup({ code: invite.code, name: 'Angel', serverId: (await owner.app.getState()).server.id, parkOnStop: true, adoptable: true });
  await owner.app.parkAtRelay();
  await mini.app.joinHostingGroup({ code: (await owner.app.createInvite()).code, name: 'Mini PC' });

  // Move Keep-online onto Mini PC so Owner is now a remote observer/owner of Mini PC.
  const pin = helper.fingerprint;
  await owner.service.restore();
  await mini.service.set(pin, 'address');
  await owner.service.approve(pin, mini.app.identity.fingerprint, true);
  assert.equal(await mini.service.tick(), 'moved');
  // Remove old owner helper route and route owner -> mini via controllable TCP switch.
  const miniRelay = mini.helpers.list().map((e) => e.host.forGroupFingerprint(pin)?.groupRelay).find(Boolean);
  assert.ok(miniRelay, 'mini PC serves the group');
  const link = await tcpSwitch(t, miniRelay.endpoint);
  const ownerPeer = (await owner.app.getState()).peers.find((p) => p.fingerprint === pin);
  await owner.app.addPeer({ ...ownerPeer, host: '127.0.0.1', port: link.port });
  t.after(registerLocalPeer(pin, { host: '127.0.0.1', port: link.port }));

  // 1. Healthy remote check returns online: true and lastSeenAt.
  const first = await owner.service.status(pin);
  assert.equal(first.mode, 'address');
  assert.equal(first.keptBy, 'Mini PC');
  assert.equal(first.keptByThisPc, false);
  assert.equal(first.online, true, 'healthy remote keeper reports online: true');
  assert.ok(typeof first.lastSeenAt === 'number' && first.lastSeenAt > 0, 'lastSeenAt recorded');

  // 2. Single dropped connection (quick reconnect) succeeds silently via retry.
  link.dropNext(1);
  const afterSingleDrop = await owner.service.status(pin);
  assert.equal(afterSingleDrop.online, true, 'single dropped connection must retry silently and stay online');

  // 3. Brief blip (< offlineThresholdMs): even if both retry attempts fail, NEVER flips offline!
  link.setDown(true);
  const duringBriefBlip = await owner.service.status(pin);
  assert.equal(duringBriefBlip.online, true, 'first missed check during brief blip must NOT report offline');
  assert.equal(duringBriefBlip.keptBy, 'Mini PC');
  assert.equal(duringBriefBlip.address, 'group.tun.ply.gg');

  // 4. Sustained outage (>= offlineThresholdMs): reports online: false while keeping lastSeenAt & facts.
  await new Promise((r) => setTimeout(r, 420));
  const duringSustained = await owner.service.status(pin);
  assert.equal(duringSustained.online, false, 'sustained outage must report online: false');
  assert.equal(duringSustained.lastSeenAt, afterSingleDrop.lastSeenAt, 'lastSeenAt preserved from last successful check');
  assert.equal(duringSustained.keptBy, 'Mini PC');
  assert.equal(duringSustained.address, 'group.tun.ply.gg');

  // 5. Recovery clears offline cleanly without stale errors.
  link.setDown(false);
  const recovered = await owner.service.status(pin);
  assert.equal(recovered.online, true, 'recovery must return online: true immediately');
  assert.equal(recovered.offlineDetail, null);
  assert.ok(recovered.lastSeenAt >= afterSingleDrop.lastSeenAt);

  // 6. Owner remotely turns Keep this group online off on Mini PC.
  const turnedOff = await owner.service.set(pin, 'off');
  assert.equal(turnedOff.mode, 'off', 'owner remote Turn off must turn Keep-online off on Mini PC');
  assert.equal(turnedOff.keptBy, null);
  assert.equal(mini.publicAddress.enabled.has(pin), false, 'Mini PC gateway disabled after owner turns Keep-online off');
});

// ---- Renderer UI tests ----
let app, page;
const errors = [];
const PIN = 'c'.repeat(64), BOB = 'e'.repeat(64);
const base = {
  fingerprint: PIN, mode: 'off', keptBy: null, keptByThisPc: false, waitingForOwner: false,
  request: null, youOwn: true, address: null, addressState: null, addressDetail: null,
  addressPhase: null, addressAction: null, problem: null, migrated: false, online: true, lastSeenAt: Date.now(), offlineDetail: null,
};

before(async () => {
  const root = await mkdtemp(path.join(scratch, 'seed-keep-online-view-ui-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(e.message));
});
after(async () => {
  if (app) { app.process().kill(); await app.close().catch(() => {}); }
  assert.deepEqual(errors, []);
});

async function openCard(status, { hosting = null } = {}) {
  await page.evaluate(() => window.dashboardFixture.reset());
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.evaluate(({ pin, bob, status, hosting }) => {
    const f = window.dashboardFixture.read();
    f.state.relay = { name: 'Group', fingerprint: pin, parkOnStop: true };
    f.state.server.group = { name: 'Group', fingerprint: pin, parkOnStop: true };
    f.state.servers[0].group = { fingerprint: pin, parkOnStop: true };
    f.state.server.ownership = { state: 'transferred', owner: pin };
    f.state.pendingGroups = [];
    const responses = {
      keepOnlineStatus: { value: status },
      keepOnlineSet: { value: status },
      keepOnlineApprove: { value: { ...status, request: null } },
      groupHostingOverview: { value: [hosting ? { serverId: 'alpha', hosting: true, holder: bob, holderName: hosting, holderIsThisPc: false } : { serverId: 'alpha', hosting: false, holder: null, holderName: null, holderIsThisPc: false }] },
    };
    window.dashboardFixture.set({
      state: f.state,
      friends: { members: [{ name: 'Angel', fingerprint: f.state.deviceId, you: true }], canManage: Boolean(status.youOwn), owner: status.youOwn ? f.state.deviceId : bob, custody: 'parked', holder: null },
      responses,
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, { pin: PIN, bob: BOB, status, hosting });
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.locator('#sharing-tab').click();
  await page.locator('#peers-tab').click();
  await page.waitForFunction(() => !document.getElementById('keep-online-card').hidden && !/Checking/.test(document.getElementById('keep-online-status').textContent));
}

test('non-owner member sees info only when another PC keeps the group online (no switch, no mode choices)', async () => {
  await openCard({
    ...base, mode: 'address', keptBy: 'Mini PC', keptByThisPc: false, youOwn: false,
    address: 'mossy-hollow.tun.ply.gg', addressState: 'reachable', addressPhase: 'online', online: true,
  }, { hosting: 'Bob' });
  assert.equal(await page.locator('#keep-online-switch').isVisible(), false, 'non-owner member must NOT see turn-on switch when another PC keeps it online');
  assert.equal(await page.locator('#keep-online-modes').isVisible(), false, 'non-owner member must NOT see mode choices');
  assert.equal(await page.locator('#keep-online-owner-actions').isVisible(), false, 'non-owner member must NOT see owner Turn off / Move actions');
  assert.equal(await page.locator('#keep-online-by').textContent(), 'Mini PC');
  assert.equal(await page.locator('#keep-online-mode-label').textContent(), 'Address + hand-offs');
  assert.match(await page.locator('#keep-online-online').textContent(), /^Online/);
  assert.equal(await page.locator('#keep-online-address code').textContent(), 'mossy-hollow.tun.ply.gg');
  assert.equal(await page.locator('#keep-online-address-copy').isVisible(), true, 'group address is copyable');
  assert.equal(await page.locator('#keep-online-address code').evaluate((n) => n.scrollWidth <= n.clientWidth + 1), true, 'address is not truncated');
});

test('owner sees info plus Turn off and Move to another PC when another PC keeps the group online', async () => {
  await openCard({
    ...base, mode: 'address', keptBy: 'Mini PC', keptByThisPc: false, youOwn: true,
    address: 'mossy-hollow.tun.ply.gg', addressState: 'reachable', addressPhase: 'online', online: true,
  });
  assert.equal(await page.locator('#keep-online-switch').isVisible(), false, 'owner does not see redundant On this PC switch while another PC keeps it online');
  assert.equal(await page.locator('#keep-online-modes').isVisible(), false, 'mode radios stay hidden when another PC keeps it online');
  assert.equal(await page.locator('#keep-online-owner-actions').isVisible(), true, 'owner sees Turn off and Move actions');
  assert.equal(await page.locator('#keep-online-owner-off').isVisible(), true);
  assert.equal(await page.locator('#keep-online-owner-move').isVisible(), true);

  // Move to another PC reveals the inline Move to this PC option.
  await page.locator('#keep-online-owner-move').click();
  assert.equal(await page.locator('#keep-online-move-panel').isVisible(), true);
  await page.locator('#keep-online-move-here').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some((c) => c.method === 'keepOnlineSet' && c.payload?.mode === 'address'));

  // Turn off sends keepOnlineSet({ fingerprint, mode: 'off' }).
  await page.locator('#keep-online-owner-off').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some((c) => c.method === 'keepOnlineSet' && c.payload?.mode === 'off'));
});

test('sustained offline shows last seen, recovers cleanly, and identical polls replace zero DOM nodes', async () => {
  const twoMinAgo = Date.now() - 125_000;
  await openCard({
    ...base, mode: 'address', keptBy: 'Mini PC', keptByThisPc: false, youOwn: false,
    address: 'mossy-hollow.tun.ply.gg', addressState: 'reachable', addressPhase: 'online',
    online: false, lastSeenAt: twoMinAgo, offlineDetail: 'Mini PC did not answer.',
  });
  assert.equal(await page.locator('#keep-online-online').getAttribute('data-state'), 'offline');
  assert.match(await page.locator('#keep-online-online').textContent(), /Offline.*last seen 2m ago/i, 'offline status includes relative last seen');
  assert.equal(await page.locator('#keep-online-by').textContent(), 'Mini PC');
  assert.equal(await page.locator('#keep-online-address code').textContent(), 'mossy-hollow.tun.ply.gg');

  // Recover to online: clears cleanly, then identical polls replace zero nodes and cause 0px shift.
  await page.evaluate(({ base, pin }) => {
    const f = window.dashboardFixture.read();
    const healthyStatus = {
      ...base, fingerprint: pin, mode: 'address', keptBy: 'Mini PC', keptByThisPc: false, youOwn: false,
      address: 'mossy-hollow.tun.ply.gg', addressState: 'reachable', addressPhase: 'online',
      online: true, lastSeenAt: Date.now(), offlineDetail: null,
    };
    window.dashboardFixture.set({ responses: { ...f.responses, keepOnlineStatus: { value: healthyStatus } } });
  }, { base, pin: PIN });
  await page.locator('#refresh-friends').click();
  await page.waitForFunction(() => document.getElementById('keep-online-online').dataset.state === 'online');

  const stability = await page.evaluate(async () => {
    const card = document.getElementById('keep-online-card');
    const beforeRect = card.getBoundingClientRect();
    let replaced = 0;
    const obs = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'childList' && (r.addedNodes.length || r.removedNodes.length)) replaced += r.addedNodes.length + r.removedNodes.length;
      }
    });
    obs.observe(card, { childList: true, subtree: true });
    for (let i = 0; i < 3; i++) {
      document.getElementById('refresh-friends').click();
      await new Promise((r) => setTimeout(r, 150));
    }
    obs.disconnect();
    const afterRect = card.getBoundingClientRect();
    return { replaced, dy: Math.abs(afterRect.top - beforeRect.top), dh: Math.abs(afterRect.height - beforeRect.height) };
  });
  assert.equal(stability.replaced, 0, 'identical status polls must replace zero DOM nodes');
  assert.equal(stability.dy, 0, 'zero vertical shift');
  assert.equal(stability.dh, 0, 'zero height shift');
});
