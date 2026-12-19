/* Seed Hosting's local renderer. All privileged operations go through the preload bridge. */
'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  let state = null;
  let bridgeReady = false;
  let refreshInFlight = null;
  let pollTimer = null;
  let pendingMethod = null;
  let profileDirty = false;
  let settingsDirty = false;
  let serverKey = null;
  let renderedPeers = null;
  /** Peer fingerprint whose "take the world back" control is waiting for its confirming second click. */
  let pendingWithdraw = null;

  let errorKind = null;
  // Server import (see “Import a server” below): the chosen folder's or .zip's token, and whether it is importing.
  let zipChoice = null, zipImporting = false, zipDragDepth = 0;
  let settingsCategory = 'appearance';

  const busyLabels = {
    listServerVersions: 'Loading Minecraft versions…', discoverJava: 'Checking installed Java…',
    searchSetupMods: 'Searching available mods…', searchMods: 'Searching available mods…',
    listSnapshots: 'Loading backups…', updateCheck: 'Checking for updates…', updateDownload: 'Downloading and verifying the update…', updateInstall: 'Preparing to restart and install the update…',
    importServer: 'Choosing / copying your server…', createSnapshot: 'Saving a backup…',
    chooseServerImport: 'Opening the server picker…',
    chooseServerZip: 'Opening the server .zip…', importServerZip: 'Importing the server .zip…',
    chooseServerFolder: 'Opening the server folder…', importServerFolder: 'Importing the server folder…', clearConsole: 'Clearing the console…', getPlayerHead: 'Loading player skin…',
    saveProfile: 'Saving launch settings…', startGroup: 'Syncing the latest stopped server, acquiring exclusive hosting and starting…', startServer: 'Syncing / acquiring / starting server…', stopServer: 'Stopping server, saving and publishing the latest world…',
    createServer: 'Setting up your world — downloading and checking the official files (and Java, if needed)… this can take a few minutes.', saveOnboarding: 'Saving…',
    configureSimpleProfile: 'Saving Java and memory…', pickJava: 'Checking the Java you chose…', restoreSnapshot: 'Restoring backup…',
    saveGameGateway: 'Saving…', checkGameGateway: 'Testing the player address…', selectServer: 'Switching server…', deleteServer: 'Deleting the server and its backups…',
    sendCommand: 'Sending command…', groupConsoleCommand: 'Sending command to host…', saveSettings: 'Saving preferences…', startPeerListener: 'Starting peer listener…',
    addPeer: 'Saving trusted peer…', sendSnapshot: 'Sending snapshot…', handoff: 'Transferring hosting ownership…',
    cleanUp: 'Freeing up space…', saveRelay: 'Saving…',
    deleteSnapshot: 'Deleting the backup…', scanStorage: 'Checking what can be freed…', freeUpSpace: 'Freeing up space…',
    setUpGroupAddress: 'Setting up the group’s address: sign in to playit.gg and press Approve in the window that opened…',
    syncGroupWorld: 'Getting the group’s latest mods and settings…', joinHostingGroup: 'Joining the group…', claimPendingGroup: 'Setting up the group’s world on this PC…',
    createInviteFor: 'Creating an invitation…', createInviteForGroup: 'Creating an invitation…', disbandGroup: 'Disbanding the group…', removeFriend: 'Removing friend…',
    publishStoppedInitialGroup: 'Sharing the world with the group…', receiveSnapshot: 'Receiving the world…', recoverStopped: 'Recovering the stopped server…',
    recoverStuckHosting: 'Taking the world back…', withdrawDirectHandoff: 'Withdrawing the hand-off…', forceStopServer: 'Force-stopping the server…',
    processExit: 'Finishing up after the server stopped…', managePlayer: 'Updating the player…', saveServerSettings: 'Saving server settings…',
    saveServerSchedule: 'Saving the schedule…', deleteServerSchedule: 'Deleting the schedule…', runServerSchedule: 'Running the scheduled task…',
    setBackupMirrorDir: 'Saving the backup folder…', writeServerFile: 'Saving the file…',
    repairGroupBindings: 'Reconnecting worlds to the group that stores them…',
    publicAddressReapprove: 'Opening playit.gg to approve a new agent…',
    publicAddressReplace: 'Setting up a new address…',
    oldAddressRemove: 'Removing the old address…',
    oldAddressKeep: 'Keeping the old address…',
    removeDisbandedCopy: 'Removing the closed group’s copy…',
    'disbandGroup: taking the world back': 'Taking the world back from the always-on PC before disbanding…',
    groupHandback: 'Handing the group’s world back so anyone in the group can start it…',
    'groupHandback: handing back': 'Handing the group’s world back so anyone in the group can start it…',
    'startGroup: handing back': 'The server didn’t start, so the world is going back to the group…',
    'startGroup: waiting for hand-back': 'Another PC has the world without hosting it. Getting it back from that PC…',
    'groupEdit: waiting for hand-back': 'Another PC has the world without hosting it. Getting it back from that PC before making your change…',
    addMods: 'Adding mods…', removeMod: 'Removing mod…', updateMod: 'Updating mod…', updateAllMods: 'Updating mods…', undoModChange: 'Putting back the mods that last worked…', exportClientPack: 'Exporting the client pack…',
    parkAtRelay: 'Giving the world back to the group…', claimFromRelay: 'Taking over hosting…', checkRelay: 'Checking the always-on PC…',
    saveModTarget: 'Saving mod compatibility…', installMod: 'Reviewing / installing mod and dependencies…',
    createInvite: 'Creating an invitation code…', createGroupInvite: 'Creating a group invite link…', joinWithInvite: 'Joining the group…',
    alwaysOnEnable: 'Setting up this PC as the always-on PC…', alwaysOnDisable: 'Turning off the always-on PC…', alwaysOnNewCode: 'Making a new code…',
    keepOnlineSet: 'Changing who keeps the group online…', keepOnlineApprove: 'Answering the request to keep the group online…',
    keepOnlineSetUpAddress: 'Setting up the group’s address…', keepOnlineRequests: 'Checking group requests…',
    notify: 'Sending a notification…', notifySettings: 'Reading notification settings…', saveNotifySettings: 'Saving notification settings…',
    pairAlwaysOn: 'Finding your always-on PC and connecting…', publicAddressEnable: 'Setting up your public address…', publicAddressDisable: 'Turning off the public address…', setupFabricMods: 'Installing your mods/plugins and anything they need…',
    saveAppHostingPrefs: 'Saving startup preferences…', saveServerHostingPrefs: 'Saving automation preferences…',
    pickBackupMirrorDir: 'Choosing backup mirror folder…', mirrorLatestBackup: 'Mirroring latest backup to external folder…', pinSnapshot: 'Updating backup pin…',
    listCrashReports: 'Scanning crash reports…', readCrashReport: 'Reading crash report…', manageOperator: 'Updating operator permissions…',
    probeTickHealth: 'Checking server TPS…', searchModpacks: 'Searching Modrinth modpacks…', pickMrpack: 'Inspecting .mrpack file…',
    createServerFromMrpack: 'Installing modpack — downloading server files, loader, Java, and mods… this can take a few minutes.',
    exportClientMrpack: 'Exporting Modrinth .mrpack for friends…', previewServerUpgrade: 'Checking mod compatibility for upgrade…',
    upgradeServer: 'Switching version: backup, mods, then a test start… this can take a few minutes.', listUpgradeVersions: 'Loading Minecraft versions…',
    previewOptimize: 'Checking this PC and the server…', optimizeServer: 'Optimizing: backup, measure, tune, test start… this can take a few minutes.', undoOptimize: 'Undoing Optimize…',
    renameServer: 'Renaming the server…', setServerIcon: 'Saving server photo…', setWindowTheme: 'Updating theme…', setBedrock: 'Changing Bedrock players…', leaveGroup: 'Leaving the group…',
    resetWorld: 'Backing up and resetting the world…', 'resetWorld: backing up the world': 'Saving a backup before resetting the world…', 'resetWorld: removing old world': 'Replacing the world map…',
    setGroupMembersCanReset: 'Saving group world-reset setting…',
    moveServerFiles: 'Moving this server’s files and backups…',
    sharedInstallLocation: 'Checking storage location and free space…',
    serverMoveInfo: 'Checking server size and drive space…',
    pickServerLocation: 'Checking the chosen folder…',
  };
  // Stop's own steps, named while the user waits (the backend reports the step it is on).
  const stopStepLabels = {
    'stopServer: stopping': 'Minecraft is saving the world…',
    'stopServer: saving': 'Making a safety copy of the world…',
    'stopServer: publishing': 'Sending the world to the group…',
    'stopServer: retrying publication': 'Sending the world to the group…',
  };
  let relayStatus = null;
  let renameServerId = null; // the world the open rename form belongs to; switching worlds closes the form
  let renameAllowed = false, renameOwnerDenied = false, renameCancelPending = false;
  const trackedCall = (method, payload) => window.seedLoading ? window.seedLoading.run(busyLabels[method] || 'Working…', () => window.seedhost.call(method, payload)) : window.seedhost.call(method, payload);
  let relayStatusError = null;
  let relayContext = null;
  let relayRequest = 0;
  function currentRelayContext() {
    const relay = state?.relay;
    const peer = state?.peers?.find(p => p.fingerprint === relay?.fingerprint);
    return relay ? JSON.stringify([state.deviceId, state.server?.id ?? null, relay, peer ?? null]) : null;
  }
  function syncRelayContext() {
    const context = currentRelayContext();
    if (context !== relayContext) {
      relayContext = context; relayRequest++;
      relayStatus = null; relayStatusError = null;
      // A world/relay switch invalidates the cached projection: refetch quietly so the current holder's
      // join address is shown without waiting for a manual check. A→B→A refetches again.
      if (context) void checkRelay(false);
    }
    return context;
  }
  // The holder/join projection is only as fresh as the last read: a take-over on another PC changes nothing in
  // this PC's state, so the cached read would keep saying "waiting on the always-on PC" (and hide the live join
  // address) until someone pressed Check status. Re-read it quietly while the Multi-host card, or a card that
  // reports another member's holder, is on screen. Hidden windows, busy mutations and groupless worlds never poll.
  const RELAY_POLL_MS = 8000;
  let relayPoll = null;
  function relayStatusVisible() {
    if (document.hidden || !state?.relay) return false;
    if ($('peers-panel') && !$('peers-panel').hidden) return true;
    const ownership = state?.server?.ownership;
    return Boolean(state?.server?.group && ownership && ownership.owner && ownership.owner !== state.deviceId && !['owned', 'hosting'].includes(ownership.state));
  }
  function startRelayPoll() {
    if (relayPoll) return;
    relayPoll = setInterval(() => {
      if (!bridgeReady || document.hidden || !state?.relay || isBusy()) return;
      if (!relayStatusVisible()) return;
      void checkRelay(false);
    }, RELAY_POLL_MS);
  }
  const TIMEOUT_MIN = 5, TIMEOUT_MAX = 3600;
  const isBusy = () => Boolean(pendingMethod || state?.busy);
  const isStopped = () => !state?.server || (!state.server.processAlive && ['offline', 'failed'].includes(state.server.state));
  const isHosting = () => state?.server?.ownership?.state === 'hosting';
  const ownsServer = () => {
    const ownership = state?.server?.ownership;
    return Boolean(ownership && typeof ownership === 'object' && ownership.state === 'owned' && ownership.owner === state.deviceId);
  };
  // Every member edits a group world like its owner: a stopped copy this PC doesn't hold is checked out of the
  // always-on PC, changed and shared again in one step (the backend does that). Only another PC holding the world
  // blocks shared edits, and the backend re-checks that itself; this only explains it before anyone clicks.
  const groupCopy = () => {
    const ownership = state?.server?.ownership;
    return Boolean(state?.server?.group && ownership && ownership.state === 'transferred' && ownership.owner !== state.deviceId);
  };
  const groupEditBlocker = () => {
    if (!groupCopy() || !relayStatus || !state?.relay) return null;
    const me = state.deviceId, pin = state.relay.fingerprint;
    if (relayStatus.state === 'offered' && relayStatus.pendingTarget && relayStatus.pendingTarget !== me) return `${relayStatus.pendingName || 'Another member'} is taking the group’s world right now — try again in a moment.`;
    // Only a PC that is really hosting blocks a change. A PC that holds the world without hosting it (a Start that
    // failed or got stuck, an unfinished change) is asked for it back by the change itself, so nothing is disabled.
    if (relayStatus.state === 'transferred' && relayStatus.owner && relayStatus.owner !== me && relayStatus.owner !== pin && relayStatus.hosting) {
      return `${relayStatus.ownerName || 'Another member'} is hosting right now — try again when they stop.`;
    }
    return null;
  };
  /** A non-blocking note while another PC holds the world without hosting it: say what a change will do first. */
  const groupHeldNote = () => {
    if (!groupCopy() || !relayStatus || !state?.relay || relayStatus.hosting) return null;
    const me = state.deviceId, pin = state.relay.fingerprint;
    if (relayStatus.state !== 'transferred' || !relayStatus.owner || relayStatus.owner === me || relayStatus.owner === pin) return null;
    return `${relayStatus.ownerName || 'Another member'}’s PC has the world right now but isn’t hosting it. A change you make here gets the world back from that PC first, which can take a few seconds.`;
  };
  const sharedEditable = () => ownsServer() || (groupCopy() && !groupEditBlocker());
  // A copy this PC doesn't hold goes stale when another member changes the world: fetch the newest revision once
  // per revision (replication only, never custody) so the mod list, settings and client pack match the group's.
  let groupSyncTried = null;
  function syncStaleGroupCopy() {
    const server = state?.server;
    if (!bridgeReady || isBusy() || !server || !groupCopy() || !isStopped() || !relayStatus?.snapshotId || relayStatus.snapshotId === server.snapshotId) return;
    const key = `${server.id}:${relayStatus.snapshotId}`;
    if (groupSyncTried === key) return;
    groupSyncTried = key;
    void window.seedhost.call('syncGroupWorld').then(result => { if (result?.updated) void refresh(); }, () => undefined);
  }
  const canSnapshot = () => bridgeReady && !isBusy() && Boolean(state?.server) && !state.server.modInstallError && isStopped() && ownsServer();
  const pendingOffer = () => {
    const ownership = state?.server?.ownership;
    return ownership?.state === 'offered' && ownership.owner === state.deviceId ? ownership.offer : null;
  };
  const formatEndpoint = (host, port) => `${String(host).includes(':') ? `[${host}]` : host}:${port}`;
  // Electron wraps main-process errors as "Error invoking remote method 'seedhost:call': Error: <reason>"; show the reason.
  const errorMessage = (error) => (typeof error?.message === 'string' ? error.message : String(error)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
  const ACTION_FAILURES = {
    createServer: 'Couldn’t create the server', importServer: 'Couldn’t import the server', importServerZip: 'Couldn’t import the server .zip', importServerFolder: 'Couldn’t import the server', startServer: 'Couldn’t start the server',
    forceStopServer: 'Couldn’t confirm the server stopped', stopServer: 'Couldn’t stop the server', createSnapshot: 'Couldn’t save a backup', restoreSnapshot: 'Couldn’t restore the backup',
    saveProfile: 'Couldn’t save the launch settings', configureSimpleProfile: 'Couldn’t save Java and memory', pickJava: 'Couldn’t use that Java',
    saveSettings: 'Couldn’t save your settings', saveRelay: 'Couldn’t save the relay', addPeer: 'Couldn’t save the trusted peer',
    sendSnapshot: 'Couldn’t send the snapshot', handoff: 'Couldn’t hand off hosting', sendCommand: 'Couldn’t send the command', groupConsoleCommand: 'Couldn’t send the command',
    startPeerListener: 'Couldn’t start the listener', cleanUp: 'Couldn’t free up space', addMods: 'Couldn’t add the mods',
    deleteSnapshot: 'Couldn’t delete the backup', scanStorage: 'Couldn’t check what can be freed', freeUpSpace: 'Couldn’t free up space',
    removeMod: 'Couldn’t remove the mod', updateMod: 'Couldn’t update the mod', updateAllMods: 'Couldn’t update the mods', undoModChange: 'Couldn’t undo the mod change', exportClientPack: 'Couldn’t export the client pack', installMod: 'Couldn’t install the mod',
    saveModTarget: 'Couldn’t save mod compatibility', createInvite: 'Couldn’t create an invitation', createGroupInvite: 'Couldn’t create a group invite link', joinWithInvite: 'Couldn’t join the group',
    parkAtRelay: 'Couldn’t give the world back to the group', claimFromRelay: 'Couldn’t take over hosting', saveOnboarding: 'Couldn’t save your setup progress',
    saveGameGateway: 'Couldn’t save the player address', checkGameGateway: 'Couldn’t test the player address', recoverStopped: 'Couldn’t recover ownership',
    selectServer: 'Couldn’t switch servers', deleteServer: 'Couldn’t delete the server', managePlayer: 'Couldn’t manage the player',
    saveServerSchedule: 'Couldn’t save the schedule', deleteServerSchedule: 'Couldn’t delete the schedule', runServerSchedule: 'Couldn’t run the schedule',
    alwaysOnEnable: 'Couldn’t make this the always-on PC', alwaysOnDisable: 'Couldn’t turn off the always-on PC', alwaysOnNewCode: 'Couldn’t make a new code',
    keepOnlineSet: 'Couldn’t change who keeps the group online', keepOnlineApprove: 'Couldn’t answer the request',
    keepOnlineSetUpAddress: 'Couldn’t set up the group’s address', keepOnlineRequests: 'Couldn’t check group requests',
    pairAlwaysOn: 'Couldn’t connect to the always-on PC', publicAddressEnable: 'Couldn’t set up the public address', publicAddressDisable: 'Couldn’t turn off the public address', setupFabricMods: 'Couldn’t install the mods/plugins',
    saveAppHostingPrefs: 'Couldn’t save startup preferences', saveServerHostingPrefs: 'Couldn’t save server automation preferences',
    pickBackupMirrorDir: 'Couldn’t set the backup mirror folder', mirrorLatestBackup: 'Couldn’t mirror the backup', pinSnapshot: 'Couldn’t update the backup pin',
    listCrashReports: 'Couldn’t read crash reports', readCrashReport: 'Couldn’t open the crash report', manageOperator: 'Couldn’t update operator permissions',
    probeTickHealth: 'Couldn’t check server tick health', searchModpacks: 'Couldn’t search modpacks', pickMrpack: 'Couldn’t inspect the .mrpack file',
    createServerFromMrpack: 'Couldn’t install the modpack', exportClientMrpack: 'Couldn’t export the .mrpack',
    previewServerUpgrade: 'Couldn’t check upgrade compatibility', upgradeServer: 'Couldn’t switch version',
    previewOptimize: 'Couldn’t check optimization plan', optimizeServer: 'Couldn’t optimize the server', undoOptimize: 'Couldn’t undo optimization',
    startGroup: 'Couldn’t start the shared world', leaveGroup: 'Couldn’t leave the group',
    moveServerFiles: 'Couldn’t move this server’s files',
    disbandGroup: 'Couldn’t disband the group', checkRelay: 'Couldn’t check the always-on PC',
    recoverStuckHosting: 'Couldn’t recover the shared world', withdrawDirectHandoff: 'Couldn’t withdraw the hand-off',
    renameServer: 'Couldn’t rename the server', setServerIcon: 'Couldn’t save server photo', setBedrock: 'Couldn’t change Bedrock players',
    resetWorld: 'Couldn’t reset the world', setGroupMembersCanReset: 'Couldn’t update the world-reset setting',
  };
  // Stop is the one action that both stops the process and hands the world to the always-on PC. When the hand-off
  // step fails after the world was already stopped and saved, the app must say exactly that and keep a retry within
  // reach, instead of reporting a failed stop that "changed nothing".
  const PUBLISH_PENDING = /Press Stop again to retry the hand-off|GROUP_PUBLISH_PENDING/i;
  let publishPending = null;
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  // Keyed list reconciliation: reuses unchanged DOM nodes in place (preserving images, open menus, focus, and animations).
  function reconcileKeyed(list, entries, emptyNodeFactory = null) {
    if (!list) return;
    if (!entries.length) {
      if (!emptyNodeFactory) { if (list.childElementCount) list.replaceChildren(); return; }
      const emptySpec = emptyNodeFactory();
      if (list.childElementCount !== 1 || list.firstElementChild.dataset.itemKey || list.firstElementChild.textContent !== emptySpec.textContent) {
        list.replaceChildren(emptySpec);
      }
      return;
    }
    const existing = new Map();
    for (const node of list.children) if (node.dataset.itemKey) existing.set(node.dataset.itemKey, node);
    const keep = new Set();
    const nodes = entries.map(entry => {
      const prev = existing.get(entry.key);
      if (prev && prev.dataset.itemSig === entry.sig) { keep.add(prev); return prev; }
      const fresh = entry.build(prev);
      fresh.dataset.itemKey = entry.key;
      fresh.dataset.itemSig = entry.sig;
      keep.add(fresh);
      return fresh;
    });
    for (const node of [...list.children]) if (!keep.has(node)) node.remove();
    nodes.forEach((node, index) => { if (list.children[index] !== node) list.insertBefore(node, list.children[index] ?? null); });
  }
  const setLed = (id, kind) => { $(id).className = kind ? `led led-${kind}` : 'led'; };
  const PROCESS_LABELS = { offline: 'Stopped', failed: 'Failed', running: 'Running', starting: 'Starting', stopping: 'Stopping' };
  const serverStatusDot = Object.assign(document.createElement('span'), { className: 'status-dot' }); serverStatusDot.setAttribute('aria-hidden', 'true');
  // The header's kind line: "Java server · Fabric 1.21.1" (sentence case, from the detected loader and version).
  const LOADER_NAMES = { vanilla: 'Vanilla', fabric: 'Fabric', quilt: 'Quilt', forge: 'Forge', neoforge: 'NeoForge', paper: 'Paper', purpur: 'Purpur' };
  function serverKindLine(server) {
    if (!server) return 'Java server';
    const target = server.modTarget || {}, loader = LOADER_NAMES[target.loader] || (typeof target.loader === 'string' && target.loader ? target.loader : null);
    const version = typeof target.gameVersion === 'string' && target.gameVersion ? target.gameVersion : null;
    const detail = [loader, version].filter(Boolean).join(' ');
    return detail ? `Java server · ${detail}` : 'Java server';
  }
  // Opens every page / settings category that contains a control, so focus and errors land on something visible.
  let selectPage = () => {};
  let selectCategory = () => {};
  function revealElement(node) {
    const tabs = [];
    for (let n = node; n; n = n.parentElement) if (n.getAttribute?.('role') === 'tabpanel' && n.hidden) tabs.unshift(n.getAttribute('aria-labelledby'));
    for (const id of tabs) {
      if (id.startsWith('settings-cat-')) selectCategory(id.slice('settings-cat-'.length));
      else selectPage(id.replace(/-tab$/, ''));
    }
    for (let n = node.parentElement; n; n = n.parentElement) if (n.tagName === 'DETAILS' && !n.open) n.open = true;
  }

  function showError(message, kind = 'action') {
    // A failed background state read ('state') is shown but never sounded; the same message re-shown is one event.
    const repeated = !$('error-banner').hidden && $('error-text').textContent === message;
    errorKind = kind;
    $('error-text').textContent = message;
    $('error-banner').hidden = false;
    if ($('setup-dialog').open) { $('setup-error').textContent = message; $('setup-error').hidden = false; }
    if (kind !== 'state' && !repeated) window.seedSounds?.action('errorShown');
    window.seedModSafety?.render(state, typeof modsEditable === 'function' ? !modsEditable() : isBusy());
  }

  const setupSteps = ['server', 'address', 'runtime', 'friends', 'ready'];
  const DEFAULT_SERVER_NAME = 'My Minecraft server';
  const RECENT_RELEASES = 10;

  let setupDraft = null;
  // Set when the user edits a new-world field; automatic defaults (latest version, memory) never count as typing.
  let setupDraftEdited = false;
  // null is a new-world draft; never substitute the selected existing server.
  let setupServerId = null;
  let setupGeneration = 0;
  const setupServer = () => setupServerId !== null && state?.server?.id === setupServerId ? state.server : null;
  const setupProgress = () => setupServerId === null ? state?.newServerOnboarding || (!state?.server ? state?.onboarding : null) : state?.server?.id === setupServerId ? state.onboarding : null;
  let setupAutoChecked = false;
  let setupReturnFocus = null;
  let setupMetadataLoading = false;
  let setupMetadataLoaded = false;
  let setupJava = [];
  let setupReleases = [];
  let setupLatest = '';
  let setupMode = 'choose';
  let setupCustomJavaDirty = false;
  // Display only the supported single-token prefix. The core validator is authoritative on save.
  const customJvmNames = new Set(['UseG1GC', 'UseZGC', 'UseShenandoahGC', 'UseParallelGC', 'UseSerialGC', 'MaxGCPauseMillis', 'DisableExplicitGC', 'AlwaysPreTouch', 'UseStringDeduplication', 'ParallelRefProcEnabled', 'UnlockExperimentalVMOptions', 'UnlockDiagnosticVMOptions', 'G1NewSizePercent', 'G1MaxNewSizePercent', 'G1HeapRegionSize', 'G1ReservePercent', 'G1HeapWastePercent', 'G1MixedGCCountTarget', 'InitiatingHeapOccupancyPercent', 'G1MixedGCLiveThresholdPercent', 'G1RSetUpdatingPauseTimePercent', 'SurvivorRatio', 'PerfDisableSharedMem', 'MaxTenuringThreshold', 'ParallelGCThreads', 'ConcGCThreads', 'UseNUMA', 'UseNUMAInterleaving']);
  function profileCustomJavaArgs(server = state?.server) {
    const args = server?.profile?.args || [];
    const end = args.findIndex(arg => !arg.startsWith('-') || ['-jar', '-cp', '-classpath', '--class-path', '-p', '--module-path', '-m', '--module', '--'].includes(arg) || /^(?:--class-path|--module-path|--module)=/.test(arg));
    return args.slice(0, end < 0 ? args.length : end).filter(arg => {
      const property = /^-D([A-Za-z0-9_.-]{1,128})=(.*)$/.exec(arg);
      if (property) return property[1] === 'java.awt.headless' || !/^(?:java|javax|jdk|sun)\./i.test(property[1]);
      const flag = /^-XX:(?:[+-]([A-Za-z][A-Za-z0-9]{0,63})|([A-Za-z][A-Za-z0-9]{0,63})=([A-Za-z0-9.+-]{1,64}))$/.exec(arg);
      return Boolean(flag && customJvmNames.has(flag[1] || flag[2])) || /^(?:-ea|-da|-server|-Xss\d+[kKmMgG])$/.test(arg);
    });
  }
  $('setup-custom-java-args').addEventListener('input', () => { setupCustomJavaDirty = true; $('setup-custom-java-args').removeAttribute('aria-invalid'); });
  const defaultSetup = () => ({ step: 'server', dismissed: false, completed: false, skipped: [], draft: { name: DEFAULT_SERVER_NAME, loader: 'vanilla', gameVersion: '', memoryMiB: 2048 } });
  const setupPrepared = () => Boolean(setupServer()?.profile?.executable && setupServer().profile.args?.length && !setupServer().modInstallError);
  const formatMemory = (mib) => mib % 1024 === 0 ? `${mib / 1024} GB` : `${(mib / 1024).toFixed(1)} GB`;
  const formatBytes = (bytes) => bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(1)} GB` : bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  function profileMemoryMiB(server = state?.server) {
    const flag = server?.profile?.args?.find(arg => /^-Xmx\d+[mMgG]$/.test(arg));
    const match = flag && /^-Xmx(\d+)([mMgG])$/.exec(flag);
    return match ? Number(match[1]) * (match[2].toLowerCase() === 'g' ? 1024 : 1) : null;
  }
  // Keep unusual imported values exact. Opening the guide never rewrites the launch profile.
  // The slider ends at this PC's memory (state.system); dashboard.js owns the shared memory guide and zone colours.
  const SETUP_MEMORY_HELP = '512 MiB–64 GB · 2–4 GB suits most small groups. Save changes to apply; nothing starts automatically.';
  const setupMemoryGuide = () => window.seedDashboard.memory.guide(state?.system);
  function applySetupMemoryLimit() {
    const slider = $('setup-runtime-memory'), max = String(setupMemoryGuide().max);
    if (slider.max !== max) slider.max = max;
  }
  function fillMemory(id, selected) {
    applySetupMemoryLimit();
    $(id).step = Number.isSafeInteger(selected) && selected % 512 !== 0 ? '1' : '512';
    $(id).value = String(Number.isSafeInteger(selected) ? selected : 2048);
    renderMemoryValue();
  }
  function renderMemoryValue() {
    applySetupMemoryLimit();
    const slider = $('setup-runtime-memory'), ram = window.seedDashboard.memory, guide = setupMemoryGuide();
    const memory = Number(slider.value);
    const min = Number(slider.min) || 512, max = guide.max;
    const pct = Math.max(0, Math.min(100, ((memory - min) / (max - min)) * 100));
    slider.style.setProperty('--range-pct', pct.toFixed(1) + '%');
    const zone = ram.paint(slider, $('setup-memory-zone'), guide, memory);
    const label = `${formatMemory(memory)} (${memory.toLocaleString()} MiB)`;
    $('setup-memory-value').textContent = label;
    slider.setAttribute('aria-valuetext', zone ? `${label}, ${ram.zoneName(zone).toLowerCase()}` : label);
    const help = ram.help(guide);
    $('setup-memory-help').textContent = help ? `${help} Save changes to apply; nothing starts automatically.` : SETUP_MEMORY_HELP;
    const presets = document.querySelector('.ram-presets[data-ram-target="setup-runtime-memory"]');
    if (presets) for (const btn of presets.querySelectorAll('button[data-ram]')) btn.classList.toggle('is-selected', Number(btn.dataset.ram) === memory);
  }
  $('setup-runtime-memory').addEventListener('input', renderMemoryValue);
  document.querySelector('.ram-presets[data-ram-target="setup-runtime-memory"]')?.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-ram]');
    if (!btn || btn.disabled || $('setup-runtime-memory').disabled) return;
    $('setup-runtime-memory').step = '512';
    $('setup-runtime-memory').value = btn.dataset.ram;
    renderMemoryValue();
  });
  // Tiles and chips are the visible controls. Each hidden <select> stays the single form value the guide
  // reads and validates; picks flow into it and programmatic changes flow back onto the tiles.
  function syncBridges() {
    for (const group of document.querySelectorAll('[data-bridge]')) {
      const select = $(group.dataset.bridge);
      if (group.classList.contains('chip-options')) {
        const options = [...select.options];
        const signature = JSON.stringify(options.map((option) => [option.value, option.textContent]));
        if (group.dataset.signature !== signature) {
          group.dataset.signature = signature;
          group.replaceChildren(...options.map((option) => {
            const [size, note] = option.textContent.split(' · ');
            const chip = element('label', 'chip-option');
            const input = element('input');
            input.type = 'radio'; input.name = `${select.id}-choice`; input.value = option.value;
            chip.append(input, element('span', 'chip-value', size));
            if (note) chip.append(element('span', 'chip-note', note));
            return chip;
          }));
        }
      }
      for (const input of group.querySelectorAll('input[type="radio"]')) {
        input.checked = input.value === select.value;
        input.disabled = select.disabled;
      }
    }
  }
  // Live preview of the world being created: it follows every choice and says plainly what is still needed.
  const LOADER_PREVIEW = { vanilla: 'Vanilla', fabric: 'Fabric · mods ready', paper: 'Paper · plugins ready', purpur: 'Purpur · plugins ready', neoforge: 'NeoForge · mods ready', forge: 'Forge · mods ready' };
  function renderWorldPreview() {
    const name = $('setup-name').value.trim();
    $('world-preview-name').textContent = name || 'Untitled world';
    $('world-preview-meta').textContent = [LOADER_PREVIEW[$('setup-loader').value] || 'Vanilla', $('setup-version').value || 'pick a version', 'memory adjustable next'].join(' · ');
    const missing = [!name && 'a name', !$('setup-version').value && 'a version'].filter(Boolean);
    $('world-preview-ready').textContent = missing.length ? 'Still needed: ' + missing.join(', ') : 'Ready to create ✓';
    $('world-preview-ready').classList.toggle('is-ready', !missing.length);
  }
  for (const id of ['setup-name', 'setup-loader', 'setup-version']) {
    for (const type of ['input', 'change']) $(id).addEventListener(type, renderWorldPreview);
  }
  // Name ideas live in server-names.js (one list to edit); a suggestion is never one of this PC's world names.
  $('setup-random-name').addEventListener('click', () => {
    if ($('setup-random-name').disabled || !window.seedServerNames) return;
    const next = window.seedServerNames.suggest((state?.servers || []).map(server => server.name), $('setup-name').value);
    $('setup-name').value = next;
    $('setup-name').removeAttribute('aria-invalid');
    $('setup-name').dispatchEvent(new Event('input', { bubbles: true }));
    $('setup-random-name').classList.remove('is-rolling');
    void $('setup-random-name').offsetWidth; // Restart the roll animation.
    $('setup-random-name').classList.add('is-rolling');
  });

  for (const group of document.querySelectorAll('[data-bridge]')) {
    const select = $(group.dataset.bridge);
    group.addEventListener('change', (event) => {
      if (event.target.type !== 'radio' || select.disabled) return;
      select.value = event.target.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    select.addEventListener('change', syncBridges);
  }
  function setupWorldChoices() {
    // Only non-default choices are written, so a default draft stays readable by older versions.
    const seed = $('setup-seed').value.trim(), hardcore = $('setup-hardcore').checked, difficulty = $('setup-difficulty').value;
    return {
      ...(seed && seed.length <= 128 && !/[\x00-\x1f\x7f]/.test(seed) && !/[\ud800-\udfff]/u.test(seed) ? { seed } : {}),
      ...($('setup-type').value !== 'normal' ? { worldType: $('setup-type').value } : {}),
      ...(hardcore ? { hardcore: true } : difficulty !== 'easy' ? { difficulty } : {}),
    };
  }
  function setupPayload() {
    return { step: setupDraft.step, dismissed: setupDraft.dismissed, completed: setupDraft.completed, ...(setupDraft.friendsConfigured ? { friendsConfigured: setupDraft.friendsConfigured } : {}), skipped: [...setupDraft.skipped], draft: { name: $('setup-name').value, loader: $('setup-loader').value, gameVersion: $('setup-version').value, memoryMiB: Number($('setup-runtime-memory').value), ...setupWorldChoices() } };
  }
  function renderVersions() {
    const selected = $('setup-version').value || setupDraft?.draft.gameVersion || '';
    const showAll = $('setup-all-versions').checked;
    const ids = setupReleases.map(v => v.id);
    const shown = showAll ? ids : ids.slice(0, RECENT_RELEASES);
    if (selected && !shown.includes(selected)) shown.push(selected);
    const placeholder = element('option', '', setupMetadataLoading && !ids.length ? 'Loading versions…' : 'Choose a version'); placeholder.value = '';
    $('setup-version').replaceChildren(placeholder, ...shown.map(id => { const option = element('option', '', id === setupLatest ? `${id} · latest` : id); option.value = id; return option; }));
    $('setup-version').value = selected || (shown.includes(setupLatest) ? setupLatest : '');
  }
  function stepDone(step) {
    const checks = setupChecks();
    return checks[step] === 'complete' || checks[step] === 'skipped';
  }
  // Configuration alone, without the saved completed flag: the payload asks to complete, so it cannot read its own prior state.
  function setupResolved() {
    const checks = setupChecks();
    return checks.server === 'complete' && checks.runtime === 'complete' && [checks.friends].every(check => check === 'complete' || check === 'skipped');
  }
  // Configured setup, not visited stages. The main process reports the same derivation after persistence.
  function setupChecks() {
    const server = setupServer();
    const relay = server ? state?.relay : null;
    const runtime = server?.modInstallError ? 'unavailable' : setupPrepared() ? 'complete' : 'pending';
    const gatewayConfigured = Boolean(server && (alwaysOnStatus?.running && !alwaysOnStatus.error || state?.gateway?.enabled === true && relay && !state?.gateway?.error));
    const gateway = gatewayConfigured ? 'complete' : setupDraft?.skipped.includes('gateway') ? 'skipped' : state?.gateway?.error || alwaysOnStatus?.error ? 'unavailable' : 'pending';
    return {
      server: server ? 'complete' : 'pending',
      address: state?.publicAgent || playitAgent?.approved ? 'complete' : setupDraft?.skipped.includes('address') ? 'skipped' : 'pending',
      runtime,
      friends: setupDraft?.friendsConfigured || relay ? 'complete' : setupDraft?.skipped.includes('friends') ? 'skipped' : 'pending',
      gateway,
      ready: setupProgress()?.completed && !server?.modInstallError && Boolean(server?.profile?.executable && server.profile.args?.length) && runtime === 'complete' && ['complete', 'skipped'].includes(setupDraft?.friendsConfigured || relay ? 'complete' : setupDraft?.skipped.includes('friends') ? 'skipped' : 'pending') ? 'complete' : 'pending',
    };
  }
  function renderReadySummary() {
    const server = setupServer();
    const java = server?.profile?.executable ? setupJava.find(j => j.executable === server.profile.executable) : null;
    const memory = profileMemoryMiB(server);
    const checks = setupChecks();
    const optional = [checks.friends];
    const rows = [
      [Boolean(server), server ? `Server: ${server.name}` : 'Server: not created yet — go back to “Your server”.'],
      [setupPrepared(), setupPrepared() ? `Runs with ${java ? `Java ${java.major}` : 'your chosen Java'}${memory ? ` and ${formatMemory(memory)} of memory` : ''}.` : server?.modInstallError ? `Java & memory: unavailable until this is repaired — ${server.modInstallError}` : 'Java & memory: not set yet.'],
      [checks.address === 'complete', checks.address === 'complete' && setupAddressValue() ? `Public address: ${setupAddressValue()}` : checks.address === 'complete' ? 'Public address: playit.gg is connected. New worlds get an address automatically.' : checks.address === 'skipped' ? 'Public address: skipped. Turn it on any time from the server’s Join address card.' : 'Public address: not set up yet (optional).'],
      [checks.friends === 'complete', setupDraft?.friendsConfigured === 'request-pending' ? 'Friends: request configured — waiting for them to accept.' : setupDraft?.friendsConfigured === 'accepted' ? 'Friends: accepted and confirmed.' : state?.relay ? `Friends: in group “${state.relay.name}”.` : checks.friends === 'skipped' ? 'Friends: skipped — add them any time from the Friends tab.' : 'Friends: not set up yet — finish the step or explicitly skip it.'],

    ];
    const signature = JSON.stringify(rows);
    if ($('setup-ready-list').dataset.signature === signature) return;
    $('setup-ready-list').dataset.signature = signature;
    $('setup-ready-list').replaceChildren(...rows.map(([done, text]) => { const item = element('li', done ? 'is-done' : '', text); return item; }));
    $('setup-ready-copy').textContent = setupProgress()?.completed && optional.every(check => check === 'complete' || check === 'skipped') ? 'Setup is complete. You can reopen this guide any time from the sidebar.' : 'Finish your server and memory, then send or accept a friend request, or skip Friends. Nothing is falsely marked done.';
  }
  function renderSetup() {
    const blocked = !bridgeReady || isBusy();
    $('nav-setup').disabled = !bridgeReady;
    for (const id of ['create-server-empty', 'import-server-empty', 'setup-open-friends']) $(id).disabled = blocked;
    if (!setupAutoChecked && bridgeReady) {
      setupAutoChecked = true;
      if (!state.server && state.onboarding && !state.onboarding.dismissed && !state.onboarding.completed) queueMicrotask(() => openSetup());
    }
    if (!$('setup-dialog').open || !setupDraft) return;
    const step = setupDraft.step, server = setupServer();
    // The guide never moves the account card: Friends and hosting stay in their own workspaces.
    for (const panel of document.querySelectorAll('[data-setup-panel]')) panel.hidden = panel.dataset.setupPanel !== step;
    for (const button of document.querySelectorAll('[data-setup-step]')) {
      button.setAttribute('aria-current', button.dataset.setupStep === step ? 'step' : 'false');
      button.dataset.done = String(stepDone(button.dataset.setupStep));
      button.dataset.status = setupChecks()[button.dataset.setupStep];
      button.title = { complete: 'Configured', skipped: 'Skipped — you can set this up any time', pending: 'Not set up yet', unavailable: 'Unavailable until the problem is repaired' }[button.dataset.status];
      button.disabled = blocked;
    }
    $('setup-position').textContent = `Step ${setupSteps.indexOf(step) + 1} of ${setupSteps.length}`;
    const choosingWorld = step === 'server' && !server;
    const titles = { choose: state?.servers?.length ? 'Add a server' : 'Welcome to Seed Hosting', create: 'Create a new world', modpack: 'Install a modpack' };
    $('setup-title').textContent = choosingWorld ? titles[setupMode] : 'Setup guide';
    for (const id of ['setup-back', 'setup-later', 'setup-save-close', 'setup-skip', 'setup-unskip', 'setup-next']) $(id).disabled = blocked;
    $('setup-back').hidden = step === 'server' && (setupMode === 'choose' || Boolean(server));
    $('setup-skip').hidden = !['address', 'friends', 'gateway'].includes(step) || setupChecks()[step] === 'complete';
    $('setup-unskip').hidden = !['address', 'friends', 'gateway'].includes(step) || !setupDraft.skipped.includes(step);
    $('setup-next').hidden = step === 'server' && !server;
    $('setup-next').textContent = step === 'ready' ? 'Go to my server' : step === 'server' ? 'Continue' : 'Next';
    $('setup-later').hidden = step === 'ready';
    // Server stage: a plain choice first; the creation or modpack form appears only once the user picks it.
    $('setup-intro').hidden = Boolean(server) || setupMode !== 'choose';
    $('setup-choices').hidden = Boolean(server) || setupMode !== 'choose';
    const minor = Number(/^1[.](\d+)/.exec($('setup-version').value)?.[1] ?? 99);
    for (const option of $('setup-type')?.options ?? []) {
      option.hidden = minor < Number(option.dataset.since ?? (option.value === 'flat' ? 1 : 0));
      if (option.selected && option.hidden) $('setup-type').value = 'normal';
    }
    $('setup-seed').disabled = $('setup-type').disabled = blocked;
    $('setup-create-form').hidden = Boolean(server) || setupMode !== 'create';
    if ($('setup-modpack-form')) $('setup-modpack-form').hidden = Boolean(server) || setupMode !== 'modpack';
    $('setup-name').disabled = blocked || Boolean(server);
    for (const id of ['setup-loader', 'setup-version', 'setup-all-versions', 'setup-create', 'setup-hardcore']) $(id).disabled = blocked || Boolean(server);
    // Hardcore worlds always use Hard difficulty: the choice is locked at Hard while Hardcore is on.
    $('setup-difficulty').disabled = blocked || Boolean(server) || $('setup-hardcore').checked;
    $('setup-existing').hidden = !server;
    $('setup-existing').textContent = server ? `✓ “${server.name}” is ready on this PC. Continue to set up its public address and memory.` : '';
    $('setup-import').disabled = blocked || Boolean(server);
    $('setup-choose-create').disabled = blocked || Boolean(server);
    if ($('setup-choose-modpack')) $('setup-choose-modpack').disabled = blocked || Boolean(server);
    $('setup-choose-join').disabled = blocked;
    // Runtime stage.
    const runtimeLocked = blocked || !server || !isStopped() || !ownsServer() || Boolean(server.modInstallError);
    for (const id of ['setup-runtime-java', 'setup-runtime-memory', 'setup-custom-java-args', 'setup-runtime-pick', 'setup-profile-save']) $(id).disabled = runtimeLocked;
    const setupPresets = document.querySelector('.ram-presets[data-ram-target="setup-runtime-memory"]');
    window.seedDashboard.memory.presets(setupPresets, setupMemoryGuide(), runtimeLocked);
    renderMemoryValue();
    $('setup-runtime-feedback').textContent = !server ? 'Create or import a server first.' : !isStopped() ? 'Stop the server before changing Java or memory.' : !ownsServer() ? 'Ownership is not confirmed on this PC. Recover local ownership or check the group before changing settings.' : server.modInstallError ? server.modInstallError : $('setup-runtime-feedback').textContent || '';
    renderSetupAddress(blocked);
    renderSetupMods(blocked, server);
    renderSetupModpack(blocked, server);
    $('setup-status').textContent = blocked ? busyLabels[pendingMethod || state?.busy] || 'Saving…'
      : choosingWorld ? 'You can reopen setup from the sidebar.' : 'Progress is saved automatically.';
    // Ready stage.
    $('setup-ready-title').textContent = setupProgress()?.completed && setupChecks().ready === 'complete' ? 'You’re all set' : 'Almost there';
    renderReadySummary();
    syncBridges();
    $('setup-random-name').disabled = $('setup-name').disabled;
    renderWorldPreview();
  }
  // One-time playit approval for this PC. The window opens inside Seed Hosting; afterwards every new world is
  // published automatically. Polls only while the guide shows this step.
  let playitAgent = null, playitAgentQueried = false, playitAgentBusy = false, playitAgentInFlight = false, playitAgentTimer = null, setupServerPublic = null, setupPublicServerId = '', setupPublicFetchedId = '', setupPublicRequest = 0;
  function syncSetupPublicContext() {
    const id = setupServer()?.id ?? '';
    if (id !== setupPublicServerId) { setupPublicServerId = id; setupPublicFetchedId = ''; setupServerPublic = null; ++setupPublicRequest; }
    return id;
  }
  function setupAddressValue() {
    const server = setupServer(); if (!server) return null;
    if (setupPublicServerId === server.id) {
      const pushed = setupServerPublic?.address || setupServerPublic?.reservedAddress || null;
      if (pushed) return pushed;
    }
    const entry = state?.servers?.find(candidate => candidate.id === server.id);
    return entry?.publicJoinAddress?.address || entry?.publicReservedAddress || null;
  }
  async function refreshPlayitAgent() {
    if (!bridgeReady || playitAgentInFlight) return;
    playitAgentInFlight = true;
    playitAgentQueried = true;
    const before = JSON.stringify([playitAgent, setupServerPublic, setupPublicServerId, setupPublicFetchedId]);
    try {
      syncSetupPublicContext();
      try {
        const result = await window.seedhost.call('playitAgentStatus');
        if (result && typeof result === 'object') playitAgent = result;
        else if (playitAgent === null) playitAgent = { approved: false, state: 'off', detail: '', approveUrl: null };
      }
      catch (error) { playitAgent = { approved: false, state: 'error', detail: errorMessage(error), approveUrl: null }; }
      const server = setupServer(), nowApproved = Boolean(state?.publicAgent || playitAgent?.approved);
      if (nowApproved && server && !setupAddressValue() && state?.server?.id === server.id) {
        const request = ++setupPublicRequest, capturedId = server.id;
        setupPublicFetchedId = capturedId;
        try { const result = await window.seedhost.call('publicAddressStatus', { id: capturedId }); if (request === setupPublicRequest && syncSetupPublicContext() === capturedId) setupServerPublic = result && typeof result === 'object' ? result : null; }
        catch { if (request === setupPublicRequest && syncSetupPublicContext() === capturedId) setupServerPublic = null; }
      }
      if (nowApproved && (!state?.publicAgent || !setupAddressValue())) await refresh();
    } finally {
      playitAgentInFlight = false;
      if ($('setup-dialog').open) {
        if (JSON.stringify([playitAgent, setupServerPublic, setupPublicServerId, setupPublicFetchedId]) !== before) renderSetup();
        else schedulePlayitAgent();
      }
    }
  }
  function schedulePlayitAgent() {
    const onStep = $('setup-dialog').open && setupDraft?.step === 'address';
    if (!onStep) playitAgentQueried = false;
    const approved = Boolean(state?.publicAgent || playitAgent?.approved);
    const server = setupServer();
    const canFetchServerPublic = Boolean(approved && server && state?.server?.id === server.id && !setupAddressValue());
    const ms = !onStep ? 0 : !approved ? 1000 : server && !setupAddressValue() ? 1000 : 0;
    const needImmediate = Boolean(ms && !playitAgentInFlight && (!playitAgentQueried || (canFetchServerPublic && setupPublicFetchedId !== server.id)));
    if ((playitAgentTimer?.ms ?? 0) !== ms) {
      clearInterval(playitAgentTimer?.id);
      playitAgentTimer = ms ? { ms, id: setInterval(() => void refreshPlayitAgent(), ms) } : null;
    }
    if (needImmediate) void refreshPlayitAgent();
  }
  // The same "Let Bedrock players join" switch as Server settings, for the world this guide is setting up.
  const setupBedrock = window.seedBedrock && $('setup-bedrock-slot') ? window.seedBedrock.createSwitch('setup') : null;
  if (setupBedrock) {
    $('setup-bedrock-slot').append(setupBedrock);
    window.seedBedrock.bind(setupBedrock, { server: () => setupServer(), run: (method, payload) => runAction(method, payload), after: () => renderSetup() });
  }
  function renderSetupBedrock(blocked) {
    if (!setupBedrock) return;
    const server = setupServer();
    const stopped = Boolean(server && ['offline', 'failed'].includes(server.state) && server.ownership?.state !== 'hosting');
    // Same rule as Server settings: while another member holds the group's world, say so instead of failing later.
    const blocker = server && server.id === state?.server?.id ? groupEditBlocker() : null;
    window.seedBedrock.render(setupBedrock, server, { editable: stopped, blocker, busy: blocked, group: Boolean(server?.group) });
  }
  function renderSetupAddress(blocked) {
    renderSetupBedrock(blocked);
    syncSetupPublicContext();
    const server = setupServer();
    const approved = Boolean(state?.publicAgent || playitAgent?.approved);
    const readyAddress = approved ? setupAddressValue() : null;
    const agentState = playitAgent?.state || 'off';
    const waiting = !approved && agentState === 'approve';
    const preparing = !approved && (playitAgentBusy || ['starting', 'downloading'].includes(agentState));
    const serverState = setupServerPublic?.state || 'off';
    const reserving = approved && server && !readyAddress && (setupPublicFetchedId !== server.id || ['starting', 'creating', 'pending', 'downloading'].includes(serverState));
    const failed = !approved && agentState === 'error' && !playitAgentBusy;
    const overLimit = failed && agentLimitHit(playitAgent?.detail);
    const view = readyAddress ? 'ready' : reserving ? 'reserving' : approved ? 'approved' : waiting ? 'approve' : preparing ? 'preparing' : failed ? 'error' : 'off';
    $('setup-address-card').dataset.state = view;
    $('setup-address-title').textContent = {
      ready: 'Your world has a public address', reserving: 'Reserving your world’s address…', approved: 'playit.gg is connected',
      approve: 'Finish in the playit.gg window', preparing: 'Getting playit ready…', error: overLimit ? 'Your playit.gg account has too many agents' : 'Couldn’t connect playit.gg', off: 'Connect playit.gg once',
    }[view];
    $('setup-address-detail').textContent = {
      ready: 'Done. Every world you create from now on gets its own address automatically.',
      reserving: 'playit is assigning the address. This usually takes under a minute.',
      approved: server ? (serverState === 'error' ? `This world’s address couldn’t be set up: ${setupServerPublic?.detail || 'unknown error'}` : 'Every new world gets its own address automatically. This world doesn’t have one yet.') : 'Every world you create from now on gets its own address automatically.',
      approve: 'Sign in or make a free account, then press Approve. The window closes by itself when you’re done.',
      preparing: 'Downloading playit.gg’s official agent (about 6 MB) and checking it. This only happens once.',
      error: overLimit ? agentLimitHelp() : plainDetail(playitAgent?.detail) || 'playit.gg couldn’t be reached. Check your internet connection, then try again.',
      off: 'Seed Hosting uses playit.gg, a free tunnel service. A playit window opens right here: sign in or make a free account, then press Approve. You only do this once on this PC. After that, every world you create gets its own address automatically.',
    }[view];
    const steps = $('setup-address-steps');
    steps.hidden = !(waiting || preparing || reserving);
    const order = ['download', 'approve', 'done'], now = reserving ? 'done' : waiting ? 'approve' : 'download';
    for (const li of steps.querySelectorAll('li')) { li.classList.toggle('is-now', li.dataset.step === now); li.classList.toggle('is-done', order.indexOf(li.dataset.step) < order.indexOf(now)); }
    $('setup-address-result').hidden = !readyAddress;
    $('setup-address-value').textContent = readyAddress || '';
    $('setup-address-copy').disabled = blocked || !readyAddress;
    $('setup-address-connect').hidden = approved || waiting || preparing;
    $('setup-address-connect').querySelector('span').textContent = failed ? 'Try again' : 'Sign in with playit.gg';
    $('setup-address-reopen').hidden = !waiting;
    $('setup-address-agents').hidden = !overLimit;
    $('setup-address-enable').hidden = !(approved && server && !readyAddress && ['off', 'error'].includes(serverState) && setupServerPublic !== null);
    for (const id of ['setup-address-connect', 'setup-address-reopen', 'setup-address-enable', 'setup-address-agents']) $(id).disabled = blocked || playitAgentBusy;
    schedulePlayitAgent();
  }
  $('setup-address-connect').addEventListener('click', async () => {
    if ($('setup-address-connect').disabled || playitAgentBusy) return;
    playitAgentBusy = true; renderSetup();
    try { const result = await window.seedhost.call('playitAgentConnect'); if (result && typeof result === 'object') playitAgent = result; }
    catch (error) { playitAgent = { approved: false, state: 'error', detail: errorMessage(error), approveUrl: null }; }
    finally { playitAgentBusy = false; renderSetup(); }
  });
  $('setup-address-reopen').addEventListener('click', async () => {
    if ($('setup-address-reopen').disabled) return;
    try { const result = await window.seedhost.call('playitAgentOpenApproval'); if (result && typeof result === 'object') playitAgent = result; } catch { /* the poll shows the state */ }
    renderSetup();
  });
  $('setup-address-enable').addEventListener('click', async () => {
    const server = setupServer();
    if ($('setup-address-enable').disabled || !server) return;
    playitAgentBusy = true; renderSetup();
    try { setupServerPublic = await window.seedhost.call('publicAddressEnable', { id: server.id }); }
    catch (error) { setupServerPublic = { state: 'error', detail: errorMessage(error) }; }
    finally { playitAgentBusy = false; await refresh(); renderSetup(); }
  });
  $('setup-address-agents').addEventListener('click', () => { if (!$('setup-address-agents').disabled) void runAction('openSetupLink', { page: 'playit-agents' }); });
  $('setup-address-copy').addEventListener('click', () => {
    const value = $('setup-address-value').textContent;
    if (value) void copyText('setup-address-copy', value);
  });

  function openSetup(step, newServer = false) {
    if (!bridgeReady || isBusy()) return;
    if (!$('setup-dialog').open) {
      setupGeneration++;
      setupServerId = newServer ? null : state.server?.id ?? null;
      const saved = setupProgress();
      setupDraft = saved && setupSteps.includes(saved.step) && saved.draft ? { step: saved.step, dismissed: saved.dismissed, completed: saved.completed, skipped: [...(saved.skipped || [])].filter(s => s !== 'gateway'), ...(saved.friendsConfigured ? { friendsConfigured: saved.friendsConfigured } : {}), draft: { ...saved.draft } } : defaultSetup();
      setupMode = 'choose';
      setupDraftEdited = false;
      $('setup-name').value = setupDraft.draft.name;
      $('setup-loader').value = setupDraft.draft.loader;
      fillMemory('setup-runtime-memory', profileMemoryMiB(setupServer()) ?? setupDraft.draft.memoryMiB);
      setupCustomJavaDirty = false;
      $('setup-custom-java-args').value = JSON.stringify(profileCustomJavaArgs(setupServer()), null, 2);
      $('setup-runtime-feedback').textContent = '';
      // Restore the world choices typed before the guide was last closed (defaults when none were saved).
      const choices = setupDraft.draft, hardcore = choices.hardcore === true;
      $('setup-seed').value = choices.seed ?? ''; $('setup-type').value = choices.worldType ?? 'normal';
      $('setup-hardcore').checked = hardcore; $('setup-difficulty').value = hardcore ? 'hard' : choices.difficulty ?? 'easy';
      $('setup-difficulty').disabled = hardcore; $('setup-difficulty-lock').hidden = !hardcore;
      setupModpackRequest++; setupModpackHits = []; setupModpackLoading = false; setupModpackQuery = null; setupModpackNotice = ''; setupModpackOffset = 0; setupModpackTotal = 0; setupModpackSelected = null;
      if ($('setup-modpack-query')) $('setup-modpack-query').value = '';
      if ($('setup-modpack-name')) $('setup-modpack-name').value = '';
      if ($('setup-modpack-list')) { $('setup-modpack-list').dataset.signature = ''; $('setup-modpack-list').replaceChildren(); }
      if ($('setup-modpack-selected')) $('setup-modpack-selected').hidden = true;
      $('setup-version').replaceChildren();
      renderVersions();
      setupReturnFocus = document.activeElement;
      $('setup-error').hidden = true;
      $('setup-close-unsaved').hidden = true;
      if (saved?.error) { $('setup-error').textContent = saved.error; $('setup-error').hidden = false; }
      $('setup-dialog').showModal();
      if (!setupMetadataLoaded) void loadSetupMetadata();
    }
    if (step) setupDraft.step = step;
    renderSetup(); $('setup-save-close').focus();
  }
  function closeSetup() {
    if (isBusy()) return false;
    setupGeneration++;
    clearInterval(playitAgentTimer?.id); playitAgentTimer = null; playitAgentQueried = false;
    $('setup-dialog').close(); setupReturnFocus?.focus();
    return true;
  }
  async function saveSetup(step, close = false, skipped = false, generation = setupGeneration) {
    if (!setupDraft || isBusy() || generation !== setupGeneration || !$('setup-dialog').open) return false;
    const payload = setupPayload();
    const targetServerId = setupServerId;
    if (skipped && !payload.skipped.includes(payload.step)) payload.skipped.push(payload.step);
    payload.step = step; payload.dismissed = close;
    payload.completed = step === 'ready' && close && setupResolved();
    $('setup-error').hidden = true;
    const saved = await runAction('saveOnboarding', {...payload, serverId: targetServerId}, () => {
      if (generation !== setupGeneration || setupServerId !== targetServerId || targetServerId !== null && state.server?.id !== targetServerId) throw new Error('The selected setup guide changed. Reopen this server’s guide before saving.');
      const actual = setupProgress();
      if (!actual || Object.keys(payload).some(key => JSON.stringify(actual[key]) !== JSON.stringify(payload[key]))) throw new Error('Saved setup could not be confirmed. Your draft remains open.');
      setupDraft = payload;
    });
    if (!saved) { $('setup-close-unsaved').hidden = false; return false; }
    if (close) closeSetup();
    else { renderSetup(); $('setup-dialog').querySelector('.setup-body').scrollTop = 0; $('setup-save-close').focus(); }
    return true;
  }
  async function createOrImportForGuide(method, payload) {
    const generation = setupGeneration;
    const existingIds = new Set(state.servers.map(server => server.id));
    return runAction(method, payload, () => {
      const server = state.server;
      if (generation !== setupGeneration || !$('setup-dialog').open || !server || existingIds.has(server.id) || !state.servers.some(entry => entry.id === server.id && entry.active)) throw new Error('The new server could not be confirmed. Check the server library before retrying.');
      setupServerId = server.id;
    });
  }
  async function clearCreatedDraft(generation, serverId) {
    const current = () => generation === setupGeneration && setupServerId === serverId && state.server?.id === serverId && $('setup-dialog').open;
    if (!current()) return;
    const fresh = defaultSetup();
    await runAction('saveOnboarding', {...fresh, serverId:null}, () => {
      const actual = state.newServerOnboarding;
      if (!current() || !actual || Object.keys(fresh).some(key => JSON.stringify(actual[key]) !== JSON.stringify(fresh[key]))) throw new Error('The server was created, but its new-world draft reset could not be confirmed. Check the library before creating another.');
    });
  }
  // Capture before the social request; never attribute a late result to another guide/world.
  window.seedGuideFriends = Object.freeze({ capture() {
    if (!$('setup-dialog').open || setupDraft?.step !== 'friends' || !setupServerId) return null;
    const generation = setupGeneration, id = setupServerId;
    return async (configured, current) => {
      if (!current() || generation !== setupGeneration || setupServerId !== id || state.server?.id !== id || !$('setup-dialog').open) return false;
      const previous = { configured: setupDraft.friendsConfigured, skipped: [...setupDraft.skipped] };
      setupDraft.friendsConfigured = configured;
      setupDraft.skipped = setupDraft.skipped.filter(s => s !== 'friends');
      const saved = await saveSetup(setupDraft.step, false, false, generation);
      if (!saved && generation === setupGeneration && setupServerId === id) {
        if (previous.configured) setupDraft.friendsConfigured = previous.configured; else delete setupDraft.friendsConfigured;
        setupDraft.skipped = previous.skipped; renderSetup();
      }
      return saved;
    };
  } });
  $('nav-setup').addEventListener('click', () => openSetup());
  $('create-server-empty').addEventListener('click', () => { openSetup('server'); if (!state?.server) { setupMode = 'choose'; renderSetup(); $('setup-choose-create')?.focus(); } });
  $('add-server').addEventListener('click', () => { if ($('add-server').disabled) return; openSetup('server', true); setupMode = 'choose'; renderSetup(); $('setup-choose-create')?.focus(); });
  $('server-list').addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('button[data-action]') : null;
    if (!button || button.disabled) return;
    const id = button.dataset.id;
    if (button.dataset.action === 'select') return runAction('selectServer', { id }, () => { $('server-list').dataset.signature = ''; });
    // Delete… opens the card's own confirmation (dashboard.js); only its "Delete world" button deletes.
    if (button.dataset.action === 'delete-confirmed') return runAction('deleteServer', { id }, () => { $('server-list').dataset.signature = ''; });
  });
  $('import-server-empty').addEventListener('click', () => { if (!$('import-server-empty').disabled) openImport(); });
  $('setup-choose-create').addEventListener('click', () => { if ($('setup-choose-create').disabled) return; setupMode = 'create'; renderSetup(); $('setup-name').focus(); });
  $('setup-choose-modpack')?.addEventListener('click', () => { if ($('setup-choose-modpack').disabled) return; setupMode = 'modpack'; renderSetup(); if (setupModpackQuery === null && !setupModpackLoading) void searchSetupModpacks(0, ''); $('setup-modpack-query')?.focus(); });
  $('setup-modpack-back')?.addEventListener('click', () => { setupMode = 'choose'; renderSetup(); });
  $('setup-choose-join').addEventListener('click', async () => {
    if ($('setup-choose-join').disabled) return;
    await saveSetup('friends');
    if (!$('setup-dialog').open || setupDraft?.step !== 'friends') return;
    await routeGuideToAccountJoin();
  });
  $('setup-all-versions').addEventListener('change', renderVersions);
  // Turning Hardcore on sets Hard and locks it (with the reason); turning it off unlocks and keeps Hard.
  $('setup-hardcore').addEventListener('change', () => {
    const hardcore = $('setup-hardcore').checked;
    if (hardcore) $('setup-difficulty').value = 'hard';
    $('setup-difficulty').disabled = hardcore;
    $('setup-difficulty-lock').hidden = !hardcore;
  });
  for (const button of document.querySelectorAll('[data-setup-step]')) button.addEventListener('click', () => saveSetup(button.dataset.setupStep));
  function exitSetup() {
    if (isBusy()) return;
    // Closing before Create never creates or imports anything, but it keeps what was typed for next time.
    if (!setupServer()) void keepDraftAndClose();
    else void saveSetup(setupDraft.step, true);
  }
  async function keepDraftAndClose() {
    const draft = setupPayload().draft, saved = setupProgress()?.draft;
    const valid = draft.name.trim() && draft.name.length <= 80 && !/[\x00-\x1f]/.test(draft.name) && /^[\w.+-]{0,32}$/.test(draft.gameVersion) && Number.isInteger(draft.memoryMiB) && draft.memoryMiB >= 512 && draft.memoryMiB <= 65536;
    // A failed save leaves the guide open with its error and a "Close without saving progress" button.
    if (setupDraftEdited && valid && JSON.stringify(draft) !== JSON.stringify(saved) && !await saveSetup(setupDraft.step)) return;
    closeSetup();
  }
  const SETUP_DRAFT_FIELDS = new Set(['setup-name', 'setup-loader', 'setup-version', 'setup-runtime-memory', 'setup-seed', 'setup-type', 'setup-difficulty', 'setup-hardcore']);
  for (const type of ['input', 'change']) $('setup-dialog').addEventListener(type, event => { if (SETUP_DRAFT_FIELDS.has(event.target?.id)) setupDraftEdited = true; });
  for (const id of ['setup-save-close', 'setup-later']) $(id).addEventListener('click', exitSetup);
  $('setup-dialog').addEventListener('cancel', event => { event.preventDefault(); exitSetup(); });
  $('setup-close-unsaved').addEventListener('click', () => closeSetup());
  $('setup-dialog').addEventListener('close', () => {
    renderFriends();
  });
  $('setup-back').addEventListener('click', () => {
    if (setupDraft.step === 'server' && (setupMode === 'create' || setupMode === 'modpack')) { setupMode = setupMode === 'modpack' ? setupModpackReturn : 'choose'; return renderSetup(); }
    return saveSetup(setupSteps[Math.max(0, setupSteps.indexOf(setupDraft.step) - 1)]);
  });
  // “Join a friend’s world” lands on the Friends page: the guide closes first, then sign-in or the add-by-username form is focused.
  let joinRouteToken = 0;
  async function routeGuideToAccountJoin() {
    const token = ++joinRouteToken;
    if ($('setup-dialog').open && !closeSetup()) return;
    window.seedDashboard.selectPage('friends');
    let account = null;
    try { account = await window.seedhost.call('accountStatus'); } catch { account = null; }
    // A slow status reply never focuses stale controls after another navigation, guide open, or sign-out.
    if (token !== joinRouteToken || $('friends-tab').getAttribute('aria-selected') !== 'true' || $('setup-dialog').open) return;
    if (account && account.signedIn && !$('friend-add-form').hidden) return $('friend-add-username').focus();
    // Signed out (or status unavailable): surface the sign-in prompt. Focus the opener before its click so dismissal returns there.
    $('account-open').focus();
    if (!$('account-open').disabled) $('account-open').click();
  }
  $('setup-open-friends').addEventListener('click', () => { if (!$('setup-open-friends').disabled) { if (state?.server && !$('account-open').disabled) $('account-open').click(); else void routeGuideToAccountJoin(); } });
  // A page change closes the guide, so it can never float over a different workspace.
  window.addEventListener('seedhost-page-changed', () => { if ($('setup-dialog').open && !isBusy()) closeSetup(); });
  $('setup-next').addEventListener('click', () => saveSetup(setupSteps[Math.min(setupSteps.length - 1, setupSteps.indexOf(setupDraft.step) + 1)], setupDraft.step === 'ready'));
  $('setup-skip').addEventListener('click', () => saveSetup(setupSteps[setupSteps.indexOf(setupDraft.step) + 1], false, true));
  $('setup-unskip').addEventListener('click', () => {
    if (!setupDraft || isBusy() || !setupDraft.skipped.includes(setupDraft.step)) return;
    setupDraft.skipped = setupDraft.skipped.filter(name => name !== setupDraft.step);
    return saveSetup(setupDraft.step);
  });
  // ------------------------------------------------------------ Import a server: one button, a folder or a .zip
  // One chooser takes a server folder or a .zip (picked, or dropped on Home / the guide), then asks for the name.
  // The main process keeps the chosen path; this page only holds a token, and both kinds run the same import steps.
  const ZIP_PHASES = { extracting: 'Unzipping…', checking: 'Checking the server…', java: 'Getting Java ready…', copying: 'Setting up the world…' };
  // "my_old-server.zip" → "my old server": the file or folder name, minus the extension and separators.
  const importDefaultName = (filename) => String(filename || '').replace(/\.zip$/i, '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/_+/g, ' ').replace(/(\w)-(?=\w)/g, '$1 ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Imported server';
  const importKind = () => zipChoice?.kind === 'folder' ? 'folder' : 'zip';
  function renderZipImport() {
    if (!$('zip-import-dialog')) return;
    const progress = state?.zipImport;
    const chosen = Boolean(zipChoice);
    $('import-details').hidden = !chosen;
    $('zip-import-progress').hidden = !zipImporting;
    if (zipImporting) {
      const phase = progress?.phase || (importKind() === 'folder' ? 'checking' : 'extracting');
      const pct = phase === 'extracting' && progress?.totalBytes ? Math.min(100, Math.floor(progress.doneBytes / progress.totalBytes * 100)) : phase === 'extracting' ? 0 : 100;
      if ($('zip-import-phase').textContent !== ZIP_PHASES[phase]) $('zip-import-phase').textContent = ZIP_PHASES[phase] || 'Importing…';
      $('zip-import-percent').textContent = phase === 'extracting' ? `${pct}%` : '';
      $('zip-import-percent').hidden = phase !== 'extracting';
      if (phase === 'extracting') $('zip-import-bar').value = pct; else $('zip-import-bar').removeAttribute('value');
    }
    $('zip-import-name').disabled = zipImporting;
    $('zip-import-cancel').disabled = zipImporting;
    $('zip-import-close').disabled = zipImporting;
    $('zip-import-go').disabled = zipImporting || !chosen || !$('zip-import-name').value.trim();
    $('zip-import-go').textContent = zipImporting ? 'Importing…' : 'Import';
  }
  const importAllowed = () => bridgeReady && !isBusy() && !zipImporting;
  /** Open one native file dialog (pick a .zip, or any file inside a server folder), then confirm the name. */
  function openImport() {
    if (!importAllowed()) return;
    void chooseImport({});
  }
  /** Ask the main process to pick or resolve a .zip / server folder (`payload.path` when dropped), then show the name dialog. */
  async function chooseImport(payload = {}) {
    if (!importAllowed()) return;
    let picked;
    try { picked = await trackedCall('chooseServerImport', payload); }
    catch (error) {
      const reason = errorMessage(error);
      if ($('zip-import-dialog').open) { $('zip-import-error').textContent = reason; $('zip-import-error').hidden = false; }
      else { showError(reason); window.seedToast?.(reason, 'error'); }
      return;
    }
    if (!picked || typeof picked.token !== 'string') return;
    if ($('setup-dialog').open && !closeSetup()) return;
    const kind = picked.kind === 'folder' ? 'folder' : 'zip';
    zipChoice = { ...picked, kind };
    $('zip-import-file').textContent = picked.filename || (kind === 'folder' ? 'Server folder' : 'server.zip');
    $('zip-import-kind').setAttribute('href', kind === 'folder' ? '#i-folder' : '#i-import');
    $('zip-import-size').textContent = Number.isFinite(picked.bytes) ? formatBytes(picked.bytes) : '';
    $('zip-import-name').value = importDefaultName(picked.filename);
    $('zip-import-error').hidden = true; $('zip-import-error').textContent = '';
    renderZipImport();
    if (!$('zip-import-dialog').open) $('zip-import-dialog').showModal();
    $('zip-import-name').focus(); $('zip-import-name').select();
  }
  function closeZipImport() {
    if (zipImporting) return;
    zipChoice = null;
    if ($('zip-import-dialog').open) $('zip-import-dialog').close();
  }
  async function runZipImport() {
    if (!zipChoice || zipImporting || $('zip-import-go').disabled) return;
    const name = $('zip-import-name').value.trim();
    if (!name) { $('zip-import-name').focus(); return; }
    const folder = importKind() === 'folder';
    zipImporting = true; $('zip-import-error').hidden = true; renderZipImport();
    try {
      // The dialog shows its own progress, so the app-wide activity line isn't repeated inside it.
      const result = await window.seedhost.call(folder ? 'importServerFolder' : 'importServerZip', { token: zipChoice.token, name, eulaAccepted: true });
      zipChoice = null;
      if (refreshInFlight) await refreshInFlight;
      await refresh();
      zipImporting = false;
      $('zip-import-dialog').close();
      window.seedSounds?.action('importServer');
      // The new world is already selected: open its Overview, ready to Start.
      if (state?.server && (!result?.serverId || state.server.id === result.serverId)) window.seedDashboard?.selectPage('operate');
      window.seedToast?.(`${name} is ready. Press Start.`, 'success');
    } catch (error) {
      zipImporting = false;
      const reason = errorMessage(error);
      $('zip-import-error').textContent = reason; $('zip-import-error').hidden = false;
      if (/choose the server (?:\.zip|folder) again/i.test(reason)) zipChoice = null;
      if (refreshInFlight) await refreshInFlight;
      await refresh();
    } finally { zipImporting = false; renderZipImport(); }
  }
  $('zip-import-name').addEventListener('input', renderZipImport);
  $('zip-import-name').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); void runZipImport(); } });
  $('zip-import-go').addEventListener('click', () => void runZipImport());
  $('zip-import-cancel').addEventListener('click', closeZipImport);
  $('zip-import-close').addEventListener('click', closeZipImport);
  $('zip-import-dialog').addEventListener('cancel', (event) => { event.preventDefault(); closeZipImport(); });
  $('import-server').addEventListener('click', () => { if (!$('import-server').disabled) openImport(); });
  // Drag and drop: a file or folder dragged over Home, the setup guide or the import dialog shows the drop target.
  const zipDropAllowed = () => importAllowed() && ($('zip-import-dialog').open || $('home-panel')?.hidden === false || $('setup-dialog').open);
  const draggingFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
  const hideZipDrop = () => { zipDragDepth = 0; $('zip-drop-overlay').hidden = true; };
  window.addEventListener('dragenter', (event) => {
    if (!draggingFiles(event) || !zipDropAllowed()) return;
    zipDragDepth++;
    $('zip-drop-overlay').hidden = false;
  });
  window.addEventListener('dragover', (event) => {
    if (!draggingFiles(event)) return;
    event.preventDefault(); // Never let Electron navigate to a dropped file.
    if (event.dataTransfer) event.dataTransfer.dropEffect = zipDropAllowed() ? 'copy' : 'none';
  });
  window.addEventListener('dragleave', (event) => {
    if ($('zip-drop-overlay').hidden) return;
    zipDragDepth = Math.max(0, zipDragDepth - 1);
    if (!zipDragDepth || (event.clientX <= 0 && event.clientY <= 0)) hideZipDrop();
  });
  window.addEventListener('drop', (event) => {
    if (!draggingFiles(event)) return;
    event.preventDefault();
    const shown = !$('zip-drop-overlay').hidden;
    hideZipDrop();
    if (!shown || !zipDropAllowed()) return;
    const files = [...(event.dataTransfer?.files || [])];
    if (files.length !== 1) { window.seedToast?.(files.length ? 'Drop one server folder or .zip at a time.' : 'Drop a server folder or a .zip of one.', 'error'); return; }
    const [item] = files;
    if (/\.mrpack$/i.test(item.name)) { window.seedToast?.('For a .mrpack, use Install a modpack.', 'error'); return; }
    const filePath = window.seedhost.pathForFile?.(item) || '';
    if (!filePath) { window.seedToast?.('Couldn’t read that. Use Import instead.', 'error'); return; }
    // Main process resolves .zip, dropped server folder, or any file inside a server folder.
    void chooseImport({ path: filePath });
  });
  $('setup-import').addEventListener('click', () => { if (!$('setup-import').disabled) openImport(); });

  async function loadSetupMetadata() {
    if (setupMetadataLoading) return;
    setupMetadataLoading = true; renderSetup();
    const results = await Promise.allSettled([trackedCall('listServerVersions'), trackedCall('discoverJava')]);
    try {
      if (results[0].status === 'fulfilled') {
        const { latest, versions } = results[0].value ?? {};
        if (!Array.isArray(versions) || versions.some(v => typeof v?.id !== 'string')) throw new Error('Couldn’t load Minecraft versions. Check your internet connection, then try again.');
        setupReleases = versions; setupLatest = latest;
      }
      if (results[1].status === 'fulfilled') {
        if (!Array.isArray(results[1].value)) throw new Error('Couldn’t check which Java is installed. Try again, or choose Java yourself under Advanced.');
        setupJava = [...results[1].value].sort((x, y) => y.major - x.major);
      }
      setupMetadataLoaded = results.every(r => r.status === 'fulfilled');
      const failures = results.filter(r => r.status === 'rejected');
      if (failures.length) showError(`Couldn’t load ${results[0].status === 'rejected' ? 'Minecraft versions (check your internet connection)' : 'the Java list'}: ${failures.map(r => errorMessage(r.reason)).join('; ')}.`);
    } catch (error) { showError(errorMessage(error)); }
    finally { setupMetadataLoading = false; renderVersions(); renderSetupJava(); renderSetup(); }
  }
  // Java is automatic when creating a world (found on this PC or installed from Mojang's official runtimes).
  // Only the Java & memory step lists runtimes, for imported servers or a deliberate change.
  function renderSetupJava() {
    const runtimeSelected = $('setup-runtime-java').value || state?.server?.profile?.executable || '';
    const candidates = [...setupJava];
    if (runtimeSelected && !candidates.some(item => item.executable === runtimeSelected)) candidates.push({ executable: runtimeSelected, major: '' });
    const runtimePlaceholder = element('option', '', 'Select Java'); runtimePlaceholder.value = '';
    $('setup-runtime-java').replaceChildren(runtimePlaceholder, ...candidates.map(java => { const option = element('option', '', java.major ? `Java ${java.major} · ${java.executable}` : `Current · ${java.executable}`); option.value = java.executable; return option; }));
    $('setup-runtime-java').value = runtimeSelected;
  }
  $('setup-runtime-pick').addEventListener('click', () => runAction('pickJava', undefined, java => {
    if (!java) return;
    setupJava = [...setupJava.filter(item => item.executable !== java.executable), java];
    renderSetupJava(); $('setup-runtime-java').value = java.executable;
  }));
  $('setup-runtime-form').addEventListener('submit', event => {
    event.preventDefault(); if (!$('setup-dialog').open || setupDraft?.step !== 'runtime' || $('setup-profile-save').disabled) return;
    const javaExecutable = $('setup-runtime-java').value, memoryMiB = Number($('setup-runtime-memory').value);
    if (!javaExecutable) return invalid('setup-runtime-java', 'Choose which Java to use.');
    if (!Number.isSafeInteger(memoryMiB) || memoryMiB < 512 || memoryMiB > setupMemoryGuide().max) return invalid('setup-runtime-memory', 'Choose an amount of memory.');
    let customJavaArgs;
    if (setupCustomJavaDirty) {
      try { customJavaArgs = JSON.parse($('setup-custom-java-args').value); }
      catch { return invalid('setup-custom-java-args', 'Enter valid JSON: an array of JVM argument strings.'); }
      if (!Array.isArray(customJavaArgs) || customJavaArgs.length > 32 || customJavaArgs.some(arg => typeof arg !== 'string' || arg.length > 1024 || /[\x00-\x1f\x7f]/.test(arg)) || customJavaArgs.join('').length > 8192) return invalid('setup-custom-java-args', 'Custom Java arguments must be a bounded JSON string array without control characters.');
    }
    return runAction('configureSimpleProfile', { javaExecutable, memoryMiB, ...(customJavaArgs ? { customJavaArgs } : {}) }, () => {
      if (state.server?.profile?.executable !== javaExecutable || profileMemoryMiB() !== memoryMiB) throw new Error('Saved Java and RAM profile could not be confirmed.');
      if (customJavaArgs && JSON.stringify(profileCustomJavaArgs()) !== JSON.stringify(customJavaArgs)) throw new Error('Saved custom Java arguments could not be confirmed.');
      setupCustomJavaDirty = false;
      $('setup-custom-java-args').value = JSON.stringify(profileCustomJavaArgs(), null, 2);
      $('setup-runtime-feedback').textContent = `Saved · ${formatMemory(memoryMiB)} of memory.`;
    });
  });
  $('setup-advanced').addEventListener('click', async () => { await saveSetup(setupDraft.step, true); if (!$('setup-dialog').open) { revealElement($('java-executable')); $('java-executable').focus(); } });
  for (const button of document.querySelectorAll('[data-setup-link]')) button.addEventListener('click', () => runAction('openSetupLink', { page: button.dataset.setupLink }));
  $('setup-create-form').addEventListener('submit', async event => {
    event.preventDefault(); if ($('setup-create').disabled) return;
    const generation = setupGeneration;
    const { seed: _seed, worldType: _worldType, difficulty: _difficulty, hardcore: _hardcore, ...draft } = setupPayload().draft;
    if (!draft.name.trim() || /[\0\r\n]/.test(draft.name)) return invalid('setup-name', 'Give your server a name.');
    if (!draft.gameVersion) return invalid('setup-version', 'Choose a Minecraft version.');
    if (!Number.isSafeInteger(draft.memoryMiB) || draft.memoryMiB < 512 || draft.memoryMiB > setupMemoryGuide().max) return invalid('setup-runtime-memory', 'Choose an amount of memory on the Memory step.');
    $('setup-error').hidden = true;
    // Empty Java = automatic. Pressing Create is the EULA agreement shown beside the button.
    const hardcore = $('setup-hardcore').checked, difficulty = hardcore ? 'hard' : $('setup-difficulty').value;
    if (!await createOrImportForGuide('createServer', { ...draft, difficulty, hardcore, ...($('setup-seed').value.trim() ? {seed:$('setup-seed').value.trim()} : {}), ...($('setup-type').value !== 'normal' ? {worldType:$('setup-type').value} : {}), javaExecutable: '', eulaAccepted: true })) return;
    const serverId = setupServerId;
    const current = () => generation === setupGeneration && setupServerId === serverId && state.server?.id === serverId && $('setup-dialog').open;
    if (!current()) return;
    if (setupServer() && draft.loader !== 'vanilla' && setupPickedMods.size) {
      const picked = [...setupPickedMods.keys()];
      const places = SETUP_PLUGIN_LOADERS.has(draft.loader) ? [] : picked.filter(id => setupPickedPlace.has(id)).map(id => [id, modPicker.targetsFor(setupPickedPlace.get(id))]);
      await runAction('setupFabricMods', { projectIds: picked, ...(places.length ? { targets: Object.fromEntries(places) } : {}) }, result => {
        const failed = result?.failed ?? [];
        setupPickedMods.clear(); setupPickedPlace.clear();
        if (failed.length) showError(`Some mods/plugins couldn’t be added: ${failed.map(f => `${setupModTitles.get(f.projectId) ?? f.projectId} (${f.reason})`).join('; ')}. You can try others later under My server → Mods.`);
      });
    }
    if (current() && setupServer()) {
      fillMemory('setup-runtime-memory', profileMemoryMiB(setupServer()) ?? draft.memoryMiB);
      $('setup-runtime-feedback').textContent = 'Ready — Java and memory are already set up.';
      await loadSetupMetadata();
      if (current() && await saveSetup('address', false, false, generation)) await clearCreatedDraft(generation, serverId);
    }
  });

  // ---------- Setup guide: pick mods or plugins before the world exists ----------
  const setupPickedMods = new Map(); // projectId → title, in pick order
  const setupPickedPlace = new Map(); // projectId → 'server' | 'client' | 'both' (mods only; plugins always go on the server)
  const setupModTitles = new Map();
  let setupChoosing = null; // { id, value } while the "where should it go?" choice is open on one result
  const modPicker = window.seedModPicker;
  const setupFilters = modPicker.createFilters({ id: 'setup-mod-filters', host: $('setup-mod-filters'), sort: $('setup-mod-sort'), onChange: () => void searchSetupMods(0) });
  // Change only the presentation: preserve the result nodes, active placement choice and scrollport.
  const setupLayouts = $('setup-mod-layout').querySelectorAll('button');
  for (const button of setupLayouts) button.addEventListener('click', () => {
    $('setup-mod-list').dataset.layout = button.dataset.layout;
    for (const option of setupLayouts) option.setAttribute('aria-pressed', String(option === button));
  });
  const filterNote = filters => filters.describe().map(text => ` · ${text}`).join('');
  let setupModHits = [], setupModLoading = false, setupModQuery = null, setupModContext = null, setupModRequest = 0, setupModNotice = '';
  let setupModOffset = 0, setupModTotal = 0, setupModSort = 'downloads';
  const sortScopeNote = sort => sort.startsWith('title-') ? ' Alphabetical order applies only to this loaded page, not the full Modrinth catalogue; pages are selected by downloads.' : '';
  const sortLabel = id => $(id).selectedOptions[0]?.textContent || 'Downloads';
  const SETUP_MOD_LOADERS = new Set(['fabric', 'paper', 'purpur', 'neoforge', 'forge']);
  const SETUP_PLUGIN_LOADERS = new Set(['paper', 'purpur']);
  const LOADER_DISPLAY = { vanilla: 'Vanilla', fabric: 'Fabric', paper: 'Paper', purpur: 'Purpur', neoforge: 'NeoForge', forge: 'Forge' };
  async function searchSetupMods(offset = 0, query = $('setup-mod-query').value.trim(), sort = $('setup-mod-sort').value) {
    const gameVersion = $('setup-version').value;
    const loader = $('setup-loader').value;
    if (!gameVersion || !SETUP_MOD_LOADERS.has(loader)) return;
    const token = ++setupModRequest;
    const context = setupModContext;
    const isPlugin = SETUP_PLUGIN_LOADERS.has(loader);
    const kindWord = isPlugin ? 'plugins' : 'mods';
    const loaderLabel = LOADER_DISPLAY[loader] || loader;
    setupModLoading = true; setupModNotice = ''; setupModQuery = query; setupModSort = sort; setupModHits = []; renderSetup();
    try {
      const result = await trackedCall('searchSetupMods', { query, gameVersion, offset, loader, sort, ...setupFilters.value({ plugin: isPlugin }) });
      if (token !== setupModRequest || context !== setupModContext) return;
      if (!Array.isArray(result?.hits) || !Number.isSafeInteger(result.total) || result.total < 0) throw new Error('Modrinth returned an invalid search result.');
      setupModHits = result.hits; setupModOffset = offset; setupModTotal = result.total;
      if (!setupModHits.length) setupModNotice = query ? `No ${loaderLabel} ${kindWord} for ${gameVersion} match “${query}”.` : `No ${loaderLabel} ${kindWord} found for ${gameVersion}.`;
    } catch (error) {
      if (token !== setupModRequest || context !== setupModContext) return;
      setupModHits = []; setupModOffset = 0; setupModTotal = 0; setupModNotice = `Couldn’t reach Modrinth: ${errorMessage(error)} You can add ${kindWord} later too.`;
    } finally { if (token === setupModRequest) { setupModLoading = false; renderSetup(); } }
  }
  function renderSetupMods(blocked, server) {
    const loader = $('setup-loader').value;
    const supportsMods = SETUP_MOD_LOADERS.has(loader);
    const isPlugin = SETUP_PLUGIN_LOADERS.has(loader);
    const kindWord = isPlugin ? 'plugins' : 'mods';
    const kindSingular = isPlugin ? 'plugin' : 'mod';
    const loaderLabel = LOADER_DISPLAY[loader] || loader;
    const version = $('setup-version').value;
    const context = JSON.stringify([loader, version]);
    if (setupModContext !== context) {
      setupModContext = context; setupModRequest++; setupModLoading = false;
      setupModHits = []; setupModQuery = null; setupModOffset = 0; setupModTotal = 0; setupModNotice = '';
      setupPickedMods.clear(); setupPickedPlace.clear(); setupChoosing = null;
    }
    $('setup-mods').hidden = !supportsMods || Boolean(server);
    if ($('setup-mods').hidden) setupFilters.close();
    if ($('setup-mods').hidden) return;
    if ($('setup-mods-title')) $('setup-mods-title').textContent = isPlugin ? 'Plugins' : 'Mods';
    $('setup-mod-list').setAttribute('aria-label', isPlugin ? 'Plugins' : 'Mods');
    $('setup-mod-query').setAttribute('aria-label', `Search ${kindWord}`);
    if ($('setup-mods-help')) $('setup-mods-help').textContent = isPlugin ? `Pick any ${loaderLabel} plugins from Modrinth. Players join with normal Vanilla Minecraft — no client installs needed.` : `Pick any ${loaderLabel} mods from Modrinth. Only ones that work with your version are shown; required extras are added for you.`;
    if ($('setup-mod-query')) $('setup-mod-query').placeholder = isPlugin ? 'Search plugins — e.g. EssentialsX, LuckPerms, Chunky' : 'Search mods — e.g. Sodium, Lithium, Waystones';
    if (version && !setupModLoading && setupModQuery === null && !setupModNotice) queueMicrotask(() => void searchSetupMods());
    for (const id of ['setup-mod-query', 'setup-mod-sort']) $(id).disabled = blocked || !version;
    $('setup-mod-search').disabled = blocked || !version || setupModLoading;
    setupFilters.sync({ disabled: blocked || !version, plugin: isPlugin });
    const status = $('setup-mod-status');
    const message = !version ? `Choose a Minecraft version to see compatible ${kindWord}.` : setupModLoading ? 'Searching Modrinth…' : setupModNotice;
    // Successful searches need no extra row. Keep active filters and page-only sorting accessible.
    status.classList.toggle('sr-only', !message);
    const notice = message || (setupFilters.describe().join(' · ') + sortScopeNote(setupModSort)).trim();
    if (status.textContent !== notice) status.textContent = notice;
    $('setup-mod-list').setAttribute('aria-busy', String(setupModLoading));
    $('setup-mod-previous').disabled = blocked || setupModLoading || setupModOffset === 0;
    $('setup-mod-next').disabled = blocked || setupModLoading || !setupModHits.length || setupModOffset + MOD_PAGE_SIZE >= setupModTotal || setupModOffset + MOD_PAGE_SIZE > 10000;
    $('setup-mod-page').textContent = setupModHits.length ? `${setupModOffset + 1}–${setupModOffset + setupModHits.length} of ${setupModTotal.toLocaleString()}` : 'No results loaded';
    const signature = JSON.stringify([setupModHits.map(h => h.projectId), [...setupPickedPlace], [...setupPickedMods.keys()], setupChoosing?.id ?? null, isPlugin, blocked]);
    if ($('setup-mod-list').dataset.signature !== signature) {
      $('setup-mod-list').dataset.signature = signature;
      let chooser = null;
      $('setup-mod-list').replaceChildren(...setupModHits.map(hit => {
        setupModTitles.set(hit.projectId, hit.title);
        const picked = setupPickedMods.has(hit.projectId);
        const row = element('li', 'setup-mod' + (picked ? ' is-picked' : ''));
        const icon = element('span', 'setup-mod-icon', hit.title.slice(0, 1).toUpperCase());
        icon.setAttribute('aria-hidden', 'true');
        if (hit.iconUrl) {
          const image = element('img'); image.alt = ''; image.loading = 'lazy'; image.referrerPolicy = 'no-referrer';
          image.addEventListener('error', () => image.remove(), { once: true });
          image.src = hit.iconUrl; icon.append(image);
        }
        const copy = element('div', 'setup-mod-copy');
        const heading = element('strong', '', hit.title); heading.title = hit.title;
        const description = element('span', 'setup-mod-description', hit.description || `by ${hit.author}`);
        description.title = description.textContent;
        copy.append(heading, description);
        if (picked && !isPlugin && setupPickedPlace.has(hit.projectId)) copy.append(element('span', 'setup-mod-place', modPicker.placeLabel(setupPickedPlace.get(hit.projectId))));
        const button = element('button', 'button button-small', picked ? 'Added ✓' : 'Add');
        button.type = 'button'; button.dataset.setupMod = hit.projectId; button.disabled = blocked;
        button.setAttribute('aria-pressed', String(picked)); button.setAttribute('aria-label', `${picked ? 'Remove' : 'Add'} ${hit.title}`);
        row.append(icon, copy, button);
        if (!picked && setupChoosing?.id === hit.projectId) {
          button.setAttribute('aria-expanded', 'true');
          chooser = modPicker.createPlacementChooser({ hit, value: setupChoosing.value, actionLabel: 'Add', disabled: blocked,
            onPick: value => { if (setupChoosing) setupChoosing.value = value; },
            onConfirm: value => { setupChoosing = null; if (setupPickedMods.size < 50) { setupPickedMods.set(hit.projectId, hit.title); setupPickedPlace.set(hit.projectId, value); } renderSetup(); focusSetupMod(hit.projectId); },
            onCancel: () => { setupChoosing = null; renderSetup(); focusSetupMod(hit.projectId); } });
          row.classList.add('is-choosing'); row.append(chooser);
        }
        return row;
      }));
      chooser?.focusChoice();
    }
    $('setup-mod-picked').hidden = !setupPickedMods.size;
    const pickedText = [...setupPickedMods].map(([id, title]) => !isPlugin && setupPickedPlace.has(id) ? `${title} (${modPicker.placeLabel(setupPickedPlace.get(id)).toLowerCase()})` : title);
    $('setup-mod-picked').textContent = setupPickedMods.size ? `${setupPickedMods.size} ${setupPickedMods.size === 1 ? kindSingular : kindWord} will be installed: ${pickedText.join(', ')}` : '';
  }
  const focusSetupMod = id => [...$('setup-mod-list').querySelectorAll('button[data-setup-mod]')].find(b => b.dataset.setupMod === id)?.focus();
  // ---------- Setup guide: Modrinth modpacks (.mrpack search + local import) ----------
  let setupModpackHits = [], setupModpackLoading = false, setupModpackQuery = null, setupModpackRequest = 0, setupModpackNotice = '';
  let setupModpackOffset = 0, setupModpackTotal = 0, setupModpackSelected = null;
  async function searchSetupModpacks(offset = 0, query = ($('setup-modpack-query')?.value || '').trim()) {
    if (!$('setup-modpack-form') || !bridgeReady) return;
    const token = ++setupModpackRequest;
    setupModpackLoading = true; setupModpackNotice = ''; setupModpackQuery = query; setupModpackHits = []; renderSetup();
    try {
      const result = await trackedCall('searchModpacks', { query, offset, sort: query ? 'relevance' : 'downloads' });
      if (token !== setupModpackRequest) return;
      if (!Array.isArray(result?.hits) || !Number.isSafeInteger(result.total)) throw new Error('Modrinth returned an invalid modpack search result.');
      setupModpackHits = result.hits; setupModpackOffset = offset; setupModpackTotal = result.total;
      if (!setupModpackHits.length) setupModpackNotice = query ? `No Modrinth modpacks match “${query}”.` : 'No Modrinth modpacks found.';
    } catch (error) {
      if (token !== setupModpackRequest) return;
      setupModpackHits = []; setupModpackOffset = 0; setupModpackTotal = 0; setupModpackNotice = `Couldn’t reach Modrinth: ${errorMessage(error)}`;
    } finally { if (token === setupModpackRequest) { setupModpackLoading = false; renderSetup(); } }
  }
  function selectSetupModpack(choice) {
    setupModpackSelected = choice;
    if (choice && $('setup-modpack-name')) $('setup-modpack-name').value = (choice.title || 'Modpack world').slice(0, 80);
    renderSetup();
    if (choice) $('setup-modpack-name')?.focus();
  }
  function renderSetupModpack(blocked, server) {
    if (!$('setup-modpack-form') || $('setup-modpack-form').hidden) return;
    const locked = blocked || Boolean(server);
    $('setup-modpack-query').disabled = locked;
    $('setup-modpack-search').disabled = locked || setupModpackLoading;
    $('setup-mrpack-pick').disabled = locked;
    $('setup-modpack-back').disabled = blocked;
    $('setup-modpack-status').textContent = setupModpackLoading ? 'Searching Modrinth modpacks…' : setupModpackNotice || (setupModpackQuery ? `Modpacks matching “${setupModpackQuery}”` : 'Popular Modrinth modpacks');
    $('setup-modpack-list').setAttribute('aria-busy', String(setupModpackLoading));
    $('setup-modpack-previous').disabled = locked || setupModpackLoading || setupModpackOffset === 0;
    $('setup-modpack-next').disabled = locked || setupModpackLoading || !setupModpackHits.length || setupModpackOffset + MOD_PAGE_SIZE >= setupModpackTotal || setupModpackOffset + MOD_PAGE_SIZE > 10000;
    $('setup-modpack-page').textContent = setupModpackHits.length ? `${setupModpackOffset + 1}–${setupModpackOffset + setupModpackHits.length} of ${setupModpackTotal.toLocaleString()}` : 'No modpacks loaded';
    const selKey = setupModpackSelected?.source === 'modrinth' ? setupModpackSelected.projectId : '';
    const sig = JSON.stringify([setupModpackHits.map(h => h.projectId), selKey, locked]);
    if ($('setup-modpack-list').dataset.signature !== sig) {
      $('setup-modpack-list').dataset.signature = sig;
      $('setup-modpack-list').replaceChildren(...setupModpackHits.map(hit => {
        const picked = selKey === hit.projectId;
        const row = element('li', 'setup-mod' + (picked ? ' is-picked' : ''));
        let icon;
        if (hit.iconUrl) { icon = element('img'); icon.src = hit.iconUrl; icon.alt = ''; icon.loading = 'lazy'; icon.referrerPolicy = 'no-referrer'; }
        else icon = element('span', 'setup-mod-icon');
        const copy = element('div');
        const metaBits = [hit.loaders?.slice(0, 2).join('/'), hit.gameVersions?.slice(-1)[0]].filter(Boolean).join(' · ');
        copy.append(element('strong', '', hit.title), element('span', '', (metaBits ? `${metaBits} — ` : '') + (hit.description || `by ${hit.author}`)));
        const btn = element('button', 'button button-small' + (picked ? '' : ' button-primary'), picked ? 'Selected ✓' : 'Select');
        btn.type = 'button'; btn.dataset.setupModpack = hit.projectId; btn.disabled = locked;
        row.append(icon, copy, btn);
        return row;
      }));
    }
    $('setup-modpack-selected').hidden = !setupModpackSelected;
    if (setupModpackSelected) {
      $('setup-modpack-selected-title').textContent = setupModpackSelected.title;
      $('setup-modpack-selected-meta').textContent = setupModpackSelected.meta;
      $('setup-modpack-name').disabled = locked;
      $('setup-modpack-create').disabled = locked;
      $('setup-modpack-clear').disabled = locked;
    }
  }
  $('setup-modpack-search')?.addEventListener('click', () => void searchSetupModpacks(0));
  $('setup-modpack-query')?.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void searchSetupModpacks(0); } });
  $('setup-modpack-next')?.addEventListener('click', () => { if (!$('setup-modpack-next').disabled) void searchSetupModpacks(setupModpackOffset + MOD_PAGE_SIZE, setupModpackQuery || ''); });
  $('setup-modpack-previous')?.addEventListener('click', () => { if (!$('setup-modpack-previous').disabled) void searchSetupModpacks(Math.max(0, setupModpackOffset - MOD_PAGE_SIZE), setupModpackQuery || ''); });
  $('setup-modpack-list')?.addEventListener('click', event => {
    const btn = event.target.closest('button[data-setup-modpack]');
    if (!btn || btn.disabled) return;
    const hit = setupModpackHits.find(h => h.projectId === btn.dataset.setupModpack);
    if (!hit) return;
    const meta = [hit.loaders?.join(', '), hit.gameVersions?.slice(-3).join(', '), hit.author ? `by ${hit.author}` : ''].filter(Boolean).join(' · ');
    selectSetupModpack({ source: 'modrinth', projectId: hit.projectId, title: hit.title, meta: meta || 'Modrinth modpack' });
  });
  $('setup-mrpack-pick')?.addEventListener('click', async () => {
    if ($('setup-mrpack-pick').disabled) return;
    try {
      const picked = await trackedCall('pickMrpack');
      if (!picked || !picked.token) return;
      const ins = picked.inspection || {};
      const title = ins.name || picked.filename.replace(/\.mrpack$/i, '');
      const meta = [ins.loader, ins.minecraftVersion, Number.isInteger(ins.serverFileCount) ? `${ins.serverFileCount} server files` : '', picked.filename].filter(Boolean).join(' · ');
      selectSetupModpack({ source: 'local', token: picked.token, title, meta });
    } catch (error) { showError(`Couldn’t inspect that .mrpack file: ${errorMessage(error)}`); }
  });
  $('setup-modpack-clear')?.addEventListener('click', () => selectSetupModpack(null));
  $('setup-modpack-form')?.addEventListener('submit', async event => {
    event.preventDefault(); if ($('setup-modpack-create').disabled || !setupModpackSelected) return;
    const generation = setupGeneration;
    const name = $('setup-modpack-name').value.trim();
    if (!name || /[\x00\x0d\x0a]/.test(name)) return invalid('setup-modpack-name', 'Give your modpack world a name.');
    $('setup-error').hidden = true;
    const payload = {
      name, javaExecutable: '', memoryMiB: Math.min(4096, setupMemoryGuide().max), eulaAccepted: true,
      source: setupModpackSelected.source,
      ...(setupModpackSelected.source === 'modrinth' ? { projectId: setupModpackSelected.projectId } : { token: setupModpackSelected.token }),
    };
    if (!await createOrImportForGuide('createServerFromMrpack', payload)) return;
    const serverId = setupServerId;
    const current = () => generation === setupGeneration && setupServerId === serverId && state.server?.id === serverId && $('setup-dialog').open;
    if (current() && setupServer()) {
      setupModpackSelected = null;
      fillMemory('setup-runtime-memory', profileMemoryMiB(setupServer()) ?? payload.memoryMiB);
      $('setup-runtime-feedback').textContent = 'Ready — Java, loader, mods, and memory are set up.';
      await loadSetupMetadata();
      if (current() && await saveSetup('address', false, false, generation)) await clearCreatedDraft(generation, serverId);
    }
  });
  $('setup-mod-search').addEventListener('click', () => void searchSetupMods());
  $('setup-mod-sort').addEventListener('change', () => void searchSetupMods(0));
  $('setup-mod-next').addEventListener('click', () => { if (!$('setup-mod-next').disabled) void searchSetupMods(setupModOffset + MOD_PAGE_SIZE, setupModQuery, setupModSort); });
  $('setup-mod-previous').addEventListener('click', () => { if (!$('setup-mod-previous').disabled) void searchSetupMods(Math.max(0, setupModOffset - MOD_PAGE_SIZE), setupModQuery, setupModSort); });
  for (const id of ['setup-loader', 'setup-version']) $(id).addEventListener('change', () => renderSetup());
  $('setup-mod-query').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void searchSetupMods(); } });
  $('setup-mod-list').addEventListener('click', event => {
    const button = event.target.closest('button[data-setup-mod]');
    if (!button || button.disabled) return;
    const id = button.dataset.setupMod;
    const hit = setupModHits.find(h => h.projectId === id);
    if (setupPickedMods.has(id)) { setupPickedMods.delete(id); setupPickedPlace.delete(id); }
    else if (SETUP_PLUGIN_LOADERS.has($('setup-loader').value)) { if (setupPickedMods.size < 50) setupPickedMods.set(id, setupModTitles.get(id) ?? id); }
    else if (setupChoosing?.id === id) setupChoosing = null;
    // Mods: ask where it goes first (server, players' game, or both); nothing is picked until the player confirms.
    else if (hit && setupPickedMods.size < 50) setupChoosing = { id, value: modPicker.placementChoices(hit).selected };
    renderSetup();
    if (!setupChoosing) focusSetupMod(id);
  });

  // ---------- Setup guide: one-click always-on PC ----------
  // The app-wide always-on role of older versions (pairing codes). Read only to offer turning it off.
  let alwaysOnStatus = null;
  // "Keep this group online": the last answer, the last good answer (kept while the group's PC can't be reached), the
  // group it belongs to, a change on its way, and a mode picked while off.
  let keepOnline = null, keepOnlineLast = null, keepOnlineError = '', keepOnlineFor = null, keepOnlineTurning = null, keepOnlineModeDirty = false, keepOnlineRan = false;
  // ---------- Recovery: exact-evidence status for group worlds ----------
  // Read-only evidence only. Nothing here starts, publishes, or recovers automatically: the explicit
  // captured-world click and confirmation stay required, and main rechecks the context before the call.
  let recoveryStatus = null, recoveryNotice = '', recoveryContext = '', recoveryRequest = 0;
  function syncRecoveryContext() {
    // The cached evidence belongs to one selected world of one hosting group; switching either clears it so
    // another world’s verdict is never shown for this selection.
    const context = JSON.stringify([state?.server?.id ?? null, state?.server?.group?.fingerprint ?? null]);
    if (context !== recoveryContext) { recoveryContext = context; ++recoveryRequest; recoveryStatus = null; recoveryNotice = ''; }
    return context;
  }
  async function refreshGroupRecovery() {
    const context = syncRecoveryContext();
    if (!bridgeReady || !state?.server?.group) { recoveryStatus = null; recoveryNotice = ''; renderGroupRecovery(); return; }
    const request = ++recoveryRequest;
    const current = () => request === recoveryRequest && context === recoveryContext;
    try {
      const result = await window.seedhost.call('groupRecoveryStatus');
      if (!current()) return;
      // Evidence that names another world (or another group) is refused outright: it must never stand in for
      // this selection’s own reading.
      if (!result || typeof result !== 'object' || result.serverId !== (state?.server?.id ?? null) || result.groupFingerprint !== (state?.server?.group?.fingerprint ?? null)) {
        recoveryStatus = null;
        recoveryNotice = 'The recovery evidence did not match the selected world; nothing was executed.';
      } else {
        recoveryStatus = result;
        recoveryNotice = '';
      }
    } catch (error) {
      if (!current()) return;
      recoveryStatus = null; recoveryNotice = (typeof errorMessage === 'function' ? errorMessage(error) : String(error?.message ?? error)).slice(0, 300);
    }
    renderGroupRecovery();
  }
  // Another PC is live-hosting this stopped group world right now (hosting.js asks the relay); null when unknown.
  function hostedElsewhereBy() {
    const server = state?.server;
    if (!server?.group || server.state !== 'offline' || server.stopRecovery || (typeof state?.busy === 'string' && state.busy.startsWith('stopServer'))) return null;
    try { return window.seedHosting?.hostedElsewhere?.(server.id) ?? null; } catch { return null; }
  }
  function renderGroupRecovery() {
    const el = $('group-recovery-status'), server = state?.server;
    if (!server?.group) { el.hidden = true; el.textContent = ''; el.dataset.state = 'off'; $('group-recovery-actions').hidden = true; return; }
    // While someone else hosts, the relay refusing this PC's recovery read is the expected answer, not an error.
    if (hostedElsewhereBy()) { el.hidden = true; el.textContent = ''; el.dataset.state = 'hosted-elsewhere'; $('group-recovery-actions').hidden = true; return; }
    const admission = recoveryStatus?.admission ?? null, observation = recoveryStatus?.remote?.observation ?? null;
    let text = '', stateName = 'loading';
    // Plain words only. While checking, and when this PC never hosted the world (nothing to recover here, the normal
    // state of a group world), no line is shown at all: recovery stays blocked either way.
    if (recoveryNotice) { text = `Couldn’t check whether this world needs recovering: ${recoveryNotice}`; stateName = 'blocked'; }
    else if (!recoveryStatus) text = '';
    else if (!admission) { text = ''; stateName = 'blocked'; }
    else if (observation && observation.owner && observation.owner !== state?.deviceId) { text = 'Another PC has this world right now, so it can’t be recovered here. Let them finish, or sort it out with them.'; stateName = 'refused'; }
    else if (admission.stopped && observation && observation.state !== 'stopped') { text = 'Your last stop didn’t reach the group. Try Stop again below, or give the world back to the group.'; stateName = 'publication-pending'; }
    else if (!observation || observation.state === 'cancelled') { text = 'The group couldn’t confirm who last hosted this world, so it can’t be recovered right now.'; stateName = 'blocked'; }
    else if (observation.reservation !== admission.revision.reservation || observation.generation !== admission.revision.generation || observation.snapshotId !== admission.revision.snapshotId || observation.lineage !== admission.revision.lineage) { text = 'The group’s record of this world doesn’t match this PC’s, so it can’t be recovered here. Don’t force it.'; stateName = 'blocked'; }
    else { text = 'This PC can recover the world. First make sure the old server has fully stopped (no Java still running), then click Confirm stopped & recover.'; stateName = 'ready'; }
    el.hidden = !text; el.textContent = text; el.dataset.state = stateName;
    const pending = stateName === 'publication-pending';
    $('group-recovery-actions').hidden = !pending;
    $('recovery-stop').disabled = !pending || !bridgeReady || isBusy() || !isStopped();
    $('recovery-park').disabled = !pending || !bridgeReady || isBusy() || !isStopped() || !state?.relay;
  }

  // ---------- Public address: one button on My server ----------
  // Each address belongs to the captured local server. Shared hosting has its own gateway controls.
  let publicStatus = null, publicTimer = null;
  let publicSelection = '', publicPort = null, publicGeneration = 0, publicRequest = 0, publicBusy = false;
  const PUBLIC_WORKING = ['downloading', 'approve', 'starting', 'creating', 'pending'];
  // playit switches a new agent off when the playit.gg account has more agents than its plan allows (the core reads
  // it from the agent's own log, public-address.ts AGENT_OVER_LIMIT_HELP). Function declarations: the setup guide
  // (earlier in this file) uses them too.
  function agentLimitHit(detail) { return typeof detail === 'string' && /more agents than its plan allows|over the agent limit|AgentDisabledOverLimit/i.test(detail); }
  function agentLimitHelp() { return 'playit switched off this PC’s agent because your playit.gg account has more agents than its plan allows. Remove agents you no longer use on playit.gg, then press Try again. Your approval is kept, so you won’t need to approve again.'; }
  /** A status detail worth showing to a person: a sentence, never an internal code such as "needs-always-on". */
  function plainDetail(detail) { return typeof detail === 'string' && /\s/.test(detail.trim()) ? detail.trim() : ''; }
  function syncPublicContext() {
    const id = state?.server?.id ?? '';
    const port = state?.server?.playerPort ?? null;
    if (id !== publicSelection || port !== publicPort) {
      publicSelection = id; publicPort = port; ++publicGeneration; ++publicRequest; publicStatus = null; publicBusy = false;
      $('public-value').textContent = ''; $('public-live').hidden = true;
    }
    return id;
  }
  async function refreshPublicAddress() {
    const id = syncPublicContext();
    if (!id || publicBusy) return;
    const generation = publicGeneration, request = ++publicRequest;
    try {
      const result = await window.seedhost.call('publicAddressStatus', { id });
      if (syncPublicContext() !== id || generation !== publicGeneration || request !== publicRequest) return;
      publicStatus = result;
    } catch (error) {
      if (syncPublicContext() !== id || generation !== publicGeneration || request !== publicRequest) return;
      publicStatus = { state: 'error', address: null, detail: String(error?.message ?? error), approveUrl: null };
    }
    renderPublicCard();
  }
  function renderPublicCard() {
    syncPublicContext();
    const status = publicStatus;
    const running = state?.server?.state === 'running';
    // The server's own playit address is shown (and copyable) as soon as playit created it, with an honest status
    // line. "Verified" still means Minecraft answered through it recently. A broken or changed route, an error, or
    // a group world hosted by another member never shows this PC's address.
    const join = typeof status?.joinAddress === 'string' && status.joinAddress ? status.joinAddress : null;
    const reserved = (typeof status?.reservedAddress === 'string' && status.reservedAddress) || status?.address || null;
    const stopped = status?.state === 'reachable' && !running;
    const st = stopped ? 'reserved' : status?.state ?? 'off', working = PUBLIC_WORKING.includes(st), card = $('public-card');
    const live = join && running ? join : null;
    const ownership = state?.server?.ownership;
    const remote = Boolean(state?.server?.group && ownership && ownership.owner && ownership.owner !== state?.deviceId && !['owned', 'hosting'].includes(ownership.state));
    // A group world resting on the always-on PC is not "hosted on another PC": whoever presses Start hosts it next.
    // Another member live-hosting it (hosting.js asks the relay) is never "resting": this PC's ledger still names
    // the always-on PC it handed the world to, so that alone cannot tell.
    const hostedBy = remote && typeof hostedElsewhereBy === 'function' ? hostedElsewhereBy() : null;
    // The world is parked on the always-on PC of a DIFFERENT group than the one it is in now (it was pointed at a new
    // group while handed on). It is not "hosted on another PC": choosing its holder's group again brings it back.
    const holderPeer = remote ? (state?.peers || []).find((peer) => peer.fingerprint === ownership.owner) ?? null : null;
    const strandedWith = holderPeer && holderPeer.fingerprint !== state?.relay?.fingerprint ? holderPeer : null;
    const parked = remote && !hostedBy && Boolean(state?.relay?.fingerprint) && ownership.owner === state.relay.fingerprint;
    // Cheap plumbing: when the relay already told us this world's exact remote holder published a verified join
    // address (same world-and-relay context as the multi-host card), show it instead of an unknown. Never fall
    // back to this PC's old reserved address, which does not belong to the current host.
    const remoteJoin = remote && typeof relayStatus !== 'undefined' && relayStatus && relayStatus.state === 'transferred' && relayStatus.owner !== state?.deviceId && relayStatus.holderEndpoint && Number.isSafeInteger(relayStatus.holderEndpoint.verifiedAt) && relayStatus.holderEndpoint.verifiedAt > 0 && typeof relayStatus.holderEndpoint.address === 'string' && relayStatus.holderEndpoint.address ? relayStatus.holderEndpoint.address : null;
    const PROBLEM = ['missing-binding', 'route-changed', 'agent-failure'];
    // A hosting group with its one shared address (or Keep this group online): the same address on every member's PC, whoever hosts.
    const ko = (typeof keepOnline !== 'undefined' ? keepOnline : null) ?? (typeof keepOnlineLast !== 'undefined' ? keepOnlineLast : null);
    const koActive = Boolean(state?.server?.group && ko && ko.mode !== 'off');
    const koAddress = koActive && typeof ko.address === 'string' && ko.address ? ko.address : null;
    const groupShared = (status?.groupShared === true && typeof status.address === 'string' && status.address ? status.address : null) || koAddress;
    const sharedVerified = Boolean(groupShared && status?.joinAddress === groupShared);
    const own = !groupShared && !koActive && !remote && reserved && ['reserved', 'reachable', 'pending'].includes(st) && !PROBLEM.includes(status?.readiness) ? reserved : null;
    const shownAddress = live ?? groupShared ?? remoteJoin ?? own;
    // A group world without a shared address keeps this PC's own address (as before v0.7.3): say what that means.
    const groupOwnNote = state?.server?.group && own ? ' This is this PC’s own address for the group’s world: friends can join with it while this PC hosts. When another member hosts, friends need that member’s address instead. ' + ($('group-address')?.dataset?.groupOwner === 'true' ? 'As the group owner, you can set up one address for the whole group under “Group address” below.' : 'The group owner can set up one address for the whole group.') : '';
    const sharedDetail = () => sharedVerified ? 'Friends can join now. This is your hosting group’s one address: the same address on every member’s PC, answered by whichever PC hosts.'
      : status?.hosting ? `This is your hosting group’s one address: the same address on every member’s PC. ${running ? 'This PC is hosting' : 'Someone is hosting'}, but Minecraft has not answered through it yet; Seed Hosting checks again automatically.`
      : 'This is your hosting group’s one address: the same address on every member’s PC. It answers whenever someone in the group is hosting.';
    const numeric = own && typeof status?.numericAddress === 'string' && status.numericAddress ? status.numericAddress : null;
    const READINESS_DETAIL = {
      'dns-failure': 'This address is brand new: its name can take a few minutes to appear in DNS. Seed Hosting checks again automatically; nothing needs to be recreated.',
      'game-failure': 'playit didn’t reach Minecraft through this address yet. If the server just started, give it a moment; Seed Hosting checks again automatically.',
      'provider-failure': 'Couldn’t reach playit to check the address right now. It retries automatically; the address itself is unchanged.',
      'agent-failure': 'playit says this PC’s agent is gone. Approve a new one; this world’s address names stay protected.',
      'missing-binding': 'This world’s saved address is missing on playit.gg, and Seed Hosting didn’t recreate it on its own. Check the tunnel on playit.gg before making a new one.',
      'route-changed': 'This world’s address on playit.gg now points somewhere else. Check it on playit.gg before sharing it with friends.',
    };
    const ownDetail = () => {
      if (!running) return groupOwnNote ? groupOwnNote.trim() + ' Start the server so friends can join.' : 'This is your world’s own address, and it stays the same every time. Start the server so friends can join.';
      if (st === 'pending') return 'playit is finishing your address (usually under a minute). You can already share it.' + groupOwnNote;
      const readiness = status?.readiness;
      if (readiness === 'dns-failure' || readiness === 'game-failure' || readiness === 'provider-failure') return READINESS_DETAIL[readiness] + groupOwnNote;
      return 'Checking that friends can reach your server through this address…' + groupOwnNote;
    };
    const overLimit = st === 'error' && agentLimitHit(status?.detail);
    card.dataset.state = st;
    card.hidden = st === 'unsupported';
    $('public-title').textContent = live ? 'Your world is open to friends 🎉' : groupShared ? 'Your group’s address' : hostedBy && !remoteJoin ? `Hosted by ${hostedBy}` : parked && !remoteJoin ? 'Resting with the group' : strandedWith && !working ? 'Stored with another group' : remote && !working ? 'Hosted on another PC' : own ? 'Your world’s address' : working ? 'Setting up your address…' : st === 'error' && status?.repairAction === 'approve-new-agent' ? 'playit no longer has this PC’s agent' : overLimit ? 'Your playit.gg account has too many agents' : st === 'error' ? 'Couldn’t set up the address' : 'Let friends join from anywhere';
    $('public-detail').textContent = live ? (groupShared ? sharedDetail() : status?.nameReady === false && numeric
        ? 'Verified: friends can join now (Minecraft → Multiplayer → Add Server). The name is brand new; if it doesn’t connect for someone yet, they can use the number address below.' + groupOwnNote
        : 'Verified on this PC. Friends put this in Minecraft → Multiplayer → Add Server.' + groupOwnNote)
      : groupShared ? sharedDetail()
      : remoteJoin ? `Join at ${remoteJoin} — the address the current host published through the group. It changes when hosting moves to another PC.`
      : own ? ownDetail()
      : st === 'approve' ? 'Sign in to playit.gg in the window that opened (or make a free account), then press Approve. You only do this once on this PC; every new world gets its address automatically after that.'
      : working ? 'This takes about a minute. You don’t need to do anything.'
      : st === 'error' && status?.repairAction === 'approve-new-agent' ? 'playit no longer has this PC’s agent (it was deleted on playit.gg), so this server’s old address is gone too. Press Approve a new playit agent: a playit window opens, and once you approve, this server gets a new address.'
      : overLimit ? agentLimitHelp()
      : st === 'error' ? plainDetail(status?.detail) || 'Something went wrong while setting up the address.'
      : hostedBy && !shownAddress ? `${hostedBy} is hosting this shared world right now, so friends join through their PC. You can host it after they stop.`
      : parked && !shownAddress ? 'Nobody is hosting this shared world right now. Press Start server to host it from this PC; its address is set up automatically when it starts.'
      : strandedWith && !shownAddress ? `This world is stored with another hosting group (${strandedWith.name} · ${formatEndpoint(strandedWith.host, strandedWith.port)}), not the group it is in now. Make sure the PC that keeps that group online is on with Seed Hosting open, then quit and reopen Seed Hosting here: it moves the world back to that group by itself.`
      : remote && !shownAddress ? 'Someone else in your group is hosting this world from their PC, and this PC doesn’t know their address yet. Ask whoever is hosting for it.'
      : READINESS_DETAIL[status?.readiness] ?? (plainDetail(status?.detail) || 'Get a free address your friends can type into Minecraft. It belongs to this world and stays the same every time.');
    $('public-steps').hidden = !working || Boolean(own);
    const order = ['download', 'approve', 'address'], now = st === 'approve' ? 'approve' : ['downloading', 'starting'].includes(st) && !status?.approveUrl ? 'download' : 'address';
    for (const li of $('public-steps').querySelectorAll('li')) {
      li.classList.toggle('is-now', li.dataset.step === now);
      li.classList.toggle('is-done', order.indexOf(li.dataset.step) < order.indexOf(now));
    }
    $('public-live').hidden = !shownAddress;
    $('public-value').textContent = shownAddress ?? '';
    // Second line: playit's number address works even while a brand-new name is still spreading through DNS.
    const showNumeric = Boolean(numeric && status?.nameReady !== true);
    $('public-reserved').hidden = !showNumeric;
    $('public-reserved-value').textContent = showNumeric ? numeric : '';
    // A shared world held elsewhere (or managed by Keep this group online) never reserves a duplicate personal tunnel.
    $('public-go').hidden = working || Boolean(shownAddress) || remote || koActive;
    // playit no longer has this PC's agent (deleted on playit.gg): Try again can't help; approving a new agent does.
    const needsNewAgent = st === 'error' && status?.repairAction === 'approve-new-agent';
    $('public-go').textContent = needsNewAgent ? 'Approve a new playit agent' : st === 'error' ? 'Try again' : 'Get my address';
    $('public-go').dataset.method = needsNewAgent ? 'publicAddressReapprove' : 'publicAddressEnable';
    $('public-approve').hidden = st !== 'approve';
    // Too many agents: the fix is on playit.gg's agents page, one click away.
    $('public-agents').hidden = !overLimit;
    // Only a real port problem offers "Fix server port" (a whole word: "playit reports…" is not one). A deleted
    // agent's only action is approving a new one.
    $('public-port-settings').hidden = st !== 'error' || needsNewAgent || !(status?.readiness === 'route-changed' || /\bport\b/i.test(status?.detail ?? ''));
    $('public-off').hidden = remote || needsNewAgent || (!own && st !== 'error');
    $('public-off').textContent = 'Disconnect locally';
    const blocked = !bridgeReady || isBusy() || publicBusy || !publicSelection;
    for (const id of ['public-go', 'public-approve', 'public-off', 'public-copy', 'public-port-settings', 'public-agents']) $(id).disabled = blocked;
    $('public-copy').disabled = blocked || !shownAddress;
    // Poll quickly while something is happening or any running server (solo or group) is not verified yet, slowly otherwise.
    const waitingForOnline = running && ((own && !live) || (groupShared && !sharedVerified));
    const wanted = working || waitingForOnline ? 1500 : 30000;
    if (publicTimer?.ms !== wanted) { clearInterval(publicTimer?.id); publicTimer = { ms: wanted, id: setInterval(() => void refreshPublicAddress(), wanted) }; }
  }

  async function publicAction(method) {
    const id = syncPublicContext();
    if (!id || publicBusy || isBusy()) return;
    const generation = publicGeneration, request = ++publicRequest;
    publicBusy = true; renderPublicCard();
    const finishLoading = window.seedLoading?.begin(busyLabels[method] || 'Opening public-address approval…');
    try {
      const result = await window.seedhost.call(method, { id });
      if (syncPublicContext() !== id || generation !== publicGeneration || request !== publicRequest) return;
      publicStatus = result;
    } catch (error) {
      if (syncPublicContext() !== id || generation !== publicGeneration || request !== publicRequest) return;
      publicStatus = { state: 'error', address: null, detail: String(error?.message ?? error), approveUrl: null };
    } finally {
      finishLoading?.();
      if (syncPublicContext() === id && generation === publicGeneration) { publicBusy = false; renderPublicCard(); }
    }
  }
  $('public-port-settings').addEventListener('click', () => {
    if (!syncPublicContext() || !bridgeReady || publicBusy || isBusy()) return;
    selectPage('server-settings');
    $('property-server-port')?.focus();
  });
  $('public-go').addEventListener('click', () => publicAction($('public-go').dataset.method === 'publicAddressReapprove' ? 'publicAddressReapprove' : 'publicAddressEnable'));
  $('public-off').addEventListener('click', () => publicAction('publicAddressDisable'));
  $('public-approve').addEventListener('click', () => publicAction('publicAddressOpenApproval'));
  $('public-agents').addEventListener('click', async () => {
    if ($('public-agents').disabled) return;
    try { await window.seedhost.call('openSetupLink', { page: 'playit-agents' }); } catch { /* the browser could not open; the text names the page */ }
  });
  $('app-notice-agents')?.addEventListener('click', async () => {
    try { await window.seedhost.call('openSetupLink', { page: 'playit-agents' }); } catch { /* the notice names the page too */ }
  });
  $('public-copy').addEventListener('click', async () => {
    if ($('public-copy').disabled) return;
    const value = $('public-value').textContent; if (!value) return;
    // The shown value is this server's own playit address (or the live remote holder's verified one); the card
    // never renders a stale, broken or other world's address, so what is shown is what is copied.
    try { await navigator.clipboard.writeText(value); $('public-copy').textContent = 'Copied ✓'; window.seedToast?.('Copied the address', 'success'); setTimeout(() => { $('public-copy').textContent = 'Copy'; }, 2000); } catch { /* text is selectable */ }
  });

  async function refreshAlwaysOn() {
    try { alwaysOnStatus = await window.seedhost.call('alwaysOnStatus'); } catch { alwaysOnStatus = null; }
    if (typeof renderKeepOnline === 'function') renderKeepOnline();
  }
  $('peers-tab').addEventListener('click', () => void refreshAlwaysOn());

  let snapshotContext = null;
  let snapshotRequest = 0;
  let snapshotLoading = false;
  let snapshots = null;
  let snapshotNotice = '';
  let backupPolicyBusy = false;
  let storagePanels = null;
  // Why a backup can't be deleted by hand (from listSnapshots' deleteBlock), said on hover/focus of its Delete button.
  const DELETE_BLOCK_HINTS = { current: 'The world’s current backup can’t be deleted.', pinned: 'Pinned. Unpin it to delete.', group: 'The group still needs this backup.', 'other-world': 'Another world still uses this backup.' };
  const MAX_PINNED_BACKUPS = 2; // mirrors src/core/hosting-prefs.ts (latest + 2 pins = 3-backup cap)
  function runningWorld() { return (state?.servers ?? []).some(entry => ['running', 'starting', 'stopping'].includes(entry.state)) || Boolean(state?.server && !isStopped()); }
  function renderStorage() {
    const blocker = runningWorld() ? 'Stop the running server first.' : null;
    if ($('settings-free-space')) $('settings-free-space').disabled = !bridgeReady || isBusy() || Boolean(blocker);
    if ($('settings-free-space-note')) { $('settings-free-space-note').textContent = blocker ?? ''; $('settings-free-space-note').hidden = !blocker; }
    window.seedStorage?.render();
  }
  function renderHistory() {
    const context = JSON.stringify([state?.server?.serverDir, state?.server?.storeDir, state?.server?.snapshotId]);
    if (context !== snapshotContext) { snapshotContext = context; snapshotRequest++; snapshotLoading = false; snapshots = null; snapshotNotice = ''; $('snapshot-list').replaceChildren(); $('backup-policy-feedback').textContent = ''; storagePanels?.world.reset(); }
    const server = state?.server;
    $('snapshot-history').hidden = !server;
    const prefs = server?.hostingPrefs || {};
    const retention = String(prefs.backupRetentionCount || 1);
    if ($('backup-retention') && $('backup-retention').value !== retention) {
      const opt = [...$('backup-retention').options].some(o => o.value === retention);
      $('backup-retention').value = opt ? retention : '1';
    }
    const mirrorDir = typeof prefs.backupMirrorDir === 'string' && prefs.backupMirrorDir ? prefs.backupMirrorDir : '';
    if ($('backup-mirror-path')) { $('backup-mirror-path').textContent = mirrorDir || 'Not set'; $('backup-mirror-path').title = mirrorDir; $('backup-mirror-path').classList.toggle('is-missing', !mirrorDir); }
    const policyLocked = !bridgeReady || isBusy() || !server || backupPolicyBusy;
    if ($('backup-retention')) $('backup-retention').disabled = policyLocked;
    if ($('pick-backup-mirror')) $('pick-backup-mirror').disabled = policyLocked;
    if ($('mirror-backup-now')) { $('mirror-backup-now').hidden = !mirrorDir; $('mirror-backup-now').disabled = policyLocked || !canSnapshot() || !snapshots?.length; }
    if ($('clear-backup-mirror')) { $('clear-backup-mirror').hidden = !mirrorDir; $('clear-backup-mirror').disabled = policyLocked; }
    $('refresh-snapshots').disabled = !bridgeReady || isBusy() || !server || snapshotLoading;
    $('snapshot-history-status').textContent = snapshotLoading ? 'Loading backups…' : snapshotNotice || (!server ? '' : !isStopped() ? 'Stop the server to restore.' : !ownsServer() ? 'Only the current host can restore.' : server.modInstallError ? 'Repair the mod install before restoring.' : snapshots?.length ? `${snapshots.length} backup${snapshots.length === 1 ? '' : 's'} · auto-saved on stop.` : 'No backups yet · saved on stop.');
    $('snapshot-history-status').dataset.hint = 'A backup is saved automatically each time you stop the server.';
    for (const button of $('snapshot-list').querySelectorAll('button[data-snapshot]')) button.disabled = !canSnapshot() || snapshotLoading || button.dataset.current === 'true';
    const canDelete = bridgeReady && !isBusy() && Boolean(server) && isStopped() && !snapshotLoading;
    for (const button of $('snapshot-list').querySelectorAll('button[data-delete-snapshot], button[data-confirm-delete]')) button.disabled = !canDelete;
    renderStorage();
    const pinsFull = (prefs.pinnedSnapshots?.length ?? 0) >= MAX_PINNED_BACKUPS;
    for (const button of $('snapshot-list').querySelectorAll('button[data-pin-snapshot]')) {
      const blockedByCap = pinsFull && button.dataset.pinned !== 'true';
      button.disabled = policyLocked || snapshotLoading || blockedByCap;
      button.title = blockedByCap ? `You can pin up to ${MAX_PINNED_BACKUPS} backups. Unpin one first.` : button.dataset.pinned === 'true' ? 'Unpin so normal cleanup can replace this backup' : 'Pin so cleanup keeps this backup (counts toward the 3-backup limit)';
    }
    if (bridgeReady && server && isStopped() && ownsServer() && snapshots === null && !snapshotLoading && !snapshotNotice) queueMicrotask(() => void loadSnapshots(false));
  }
  async function loadSnapshots(foreground = true) {
    if (!bridgeReady || !state?.server || snapshotLoading) return;
    const token = ++snapshotRequest, context = snapshotContext;
    snapshotLoading = true; snapshotNotice = ''; renderHistory();
    try {
      const result = await (foreground ? trackedCall('listSnapshots') : window.seedhost.call('listSnapshots'));
      if (token !== snapshotRequest || context !== snapshotContext) return;
      if (!Array.isArray(result) || result.some(item => typeof item.id !== 'string' || typeof item.current !== 'boolean' || !Number.isSafeInteger(item.fileCount) || !Number.isSafeInteger(item.bytes))) throw new Error('Invalid snapshot history.');
      snapshots = result;
      reconcileKeyed($('snapshot-list'), result.map((snapshot, idx) => {
        const title = snapshot.current ? 'Latest backup' : `Backup ${result.length - idx}`;
        return {
          key: snapshot.id,
          sig: JSON.stringify([snapshot.id, title, snapshot.current, snapshot.bytes, snapshot.fileCount, Boolean(snapshot.pinned), Boolean(snapshot.manual), snapshot.deleteBlock ?? null]),
          build: () => {
            const item = element('li', 'snapshot-item' + (snapshot.pinned ? ' is-pinned' : ''));
            const content = element('div');
            const titleRow = element('div', 'snapshot-title-row');
            titleRow.append(element('strong', 'snapshot-title', title));
            if (snapshot.pinned) titleRow.append(element('span', 'badge is-running snapshot-badge', 'Pinned'));
            if (snapshot.manual) titleRow.append(element('span', 'badge snapshot-badge', 'Manual'));
            const code = element('code', 'snapshot-identifier', snapshot.id.slice(0, 12)); code.title = snapshot.id;
            const meta = element('p', 'field-help', `${formatBytes(snapshot.bytes)} · ${snapshot.fileCount} files · `); meta.append(code);
            content.append(titleRow, meta);
            const actions = element('div', 'snapshot-actions');
            const pinBtn = element('button', 'button button-small' + (snapshot.pinned ? ' is-pinned' : ''), snapshot.pinned ? 'Unpin' : 'Pin');
            pinBtn.type = 'button'; pinBtn.dataset.pinSnapshot = snapshot.id; pinBtn.dataset.pinned = String(Boolean(snapshot.pinned));
            const button = element('button', 'button button-small', snapshot.current ? 'Current' : 'Restore…');
            button.type = 'button'; button.dataset.snapshot = snapshot.id; button.dataset.current = String(snapshot.current); button.setAttribute('aria-label', snapshot.current ? 'Current backup' : `Restore backup ${snapshot.id}`);
            const deleteBtn = element('button', 'button button-small button-quiet snapshot-delete', 'Delete');
            deleteBtn.type = 'button'; deleteBtn.dataset.deleteSnapshot = snapshot.id; deleteBtn.setAttribute('aria-label', `Delete ${title.toLowerCase()}`);
            const block = DELETE_BLOCK_HINTS[snapshot.deleteBlock] ? snapshot.deleteBlock : null;
            // Blocked rows keep a focusable button, so the reason is reachable on hover and by keyboard.
            if (block) deleteBtn.setAttribute('aria-disabled', 'true');
            deleteBtn.dataset.hint = block ? DELETE_BLOCK_HINTS[block] : 'Delete this backup to free space.';
            actions.append(pinBtn, button, deleteBtn);
            item.append(content, actions); return item;
          },
        };
      }));
    } catch (error) { if (token === snapshotRequest) { snapshots = null; snapshotNotice = `Couldn’t load backups: ${errorMessage(error)}. Press Refresh to try again.`; } }
    finally { if (token === snapshotRequest) { snapshotLoading = false; renderHistory(); } }
  }
  $('refresh-snapshots').addEventListener('click', () => { if (!$('refresh-snapshots').disabled) void loadSnapshots(); });
  async function saveBackupPolicy(patch, feedbackText) {
    const id = state?.server?.id; if (!id || backupPolicyBusy) return;
    backupPolicyBusy = true; $('backup-policy-feedback').textContent = 'Saving backup policy…'; renderHistory();
    const ok = await runAction('saveServerHostingPrefs', { id, ...patch });
    backupPolicyBusy = false;
    if (ok) $('backup-policy-feedback').textContent = feedbackText;
    else $('backup-policy-feedback').textContent = 'Could not save backup policy. Check the error above.';
    renderHistory();
  }
  $('backup-retention')?.addEventListener('change', () => {
    const n = Number($('backup-retention').value);
    if (Number.isSafeInteger(n) && n >= 1 && n <= 3) void saveBackupPolicy({ backupRetentionCount: n }, n === 1 ? 'Keeping the latest backup only.' : `Keeping the last ${n} backups.`);
  });
  $('pick-backup-mirror')?.addEventListener('click', async () => {
    const id = state?.server?.id; if (!id || $('pick-backup-mirror').disabled) return;
    const ok = await runAction('pickBackupMirrorDir', { id });
    if (ok) $('backup-policy-feedback').textContent = 'Backup mirror folder saved. New backups will copy there automatically.';
  });
  $('clear-backup-mirror')?.addEventListener('click', () => {
    if ($('clear-backup-mirror').disabled) return;
    void saveBackupPolicy({ clearBackupMirrorDir: true }, 'Cleared off-PC backup mirror folder.');
  });
  $('mirror-backup-now')?.addEventListener('click', async () => {
    const id = state?.server?.id; if (!id || $('mirror-backup-now').disabled) return;
    $('backup-policy-feedback').textContent = 'Mirroring latest backup…';
    const ok = await runAction('mirrorLatestBackup', { id }, result => {
      $('backup-policy-feedback').textContent = result?.filename ? `Mirrored ${result.filename} (${formatBytes(result.bytes || 0)}).` : 'Mirrored latest backup.';
    });
    if (!ok) $('backup-policy-feedback').textContent = 'Could not mirror backup. Check the error above.';
  });
  function closeDeleteConfirm(item, focus) {
    const confirm = item?.querySelector('.snapshot-delete-confirm');
    if (!confirm) return;
    confirm.remove();
    const actions = item.querySelector('.snapshot-actions'); if (actions) actions.hidden = false;
    if (focus) item.querySelector('button[data-delete-snapshot]')?.focus();
  }
  function openDeleteConfirm(button) {
    const item = button.closest('li'); if (!item || item.querySelector('.snapshot-delete-confirm')) return;
    for (const other of $('snapshot-list').querySelectorAll('li')) if (other !== item) closeDeleteConfirm(other, false);
    const confirm = element('div', 'snapshot-delete-confirm inline-confirm');
    confirm.setAttribute('role', 'group'); confirm.setAttribute('aria-label', 'Confirm delete');
    const yes = element('button', 'button button-small button-danger', 'Delete'); yes.type = 'button'; yes.dataset.confirmDelete = button.dataset.deleteSnapshot;
    const no = element('button', 'button button-small button-quiet', 'Keep'); no.type = 'button'; no.dataset.cancelDelete = 'true';
    confirm.append(element('span', 'snapshot-delete-question', 'Delete this backup?'), yes, no);
    confirm.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); closeDeleteConfirm(item, true); } });
    item.querySelector('.snapshot-actions').hidden = true;
    item.append(confirm);
    yes.focus();
  }
  async function deleteBackup(snapshotId) {
    const id = state?.server?.id; if (!id) return;
    let freed = null;
    const ok = await runAction('deleteSnapshot', { id, snapshotId }, result => { freed = result; });
    if (ok && freed) {
      const bytes = Number(freed.freedBytes) || 0, total = Number(freed.backupBytes) || 0;
      // Backups share unchanged files, so deleting one frees only what no other backup uses: say so plainly.
      $('backup-policy-feedback').textContent = bytes <= 0 ? 'Deleted. Other backups share all of its files.'
        : bytes < total * 0.95 ? `Freed ${formatBytes(bytes)} (other backups share the rest).` : `Freed ${formatBytes(bytes)}.`;
    }
    for (const item of $('snapshot-list').querySelectorAll('li')) closeDeleteConfirm(item, false);
    await loadSnapshots(false);
  }
  $('snapshot-list').addEventListener('click', async event => {
    const deleteBtn = event.target.closest('button[data-delete-snapshot]');
    if (deleteBtn) { if (!deleteBtn.disabled && deleteBtn.getAttribute('aria-disabled') !== 'true') openDeleteConfirm(deleteBtn); return; }
    const confirmBtn = event.target.closest('button[data-confirm-delete]');
    if (confirmBtn) { if (!confirmBtn.disabled) await deleteBackup(confirmBtn.dataset.confirmDelete); return; }
    if (event.target.closest('button[data-cancel-delete]')) { closeDeleteConfirm(event.target.closest('li'), true); return; }
    const pinBtn = event.target.closest('button[data-pin-snapshot]');
    if (pinBtn && !pinBtn.disabled && state?.server?.id) {
      const pinned = pinBtn.dataset.pinned !== 'true';
      const ok = await runAction('pinSnapshot', { id: state.server.id, snapshotId: pinBtn.dataset.pinSnapshot, pinned });
      if (ok) { $('backup-policy-feedback').textContent = pinned ? 'Backup pinned — protected from retention cleanup.' : 'Backup unpinned.'; await loadSnapshots(false); }
      return;
    }
    const button = event.target.closest('button[data-snapshot]');
    if (!button || button.disabled || !canSnapshot()) return;
    await runAction('restoreSnapshot', { snapshotId: button.dataset.snapshot });
    await loadSnapshots();
  });

  // One row per server on this PC. Only the server in use can run; deleting is guarded in the backend.
  function renderServers(blocked) { window.seedDashboard.renderServers(state, blocked); }
  function renderGettingStarted() {
    // Step 4 used to be "Add an always-on PC" (optional now, and set up per group); sharing an address is the next step.
    const checks = { server: Boolean(state?.server), start: state?.server?.state === 'running', friends: Boolean(state?.relay), address: Array.isArray(state?.servers) && state.servers.some(s => typeof s?.publicJoinAddress?.address === 'string' && s.publicJoinAddress.address.trim()) };
    for (const item of $('getting-started').querySelectorAll('li')) item.classList.toggle('is-done', checks[item.dataset.check] === true);
  }
  // The consent gate declines an unanswered offer after two minutes. Say so, count it down, and keep an
  // explicit record when it expires instead of letting the banner silently vanish.
  const HANDOFF_TIMEOUT_MS = 120000;
  let handoffSeen = null;        // { id, expiresAt, exact } for the offer currently on screen
  let handoffAnsweredId = null;  // the user already chose Accept or Decline for this offer
  let handoffExpiredNotice = '';
  function handoffDeadline(offer) {
    if (typeof offer?.expiresAt === 'number' && Number.isFinite(offer.expiresAt) && offer.expiresAt > 0) {
      if (!handoffSeen || handoffSeen.id !== offer.id) handoffSeen = { id: offer.id, expiresAt: offer.expiresAt, exact: true };
      return handoffSeen.expiresAt;
    }
    if (!handoffSeen || handoffSeen.id !== offer?.id) handoffSeen = { id: offer?.id, expiresAt: Date.now() + HANDOFF_TIMEOUT_MS, exact: false };
    return handoffSeen.expiresAt;
  }
  function handoffCountdown(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }
  let dismissedNotice = '';
  $('app-notice-dismiss').addEventListener('click', () => {
    dismissedNotice = $('app-notice-text').textContent;
    $('app-notice').hidden = true;
  });
  function renderAppNotices(blocked) {
    const offer = state?.incomingHandoff;
    const valid = Boolean(offer && typeof offer.id === 'string' && offer.id && typeof offer.source === 'string' && typeof offer.snapshotId === 'string');
    const now = Date.now();
    if (valid && handoffSeen?.id !== offer.id) { handoffExpiredNotice = ''; handoffAnsweredId = null; handoffDeadline(offer); }
    if (!valid && handoffSeen) {
      // The offer left getState: it either expired (the consent gate declines after two minutes) or the sender
      // withdrew it. Only an expiry this PC actually watched run out is reported, and never after an answer.
      const exact = handoffSeen.exact;
      if (handoffAnsweredId !== handoffSeen.id && now >= handoffSeen.expiresAt - (exact ? 0 : 3000)) handoffExpiredNotice = 'The hand-off offer expired; nothing was transferred.';
      handoffSeen = null;
    }
    // Stopping from Home or Friends (the running strip) still has to report a pending hand-off: the workspace
    // notice with its Retry button is out of sight there, so the same sentence goes to the app-wide notice area.
    const publishNotice = publishPending && !document.body.classList.contains('in-workspace') ? publishPending.message : '';
    const notice = (typeof state?.appNotice === 'string' && state.appNotice) || handoffExpiredNotice || publishNotice;
    // A poll is not a new warning. Reset the dismissal when the condition clears or changes.
    if (notice !== dismissedNotice) dismissedNotice = '';
    $('app-notice').hidden = !notice || notice === dismissedNotice;
    if (notice && $('app-notice-text').textContent !== notice) $('app-notice-text').textContent = notice;
    // Something is left to remove on playit.gg (its API can't delete agents): one button opens playit's Agents page.
    const agentsButton = $('app-notice-agents');
    if (agentsButton) agentsButton.hidden = !(notice && notice === state?.appNotice && state?.appNoticeAction === 'playit-agents');
    $('incoming-handoff').hidden = !valid;
    window.seedNotifications?.handoff?.(valid ? offer : null);
    if (valid) {
      const remaining = handoffDeadline(offer) - now;
      $('incoming-handoff-copy').textContent = `${offer.source} wants to hand a world over to this PC (backup “${offer.snapshotId}”). Nothing is answered until you choose, and an unanswered offer is declined automatically after 2 minutes.`;
      $('incoming-handoff-expiry').textContent = remaining > 0
        ? `Declined automatically in ${handoffCountdown(remaining)} · nothing is transferred until you accept.`
        : 'Expiring now…';
    } else $('incoming-handoff-expiry').textContent = '';
    // The receiver holds the mutation lock while awaiting this response. Only
    // another foreground action blocks consent; ordinary mutations stay fenced.
    for (const id of ['incoming-handoff-accept', 'incoming-handoff-decline']) $(id).disabled = !bridgeReady || Boolean(pendingMethod) || !valid;
  }
  for (const accepted of [false, true]) $('incoming-handoff-' + (accepted ? 'accept' : 'decline')).addEventListener('click', async () => {
    const button = $('incoming-handoff-' + (accepted ? 'accept' : 'decline'));
    const id = state?.incomingHandoff?.id; if (button.disabled || !id) return;
    handoffAnsweredId = id;
    $('incoming-handoff-feedback').textContent = 'Sending your response…';
    const ok = await runAction('respondIncomingHandoff', { id, accepted });
    if (state?.incomingHandoff?.id === id) $('incoming-handoff-feedback').textContent = ok ? 'Response sent; waiting for the pending handoff state to clear.' : 'Could not confirm your response. Check the error and retry.';
    else $('incoming-handoff-feedback').textContent = '';
  });
  // hosting.js learned that another PC started or stopped hosting the open group server: redraw the header.
  window.addEventListener('seedhost-hosting-changed', () => { if (state) render(); });
  let dismissedAddressNotice = '';
  $('address-health-dismiss').addEventListener('click', event => {
    const banner = $('address-health-banner');
    dismissedAddressNotice = banner.dataset.noticeKey || '';
    banner.hidden = true;
    if (event.detail === 0) event.currentTarget.blur();
  });
  function renderAddressHealth(blocked) {
    const banner = $('address-health-banner');
    if (!banner) return;
    const health = state?.addressHealth;
    const offers = health?.offers ?? [], gone = health?.deleted ?? [];
    const current = state?.server?.id;
    const old = offers.find(o => o.serverId === current);
    $('old-address').hidden = !old;
    if (old) {
      $('old-address-value').textContent = old.oldAddress || 'This PC’s address';
      const remove = $('old-address-remove');
      remove.disabled = blocked || old.removing;
      remove.onclick = () => runAction('oldAddressRemove', { id: old.serverId });
    }
    const relevant = a => a.find(x => x.serverId === current) || a[0];
    const lost = relevant(gone);
    const item = lost || relevant(offers.filter(o => !o.kept && !o.removing));
    if (!item) { dismissedAddressNotice = ''; delete banner.dataset.noticeKey; banner.hidden = true; return; }
    const noticeKey = `${item.serverId}|${lost ? 'deleted' : 'offer'}|${item.oldAddress || ''}|${item.groupAddress || ''}`;
    if (banner.dataset.noticeKey !== noticeKey) banner.dataset.noticeKey = noticeKey;
    if (dismissedAddressNotice && dismissedAddressNotice === noticeKey) { banner.hidden = true; return; }
    banner.hidden = false;
    const id = item.serverId, group = item.kind === 'group', member = group && !item.owner;
    const text = lost ? `${item.name}: ${group ? 'the group address' : 'the address'} was deleted on playit.gg.${member ? ' Ask the group owner to replace it.' : ''}`
      : `${item.name} now uses ${item.groupAddress}. Remove ${item.oldAddress || 'its old address'}?`;
    const msg = $('address-health-text'), primary = $('address-health-primary'), keep = $('address-health-keep');
    if (msg.textContent !== text) msg.textContent = text;
    const label = lost ? 'Set up a new address' : 'Remove';
    if (primary.textContent !== label) primary.textContent = label;
    keep.hidden = !!lost; primary.hidden = member;
    keep.disabled = primary.disabled = blocked || publicBusy;
    keep.onclick = () => runAction('oldAddressKeep', { id });
    primary.onclick = async () => {
      if (!lost) return runAction('oldAddressRemove', { id });
      if (member || (state?.server?.id !== id && !await runAction('selectServer', { id })) || state?.server?.id !== id) return;
      window.seedDashboard?.selectPage(group ? 'peers' : 'tunnels', true);
      if (group) await runAction('groupAddressSetup');
      else await publicAction('publicAddressReplace');
    };
  }

  function render() {
    const server = state?.server;
    const blocked = !bridgeReady || isBusy();
    renderZipImport();
    if (publicStatus) renderPublicCard();
    renderGroupRecovery();
    renderAppNotices(blocked);
    const closingGroup = state?.groupDisbands?.waiting?.[0], notice = closingGroup || state?.groupDisbands?.notices?.[0];
    if ($('disband-progress')) {
      $('disband-progress').hidden = !notice;
      if (notice) {
        const act = $('disband-act');
        $('disband-message').textContent = notice.text;
        act.textContent = closingGroup ? 'Cancel disband' : 'Dismiss';
        act.disabled = blocked;
        act.onclick = () => closingGroup ? runAction('cancelDisband',{fingerprint:notice.fingerprint}) : runAction('dismissDisbandNotice',{id:notice.id});
      }
    }
    renderAddressHealth(blocked);
    if (updateInfo?.staged || updateInfo?.latest) renderUpdates();
    const active = !isStopped() || isHosting();
    const profileEditable = !blocked && Boolean(server) && !active;
    const nextServerKey = server ? `${server.serverDir}\n${server.storeDir}` : null;
    if (nextServerKey !== serverKey) {
      serverKey = nextServerKey;
      $('setup-runtime-java').value = '';
      renderSetupJava();
      profileDirty = false;
      for (const id of ['java-executable', 'java-args', 'start-timeout', 'stop-timeout']) $(id).removeAttribute('aria-invalid');
    }
    $('app-version').textContent = state ? `v${state.version}` : 'App unavailable';
    const channel = /-(alpha|beta|test|rc)(?:\.|$)/i.exec(state?.version ?? '')?.[1]?.toUpperCase() ?? '';
    if ($('app-channel').textContent !== channel) $('app-channel').textContent = channel;
    $('app-channel').hidden = !channel;
    $('server-name').textContent = server?.name || 'No server yet';
    $('server-heading').textContent = serverKindLine(server);
    $('server-empty').hidden = Boolean(server);
    renderServers(blocked);
    $('server-info').hidden = !server;
    $('server-directory').textContent = server?.serverDir || '—';
    $('store-directory').textContent = server?.storeDir || '—';
    $('snapshot-id').textContent = server?.snapshotId || 'No backup yet';
    const ownership = server?.ownership;
    $('server-details').hidden = !server;
    $('ownership-state').textContent = !server ? '—' : !ownership ? 'Unknown · hosting blocked' :
      typeof ownership === 'object' ? `${ownership.state || 'Unknown'} · ${ownership.owner === state.deviceId ? 'this device' : 'another / unknown device'}` : String(ownership);
    const processLabels = { offline: 'Stopped', failed: 'Failed', running: 'Hosting', starting: 'Starting', stopping: 'Stopping' };
    const stopRecovery = server?.stopRecovery;
    const finishingStop = typeof state?.busy === 'string' && state.busy.startsWith('stopServer');
    const statusText = server ? stopRecovery ? 'Shutdown incomplete' : finishingStop ? 'Finishing Stop…' : processLabels[server.state] || `Unknown state: ${server.state}` : 'Not configured';
    $('server-status').className = 'sr-only';
    $('server-status').classList.toggle('is-running', server?.state === 'running');
    $('server-status').classList.toggle('is-working', ['starting', 'stopping'].includes(server?.state));
    $('server-status').classList.toggle('is-failed', server?.state === 'failed');
    const hostedBy = active ? null : hostedElsewhereBy();
    // "Address + server": the always-on PC runs the world only while nobody else does, so a friend's Start is still
    // offered there (the app asks that PC to hand the world over, docs/always-on.md). Any other host blocks Start.
    const keeperRuns = typeof keepOnlineRunsIt === 'function' && keepOnlineRunsIt(hostedBy);
    if (hostedBy) {
      const pill = $('server-status');
      const label = 'Hosted by ' + hostedBy;
      // Reuse the existing dot, avatar, and text node across routine polls so the live region never churns.
      if (pill.dataset.hostedBy !== hostedBy || pill.childNodes.length !== 3 || !pill.firstElementChild?.classList.contains('hosting-dot')) {
        const dot = document.createElement('span'); dot.className = 'hosting-dot'; dot.setAttribute('aria-hidden', 'true');
        const face = document.createElement('span'); face.className = 'profile-avatar profile-avatar-small'; face.setAttribute('aria-hidden', 'true');
        if (typeof window.seedProfiles?.paint === 'function') window.seedProfiles.paint(face, hostedBy);
        pill.replaceChildren(dot, face, document.createTextNode(label));
        pill.dataset.hostedBy = hostedBy;
      } else if (pill.lastChild?.nodeType === 3 && pill.lastChild.nodeValue !== label) {
        pill.lastChild.nodeValue = label;
      }
      pill.classList.add('is-elsewhere');
    } else {
      // One status model (seed · sprout · leaf · failed). The same dot node stays in place across renders, so its
      // colour morphs (CSS transition) instead of being replaced; only the label text changes.
      const pill = $('server-status');
      delete pill.dataset.hostedBy;
      serverStatusDot.dataset.state = !server ? 'seed' : stopRecovery || finishingStop || ['starting', 'stopping'].includes(server.state) ? 'sprout' : server.state === 'running' ? 'leaf' : server.state === 'failed' ? 'failed' : 'seed';
      if (pill.firstChild === serverStatusDot && pill.childNodes.length === 2 && pill.lastChild.nodeType === 3) { if (pill.lastChild.nodeValue !== statusText) pill.lastChild.nodeValue = statusText; }
      else pill.replaceChildren(serverStatusDot, document.createTextNode(statusText));
    }
    $('server-status').dataset.state = hostedBy ? 'elsewhere' : server?.state || 'none';
    $('import-server').disabled = blocked || active;
    // Who may rename is decided in renderFriends for group worlds (a group server's name belongs to the group owner).
    if (!server?.group) { renameAllowed = Boolean(server); renameOwnerDenied = false; }
    syncRenameNameControl(blocked);
    $('rename-server-save').disabled = blocked || Boolean(state?.busy) || renameTooLong();
    if (!$('rename-server-form').hidden && renameServerId !== (server?.id ?? null)) closeRename(false);
    $('start-server').disabled = blocked || !server || Boolean(server.modInstallError) || active || profileDirty || (!server.group && (!ownsServer() || !server.profile?.executable || !Array.isArray(server.profile?.args)));
    // Another member is live-hosting this group world: Start would only be refused, so it is not offered.
    if (hostedBy && !keeperRuns) $('start-server').disabled = true;
    $('stop-server').disabled = blocked || !server || Boolean(stopRecovery) || (!(server.processAlive ?? ['running', 'starting'].includes(server.state)) && !(server.group && isStopped() && ownership?.owner === state?.deviceId && ['owned', 'offered'].includes(ownership?.state)));
    renderPowerSwitch(server, stopRecovery, keeperRuns ? null : hostedBy);
    $('force-stop-server').hidden = !stopRecovery;
    $('force-stop-server').disabled = blocked || !stopRecovery;
    $('stop-recovery-reminder').hidden = !stopRecovery;
    $('create-snapshot').disabled = !canSnapshot();
    $('clean-up').disabled = blocked || !server || !isStopped();
    $('clean-up').setAttribute('aria-expanded', String(Boolean(storagePanels?.world.isOpen())));
    const recoverable = ownership?.owner === state?.deviceId && ownership?.state === 'uncertain' && !ownership?.offer && isStopped();
    $('recover-ownership').hidden = !recoverable;
    $('server-recovery-reminder').hidden = !recoverable;
    $('recover-ownership').disabled = blocked || !recoverable || Boolean(server?.modInstallError);
    $('java-executable').disabled = !profileEditable;
    $('java-args').disabled = !profileEditable;
    $('start-timeout').disabled = !profileEditable;
    $('stop-timeout').disabled = !profileEditable;
    $('save-profile').disabled = !profileEditable || !profileDirty;
    if (!profileDirty) {
      $('java-executable').value = server?.profile?.executable || '';
      $('java-args').value = server ? JSON.stringify(server.profile?.args || [], null, 2) : '';
      $('start-timeout').value = server?.profile?.startTimeoutSeconds ?? '';
      $('stop-timeout').value = server?.profile?.stopTimeoutSeconds ?? '';
    }
    $('profile-feedback').textContent = !server ? 'Create or import a server first.' : profileDirty ? 'Unsaved changes · save before starting.' : active ? 'Stop the server to edit these settings.' : 'Saved.';
    const hint = !server ? '' : !bridgeReady ? 'Seed Hosting can’t reach its background service; buttons are paused.' : isBusy() ? '' : active ? '' : hostedBy && keeperRuns ? `${hostedBy} is running the world for the group. Press Start to host it on this PC.` : hostedBy ? `${hostedBy} is hosting right now; you can host after they stop.` : server.modInstallError ? `${server.modInstallError}. Repair the mod files before starting.` : pendingOffer() ? 'Your world is being handed to another PC. Use Retry on that PC if it didn’t finish; if they decline, it comes back here.' : !ownsServer() ? ownership?.state === 'uncertain' && ownership.owner === state.deviceId ? 'No server process is tracked here. Confirm previous processes are stopped & recover local ownership before starting.' : server.group ? (server.groupCopy === 'behind' ? 'Press Start server to sync the latest world from the group and host it here.' : server.groupCopy === 'latest' ? 'You have the latest version of this world. Press Start server to host it here.' : 'Press Start server to host it here.') : 'This PC does not hold the latest copy of this world. Check the hand-over status before starting.' : profileDirty ? 'Save your launch settings before starting.' : '';
    const needsJava = Boolean(server) && !hint && !active && (!server.profile?.executable || !server.profile?.args?.length);
    $('server-action-hint').textContent = needsJava ? 'Choose Java before starting: open the Setup guide → Memory → Advanced: change Java.' : hint; $('server-action-hint').hidden = !needsJava && !hint;
    renderPublishPending(blocked);
    $('server-toolbar').hidden = !server;
    for (const id of ['mods-details', 'profile-details', 'console-section', 'server-status']) $(id).hidden = !server;
    if (typeof window.seedServerHeader?.sync === 'function') {
      const canEditGroupStopped = Boolean(server?.group && isStopped() && !hostedBy && ownership?.state === 'transferred' && ownership.owner !== state?.deviceId && !groupEditBlocker());
      const canEditPhoto = Boolean(server) && isStopped() && !hostedBy && (ownsServer() || canEditGroupStopped);
      const photoBlockReason = !server ? '' : !isStopped() ? 'Stop the server to change its photo' : hostedBy ? `${hostedBy} is hosting right now` : groupEditBlocker() || 'Available when this PC holds the world';
      window.seedServerHeader.sync({ state, blocked, publicStatus, keepOnline: keepOnline ?? keepOnlineLast, hostedBy, canEditPhoto, photoBlockReason, runAction });
    }
    $('console-tab').hidden = !server;
    if (!server && $('console-tab').getAttribute('aria-selected') === 'true') selectPage('operate');
    const logs = window.seedDashboard.logsFor(state);
    $('console-peek').hidden = !server || !logs.length;
    $('console-peek-line').textContent = logs.length ? logs[logs.length - 1] : 'No process output yet.';
    renderConsoleControls(blocked);
    $('console-empty').hidden = Boolean(logs.length);
    $('device-fingerprint').value = state?.deviceId || '';
    $('copy-fingerprint').disabled = !bridgeReady || !state?.deviceId;
    $('start-listener').disabled = blocked || Boolean(state?.peerEndpoint);
    $('start-listener').textContent = state?.peerEndpoint ? 'Listener active' : 'Start listener';
    $('copy-peer-details').disabled = !bridgeReady || !state?.peerEndpoint || !state?.deviceId;
    $('listener-status').textContent = state?.peerEndpoint ? 'LISTENING' : 'NOT LISTENING';
    $('listener-endpoint').textContent = state?.peerEndpoint ? formatEndpoint(state.peerEndpoint.host, state.peerEndpoint.port) : 'No listener endpoint';
    const localOnly = ['127.0.0.1', '::1', 'localhost'].includes(state?.peerEndpoint?.host);
    $('listener-help').textContent = state?.peerEndpoint ? localOnly ? 'Loopback only: other computers cannot reach this endpoint. No router or firewall configuration is changed.' : 'This is the actual listener endpoint, not proof of public reachability. No automatic NAT traversal.' : 'Start the listener to see the actual endpoint. An endpoint is not proof of public reachability.';
    // Status LEDs mirror authoritative state only: they never imply reachability beyond what is known.
    $('nav-server-led').className = server?.state === 'running' ? 'led led-ok' : ['starting', 'stopping'].includes(server?.state) ? 'led led-work' : server?.state === 'failed' ? 'led led-bad' : hostedBy ? 'led led-elsewhere' : 'led';
    $('device-led').className = bridgeReady ? 'led led-ok' : 'led led-bad';
    $('listener-led').className = state?.peerEndpoint ? 'led led-info' : 'led';
    renderPeerList();
    renderRelay();
    renderKeepOnline();
    renderKeepOnlineBannerAndBadges();
    renderMods();
    renderModBrowser();
    renderFriends();
    renderSetup();
    renderHistory();
    for (const id of ['peer-name', 'peer-fingerprint', 'peer-host', 'peer-port', 'add-peer']) $(id).disabled = blocked;
    if (!settingsDirty) {
      $('start-at-login').checked = state?.settings?.startAtLogin === true;
      if ($('start-minimized-to-tray')) $('start-minimized-to-tray').checked = state?.appPrefs?.startMinimizedToTray === true;
    }
    $('start-at-login').disabled = blocked;
    if ($('start-minimized-to-tray')) $('start-minimized-to-tray').disabled = blocked;
    $('save-settings').disabled = blocked || !settingsDirty;
    renderGettingStarted();
    $('settings-feedback').textContent = settingsDirty ? 'Unsaved preferences.' : 'Preferences loaded from this PC.';
    const busy = pendingMethod || state?.busy;
    // A long sub-step the backend names (e.g. updating Fabric Loader) replaces the generic progress text.
    const busyDetail = window.seedOptimize?.stepLabel?.(state?.busy) ?? window.seedModSafety?.busyText(state?.busy) ?? stopStepLabels[state?.busy] ?? null;
    window.seedLoading?.detail?.(busyDetail);
    $('activity-message').textContent = !bridgeReady ? 'App connection unavailable · actions blocked.' : busyDetail ?? (busy ? busyLabels[busy] || `Working: ${busy}` : 'Ready');
    $('activity-message').classList.toggle('is-busy', Boolean(busy));
    $('activity-message').classList.toggle('is-offline', !bridgeReady);

    $('settings-savebar').hidden = ['appearance', 'advanced', 'storage', 'help'].includes(settingsCategory) && !settingsDirty;
    window.seedDashboard.update(state, blocked);
    window.seedModSafety?.render(state, typeof modsEditable === 'function' ? !modsEditable() : blocked);
    window.seedOptimize?.render(state, blocked);
  }

  // The stopped-but-not-published state: the world is saved on this PC, only the hand-off is outstanding. Show the
  // backend's own sentence and keep "Retry hand-off" reachable even while the power switch is back in start mode.
  function renderPublishPending(blocked) {
    const card = $('publish-pending');
    if (!card) return;
    const server = state?.server, ownership = server?.ownership;
    const applicable = Boolean(publishPending && server && publishPending.serverId === server.id && isStopped()
      && ownership?.state === 'owned' && ownership.owner === state.deviceId);
    if (!applicable) { publishPending = null; card.hidden = true; return; }
    $('publish-pending-copy').textContent = publishPending.message;
    card.hidden = false;
    $('retry-publish').disabled = Boolean(blocked);
  }
  // "Undo the last mod change": puts back exactly the mods (and loader) this world last started with.
  for (const id of ['mod-undo', 'error-undo-mods']) $(id)?.addEventListener('click', () => {
    if ($(id).disabled) return;
    void runAction('undoModChange', undefined, () => {
      $('error-banner').hidden = true;
      window.seedToast?.('Put back the mods that last worked. Press Start.', 'success', 4000, null);
    });
  });
  $('retry-publish').addEventListener('click', async () => {
    if ($('retry-publish').disabled) return;
    // Same method the Stop button uses: with no process running the core retries publication only.
    const ok = await runAction('stopServer', undefined, null, null);
    if (ok) publishPending = null;
    void checkRelay(false);
  });

  // Start and Stop share one slot: the button shows the one action that applies now, and morphs through
  // Starting… / Stopping… while the process changes state. Both keep their ids, rules and click handlers.
  let powerPhase = null;
  function renderPowerSwitch(server, stopRecovery, hostedBy = null) {
    const slot = $('power-switch'); if (!slot) return;
    const busy = String(pendingMethod || state?.busy || '');
    const alive = Boolean(server) && Boolean(server.processAlive ?? ['running', 'starting', 'stopping'].includes(server.state));
    const starting = /^(startServer|startGroup)/.test(busy) || server?.state === 'starting';
    const stopping = busy.startsWith('stopServer') || busy.startsWith('forceStopServer') || server?.state === 'stopping';
    const startUsable = !$('start-server').disabled, stopUsable = !$('stop-server').disabled;
    // Stop also stays reachable for a stopped group world whose publication must be retried.
    let mode = stopRecovery || alive || stopping || (stopUsable && !startUsable) ? 'stop' : 'start';
    if (starting && !alive && !stopRecovery) mode = 'start';
    // A friend is hosting this group world: there is nothing to press here, so no disabled Start floats in the
    // header; the status pill names the host and the hint says when this PC can host.
    if (hostedBy && mode === 'start' && !starting) mode = 'elsewhere';
    const phase = stopping ? 'stopping' : starting ? 'starting' : mode === 'stop' ? 'running' : 'stopped';
    // While Minecraft boots, Stop is already live: it reads "Starting…" and offers "Cancel start" on hover.
    const booting = phase === 'starting' && mode === 'stop';
    slot.dataset.mode = mode;
    if (phase !== powerPhase) {
      slot.dataset.phase = phase;
      if (powerPhase !== null) { slot.classList.remove('is-changing'); void slot.offsetWidth; slot.classList.add('is-changing'); }
      powerPhase = phase;
    }
    // After a crash the next step is to start again (the crash card on Overview says what to fix first).
    $('start-server').querySelector('.power-label').textContent = phase === 'starting' && mode === 'start' ? 'Starting…' : server?.state === 'failed' && !alive ? 'Start again' : 'Start server';
    $('stop-server').querySelector('.power-label').textContent = phase === 'stopping' ? 'Stopping…' : booting ? 'Starting…' : 'Stop server';
    $('stop-server').classList.toggle('is-booting', booting);
    if (booting) $('stop-server').setAttribute('aria-label', 'Server is starting — stop it'); else $('stop-server').removeAttribute('aria-label');
    $('start-server').setAttribute('aria-busy', String(phase === 'starting' && mode === 'start'));
    $('stop-server').setAttribute('aria-busy', String(phase === 'stopping' || booting));
    document.querySelector('.server-workspace-header')?.setAttribute('data-phase', phase);
  }

  let renderedMods = null, renderedModsServerId = null;
  $('installed-mod-query').addEventListener('input', renderMods);

  // Installed-mod details (icon, summary, newer compatible version) come from a read-only Modrinth lookup.
  // It runs only while the Mods page is on screen, once per installed set; polls never refetch it.
  let modDetails = new Map(), modDetailsKey = null, modDetailsState = 'idle', modDetailsError = null, modDetailsToken = 0;
  const modsVisible = () => $('mods-details').getClientRects().length > 0;
  function loadModDetails() {
    const server = state?.server, mods = server?.mods;
    if (!bridgeReady || !server || server.modsError || !mods || !modsVisible()) return;
    const key = JSON.stringify([server.id, server.modTarget?.loader ?? null, server.modTarget?.gameVersion ?? null,
      ['server', 'client'].map(kind => (mods[kind] || []).map(mod => [mod.name, mod.size, mod.source?.versionId ?? null]))]);
    if (key === modDetailsKey) return;
    modDetailsKey = key;
    const token = ++modDetailsToken;
    if (!mods.server.length && !mods.client.length) { modDetails = new Map(); modDetailsState = 'ready'; modDetailsError = null; return; }
    modDetailsState = 'loading';
    Promise.resolve(window.seedhost.call('describeInstalledMods')).then((result) => {
      if (token !== modDetailsToken) return;
      const valid = result && Array.isArray(result.mods) && result.serverId === state?.server?.id;
      modDetails = new Map(valid ? result.mods.map(mod => [`${mod.kind}/${mod.name}`, mod]) : []);
      modDetailsState = 'ready'; modDetailsError = valid ? result.error || null : null;
      renderedMods = null; renderMods();
    }, (error) => {
      if (token !== modDetailsToken) return;
      modDetailsState = 'ready'; modDetailsError = errorMessage(error); modDetails = new Map();
      renderedMods = null; renderMods();
    });
  }
  if ('IntersectionObserver' in window) new IntersectionObserver((entries) => { if (entries.some(entry => entry.isIntersecting)) renderMods(); }).observe($('mods-details'));

  const formatCount = (n) => n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K` : String(n);
  // "sodium-fabric-0.5.8+mc1.20.4.jar" → "Sodium fabric": a readable name for jars Modrinth doesn't know.
  function modDisplayName(file) {
    const base = file.replace(/\.jar$/i, '').replace(/[-_ +](?:v?\d[\w.+-]*|mc\d[\w.+-]*)$/i, '').replace(/[-_]+/g, ' ').trim() || file;
    return base.charAt(0).toLocaleUpperCase() + base.slice(1);
  }
  function modIcon(title, iconUrl) {
    const icon = element('div', 'mod-icon mod-card-icon', (title || 'M').slice(0, 1).toLocaleUpperCase());
    try {
      const url = new URL(iconUrl);
      if (url.protocol === 'https:' && url.host === 'cdn.modrinth.com' && !url.username && !url.password) {
        const image = element('img');
        image.src = url.href; image.alt = ''; image.loading = 'lazy'; image.referrerPolicy = 'no-referrer';
        image.addEventListener('load', () => icon.classList.add('has-image'), { once: true });
        image.addEventListener('error', () => image.remove(), { once: true });
        icon.append(image);
      }
    } catch { /* A missing or untrusted icon leaves the letter tile. */ }
    return icon;
  }
  function iconButton(className, icon, label) {
    const button = element('button', className);
    button.type = 'button';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'icon'); svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use'); use.setAttribute('href', `#${icon}`); svg.append(use);
    button.append(svg); if (label) button.append(element('span', '', label));
    return button;
  }
  function modCard(kind, mod, index) {
    const detail = modDetails.get(`${kind}/${mod.name}`);
    const loading = !detail && modDetailsState === 'loading';
    const title = detail?.title || mod.source?.title || modDisplayName(mod.name);
    const item = element('li', 'mod-item mod-card');
    item.style.setProperty('--i', String(Math.min(index, 12)));
    if (loading) item.classList.add('is-loading');
    if (detail?.update) item.classList.add('has-update');
    const head = element('div', 'mod-card-head');
    const copy = element('div', 'mod-card-copy');
    const titleRow = element('div', 'mod-card-title-row');
    const heading = element('h4', 'mod-card-title', title); heading.title = title;
    titleRow.append(heading);
    const version = detail?.versionNumber || mod.source?.versionNumber;
    if (version) titleRow.append(element('span', 'mod-chip', version));
    if (detail?.downloads) titleRow.append(element('span', 'mod-downloads', `${formatCount(detail.downloads)} downloads`));
    copy.append(titleRow);
    const known = detail ? detail.origin !== 'manual' : Boolean(mod.source);
    const description = detail?.description
      || (loading ? '' : known ? 'No description on Modrinth.' : modDetailsError ? 'Details unavailable — Modrinth couldn’t be reached.' : 'Added from a file. Not found on Modrinth, so there are no details or updates.');
    const text = element('p', `mod-card-description${detail?.description ? '' : ' is-muted'}`, description);
    copy.append(text);
    head.append(modIcon(title, detail?.iconUrl), copy);
    item.append(head);
    if (detail?.update) {
      const strip = element('div', 'mod-update-strip');
      strip.append(element('span', 'mod-update-copy', `Update available · ${detail.update.versionNumber}`));
      const update = iconButton('button button-small mod-update', 'i-update', 'Update');
      update.dataset.modAction = 'update'; update.dataset.kind = kind; update.dataset.mod = mod.name;
      update.setAttribute('aria-label', `Update ${title} to ${detail.update.versionNumber}`);
      strip.append(update);
      item.append(strip);
    }
    const foot = element('div', 'mod-card-foot');
    const meta = element('div', 'mod-card-meta');
    const name = element('span', 'mod-name', mod.name); name.title = mod.name;
    meta.append(name, element('span', 'mod-size', formatBytes(mod.size)));
    meta.append(element('span', `mod-source ${known ? 'is-modrinth' : 'is-manual'}`, known ? 'Modrinth' : 'Added by hand'));
    const actions = element('div', 'mod-card-actions');
    const slug = detail?.slug || mod.source?.slug;
    if (slug) {
      const link = element('a', 'mod-card-link');
      link.href = `https://modrinth.com/mod/${encodeURIComponent(slug)}`; link.dataset.modAction = 'page'; link.dataset.slug = slug;
      link.title = 'View on Modrinth'; link.setAttribute('aria-label', `View ${title} on Modrinth`);
      link.append(iconButton('', 'i-external').firstChild);
      actions.append(link);
    }
    const remove = iconButton('text-button mod-remove', 'i-trash', 'Remove');
    remove.dataset.kind = kind; remove.dataset.name = mod.name;
    remove.setAttribute('aria-label', `Remove ${mod.name}`);
    actions.append(remove);
    foot.append(meta, actions);
    item.append(foot);
    return item;
  }
  function renderMods() {
    const server = state?.server;
    const mods = server?.mods || { server: [], client: [] };
    const editable = modsEditable();
    const loader = server?.modTarget?.loader || server?.mods?.loader || '';
    const isPlugins = loader === 'paper' || loader === 'purpur';
    const extPlural = isPlugins ? 'plugins' : 'mods';
    const extCap = isPlugins ? 'Plugins' : 'Mods';
    if ($('mods-heading-title')) $('mods-heading-title').textContent = isPlugins ? 'Installed plugins' : 'Installed mods';
    if ($('server-mods-title')) $('server-mods-title').textContent = isPlugins ? 'Server plugins' : 'Server mods';
    if ($('server-mods-help')) {
      $('server-mods-help').textContent = isPlugins ? 'Loaded on start. Players use Vanilla.' : 'Loaded on next start.';
      $('server-mods-help').dataset.hint = isPlugins ? 'Loaded by Paper/Purpur on start. Friends join with normal Vanilla Minecraft — no client mods required.' : 'Loaded by the server on its next start. Players usually need the same mods.';
    }
    if ($('mod-browser-tag')) $('mod-browser-tag').textContent = isPlugins ? 'COMPATIBLE PLUGINS' : 'COMPATIBLE MODS';
    if ($('mod-query')) $('mod-query').placeholder = isPlugins ? 'Search plugins, e.g. EssentialsX, LuckPerms, Chunky' : 'Search mods, e.g. Lithium';
    loadModDetails();
    const updates = [...modDetails.values()].filter(mod => mod.update).length;
    const total = mods.server.length + mods.client.length;
    $('mods-summary').textContent = server?.modsError ? `${extCap} unavailable` : server ? `${total} installed` : 'Server & client';
    $('mod-updates-pill').hidden = !updates;
    $('mod-updates-pill').textContent = updates ? `${updates} update${updates === 1 ? '' : 's'} available` : '';
    // Update all only when there is more than one: a single update has its own button on the mod.
    $('update-all-mods').hidden = updates < 2;
    $('update-all-mods').disabled = !editable;
    $('add-server-mods').disabled = !editable;
    $('add-client-mods').disabled = !editable;
    $('export-client-pack').disabled = !bridgeReady || isBusy() || Boolean(server?.modsError) || !mods.client.length;
    if ($('export-client-mrpack')) {
      const canMrpack = bridgeReady && !isBusy() && Boolean(server) && !server.modsError && !isPlugins && (mods.client.length > 0 || mods.server.length > 0);
      $('export-client-mrpack').disabled = !canMrpack;
      $('export-client-mrpack').title = isPlugins ? 'Paper/Purpur servers use server-side plugins — players join with normal Vanilla Minecraft.' : 'Export a Modrinth .mrpack file that friends can double-click into Modrinth App or Prism Launcher.';
    }
    const query = $('installed-mod-query').value.trim().toLocaleLowerCase();
    const signature = JSON.stringify([server?.id, mods, query, modDetailsState, modDetailsKey, modDetailsError, isPlugins]);
    if (signature !== renderedMods) {
      const nextServerId = server?.id ?? null;
      const firstPaint = renderedModsServerId !== nextServerId;
      renderedModsServerId = nextServerId;
      renderedMods = signature;
      for (const kind of ['server', 'client']) {
        $(`${kind}-mods-count`).textContent = String(mods[kind].length);
        const filtered = mods[kind].filter((mod) => {
          const detail = modDetails.get(`${kind}/${mod.name}`);
          return [mod.name, mod.source?.title, detail?.title, detail?.description].some(value => value && value.toLocaleLowerCase().includes(query));
        });
        const list = $(`${kind}-mods`);
        list.classList.toggle('is-entering', firstPaint);
        const emptyText = query ? `No installed ${extPlural} match this search.`
          : kind === 'server' ? (isPlugins ? 'No server plugins yet. Browse Modrinth plugins below or add a .jar file.' : 'No server mods yet. Browse Modrinth below or add a .jar file.') : 'No client-only mods yet. Add shaders, minimaps or other player-side mods here.';
        reconcileKeyed(list, filtered.map((mod, index) => {
          const detail = modDetails.get(`${kind}/${mod.name}`) ?? null;
          const loading = !detail && modDetailsState === 'loading';
          return {
            key: `${kind}/${mod.name}`,
            sig: JSON.stringify([mod, detail, loading, modDetailsError, isPlugins]),
            build: (prev) => {
              const card = modCard(kind, mod, index);
              // Reuse an already-loaded Modrinth icon <img> when only metadata around the card updated.
              const prevImg = prev?.querySelector('.mod-card-icon img');
              const nextIcon = card.querySelector('.mod-card-icon');
              const nextImg = nextIcon?.querySelector('img');
              if (prevImg && nextImg && prevImg.getAttribute('src') === nextImg.getAttribute('src')) {
                if (prev.querySelector('.mod-card-icon')?.classList.contains('has-image')) nextIcon.classList.add('has-image');
                nextImg.replaceWith(prevImg);
              }
              return card;
            },
          };
        }), () => element('li', 'field-help mod-empty', emptyText));
      }
    }
    for (const button of document.querySelectorAll('.mod-list button')) button.disabled = !editable;
    const blocker = groupEditBlocker();
    $('group-edit-hint').hidden = !server?.group;
    $('group-edit-hint').textContent = blocker ?? groupHeldNote() ?? (server?.group ? 'Shared with your hosting group.' : '');
    $('group-edit-hint').dataset.hint = server?.group ? 'Changes you make here are shared with everyone in your hosting group: they become the group’s newest world, whoever hosts next.' : '';
  }

  // Catalogue reads do not claim the mutation lock or call getState. A request token
  // prevents a slow response for an old server/target/query replacing newer results.
  const MOD_PAGE_SIZE = 20;
  let modTargetDirty = false;
  let modContext = null;
  let modRequest = 0;
  let modLoading = false;
  let modLoaded = false;
  let modHits = [];
  let modOffset = 0;
  let modTotal = 0;
  let modQuery = '';
  let modSort = 'downloads';
  let modNotice = '';
  let renderedCatalogue = null;
  let modChoosing = null; // { id, value } while "where should it go?" is open on one Mods tab result
  // The game version form lives in the Filters dropdown with sort, category and "works on" (same component as the guide).
  const modFilters = modPicker.createFilters({ id: 'mod-filters', host: $('mod-filters'), sort: $('mod-sort'), onChange: () => void searchMods(0),
    extras: [{ key: 'version', title: 'Game version', node: $('mod-target-form') }] });
  $('mod-target-open').addEventListener('click', () => modFilters.open('[data-bridge="mod-loader"] input:enabled, #mod-game-version'));
  const focusModInstall = id => [...$('mod-results').querySelectorAll('button[data-install]')].find(b => b.dataset.install === id)?.focus();
  const targetReady = () => !state?.server?.modsError && Boolean(state?.server?.modTarget?.loader && state?.server?.modTarget?.gameVersion);
  const modsEditable = () => bridgeReady && !isBusy() && Boolean(state?.server) && !state.server.modsError && isStopped() && sharedEditable();
  const projectInstalled = (hit) => ['server', 'client'].some((side) => (state?.server?.mods?.[side] || []).some((mod) => mod.source?.projectId === hit.projectId));

  function renderModBrowser() {
    const target = state?.server?.modTarget;
    const context = JSON.stringify([serverKey, target?.loader, target?.gameVersion, state?.server?.modsError]);
    if (context !== modContext) {
      modContext = context;
      modTargetDirty = false;
      modRequest++;
      modLoading = false;
      modLoaded = false;
      modHits = [];
      modTotal = 0;
      modOffset = 0;
      modNotice = '';
      renderedCatalogue = null;
      $('mod-loader').removeAttribute('aria-invalid');
      $('mod-game-version').removeAttribute('aria-invalid');
      modChoosing = null;
      if (targetReady() && !$('mods-panel').hidden && bridgeReady) queueMicrotask(() => void searchMods(0));
    }
    if (!modTargetDirty) {
      $('mod-loader').value = target?.loader || '';
      $('mod-game-version').value = target?.gameVersion || '';
    }
    for (const id of ['mod-loader', 'mod-game-version']) $(id).disabled = !modsEditable();
    $('save-mod-target').disabled = !modsEditable() || !modTargetDirty;
    const isPlugins = target?.loader === 'paper' || target?.loader === 'purpur';
    const extWord = isPlugins ? 'plugins' : 'mods';
    const extCap = isPlugins ? 'Plugins' : 'Mods';
    $('mod-target-open').hidden = !state?.server || Boolean(state.server.modsError) || targetReady() && !modTargetDirty;
    $('mod-target-feedback').textContent = state?.server?.modsError ? `${extCap} unavailable: ${state.server.modsError} Actions are blocked until metadata can be read safely.` : !state?.server ? 'Import a modded server to browse compatible mods.' : modTargetDirty ? 'Unsaved compatibility · save to update results. This does not install or change the loader.' : targetReady() ? `Showing ${extWord} for ${target.loader} ${target.gameVersion}${target.detected ? ' · detected from server' : ' · saved target'}.` : 'Loader or version could not be detected. Set both under Filters → Game version; this does not install the loader.';
    const searchable = bridgeReady && targetReady() && !modTargetDirty;
    $('mod-query').disabled = !searchable;
    $('mod-sort').disabled = !searchable;
    $('search-mods').disabled = !searchable || modLoading;
    $('search-mods').textContent = modLoading ? 'Searching…' : 'Search';
    $('mod-results').setAttribute('aria-busy', String(modLoading));
    $('mod-search-status').textContent = (state?.server?.modsError ? `${extCap} browsing is blocked while metadata is unavailable.` : !targetReady() ? `Save compatibility to browse ${extWord}.` : modTargetDirty ? 'Save compatibility before searching or installing.' : modLoading ? `Loading compatible ${extWord} from Modrinth…` : modNotice || (modLoaded ? modHits.length ? `${modQuery ? `Results for “${modQuery}”` : `${extCap} on Modrinth`} · ${sortLabel('mod-sort')}${filterNote(modFilters)} · ${modTotal.toLocaleString()} compatible projects.${isPlugins ? ' Plugins go on the server.' : ' Install asks whether each mod goes on the server or in the client pack.'}` : `No compatible ${extWord} found. Try a different search or compatibility target.` : `Open ${extCap} to browse compatible ${extWord}.`)) + sortScopeNote(modSort);
    const signature = JSON.stringify([modHits, state?.server?.mods, modChoosing?.id ?? null, isPlugins]);
    let chooser = null;
    if (signature !== renderedCatalogue) {
      renderedCatalogue = signature;
      reconcileKeyed($('mod-results'), modHits.map((hit) => {
        const installed = projectInstalled(hit);
        const choosing = modChoosing?.id === hit.projectId && !installed;
        return {
          key: hit.projectId,
          sig: JSON.stringify([hit, installed, choosing, choosing ? modChoosing.value : null, isPlugins]),
          build: (prev) => {
            const item = element('li', 'mod-project');
            item.dataset.projectId = hit.projectId;
            const icon = element('div', 'mod-icon', hit.title?.slice(0, 1) || 'M');
            const prevImg = prev?.querySelector('.mod-icon img');
            try {
              const url = new URL(hit.iconUrl);
              if (url.protocol === 'https:' && url.host === 'cdn.modrinth.com' && !url.username && !url.password) {
                if (prevImg && prevImg.getAttribute('src') === url.href) {
                  icon.append(prevImg);
                } else {
                  const image = element('img');
                  image.src = url.href; image.alt = ''; image.loading = 'lazy'; image.referrerPolicy = 'no-referrer';
                  image.addEventListener('error', () => image.remove(), { once: true });
                  icon.append(image);
                }
              }
            } catch { /* A missing or untrusted icon leaves a local text fallback. */ }
            const content = element('div', 'mod-project-content');
            content.append(element('h3', 'mod-project-title', hit.title), element('p', 'mod-project-author', `by ${hit.author || 'Unknown author'} · ${Number(hit.downloads || 0).toLocaleString()} downloads`), element('p', 'mod-project-description', hit.description));
            const suggested = isPlugins ? 'server' : modPicker.placementChoices(hit).selected;
            const actions = element('div', 'mod-project-actions');
            const page = element('button', 'text-button', 'View on Modrinth ↗');
            page.type = 'button'; page.dataset.slug = hit.slug;
            page.setAttribute('aria-label', `View ${hit.title} on Modrinth`);
            // Provenance on either side is not proof that every side/dependency is
            // present. Reuse the installer to review and safely repair partial installs.
            const installLabel = installed ? 'Repair / check' : 'Install';
            const install = element('button', 'button button-small', installLabel);
            install.type = 'button'; install.dataset.install = hit.projectId;
            install.setAttribute('aria-label', `${installLabel} ${hit.title}`);
            actions.append(element('span', 'mod-placement', suggested ? `Suggested: ${modPicker.placeLabel(suggested)}` : 'Review placement at install'), page, install);
            content.append(actions); item.append(icon, content);
            if (choosing) {
              install.setAttribute('aria-expanded', 'true');
              chooser = modPicker.createPlacementChooser({ hit, value: modChoosing.value, actionLabel: 'Install',
                onPick: value => { if (modChoosing) modChoosing.value = value; },
                onConfirm: value => void installChosen(hit.projectId, value),
                onCancel: () => { modChoosing = null; renderModBrowser(); focusModInstall(hit.projectId); } });
              content.append(chooser);
            }
            return item;
          },
        };
      }));
    }
    for (const button of $('mod-results').querySelectorAll('.mod-placement-confirm')) button.disabled = !modsEditable() || modTargetDirty || modLoading;
    for (const button of $('mod-results').querySelectorAll('button[data-install]')) {
      button.disabled = !modsEditable() || modTargetDirty || modLoading;
    }
    for (const button of $('mod-results').querySelectorAll('button[data-slug]')) button.disabled = !bridgeReady || Boolean(state?.server?.modsError);
    $('mod-previous').disabled = !searchable || modLoading || !modLoaded || modOffset === 0;
    $('mod-next').disabled = !searchable || modLoading || !modLoaded || !modHits.length || modOffset + MOD_PAGE_SIZE >= modTotal || modOffset + MOD_PAGE_SIZE > 10000;
    $('mod-page').textContent = modLoaded && modHits.length ? `${modOffset + 1}–${modOffset + modHits.length} of ${modTotal.toLocaleString()}` : 'No results loaded';
    modFilters.sync({ disabled: !searchable, plugin: isPlugins });
    syncBridges();
    chooser?.focusChoice();
  }
  async function installChosen(projectId, value) {
    if (!modsEditable() || modTargetDirty || modLoading) return;
    modChoosing = null;
    await runAction('installMod', { projectId, targets: modPicker.targetsFor(value) });
    // Installation is confirmed only by the read-back's provenance, never by a successful invoke.
    renderModBrowser(); focusModInstall(projectId);
  }

  async function searchMods(offset = 0, query = $('mod-query').value.trim(), sort = $('mod-sort').value) {
    if (!bridgeReady || !targetReady() || modTargetDirty) return;
    const token = ++modRequest;
    const context = modContext;
    modLoading = true;
    modHits = []; modSort = sort;
    modNotice = '';
    renderModBrowser();
    try {
      const isPlugins = ['paper', 'purpur'].includes(state?.server?.modTarget?.loader);
      const result = await trackedCall('searchMods', { query, offset, sort, ...modFilters.value({ plugin: isPlugins }) });
      if (token !== modRequest || context !== modContext) return;
      if (!Array.isArray(result?.hits) || !Number.isSafeInteger(result.total) || result.total < 0) throw new Error('Modrinth returned an invalid search result.');
      modHits = result.hits;
      modTotal = result.total;
      modOffset = offset;
      modQuery = query;
      modLoaded = true;
    } catch (error) {
      if (token !== modRequest || context !== modContext) return;
      modHits = []; modLoaded = false; modTotal = 0;
      modNotice = `Could not load Modrinth: ${errorMessage(error)} Use Search to try again.`;
    } finally {
      if (token === modRequest) { modLoading = false; renderModBrowser(); }
    }
  }

  window.addEventListener('seedhost-page-changed', () => {
    if (!$('mods-panel').hidden && !modLoaded && !modLoading) void searchMods(0);
  });
  for (const [id, event] of [['mod-loader', 'change'], ['mod-game-version', 'input']]) {
    $(id).addEventListener(event, () => {
      modTargetDirty = true; modRequest++; modLoading = false;
      $(id).removeAttribute('aria-invalid'); renderModBrowser();
    });
  }
  $('mod-target-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if ($('save-mod-target').disabled) return;
    const loader = $('mod-loader').value;
    const gameVersion = $('mod-game-version').value;
    if (!['fabric', 'quilt', 'forge', 'neoforge', 'paper', 'purpur'].includes(loader)) return invalid('mod-loader', 'Choose Fabric, Quilt, Forge, NeoForge, Paper, or Purpur.');
    if (!/^\d+(?:\.\d+){1,2}(?:-[0-9A-Za-z.]+)?$/.test(gameVersion) || gameVersion.length > 32) return invalid('mod-game-version', 'Enter the exact Minecraft version, for example 1.21.1, without spaces.');
    return runAction('saveModTarget', { loader, gameVersion }, () => {
      if (state.server?.modTarget?.loader !== loader || state.server?.modTarget?.gameVersion !== gameVersion) throw new Error('Saved compatibility could not be confirmed.');
      modTargetDirty = false; renderModBrowser();
      if (!modLoading) void searchMods(0);
    });
  });
  $('mod-search-form').addEventListener('submit', (event) => { event.preventDefault(); if (!$('search-mods').disabled) void searchMods(0); });
  $('mod-sort').addEventListener('change', () => void searchMods(0));
  $('mod-next').addEventListener('click', () => { if (!$('mod-next').disabled) void searchMods(modOffset + MOD_PAGE_SIZE, modQuery, modSort); });
  $('mod-previous').addEventListener('click', () => { if (!$('mod-previous').disabled) void searchMods(Math.max(0, modOffset - MOD_PAGE_SIZE), modQuery, modSort); });
  $('mod-results').addEventListener('click', async (event) => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    if (button.dataset.slug) {
      try { await window.seedhost.call('openModPage', { slug: button.dataset.slug }); }
      catch (error) { showError(`Could not open Modrinth: ${errorMessage(error)}`); }
    } else if (button.dataset.install) {
      const projectId = button.dataset.install;
      const hit = modHits.find((entry) => entry.projectId === projectId);
      const plugins = ['paper', 'purpur'].includes(state?.server?.modTarget?.loader);
      // A new mod first asks where it goes. Repair / check re-runs the automatic install of what is already there,
      // and plugins only ever go on the server.
      if (hit && !plugins && !projectInstalled(hit)) {
        modChoosing = modChoosing?.id === projectId ? null : { id: projectId, value: modPicker.placementChoices(hit).selected };
        renderModBrowser();
        if (!modChoosing) focusModInstall(projectId);
        return;
      }
      await runAction('installMod', { projectId });
      // Installation is confirmed only by the read-back's provenance, never by a
      // successful invoke (the user may have cancelled the native confirmation).
      renderModBrowser();
    }
  });


  let friendContext = null;
  let friends = null;
  let friendRequest = 0;
  let friendsLoading = false;
  let friendError = '';
  let groupClosed = false; // the group's always-on PC refuses this PC: the group was closed, or this PC removed
  let friendCheckedAt = 0;

  let friendsInFlight = false;
  let renderedFriends = null;
  const setNodeText = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
  function renderFriends() {
    const context = state?.relay?.fingerprint || null;
    if (context !== friendContext) {
      friendContext = context;
      friendRequest++; friends = null; friendsLoading = false; friendsInFlight = false; friendError = ''; groupClosed = false;
      renderedFriends = null; friendCheckedAt = 0;
      setNodeText($('friend-feedback'), context ? `You’re in the group on ${state.relay.name}.` : 'Not in a group yet.');
    }

    const showLoading = friendsLoading && !friends;
    const refreshBtn = $('refresh-friends');
    const nextRefreshDisabled = !bridgeReady || !context || friendsLoading;
    if (refreshBtn.disabled !== nextRefreshDisabled) refreshBtn.disabled = nextRefreshDisabled;
    setNodeText(refreshBtn, friendsLoading ? 'Refreshing…' : 'Refresh members');
    const busyAttr = String(showLoading);
    if ($('friend-list').getAttribute('aria-busy') !== busyAttr) $('friend-list').setAttribute('aria-busy', busyAttr);
    setNodeText($('group-status'), !context ? 'No group' : !bridgeReady ? 'Not checked · app unavailable' : showLoading ? 'Checking members…' : groupClosed ? 'Group closed' : friendError ? 'Unreachable · retry' : friends ? 'Members confirmed' : 'Not checked');
    setNodeText($('friend-last-checked'), friendCheckedAt ? `Members checked ${new Date(friendCheckedAt).toLocaleTimeString()}${friendError ? ' · it didn’t work' : ''}.` : '');
    const custodyLabels = {
      unknown: 'Hosting: unknown · the group hasn’t stored this world yet.',
      parked: 'Hosting: nobody · the world is waiting with the group.',
      pending: 'Hosting: a hand-over is in progress.',
      // The header already says the holder is live-hosting: say the same here rather than "not observed".
      held: friends?.holder && typeof hostedElsewhereBy === 'function' && hostedElsewhereBy() === friends.holder ? `Hosting: ${friends.holder} · live now` : `World held by ${friends?.holder} · hosting not observed`,
    };
    setNodeText($('friend-holder'), !context ? 'Join a group to see its members.' : friendError ? `Members unavailable: ${friendError} Refresh to try again.` : showLoading ? 'Checking members…' : friends ? custodyLabels[friends.custody] || custodyLabels.unknown : 'Not checked yet');
    const countHidden = !friends?.members?.length;
    if ($('nav-friend-count').hidden !== countHidden) $('nav-friend-count').hidden = countHidden;
    setNodeText($('nav-friend-count'), String(friends?.members?.length || 0));
    const members = friends?.members || [];
    const signature = JSON.stringify([members, friends?.owner ?? null, Boolean(friends?.canManage)]);
    if (signature !== renderedFriends) {
      renderedFriends = signature;
      reconcileKeyed($('friend-list'), members.map((member) => {
        const isOwner = member.fingerprint === friends?.owner;
        const canRemove = Boolean(friends?.canManage && !member.you && !isOwner);
        return {
          key: member.fingerprint || member.name,
          sig: JSON.stringify([member.name, Boolean(member.you), isOwner, canRemove]),
          build: () => {
            const item = element('li', 'friend-item');
            // Members show their photo and colour (or initial) the same way as on the Friends page.
            item.dataset.initial = String(member.name || '?').slice(0, 1).toUpperCase();
            // "You" is this PC: it wears this account's own look.
            if (typeof window.seedProfiles?.paint === 'function') window.seedProfiles.paint(item, member.you ? (window.seedProfiles.me?.() || member.name) : member.name);
            item.append(element('span', 'friend-name', member.name), element('span', 'subtle-label', isOwner ? (member.you ? 'You · group owner' : 'Group owner') : member.you ? 'You' : 'Can host'));
            if (canRemove) {
              const remove = element('button', 'text-button friend-remove', 'Remove');
              remove.type = 'button'; remove.dataset.removeFriend = member.fingerprint;
              remove.setAttribute('aria-label', `Remove ${member.name} from group`);
              remove.disabled = !bridgeReady || isBusy();
              remove.addEventListener('click', () => runAction('removeFriend', { fingerprint: member.fingerprint }, async result => {
                if (result?.removed) { await refreshFriends(); $('friend-feedback').textContent = `${member.name} was removed from your group.`; }
              }));
              item.append(remove);
            }
            return item;
          },
        };
      }));
    }
    for (const button of $('friend-list').querySelectorAll('[data-remove-friend]')) button.disabled = !bridgeReady || isBusy();
    // Any authenticated group member can rename the world (last write wins). A solo world is renamed locally.
    const renameServer = state?.server;
    // Keep the last verified membership steady across background polls so Disband, Leave, Group settings, and inline rename never blink.
    const verifiedMember = !friendError && Boolean(friends?.members?.some(member => member.you === true && member.fingerprint === state?.deviceId));
    const ownsGroup = Boolean(renameServer?.group && context && renameServer.group.fingerprint === context && friends && !friendError && friends.owner === state?.deviceId);
    const memberOfGroup = Boolean(renameServer?.group && context && renameServer.group.fingerprint === context && verifiedMember);
    renameAllowed = Boolean(renameServer) && (!renameServer.group || memberOfGroup);
    renameOwnerDenied = false;
    syncRenameNameControl(!bridgeReady || isBusy());
    if (!renameAllowed && !$('rename-server-form').hidden) closeRename(false);
    // Only the group owner can set up the group's shared address (playit.js draws that section on Tunnels).
    const groupOwner = String(Boolean(renameServer?.group && ownsGroup));
    const groupAddress = $('group-address');
    if (groupAddress?.dataset && groupAddress.dataset.groupOwner !== groupOwner) { groupAddress.dataset.groupOwner = groupOwner; window.dispatchEvent?.(new Event('seedhost-group-address-changed')); }
    if (context && friends && !friendError && !groupClosed) {
      window.seedAccounts?.syncGroupMembers?.(context, {
        closed: false,
        reachable: true,
        members: members.map((member) => ({ name: member.name, you: Boolean(member.you), owner: member.fingerprint === friends.owner })),
      });
    } else if (context && groupClosed) {
      window.seedAccounts?.syncGroupMembers?.(context, { closed: true, reachable: true, members: [] });
    }
    window.seedDashboard.updateGroupMembership({ id: state?.server?.id, fingerprint: state?.relay?.fingerprint,
      owner: Boolean(verifiedMember && friends.canManage === true && friends.owner === state.deviceId),
      member: Boolean(verifiedMember && friends.canManage === false && friends.owner !== state.deviceId),
      membersCanResetWorld: Boolean(verifiedMember && friends.membersCanResetWorld === true),
      closed: Boolean(groupClosed && !(friendsLoading && !friends) && state?.server?.group) });
  }
  function openFriendsDestination(destination) {
    window.seedDashboard.selectPage('friends', true);
    const button = destination === 'hosting'
      ? $('hosting-request-list')?.querySelector('[data-account-accept]:not(:disabled)')
      : $('friend-request-list')?.querySelector('[data-friend-accept]:not(:disabled)');
    const target = button || (!$('friends-inbox')?.hidden ? $('friends-inbox') : $('hosting-groups-card'));
    target?.scrollIntoView?.({ block: 'center' });
    if (button) button.focus();
  }
  window.addEventListener('seedhost-notification-open', async event => {
    if (event.detail?.destination === 'group') { void openKeepOnlineGroup(event.detail.fingerprint ?? null, event.detail.serverId ?? null); return; }
    if (event.detail?.destination === 'home') { window.seedDashboard.selectPage('home', true); return; }
    if (event.detail?.destination !== 'server') {
      openFriendsDestination(event.detail?.destination === 'hosting' ? 'hosting' : 'friends');
      return;
    }
    const id = event.detail.serverId;
    if (!state?.servers?.some(s => s.id === id) || !await runAction('selectServer', { id })) return;
    window.seedDashboard.selectPage('operate', true);
  });
  window.addEventListener('seedhost-group-action', async event => {
    const group = event.detail;
    if (!group || !/^[a-f0-9]{64}$/.test(group.fingerprint) || isBusy()) return;
    if (group.pending) {
      let locationToken;
      let locationChosen = false;
      if (window.seedLocationDialog && typeof window.seedhost?.call === 'function') {
        let info = null;
        try { info = await window.seedhost.call('sharedInstallLocation', { fingerprint: group.fingerprint }); }
        catch { info = null; }
        if (info && typeof info.defaultFolder === 'string') {
          const picked = await window.seedLocationDialog.chooseForShared(info);
          if (!picked?.confirmed) return;
          locationToken = picked.locationToken;
          locationChosen = true;
        }
      }
      $('hosting-group-feedback').textContent = 'Syncing the latest stopped server, acquiring hosting authority and starting…';
      let failure = '';
      const verifyStarted = () => {
        const server = state?.servers?.find(s => s.group?.fingerprint === group.fingerprint);
        if (!server || state?.pendingGroups?.some(g => g.fingerprint === group.fingerprint)) throw new Error('The group server was not confirmed in the library.');
      };
      const onFailure = reason => { failure = reason; };
      const ok = await (locationChosen
        ? runAction('startGroup', { fingerprint: group.fingerprint, locationToken }, verifyStarted, onFailure)
        : runAction('startGroup', { fingerprint: group.fingerprint }, verifyStarted, onFailure));
      $('hosting-group-feedback').textContent = ok ? 'Group Start completed.' : startGroupFeedback(failure);
      window.dispatchEvent(new Event('seedhost-account-changed'));
    } else if (typeof group.serverId === 'string') {
      if (!await runAction('selectServer', { id: group.serverId })) return;
      window.seedDashboard.selectPage(group.openPage === 'operate' ? 'operate' : 'peers', true);
    }
  });
  // Friends → New group: open the chosen world's Sharing → Group page, where its hosting group is created.
  window.addEventListener('seedhost-open-world', async event => {
    const id = event.detail?.serverId;
    if (typeof id !== 'string' || !state?.servers?.some(s => s.id === id) || isBusy()) return;
    if (state?.server?.id !== id && !await runAction('selectServer', { id })) return;
    window.seedDashboard.selectPage('peers', true);
  });
  // A failed group Start has very different causes; send the user to the right fix instead of always blaming Java.
  function startGroupFeedback(reason) {
    const text = String(reason || '').trim();
    if (/unreachable|timed out|ETIMEDOUT|ECONN|EHOST|no relay|not configured/i.test(text)) {
      return 'Start needs attention: the always-on PC could not be reached, so nothing was started. Check that it is on and open, then retry. Your unrelated servers are unchanged.';
    }
    if (/hosting this group|checked out by|nobody else may start|pending checkout|takes it over|has the world|is hosting right now|is starting the world|handing (it|the world) back|went back to the group|goes back to the group|while it was starting|finish starting/i.test(text)) {
      return `Start needs attention: ${text}`;
    }
    if (/Java|runtime|launch profile|executable/i.test(text)) {
      return 'Start needs attention. This PC needs its local Java for the received world: open the server’s Settings → Java & memory, choose a runtime, then retry Start. Your unrelated servers are unchanged.';
    }
    return `Start needs attention: ${text || 'check the message above, then retry.'}`;
  }
  window.addEventListener('seedhost-open-friends-page', () => { openFriendsDestination('friends'); });
  window.addEventListener('seedhost-account-changed', () => { void refresh(); void refreshFriends(); });
  window.addEventListener('seedhost-group-settings-changed', () => { void refreshFriends(); });
  async function refreshFriends(foreground = false) {
    if (!bridgeReady || !friendContext || friendsInFlight) return;
    const token = ++friendRequest;
    const context = friendContext;
    friendsInFlight = true;
    // Background polls when members are already loaded stay silent so Group settings / Disband / members never flicker.
    const showSpinner = foreground || !friends;
    if (showSpinner) { friendsLoading = true; friendError = ''; groupClosed = false; renderFriends(); }
    const finishLoading = foreground ? window.seedLoading?.begin('Refreshing hosting-group members…') : null;
    try {
      const result = await window.seedhost.call('listFriends');
      if (token !== friendRequest || context !== friendContext) return;
      if (!Array.isArray(result?.members) || !['unknown', 'parked', 'pending', 'held'].includes(result.custody) ||
          (result.custody === 'held' ? typeof result.holder !== 'string' || !result.holder.trim() : result.holder !== null)) throw new Error('Relay returned invalid members.');
      const previousCustody = friends ? `${friends.custody}:${friends.holder ?? ''}` : null;
      friends = result;
      friendError = '';
      groupClosed = false;
      // Who holds the world is exactly what the Multi-host card reports; a change here means its cached read is stale.
      if (previousCustody !== null && previousCustody !== `${result.custody}:${result.holder ?? ''}` && state?.relay) void checkRelay(false);
    } catch (error) {
      if (token !== friendRequest || context !== friendContext) return;
      friends = null;
      groupClosed = /no longer admits this PC/.test(String(error?.message ?? error));
      friendError = groupClosed ? 'This group was closed by its owner, or you were removed from it.'
        : /invalid members|invalid relay friends|invalid group (owner|permissions)/i.test(String(error?.message ?? error))
        ? 'Group information could not be verified.'
        : 'Check your connection and that the always-on PC is running.';
    } finally {
      finishLoading?.();
      if (token === friendRequest) { friendsInFlight = false; friendsLoading = false; friendCheckedAt = Date.now(); renderFriends(); }
      if (token === friendRequest && typeof refreshKeepOnline === 'function' && (foreground || Date.now() - keepOnlineFreshAt > 1500)) void refreshKeepOnline(foreground);
    }
  }
  $('refresh-friends').addEventListener('click', () => { if (!$('refresh-friends').disabled) void refreshFriends(true); });

  // ---- "Keep this group online" (Always-on 2/2, docs/always-on.md): one switch per group on the PC that stays on, the
  // two modes as a clear choice, and a status every member understands. The switch means "this PC keeps it online".
  const KEEP_ONLINE_MODES = { off: 'Off', address: 'Address + hand-offs', server: 'Address + server' };
  const ADDRESS_ONLINE = new Set(['reachable', 'reserved', 'ready', 'ok', 'running', 'live', 'verified']);
  const ADDRESS_SETUP = new Set(['starting', 'downloading', 'creating', 'pending', 'awaiting-approval', 'connecting', 'verifying', 'checking']);
  let keepOnlineFreshAt = 0;
  let keepOnlineTimer = null;
  let keepOnlineInFlight = null;
  let keepOnlineFailSince = 0;
  let keepOnlineMoveOpen = false;
  let keepOnlineRequestsList = [];
  let keepOnlineRequestsAt = 0;
  let keepOnlineRequestsInFlight = null;
  const setText = (el, next) => { if (el && el.textContent !== next) el.textContent = next; };
  function formatLastSeen(ts) {
    if (!Number.isFinite(ts) || ts <= 0) return '';
    const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (sec < 45) return 'just now';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    return `${Math.floor(hr / 24)}d ago`;
  }
  function keepOnlinePhase(k) {
    if (!k || k.mode === 'off') return null;
    if (!k.keptByThisPc && !k.addressPhase && !k.address) return null;
    if (k.addressPhase === 'online' || k.addressPhase === 'setup' || k.addressPhase === 'needs-setup' || k.addressPhase === 'error') return k.addressPhase;
    if (ADDRESS_ONLINE.has(k.addressState) && k.address) return 'online';
    if (k.addressState === 'error') return 'error';
    if (k.addressState === 'off' || k.addressState === 'none') return 'needs-setup';
    if (ADDRESS_SETUP.has(k.addressState)) return 'setup';
    return k.keptByThisPc ? 'needs-setup' : null;
  }
  function syncKeepOnlinePolling(k, phase) {
    const hasGroup = Boolean(state?.server?.group && bridgeReady);
    const fast = hasGroup && Boolean(k && (phase === 'setup' || k.waitingForOwner));
    const wanted = !hasGroup ? 0 : fast ? 2500 : 15000;
    if (keepOnlineTimer?.ms === wanted) return;
    clearInterval(keepOnlineTimer?.id);
    keepOnlineTimer = wanted ? { ms: wanted, id: setInterval(() => { if (!isBusy() && !document.hidden) void refreshKeepOnline(); }, wanted) } : null;
  }
  function syncFriendsTabLabel() {
    const friendsTab = $('friends-tab');
    if (!friendsTab) return;
    const inboxCount = Number(friendsTab.dataset.inboxCount) || 0;
    const koCount = Number(friendsTab.dataset.keepOnlineCount) || 0;
    const parts = [];
    if (inboxCount) parts.push(`${inboxCount} waiting`);
    if (koCount) parts.push(`${koCount} request${koCount === 1 ? '' : 's'} to keep a group online`);
    if (parts.length) friendsTab.setAttribute('aria-label', `Friends, ${parts.join(', ')}`);
    else friendsTab.removeAttribute('aria-label');
  }
  window.seedSyncFriendsTabLabel = syncFriendsTabLabel;
  function renderKeepOnlineBannerAndBadges() {
    const list = Array.isArray(keepOnlineRequestsList) ? keepOnlineRequestsList : [];
    const ownerReqs = list.filter(entry => entry && entry.role === 'owner');
    window.seedNotifications?.keepOnline?.(list);
    const alertIds = ownerReqs.map(entry => entry.serverId || state?.servers?.find(s => s.group?.fingerprint === entry.fingerprint)?.id || null).filter(Boolean);
    window.seedDashboard?.setKeepOnlineAlerts?.(alertIds);
    const navAlert = $('nav-keep-online-alert');
    if (navAlert) {
      const nextText = ownerReqs.length ? String(ownerReqs.length) : '';
      if (navAlert.textContent !== nextText) navAlert.textContent = nextText;
      navAlert.hidden = ownerReqs.length === 0;
    }
    const friendsTab = $('friends-tab');
    if (friendsTab) {
      friendsTab.dataset.keepOnlineCount = String(ownerReqs.length);
      syncFriendsTabLabel();
    }
    const banner = $('keep-online-banner');
    if (!banner) return;
    const primary = ownerReqs[0] || list.find(entry => entry && entry.role === 'requester') || null;
    if (!primary) { banner.hidden = true; delete banner.dataset.fingerprint; delete banner.dataset.device; delete banner.dataset.serverId; return; }
    banner.hidden = false;
    banner.dataset.role = primary.role;
    banner.dataset.fingerprint = primary.fingerprint || '';
    banner.dataset.device = primary.device || '';
    banner.dataset.serverId = primary.serverId || '';
    const msg = primary.role === 'owner'
      ? `${primary.deviceName || 'A PC'} wants to keep ${primary.world || 'your world'} online.`
      : `Waiting for ${primary.ownerName || 'the group owner'} to allow keeping ${primary.world || 'this world'} online.`;
    if ($('keep-online-banner-text').textContent !== msg) $('keep-online-banner-text').textContent = msg;
    const isOwner = primary.role === 'owner';
    $('keep-online-banner-allow').hidden = !isOwner;
    $('keep-online-banner-decline').hidden = !isOwner;
    $('keep-online-banner-allow').disabled = !isOwner || isBusy();
    $('keep-online-banner-decline').disabled = !isOwner || isBusy();
    $('keep-online-banner-view').disabled = isBusy();
  }
  async function refreshKeepOnlineRequests(force = false) {
    if (!bridgeReady || typeof window.seedhost?.call !== 'function') return;
    if (!force && Date.now() - keepOnlineRequestsAt < 10000) return;
    if (keepOnlineRequestsInFlight) return keepOnlineRequestsInFlight;
    keepOnlineRequestsInFlight = Promise.resolve().then(async () => {
      try {
        const result = await window.seedhost.call('keepOnlineRequests');
        keepOnlineRequestsAt = Date.now();
        if (Array.isArray(result)) { keepOnlineRequestsList = result; renderKeepOnlineBannerAndBadges(); }
      } catch { /* older fixtures or busy boot */ }
    }).finally(() => { keepOnlineRequestsInFlight = null; });
    return keepOnlineRequestsInFlight;
  }
  async function openKeepOnlineGroup(fingerprint, serverId = null) {
    if (isBusy()) return;
    const targetId = (serverId && state?.servers?.some(s => s.id === serverId) ? serverId : null)
      || (fingerprint ? state?.servers?.find(s => s.group?.fingerprint === fingerprint)?.id ?? null : null);
    if (targetId && state?.server?.id !== targetId) {
      if (!await runAction('selectServer', { id: targetId })) return;
    }
    if (targetId || (fingerprint && state?.server?.group?.fingerprint === fingerprint)) {
      window.seedDashboard?.selectPage('peers', true);
      void refreshKeepOnline();
      $('keep-online-card')?.scrollIntoView?.({ block: 'nearest' });
    } else {
      window.seedDashboard?.selectPage('friends', true);
    }
  }
  window.addEventListener('seedhost-keep-online-open', event => {
    void openKeepOnlineGroup(event.detail?.fingerprint ?? null, event.detail?.serverId ?? null);
  });
  for (const [id, allow] of [['keep-online-banner-allow', true], ['keep-online-banner-decline', false]]) {
    $(id)?.addEventListener('click', () => {
      const banner = $('keep-online-banner');
      const fingerprint = banner?.dataset?.fingerprint, device = banner?.dataset?.device;
      if (!fingerprint || !device || $(id).disabled) return;
      void runAction('keepOnlineApprove', { fingerprint, device, allow }, result => {
        if (state?.server?.group?.fingerprint === fingerprint && result) { keepOnline = result; keepOnlineLast = result; keepOnlineError = ''; keepOnlineFreshAt = Date.now(); }
      }).then(() => { renderKeepOnline(); return refreshKeepOnlineRequests(true); });
    });
  }
  $('keep-online-banner-view')?.addEventListener('click', () => {
    const banner = $('keep-online-banner');
    if (!banner || $('keep-online-banner-view').disabled) return;
    void openKeepOnlineGroup(banner.dataset.fingerprint || null, banner.dataset.serverId || null);
  });
  const cleanError = error => String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').replace(/^Relay refused: /, '');
  async function refreshKeepOnline(foreground = false) {
    const fingerprint = state?.server?.group?.fingerprint ?? null;
    if (keepOnlineFor !== fingerprint) { keepOnline = null; keepOnlineLast = null; keepOnlineError = ''; keepOnlineFailSince = 0; keepOnlineMoveOpen = false; }
    keepOnlineFor = fingerprint;
    if (!fingerprint || !bridgeReady) { keepOnline = null; renderKeepOnline(); return; }
    if (keepOnlineInFlight?.fingerprint === fingerprint) return keepOnlineInFlight.promise;
    const promise = (async () => {
      try {
        const result = await window.seedhost.call('keepOnlineStatus', { fingerprint });
        if (keepOnlineFor === fingerprint) {
          keepOnline = result; keepOnlineLast = result; keepOnlineError = ''; keepOnlineFailSince = 0; keepOnlineFreshAt = Date.now();
        }
      } catch (error) {
        if (keepOnlineFor === fingerprint) {
          const message = cleanError(error);
          if (!keepOnlineLast || foreground) {
            keepOnline = null; keepOnlineError = message;
          } else {
            // Smooth out transient background poll glitches (~35 s sustained threshold) so brief blips never flash offline.
            const now = Date.now();
            if (!keepOnlineFailSince) keepOnlineFailSince = now;
            if (now - keepOnlineFailSince >= 35000) { keepOnline = null; keepOnlineError = message; }
          }
        }
      }
      renderKeepOnline();
      if (publicStatus) renderPublicCard();
      // The header's Start depends on whether the host is the Address + server PC; repaint it when that answer changes.
      const runs = keepOnlineRunsIt(hostedElsewhereBy());
      if (runs !== keepOnlineRan) { keepOnlineRan = runs; render(); }
    })().finally(() => { if (keepOnlineInFlight?.promise === promise) keepOnlineInFlight = null; });
    keepOnlineInFlight = { fingerprint, promise };
    return promise;
  }
  /** Whether `host` (the PC live-hosting this group world) is the PC that keeps the group online in Address + server
   * mode, which hands the world over when a member presses Start. */
  function keepOnlineRunsIt(host) {
    const k = keepOnline ?? keepOnlineLast;
    return Boolean(host && k && k.mode === 'server' && !k.keptByThisPc && k.keptBy && k.fingerprint === state?.server?.group?.fingerprint && k.keptBy === host);
  }
  /** Who is hosting this group world right now, in plain words. */
  function keepOnlineHost(k) {
    const server = state?.server;
    if (server && !isStopped()) return 'This PC';
    const other = typeof hostedElsewhereBy === 'function' ? hostedElsewhereBy() : null;
    if (other) return other;
    // Only who hosts right now; the Address + server rule ("runs it whenever nobody else hosts") is in the explain line.
    return null;
  }
  function renderKeepOnline() {
    const card = $('keep-online-card');
    if (!card) return;
    card.hidden = !state?.server?.group;
    if (card.hidden) { syncKeepOnlinePolling(null, null); $('group-address-kept').hidden = true; $('group-address')?.classList.remove('is-kept-online'); return; }
    const fingerprint = state.server.group.fingerprint;
    if (keepOnlineFor !== fingerprint && bridgeReady && !keepOnlineInFlight) void refreshKeepOnline();
    const live = keepOnline, k = live ?? keepOnlineLast;
    const offline = Boolean((k && k.online === false) || (!live && keepOnlineLast && keepOnlineError));
    const offlineReason = (k && k.online === false ? k.offlineDetail : keepOnlineError) || '';
    const pending = keepOnlineTurning && keepOnlineTurning.fingerprint === fingerprint ? keepOnlineTurning : null;
    const on = Boolean(k?.keptByThisPc && k.mode !== 'off');
    const otherKeeps = Boolean(k && !k.keptByThisPc && k.mode !== 'off');
    const showToggle = !(otherKeeps && !k.waitingForOwner);
    const showOwnerActions = Boolean(otherKeeps && k.youOwn && !k.waitingForOwner);
    const toggleWrap = $('keep-online-toggle');
    if (toggleWrap && toggleWrap.hidden !== !showToggle) toggleWrap.hidden = !showToggle;
    const ownerActions = $('keep-online-owner-actions');
    if (ownerActions && ownerActions.hidden !== !showOwnerActions) ownerActions.hidden = !showOwnerActions;
    if (!showOwnerActions || offline) keepOnlineMoveOpen = false;
    const movePanel = $('keep-online-move-panel');
    if (movePanel && movePanel.hidden !== !(showOwnerActions && keepOnlineMoveOpen)) movePanel.hidden = !(showOwnerActions && keepOnlineMoveOpen);
    const ownerBusy = !showOwnerActions || offline || isBusy() || Boolean(pending);
    for (const id of ['keep-online-owner-off', 'keep-online-owner-move', 'keep-online-move-here', 'keep-online-move-cancel']) {
      const btn = $(id);
      if (btn) btn.disabled = id === 'keep-online-move-cancel' ? (isBusy() || Boolean(pending)) : ownerBusy;
    }
    const sw = $('keep-online-switch');
    const nextChecked = pending ? pending.mode !== 'off' : on;
    if (sw.checked !== nextChecked) sw.checked = nextChecked;
    const nextSwDisabled = !k || offline || isBusy() || Boolean(pending);
    if (sw.disabled !== nextSwDisabled) sw.disabled = nextSwDisabled;
    if (sw.getAttribute('aria-checked') !== String(nextChecked)) sw.setAttribute('aria-checked', String(nextChecked));
    card.classList.toggle('is-on', nextChecked);
    // The mode choice: what this PC does when it keeps the group online. While on here, a change applies at once.
    if (!keepOnlineModeDirty && k) {
      const targetRadio = $(`keep-online-mode-${on ? k.mode : (k.waitingForOwner ? (k.mode === 'off' ? 'address' : k.mode) : 'address')}`);
      if (targetRadio && !targetRadio.checked) targetRadio.checked = true;
    }
    if (pending && pending.mode !== 'off') {
      const pendingRadio = $(`keep-online-mode-${pending.mode}`);
      if (pendingRadio && !pendingRadio.checked) pendingRadio.checked = true;
    }
    const showModes = Boolean(k) && (on || Boolean(pending && pending.mode !== 'off') || Boolean(k.waitingForOwner)) && !(otherKeeps && !k.waitingForOwner);
    if ($('keep-online-modes').hidden !== !showModes) $('keep-online-modes').hidden = !showModes;
    for (const radio of document.querySelectorAll('#keep-online-modes input')) {
      if (radio.disabled !== nextSwDisabled) radio.disabled = nextSwDisabled;
    }
    setText($('keep-online-modes-legend'), on ? 'What this PC does' : 'What this PC would do');
    const helpEl = $('keep-online-switch-help');
    const nextHelp = otherKeeps
      ? `Managed by ${k.keptBy || 'another PC'}.`
      : k && !k.youOwn && !on ? 'Optional. Asks the group owner first.'
      : 'Optional. Keep a PC on for friends.';
    const nextHelpHint = otherKeeps
      ? (k.youOwn ? 'As the group owner, you can turn it off or move it to another PC.' : 'Only the group owner or the PC keeping the group online can change this.')
      : k && !k.youOwn && !on ? 'Turn it on, on the PC that stays on. Turning it on here asks the group owner first.'
      : 'Turn it on, on a PC that stays on (for example a mini PC), so friends can play even when your PC is off.';
    setText(helpEl, nextHelp);
    if (helpEl.dataset.hint !== nextHelpHint) helpEl.dataset.hint = nextHelpHint;
    // One plain status line.
    const chosen = $('keep-online-mode-server').checked ? 'server' : 'address';
    const phase = on ? keepOnlinePhase(k) : null;
    const remotePhase = !on && otherKeeps ? keepOnlinePhase(k) : null;
    const effectivePhase = on ? phase : remotePhase;
    syncKeepOnlinePolling(k, effectivePhase);
    let line;
    if (pending) line = pending.mode === 'off' ? 'Turning off…' : `Turning on (${KEEP_ONLINE_MODES[pending.mode]})…`;
    else if (!k) line = keepOnlineError ? `Couldn’t check: ${keepOnlineError}` : 'Checking…';
    else if (offline) line = `Can’t reach ${k.keptByThisPc || k.mode === 'off' ? 'the group’s PC' : k.keptBy} right now.${offlineReason ? ' ' + offlineReason : ''}`.trim();
    else if (k.waitingForOwner) line = `Waiting for ${k.ownerName || 'the group owner'} to allow this PC (${KEEP_ONLINE_MODES[k.myRequest?.mode ?? (k.mode === 'off' ? chosen : k.mode)] ?? KEEP_ONLINE_MODES[chosen]}).`;
    else if (on) line = k.problem || (phase === 'online' ? 'On. Keep this PC on with Seed Hosting open; it can sit in the tray.' : k.addressDetail || (phase === 'needs-setup' ? 'Set up the group’s address so friends can join.' : phase === 'error' ? 'The group’s address is offline. Press Try again.' : 'On. The group’s address is being set up.'));
    else if (otherKeeps) line = (remotePhase === 'needs-setup' || remotePhase === 'setup' || remotePhase === 'error') && k.addressDetail
      ? `${k.keptBy} keeps this group online. ${k.addressDetail}`
      : `${k.keptBy} keeps this group online.`;
    else line = 'Off. Between hosts the world waits on the group owner’s PC, which must be on for friends to start.';
    if (!pending && k && on && k.problem && k.addressDetail && phase !== 'online') line = `${k.problem} ${k.addressDetail}`;
    setText($('keep-online-status'), line);
    const nextTone = !k && keepOnlineError || offline || (on && (k.problem || phase === 'error' || k.addressState === 'error')) ? 'problem' : 'normal';
    if ($('keep-online-status').dataset.tone !== nextTone) $('keep-online-status').dataset.tone = nextTone;
    const errKind = k?.addressErrorKind || null;
    const isOverLimit = errKind === 'over-limit' || (on && phase === 'error' && agentLimitHit(k?.addressDetail));
    const setupBtn = $('keep-online-address-setup');
    if (setupBtn) {
      const showSetup = Boolean(on && !pending && !offline && (k.addressAction === 'approve' || k.addressAction === 'retry'));
      if (setupBtn.hidden !== !showSetup) setupBtn.hidden = !showSetup;
      const setupDisabled = !showSetup || isBusy();
      if (setupBtn.disabled !== setupDisabled) setupBtn.disabled = setupDisabled;
      if (showSetup) {
        const label = errKind === 'deleted-agent' ? 'Approve a new playit agent'
          : errKind === 'deleted-tunnel' ? 'Set up a new group address'
          : k.addressAction === 'retry' ? 'Try again'
          : 'Set up the group’s address';
        setText(setupBtn, label);
      }
    }
    const reopenBtn = $('keep-online-reopen');
    if (reopenBtn) {
      const showReopen = Boolean(on && !pending && !offline && (k.addressState === 'awaiting-approval' || k.addressState === 'approve' || k.addressStep === 'approve' || Boolean(k.addressApproveUrl)));
      if (reopenBtn.hidden !== !showReopen) reopenBtn.hidden = !showReopen;
      reopenBtn.disabled = !showReopen || isBusy();
    }
    const agentsBtn = $('keep-online-agents');
    if (agentsBtn) {
      const showAgents = Boolean(on && !pending && !offline && isOverLimit);
      if (agentsBtn.hidden !== !showAgents) agentsBtn.hidden = !showAgents;
      agentsBtn.disabled = !showAgents || isBusy();
    }
    // 3-step live setup progress (obvious what is happening while setting up the group address).
    const stepsEl = $('keep-online-steps');
    if (stepsEl) {
      const showSteps = Boolean(on && !pending && !offline && (phase === 'needs-setup' || phase === 'setup'));
      if (stepsEl.hidden !== !showSteps) stepsEl.hidden = !showSteps;
      if (showSteps) {
        const stepKey = k.addressStep || (phase === 'needs-setup' ? 'needs-approval' : k.addressState === 'awaiting-approval' ? 'approve' : 'creating');
        const activeStep = ['needs-approval', 'downloading', 'approve'].includes(stepKey) ? 'approve' : 'address';
        const order = ['approve', 'address', 'online'];
        const activeIdx = order.indexOf(activeStep);
        for (const li of stepsEl.querySelectorAll('li[data-step]')) {
          const idx = order.indexOf(li.dataset.step);
          li.classList.toggle('is-now', idx === activeIdx);
          li.classList.toggle('is-done', idx >= 0 && idx < activeIdx);
        }
      }
    }
    // Recovery & fallback alternatives panel when the group address fails.
    const recoveryEl = $('keep-online-recovery');
    if (recoveryEl) {
      const showRecovery = Boolean(on && !pending && !offline && phase === 'error' && (k.retriesExhausted || isOverLimit || errKind === 'deleted-agent' || errKind === 'deleted-tunnel' || (k.retryAttempt ?? 0) > 0));
      if (recoveryEl.hidden !== !showRecovery) recoveryEl.hidden = !showRecovery;
      if (showRecovery) {
        const attempts = Number.isFinite(k.retryAttempt) ? k.retryAttempt : 0;
        const note = isOverLimit
          ? 'Your playit.gg account reached its agent limit. Delete an unused agent on playit.gg, then press Try again — or use an alternative below.'
          : errKind === 'deleted-agent'
          ? 'This PC’s playit.gg agent was deleted. Approve a new playit agent above to restore the group’s address, or use an alternative below.'
          : errKind === 'deleted-tunnel'
          ? 'The group’s playit.gg tunnel was deleted. Press “Set up a new group address” above to recreate it, or use an alternative below.'
          : k.retriesExhausted
          ? `Seed Hosting retried automatically${attempts ? ` ${attempts} times` : ''}, and playit.gg still couldn’t finish. Press Try again, or use an alternative below — world hand-offs still work normally.`
          : `Retrying the group’s address automatically (attempt ${attempts} of 3)… World hand-offs still work while playit reconnects.`;
        setText($('keep-online-recovery-note'), note);
        const altWrap = $('keep-online-alternatives');
        const showAlts = Boolean(k.retriesExhausted || isOverLimit || errKind === 'deleted-agent' || errKind === 'deleted-tunnel');
        if (altWrap && altWrap.hidden !== !showAlts) altWrap.hidden = !showAlts;
        const list = $('keep-online-fallback-list');
        if (list && showAlts) {
          const fallbacks = Array.isArray(k.fallbackAddresses) ? k.fallbackAddresses : [];
          const sig = JSON.stringify(fallbacks);
          if (list.dataset.sig !== sig) {
            list.dataset.sig = sig;
            list.replaceChildren();
            for (const fb of fallbacks) {
              if (!fb?.address) continue;
              const li = element('li', '');
              const meta = element('div', 'keep-online-fallback-meta');
              meta.append(element('span', 'keep-online-fallback-label', fb.label || 'Direct address'), element('code', 'mono', fb.address));
              const copy = element('button', 'button button-small', 'Copy');
              copy.type = 'button';
              copy.addEventListener('click', () => {
                void navigator.clipboard?.writeText?.(fb.address).then(() => {
                  copy.textContent = 'Copied ✓';
                  setTimeout(() => { if (copy.isConnected) copy.textContent = 'Copy'; }, 2000);
                }).catch(() => {});
              });
              li.append(meta, copy);
              list.append(li);
            }
          }
        }
        const perHostBtn = $('keep-online-use-per-host');
        if (perHostBtn) perHostBtn.disabled = isBusy();
      }
    }
    // Facts, once anybody keeps the group online.
    const showFacts = Boolean(k && k.mode !== 'off');
    if ($('keep-online-facts').hidden !== !showFacts) $('keep-online-facts').hidden = !showFacts;
    if ($('keep-online-explain').hidden !== !showFacts) $('keep-online-explain').hidden = !showFacts;
    if (showFacts) {
      const keeper = k.keptByThisPc ? 'This PC' : k.keptBy || 'Another PC';
      setText($('keep-online-by'), keeper);
      setText($('keep-online-mode-label'), KEEP_ONLINE_MODES[k.mode]);
      const online = $('keep-online-online');
      const stateName = offline ? 'offline'
        : effectivePhase === 'online' ? 'online'
        // needs-setup waits on the user, so it never gets the pulsing "in progress" state (its label says what to do).
        : effectivePhase === 'setup' ? 'setup'
        : effectivePhase === 'error' ? 'offline'
        : !k.keptByThisPc ? 'online' : 'offline';
      if (online.dataset.state !== stateName) online.dataset.state = stateName;
      const lastSeen = offline && Number.isFinite(k?.lastSeenAt) && k.lastSeenAt > 0 ? formatLastSeen(k.lastSeenAt) : '';
      const nextLabel = stateName === 'online' ? 'Online'
        : effectivePhase === 'needs-setup' ? 'Needs address setup'
        : stateName === 'setup' ? 'Setting up the address'
        : lastSeen ? `Offline · last seen ${lastSeen}` : 'Offline';
      const nextDotState = stateName === 'online' ? 'leaf' : stateName === 'setup' ? 'sprout' : 'failed';
      // Reuse the existing status dot and text node across polls so the pulsing ring never restarts.
      let dot = online.firstElementChild;
      if (!dot || !dot.classList.contains('status-dot') || online.childNodes.length !== 2 || online.lastChild?.nodeType !== 3) {
        dot = element('span', 'status-dot'); dot.setAttribute('aria-hidden', 'true');
        online.replaceChildren(dot, document.createTextNode(nextLabel));
      } else if (online.lastChild.nodeValue !== nextLabel) {
        online.lastChild.nodeValue = nextLabel;
      }
      if (dot.dataset.state !== nextDotState) dot.dataset.state = nextDotState;
      const address = $('keep-online-address');
      if (k.address) {
        if (address.dataset.shown !== k.address) {
          const value = element('code', 'mono', k.address);
          const copy = element('button', 'icon-button icon-button-small copy-button'); copy.type = 'button'; copy.id = 'keep-online-address-copy';
          copy.setAttribute('aria-label', 'Copy the group’s address'); copy.title = 'Copy the group’s address'; copy.dataset.copyValue = k.address;
          copy.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-copy"/></svg><svg class="icon copy-check" aria-hidden="true"><use href="#i-check"/></svg>';
          address.replaceChildren(value, copy); address.dataset.shown = k.address;
        }
        address.classList.add('copy-field'); address.classList.remove('is-missing');
      } else {
        const missingText = k.keptByThisPc ? 'Not set up yet' : (remotePhase === 'error' || remotePhase === 'needs-setup' ? 'Not set up yet' : `Shown on ${keeper}`);
        const missingKey = '__missing:' + missingText;
        if (address.dataset.shown !== missingKey) {
          address.dataset.shown = missingKey;
          address.textContent = missingText;
        }
        address.classList.remove('copy-field'); address.classList.add('is-missing');
      }
      const host = keepOnlineHost(k);
      setText($('keep-online-host'), host ?? 'Nobody right now');
      $('keep-online-host').classList.toggle('is-missing', !host);
      const who = k.keptByThisPc ? 'this PC' : keeper;
      const nextExplain = k.mode === 'server'
        ? (k.keptByThisPc
          ? 'When nobody else hosts, this PC runs the world. When a friend presses Start, it saves and stops the world here and hosting moves to their PC; it comes back here when they stop. Players keep the same address.'
          : `${keeper} runs the world whenever nobody else hosts. Pressing Start moves hosting to your PC (players reconnect to the same address); when you stop, it goes back to ${keeper}.`)
        : (k.keptByThisPc
          ? 'Friends can press Start any time, even when the last host’s PC is off: this PC hands them the latest world and keeps the address working. It never runs Minecraft itself.'
          : `The world stays on ${who} between hosts, so you can press Start even when the last host’s PC is off. Start hosts it on your PC, and players use the same address.`);
      setText($('keep-online-explain'), nextExplain);
    }
    const showMigrated = Boolean(k && k.migrated && on);
    if ($('keep-online-migrated').hidden !== !showMigrated) $('keep-online-migrated').hidden = !showMigrated;
    // Sharing → Addresses: while a PC keeps the group online, its one address replaces the older per-group address
    // (which needed an extra playit agent), so that section steps aside and points here.
    const kept = Boolean(k && k.mode !== 'off');
    $('group-address')?.classList.toggle('is-kept-online', kept);
    if ($('group-address-kept').hidden !== !kept) $('group-address-kept').hidden = !kept;
    if (kept) setText($('group-address-kept-text'), k.keptByThisPc
      ? (k.address ? `This PC keeps the group online. The group’s address, ${k.address}, works whoever hosts.` : `This PC keeps the group online. ${k.addressDetail || 'See Sharing → Group for the group’s address.'}`)
      : (k.address ? `${k.keptBy || 'Another PC'} keeps the group online. The group’s address, ${k.address}, works whoever hosts.` : `${k.keptBy || 'Another PC'} keeps the group online, and its address works whoever hosts. ${k.keptBy || 'That PC'} shows the address.`));
    const ask = k?.youOwn && k.request && !k.request.approved ? k.request : null;
    if ($('keep-online-request').hidden !== !ask) $('keep-online-request').hidden = !ask;
    if (ask) setText($('keep-online-request-text'), `${ask.deviceName} wants to keep this group online (${KEEP_ONLINE_MODES[ask.mode]}). The world and the group move to that PC.`);
    for (const id of ['keep-online-allow', 'keep-online-decline']) {
      if ($(id).disabled !== isBusy()) $(id).disabled = isBusy();
    }
    // The app-wide always-on setting of older versions, if this PC still has it: one way to turn it off.
    const showLegacy = Boolean(alwaysOnStatus && alwaysOnStatus.enabled === true);
    if ($('keep-online-legacy').hidden !== !showLegacy) $('keep-online-legacy').hidden = !showLegacy;
    if ($('keep-online-legacy-off').disabled !== isBusy()) $('keep-online-legacy-off').disabled = isBusy();
    if (typeof window.seedServerHeader?.refreshAddress === 'function') window.seedServerHeader.refreshAddress(keepOnline ?? keepOnlineLast);
  }
  async function setKeepOnline(mode) {
    const fingerprint = state?.server?.group?.fingerprint;
    if (!fingerprint || !['off', 'address', 'server'].includes(mode) || keepOnlineTurning) return;
    keepOnlineTurning = { fingerprint, mode };
    let nextStatus = null;
    renderKeepOnline();
    try {
      await runAction('keepOnlineSet', { fingerprint, mode }, result => { if (state?.server?.group?.fingerprint === fingerprint && result) { nextStatus = result; keepOnline = result; keepOnlineLast = result; keepOnlineError = ''; keepOnlineFreshAt = Date.now(); } });
    } finally {
      keepOnlineTurning = null; keepOnlineModeDirty = false; renderKeepOnline();
      if (mode !== 'off' && nextStatus?.keptByThisPc && (nextStatus.addressAction === 'approve' || nextStatus.addressAction === 'retry')) $('keep-online-address-setup')?.focus();
      void refreshKeepOnlineRequests(true);
    }
  }
  $('keep-online-address-setup')?.addEventListener('click', () => {
    const fingerprint = state?.server?.group?.fingerprint;
    if (!fingerprint || $('keep-online-address-setup').disabled) return;
    void runAction('keepOnlineSetUpAddress', { fingerprint }, result => {
      if (state?.server?.group?.fingerprint === fingerprint && result) { keepOnline = result; keepOnlineLast = result; keepOnlineError = ''; keepOnlineFreshAt = Date.now(); }
    }).then(renderKeepOnline);
  });
  $('keep-online-reopen')?.addEventListener('click', () => {
    if ($('keep-online-reopen').disabled) return;
    void window.seedhost.call('playitAgentOpenApproval').catch(() => undefined);
  });
  $('keep-online-agents')?.addEventListener('click', () => {
    if ($('keep-online-agents').disabled) return;
    void runAction('openSetupLink', { page: 'playit-agents' });
  });
  $('keep-online-use-per-host')?.addEventListener('click', () => {
    if ($('keep-online-use-per-host').disabled) return;
    void setKeepOnline('off');
  });
  $('keep-online-switch').addEventListener('change', () => {
    const sw = $('keep-online-switch'), wanted = sw.checked;
    sw.checked = !wanted; // the switch shows the saved setting; renderKeepOnline moves it once the change is made
    void setKeepOnline(wanted ? ($('keep-online-mode-server').checked ? 'server' : 'address') : 'off');
  });
  $('keep-online-owner-off')?.addEventListener('click', () => {
    if ($('keep-online-owner-off').disabled) return;
    keepOnlineMoveOpen = false;
    void setKeepOnline('off');
  });
  $('keep-online-owner-move')?.addEventListener('click', () => {
    if ($('keep-online-owner-move').disabled) return;
    keepOnlineMoveOpen = !keepOnlineMoveOpen;
    renderKeepOnline();
  });
  $('keep-online-move-here')?.addEventListener('click', () => {
    if ($('keep-online-move-here').disabled) return;
    const k = keepOnline ?? keepOnlineLast;
    keepOnlineMoveOpen = false;
    void setKeepOnline(k?.mode === 'server' ? 'server' : 'address');
  });
  $('keep-online-move-cancel')?.addEventListener('click', () => {
    keepOnlineMoveOpen = false;
    renderKeepOnline();
  });
  for (const radio of document.querySelectorAll('#keep-online-modes input[name="keep-online-mode"]')) radio.addEventListener('change', () => {
    const k = keepOnline ?? keepOnlineLast;
    if (k?.keptByThisPc && k.mode !== 'off') { if (radio.value !== k.mode) void setKeepOnline(radio.value); return; }
    keepOnlineModeDirty = true; renderKeepOnline();
  });
  $('keep-online-card').addEventListener('click', async event => {
    const copy = event.target instanceof Element ? event.target.closest('#keep-online-address-copy') : null; if (!copy) return;
    try { await navigator.clipboard.writeText(copy.dataset.copyValue || ''); copy.classList.add('is-copied'); setTimeout(() => copy.classList.remove('is-copied'), 1600); window.seedToast?.('Group address copied', 'success', 2500); } catch { /* the address is selectable */ }
  });
  $('group-address-kept-open').addEventListener('click', () => { window.seedDashboard?.selectPage('peers'); });
  $('keep-online-legacy-off').addEventListener('click', async () => {
    if ($('keep-online-legacy-off').disabled) return;
    await runAction('alwaysOnDisable', undefined, result => { alwaysOnStatus = result ?? null; });
    await refreshAlwaysOn();
  });
  for (const [id, allow] of [['keep-online-allow', true], ['keep-online-decline', false]]) $(id).addEventListener('click', () => {
    const fingerprint = state?.server?.group?.fingerprint, device = keepOnline?.request?.device;
    if (!fingerprint || !device) return;
    void runAction('keepOnlineApprove', { fingerprint, device, allow }, result => { keepOnline = result; keepOnlineLast = result; keepOnlineFreshAt = Date.now(); }).then(() => { renderKeepOnline(); return refreshKeepOnlineRequests(true); });
  });

  /** Short, human age for the stuck-host note ("4 minutes", "2 hours"). */
  function stuckAge(ms) {
    const seconds = Math.max(0, Math.round(Number(ms) / 1000) || 0);
    if (seconds < 90) return `${seconds} seconds`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 90) return `${minutes} minutes`;
    return `${Math.round(minutes / 60)} hours`;
  }

  function renderRelay() {
    syncRelayContext();
    const relay = state?.relay;
    const server = state?.server;
    const ownership = server?.ownership;
    const blocked = !bridgeReady || isBusy();
    $('relay-card').hidden = !relay;
    $('relay-join').hidden = true; $('relay-join-note').hidden = true;
    if (relay) {
      $('relay-name').textContent = relay.name;
      const atRelay = ownership?.owner === relay.fingerprint;
      const here = ownership?.owner === state.deviceId;
      // "Checked out" is not "hosting": only a live host session makes the world joinable, so say which it is.
      const holderName = String(relayStatus?.ownerName || 'another PC').replace(/\s+/g, ' ').trim() || 'another PC';
      const remoteHold = Boolean(relayStatus && relayStatus.state === 'transferred' && relayStatus.owner && relayStatus.owner !== state.deviceId && relayStatus.owner !== relay.fingerprint);
      // Sentence case with names as people wrote them ("With Bob · hosting"), not shouted or lower-cased by CSS.
      $('relay-holder').textContent = relayStatusError ? 'Unreachable' : relayStatus === undefined ? 'Empty'
        : relayStatus ? (relayStatus.state === 'transferred'
          ? `With ${holderName} · ${relayStatus.hosting === true ? 'hosting' : 'not hosting'}`
          : relayStatus.state === 'offered' ? 'Hand-over in progress' : 'Waiting with the group')
        : 'Not checked';
      const pendingPark = ownership?.state === 'offered' && ownership.offer?.target === relay.fingerprint;
      // Giving a stopped world back to the group happens by itself on Stop; the button only appears when that didn't
      // finish (this PC still holds a stopped world, or a hand-back is pending), as the way to try again.
      const canGiveBack = Boolean(server) && isStopped() && (ownsServer() || pendingPark);
      $('park-relay').textContent = pendingPark ? 'Retry hand-off' : 'Give the world back to the group';
      $('park-relay').hidden = !canGiveBack;
      $('park-relay').disabled = blocked || !canGiveBack;

      $('check-relay').disabled = blocked;
      // Any member's escape from a host PC that vanished mid-session. The relay decides when this is allowed (ten
      // minutes of silence, no live session); this control only reflects that verdict.
      const stuck = relayStatus && typeof relayStatus === 'object' ? relayStatus.stuckHosting : null;
      const confirmOpen = !$('recover-stuck-confirm').hidden;
      $('recover-stuck').hidden = !(stuck && stuck.recoverable) || confirmOpen;
      $('recover-stuck').disabled = blocked || !isStopped();
      $('relay-stuck-note').hidden = !stuck;
      $('relay-stuck-note').textContent = !stuck ? '' : stuck.connected
        ? `${stuck.name || 'Another PC'} is still connected as the host, so the world cannot be taken back yet.`
        : `${stuck.name || 'Another PC'} has not finished hosting or handed the world back. ${stuck.recoverable ? 'This PC can take the world back from the group’s last save.' : `Recovery unlocks after ten minutes without contact (last seen ${stuckAge(stuck.silentForMs)} ago).`}`;
      if (!stuck || !stuck.recoverable) $('recover-stuck-confirm').hidden = true;
      $('relay-help').textContent = relayStatusError ? `Couldn’t reach the group’s PC: ${relayStatusError}`
        : !server ? 'No world on this PC yet. Use the group’s Start server action in Friends to sync it and host here.'
        // The group's live answer beats this PC's own record: once a friend has the world, "waiting with the group" is stale.
        : remoteHold && relayStatus.hosting === true ? `${holderName.charAt(0).toUpperCase() + holderName.slice(1)} is hosting the world right now. You can host it after they stop.`
        : atRelay ? (server.groupCopy === 'behind' ? 'The world is waiting with the group. Press Start server to sync it and host here safely.' : server.groupCopy === 'latest' ? 'The world is waiting with the group, and this PC already has its latest version. Press Start server to host it here.' : 'The world is waiting with the group. Press Start server to host it here.')
        : here && ownership?.state === 'uncertain' ? 'No server process is tracked here. Confirm previous processes are stopped & recover local ownership on Performance before starting.'
        : ownership?.state === 'offered' ? 'A hand-over is pending. Hosting has not been confirmed; check its status before retrying.'
        : here && ['owned', 'hosting'].includes(ownership?.state) ? server.state === 'running' ? 'This PC is running the server. Stopping it gives the world back to the group.' : 'This PC still holds the stopped world. Start it here, or give it back to the group so friends can host.'
        : remoteHold && relayStatus.hosting !== true ? `Ask ${holderName} to press Start server — ${holderName} has the world but is not hosting it yet.`
        : 'Hosting is not observed here. Check the group’s world status before requesting a hand-over.';
      // The verified join address published by the ACTIVE host session on another PC: shown only while the
      // relay’s live status vouches for that exact holder; otherwise an honest unknown, never this PC’s old data.
      const joinAddress = currentRemoteJoin();
      // The join-address note only applies while that other PC is really hosting; a checked-out idle holder has
      // no host session, so there is no address to wait for.
      const hostedElsewhere = Boolean(remoteHold && relayStatus.hosting === true);
      $('relay-join').hidden = !joinAddress;
      $('relay-join-value').textContent = joinAddress || '';
      $('relay-join-copy').hidden = !joinAddress;
      $('relay-join-copy').disabled = blocked || !joinAddress;
      // The live-stats banner above may already show the host's address; then there is nothing missing to explain.
      const bannerAddress = typeof window !== 'undefined' ? window.seedHosting?.currentStats?.(server?.id)?.reply?.endpoint?.address ?? null : null;
      $('relay-join-note').hidden = !hostedElsewhere || Boolean(joinAddress) || Boolean(bannerAddress);
      $('relay-join-note').textContent = hostedElsewhere && !joinAddress ? 'The host has not published a join address yet — they can open Join address on their PC.' : '';
      // Always-on 2/2: "Keep this group online" shows who keeps the group online and who hosts. This card only appears
      // when there is something to do or know about the world itself: a problem reaching the group, a stuck host, a
      // world this PC still has to give back, a hand-over in progress, or the address a friend is hosting on.
      const attention = Boolean(relayStatusError || stuck || canGiveBack || joinAddress || hostedElsewhere || ownership?.state === 'offered'
        || (here && ownership?.state === 'uncertain') || (remoteHold && relayStatus.hosting !== true));
      $('relay-card').hidden = !attention && Boolean(server?.group);
    }
  }

  // The verified join address the current remote holder published through the relay. Null unless the exact
  // transferred-to-another-PC context is live; the relay only vouches for it while that host session is current.
  function currentRemoteJoin() {
    const status = relayStatus;
    const relay = state?.relay;
    if (!status || !relay || status.state !== 'transferred' || !status.owner || status.owner === state.deviceId || status.owner === relay.fingerprint) return null;
    const endpoint = status.holderEndpoint;
    return endpoint && Number.isSafeInteger(endpoint.verifiedAt) && endpoint.verifiedAt > 0 && typeof endpoint.address === 'string' && endpoint.address ? endpoint.address : null;
  }

  // Copy only after a live re-read: a cached projection must never copy an address the relay no longer vouches
  // for, and a world or relay switch between render and click must never copy across contexts.
  async function copyRelayJoin() {
    if ($('relay-join-copy').disabled || !relayStatus || !state?.relay) return;
    const context = syncRelayContext();
    await checkRelay(false);
    if (syncRelayContext() !== context) return;
    const address = currentRemoteJoin();
    if (!address) return;
    try { await navigator.clipboard.writeText(address); $('relay-join-copy').textContent = 'Copied ✓'; setTimeout(() => { $('relay-join-copy').textContent = 'Copy'; }, 2000); } catch { /* text is selectable */ }
  }

  function renderPeerList() {
    const peers = state?.peers || [];
    const offer = pendingOffer();
    if (!offer) pendingWithdraw = null;
    const relayFp = state?.relay?.fingerprint ?? null;
    const signature = JSON.stringify([peers, relayFp]);
    $('peers-empty').hidden = peers.length > 0;
    $('peer-count').textContent = peers.length ? `${peers.length} SAVED` : 'NONE ADDED';
    if (signature !== renderedPeers) {
      renderedPeers = signature;
      reconcileKeyed($('peer-list'), peers.map((peer) => {
        const isRelay = peer.fingerprint === relayFp;
        return {
          key: peer.fingerprint,
          sig: JSON.stringify([peer.name, peer.host, peer.port, peer.fingerprint, isRelay]),
          build: () => {
            const item = element('li', 'peer-item well');
            const heading = element('div', 'peer-item-main');
            const avatar = element('span', 'peer-avatar', (Array.from(peer.name.trim())[0] || '?').toUpperCase());
            avatar.setAttribute('aria-hidden', 'true');
            const text = element('div', 'peer-text');
            text.append(element('span', 'peer-name', peer.name), element('code', 'peer-endpoint', formatEndpoint(peer.host, peer.port)));
            heading.append(avatar, text);
            const actions = element('div', 'peer-actions');
            const button = element('button', 'button button-small', 'Send snapshot');
            button.type = 'button';
            button.dataset.fingerprint = peer.fingerprint;
            button.dataset.method = 'sendSnapshot';
            button.setAttribute('aria-label', `Send snapshot to ${peer.name}`);
            const handoff = element('button', 'button button-small', 'Hand off');
            handoff.type = 'button';
            handoff.dataset.fingerprint = peer.fingerprint;
            handoff.dataset.method = 'handoff';
            handoff.setAttribute('aria-label', `Hand off hosting to ${peer.name}`);
            // Confirming release of a direct hand-off the peer never answered; hidden unless this peer is that target.
            const takeBack = element('button', 'button button-small button-stop', 'Take the world back');
            takeBack.type = 'button';
            takeBack.dataset.fingerprint = peer.fingerprint;
            takeBack.dataset.method = 'withdraw';
            takeBack.setAttribute('aria-label', `Take the world back from ${peer.name}`);
            takeBack.hidden = true;
            if (isRelay) actions.append(element('span', 'subtle-label', 'RELAY · MANAGED FROM THE MULTI-HOST CARD'));
            else actions.append(button, handoff, takeBack);
            const pin = element('details', 'peer-pin');
            pin.append(element('summary', '', 'Verified fingerprint'), element('code', 'peer-fingerprint', peer.fingerprint));
            item.append(heading, actions, pin);
            return item;
          },
        };
      }));
    }
    const idleStopped = bridgeReady && !isBusy() && isStopped();
    for (const button of $('peer-list').querySelectorAll('button')) {
      const retry = Boolean(offer) && button.dataset.method === 'handoff' && button.dataset.fingerprint === offer.target;
      if (button.dataset.method === 'handoff') button.textContent = retry ? 'Retry handoff' : 'Hand off';
      if (button.dataset.method === 'withdraw') {
        // Only a DIRECT offer that this PC sent can be released here; a relay hand-off uses its own recovery.
        const releasable = Boolean(offer) && offer.target !== state?.relay?.fingerprint && button.dataset.fingerprint === offer.target;
        button.hidden = !releasable;
        button.textContent = pendingWithdraw === offer?.target ? 'Confirm: take the world back' : 'Take the world back';
        button.disabled = !idleStopped;
        continue;
      }
      button.disabled = retry ? !idleStopped : !canSnapshot() || !state.server?.snapshotId;
    }
    const withdrawing = Boolean(offer) && pendingWithdraw === offer.target;
    $('peer-offer-note').hidden = !withdrawing;
    $('peer-offer-note').textContent = withdrawing
      ? 'That PC has not answered this hand-off. Taking the world back releases this PC’s pending offer; nothing is granted to the other PC. You will still use Confirm stopped & recover before hosting here again, and anything it may have received is not verified.'
      : '';
  }

  async function runAction(method, payload, onVerified, onFailure) {
    const actionToasts = {
      startServer: 'Server started', stopServer: 'Server stopped and saved', createSnapshot: 'Backup saved',
      restoreSnapshot: 'Backup restored', saveProfile: 'Launch settings saved', saveSettings: 'Preferences saved',
      cleanUp: 'Old backups cleaned up', addMods: 'Mods updated', removeMod: 'Mod removed', deleteSnapshot: 'Backup deleted',
      exportClientPack: 'Client pack exported', exportClientMrpack: 'Modrinth .mrpack exported', saveModTarget: 'Mod compatibility saved',
      mirrorLatestBackup: 'Latest backup mirrored', saveAppHostingPrefs: 'Startup preferences saved',
    };
    const responding = method === 'respondIncomingHandoff' && payload?.id === state?.incomingHandoff?.id;
    if (!bridgeReady || pendingMethod || (state?.busy && !responding)) return false;
    const actionServerId = state?.server?.id;
    const notifyFailure = window.seedNotifications?.captureFailure();
    pendingMethod = method;
    // Every Start begins with an empty console (the app clears its copy too; files on disk are kept).
    if ((method === 'startServer' || method === 'startGroup') && actionServerId) window.seedDashboard?.clearLogs?.(actionServerId);
    const finishLoading = window.seedLoading?.begin(busyLabels[method] || 'Working…');
    $('error-banner').hidden = true;
    render();
    try {
      const result = await window.seedhost.call(method, payload);
      // A polling read begun before the mutation must finish before the read-back.
      if (refreshInFlight) await refreshInFlight;
      const verified = await refresh();
      // Native dialog cancellation is null, not a successful mutation.
      if (!verified || result === null) return false;
      if (onVerified) await onVerified(result);
      if (state?.relay) void refreshFriends();
      // One cue per verified action, from the central table in sounds.js; the toast stays silent so it is not doubled.
      window.seedSounds?.action(method);
      // Only an explicit Start click hides the window; automatic and always-on starts never come through here.
      if (typeof minimizeOnServerStart !== 'undefined' && minimizeOnServerStart && (method === 'startServer' || method === 'startGroup')) void window.seedhost?.call?.('windowMinimize')?.catch?.(() => undefined);
      // Start and Stop name the world and say where it ended up (a slow world may still be starting: dashboard.js
      // then announces "is running" when it gets there).
      const worldName = state?.server?.name || 'The server';
      const resultToast = method === 'startServer' ? (state?.server?.state === 'running' ? `${worldName} is running` : `Starting ${worldName}…`)
        : method === 'stopServer' ? `${worldName} stopped and saved` : actionToasts[method];
      // A mod change that can be put back offers Undo right in its result (the same action as "Undo the last mod change").
      const undoMods = (method === 'addMods' || method === 'removeMod') && state?.server?.modSafety?.undo?.available && $('mod-undo')
        ? { label: 'Undo', title: 'Put back the mods this world last started with', run: () => $('mod-undo').click() } : null;
      if (resultToast) window.seedToast?.(resultToast, method === 'startServer' && state?.server?.state !== 'running' ? 'info' : 'success', 3000, null, undoMods);
      return true;
    } catch (error) {
      const reason = errorMessage(error);
      if (refreshInFlight) await refreshInFlight;
      await refresh(); // Failed operations can still alter process / ownership state.
      if (method === 'stopServer' && PUBLISH_PENDING.test(reason)) {
        // The world stopped and was saved; only the hand-off to the always-on PC is outstanding. That is a next
        // step, not a failed stop: keep it out of the red banner and the failure notification.
        publishPending = { serverId: actionServerId, message: reason };
      } else {
        showError(`${ACTION_FAILURES[method] || `${method} failed`}: ${reason}`);
        notifyFailure?.(method, actionServerId);
      }
      onFailure?.(reason);
      return false;
    } finally {
      pendingMethod = null;
      render();
      finishLoading?.();
    }
  }

  function invalid(id, message) {
    $(id).setAttribute('aria-invalid', 'true');
    showError(message);
    revealElement($(id));
    $(id).focus();
  }

  $('dismiss-error').addEventListener('click', () => { $('error-banner').hidden = true; });
  // Copy details: the exact message, for a friend or a bug report (the banner keeps its plain-English text).
  $('error-copy')?.addEventListener('click', async () => {
    const copy = $('error-copy'), text = $('error-text').textContent || '';
    if (!text) return;
    try { await navigator.clipboard.writeText(text); copy.textContent = 'Copied ✓'; setTimeout(() => { if (copy.isConnected) copy.textContent = 'Copy details'; }, 2000); }
    catch { window.seedToast?.('Couldn’t copy the details. Select the message and copy it by hand.', 'error'); }
  });
  // Renaming is inline in the app's own window: no native prompt or confirmation. The core accepts up to 100 bytes
  // of UTF-8 (an accented letter or an emoji takes more than one), so the counter and the check count the same way.
  function renameBytes(value) { let bytes = 0; for (const ch of String(value ?? '').trim()) { const c = ch.codePointAt(0); bytes += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; } return bytes; }
  function renameTooLong() { return renameBytes($('rename-server-input').value) > 100; }
  function renameError(message) {
    $('rename-server-error').textContent = message; $('rename-server-error').hidden = !message;
    $('rename-server-input').setAttribute('aria-invalid', message ? 'true' : 'false');
  }
  function syncRenameNameControl(blocked) {
    const nameEl = $('server-name');
    if (!nameEl) return;
    const editable = renameAllowed && !blocked && Boolean(state?.server);
    nameEl.classList.toggle('is-renamable', editable);
    if (editable) {
      nameEl.setAttribute('role', 'button');
      nameEl.tabIndex = 0;
      nameEl.dataset.hint = 'Click to rename';
      nameEl.title = 'Click to rename';
    } else {
      nameEl.removeAttribute('role');
      nameEl.removeAttribute('tabindex');
      const hint = renameOwnerDenied ? 'Only the group owner can rename this server' : '';
      if (hint) { nameEl.dataset.hint = hint; nameEl.title = hint; }
      else { delete nameEl.dataset.hint; nameEl.removeAttribute('title'); }
    }
  }
  function renderRenameCount() {
    const left = 100 - renameBytes($('rename-server-input').value);
    $('rename-server-count').textContent = left >= 0 ? `${left} character${left === 1 ? '' : 's'} left` : `Too long by ${-left}: accented letters and emoji count as more than one character`;
    $('rename-server-count').classList.toggle('is-over', left < 0);
    $('rename-server-save').disabled = left < 0 || !bridgeReady || isBusy();
  }
  function closeRename(returnFocus) {
    renameServerId = null; renameCancelPending = false;
    $('rename-server-form').hidden = true; $('server-name').hidden = false; renameError('');
    if (returnFocus && $('server-name').hasAttribute('tabindex')) $('server-name').focus();
  }
  function openRename() {
    if (!renameAllowed || !bridgeReady || isBusy() || !state?.server) return;
    $('rename-server-input').value = state.server.name || '';
    $('rename-server-hint').textContent = state.server.group ? 'Everyone in your hosting group sees this name.' : '';
    $('rename-server-hint').hidden = !state.server.group;
    renameError(''); renderRenameCount();
    renameServerId = state.server.id; $('server-name').hidden = true; $('rename-server-form').hidden = false;
    $('rename-server-input').focus(); $('rename-server-input').select();
  }
  async function submitRename(returnFocus = true) {
    const id = renameServerId, name = $('rename-server-input').value.trim();
    if (!id || id !== state?.server?.id || $('rename-server-save').disabled) return;
    if (!name) { renameError('Enter a name for the server.'); $('rename-server-input').focus(); return; }
    if (renameBytes(name) > 100) { renameError('Use up to 100 characters.'); return; }
    if (/[\u0000-\u001f\u007f]/.test(name)) { renameError('Use letters, numbers and punctuation only.'); return; }
    if (name === state.server.name) { closeRename(returnFocus); return; }
    renameError('');
    await runAction('renameServer', { id, name }, () => closeRename(returnFocus), (reason) => { renameError(reason); $('rename-server-input').focus(); });
  }
  $('server-name').addEventListener('click', openRename);
  $('server-name').addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openRename(); } });
  $('rename-server-input').addEventListener('input', () => { renderRenameCount(); if (!renameTooLong()) renameError(''); });
  $('rename-server-cancel').addEventListener('pointerdown', () => { renameCancelPending = true; });
  $('rename-server-cancel').addEventListener('click', () => closeRename(true));
  $('rename-server-form').addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); renameCancelPending = true; closeRename(true); } });
  $('rename-server-input').addEventListener('blur', () => {
    setTimeout(() => {
      if (renameCancelPending || $('rename-server-form').hidden || !renameServerId) return;
      const activeEl = document.activeElement;
      if (activeEl && $('rename-server-form').contains(activeEl)) return;
      void submitRename(false);
    }, 0);
  });
  $('rename-server-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    await submitRename(true);
  });
  for (const [id, method] of [['create-snapshot', 'createSnapshot'], ['start-server', 'startServer'], ['stop-server', 'stopServer']]) {
    $(id).addEventListener('click', () => {
      if ($(id).disabled) return;
      return runAction(method);
    });
  }
  $('recover-ownership').addEventListener('click', async () => {
    if ($('recover-ownership').disabled) return;
    const id = state?.server?.id; if (!id) return;
    await runAction('recoverStopped', { confirmed: true, id });
    // Even a refused or failed attempt can change the journal; re-read the evidence instead of keeping the old verdict.
    void refreshGroupRecovery();
  });
  // Same-PC publication retry and Park stay inline; nothing is executed without this click.
  $('force-stop-server').addEventListener('click', async () => {
    const server = state?.server;
    if ($('force-stop-server').disabled || !server?.stopRecovery) return;
    await runAction('forceStopServer', { serverId: server.id, attemptId: server.stopRecovery.attemptId });
  });
  $('recovery-stop').addEventListener('click', async () => { if ($('recovery-stop').disabled) return; await runAction('stopServer'); void refreshGroupRecovery(); });
  $('recovery-park').addEventListener('click', async () => { if ($('recovery-park').disabled) return; await runAction('parkAtRelay'); void refreshGroupRecovery(); });
  async function checkRelay(foreground = true) {
    if (!state?.relay || !bridgeReady) return;
    const context = syncRelayContext();
    const token = ++relayRequest;
    // Generation rejects A → B → A and older requests to the same endpoint.
    const current = () => context === syncRelayContext() && token === relayRequest;
    try {
      const status = await (foreground ? trackedCall('checkRelay') : window.seedhost.call('checkRelay'));
      if (!current()) return;
      relayStatus = status === null ? undefined : status;
      relayStatusError = null;
      syncStaleGroupCopy();
    } catch (error) {
      if (!current()) return;
      relayStatus = null;
      relayStatusError = errorMessage(error).replace(/^Error invoking remote method 'seedhost:call': (Error: )?/, '');
    } finally {
      if (current()) render();
    }
  }
  $('check-relay').addEventListener('click', () => { if (!$('check-relay').disabled) void checkRelay(); });
  $('recover-stuck').addEventListener('click', () => {
    if ($('recover-stuck').disabled) return;
    $('recover-stuck').hidden = true;
    $('recover-stuck-confirm').hidden = false;
    $('recover-stuck-go').focus();
  });
  $('recover-stuck-cancel').addEventListener('click', () => { $('recover-stuck-confirm').hidden = true; render(); });
  $('recover-stuck-go').addEventListener('click', async () => {
    if ($('recover-stuck-go').disabled) return;
    const ok = await runAction('recoverStuckHosting', { confirmed: true });
    $('recover-stuck-confirm').hidden = true;
    if (ok) { await checkRelay(false); void refreshGroupRecovery(); }
    render();
  });
  $('relay-join-copy').addEventListener('click', () => { void copyRelayJoin(); });
  for (const [id, method] of [['park-relay', 'parkAtRelay']]) {
    $(id).addEventListener('click', async () => {
      if ($(id).disabled) return;
      await runAction(method);
      await checkRelay();
    });
  }
  for (const kind of ['server', 'client']) {
    $(`add-${kind}-mods`).addEventListener('click', () => {
      if ($(`add-${kind}-mods`).disabled) return;
      return runAction('addMods', { kind });
    });
    $(`${kind}-mods`).addEventListener('click', async (event) => {
      const link = event.target.closest('a[data-mod-action="page"]');
      if (link) {
        event.preventDefault();
        try { await window.seedhost.call('openModPage', { slug: link.dataset.slug }); }
        catch (error) { window.seedToast?.(`Couldn’t open Modrinth: ${errorMessage(error)}`, 'error'); }
        return;
      }
      const update = event.target.closest('button[data-mod-action="update"]');
      if (update) {
        if (update.disabled) return;
        // Success or not, the mod list is read again so the banner always matches what is installed.
        return runAction('updateMod', { kind: update.dataset.kind, name: update.dataset.mod }, (result) => {
          modDetailsKey = null; renderMods();
          window.seedToast?.(result?.updated ? `${result.title} updated to ${result.to}` : `${result?.title || 'This mod'} is already up to date`, 'success');
        }, () => { modDetailsKey = null; renderMods(); });
      }
      const button = event.target.closest('button[data-name]');
      if (!button || button.disabled) return;
      return runAction('removeMod', { kind: button.dataset.kind, name: button.dataset.name });
    });
  }
  $('update-all-mods').addEventListener('click', () => {
    if ($('update-all-mods').disabled) return;
    return runAction('updateAllMods', undefined, (result) => {
      modDetailsKey = null; renderMods();
      const updated = Array.isArray(result?.updated) ? result.updated : [], failed = Array.isArray(result?.failed) ? result.failed : [];
      if (updated.length) window.seedToast?.(`Updated ${updated.length} mod${updated.length === 1 ? '' : 's'}`, 'success');
      for (const mod of failed.slice(0, 3)) window.seedToast?.(`${mod.title} not updated: ${mod.reason}`, 'error', 8000);
      if (failed.length > 3) window.seedToast?.(`${failed.length - 3} more not updated`, 'error', 8000);
      if (!updated.length && !failed.length) window.seedToast?.('Every mod is up to date', 'success');
    }, () => { modDetailsKey = null; renderMods(); });
  });
  $('export-client-pack').addEventListener('click', () => {
    if ($('export-client-pack').disabled) return;
    return runAction('exportClientPack');
  });
  $('export-client-mrpack')?.addEventListener('click', () => {
    if ($('export-client-mrpack').disabled) return;
    return runAction('exportClientMrpack');
  });
  // Free up space scans first and shows what can be cleared; nothing is deleted until its own button is pressed.
  $('clean-up').addEventListener('click', () => {
    if ($('clean-up').disabled || !storagePanels) return;
    if (storagePanels.world.isOpen()) storagePanels.world.close(); else void storagePanels.world.open();
  });
  for (const id of ['java-executable', 'java-args', 'start-timeout', 'stop-timeout']) {
    $(id).addEventListener('input', () => {
      profileDirty = true;
      $(id).removeAttribute('aria-invalid');
      render();
    });
  }
  $('profile-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if ($('save-profile').disabled) return;
    const executable = $('java-executable').value;
    if (!executable.trim() || /[\0\r\n]/.test(executable)) return invalid('java-executable', 'Enter a Java executable path, without a shell command or line breaks.');
    let args;
    try { args = JSON.parse($('java-args').value); } catch { return invalid('java-args', 'Arguments must be a valid JSON array of strings, for example ["-jar", "server.jar", "nogui"].'); }
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string' || /[\0\r\n]/.test(arg))) return invalid('java-args', 'Arguments must be a JSON array of strings without NUL characters or line breaks.');
    const timeouts = {};
    for (const [id, key] of [['start-timeout', 'startTimeoutSeconds'], ['stop-timeout', 'stopTimeoutSeconds']]) {
      const text = $(id).value.trim();
      if (!text) continue;
      const value = Number(text);
      if (!/^\d+$/.test(text) || value < TIMEOUT_MIN || value > TIMEOUT_MAX) return invalid(id, `Timeouts must be whole seconds from ${TIMEOUT_MIN} to ${TIMEOUT_MAX}.`);
      timeouts[key] = value;
    }
    return runAction('saveProfile', { executable, args, ...timeouts }, () => {
      const saved = state.server?.profile;
      if (saved?.executable !== executable || JSON.stringify(saved.args) !== JSON.stringify(args) ||
          Object.entries(timeouts).some(([key, value]) => saved[key] !== value)) throw new Error('The saved launch profile could not be confirmed. Your edits have been kept.');
      profileDirty = false;
    });
  });
  const commandHistory = [];
  let commandHistoryIndex = -1;
  let commandHistoryDraft = '';
  $('server-command').addEventListener('input', () => {
    commandHistoryIndex = -1;
    $('server-command').removeAttribute('aria-invalid');
    render();
  });
  $('server-command').addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if (!commandHistory.length) return;
    const input = $('server-command');
    if (input.disabled) return;
    event.preventDefault();
    if (event.key === 'ArrowUp') {
      if (commandHistoryIndex === -1) commandHistoryDraft = input.value;
      if (commandHistoryIndex + 1 < commandHistory.length) commandHistoryIndex++;
      input.value = commandHistory[commandHistory.length - 1 - commandHistoryIndex];
    } else {
      if (commandHistoryIndex <= 0) {
        commandHistoryIndex = -1;
        input.value = commandHistoryDraft;
      } else {
        commandHistoryIndex--;
        input.value = commandHistory[commandHistory.length - 1 - commandHistoryIndex];
      }
    }
    input.setSelectionRange(input.value.length, input.value.length);
    $('send-command').disabled = input.disabled || !input.value.trim();
  });
  function renderConsoleControls(blocked = !bridgeReady || isBusy()) {
    const server = state?.server;
    const rc = server ? window.seedDashboard?.remoteConsoleState?.(server.id) : null;
    const localRunning = server?.state === 'running';
    const remoteHosting = Boolean(!localRunning && server?.group && rc && rc.hosting && !rc.holderIsThisPc);
    const remoteWho = remoteHosting ? (rc.holderName || hostedElsewhereBy() || 'another PC') : null;
    $('console-state').textContent = localRunning ? 'Running'
      : remoteHosting ? `Hosted by ${remoteWho}`
      : server ? (PROCESS_LABELS[server.state] || 'Unknown') : 'Not running';
    $('console-state').className = localRunning ? 'badge is-running'
      : remoteHosting ? 'badge is-elsewhere'
      : ['starting', 'stopping'].includes(server?.state) ? 'badge is-working' : 'badge';
    const canSend = !blocked && (localRunning || (remoteHosting && rc.supported !== false));
    $('server-command').disabled = !canSend;
    $('send-command').disabled = $('server-command').disabled || !$('server-command').value.trim();
  }
  window.addEventListener('seedhost-remote-console-changed', () => renderConsoleControls());
  $('command-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if ($('send-command').disabled) return;
    const command = $('server-command').value;
    if (!command.trim() || /[\0\r\n]/.test(command) || command.length > 4096) return invalid('server-command', 'Enter one command line (up to 4096 characters), without NUL characters or line breaks.');
    const server = state?.server;
    const rc = server ? window.seedDashboard?.remoteConsoleState?.(server.id) : null;
    const isRemote = Boolean(server && server.state !== 'running' && rc && rc.hosting && !rc.holderIsThisPc && rc.supported !== false);
    const method = isRemote ? 'groupConsoleCommand' : 'sendCommand';
    const payload = isRemote ? { id: server.id, command } : { command };
    return runAction(method, payload, () => {
      const trimmed = command.trim();
      if (commandHistory.at(-1) !== trimmed) {
        commandHistory.push(trimmed);
        if (commandHistory.length > 50) commandHistory.shift();
      }
      commandHistoryIndex = -1;
      commandHistoryDraft = '';
      $('server-command').value = '';
      if (isRemote) window.seedDashboard?.pollRemoteConsoleNow?.();
    });
  });
  $('follow-logs').addEventListener('change', () => {
    if ($('follow-logs').checked) $('console-output').scrollTop = $('console-output').scrollHeight;
  });

  // Sidebar tabs own whole pages; Settings has its own category tabs. The selected tab alone is marked,
  // and focus stays on whichever tab the user clicked (arrow keys move it, as in any tab list).
  function tabGroup(names, tabId, panelId, onSelect) {
    const select = (name, focus = false) => {
      for (const other of names) {
        const selected = other === name;
        $(panelId(other)).hidden = !selected;
        $(tabId(other)).setAttribute('aria-selected', String(selected));
        $(tabId(other)).tabIndex = selected ? 0 : -1;
        $(tabId(other)).classList.toggle('is-active', selected);
      }
      onSelect?.(name);
      if (focus) $(tabId(name)).focus();
    };
    for (const name of names) {
      $(tabId(name)).addEventListener('click', () => select(name));
      $(tabId(name)).addEventListener('keydown', (event) => {
        const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
        if (!step && !['Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const available = names.filter((n) => !$(tabId(n)).hidden);
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? available.length - 1 : (available.indexOf(name) + step + available.length) % available.length;
        select(available[index], true);
      });
    }
    return select;
  }
  // In-app updates: the main process owns every network and filesystem step; this only renders and polls.
  let updateInfo = null, updatePoll = null, dismissedUpdateKey = null, notifiedUpdateVersion = null, updateRestarting = false, updateDownloadRequested = false;
  let updateRequest = 0, downloadingVersion = '', restartAfterDownload = false;
  const restartDialog = $('update-transition');
  restartDialog.addEventListener('cancel', event => event.preventDefault());
  function restartBlocker() {
    if (!bridgeReady) return 'Waiting for the background service.';
    if (settingsDirty) return 'Save or discard your changes before restarting.';
    if (isBusy() || state?.incomingHandoff) return 'Finish the current operation before restarting.';
    if (anyServerRunningForUpdate()) return 'Stop your server before restarting.';
    return '';
  }
  function stopUpdatePoll() { if (updatePoll) { clearInterval(updatePoll); updatePoll = null; } }
  function anyServerRunningForUpdate() {
    return Boolean(state?.busy || state?.server?.processAlive || state?.server?.stopRecovery || (state?.servers || []).some((entry) => ['running', 'starting', 'stopping'].includes(entry.state)));
  }
  function openUpdatesSettings() {
    selectPage('settings');
    selectCategory('app');
    void refreshUpdates().then(() => {
      const card = $('update-badge').closest('.settings-card');
      if (card?.checkVisibility()) card.scrollIntoView({block: 'center'});
    });
  }
  function renderUpdates() {
    const busy = downloadingVersion ? 'downloading' : updateInfo?.busy ?? null;
    const blocker = restartBlocker();
    const downloading = updateInfo?.downloading ?? null;
    const isDownloading = Boolean(downloading || busy === 'downloading');
    const staged = updateInfo?.staged ?? null;
    const latest = updateInfo?.latest ?? null;
    const hasUpdate = Boolean(staged || latest);
    const targetVersion = staged?.version || latest?.version || '';
    const isSourceInstall = Boolean(updateInfo && !updateInfo.packaged && updateInfo.installMode === 'source');
    const versionSuffix = !updateInfo || updateInfo.packaged ? '' : isSourceInstall ? ' · source install' : ' · development build';
    $('update-version').textContent = updateInfo ? `Current version: ${updateInfo.current}${versionSuffix}` : 'Current version: —';
    $('update-version').dataset.hint = !updateInfo || updateInfo.packaged ? ''
      : isSourceInstall ? 'Checks official GitHub releases and updates this Linux source checkout automatically.'
      : 'Updates install automatically in the packaged desktop app.';
    const badge = $('update-badge');
    badge.className = 'badge badge-neutral';
    if (updateRestarting) { badge.textContent = 'Restarting…'; badge.className = 'badge is-working'; }
    else if (updateInfo?.error) { badge.textContent = 'Check failed'; badge.className = 'badge is-failed'; }
    else if (busy === 'checking') { badge.textContent = 'Checking…'; badge.className = 'badge is-working'; }
    else if (isDownloading) { badge.textContent = latest?.mode === 'source' ? 'Preparing…' : 'Downloading…'; badge.className = 'badge is-working'; }
    else if (staged) { badge.textContent = 'Ready to install'; badge.className = 'badge is-running'; }
    else if (latest) { badge.textContent = 'Update available'; badge.className = 'badge is-working'; }
    else if (updateInfo?.upToDate) { badge.textContent = 'Up to date'; badge.className = 'badge is-running'; }
    else badge.textContent = 'Not checked';
    $('update-notes').hidden = !latest?.notes;
    if (latest?.notes) $('update-notes').textContent = String(latest.notes).replace(/\s+/g, ' ').slice(0, 320);
    $('update-check').hidden = Boolean(isDownloading || staged || updateRestarting);
    $('update-check').disabled = Boolean(busy || updateRestarting);
    $('update-download').hidden = !latest || Boolean(isDownloading || staged || updateRestarting);
    $('update-download').disabled = Boolean(busy || staged || updateRestarting);
    $('update-download').dataset.restart = String(!blocker && updateInfo?.canInstall !== false);
    $('update-download').textContent = $('update-download').dataset.restart === 'true' ? 'Update & restart' : 'Download only';
    $('update-restart').hidden = !staged && !updateRestarting;
    $('update-restart').disabled = Boolean(busy || updateRestarting || blocker || updateInfo?.canInstall === false);
    $('update-restart').textContent = updateRestarting ? 'Restarting…' : 'Restart & update';
    // Download progress: the same bar in the Updates card and the banner (width only, so it moves with reduced motion too).
    const percent = downloading && downloading.total > 0 ? Math.max(0, Math.min(100, Math.round(downloading.received / downloading.total * 100))) : null;
    for (const id of ['update-progress', 'update-banner-progress']) {
      const bar = $(id); if (!bar) continue;
      bar.hidden = percent === null;
      if (percent !== null) { bar.style.setProperty('--value', percent + '%'); bar.setAttribute('aria-valuenow', String(percent)); }
    }
    const feedback = $('update-feedback');
    if (updateRestarting) feedback.textContent = `Restarting Seed Hosting to install ${targetVersion || 'the update'}… The app will close, apply the update, and reopen automatically.`;
    else if (downloading && downloading.total > 0) feedback.textContent = `Downloading and verifying ${latest ? latest.version : 'the update'}… ${Math.floor(downloading.received / 1048576)} of ${Math.max(1, Math.floor(downloading.total / 1048576))} MB. The file is checked against its published SHA-256 before anything is installed.`;
    else if (isDownloading) feedback.textContent = `Fetching and verifying ${latest ? latest.version : 'the update'} from GitHub…`;
    else if (staged && blocker) feedback.textContent = blocker;
    else if (staged) feedback.textContent = staged.mode === 'source'
      ? `${staged.version} is verified and ready. “Restart & update” closes the app, updates this installation, rebuilds, and opens it again.`
      : `${staged.version} is downloaded and verified. “Restart & update” closes the app, replaces its files and opens it again.`;
    else if (busy === 'checking') feedback.textContent = 'Checking the official releases…';
    else if (updateInfo?.error) feedback.textContent = updateInfo.error;
    else if (latest) feedback.textContent = `A newer version (${latest.version}) is available.`;
    else if (updateInfo?.upToDate) feedback.textContent = 'This is the newest published version.';
    else feedback.textContent = 'Nothing checked yet.';

    // Persistent sidebar + Settings indicators so an available update is obvious on every page.
    const navBadge = $('nav-update-badge');
    if (navBadge) {
      navBadge.hidden = !hasUpdate;
      navBadge.textContent = staged ? 'READY' : 'NEW';
      navBadge.classList.toggle('is-ready', Boolean(staged));
    }
    const appDot = $('settings-app-update-dot');
    if (appDot) {
      appDot.hidden = !hasUpdate;
      appDot.classList.toggle('is-ready', Boolean(staged));
    }
    const sidebarPill = $('sidebar-update-pill');
    if (sidebarPill) {
      sidebarPill.hidden = !hasUpdate && !updateRestarting;
      sidebarPill.classList.toggle('is-ready', Boolean(staged));
      sidebarPill.disabled = updateRestarting;
      sidebarPill.textContent = updateRestarting ? `Restarting for v${targetVersion}…`
        : staged ? `Restart to update · v${staged.version}`
        : isDownloading ? (latest?.mode === 'source' ? `Preparing v${targetVersion}…` : `Downloading v${targetVersion}…`)
        : latest ? `Update · v${latest.version}` : '';
    }

    // Prominent top-of-workspace banner (reappears automatically when ready to install).
    const banner = $('update-banner');
    if (banner) {
      const stateKey = updateRestarting ? `restarting:${targetVersion}`
        : staged ? `ready:${staged.version}`
        : isDownloading ? `downloading:${targetVersion}`
        : latest ? `available:${latest.version}` : null;
      const showBanner = Boolean(stateKey) && (updateRestarting || dismissedUpdateKey !== stateKey);
      banner.hidden = !showBanner;
      if (showBanner) {
        const mode = updateRestarting ? 'ready' : staged ? 'ready' : isDownloading ? 'downloading' : 'available';
        banner.dataset.state = mode;
        const pill = $('update-banner-pill');
        const title = $('update-banner-title');
        const detail = $('update-banner-detail');
        const action = $('update-banner-action');
        const detailsBtn = $('update-banner-details');
        const dismissBtn = $('update-banner-dismiss');
        const defer = isDownloading && restartAfterDownload;
        dismissBtn.textContent = defer ? 'Restart later' : 'Later';
        dismissBtn.setAttribute('aria-label', defer ? 'Restart later' : 'Later — dismiss update banner');
        if (updateRestarting) {
          pill.textContent = 'Restarting';
          title.textContent = `Restarting Seed Hosting to install v${targetVersion}…`;
          detail.textContent = 'Closing safely, applying the verified update, and reopening automatically.';
          action.hidden = false; action.disabled = true; action.textContent = 'Restarting…';
          detailsBtn.hidden = true; dismissBtn.hidden = true;
        } else if (staged) {
          pill.textContent = 'Ready to install';
          title.textContent = `Version ${staged.version} is ready`;
          detail.textContent = blocker || (updateInfo.canInstall === false ? 'Install from the packaged app.' : 'Verified. Seed Hosting will reopen automatically.');
          action.hidden = false; action.disabled = $('update-restart').disabled; action.textContent = 'Restart & update';
          detailsBtn.hidden = false; dismissBtn.hidden = false;
        } else if (isDownloading) {
          pill.textContent = latest?.mode === 'source' ? 'Preparing' : 'Downloading';
          title.textContent = latest?.mode === 'source'
            ? `Preparing Seed Hosting v${targetVersion}…`
            : `Downloading Seed Hosting v${targetVersion}…`;
          detail.textContent = downloading && downloading.total > 0
            ? `${Math.floor(downloading.received / 1048576)} of ${Math.max(1, Math.floor(downloading.total / 1048576))} MB · verifying SHA-256 before install.`
            : 'Fetching and verifying the release tag against GitHub…';
          action.hidden = true; action.disabled = true;
          detailsBtn.hidden = false; dismissBtn.hidden = false;
        } else if (latest) {
          pill.textContent = 'Update available';
          title.textContent = `Seed Hosting v${latest.version}`;
          detail.textContent = blocker || (updateInfo.canInstall === false ? 'Download and verify the package.' : 'The app will reopen after the update.');
          action.hidden = false; action.disabled = Boolean(busy); action.textContent = $('update-download').textContent;
          detailsBtn.hidden = false; dismissBtn.hidden = false;
        }
      }
    }
    // Download finished: only the one the user started, heard once. An update staged by a background check is silent.
    if (staged && updateDownloadRequested) { updateDownloadRequested = false; window.seedSounds?.action('updateDownload'); }
    else if (updateInfo?.error && updateDownloadRequested) updateDownloadRequested = false;
    // No toast for an available update: the banner and the sidebar pill already say it (one message, one place).
    if (latest?.version && !staged && notifiedUpdateVersion !== latest.version) notifiedUpdateVersion = latest.version;
    // Keep polling while any operation runs (including the quiet launch check, downloads started from the banner,
    // and a re-check that reported "already running"), so every indicator settles on its own.
    if (downloading || busy) { if (!updatePoll) updatePoll = setInterval(() => void refreshUpdates(), 1300); }
    else stopUpdatePoll();
  }
  async function refreshUpdates() {
    const request = ++updateRequest;
    try {
      const status = await window.seedhost.call('updateStatus');
      if (request !== updateRequest || updateRestarting) return;
      updateInfo = status;
    } catch {
      if (request !== updateRequest || updateRestarting) return;
      if (!downloadingVersion) updateInfo = null;
    }
    renderUpdates();
  }
  async function downloadAvailableUpdate() {
    if (!updateInfo?.latest || updateInfo.busy || updateInfo.staged || updateRestarting || downloadingVersion) return;
    const version = updateInfo.latest.version;
    restartAfterDownload = $('update-download').dataset.restart === 'true' && !restartBlocker();
    downloadingVersion = version;
    updateDownloadRequested = true;
    renderUpdates();
    try {
      updateInfo = await window.seedhost.call('updateDownload');
    } catch (error) {
      restartAfterDownload = false;
      updateDownloadRequested = false;
      showError(errorMessage(error));
      await refreshUpdates();
      return;
    } finally {
      ++updateRequest;
      downloadingVersion = '';
      renderUpdates();
    }
    // Only the click that started this exact download authorizes a restart. A
    // poll, another release or a later stop of a running world never does.
    const restart = restartAfterDownload;
    restartAfterDownload = false;
    if (restart && updateInfo?.staged?.version === version && !updateInfo.error && !document.querySelector('dialog[open]')) {
      await installStagedUpdate();
    }
  }
  async function installStagedUpdate() {
    if (!updateInfo?.staged || updateInfo.busy || updateRestarting || downloadingVersion || updateInfo.canInstall === false || restartBlocker()) return;
    updateRestarting = true;
    stopUpdatePoll();
    $('restart-detail').textContent = `Installing v${updateInfo.staged.version}. The app will reopen automatically.`;
    restartDialog.showModal();
    renderUpdates();
    try {
      await window.seedhost.call('updateInstall');
    } catch (error) {
      restartDialog.close();
      updateRestarting = false;
      showError(errorMessage(error));
      void refreshUpdates();
      renderUpdates();
    }
  }
  $('update-check').addEventListener('click', async () => {
    if ($('update-check').disabled) return;
    try { updateInfo = await trackedCall('updateCheck'); } catch (error) { $('update-feedback').textContent = errorMessage(error); await refreshUpdates(); return; }
    renderUpdates();
  });
  $('update-download').addEventListener('click', () => { void downloadAvailableUpdate(); });
  $('update-restart').addEventListener('click', () => { void installStagedUpdate(); });
  $('update-banner-action')?.addEventListener('click', () => {
    if (updateInfo?.staged) void installStagedUpdate();
    else if (updateInfo?.latest) void downloadAvailableUpdate();
  });
  $('update-banner-details')?.addEventListener('click', () => { openUpdatesSettings(); });
  $('update-banner-dismiss')?.addEventListener('click', () => {
    restartAfterDownload = false;
    const ver = updateInfo?.staged?.version || updateInfo?.latest?.version;
    if (ver) dismissedUpdateKey = `${updateInfo?.staged ? 'ready' : downloadingVersion || updateInfo.busy === 'downloading' ? 'downloading' : 'available'}:${ver}`;
    renderUpdates();
  });
  $('sidebar-update-pill')?.addEventListener('click', () => {
    dismissedUpdateKey = null;
    openUpdatesSettings();
  });
  void refreshUpdates();
  // Re-check status shortly after boot so the launch check's result surfaces even without push events.
  setTimeout(() => { if (!updateInfo?.checkedAt && !updateInfo?.busy) void refreshUpdates(); }, 4500);
  selectPage = window.seedDashboard.bind({ runAction, refresh, showError, groupEditBlocker });
  storagePanels = window.seedStorage?.bind({
    runAction, isBusy,
    blocker: scope => scope === 'world' ? (!isStopped() ? 'Stop the server first.' : null) : runningWorld() ? 'Stop the running server first.' : null,
    afterFree: () => { if (state?.server && isStopped()) void loadSnapshots(false); },
    focusAfterClose: scope => (scope === 'world' ? $('clean-up') : $('settings-free-space'))?.focus(),
  }) ?? null;
  window.seedOptimize?.bind({ runAction, isBusy, isStopped, groupEditBlocker, onApplied: () => { void loadSnapshots(false); } });
  const MINIMIZE_KEY = 'seedhost.minimizeOnServerStart';
  let minimizeOnServerStart = false;
  try { minimizeOnServerStart = localStorage.getItem(MINIMIZE_KEY) === 'on'; } catch { /* Session only. */ }
  const minimizeOnStartToggle = $('minimize-on-start');
  if (minimizeOnStartToggle) {
    minimizeOnStartToggle.checked = minimizeOnServerStart;
    minimizeOnStartToggle.addEventListener('change', () => {
      minimizeOnServerStart = minimizeOnStartToggle.checked;
      try { localStorage.setItem(MINIMIZE_KEY, minimizeOnServerStart ? 'on' : 'off'); } catch { /* Applies this session. */ }
    });
  }
  let dataLocationBusy = false;
  async function refreshDataLocation() {
    if (!$('data-location-path') || !hasBridge()) return;
    try {
      const info = await window.seedhost.call('dataLocationInfo');
      if (info?.current) $('data-location-path').textContent = info.current;
    } catch { $('data-location-path').textContent = 'Location unavailable'; }
  }
  $('change-data-location')?.addEventListener('click', async () => {
    if (dataLocationBusy || !bridgeReady || isBusy()) return;
    dataLocationBusy = true; $('change-data-location').disabled = true;
    try {
      const moved = await window.seedhost.call('relocateDataLocation');
      if (!moved) $('change-data-location').disabled = false;
    } catch (error) { showError(errorMessage(error)); $('change-data-location').disabled = false; }
    finally { dataLocationBusy = false; }
  });
  // Cache-only cleanup: never includes backups, logs or world files. The core re-plans under its lock.
  $('settings-clear-cache')?.addEventListener('click', async () => {
    const button = $('settings-clear-cache');
    if (!bridgeReady || isBusy() || button.disabled || !window.seedhost?.call) return;
    const cacheCategories = ['startup-cache', 'mod-downloads', 'old-updates'];
    button.disabled = true;
    try {
      const scan = await window.seedhost.call('scanStorage', { scope: 'app' });
      const categories = (scan?.categories || []).filter(entry => cacheCategories.includes(entry.id) && entry.bytes > 0).map(entry => entry.id);
      if (!categories.length) { window.seedToast?.('Cache is already clear', 'info'); return; }
      const result = await window.seedhost.call('freeUpSpace', { scope: 'app', categories });
      const freed = Number(result?.freedBytes) || 0;
      const label = freed >= 1073741824 ? `${(freed / 1073741824).toFixed(1)} GB` : freed >= 1048576 ? `${(freed / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(freed / 1024))} KB`;
      window.seedToast?.(freed ? `Cleared ${label} of cache` : 'Nothing cleared — files may be in use', freed ? 'success' : 'info');
      if (freed) { window.seedSounds?.action('freeUpSpace'); await refresh(); }
    } catch (error) { showError(errorMessage(error)); }
    finally { button.disabled = false; }
  });
  selectCategory = tabGroup(['appearance', 'app', 'advanced', 'storage', 'help'], (n) => `settings-cat-${n}`, (n) => `settings-${n}`, (name) => {
    settingsCategory = name;
    $('settings-savebar').hidden = ['appearance', 'advanced', 'storage', 'help'].includes(name) && !settingsDirty;
    if (name === 'app') void refreshUpdates();
    else if (name === 'storage') void refreshDataLocation();
    else if (!updateInfo?.downloading && !updateInfo?.busy) stopUpdatePoll();
  });
  $('open-console').addEventListener('click', () => selectPage('console'));
  $('start-listener').addEventListener('click', () => {
    if ($('start-listener').disabled) return;
    return runAction('startPeerListener');
  });
  async function copyText(id, text) {
    if ($(id).disabled) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard is unavailable. Select and copy the text manually.');
      await navigator.clipboard.writeText(text);
      const original = $(id).textContent;
      $(id).textContent = 'Copied';
      window.seedToast?.('Copied to clipboard', 'success');
      setTimeout(() => { $(id).textContent = original; }, 1800);
    } catch (error) {
      showError(`Copy failed: ${errorMessage(error)}`);
    }
  }
  $('copy-fingerprint').addEventListener('click', () => copyText('copy-fingerprint', state?.deviceId || ''));
  $('copy-peer-details').addEventListener('click', () => {
    if (!state?.peerEndpoint) return;
    return copyText('copy-peer-details', `Fingerprint: ${state.deviceId}\nListener: ${formatEndpoint(state.peerEndpoint.host, state.peerEndpoint.port)}`);
  });
  for (const id of ['peer-name', 'peer-fingerprint', 'peer-host', 'peer-port']) {
    $(id).addEventListener('input', () => { $(id).removeAttribute('aria-invalid'); });
  }
  $('peer-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if ($('add-peer').disabled) return;
    const name = $('peer-name').value;
    const fingerprint = $('peer-fingerprint').value;
    const host = $('peer-host').value;
    const portText = $('peer-port').value;
    if (!name.trim() || name.length > 80) return invalid('peer-name', 'Enter a recognizable peer name (up to 80 characters).');
    if (!/^[a-f0-9]{64}$/.test(fingerprint)) return invalid('peer-fingerprint', 'The verified fingerprint must be exactly 64 lowercase hexadecimal characters. Do not add spaces or silently change its case.');
    if (fingerprint === state.deviceId) return invalid('peer-fingerprint', 'This is your own fingerprint. Enter the other device’s verified fingerprint.');
    if (!host || host.length > 253 || !/^(?:[A-Za-z0-9.-]+|[0-9A-Fa-f:]+)$/.test(host) || host.startsWith('.') || host.endsWith('.') || host.includes('..')) return invalid('peer-host', 'Enter a listener hostname or IP address, without a protocol, port, spaces, or path.');
    const port = Number(portText);
    if (!/^\d{1,5}$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) return invalid('peer-port', 'Enter a listener port from 1 to 65535.');
    return runAction('addPeer', { name, fingerprint, host, port }, () => {
      if (!state.peers.some((peer) => peer.name === name && peer.fingerprint === fingerprint && peer.host === host && peer.port === port)) throw new Error('The saved trusted peer could not be confirmed. Your entries have been kept.');
      for (const id of ['peer-name', 'peer-fingerprint', 'peer-host', 'peer-port']) $(id).value = '';
      $('add-peer-details').open = false;
    });
  });
  $('peer-list').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-fingerprint]');
    if (!button || button.disabled || !state.server?.snapshotId) return;
    const peer = state.peers.find((entry) => entry.fingerprint === button.dataset.fingerprint);
    if (!peer) return;
    if (button.dataset.method === 'withdraw') {
      // Two-step, in-app: the first click explains the consequence, the second executes it.
      if (pendingWithdraw !== peer.fingerprint) { pendingWithdraw = peer.fingerprint; renderPeerList(); return; }
      pendingWithdraw = null;
      return runAction('withdrawDirectHandoff', { confirmed: true });
    }
    const method = button.dataset.method === 'handoff' ? 'handoff' : 'sendSnapshot';
    const retry = method === 'handoff' && pendingOffer()?.target === peer.fingerprint;
    if (!retry && !canSnapshot()) return;
    if (peer.fingerprint === state.relay?.fingerprint) return showError('This PC runs your hosting group. Stop the world instead: the group keeps it for every member.');
    return runAction(method, { fingerprint: peer.fingerprint });
  });
  for (const [id, eventName] of [['start-at-login', 'change'], ['start-minimized-to-tray', 'change']]) {
    if (!$(id)) continue;
    $(id).addEventListener(eventName, () => {
      settingsDirty = true;
      $(id).removeAttribute('aria-invalid');
      render();
    });
  }
  $('settings-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if ($('save-settings').disabled) return;
    // The displayed player address and the relay choice moved into "Keep this group online" (Always-on 2/2): the saved
    // values are sent back unchanged, so saving startup preferences never clears them.
    const persistentAddress = state?.settings?.persistentAddress === true;
    const gatewayAddress = state?.settings?.gatewayAddress || '';
    const startAtLogin = $('start-at-login').checked;
    const startMinimizedToTray = $('start-minimized-to-tray') ? $('start-minimized-to-tray').checked : Boolean(state?.appPrefs?.startMinimizedToTray);
    const minimizedChanged = $('start-minimized-to-tray') ? startMinimizedToTray !== Boolean(state?.appPrefs?.startMinimizedToTray) : false;
    return runAction('saveSettings', { persistentAddress, gatewayAddress, startAtLogin }, () => {
      if (state.settings.persistentAddress !== persistentAddress || state.settings.gatewayAddress !== gatewayAddress || state.settings.startAtLogin !== startAtLogin) throw new Error('The saved preferences could not be confirmed. Your edits have been kept.');
    }).then(async (saved) => {
      if (!saved) return;
      if (minimizedChanged && !await runAction('saveAppHostingPrefs', { startMinimizedToTray })) return;
      settingsDirty = false;
      render();
    });
  });

  function refresh() {
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = Promise.resolve().then(async () => {
      try {
        if (typeof window.seedhost?.call !== 'function') throw new Error('The Seed Hosting desktop bridge is unavailable. Open this window from the desktop app.');
        const next = await window.seedhost.call('getState');
        if (!next || typeof next !== 'object' || !next.settings || !Array.isArray(next.peers) || !Array.isArray(next.logs)) throw new Error('The app returned an invalid state.');
        state = next;
        window.seedNotifications?.servers(state);
        window.dispatchEvent(new CustomEvent('seedhost-state-read', { detail: state }));
        syncPublicContext();
        bridgeReady = true;
        const activeJoin = state.servers?.find((s) => s.id === state.server?.id)?.publicJoinAddress;
        if (!publicStatus || (activeJoin?.reachability === 'verified' && !publicStatus.joinAddress)) void refreshPublicAddress();
        // The evidence cache is keyed to the selected world and group; a key change clears it before this check.
        syncRecoveryContext();
        if (!recoveryStatus) void refreshGroupRecovery();
        if (errorKind === 'state') { $('error-banner').hidden = true; errorKind = null; }
        render();
        if (state.relay && Date.now() - friendCheckedAt > 10000 && !isBusy()) void refreshFriends();
        const hasAnyGroup = Boolean(state.relay || state.servers?.some(s => s.group) || state.pendingGroups?.length);
        if (hasAnyGroup && Date.now() - keepOnlineRequestsAt > 10000 && !isBusy()) void refreshKeepOnlineRequests();
        return true;
      } catch (error) {
        bridgeReady = false;
        showError(`Could not read app state: ${errorMessage(error)}`, 'state');
        render();
        return false;
      } finally {
        refreshInFlight = null;
      }
    });
    return refreshInFlight;
  }

  const hasPushEvents = typeof window.seedhost?.onEvent === 'function';
  function pollIntervalMs() {
    if (!hasPushEvents) return 1000;
    const serverState = state?.server?.state;
    const active = Boolean(pendingMethod || state?.busy || serverState === 'running' || serverState === 'starting' || serverState === 'stopping');
    return active ? 2000 : 5000;
  }
  function schedulePoll() {
    clearTimeout(pollTimer);
    if (document.hidden) return;
    pollTimer = setTimeout(async () => {
      await refresh();
      schedulePoll();
    }, pollIntervalMs());
  }
  if (hasPushEvents) {
    window.seedhost.onEvent((msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'window' && msg.state) { renderWindowState(msg.state); return; }
      if (msg.type === 'update' && msg.status) { updateInfo = msg.status; renderUpdates(); return; }
      if (msg.type === 'updated' && typeof msg.version === 'string' && msg.version) { window.seedToast?.(`Updated to Seed Hosting v${msg.version}`, 'success'); return; }
      if (msg.type === 'open-friends') { openFriendsDestination(msg.destination === 'hosting' ? 'hosting' : 'friends'); return; }
      if (msg.type === 'group-invite-link' && msg.invite) { window.seedAccounts?.presentGroupInvite?.(msg.invite); return; }
      if (msg.type === 'keep-online-requests' && Array.isArray(msg.requests)) { keepOnlineRequestsList = msg.requests; renderKeepOnlineBannerAndBadges(); return; }
      // The main process found an important event itself (someone started or stopped hosting a group world).
      if (msg.type === 'notify' && msg.event && typeof msg.event === 'object') { window.seedNotifications?.post?.(msg.event); return; }
      if (msg.type === 'notify-sound') { window.seedSounds?.notify?.(); return; }
      if (msg.type === 'open-notification') { window.dispatchEvent(new CustomEvent('seedhost-notification-open', { detail: { destination: msg.destination, serverId: msg.serverId, fingerprint: msg.fingerprint } })); return; }
      if (msg.type === 'open-keep-online') { void openKeepOnlineGroup(msg.fingerprint ?? null, msg.serverId ?? null); return; }
      if (msg.type === 'playit-agent-status' && typeof msg.state === 'string') {
        playitAgent = { approved: Boolean(msg.approved), state: msg.state, detail: typeof msg.detail === 'string' ? msg.detail : '', approveUrl: typeof msg.approveUrl === 'string' ? msg.approveUrl : null };
        if ($('setup-dialog').open && setupDraft?.step === 'address') renderSetup();
        return;
      }
      if (msg.type === 'public-status' && typeof msg.serverId === 'string' && msg.status) {
        if (syncPublicContext() === msg.serverId) { publicStatus = msg.status; renderPublicCard(); }
        if (syncSetupPublicContext() === msg.serverId) {
          setupServerPublic = msg.status;
          setupPublicFetchedId = msg.serverId;
          if ($('setup-dialog').open && setupDraft?.step === 'address') renderSetup();
        }
        return;
      }
      if (msg.type === 'state') { if (!document.hidden) void refresh(); return; }
      if (msg.type === 'batch' && Array.isArray(msg.events)) {
        let needsState = false;
        for (const ev of msg.events) {
          if (!ev || typeof ev !== 'object') continue;
          if (ev.type === 'log' && typeof ev.serverId === 'string' && typeof ev.line === 'string') {
            window.seedDashboard?.appendLogLine?.(ev.serverId, ev.line);
          } else if (ev.type === 'log-clear' && typeof ev.serverId === 'string') {
            window.seedDashboard?.clearLogs?.(ev.serverId);
          } else if (ev.type === 'players' && typeof ev.serverId === 'string' && Array.isArray(ev.online)) {
            window.seedDashboard?.updateLivePlayers?.(ev.serverId, ev.online);
          } else if (ev.type === 'crash' && typeof ev.serverId === 'string' && ev.diagnosis) {
            window.seedDashboard?.notifyCrash?.(ev.serverId, ev.diagnosis);
            // The notification system shows it (banner, red badges, Windows notification), so no extra toast.
            window.seedNotifications?.crash?.(ev.serverId, ev.diagnosis);
            needsState = true;
          } else if (ev.type === 'backup-failed' && typeof ev.serverId === 'string') {
            window.seedNotifications?.backupFailed?.(ev.serverId, typeof ev.message === 'string' ? ev.message : '');
            needsState = true;
          } else if (ev.type === 'state') {
            needsState = true;
          }
        }
        if (needsState && !document.hidden) void refresh();
      }
    });
  }

  // Appearance is a renderer-only preference remembered on this PC. Storage can be unavailable; defaults then apply.
  const APPEARANCE_KEY = 'seedhost.appearance';
  const appearanceChoices = {
    theme: ['dark', 'light', 'system'], accent: ['sprout', 'teal', 'ocean', 'violet', 'amber', 'rose'], background: ['moss', 'slate', 'ink', 'sand'], depth: ['soft', 'tactile'],
    density: ['comfortable', 'compact'], motion: ['full', 'reduced'], close: ['tray', 'quit'],
  };
  const appearanceDefaults = { theme: 'dark', accent: 'sprout', background: 'moss', depth: 'soft', density: 'comfortable', motion: 'full', close: 'tray' };
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
  const appearance = { ...appearanceDefaults };
  try {
    const saved = JSON.parse(localStorage.getItem(APPEARANCE_KEY) || '{}');
    for (const key of Object.keys(appearanceChoices)) if (appearanceChoices[key].includes(saved?.[key])) appearance[key] = saved[key];
  } catch { /* Unreadable preference: keep defaults. */ }
  function applyAppearance() {
    const root = document.documentElement;
    root.dataset.theme = appearance.theme === 'system' ? (systemDark.matches ? 'dark' : 'light') : appearance.theme;
    root.dataset.accent = appearance.accent;
    root.dataset.background = appearance.background;
    root.dataset.depth = appearance.depth;
    root.dataset.density = appearance.density;
    root.dataset.motion = appearance.motion;
    for (const key of Object.keys(appearanceChoices)) {
      const input = $(`appearance-${key}`).querySelector(`input[value="${appearance[key]}"]`);
      if (input) input.checked = true;
    }
    const closeLabel = appearance.close === 'quit' ? 'Quit Seed Hosting safely' : 'Close to tray';
    $('window-close').setAttribute('aria-label', closeLabel);
    $('window-close').dataset.hint = closeLabel;
    $('window-close').removeAttribute('title');
  }
  let syncedWindowTheme = null;
  function syncWindowTheme() {
    if (syncedWindowTheme === appearance.theme) return;
    syncedWindowTheme = appearance.theme;
    if (typeof window.seedhost?.call === 'function') void window.seedhost.call('setWindowTheme', { theme: appearance.theme }).catch(() => {});
  }
  function saveAppearance() {
    try { localStorage.setItem(APPEARANCE_KEY, JSON.stringify(appearance)); } catch { /* Applies for this session only. */ }
    syncWindowTheme();
  }
  for (const key of Object.keys(appearanceChoices)) {
    $(`appearance-${key}`).addEventListener('change', (event) => {
      const value = event.target.value;
      if (event.target.name !== key || !appearanceChoices[key].includes(value)) return;
      appearance[key] = value;
      applyAppearance();
      saveAppearance();
    });
  }
  $('reset-appearance').addEventListener('click', () => {
    Object.assign(appearance, appearanceDefaults);
    applyAppearance();
    saveAppearance();
  });
  systemDark.addEventListener('change', () => { if (appearance.theme === 'system') applyAppearance(); });
  applyAppearance();
  syncWindowTheme();

  // The middle button and F11 share fullscreen. Also restore an OS-maximized window.
  const hasBridge = () => typeof window.seedhost?.call === 'function';
  let fullScreen = false;
  function renderWindowState(windowState) {
    if (!windowState || typeof windowState.fullScreen !== 'boolean') return;
    fullScreen = windowState.fullScreen;
    const maxBtn = $('window-maximize');
    if (maxBtn) {
      maxBtn.dataset.mode = fullScreen ? 'fullscreen' : 'borderless';
      if (typeof windowState.maximized === 'boolean') {
        const expanded = fullScreen || windowState.maximized;
        maxBtn.dataset.maximized = String(expanded);
        const maxLabel = expanded ? 'Restore' : 'Maximize';
        maxBtn.setAttribute('aria-label', maxLabel);
        maxBtn.dataset.hint = expanded ? 'Restore window' : 'Maximize to fullscreen (F11)';
        maxBtn.removeAttribute('title');
      }
    }
  }
  async function windowCall(method) {
    if (!hasBridge()) return showError('Window controls need the Seed Hosting desktop app.');
    try {
      renderWindowState(await window.seedhost.call(method));
    } catch (error) {
      showError(`Window control failed: ${errorMessage(error)}`);
    }
  }
  $('window-minimize').addEventListener('click', () => windowCall('windowMinimize'));
  function toggleWindowSize() {
    const maximizedByOS = !fullScreen && $('window-maximize')?.dataset.maximized === 'true';
    void windowCall(maximizedByOS ? 'windowToggleMaximize' : 'windowToggleFullscreen');
  }
  $('window-maximize')?.addEventListener('click', toggleWindowSize);
  $('window-close').addEventListener('click', () => windowCall(appearance.close === 'quit' ? 'quitApp' : 'windowClose'));
  $('quit-app').addEventListener('click', () => windowCall('quitApp'));
  document.querySelector('.topbar')?.addEventListener('dblclick', (event) => {
    if (event.target.closest('button, input, a, select, textarea, [role="button"]')) return;
    if (hasBridge()) toggleWindowSize();
  });
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (hasBridge()) void windowCall('getWindowState'); }, 60);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'F11') {
      event.preventDefault();
      void windowCall('windowToggleFullscreen');
    } else if (event.key === 'Escape' && fullScreen && !event.defaultPrevented && !document.querySelector('dialog[open]') && !event.target.closest?.('input, textarea, select')) {
      void windowCall('windowToggleFullscreen');
    }
  });

  // Splash covers the first authoritative read without holding the app hostage; never longer than 6 s.
  const splashStarted = performance.now();
  let splashDismissed = false;
  function dismissSplash() {
    if (splashDismissed) return;
    splashDismissed = true;
    const reduced = document.documentElement.dataset.motion === 'reduced';
    setTimeout(() => {
      $('splash').classList.add('is-leaving');
      document.body.classList.remove('is-splashing');
      setTimeout(() => { $('splash').hidden = true; }, reduced ? 0 : 260);
    }, reduced ? 0 : Math.max(0, 920 - (performance.now() - splashStarted)));
  }
  setTimeout(dismissSplash, 6000);

  document.addEventListener('visibilitychange', () => {
    clearTimeout(pollTimer);
    if (!document.hidden) {
      void refresh().then(schedulePoll);
      if (hasBridge()) void windowCall('getWindowState');
    }
  });
  void refresh().then((ok) => {
    if (!ok) $('splash-status').textContent = 'Could not reach the app. Opening anyway…';
    dismissSplash();
    schedulePoll();
    void checkRelay(false);
  });
  startRelayPoll();
  // Keep the incoming hand-off countdown ticking; nothing else re-renders that sentence.
  setInterval(() => { if (state?.incomingHandoff) renderAppNotices(!bridgeReady || Boolean(pendingMethod)); }, 1000);
  if (hasBridge()) void windowCall('getWindowState');
})();
