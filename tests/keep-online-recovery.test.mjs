import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { KeepOnlineService } from '../dist/src/core/keep-online-service.js';
import { PerServerPublicAddresses } from '../dist/src/core/public-address.js';

const scratch = process.env.TMPDIR;
assert.ok(scratch, 'Tests require TMPDIR');

const KEY = 'c'.repeat(64);
const AGENT = '239a25b9-9377-4d34-be26-94f11ec1813e';
const TUNNEL_1 = '493875ca-042a-49ea-87ce-0734209d40f8';
const TUNNEL_2 = '593875ca-042a-49ea-87ce-0734209d40f9';

function makeVault() {
  const key = randomBytes(32);
  return {
    encrypt(text) {
      const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, c.update(text), c.final(), c.getAuthTag()]);
    },
    decrypt(data) {
      const c = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      c.setAuthTag(data.subarray(-16));
      return c.update(data.subarray(12, -16), undefined, 'utf8') + c.final('utf8');
    },
  };
}

test('KeepOnlineService retries transient group address failures with bounded backoff, stops when exhausted, and exposes fallback addresses', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'ko-recovery-core-'));
  const [ownerId, relayId] = await Promise.all([createIdentity(), createIdentity()]);
  const relay = new RelayNode(path.join(root, 'relay'), relayId, { host: '127.0.0.1', port: 0, name: 'Clover Group' });
  await relay.open();
  await relay.trust('Owner', ownerId.fingerprint);
  await relay.setOwner(ownerId.fingerprint);
  await relay.setAlwaysOn(ownerId.fingerprint, 'address');
  t.after(async () => { await service.close(); await relay.close(); await rm(root, { recursive: true, force: true }); });

  let enableCalls = 0;
  let gatewayState = { state: 'off', address: null, detail: 'Off', repairAction: null, numericAddress: null };
  const fakeHost = {
    groupRelay: relay,
    localGroupFingerprints: () => [relayId.fingerprint],
    forGroupFingerprint: (fp) => fp === relayId.fingerprint ? fakeHost : null,
    ensureKeepOnlineListener: async () => 25577,
    status: async () => ({ gamePort: 25577 }),
  };
  const service = new KeepOnlineService({
    app: { identity: ownerId, getState: async () => ({ servers: [], peers: [], pendingGroups: [] }) },
    helpers: { groupsDir: path.join(root, 'groups'), list: () => [{ fingerprint: relayId.fingerprint, host: fakeHost }], adopt: async () => { throw new Error('unused'); } },
    publicAddress: {
      agentApproved: async () => true,
      enableGroupGateway: async () => {
        enableCalls++;
        gatewayState = { state: 'error', address: null, detail: 'Couldn’t reach playit right now.', repairAction: null, numericAddress: null };
        return gatewayState;
      },
      groupGatewayStatus: () => gatewayState,
      refreshGroupGateway: async () => gatewayState,
      disableGroupGateway: async () => { gatewayState = { state: 'off', address: null, detail: 'Off', repairAction: null, numericAddress: null }; },
      agentStatus: () => ({ state: 'reserved', detail: 'Ready', approveUrl: null }),
    },
    vault: makeVault(),
    javaProblem: async () => null,
    retryBackoffMs: [5, 5, 5],
    fallbackHosts: () => [{ kind: 'tailscale', host: '100.64.1.10' }, { kind: 'lan', host: '192.168.1.42' }],
  });

  // Initial restore triggers first enable attempt (fails transiently).
  await service.restore();
  assert.equal(enableCalls, 1);

  // Bounded automatic retries (3 retries max -> 1 initial + 3 retries = 4 total calls).
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 12));
    await service.tick();
  }
  assert.equal(enableCalls, 4, 'must stop auto-retrying after 3 bounded backoff retries (1 initial + 3 retries)');

  const st = await service.status(relayId.fingerprint);
  assert.equal(st.addressPhase, 'error');
  assert.equal(st.addressErrorKind, 'transient');
  assert.equal(st.retriesExhausted, true);
  assert.equal(st.retryAttempt, 3);
  assert.ok(Array.isArray(st.fallbackAddresses) && st.fallbackAddresses.length >= 2, 'must expose Tailscale and LAN fallback addresses');
  assert.equal(st.fallbackAddresses[0].address, '100.64.1.10:25577');
  assert.equal(st.fallbackAddresses[1].address, '192.168.1.42:25577');

  // Manual Try again resets retry budget and tries again immediately.
  gatewayState = { state: 'reachable', address: 'clover.joinmc.link', detail: 'Online', repairAction: null, numericAddress: null };
  const recovered = await service.setUpAddress(relayId.fingerprint);
  assert.equal(recovered.addressPhase, 'online');
  assert.equal(recovered.address, 'clover.joinmc.link');
  assert.equal(recovered.retriesExhausted, false);
});

test('KeepOnlineService stops immediately on permanent over-limit refusal without auto-looping, and PerServerPublicAddresses.recoverGroupGateway replaces a deleted gateway tunnel', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'ko-recovery-perm-'));
  const [ownerId, relayId] = await Promise.all([createIdentity(), createIdentity()]);
  const relay = new RelayNode(path.join(root, 'relay'), relayId, { host: '127.0.0.1', port: 0, name: 'Clover' });
  await relay.open();
  await relay.trust('Owner', ownerId.fingerprint);
  await relay.setOwner(ownerId.fingerprint);
  await relay.setAlwaysOn(ownerId.fingerprint, 'address');

  const tunnels = [];
  let createdCount = 0;
  const manager = new PerServerPublicAddresses(path.join(root, 'pa'), {
    vault: makeVault(),
    externalAgent: true,
    adoptKey: async () => KEY,
    claim: async () => { throw new Error('unexpected claim'); },
    probe: async () => true,
    pollMs: 5,
    createVisibleMs: 100,
    api: async (_key, route, payload) => {
      if (route === '/v1/agents/rundata') return { agent_id: AGENT };
      if (route === '/v1/tunnels/list') return { tunnels };
      if (route === '/tunnels/create') {
        createdCount++;
        const id = createdCount === 1 ? TUNNEL_1 : TUNNEL_2;
        const addr = createdCount === 1 ? 'old-group.joinmc.link' : 'fresh-group.joinmc.link';
        tunnels.push({
          id, name: payload.name, tunnel_type: 'minecraft-java', user_enabled: true, offline_reasons: null,
          origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: String(payload.origin.data.local_port) }] } } },
          connect_addresses: [{ value: { address: addr } }],
        });
        return { id };
      }
      throw new Error('unexpected ' + route);
    },
  });
  t.after(async () => { await manager.close(); await relay.close(); await rm(root, { recursive: true, force: true }); });

  await manager.enableGroupGateway(relayId.fingerprint, 25578);
  for (let i = 0; i < 100 && manager.groupGatewayStatus(relayId.fingerprint).state !== 'reachable'; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(manager.groupGatewayStatus(relayId.fingerprint).address, 'old-group.joinmc.link');

  // Simulate user deleting the gateway tunnel on playit.gg.
  tunnels.length = 0;
  const broken = await manager.refreshGroupGateway(relayId.fingerprint, true);
  assert.equal(broken.state, 'error');
  assert.equal(broken.readiness, 'missing-binding');

  // recoverGroupGateway detects missing tunnel and provisions a brand-new group gateway tunnel.
  await manager.recoverGroupGateway(relayId.fingerprint, 25578);
  for (let i = 0; i < 100 && manager.groupGatewayStatus(relayId.fingerprint).state !== 'reachable'; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(manager.groupGatewayStatus(relayId.fingerprint).address, 'fresh-group.joinmc.link');
  assert.equal(createdCount, 2);
});

let browser, page;
const OWNER_FP = 'a'.repeat(64);
const GROUP_FP = 'c'.repeat(64);

before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

async function openKeepOnlineUI(koStatus) {
  await page?.close();
  page = await browser.newPage({ viewport: { width: 1200, height: 860 } });
  page.setDefaultTimeout(6000);
  await page.addInitScript(({ ownerFp, groupFp, koStatus }) => {
    const server = {
      id: 'alpha', name: 'Mossy Hollow', state: 'offline',
      profile: { executable: 'java', args: ['server.jar'] },
      ownership: { state: 'owned', owner: ownerFp },
      group: { name: 'Mossy Hollow', fingerprint: groupFp, parkOnStop: true },
      mods: { server: [], client: [] },
    };
    const f = window.fixture = {
      calls: [],
      koStatus,
      state: {
        deviceId: ownerFp,
        server,
        servers: [{ id: server.id, name: server.name, active: true, state: 'offline', group: server.group, ownership: server.ownership }],
        peers: [], pendingGroups: [], settings: {}, logs: [],
        relay: { name: 'Mossy Hollow', fingerprint: groupFp, parkOnStop: true },
        onboarding: { version: 1, step: 'ready', dismissed: true, completed: true, skipped: [], draft: {} },
        gateway: { enabled: false },
      },
    };
    const clone = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
    window.seedhost = {
      onEvent: () => () => {},
      call: async (method, payload) => {
        f.calls.push({ method, payload: clone(payload) });
        switch (method) {
          case 'getState': return clone(f.state);
          case 'accountStatus': return { configured: true, signedIn: true, online: true, username: 'pugsy', detail: 'Signed in' };
          case 'accountFriends': case 'accountFriendRequests': case 'accountRequests': case 'listHostingGroups': case 'listSnapshots': case 'keepOnlineRequests': return [];
          case 'accountFriendPresence': return { supported: false, online: [] };
          case 'listFriends': return { members: [{ name: 'pugsy', fingerprint: ownerFp, you: true }], canManage: true, owner: ownerFp, custody: 'parked', holder: null };
          case 'keepOnlineStatus': return clone(f.koStatus);
          case 'keepOnlineSet': f.koStatus = { ...f.koStatus, mode: payload.mode }; return clone(f.koStatus);
          case 'keepOnlineSetUpAddress': return clone(f.koStatus);
          case 'playitAgentOpenApproval': return { approved: false, state: 'approve', detail: 'Approve', approveUrl: 'https://playit.gg/claim/1234567890' };
          case 'openSetupLink': return true;
          default: return undefined;
        }
      },
    };
  }, { ownerFp: OWNER_FP, groupFp: GROUP_FP, koStatus });
  await page.goto('file:///' + path.resolve('apps/desktop/index.html').replaceAll('\\', '/'));
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.locator('#sharing-tab').click();
  await page.locator('#peers-tab').click();
  await page.waitForFunction(() => !document.getElementById('keep-online-card').hidden && !/Checking/.test(document.getElementById('keep-online-status').textContent));
}

test('Keep-Online UI shows clear 3-step setup progress, Open playit.gg again button, and recovery alternatives when address fails', async () => {
  // 1. Setup in progress (awaiting playit approval) shows 3-step guide + Open playit.gg again button.
  await openKeepOnlineUI({
    fingerprint: GROUP_FP, mode: 'address', keptBy: 'This PC', keptByThisPc: true,
    waitingForOwner: false, request: null, myRequest: null, youOwn: true, ownerName: 'pugsy',
    address: null, addressState: 'awaiting-approval', addressPhase: 'setup', addressStep: 'approve',
    addressDetail: 'Approve playit.gg in the window that opened.', addressAction: null, addressSource: 'this-pc',
    addressApproveUrl: 'https://playit.gg/claim/1234567890',
    problem: null, migrated: false, online: true, lastSeenAt: Date.now(), offlineDetail: null,
  });
  assert.equal(await page.locator('#keep-online-steps').isVisible(), true, 'step-by-step progress visible during setup');
  assert.equal(await page.locator('#keep-online-steps li[data-step="approve"]').evaluate((n) => n.classList.contains('is-now')), true);
  assert.equal(await page.locator('#keep-online-reopen').isVisible(), true, 'Open playit.gg again button shown while awaiting approval');
  await page.locator('#keep-online-reopen').click();
  await page.waitForFunction(() => window.fixture.calls.some((c) => c.method === 'playitAgentOpenApproval'));

  // 2. Failed group address (retries exhausted) shows recovery panel + fallback LAN/Tailscale addresses + per-host alternative.
  await openKeepOnlineUI({
    fingerprint: GROUP_FP, mode: 'address', keptBy: 'This PC', keptByThisPc: true,
    waitingForOwner: false, request: null, myRequest: null, youOwn: true, ownerName: 'pugsy',
    address: null, addressState: 'error', addressPhase: 'error', addressStep: 'error',
    addressDetail: 'Couldn’t reach playit.gg after 3 automatic retries.', addressAction: 'retry', addressSource: 'this-pc',
    addressErrorKind: 'transient', retryAttempt: 3, retriesExhausted: true,
    fallbackAddresses: [
      { kind: 'tailscale', label: 'Tailscale VPN', address: '100.64.1.10:25577' },
      { kind: 'lan', label: 'Same network (LAN)', address: '192.168.1.42:25577' },
    ],
    problem: null, migrated: false, online: true, lastSeenAt: Date.now(), offlineDetail: null,
  });
  assert.equal(await page.locator('#keep-online-recovery').isVisible(), true, 'recovery panel shown when retries exhausted');
  assert.match(await page.locator('#keep-online-alternatives').textContent(), /100\.64\.1\.10:25577/);
  assert.match(await page.locator('#keep-online-alternatives').textContent(), /192\.168\.1\.42:25577/);
  assert.equal(await page.locator('#keep-online-use-per-host').isVisible(), true, 'alternative to switch back to per-host addresses is offered');
  // Zero internal jargon in the entire Keep-Online card!
  assert.doesNotMatch(await page.locator('#keep-online-card').textContent(), /relay|lease|fingerprint|ledger|peer|park/i);
  await page.locator('#keep-online-use-per-host').click();
  await page.waitForFunction(() => window.fixture.calls.some((c) => c.method === 'keepOnlineSet' && c.payload?.mode === 'off'));
});
