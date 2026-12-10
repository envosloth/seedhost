// Redesign visual baseline: screenshots of every screen and major state of the CURRENT renderer, for the
// before/after comparison the redesign needs. Real renderer (index.html + every renderer script) in a real Electron
// window, driven through the TEST-ONLY bridge tools/dashboard-fixture-preload.cjs: no backend, network, playit or
// Minecraft. Nothing is asserted except that each state could be reached; a person looks at the pictures.
// Usage: node tools/redesign-baseline.mjs --profile-root=<absolute disposable dir> --out=<absolute dir>
//        [--only=<substring>[,<substring>…]] [--sizes=1000x700,1440x900] [--themes=dark,light] [--inventory]
//        [--reduced-motion]  (emulates the OS preference; file names get a "-reduced" suffix)
//        [--scale=1.5]  (Windows display scaling: Chromium's device scale factor; file names get a "-x1.5" suffix)
// --inventory also writes <out>/inventory.json: every element id in the live DOM with its screen and label.
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, context, openTab } from './desktop-feature-qa-check.mjs';

const PIN = 'c'.repeat(64), BOB = 'e'.repeat(64), OWNER = 'd'.repeat(64), HOUR = 3600_000;

// ------------------------------------------------------------------ fixture states
const solo = f => { f.state.server.bedrock = { supported: true, enabled: false }; return f; };
const running = (f, state = 'running') => {
  solo(f);
  f.state.server.state = state; f.state.server.processAlive = state !== 'offline'; f.state.servers[0].state = state;
  const d = f.dashboard.alpha; d.state = state;
  if (state === 'running') {
    d.performance = { pid: 4242, cpuPercent: 37.5, memoryMiB: 2860, uptimeSeconds: 5400, sampledAt: Date.now(), error: null };
    d.players = { online: 3, max: 20, sample: [{ name: 'pugsy', id: '1' }, { name: 'envo_sloth', id: '2' }, { name: 'dave_digs', id: '3' }], error: null };
    d.tickHealth = { status: 'healthy', tps: 19.8, mspt: 22.4, lastSampledAt: Date.now(), overloadCount: 0, lastOverloadMs: null, source: 'log' };
  }
  d.logs = [
    '[12:00:01] [Server thread/INFO]: Starting minecraft server version 1.21.1',
    '[12:00:02] [Server thread/INFO]: Loading properties',
    '[12:00:04] [Server thread/INFO]: Preparing level "world"',
    '[12:00:09] [Server thread/INFO]: Done (7.912s)! For help, type "help"',
    '[12:03:15] [Server thread/INFO]: pugsy joined the game',
    '[12:04:40] [Server thread/WARN]: Can\'t keep up! Is the server overloaded? Running 2050ms or 41 ticks behind',
    '[12:05:02] [Server thread/INFO]: <pugsy> anyone up for the nether?',
  ];
  f.state.logs = d.logs;
  return f;
};
const crashed = f => {
  running(f, 'failed'); f.state.server.processAlive = false; // a crashed server's process has exited
  f.dashboard.alpha.lastCrash = { at: Date.now() - 120_000, category: 'mod-conflict', headline: 'A mod failed to load', suggestion: 'Remove or update the suspected mod, then start again.', suspectedMods: ['sodium-extra-0.5.jar'], filename: 'crash-2026-12-10_12.05.02-server.txt' };
  f.dashboard.alpha.crashAutoRestart = { paused: true, recentAttempts: 3, maxAttempts: 3, pendingAt: null, enabled: true };
  f.crashReports = { alpha: [{ filename: 'crash-2026-12-10_12.05.02-server.txt', at: Date.now() - 120_000, bytes: 4096 }] };
  return f;
};
const groupWorld = (f, { role = 'member', hosting = null } = {}) => {
  f.state.relay = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true };
  f.state.server.group = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true, endpoint: { host: '192.168.1.5', port: 8443 } };
  f.state.servers[0].group = { fingerprint: PIN, parkOnStop: true };
  f.state.servers[0].publicJoinAddress = null;
  f.state.server.bedrock = { supported: true, enabled: false };
  f.responses = { ...(f.responses ?? {}), groupRecoveryStatus: { value: { serverId: 'alpha', groupFingerprint: PIN, admission: null, remote: null } } };
  if (role === 'owner') f.friends = { members: [{ name: 'You', fingerprint: f.state.deviceId, you: true }, { name: 'Bob', fingerprint: BOB }], canManage: true, owner: f.state.deviceId, custody: 'parked', holder: null };
  else {
    f.state.server.ownership = { state: 'transferred', owner: PIN };
    f.friends = { members: [{ name: 'You', fingerprint: f.state.deviceId, you: true }, { name: 'Bob', fingerprint: BOB }], canManage: false, owner: OWNER, custody: 'parked', holder: null };
  }
  f.relayStatus = { owner: PIN, state: 'owned', generation: 4, snapshotId: 'alpha-backup', pendingTarget: null, ownerName: null, pendingName: null, hosting: null, pendingStart: false, holderEndpoint: null, stuckHosting: null };
  if (hosting === 'bob') {
    f.relayStatus = { ...f.relayStatus, owner: BOB, state: 'transferred', ownerName: 'Bob', hosting: true };
    f.friends = { ...f.friends, custody: 'held', holder: 'Bob' };
    f.responses.groupHostingOverview = { value: [{ serverId: 'alpha', hosting: true, holder: BOB, holderName: 'Bob', holderIsThisPc: false }] };
    f.responses.groupHostStats = { value: { serverId: 'alpha', hosting: true, holderName: 'Bob', holderIsThisPc: false, hostingForMs: 65 * 60_000, endpoint: { address: 'friends-smp.joinmc.link' }, statsAgeMs: 1000,
      stats: { cpuPercent: 23.4, memoryUsedMiB: 9011, memoryTotalMiB: 16_000, serverMemoryMiB: 3020, playersOnline: 3, playersMax: 20, uptimeSeconds: 3700 } } };
  } else f.responses.groupHostingOverview = { value: [{ serverId: 'alpha', hosting: false, holder: null, holderName: null, holderIsThisPc: false }] };
  return f;
};
const account = f => {
  f.accountStatus = { configured: true, signedIn: true, online: true, username: 'pugsy', detail: 'Signed in · accounts.seedhost.example' };
  f.accountFriends = [{ username: 'envo_sloth', since: 1720000000000 }, { username: 'bob_builder', since: 1720000000000 }];
  f.accountFriendRequests = [{ id: '11111111-2222-4333-8444-555555555555', from: 'dave_digs', expiresAt: Date.now() + 100 * HOUR }];
  f.accountRequests = [{ id: '66666666-7777-4888-9999-000000000000', from: 'envo_sloth', group: 'envo_sloth’s group', sentAt: Date.now() - HOUR, expiresAt: Date.now() + 23 * HOUR, controlEndpoint: { host: '100.64.0.7', port: 47625, privateRoute: true } }];
  f.accountProfiles = { pugsy: { username: 'pugsy', color: 'ocean', bio: 'Redstone tinkerer · hosting Fridays', photo: null }, envo_sloth: { username: 'envo_sloth', color: 'teal', bio: 'Builds castles', photo: null } };
  f.presence = { supported: true, online: ['envo_sloth'] };
  return f;
};
const ownerGroups = f => {
  account(f); groupWorld(f, { role: 'owner' });
  f.groups = [{ fingerprint: PIN, name: 'Friends SMP', serverId: 'alpha', serverName: 'Mossy Hollow', pending: false, localAuthority: true, owner: true },
    { fingerprint: OWNER, name: 'envo_sloth’s group', serverId: null, serverName: null, pending: true, localAuthority: false }];
  f.responses.getHostingControlRoute = { value: { fingerprint: PIN, listener: { host: '127.0.0.1', port: 47627 }, advertised: { host: '127.0.0.1', port: 47627 }, reachability: 'unverified' } };
  return f;
};
const empty = f => { f.state.servers = []; f.state.server = null; f.serverMap = {}; f.state.onboarding = { ...f.state.onboarding, step: 'server', dismissed: true }; return f; };
const update = f => { f.updateState = { checkedAt: new Date().toISOString(), upToDate: false, latest: { version: '0.9.0-alpha', tag: 'v0.9.0-alpha', notes: 'Friends tab redesign, faster performance tab and safer mod installs.', publishedAt: new Date().toISOString() } }; return f; };
// The public card re-reads its status only when the world or its port changes, so each address state moves the port.
const publicLive = f => { running(f); f.state.server.playerPort = 25570; f.publicStatus = { state: 'reachable', address: 'mossy-hollow.joinmc.link', reservedAddress: 'mossy-hollow.joinmc.link', joinAddress: 'mossy-hollow.joinmc.link', detail: '', approveUrl: null, readiness: 'verified' }; return f; };
const publicApprove = f => { solo(f); f.state.server.playerPort = 25571; f.publicStatus = { state: 'approve', address: null, detail: 'Waiting for approval', approveUrl: 'https://playit.gg/claim/0123456789' }; return f; };
const mods = f => {
  solo(f);
  f.state.server.mods = { server: [{ name: 'lithium-fabric-0.13.0.jar', size: 712_000 }, { name: 'fabric-api-0.102.0.jar', size: 2_100_000 }], client: [{ name: 'sodium-fabric-0.6.0.jar', size: 1_200_000 }] };
  f.serverMap.alpha.mods = f.state.server.mods;
  return f;
};

// ------------------------------------------------------------------ Always-on 2/2 (keep this group online)
const MINI = 'a'.repeat(64);
const keepStatus = (extra = {}) => ({ fingerprint: PIN, mode: 'off', keptBy: null, keptByThisPc: false, waitingForOwner: false, request: null, youOwn: true, address: null, addressState: null, addressDetail: null, problem: null, migrated: false, ...extra });
/** A group world with the keep-online status the PC would report (`status`), or an error reading it. */
const keepOnline = (role, status, { hosting = null, error = null, hold = null } = {}) => f => {
  account(f); if (role === 'owner') ownerGroups(f); else groupWorld(f, { role: 'member', hosting });
  f.responses = { ...f.responses, keepOnlineStatus: error ? { error } : { value: status },
    keepOnlineSet: { value: status }, keepOnlineApprove: { value: { ...status, request: null } } };
  if (hold) f.holdCalls = [hold];
  return f;
};
const sharingGroup = async q => { await openServer(q); await tab(q, 'peers-tab'); await settle(q, 700); await q.page.locator('#keep-online-card').scrollIntoViewIfNeeded().catch(() => {}); await settle(q, 300); };
/** Flip the switch to the chosen mode while the reply is held, so the "turning on" moment is on record. */
const turnOn = mode => async q => {
  await sharingGroup(q);
  const radio = q.page.locator(`#keep-online-mode-${mode}`);
  if (await radio.count()) { await radio.check({ force: true }).catch(() => {}); if (await q.page.locator('#keep-online-switch').count()) await q.page.locator('#keep-online-switch').click({ force: true }); }
  else await q.page.locator('#keep-online-mode').selectOption(mode).catch(() => {});
  await settle(q, 500);
};
const HERE = { keptBy: 'Your PC', keptByThisPc: true, address: 'friends-smp.joinmc.link', addressState: 'reachable', addressDetail: 'Online' };
export const KEEP_ONLINE_STATES = [
  { name: 'ao-switch-off', mutate: keepOnline('owner', keepStatus()), go: sharingGroup, scroll: true },
  { name: 'ao-turning-on-address', mutate: keepOnline('owner', keepStatus(), { hold: 'keepOnlineSet' }), go: turnOn('address') },
  { name: 'ao-turning-on-server', mutate: keepOnline('owner', keepStatus(), { hold: 'keepOnlineSet' }), go: turnOn('server') },
  { name: 'ao-on-online-address', mutate: keepOnline('owner', keepStatus({ mode: 'address', ...HERE })), go: sharingGroup },
  { name: 'ao-on-online-server', mutate: keepOnline('owner', keepStatus({ mode: 'server', ...HERE })), go: sharingGroup },
  { name: 'ao-on-offline', mutate: keepOnline('owner', keepStatus({ mode: 'address', ...HERE, address: null, addressState: 'error', addressDetail: 'playit says this agent is over your account’s agent limit.' })), go: sharingGroup },
  { name: 'ao-friend-address', mutate: keepOnline('member', keepStatus({ mode: 'address', keptBy: 'Mini PC', youOwn: false }), { hosting: 'bob' }), go: sharingGroup },
  { name: 'ao-friend-server', mutate: keepOnline('member', keepStatus({ mode: 'server', keptBy: 'Mini PC', youOwn: false })), go: sharingGroup },
  // Address + server once the always-on PC actually runs the world: "Hosting now" names it (review round 1).
  { name: 'ao-friend-server-running', mutate: f => { keepOnline('member', keepStatus({ mode: 'server', keptBy: 'Mini PC', youOwn: false }), { hosting: 'bob' })(f);
    f.relayStatus = { ...f.relayStatus, owner: MINI, ownerName: 'Mini PC' }; f.friends = { ...f.friends, holder: 'Mini PC' };
    f.responses.groupHostingOverview = { value: [{ serverId: 'alpha', hosting: true, holder: MINI, holderName: 'Mini PC', holderIsThisPc: false }] };
    f.responses.groupHostStats = { value: { ...f.responses.groupHostStats.value, holderName: 'Mini PC' } }; return f; }, go: sharingGroup },
  { name: 'ao-friend-offline', mutate: keepOnline('member', null, { error: 'The PC that keeps this group online did not answer.' }), go: sharingGroup },
  { name: 'ao-friend-waiting', mutate: keepOnline('member', keepStatus({ mode: 'address', keptBy: 'Mini PC', youOwn: false, waitingForOwner: true })), go: sharingGroup },
  { name: 'ao-owner-request', mutate: keepOnline('owner', keepStatus({ request: { device: MINI, deviceName: 'Mini PC', mode: 'server', approved: false } })), go: sharingGroup },
  { name: 'ao-migrated', mutate: keepOnline('owner', keepStatus({ mode: 'address', ...HERE, migrated: true })), go: sharingGroup },
  // Where the old always-on screens were: Overview of a group world, App settings → Network, Sharing → Addresses.
  { name: 'ao-old-overview-group', mutate: keepOnline('member', keepStatus({ mode: 'address', keptBy: 'Mini PC', youOwn: false })), go: q => openServer(q), scroll: true },
  { name: 'ao-old-settings-network', mutate: f => { solo(f); f.state.relay = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true }; }, go: async q => { await tab(q, 'settings-tab'); if (await q.page.locator('#settings-cat-network').count()) await tab(q, 'settings-cat-network'); }, scroll: true },
  { name: 'ao-old-addresses-group', mutate: keepOnline('owner', keepStatus({ mode: 'address', ...HERE })), go: async q => { await openServer(q); await tab(q, 'tunnels-tab'); await settle(q, 600); }, scroll: true },
];

// ------------------------------------------------------------------ navigation helpers
const settle = (qa, ms = 300) => qa.page.waitForTimeout(ms);
const tab = async (qa, id) => { await openTab(qa.page, id); await settle(qa, 400); };
const openServer = async qa => { await qa.open('alpha'); };

// ------------------------------------------------------------------ redesign 5/7 (social)
const friendsPage = async q => { await tab(q, 'friends-tab'); await settle(q, 900); };
const groupPage = async q => { await openServer(q); await tab(q, 'peers-tab'); await settle(q, 700); };
/** Signed in, nobody waiting and no groups: the empty Friends page with its explanation of hosting groups. */
const quietAccount = f => { account(f); f.accountFriendRequests = []; f.accountRequests = []; return f; };
const acceptFailure = f => { ownerGroups(f); f.responses.accountAccept = { value: { joined: false, failure: { message: 'The owner’s PC did not answer. Ask envo_sloth to open Seed Hosting, then press Accept again.', details: 'Group: envo_sloth’s group\nFrom: envo_sloth\nStep: connecting to the owner’s PC' } } }; return f; };
const versionWarning = f => { ownerGroups(f); f.responses.accountSend = { value: { sent: true, username: 'bob_builder', group: PIN, versionWarning: '@bob_builder has Seed Hosting 0.7.3, which can’t host this group yet. Ask them to update.' } }; return f; };
export const SOCIAL_STATES = [
  { name: 'social-friends-empty', mutate: quietAccount, go: friendsPage, scroll: true },
  { name: 'social-friends-new-group-menu', mutate: quietAccount, go: async q => { await friendsPage(q); await q.page.locator('#friends-new-group').click(); await settle(q, 300); } },
  { name: 'social-friends-accept-failed', mutate: acceptFailure, go: async q => { await friendsPage(q); await q.page.locator('#hosting-request-list [data-account-accept]').click(); await settle(q, 900); } },
  { name: 'social-friends-row-menu', mutate: ownerGroups, go: async q => { await friendsPage(q); await q.page.locator('#account-friends-list [data-friend-username="bob_builder"] .card-menu > summary').click(); await settle(q, 300); await q.page.locator('#account-friends-list [data-friend-username="bob_builder"]').scrollIntoViewIfNeeded(); } },
  { name: 'social-friends-leave-confirm', mutate: f => { ownerGroups(f); f.groups[1] = { ...f.groups[1], pending: false, serverId: 'bravo', serverName: 'Sky Islands' }; }, go: async q => { await friendsPage(q); await q.page.locator(`[data-hosting-group="${OWNER}"] .card-menu > summary`).click(); await settle(q, 200); await q.page.locator(`[data-hosting-group="${OWNER}"] [data-group-leave]`).click(); await settle(q, 400); } },
  { name: 'social-toast-request', mutate: quietAccount, go: async q => { await settle(q, 1200); await q.page.evaluate(() => { window.dashboardFixture.set({ accountFriendRequests: [{ id: '11111111-2222-4333-8444-555555555555', from: 'dave_digs', expiresAt: Date.now() + 3600000 }] }); window.dispatchEvent(new Event('seedhost-account-changed')); }); await settle(q, 900); } },
  { name: 'social-group-create', mutate: quietAccount, go: groupPage, scroll: true },
  { name: 'social-group-signed-out', go: groupPage },
  { name: 'social-group-owner', mutate: ownerGroups, go: groupPage, scroll: true },
  { name: 'social-group-invite-warning', mutate: versionWarning, go: async q => { await groupPage(q); await q.page.locator('#hosting-friend-list [data-host-invite="bob_builder"]').click(); await settle(q, 700); await q.page.locator('#hosting-friend-feedback').scrollIntoViewIfNeeded(); } },
  { name: 'social-group-disband-confirm', mutate: ownerGroups, go: async q => { await groupPage(q); await q.page.locator('#disband-group').scrollIntoViewIfNeeded(); await q.page.locator('#disband-group').click(); await settle(q, 400); } },
  { name: 'social-group-settings-sheet', mutate: ownerGroups, go: async q => { await groupPage(q); await q.page.locator('#group-settings-open').click(); await settle(q, 700); }, scroll: true },
  { name: 'social-profile-sheet', mutate: account, go: async q => { await settle(q, 600); await q.page.locator('#profile-open').click(); await settle(q, 700); } },
  { name: 'social-profile-account', mutate: account, go: async q => { await settle(q, 600); await q.page.locator('#profile-open').click(); await settle(q, 500); await q.page.locator('#profile-nav [data-profile-jump="account"]').click(); await settle(q, 700); } },
  { name: 'social-profile-signed-out', mutate: f => { f.accountStatus = { configured: true, signedIn: false, online: true, username: null, detail: 'Not signed in' }; }, go: async q => { await settle(q, 900); await q.page.evaluate(() => document.getElementById('account-dialog').close()); await q.page.locator('#profile-open').click(); await settle(q, 600); } },
  { name: 'social-notifications', mutate: account, go: async q => { await settle(q, 900); await q.page.locator('#notifications-open').click(); await settle(q, 500); } },
];
// ------------------------------------------------------------------ redesign 6/7 (setup, addresses, app settings, system states)
const OVER_LIMIT = 'playit turned off this PC’s new playit agent because your playit.gg account has more agents than its plan allows. Delete old agents you no longer use at playit.gg/account/agents, then turn the public address on again. Your approval is kept, so you won’t need to approve again.';
/** The world's own address card on Sharing → Addresses, with the public-address reply `status` (port moved so it re-reads). */
const addr = (status, { run = false, port = 25580 } = {}) => f => { if (run) running(f); else solo(f); f.state.server.playerPort = port; f.publicStatus = status; return f; };
const addresses = async q => { await openServer(q); await tab(q, 'tunnels-tab'); await settle(q, 700); };
const agent = playitAgent => f => { solo(f); f.playitAgent = playitAgent; return f; };
const toasts = async q => { await settle(q, 600); await q.page.evaluate(() => { window.seedToast('Copied the join address', 'success'); window.seedToast('Couldn’t save the backup: the disk is full.', 'error'); window.seedToast('Removed 1 mod from Mossy Hollow', 'info', 8000, false, { label: 'Undo', title: 'Put the mod back', run: () => {} }); }); await settle(q, 500); };
export const SYSTEM_STATES = [
  { name: 'c6-addr-off', mutate: addr({ state: 'off', address: null, detail: 'needs-always-on' }), go: addresses, scroll: true },
  { name: 'c6-addr-preparing', mutate: addr({ state: 'downloading', address: null, detail: 'Downloading playit', approveUrl: null }, { port: 25581 }), go: addresses },
  { name: 'c6-addr-approve', mutate: addr({ state: 'approve', address: null, detail: 'Waiting for approval', approveUrl: 'https://playit.gg/claim/0123456789' }, { port: 25582 }), go: addresses },
  { name: 'c6-addr-stopped', mutate: addr({ state: 'reachable', address: 'mossy-hollow.joinmc.link', reservedAddress: 'mossy-hollow.joinmc.link', joinAddress: null, detail: '' }, { port: 25583 }), go: addresses, scroll: true },
  { name: 'c6-addr-checking', mutate: addr({ state: 'reachable', address: 'mossy-hollow.joinmc.link', reservedAddress: 'mossy-hollow.joinmc.link', joinAddress: null, detail: '', readiness: 'dns-failure', numericAddress: '147.185.221.20:41234', nameReady: false }, { run: true, port: 25584 }), go: addresses, scroll: true },
  { name: 'c6-addr-live', mutate: addr({ state: 'reachable', address: 'mossy-hollow.joinmc.link', reservedAddress: 'mossy-hollow.joinmc.link', joinAddress: 'mossy-hollow.joinmc.link', detail: '', readiness: 'verified' }, { run: true, port: 25585 }), go: addresses, scroll: true },
  { name: 'c6-addr-over-limit', mutate: addr({ state: 'error', address: null, detail: OVER_LIMIT, approveUrl: null }, { port: 25586 }), go: addresses, scroll: true },
  { name: 'c6-addr-agent-deleted', mutate: addr({ state: 'error', address: null, detail: 'playit no longer accepts this PC’s agent (AgentNotFound): it was deleted or replaced on playit.gg. Approve a new agent. No existing tunnel was changed.', approveUrl: null, repairAction: 'approve-new-agent' }, { port: 25587 }), go: addresses },
  { name: 'c6-addr-port-error', mutate: addr({ state: 'error', address: null, detail: 'Minecraft port 25565 is already used by another world on this PC.', approveUrl: null }, { port: 25588 }), go: addresses },
  { name: 'c6-addr-bedrock', mutate: f => { addr({ state: 'reachable', address: 'mossy-hollow.joinmc.link', reservedAddress: 'mossy-hollow.joinmc.link', joinAddress: 'mossy-hollow.joinmc.link', detail: '', readiness: 'verified' }, { run: true, port: 25589 })(f); f.state.server.bedrock = { supported: true, enabled: true, public: { address: 'mossy-bedrock.joinmc.link', port: 19132 } }; }, go: addresses, scroll: true },
  { name: 'c6-setup-address-off', mutate: agent({ approved: false, state: 'off', detail: '', approveUrl: null }), go: q => setup(q, 'address'), scroll: true },
  { name: 'c6-setup-address-preparing', mutate: agent({ approved: false, state: 'downloading', detail: '', approveUrl: null }), go: q => setup(q, 'address'), scroll: true },
  { name: 'c6-setup-address-approve', mutate: agent({ approved: false, state: 'approve', detail: 'Waiting for approval', approveUrl: 'https://playit.gg/claim/0123456789' }), go: q => setup(q, 'address'), scroll: true },
  { name: 'c6-setup-address-error', mutate: agent({ approved: false, state: 'error', detail: OVER_LIMIT, approveUrl: null }), go: q => setup(q, 'address'), scroll: true },
  { name: 'c6-setup-address-ready', mutate: f => { agent({ approved: true, state: 'ready', detail: '', approveUrl: null })(f); f.state.publicAgent = true; }, go: q => setup(q, 'address'), scroll: true },
  { name: 'c6-setup-memory-no-java', mutate: f => { solo(f); f.responses = { ...(f.responses ?? {}), discoverJava: { value: [] } }; }, go: q => setup(q, 'runtime'), scroll: true },
  { name: 'c6-settings-appearance', go: q => tab(q, 'settings-tab'), scroll: true },
  { name: 'c6-settings-app', mutate: f => { f.updateState = { checkedAt: new Date().toISOString(), upToDate: true, latest: null }; }, go: async q => { await tab(q, 'settings-tab'); await tab(q, 'settings-cat-app'); }, scroll: true },
  { name: 'c6-settings-advanced', mutate: solo, go: async q => { await tab(q, 'settings-tab'); if (await q.page.locator('#settings-cat-advanced').count()) await tab(q, 'settings-cat-advanced'); else await q.page.locator('#advanced-peers').scrollIntoViewIfNeeded(); }, scroll: true },
  { name: 'c6-update-available', mutate: f => { solo(f); update(f); }, go: async q => { await tab(q, 'settings-tab'); await tab(q, 'settings-cat-app'); await q.page.locator('#update-check').click().catch(() => {}); await settle(q, 900); }, scroll: true },
  { name: 'c6-update-downloading', mutate: f => { solo(f); update(f); f.updateState.downloading = { received: 23 * 1048576, total: 61 * 1048576 }; }, go: async q => { await tab(q, 'settings-tab'); await tab(q, 'settings-cat-app'); await q.page.locator('#update-check').click().catch(() => {}); await settle(q, 900); } },
  { name: 'c6-update-ready', mutate: f => { solo(f); update(f); f.updateState.staged = { version: '0.9.0-alpha', tag: 'v0.9.0-alpha' }; }, go: async q => { await settle(q, 400); await q.page.evaluate(() => window.dispatchEvent(new Event('focus'))); await tab(q, 'settings-tab'); await tab(q, 'settings-cat-app'); await settle(q, 900); await tab(q, 'home-tab'); await settle(q, 500); } },
  { name: 'c6-update-failed', mutate: f => { solo(f); f.updateState = { checkedAt: new Date().toISOString(), upToDate: false, latest: null, error: 'Couldn’t reach GitHub to check for updates. Check your internet connection and try again.' }; }, go: async q => { await tab(q, 'settings-tab'); await tab(q, 'settings-cat-app'); await q.page.locator('#update-check').click().catch(() => {}); await settle(q, 900); } },
  { name: 'c6-toasts', mutate: solo, go: toasts },
  { name: 'c6-error-banner', mutate: f => { solo(f); f.fail = 'selectServer'; }, go: async q => { await q.page.locator('#server-list [data-action="open"][data-id="bravo"]').first().click().catch(() => {}); await settle(q, 700); } },
  { name: 'c6-splash', go: async qa => { await qa.page.evaluate(() => { document.body.classList.add('is-splashing'); const s = document.getElementById('splash'); s.classList.remove('is-leaving'); s.hidden = false; }); await settle(qa, 900); } },
  { name: 'c6-backups-empty', mutate: f => { solo(f); f.responses = { ...(f.responses ?? {}), listSnapshots: { value: [] } }; }, go: async q => { await openServer(q); await tab(q, 'backups-tab'); await q.page.locator('#refresh-snapshots').click(); await settle(q, 700); }, scroll: true }, // the list loaded before the canned reply: re-read it
  { name: 'c6-players-empty', mutate: f => running(f), go: async q => { await q.page.evaluate(() => { const f = window.dashboardFixture.read(); f.dashboard.alpha.players = { online: 0, max: 20, sample: [], error: null }; window.dashboardFixture.set({ dashboard: f.dashboard }); }); await openServer(q); await tab(q, 'players-tab'); await settle(q, 700); }, scroll: true },
];
const setup = async (qa, step) => {
  await qa.page.locator('#nav-setup').click(); await settle(qa, 400);
  if (step) { await qa.page.locator(`[data-setup-step="${step}"]`).click(); await settle(qa, 400); }
};

/** Fixture helpers shared with tools/redesign-walkthrough.mjs. */
export { solo, running, empty, account, quietAccount, ownerGroups, groupWorld };

/** Each state: a name, the fixture change, how to get there, and whether its page scrolls (captured in parts). */
export const STATES = [
  { name: 'shell-splash', go: async qa => { await qa.page.evaluate(() => { document.body.classList.add('is-splashing'); const s = document.getElementById('splash'); s.classList.remove('is-leaving'); s.hidden = false; }); await settle(qa, 900); } },
  { name: 'home-library', mutate: solo, scroll: true },
  { name: 'home-empty-first-run', mutate: empty, scroll: true },
  { name: 'home-server-running', mutate: f => running(f), scroll: true },
  { name: 'home-update-banner', mutate: f => { solo(f); update(f); }, go: async q => { await tab(q, 'settings-tab'); await tab(q, 'settings-cat-app'); await q.page.locator('#update-check').click(); await settle(q, 700); await tab(q, 'home-tab'); await settle(q, 400); } },
  { name: 'home-error-banner', mutate: f => { solo(f); f.fail = 'selectServer'; }, go: async qa => { await qa.page.locator('#server-list [data-action="open"][data-id="bravo"]').first().click().catch(() => {}); await settle(qa, 700); } },
  { name: 'home-group-hosted-elsewhere', mutate: f => groupWorld(f, { role: 'member', hosting: 'bob' }), go: async qa => settle(qa, 1200) },
  { name: 'friends-signed-out', go: q => tab(q, 'friends-tab'), scroll: true },
  { name: 'friends-signed-in', mutate: ownerGroups, go: async qa => { await tab(qa, 'friends-tab'); await settle(qa, 800); }, scroll: true },
  { name: 'settings-appearance', go: q => tab(q, 'settings-tab'), scroll: true },
  { name: 'settings-app', go: async q => { await tab(q, 'settings-tab'); await tab(q, 'settings-cat-app'); }, scroll: true },
  { name: 'settings-app-update-available', mutate: update, go: async q => { await tab(q, 'settings-tab'); await tab(q, 'settings-cat-app'); await q.page.locator('#update-check').click().catch(() => {}); await settle(q, 700); }, scroll: true },
  { name: 'dialog-account-sign-in', mutate: f => { f.accountStatus = { configured: true, signedIn: false, online: true, username: null, detail: 'Not signed in' }; }, go: async q => { await settle(q, 800); await q.page.evaluate(() => { const d = document.getElementById('account-dialog'); if (!d.open) d.showModal(); }); await settle(q, 500); } },
  { name: 'dialog-profile-signed-out', go: async q => { await q.page.locator('#profile-open').click(); await settle(q, 500); } },
  { name: 'dialog-profile-signed-in', mutate: account, go: async q => { await settle(q, 600); await q.page.locator('#profile-open').click(); await settle(q, 700); }, scroll: true },
  { name: 'dialog-notifications', mutate: account, go: async q => { await settle(q, 900); await q.page.locator('#notifications-open').click(); await settle(q, 500); } },
  { name: 'dialog-group-settings', mutate: ownerGroups, go: async q => {
    await tab(q, 'friends-tab'); await settle(q, 800);
    await q.page.locator(`[data-hosting-group="${PIN}"] .card-menu > summary`).first().click(); await settle(q, 300);
    await q.page.locator(`[data-hosting-group="${PIN}"] [data-control-route]`).first().click(); await settle(q, 600);
  } },
  { name: 'dialog-group-row-menu', mutate: ownerGroups, go: async q => {
    await tab(q, 'friends-tab'); await settle(q, 800);
    await q.page.locator(`[data-hosting-group="${PIN}"] .card-menu > summary`).first().click(); await settle(q, 400);
  } },
  { name: 'dialog-storage-location', mutate: solo, go: async q => {
    await q.page.evaluate(() => { void window.seedLocationDialog.chooseForShared({ groupName: 'Friends SMP', worldBytes: 1.8 * 1024 ** 3, defaultFolder: 'C:\\Users\\you\\AppData\\Roaming\\SeedHost\\managed\\servers', defaultFreeBytes: 120 * 1024 ** 3 }); /* the shape sharedInstallLocation returns */ }); await settle(q, 600);
  } },
  { name: 'setup-1-create-form', mutate: empty, go: q => setup(q, 'server'), scroll: true },
  { name: 'setup-1-choose', mutate: empty, go: async q => { await setup(q, 'server'); if (await q.page.locator('#setup-create-form').isVisible()) { await q.page.locator('#setup-back').click(); await settle(q, 500); } }, scroll: true },
  { name: 'setup-1-modpack', mutate: empty, go: async q => { await setup(q, 'server'); if (await q.page.locator('#setup-create-form').isVisible()) { await q.page.locator('#setup-back').click(); await settle(q, 500); } await q.page.locator('#setup-choose-modpack').click(); await settle(q, 600); }, scroll: true },
  { name: 'setup-1-existing-server', mutate: solo, go: q => setup(q, 'server'), scroll: true },
  { name: 'setup-2-address', mutate: solo, go: q => setup(q, 'address'), scroll: true },
  { name: 'setup-3-memory', mutate: solo, go: q => setup(q, 'runtime'), scroll: true },
  { name: 'setup-4-friends', mutate: solo, go: q => setup(q, 'friends'), scroll: true },
  { name: 'setup-5-done', mutate: solo, go: q => setup(q, 'ready'), scroll: true },
  { name: 'setup-first-run-empty', mutate: f => { empty(f); f.state.onboarding = { ...f.state.onboarding, dismissed: false, step: 'server' }; }, go: async q => settle(q, 800), scroll: true },
  // ---- one server, every tab, stopped
  ...[['overview', 'operate-tab'], ['console', 'console-tab'], ['players', 'players-tab'], ['mods', 'mods-tab'], ['backups', 'backups-tab'], ['multi-host', 'peers-tab'],
    ['tunnels', 'tunnels-tab'], ['scheduler', 'scheduler-tab'], ['settings', 'server-settings-tab'], ['files', 'server-files-tab']]
    .map(([name, id]) => ({ name: 'server-' + name + '-stopped', mutate: name === 'mods' ? mods : solo, go: async q => { await openServer(q); await tab(q, id); }, scroll: true })),
  // ---- lifecycle and status states
  { name: 'server-overview-starting', mutate: f => running(f, 'starting'), go: openServer, scroll: true },
  { name: 'server-overview-running', mutate: f => running(f), go: openServer, scroll: true },
  { name: 'server-overview-stopping', mutate: f => running(f, 'stopping'), go: openServer },
  { name: 'server-overview-crashed', mutate: crashed, go: openServer, scroll: true },
  { name: 'server-overview-public-live', mutate: publicLive, go: openServer, scroll: true },
  { name: 'server-overview-public-approve', mutate: publicApprove, go: openServer, scroll: true },
  { name: 'server-console-running', mutate: f => running(f), go: async q => { await openServer(q); await tab(q, 'console-tab'); } },
  { name: 'server-players-running', mutate: f => running(f), go: async q => { await openServer(q); await tab(q, 'players-tab'); }, scroll: true },
  { name: 'server-tunnels-public-live', mutate: publicLive, go: async q => { await openServer(q); await tab(q, 'tunnels-tab'); }, scroll: true },
  { name: 'server-overview-group-owner', mutate: f => groupWorld(f, { role: 'owner' }), go: openServer, scroll: true },
  { name: 'server-overview-group-hosted-by-friend', mutate: f => groupWorld(f, { role: 'member', hosting: 'bob' }), go: async q => { await openServer(q); await settle(q, 900); }, scroll: true },
  { name: 'server-multi-host-group-owner', mutate: ownerGroups, go: async q => { await openServer(q); await tab(q, 'peers-tab'); await settle(q, 600); }, scroll: true },
  { name: 'server-multi-host-group-member', mutate: f => { account(f); groupWorld(f, { role: 'member', hosting: 'bob' }); }, go: async q => { await openServer(q); await tab(q, 'peers-tab'); await settle(q, 600); }, scroll: true },
  { name: 'server-tunnels-group-owner', mutate: ownerGroups, go: async q => { await openServer(q); await tab(q, 'tunnels-tab'); await settle(q, 600); }, scroll: true },
  { name: 'settings-advanced-direct-transfers-open', mutate: solo, go: async q => { await tab(q, 'settings-tab'); await q.page.evaluate(() => { for (const id of ['advanced-peers', 'add-peer-details']) document.getElementById(id).open = true; document.getElementById('advanced-peers').scrollIntoView({ block: 'start' }); }); await settle(q, 400); }, scroll: true },
  { name: 'home-delete-confirm', mutate: solo, go: async q => { await q.page.locator('#server-list .server-row[data-server-id="bravo"] button[data-action="delete"]').click(); await settle(q, 400); } },
  { name: 'home-incoming-handoff', mutate: f => { solo(f); f.state.incomingHandoff = { id: 'offer-1', source: 'Bob’s PC', sourceName: 'Bob', snapshotId: 'bravo-backup', serverName: 'Sky Islands', expiresAt: Date.now() + 110_000 }; }, go: async q => settle(q, 700) },
  { name: 'server-overview-rename', mutate: solo, go: async q => { await openServer(q); await q.page.locator('#rename-server').click(); await settle(q); } },
  // ---- redesign 4/7 world tools: live states and results
  { name: 'tools-performance-live', mutate: f => { running(f); f.responses = { getServerPerformance: { value: { serverId: 'alpha', state: 'running', sampledAt: Date.now(), pid: 4242, error: null, stats: { cpuPercent: 31, memoryUsedMiB: 9200, memoryTotalMiB: 16384, serverMemoryMiB: 2860, playersOnline: 3, playersMax: 20, uptimeSeconds: 5400, serverCpuPercent: 12.4, serverMemoryMaxMiB: 4096, tps: 19.8, mspt: 22.4 } } } }; }, go: async q => { await openServer(q); await settle(q, 3500); await q.page.locator('#performance-card').scrollIntoViewIfNeeded(); await settle(q, 200); } },
  { name: 'tools-console-paused', mutate: f => { running(f); const many = Array.from({ length: 60 }, (_, i) => `[12:${String(10 + (i >> 2)).padStart(2, '0')}:${String((i * 13) % 60).padStart(2, '0')}] [Server thread/INFO]: Saved the game (autosave ${i + 1})`); f.state.logs = [...f.state.logs, ...many]; f.dashboard.alpha.logs = f.state.logs; }, go: async q => { await openServer(q); await tab(q, 'console-tab'); await q.page.locator('#console-output').evaluate(o => { o.scrollTop = 120; o.dispatchEvent(new Event('scroll')); }); await settle(q, 300); } },
  { name: 'tools-mods-undo-toast', mutate: f => { mods(f); f.simulateMods = true; }, go: async q => { await openServer(q); await tab(q, 'mods-tab'); await q.page.locator('#add-server-mods').click(); await settle(q, 700); } },
  { name: 'tools-settings-unsaved', mutate: solo, go: async q => { await openServer(q); await tab(q, 'server-settings-tab'); await q.page.locator('#property-max-players').fill('12'); await q.page.locator('#property-pvp').uncheck(); await q.page.locator('#properties-save').scrollIntoViewIfNeeded(); await settle(q, 200); } },
  { name: 'tools-files-moving', mutate: solo, go: async q => { await openServer(q); await tab(q, 'server-files-tab'); await q.page.evaluate(() => { const s = window.dashboardFixture.read().state; s.busy = 'moveServerFiles'; s.serverMove = { serverId: 'alpha', phase: 'copying', doneBytes: 600_000_000, totalBytes: 1_400_000_000, doneFiles: 1240, totalFiles: 2980 }; window.dashboardFixture.set({ state: s }); document.dispatchEvent(new Event('visibilitychange')); }); await settle(q, 700); } },
  { name: 'tools-schedules', mutate: f => { solo(f); f.dashboard.alpha.schedules = [{ id: 'job-1', serverId: 'alpha', name: 'Nightly backup', action: 'backup', intervalMinutes: 1440, dailyTime: '04:00', enabled: true, nextRunAt: Date.now() + 9 * HOUR, lastRunAt: Date.now() - 15 * HOUR, lastOutcome: 'Completed backup: alpha-backup' }, { id: 'job-2', serverId: 'alpha', name: 'Restart every 6 hours', action: 'restart', warnSeconds: 60, intervalMinutes: 360, enabled: false, nextRunAt: null, lastRunAt: null, lastOutcome: null }]; }, go: async q => { await openServer(q); await tab(q, 'scheduler-tab'); }, scroll: true },
  // ---- Always-on 2/2: "Keep this group online" (Sharing → Group), every state of the switch for the owner, the PC
  // that keeps the group online and a friend, plus where the old always-on screens used to be.
  ...KEEP_ONLINE_STATES,
  // ---- redesign 5/7: Friends, hosting groups, invitations, Profile
  ...SOCIAL_STATES,
  // ---- redesign 6/7: setup, public address, App settings, updates, toasts, empty and error states
  ...SYSTEM_STATES,
  // ---- redesign 2/7 shell: palette, shortcuts sheet, collapsed sidebar, keyboard focus
  { name: 'shell-command-palette', mutate: f => running(f), go: async q => { await openServer(q); await q.page.keyboard.press('Control+k'); await settle(q, 350); } },
  { name: 'shell-command-palette-search', mutate: solo, go: async q => { await openServer(q); await q.page.keyboard.press('Control+k'); await q.page.keyboard.type('sett'); await settle(q, 350); } },
  { name: 'shell-shortcuts', mutate: solo, go: async q => { await q.page.locator('#home-tab').focus(); await q.page.keyboard.press('?'); await settle(q, 400); } },
  { name: 'shell-sidebar-collapsed', mutate: f => running(f), go: async q => { await openServer(q); await q.page.keyboard.press('Control+\\'); await settle(q, 400); } },
  { name: 'shell-focus-ring', mutate: solo, go: async q => { await openServer(q); await q.page.locator('#players-tab').focus(); await q.page.keyboard.press('Tab'); await q.page.keyboard.press('Shift+Tab'); await settle(q, 200); } },
];

/** The scroll box that holds the current page (the largest element that scrolls vertically). */
const scrollInfo = page => page.evaluate(() => {
  const open = document.querySelector('dialog[open]');
  const scope = open ?? document;
  const boxes = [...scope.querySelectorAll('*')].filter(n => { const s = getComputedStyle(n); return /(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 4 && n.clientHeight > 200; });
  if (open && open.scrollHeight > open.clientHeight + 4) boxes.push(open);
  boxes.sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth);
  const box = boxes[0]; if (!box) return null;
  box.dataset.baselineScroll = '1';
  return { height: box.scrollHeight, view: box.clientHeight };
});

async function capture(qa, out, state, log) {
  const [w, h] = qa.size, base = `${state.name}--${qa.theme}-${w}x${h}${qa.reduced ? '-reduced' : ''}${qa.scale ? '-x' + qa.scale : ''}`;
  const files = [];
  const seen = new Set();
  const shot = async suffix => {
    const file = path.join(out, base + suffix + '.png'); await qa.page.screenshot({ path: file }); files.push(file); log('SCREENSHOT ' + file);
    // Which sections (static <section>/<dialog>/<details> and the panels built at run time) are actually on screen.
    for (const id of await qa.page.evaluate(() => [...document.querySelectorAll('section[id], dialog[id], details[id], [role=tabpanel][id], form[id], aside, .sidebar')].filter(n => {
      const r = n.getBoundingClientRect(); const s = getComputedStyle(n);
      return n.getClientRects().length && s.visibility !== 'hidden' && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && r.width > 4 && r.height > 4;
    }).map(n => n.id || n.className))) seen.add(id);
  };
  await shot('');
  if (!state.scroll) return { files, seen: [...seen] };
  const info = await scrollInfo(qa.page);
  if (!info) return { files, seen: [...seen] };
  let part = 2;
  for (let top = info.view * 0.85; top < info.height - 8 && part <= 6; top += info.view * 0.85, part++) {
    await qa.page.evaluate(y => { const box = document.querySelector('[data-baseline-scroll]'); box.scrollTop = y; }, top); await settle(qa, 200);
    await shot('-part' + part);
  }
  return { files, seen: [...seen] };
}

async function inventory(page) {
  return page.evaluate(() => {
    const where = n => {
      const dialog = n.closest('dialog'); if (dialog) return 'dialog:' + dialog.id;
      const panel = n.closest('[role=tabpanel]:not(.category)') ?? n.closest('.page'); if (panel) return 'page:' + panel.id;
      if (n.closest('.sidebar')) return 'sidebar';
      if (n.closest('.topbar')) return 'topbar';
      if (n.closest('#app-notices, #update-banner, #error-banner')) return 'notices';
      if (n.closest('#splash')) return 'splash';
      if (n.closest('svg.sprite')) return 'sprite';
      return 'other';
    };
    const label = n => (n.getAttribute('aria-label') || n.getAttribute('title') || (n.labels?.[0]?.textContent) || n.textContent || n.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim().slice(0, 90);
    return [...document.querySelectorAll('[id]')].map(n => ({ id: n.id, tag: n.tagName.toLowerCase(), type: n.getAttribute('type') || n.getAttribute('role') || '', where: where(n), label: label(n) }));
  });
}

// ------------------------------------------------------------------ CLI
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const option = name => process.argv.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3);
  const root = option('profile-root'), out = option('out');
  if (!root || !path.isAbsolute(root) || !out || !path.isAbsolute(out)) throw new Error('Explicit absolute --profile-root and --out are required');
  const only = option('only')?.split(',').filter(Boolean);
  const reduced = process.argv.includes('--reduced-motion');
  const sizes = (option('sizes') ?? '1000x700,1440x900').split(',').map(s => s.split('x').map(Number));
  const themes = (option('themes') ?? 'dark,light').split(',');
  await mkdir(root, { recursive: true }); await mkdir(out, { recursive: true });
  const scale = option('scale');
  if (scale && !/^\d(\.\d+)?$/.test(scale)) throw new Error('--scale must be a number such as 1.5');
  const { app, page, errors } = await launch(await mkdtemp(path.join(root, 'app-')), scale ? ['--force-device-scale-factor=' + scale] : []);
  const failures = [], index = [];
  try {
    if (process.argv.includes('--inventory')) {
      // Reach every page once so lazily built sections exist, then record every id.
      const qa = context({ app, page, root, size: [1440, 900], theme: 'dark' });
      await qa.reset(ownerGroups); await openServer(qa);
      for (const id of ['operate-tab', 'console-tab', 'players-tab', 'mods-tab', 'backups-tab', 'peers-tab', 'tunnels-tab', 'scheduler-tab', 'server-settings-tab', 'server-files-tab', 'friends-tab', 'settings-tab', 'home-tab']) await tab(qa, id);
      await writeFile(path.join(out, 'inventory.json'), JSON.stringify(await inventory(page), null, 1));
      console.log('INVENTORY ' + path.join(out, 'inventory.json'));
    }
    for (const size of sizes) for (const theme of themes) {
      const qa = context({ app, page, root, size, theme }); qa.reduced = reduced; qa.scale = scale;
      for (const state of STATES) {
        if (only && !only.some(o => state.name.includes(o))) continue;
        try {
          await page.evaluate(() => { localStorage.removeItem('seedhost.sidebar'); document.body.classList.remove('sidebar-collapsed'); });
          await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
          await qa.reset(state.mutate);
          if (state.go) await state.go(qa);
          const { files, seen } = await capture(qa, out, state, console.log);
          index.push({ state: state.name, theme, size: size.join('x'), files: files.map(f => path.basename(f)), sections: seen });
          await page.keyboard.press('Escape').catch(() => {});
          await page.evaluate(() => { for (const d of document.querySelectorAll('dialog[open]')) d.close(); });
        } catch (error) {
          failures.push(`${state.name} ${theme} ${size.join('x')}: ${error.message.split('\n')[0]}`);
          console.log(`FAIL ${state.name} ${theme} ${size.join('x')}: ${error.message.split('\n')[0]}`);
          await page.evaluate(() => { for (const d of document.querySelectorAll('dialog[open]')) d.close(); }).catch(() => {});
        }
      }
    }
    // A partial (--only) run updates its states in an existing index instead of replacing the whole record.
    const indexFile = path.join(out, `index-${sizes.map(s => s.join('x')).join('_')}-${themes.join('_')}.json`);
    const previous = await readFile(indexFile, 'utf8').then(JSON.parse).catch(() => ({ shots: [] }));
    const fresh = new Set(index.map(e => e.state));
    await writeFile(indexFile, JSON.stringify({ errors, failures, shots: [...previous.shots.filter(e => !fresh.has(e.state)), ...index] }, null, 1));
  } finally { app.process().kill(); await app.close().catch(() => {}); }
  console.log(`DONE ${index.length} states captured, ${failures.length} failed, ${errors.length} page errors`);
  if (failures.length) console.log(failures.join('\n'));
  if (errors.length) console.log('PAGE ERRORS\n' + errors.join('\n'));
  process.exit(0);
}
