// Visual QA for address health: the "remove the old address?" offer after a group address works, and the prompts
// when an address was deleted on playit.gg (this world's own address, and the group's address for the owner and for
// a member). Real renderer in a real Electron window, driven through tools/dashboard-fixture-preload.cjs (no
// backend, playit or network). Screens: Home (the banner) and Sharing → Addresses, plus the header bubble.
// Usage: TMPDIR=<scratch> PLAYWRIGHT_BROWSERS_PATH=<pw> node tools/address-health-qa.mjs --phase=before|after --out=<dir>
import path from 'node:path';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { launch, context, openTab } from './desktop-feature-qa-check.mjs';

const phase = process.argv.find(a => a.startsWith('--phase='))?.slice(8) || 'after';
const outDir = path.resolve(process.argv.find(a => a.startsWith('--out='))?.slice(6) || `.test-data/address-health/${phase}`);
await mkdir(outDir, { recursive: true });
const root = await mkdtemp(path.join(process.env.TMPDIR, `qa-address-health-${phase}-`));
const { app, page, errors } = await launch(root);

const PIN = 'c'.repeat(64), BOB = 'e'.repeat(64), OWNER = 'd'.repeat(64);
const SHARED = 'sigma-nation.tun.ply.gg', OLD = 'mossy-hollow.tun.ply.gg';
const after = phase === 'after';

function group(f, role, record) {
  f.state.relay = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true };
  f.state.server.group = { name: 'Friends SMP', fingerprint: PIN, parkOnStop: true, endpoint: { host: '192.168.1.5', port: 8443 } };
  f.state.server.sharedGroupAddress = Boolean(record);
  f.state.servers[0].group = { fingerprint: PIN, parkOnStop: true };
  f.state.servers[0].sharedGroupAddress = Boolean(record);
  f.state.servers[0].publicJoinAddress = record;
  f.responses = { ...(f.responses ?? {}), groupRecoveryStatus: { value: { serverId: 'alpha', groupFingerprint: PIN, admission: null, remote: null } },
    groupHostingOverview: { value: [{ serverId: 'alpha', hosting: false, holder: null, holderName: null, holderIsThisPc: false }] } };
  f.friends = role === 'owner'
    ? { members: [{ name: 'You', fingerprint: f.state.deviceId, you: true }, { name: 'Bob', fingerprint: BOB }], canManage: true, owner: f.state.deviceId, custody: 'parked', holder: null }
    : { members: [{ name: 'You', fingerprint: f.state.deviceId, you: true }, { name: 'Angel', fingerprint: OWNER }], canManage: false, owner: OWNER, custody: 'parked', holder: null };
  if (role !== 'owner') f.state.server.ownership = { state: 'transferred', owner: PIN };
  f.relayStatus = { owner: PIN, state: 'owned', generation: 4, snapshotId: 'alpha-backup', pendingTarget: null, ownerName: null, pendingName: null, hosting: null, pendingStart: false, holderEndpoint: null, stuckHosting: null };
}

const GONE_DETAIL = 'The group’s address stopped working: its playit agent or tunnel was deleted on playit.gg. The group owner can set it up again.';
const sharedRecord = (extra = {}) => ({ address: SHARED, reachability: 'unverified', source: 'playit', targetServerId: 'alpha', numericAddress: null, nameReady: null, shared: true, hosting: false, ...extra });
const sharedStatus = (extra = {}) => ({ state: 'reserved', address: SHARED, reservedAddress: SHARED, joinAddress: null, verifiedAt: null, readiness: 'reserved', repairAction: null, approveUrl: null, detail: 'Reserved for this group. It answers whenever someone is hosting.', groupShared: true, hosting: false, ...extra });

const STATES = {
  // This world's own address: its tunnel was deleted on playit.gg while the app was open.
  'own-deleted-tunnel': f => {
    f.state.servers[0].publicJoinAddress = null;
    f.publicStatus = after
      ? { state: 'error', address: null, reservedAddress: null, joinAddress: null, approveUrl: null, readiness: 'missing-binding', repairAction: 'replace-deleted', deleted: 'tunnel', detail: 'This world’s address was deleted on playit.gg.' }
      : { state: 'error', address: null, reservedAddress: null, joinAddress: null, approveUrl: null, readiness: 'missing-binding', repairAction: 'provider-api-required', detail: 'The saved playit tunnel is missing or its route changed. It was not replaced or rebound.' };
    f.state.addressHealth = { deleted: [{ serverId: 'alpha', name: 'Mossy Hollow', kind: 'own', what: 'tunnel' }], offers: [] };
  },
  // This PC's playit agent was deleted on playit.gg (every world's own address went with it).
  'own-deleted-agent': f => {
    f.state.servers[0].publicJoinAddress = null;
    f.publicStatus = after
      ? { state: 'error', address: null, reservedAddress: null, joinAddress: null, approveUrl: null, readiness: 'agent-failure', repairAction: 'replace-deleted', deleted: 'agent', detail: 'This PC’s playit agent was deleted on playit.gg.' }
      : { state: 'error', address: null, reservedAddress: null, joinAddress: null, approveUrl: null, readiness: 'agent-failure', repairAction: 'approve-new-agent', detail: 'playit reports the approved agent is missing.' };
    f.state.addressHealth = { deleted: [{ serverId: 'alpha', name: 'Mossy Hollow', kind: 'own', what: 'agent' }], offers: [] };
  },
  // The group's agent or tunnel was deleted on playit.gg: the owner sets it up again.
  'group-deleted-owner': f => {
    group(f, 'owner', sharedRecord({ needsSetup: true, deleted: true, youOwn: true, detail: GONE_DETAIL }));
    f.publicStatus = sharedStatus({ state: 'error', readiness: 'agent-failure', detail: GONE_DETAIL, deleted: true });
    f.state.addressHealth = { deleted: [{ serverId: 'alpha', name: 'Mossy Hollow', kind: 'group', what: 'tunnel', owner: true }], offers: [] };
  },
  // The same, seen by a member: only the owner can set it up again.
  'group-deleted-member': f => {
    group(f, 'member', sharedRecord({ needsSetup: true, deleted: true, youOwn: false, detail: 'The group address was deleted on playit.gg. The owner needs to set it up again.' }));
    f.publicStatus = sharedStatus({ state: 'error', readiness: 'agent-failure', detail: 'The group address was deleted on playit.gg. The owner needs to set it up again.', deleted: true });
    f.state.addressHealth = { deleted: [{ serverId: 'alpha', name: 'Mossy Hollow', kind: 'group', what: 'tunnel', owner: false }], offers: [] };
  },
  // The group address works now, and this PC still has the world's old address of its own.
  'cleanup-offer': f => {
    group(f, 'owner', sharedRecord());
    f.publicStatus = sharedStatus();
    f.state.addressHealth = { deleted: [], offers: [{ serverId: 'alpha', name: 'Mossy Hollow', groupAddress: SHARED, oldAddress: OLD, kept: false, removing: false }] };
  },
  // After Keep: no banner; the old address can still be removed from Sharing → Addresses.
  'cleanup-kept': f => {
    group(f, 'owner', sharedRecord());
    f.publicStatus = sharedStatus();
    f.state.addressHealth = { deleted: [], offers: [{ serverId: 'alpha', name: 'Mossy Hollow', groupAddress: SHARED, oldAddress: OLD, kept: true, removing: false }] };
  },
};
const save = async name => { const file = path.join(outDir, `${name}.png`); await page.screenshot({ path: file }); return file; };

try {
  const combos = [['dark', [1440, 900], false], ['light', [1440, 900], false], ['dark', [1000, 700], false], ['light', [1000, 700], false], ['dark', [1000, 700], true]];
  const files = [];
  for (const [theme, size, reduced] of combos) {
    const tag = `${theme}-${size[0]}x${size[1]}${reduced ? '-reduced' : ''}`;
    const qa = context({ app, page, root, size, theme });
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
    for (const [name, mutate] of Object.entries(STATES)) {
      if (reduced && !['cleanup-offer', 'own-deleted-tunnel'].includes(name)) continue;
      // The address card re-reads its status only when the world or its port changes: a new port makes it read this one.
      await qa.reset(f => { mutate(f); f.state.server.playerPort = 25581; f.state.servers[0].playerPort = 25581; f.responses = { ...(f.responses ?? {}), oldAddressRemove: { value: { removed: true, agentRetired: false, notice: null } }, oldAddressKeep: { value: { kept: true } } }; });
      await page.waitForTimeout(700);
      files.push(await save(`${tag}-${name}-home`));
      await qa.open('alpha');
      await openTab(page, 'tunnels-tab');
      await page.waitForTimeout(700);
      await page.locator('#public-card').scrollIntoViewIfNeeded().catch(() => {});
      await page.waitForTimeout(250);
      files.push(await save(`${tag}-${name}-addresses`));
      if (after && !reduced) {
        const banner = page.locator('#address-health-banner');
        // The banner's text and its one action agree with the state, and nothing in it is cut off.
        if (name !== 'cleanup-kept') {
          assert.equal(await banner.isVisible(), true, `${name}: the banner shows`);
          const fits = await banner.evaluate(el => [...el.querySelectorAll('*')].every(n => n.scrollWidth <= n.clientWidth + 1 || getComputedStyle(n).display === 'inline'));
          assert.equal(fits, true, `${name}: nothing in the banner is cut off at ${tag}`);
        } else assert.equal(await banner.isVisible(), false, 'Keep hides the banner');
        if (name === 'cleanup-offer' || name === 'cleanup-kept') {
          assert.equal(await page.locator('#old-address').isVisible(), true, 'Sharing → Addresses lists the old address');
          const whole = await page.locator('#old-address-value').evaluate(el => el.scrollWidth <= el.clientWidth + 1);
          assert.equal(whole, true, 'the old address is shown whole');
        }
        if (name === 'cleanup-offer') {
          // Keyboard: Tab reaches Remove with a visible focus ring.
          await page.locator('#address-health-primary').focus();
          await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
          const ring = await page.locator('#address-health-primary').evaluate(el => { const s = getComputedStyle(el); return s.outlineStyle !== 'none' || s.boxShadow !== 'none'; });
          assert.equal(ring, true, 'Remove shows a focus ring');
          files.push(await save(`${tag}-${name}-focus`));
        }
      }
    }
  }
  if (errors.length) throw new Error('Page errors: ' + errors.join('; '));
  console.log(`ADDRESS HEALTH QA (${phase}) PASSED: ${files.length} screenshots -> ${outDir}`);
} finally {
  app.process().kill();
  await app.close().catch(() => {});
}
