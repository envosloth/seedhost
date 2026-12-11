// Visual QA for "Keep this group online": the owner's request banner and red badges, the requester's waiting line,
// and every address status (online, setting up, needs setting up, timed out, error) on the header bubble and on
// Sharing → Group. Real renderer in a real Electron window, driven through tools/dashboard-fixture-preload.cjs.
// Usage: TMPDIR=<scratch> PLAYWRIGHT_BROWSERS_PATH=<pw> node tools/keep-online-notify-qa.mjs --phase=before|after [--out=<dir>]
import path from 'node:path';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { launch, context, openTab } from './desktop-feature-qa-check.mjs';

const phase = process.argv.find(a => a.startsWith('--phase='))?.slice(8) || 'after';
const outDir = path.resolve(process.argv.find(a => a.startsWith('--out='))?.slice(6) || `C:/Users/angel/seedhost-wt/_redesign/keep-online-notify/${phase}`);
await mkdir(outDir, { recursive: true });
const root = await mkdtemp(path.join(process.env.TMPDIR, `qa-keep-online-notify-${phase}-`));
const { app, page, errors } = await launch(root);

const PIN = 'c'.repeat(64), MINI = 'a'.repeat(64), BOB = 'e'.repeat(64), OWNER = 'd'.repeat(64);
const keep = (extra = {}) => ({ fingerprint: PIN, mode: 'off', keptBy: null, keptByThisPc: false, waitingForOwner: false, request: null, youOwn: true, address: null, addressState: null, addressDetail: null, problem: null, migrated: false, ...extra });
const group = (f, role) => {
  f.state.relay = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true };
  f.state.server.group = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true, endpoint: { host: '192.168.1.5', port: 8443 } };
  f.state.servers[0].group = { fingerprint: PIN, parkOnStop: true };
  f.state.servers[0].publicJoinAddress = null;
  f.responses = { ...(f.responses ?? {}), groupRecoveryStatus: { value: { serverId: 'alpha', groupFingerprint: PIN, admission: null, remote: null } },
    groupHostingOverview: { value: [{ serverId: 'alpha', hosting: false, holder: null, holderName: null, holderIsThisPc: false }] } };
  f.friends = role === 'owner'
    ? { members: [{ name: 'You', fingerprint: f.state.deviceId, you: true }, { name: 'Mini PC', fingerprint: MINI }], canManage: true, owner: f.state.deviceId, custody: 'parked', holder: null }
    : { members: [{ name: 'You', fingerprint: f.state.deviceId, you: true }, { name: 'Angel', fingerprint: OWNER }], canManage: false, owner: OWNER, custody: 'parked', holder: null };
  f.relayStatus = { owner: PIN, state: 'owned', generation: 4, snapshotId: 'alpha-backup', pendingTarget: null, ownerName: null, pendingName: null, hosting: null, pendingStart: false, holderEndpoint: null, stuckHosting: null };
  return f;
};
const ownerRequest = { fingerprint: PIN, serverId: 'alpha', world: 'Alpha', role: 'owner', device: MINI, deviceName: 'Mini PC', mode: 'address', at: Date.now() - 60_000 };
const requesterWaiting = { fingerprint: PIN, serverId: 'alpha', world: 'Alpha', role: 'requester', ownerName: 'Angel', mode: 'address', at: Date.now() - 60_000 };
const HERE = { mode: 'address', keptBy: 'Your PC', keptByThisPc: true };
const STATES = [
  // [name, role, keepOnlineStatus, requests list (after phase only), page]
  ['owner-request-home', 'owner', keep({ request: { device: MINI, deviceName: 'Mini PC', mode: 'address', approved: false } }), [ownerRequest], 'home'],
  ['owner-request-group', 'owner', keep({ request: { device: MINI, deviceName: 'Mini PC', mode: 'address', approved: false } }), [ownerRequest], 'group'],
  ['requester-waiting', 'member', keep({ youOwn: false, waitingForOwner: true }), [requesterWaiting], 'group'],
  ['address-online', 'owner', keep({ ...HERE, address: 'lr-praying.tun.ply.gg', addressState: 'reachable', addressDetail: 'Online', addressPhase: 'online' }), [], 'group'],
  ['address-setting-up', 'owner', keep({ ...HERE, addressState: 'starting', addressDetail: 'Creating the group’s address…', addressPhase: 'setup' }), [], 'group'],
  // The live mini PC: kept online there, no playit agent approved on it, so the address was never started ("off").
  ['address-never-started', 'owner', keep({ ...HERE, addressState: 'off', addressDetail: 'The group address is off on this PC.', addressPhase: 'needs-setup', addressAction: 'approve', addressDetail2: null }), [], 'group'],
  ['address-timed-out', 'owner', keep({ ...HERE, addressState: 'error', addressDetail: 'The group’s address took too long to set up.', addressPhase: 'error', addressAction: 'retry' }), [], 'group'],
  ['address-error', 'owner', keep({ ...HERE, addressState: 'error', addressDetail: 'playit turned off this PC’s agent: your account has too many agents.', addressPhase: 'error', addressAction: 'retry' }), [], 'group'],
];
const save = async name => { const file = path.join(outDir, `${name}.png`); await page.screenshot({ path: file }); return file; };

try {
  const combos = [['dark', [1440, 900], false], ['light', [1440, 900], false], ['dark', [1000, 700], false], ['light', [1000, 700], false], ['dark', [1000, 700], true]];
  for (const [theme, size, reduced] of combos) {
    const tag = `${theme}-${size[0]}x${size[1]}${reduced ? '-reduced' : ''}`;
    const qa = context({ app, page, root, size, theme });
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
    for (const [name, role, status, requests, where] of STATES) {
      if (reduced && !['owner-request-home', 'address-never-started'].includes(name)) continue;
      await qa.reset(f => {
        group(f, role);
        f.responses = { ...f.responses, keepOnlineStatus: { value: status }, keepOnlineSet: { value: status }, keepOnlineApprove: { value: { ...status, request: null } },
          keepOnlineRequests: { value: requests }, keepOnlineSetUpAddress: { value: { ...status, addressPhase: 'setup', addressState: 'starting' } } };
      });
      if (where === 'group') {
        await qa.open('alpha');
        await openTab(page, 'peers-tab');
        await page.waitForTimeout(600);
        await page.locator('#keep-online-card').scrollIntoViewIfNeeded().catch(() => {});
        await page.waitForTimeout(250);
      } else await page.waitForTimeout(900);
      await save(`${tag}-${name}`);
    }
  }
  if (errors.length) throw new Error('Page errors: ' + errors.join('; '));
  assert.ok(true);
  console.log(`KEEP ONLINE NOTIFY QA (${phase}) PASSED -> ${outDir}`);
} finally {
  app.process().kill();
  await app.close().catch(() => {});
}
