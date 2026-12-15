// TEST-ONLY bridge controlled by the renderer tests; no file/network/process effects.
const { contextBridge, ipcRenderer } = require('electron');
let fixture;
const clone = value => JSON.parse(JSON.stringify(value));
function reset() {
  const deviceId = 'a'.repeat(64);
  const make = (id, name, ownerName) => ({ id, name, state: 'offline', ownerName, serverDir: '/fixture/' + id, storeDir: '/fixture/store/' + id, snapshotId: id + '-backup', ownership: { state: 'owned', owner: deviceId }, profile: { executable: 'fixture-java', args: ['-Xmx2048M', '-jar', 'server.jar', 'nogui'] }, mods: { server: [], client: [] }, modTarget: { loader: 'fabric', gameVersion: '1.21.1' } });
  const alpha = make('alpha', 'Mossy Hollow', 'This PC'), bravo = make('bravo', 'Sky Islands', null);
  fixture = { calls: [], serverMap: { alpha, bravo }, state: { version: 'renderer-fixture', deviceId, system: { totalMemoryMiB: 16384 }, server: alpha, servers: [{ id: 'alpha', name: alpha.name, active: true, state: 'offline', ownerName: 'This PC', configured: true, autoStart: false, publicJoinAddress: { address: 'mossy-hollow.playit.gg:25565', reachability: 'unverified', source: 'playit', targetServerId: 'alpha' } }, { id: 'bravo', name: bravo.name, active: false, state: 'offline', ownerName: null, configured: true, autoStart: false, publicJoinAddress: null }], peers: [], settings: {}, appPrefs: { startMinimizedToTray: false }, relay: null, logs: [], onboarding: { version: 1, step: 'ready', dismissed: true, completed: false, skipped: [], draft: { name: '', loader: 'vanilla', gameVersion: '', memoryMiB: 2048 }, error: null }, gateway: { enabled: false, localPort: 25565, state: 'off', detail: '' } }, dashboard: {}, files: {}, held: null, heldFriend: null, fail: null };
  for (const id of ['alpha', 'bravo']) fixture.dashboard[id] = { serverId: id, state: 'offline', performance: { pid: null, cpuPercent: null, memoryMiB: null, uptimeSeconds: null, sampledAt: null, error: null }, players: { online: null, max: null, sample: [], error: null }, playerLists: { whitelist: [], ops: [], banned: [] }, hostingPrefs: { autoStart: false, autoRestartOnCrash: true, backupRetentionCount: 1, protectManualBackups: false, backupMirrorDir: null, pinnedSnapshots: [], manualSnapshots: [] }, crashAutoRestart: { paused: false, recentAttempts: 0, maxAttempts: 3, pendingAt: null }, lastCrash: null, tickHealth: { status: 'offline', tps: null, mspt: null, lastSampledAt: null, overloadCount: 0, lastOverloadMs: null, source: null }, settings: { motd: id + ' world', 'max-players': 20, difficulty: 'normal', gamemode: 'survival', pvp: true, 'white-list': false, 'view-distance': 10, 'simulation-distance': 10, 'server-port': 25565 }, schedules: [], logs: [id + ' log'] };
}
reset();
contextBridge.exposeInMainWorld('dashboardFixture', {
  reset, read: () => clone(fixture), set: value => { for (const [k, v] of Object.entries(value)) fixture[k] = v; },
  release: () => { fixture.heldGroup?.resolve(); fixture.heldGroup = null; fixture.groupHeld=false; fixture.held?.resolve(); fixture.held = null; fixture.heldFiles?.resolve(); fixture.heldFiles = null; fixture.heldFriend?.resolve(); fixture.heldFriend = null; },
  releaseCall: method => {fixture.heldCalls?.[method]?.resolve(); if(fixture.heldCalls)delete fixture.heldCalls[method];},
  // TEST-ONLY: reads the real OS clipboard so tests verify copy completion independently of the page's own claim.
  clipboardText: () => ipcRenderer.invoke('fixture:clipboard', 'read')
});
contextBridge.exposeInMainWorld('seedhost', { pathForFile: file => fixture.dropPaths?.[file?.name] ?? '', call: async (method, payload) => {
  fixture.calls.push({ method, payload: payload ?? null });
  // TEST-ONLY, like the app: Start and Clear empty that world's console (files on disk are never involved).
  if (method === 'clearConsole' || method === 'startServer' || method === 'startGroup') {
    const id = method === 'clearConsole' ? payload?.id : fixture.state.server?.id;
    if (id && id === fixture.state.server?.id) fixture.state.logs = [];
    if (id && fixture.dashboard[id]) fixture.dashboard[id].logs = [];
  }
  // TEST-ONLY held IPC results, for deterministic overlapping-operation feedback tests.
  if (fixture.holdCalls?.includes(method)) await new Promise(resolve => {
    fixture.heldCalls ??= {}; fixture.heldCalls[method] = {resolve};
  });
  // TEST-ONLY native consent seam: null means Cancel, undefined means a successful void result.
  if (fixture.cancelMethod === method) return null;
  // TEST-ONLY canned replies for any method (visual QA states): { value } answers, { error } throws.
  if (fixture.responses && Object.hasOwn(fixture.responses, method)) { const r = fixture.responses[method]; if (r && typeof r.error === 'string') throw new Error(r.error); return clone(r?.value ?? null); }
  if (fixture.fail === method) throw new Error('TEST failure for ' + method);
  if (method.includes('Window') || method.startsWith('window')) { fixture.calls.push({ method, payload }); return ipcRenderer.invoke('fixture:window', method); }
  if (method === 'accountStatus') return clone(fixture.accountStatus ?? {configured:false,signedIn:false,online:false,username:null,detail:'No directory configured'});
  if (method === 'accountRequests') return clone(fixture.accountRequests ?? []);
  // TEST-ONLY friendship seam: simulates the accountFriend* IPC the parent merges; no real backend.
  if (method === 'accountFriends') return clone(fixture.accountFriends ?? []);
  if (method === 'accountFriendRequests') return clone(fixture.accountFriendRequests ?? []);
  if (method === 'accountFriendSend') {
    if (fixture.holdFriendOp === 'accountFriendSend') { await new Promise(resolve => { fixture.heldFriend = { resolve }; }); }
    if (fixture.failFriendOp === 'accountFriendSend') throw new Error('TEST failure for ' + method);
    fixture.friendSends = [...(fixture.friendSends ?? []), payload.username];
    return clone(fixture.friendSendResult ?? { sent: true, username: payload.username, id: 'friend-sent-' + fixture.friendSends.length });
  }
  if (method === 'accountFriendAccept') {
    if (fixture.holdFriendOp === 'accountFriendAccept') { await new Promise(resolve => { fixture.heldFriend = { resolve }; }); }
    if (fixture.failFriendOp === 'accountFriendAccept') throw new Error('TEST failure for ' + method);
    const request = (fixture.accountFriendRequests ?? []).find(r => r.id === payload.id);
    if (!request) throw new Error('Unknown friend request');
    fixture.accountFriendRequests = fixture.accountFriendRequests.filter(r => r.id !== payload.id);
    fixture.accountFriends = [...(fixture.accountFriends ?? []), { username: request.from, since: 1720000000000 }];
    return { added: true, username: request.from };
  }
  if (method === 'accountFriendDecline') {
    if (fixture.holdFriendOp === 'accountFriendDecline') { await new Promise(resolve => { fixture.heldFriend = { resolve }; }); }
    fixture.accountFriendRequests = (fixture.accountFriendRequests ?? []).filter(r => r.id !== payload.id);
    return { declined: true, id: payload.id };
  }
  if (method === 'accountFriendRemove') {
    if (fixture.failFriendOp === 'accountFriendRemove') throw new Error('TEST failure for ' + method);
    fixture.accountFriends = (fixture.accountFriends ?? []).filter(f => f.username !== payload.username);
    return { removed: true, username: payload.username };
  }
  if (method === 'listHostingGroups') return clone(fixture.groups ?? []);
  if (method === 'checkHostingGroups') return fixture.checkedGroups !== undefined ? clone(fixture.checkedGroups) : undefined;
  if (method === 'accountFriendPresence') return clone(fixture.presence ?? { supported: false, online: [] });
  // TEST-ONLY notification seams: `notify` answers like a window in view with the sound on; settings round-trip.
  if (method === 'notify') return clone(fixture.notifyReply ?? { level: 'important', duplicate: false, shown: false, sound: true });
  if (method === 'notifySettings') return clone(fixture.notifySettings ?? { windows: true, sound: true });
  if (method === 'saveNotifySettings') { fixture.notifySettings = clone(payload); return clone(payload); }
  if (method === 'friendAlerts') { fixture.alerts = [...(fixture.alerts ?? []), clone(payload)]; return { count: payload?.count ?? 0, notified: false }; }
  if (method === 'accountSend') { fixture.hostInvites = [...(fixture.hostInvites ?? []), payload.username]; return { sent: true, username: payload.username, group: payload.fingerprint }; }
  if (method === 'accountStartGroup') { fixture.state.relay = fixture.state.relay ?? { name: 'Fixture group', fingerprint: 'c'.repeat(64), parkOnStop: true }; return { created: true }; }
  // TEST-ONLY: the directory refuses an invitation from a closed group and drops it from the inbox.
  if (method === 'accountAccept' && fixture.refuseAccept?.includes(payload.id)) { fixture.accountRequests = (fixture.accountRequests ?? []).filter(r => r.id !== payload.id); throw new Error(fixture.refuseMessage ?? 'That invitation was for a group that has since closed, so it was removed.'); }
  if (method === 'renameServer') { const target = fixture.serverMap[payload.id]; if (target) target.name = payload.name; for (const e of fixture.state.servers) if (e.id === payload.id) e.name = payload.name; if (fixture.state.server?.id === payload.id) fixture.state.server.name = payload.name; return { serverId: payload.id, name: payload.name }; }
  if (method === 'setServerIcon') { const icon = payload.data ? 'data:image/png;base64,' + payload.data : null; const target = fixture.serverMap[payload.id]; if (target) target.icon = icon; for (const e of fixture.state.servers) if (e.id === payload.id) e.icon = icon; if (fixture.state.server?.id === payload.id) fixture.state.server.icon = icon; return { serverId: payload.id, icon }; }
  if (method === 'accountAccept') {
    const request = (fixture.accountRequests ?? []).find(r => r.id === payload.id);
    fixture.accountRequests = (fixture.accountRequests ?? []).filter(r => r.id !== payload.id);
    if (fixture.accountAcceptState) Object.assign(fixture.state, clone(fixture.accountAcceptState));
    return clone(fixture.accountAcceptResult ?? { joined: true, group: request?.group });
  }
  if (method === 'accountDecline') { fixture.accountRequests = (fixture.accountRequests ?? []).filter(r => r.id !== payload.id); return { declined: true, id: payload.id }; }
  if (method === 'accountUpdateProfile') {
    if (fixture.profileResponseMismatch) return clone(fixture.accountStatus);
    fixture.accountStatus = { ...fixture.accountStatus, username: payload.username };
    return clone(fixture.accountStatus);
  }
  // TEST-ONLY: the setup guide's Create adds and selects fixture.createdServer, like the real backend's read-back.
  if (method === 'createServer' && fixture.createdServer) {
    const created = clone(fixture.createdServer); fixture.serverMap[created.id] = created; fixture.state.server = created;
    fixture.state.servers.forEach(e => { e.active = false; });
    fixture.state.servers.push({ id: created.id, name: created.name, active: true, state: 'offline', ownerName: 'This PC', configured: true, autoStart: false, publicJoinAddress: null });
    return { id: created.id, name: created.name };
  }
  // TEST-ONLY profile looks: `accountProfiles` maps usernames to looks; `profilesSupported: false` is an older directory.
  if (method === 'accountProfiles') {
    if (fixture.profilesSupported === false) return { supported: false, profiles: [] };
    const all = fixture.accountProfiles ?? {};
    return { supported: true, profiles: payload.usernames.filter(n => all[n]).map(n => clone(all[n])) };
  }
  if (method === 'accountProfileSave' || method === 'accountProfilePhoto') {
    const me = fixture.accountStatus?.username, all = fixture.accountProfiles = { ...(fixture.accountProfiles ?? {}) };
    const base = { username: me, color: null, bio: '', photo: null, ...all[me] };
    all[me] = method === 'accountProfileSave' ? { ...base, color: payload.color, bio: payload.bio }
      : { ...base, photo: payload.data ? (payload.data.startsWith('iVBOR') ? 'data:image/png;base64,' : 'data:image/webp;base64,') + payload.data : null };
    return { supported: true, profile: clone(all[me]) };
  }
  // TEST-ONLY lifecycle (opt-in with simulateLifecycle): Start/Stop/Delete change the fixture state the way the
  // backend's read-back would, for whole-journey tests. Off by default so existing tests keep their no-op calls.
  if (fixture.simulateLifecycle && ['startServer', 'stopServer', 'deleteServer'].includes(method)) {
    const live = fixture.state.server;
    const setState = (next, alive) => { if (!live) return; live.state = next; live.processAlive = alive; for (const e of fixture.state.servers) if (e.id === live.id) e.state = next; };
    if (method === 'startServer') { setState('running', true); return { started: true }; }
    if (method === 'stopServer') { setState('offline', false); return { stopped: true }; }
    fixture.state.servers = fixture.state.servers.filter(e => e.id !== payload.id); delete fixture.serverMap[payload.id];
    const next = fixture.state.servers[0]; if (next) next.active = true;
    fixture.state.server = next ? fixture.serverMap[next.id] ?? null : null;
    return { deleted: true };
  }
  // TEST-ONLY mods (opt-in with simulateMods): Add .jar adds one fixture mod, Remove drops one, and either makes
  // "Undo the last mod change" available; undoModChange puts back the mods from before the first change.
  if (fixture.simulateMods && ['addMods', 'removeMod', 'undoModChange'].includes(method)) {
    const live = fixture.state.server; live.mods ??= { server: [], client: [] }; fixture.serverMap[live.id] = live;
    if (method === 'undoModChange') { if (fixture.modsBefore) live.mods = fixture.modsBefore; fixture.modsBefore = null; live.modSafety = { notice: null, undo: { available: false } }; return { restored: true }; }
    fixture.modsBefore ??= clone(live.mods);
    if (method === 'addMods') live.mods[payload.kind] = [...(live.mods[payload.kind] ?? []), { name: 'fixture-mod-1.0.jar', size: 2048 }];
    else live.mods[payload.kind] = (live.mods[payload.kind] ?? []).filter(m => m.name !== payload.name);
    live.modSafety = { notice: null, undo: { available: true } };
    return method === 'addMods' ? ['fixture-mod-1.0.jar'] : { removed: true };
  }
  if (method === 'saveOnboarding') fixture.state.onboarding = {...payload,version:1,error:null};
  if (method === 'getState') return clone(fixture.state);
  if (method === 'checkRelay') return clone(fixture.relayStatus ?? null);
  if (method === 'syncGroupWorld') return { updated: false, snapshotId: fixture.state.server?.snapshotId ?? null };
  if (method === 'playitAgentStatus' || method === 'playitAgentOpenApproval') return clone(fixture.playitAgent ?? { approved: false, state: 'off', detail: 'Not connected', approveUrl: null });
  if (method === 'playitAgentConnect') { fixture.playitAgent = fixture.playitAgentAfterConnect ?? { approved: false, state: 'approve', detail: 'Waiting for approval', approveUrl: 'https://playit.gg/claim/0123456789' }; return clone(fixture.playitAgent); }
  if (method === 'updateAllMods') {
    const updated = [], failed = [], seen = new Set();
    for (const m of fixture.modDetails?.mods ?? []) {
      if (!m.update || seen.has(m.projectId ?? m.name)) continue;
      seen.add(m.projectId ?? m.name);
      const reason = fixture.updateAllFails?.[m.name];
      if (reason) failed.push({ title: m.title ?? m.name, reason });
      else updated.push({ title: m.title ?? m.name, from: m.versionNumber ?? null, to: m.update.versionNumber });
      if (!reason) m.versionNumber = m.update.versionNumber;
      m.update = null;
    }
    return { updated, failed };
  }
  if (method === 'describeInstalledMods') return clone(fixture.modDetails ?? { serverId: fixture.state.server?.id, mods: [], error: null });
  if (method === 'updateMod') { const m = fixture.modDetails?.mods?.find(x => x.kind === payload.kind && x.name === payload.name); if (m) { const to = m.update?.versionNumber; m.versionNumber = to; m.update = null; return { updated: true, from: null, to, title: m.title }; } return { updated: false, from: null, to: null, title: payload.name }; }
  if (method === 'selectServer') {
    fixture.state.server = fixture.serverMap[payload.id]; fixture.state.logs = [];
    fixture.state.servers.forEach(e => { e.active = e.id === payload.id; });
  }
  if (method === 'getServerDashboard') {
    const response = clone(fixture.dashboard[payload.id]);
    if (fixture.holdDashboard === payload.id) { fixture.holdDashboard = null; await new Promise(resolve => { fixture.held = { resolve }; }); }
    return response;
  }
  if (method === 'listSnapshots') { const sid = fixture.state.server.id; const prefs = fixture.dashboard[sid]?.hostingPrefs; const snapId = sid + '-backup'; return [{ id: snapId, current: true, bytes: 1024, fileCount: 2, pinned: Boolean(prefs?.pinnedSnapshots?.includes(snapId)), manual: Boolean(prefs?.manualSnapshots?.includes(snapId)) }]; }
  if (method === 'createSnapshot') fixture.state.server.snapshotId += '-new';
  if (method === 'saveAppHostingPrefs') { fixture.state.appPrefs = { ...(fixture.state.appPrefs || {}), ...payload }; return clone(fixture.state.appPrefs); }
  if (method === 'saveServerHostingPrefs') {
    const d = fixture.dashboard[payload.id];
    if (d) {
      const next = { ...d.hostingPrefs };
      if (typeof payload.autoStart === 'boolean') {
        next.autoStart = payload.autoStart;
        if (payload.autoStart) { for (const [oid, od] of Object.entries(fixture.dashboard)) if (oid !== payload.id && od.hostingPrefs) od.hostingPrefs.autoStart = false; }
        for (const s of fixture.state.servers) s.autoStart = payload.autoStart ? s.id === payload.id : (s.id === payload.id ? false : s.autoStart);
      }
      if (typeof payload.autoRestartOnCrash === 'boolean') next.autoRestartOnCrash = payload.autoRestartOnCrash;
      if (Number.isSafeInteger(payload.backupRetentionCount)) next.backupRetentionCount = payload.backupRetentionCount;
      if (payload.clearBackupMirrorDir) next.backupMirrorDir = null;
      d.hostingPrefs = next;
      if (fixture.serverMap[payload.id]) fixture.serverMap[payload.id].hostingPrefs = clone(next);
    }
    return clone(d?.hostingPrefs);
  }
  if (method === 'pickBackupMirrorDir') { const d = fixture.dashboard[payload.id]; const dir = fixture.pickedMirrorDir ?? 'C:\\fixture\\mirror'; if (d && dir) { d.hostingPrefs.backupMirrorDir = dir; if (fixture.serverMap[payload.id]) fixture.serverMap[payload.id].hostingPrefs = clone(d.hostingPrefs); } return dir ? { backupMirrorDir: dir } : null; }
  if (method === 'mirrorLatestBackup') return clone(fixture.mirrorResult ?? { filename: 'fixture-backup.zip', bytes: 1024, path: 'C:\\fixture\\mirror\\fixture-backup.zip' });
  if (method === 'pinSnapshot') {
    const sid = fixture.state.server?.id; const d = sid ? fixture.dashboard[sid] : null;
    if (d) {
      const set = new Set(d.hostingPrefs.pinnedSnapshots || []);
      if (payload.pinned && !set.has(payload.snapshotId) && set.size >= 2) throw new Error('You can pin up to 2 backups — SeedHost keeps at most 3 per server. Unpin one first.');
      if (payload.pinned) set.add(payload.snapshotId); else set.delete(payload.snapshotId);
      d.hostingPrefs.pinnedSnapshots = [...set];
      if (fixture.serverMap[sid]) fixture.serverMap[sid].hostingPrefs = clone(d.hostingPrefs);
    }
    return { snapshotId: payload.snapshotId, pinned: Boolean(payload.pinned) };
  }
  if (method === 'listCrashReports') return clone(fixture.crashReports?.[payload.id] ?? []);
  if (method === 'readCrashReport') return clone(fixture.crashReportDetail?.[payload.filename] ?? { filename: payload.filename, text: '---- Minecraft Crash Report ----', diagnosis: { category: 'unknown', headline: 'Unknown crash', suggestion: 'Inspect logs', description: '', exception: null, suspectedMods: [] } });
  if (method === 'getPlayerHead') return { dataUrl: null, source: 'fallback' };
  if (method === 'manageOperator') {
    const d = fixture.dashboard[payload.id];
    if (d?.playerLists) {
      if (payload.action === 'op' && !d.playerLists.ops.some(o => o.name === payload.name)) d.playerLists.ops.push({ name: payload.name, level: 4 });
      if (payload.action === 'deop') d.playerLists.ops = d.playerLists.ops.filter(o => o.name !== payload.name);
    }
    return { ok: true };
  }
  if (method === 'probeTickHealth') return clone(fixture.dashboard[payload.id]?.tickHealth ?? { status: 'offline', tps: null, mspt: null, lastSampledAt: null, overloadCount: 0, lastOverloadMs: null, source: null });
  if (method === 'searchModpacks') return clone(fixture.modpackSearch ?? { hits: [], total: 0, sort: payload?.sort || 'downloads' });
  if (method === 'pickMrpack') return clone(fixture.pickedMrpack ?? null);
  if (method === 'createServerFromMrpack') return { id: 'mrpack-server', name: payload.name };
  if (method === 'exportClientMrpack') return { path: 'C:\\fixture\\client-pack.mrpack', fileCount: 1 };
  if (method === 'listUpgradeVersions') return clone(fixture.upgradeVersions ?? { loader: payload.loader || 'fabric', current: '1.21.1', versions: [{ id: '1.21.4', test: false, relation: 'newer' }, { id: '1.21.1', test: false, relation: 'current' }, { id: '1.20.1', test: false, relation: 'older' }] });
  if (method === 'previewServerUpgrade') return clone(fixture.upgradePreview ?? { currentLoader: 'fabric', currentGameVersion: '1.21.1', targetLoader: payload.targetLoader || 'fabric', targetGameVersion: payload.targetGameVersion, compatibleCount: 0, upgradableCount: 0, incompatibleCount: 0, manualCount: 0, mods: [] });
  if (method === 'upgradeServer') return clone(fixture.upgradeResult ?? { upgraded: true, backupSnapshotId: 'pre-upgrade-backup', targetGameVersion: payload.targetGameVersion });
  if (method === 'listFriends') return clone(fixture.friends ?? (fixture.state.relay ? { members: [{name:'Fixture owner',fingerprint:fixture.state.deviceId,you:true}],canManage:true,owner:fixture.state.deviceId,custody:'unknown',holder:null } : { members: [], custody: 'unknown', holder: null }));
  if (method === 'publicAddressStatus') return fixture.publicStatus ?? { state: 'off', address: null, detail: 'needs-always-on' };
  if (method === 'playitStatus') return { state: 'unconnected' };
  if (method === 'alwaysOnStatus') return { running: false };
  if (method === 'updateStatus' || method === 'updateCheck' || method === 'updateDownload' || method === 'updateInstall') {
    // Scriptable update seam: fixture.updateBusy simulates a running operation (badge "Checking…"),
    // fixture.updateDone marks a completed check, and fixture.updateState overrides/drives available/staged flows.
    const base = { current: '0.5.0-test', packaged: false, platform: 'win32', checkedAt: null, latest: null, upToDate: false, error: null, busy: null, downloading: null, staged: null };
    if (method === 'updateCheck') fixture.updateDone = true;
    if (method === 'updateDownload' && fixture.updateState?.latest) {
      const latest = fixture.updateState.latest;
      fixture.updateState = { ...fixture.updateState, busy: null, downloading: null, staged: { version: latest.version, tag: latest.tag || ('v' + latest.version), directory: '/fixture/updates/' + latest.version, payloadRoot: '/fixture/updates/' + latest.version + '/staged', mode: latest.mode || 'package' } };
    }
    if (fixture.updateState) return clone({ ...base, ...fixture.updateState });
    if (fixture.updateBusy) return { ...base, busy: 'checking' };
    if (fixture.updateDone) return { ...base, checkedAt: new Date().toISOString(), upToDate: true };
    return base;
  }
  if (method === 'managePlayer') {
    const d = fixture.dashboard[payload.id];
    if (d) {
      if (payload.action === 'kick') { d.players.sample = d.players.sample.filter(p => p.name !== payload.name); d.players.online = d.players.sample.length; }
      if (payload.action === 'ban') {
        d.players.sample = d.players.sample.filter(p => p.name !== payload.name); d.players.online = d.players.sample.length;
        if (d.playerLists) {
          d.playerLists.banned = d.playerLists.banned.filter(b => b.name.toLowerCase() !== payload.name.toLowerCase());
          d.playerLists.banned.push({ name: payload.name, uuid: '', reason: payload.reason || 'Banned by an operator.' });
        }
      }
      if (payload.action === 'pardon' && d.playerLists) d.playerLists.banned = d.playerLists.banned.filter(b => b.name.toLowerCase() !== payload.name.toLowerCase());
      if (payload.action === 'whitelist-add' && d.playerLists && !d.playerLists.whitelist.some(w => w.name.toLowerCase() === payload.name.toLowerCase())) d.playerLists.whitelist.push({ name: payload.name, uuid: '' });
      if (payload.action === 'whitelist-remove' && d.playerLists) d.playerLists.whitelist = d.playerLists.whitelist.filter(w => w.name.toLowerCase() !== payload.name.toLowerCase());
      if (payload.action === 'whitelist-on' || payload.action === 'whitelist-off') d.settings['white-list'] = payload.action === 'whitelist-on';
    }
  }
  if (method === 'leaveGroup') {
    const deleted = fixture.state.server?.id === payload.id && fixture.state.server?.ownership?.state === 'transferred';
    if (!fixture.leaveReadbackMismatch) {
      fixture.state.relay = null;
      fixture.state.pendingGroups = (fixture.state.pendingGroups ?? []).filter(group=>group.fingerprint!==payload.fingerprint);
      if (Array.isArray(fixture.groups)) fixture.groups = fixture.groups.filter(group => group.fingerprint !== payload.fingerprint);
      if (Array.isArray(fixture.checkedGroups)) fixture.checkedGroups = fixture.checkedGroups.filter(group => group.fingerprint !== payload.fingerprint);
      if (deleted) {
        fixture.state.servers = fixture.state.servers.filter(entry=>entry.id!==payload.id);
        delete fixture.serverMap[payload.id];
        const next = fixture.state.servers[0];
        if (next) next.active = true;
        fixture.state.server = next ? fixture.serverMap[next.id] ?? null : null;
      } else {
        fixture.state.server.group = null;
        for (const entry of fixture.state.servers) if(entry.id===payload.id) entry.group = null;
      }
    }
    return {left:true,serverId:payload.id,fingerprint:payload.fingerprint,deleted};
  }
  if (method === 'disbandGroup') {
    const target=fixture.state;
    if (fixture.holdGroupOp) {fixture.groupHeld=true;await new Promise(resolve=>{fixture.heldGroup={resolve};});}
    if (!fixture.disbandReadbackMismatch) target.relay=null;
    return {disbanded:true,serverId:payload.id,fingerprint:payload.fingerprint};
  }
  if (method === 'saveServerSettings') Object.assign(fixture.dashboard[payload.id].settings, payload.settings);
  if (method === 'setBedrock') { fixture.state.server.bedrock = { ...(fixture.state.server.bedrock ?? {}), enabled: payload.enabled, platform: payload.enabled ? 'fabric' : null }; return { serverId: payload.id, enabled: payload.enabled, platform: payload.enabled ? 'fabric' : null }; }
  if (method === 'saveServerSchedule') { const jobs = fixture.dashboard[payload.id].schedules; const schedule = { ...payload.schedule, id: payload.schedule.id || 'job-' + (jobs.length + 1), serverId: payload.id, nextRunAt: null, lastRunAt: null, lastOutcome: null }; const i = jobs.findIndex(j => j.id === schedule.id); if (i >= 0) jobs[i] = schedule; else jobs.push(schedule); return clone(jobs); }
  if (method === 'deleteServerSchedule') { const d = fixture.dashboard[payload.id]; d.schedules = d.schedules.filter(j => j.id !== payload.scheduleId); return clone(d.schedules); }
  if (method === 'runServerSchedule') fixture.dashboard[payload.id].schedules.find(j => j.id === payload.scheduleId).lastOutcome = 'TEST-only ran';
  if (method === 'listServerFiles') { const response = { serverId: payload.id, path: payload.path, entries: payload.path ? [{ name: 'notes.txt', path: 'config/notes.txt', kind: 'file', bytes: 5, editable: true }] : [{ name: 'config', path: 'config', kind: 'directory', bytes: null, editable: false }, { name: 'server.properties', path: 'server.properties', kind: 'file', bytes: 20, editable: true }, { name: 'server.jar', path: 'server.jar', kind: 'file', bytes: 1024, editable: false }] }; if (fixture.holdFiles === payload.id) { fixture.holdFiles = null; await new Promise(resolve => { fixture.heldFiles = { resolve }; }); } return response; }
  if (method === 'readServerFile') return { serverId: payload.id, path: payload.path, text: fixture.files[payload.id + ':' + payload.path]?.text ?? 'motd=fixture\n', hash: fixture.files[payload.id + ':' + payload.path]?.hash ?? 'h1', bytes: 13 };
  if (method === 'writeServerFile') {
    const key = payload.id + ':' + payload.path, previous = fixture.files[key] ?? { text: 'motd=fixture\n', hash: 'h1' };
    fixture.files[key] = { text: payload.text, hash: payload.text === previous.text ? previous.hash : 'h2' };
    return { serverId: payload.id, path: payload.path, hash: fixture.files[key].hash, bytes: payload.text.length, backupFile: 'TEST-only' };
  }
  return undefined;
} });
