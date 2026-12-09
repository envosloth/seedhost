// Screenshots of what a group world's address looks like (renderer only, TEST-ONLY bridge; not Electron or playit).
//   PLAYWRIGHT_BROWSERS_PATH=%LOCALAPPDATA%/ms-playwright node tools/group-address-screens.mjs --out <dir>
// 1. owner-own-address:     a v0.7.2 group world with no shared address yet: this PC's own address, explained.
// 2. member-shared-address: a member whose group world is hosted elsewhere sees the group's one address.
// 3. home-shared-address:   the same member's Home card shows the group's address too.
// 4. host-shared-unverified: the hosting PC while Minecraft has not answered through the address yet.
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const outIndex = process.argv.indexOf('--out');
const out = outIndex > 0 ? process.argv[outIndex + 1] : null;
if (!out || !path.isAbsolute(out)) { console.error('usage: --out <absolute folder>'); process.exit(2); }
await mkdir(out, { recursive: true });
const ME = 'a'.repeat(64), BOB = 'b'.repeat(64), RELAY = 'c'.repeat(64), ID = 'f'.repeat(32);
const SHARED = 'sigma-nation.tun.ply.gg', OWN = 'world-1.tun.ply.gg';
const progress = { version: 1, step: 'server', dismissed: true, completed: false, skipped: [], draft: { name: 'My server', loader: 'vanilla', gameVersion: '', memoryMiB: 2048 }, error: null };

function appState({ owner, running = false, record }) {
  const group = { fingerprint: RELAY, parkOnStop: false };
  const ownership = owner ? { state: running ? 'hosting' : 'owned', owner: ME } : { state: 'transferred', owner: BOB };
  const server = { id: ID, name: 'sigma nation', state: running ? 'running' : 'offline', serverDir: '/fixture/shared', storeDir: '/fixture/store', snapshotId: 's1',
    ownership, ownerName: owner ? 'This PC' : 'Bob', group, sharedGroupAddress: Boolean(record?.shared), processAlive: running,
    profile: { executable: '/fixture/java', args: ['-jar', 'server.jar', 'nogui'] }, mods: { server: [], client: [] } };
  return {
    version: 'test', deviceId: ME, server,
    servers: [
      { id: ID, name: 'sigma nation', active: true, state: server.state, ownerName: server.ownerName, configured: true, group, sharedGroupAddress: Boolean(record?.shared), ownership, publicJoinAddress: record, publicReservedAddress: null },
      { id: 'e'.repeat(32), name: 'Solo world', active: false, state: 'offline', ownerName: 'This PC', configured: true, group: null },
    ],
    peers: [{ name: 'Owner group', fingerprint: RELAY, host: '127.0.0.1', port: 1 }], logs: [], settings: {}, relay: { fingerprint: RELAY, name: 'Owner group', parkOnStop: false },
    onboarding: progress, gateway: { enabled: false, localPort: 25570, state: 'off', detail: '' }, publicAgent: true,
  };
}

const browser = await chromium.launch({ headless: true });
const shots = [];
async function shoot(name, { state, publicStatus, overview, open = 'server' }) {
  const page = await browser.newPage({ viewport: { width: 1240, height: 860 } });
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://**/*', (route) => route.abort());
  await page.addInitScript(({ state, publicStatus, overview }) => {
    window.seedhost = { call: async (method, payload) => {
      if (method === 'getState') return state;
      if (method === 'publicAddressStatus') return publicStatus;
      if (method === 'groupHostingOverview') return overview;
      if (method === 'groupHostStats') return { serverId: payload.id, ...(overview[0] ?? {}), hostingForMs: 600000, endpoint: overview[0] ? { address: 'sigma-nation.tun.ply.gg', verifiedAt: 1 } : null, stats: null, statsAgeMs: null };
      if (['listSnapshots', 'accountRequests', 'accountFriends', 'accountFriendRequests'].includes(method)) return [];
      return undefined;
    } };
  }, { state, publicStatus, overview });
  await page.goto('file://' + fileURLToPath(new URL('../apps/desktop/index.html', import.meta.url)));
  await page.waitForFunction(() => document.querySelector('#activity-message').textContent.startsWith('Ready'));
  if (open === 'server') {
    await page.locator(`#server-list .server-row[data-server-id="${ID}"]`).click();
    // The address card lives on the server's Tunnels (public address) section.
    if (!await page.locator('#public-card').isVisible()) await page.locator('#tunnels-tab').click();
    await page.locator('#public-card').scrollIntoViewIfNeeded();
    await page.waitForTimeout(600);
  } else await page.waitForTimeout(1200);
  const file = path.join(out, `${name}.png`);
  const text = open === 'server'
    ? { title: await page.locator('#public-title').textContent(), detail: await page.locator('#public-detail').textContent(), value: await page.locator('#public-value').textContent(), go: await page.locator('#public-go').isVisible() }
    : { row: await page.locator(`#server-list .server-row[data-server-id="${ID}"]`).innerText() };
  await page.screenshot({ path: file, fullPage: false });
  shots.push({ name, file, text, errors });
  await page.close();
}

const ownStatus = { state: 'reserved', address: OWN, reservedAddress: OWN, joinAddress: null, detail: '', approveUrl: null, readiness: 'reserved' };
const ownRecord = { address: OWN, reachability: 'unverified', source: 'playit', targetServerId: ID, numericAddress: null, nameReady: null };
await shoot('1-owner-own-address', { state: appState({ owner: true, record: ownRecord }), publicStatus: ownStatus, overview: [] });
const sharedRecord = { address: SHARED, reachability: 'verified', source: 'playit', targetServerId: ID, numericAddress: null, nameReady: null, shared: true, hosting: true };
const sharedStatus = { state: 'reachable', address: SHARED, reservedAddress: SHARED, joinAddress: SHARED, detail: '', approveUrl: null, readiness: 'verified', groupShared: true, hosting: true };
const bob = [{ serverId: ID, hosting: true, holder: BOB, holderName: 'Bob', holderIsThisPc: false, error: null }];
await shoot('2-member-shared-address', { state: appState({ owner: false, record: sharedRecord }), publicStatus: sharedStatus, overview: bob });
await shoot('3-home-shared-address', { state: appState({ owner: false, record: sharedRecord }), publicStatus: sharedStatus, overview: bob, open: 'home' });
await shoot('4-host-shared-unverified', { state: appState({ owner: true, running: true, record: { ...sharedRecord, reachability: 'unverified' } }),
  publicStatus: { ...sharedStatus, state: 'reserved', joinAddress: null, readiness: 'game-failure' }, overview: [] });
await browser.close();
console.log(JSON.stringify(shots, null, 2));
if (shots.some((shot) => shot.errors.length)) process.exit(1);
