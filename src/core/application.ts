import { mkdir, mkdtemp, readFile, writeFile, readdir, lstat, realpath, open, rename, rm, copyFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import type { TLSSocket } from 'node:tls';
import { defaultSettings, validateSettings, type Settings } from './settings.js';
import { PhaseTimer } from './phase-timer.js';
import { importServer, createSnapshot, folderMatchesSnapshot, materializeSnapshot, readSnapshot, assertSafeStore, loadManifest, pruneStore, pruneBackupHistory, planBackupHistory, readStoreUsage, objectsFreedBy, unreferencedObjects, deleteSnapshots, syncDirectory, isEphemeralServerFile, guardOversizedServerLog, type SnapshotManifest, type StoreUsage } from './snapshots.js';
import { LEFTOVER_AGE_MS, STORAGE_CATEGORIES, entriesOf, isStorageCategory, isStorageScope, selectedByDefault, treeInfo, type FreeUpSpaceResult, type StorageCategoryId, type StorageScan, type StorageScope } from './storage-cleanup.js';
import { compareVersions } from './updater.js';
import { warmWindowsProbe } from './windows-probe.js';
import { resolveJavaAotArgs } from './java-aot.js';
import { ServerProcess } from './launcher.js';
import { preflightMinecraftPort } from './port-preflight.js';
import { readAdmission, saveAdmission, type AdmissionJournal } from './recovery-journal.js';
import { AdmissionWriteQueue } from './app-store.js';
import { launchedBeforeBoot, processImageName, sameProgram } from './process-image.js';
import { OwnershipLedger, canAcceptOffer, type TransferOffer } from './ownership.js';
import { receiveSnapshot, requireFreeSpaceFor, sendSnapshotToPeer } from './transfers.js';
import { listenPeer, connectPeer, wrongPeerAnswered, type PeerIdentity } from './peer-transport.js';
import { addMods, addModBatch, exportClientPack, isModKind, isModName, listMods, modsDirectory, ordinaryDirectory, removeMod, type ModKind } from './mods.js';
import { ModrinthClient, assertModTarget, isGameVersion, isModLoader, isPluginLoader, isProjectKey, type ModLoader, type ModSearchFilters, type ModSide, type ModSort } from './modrinth.js';
import { indexedMods, modTarget, readModIndex, writeModIndex, type ModVerificationCache } from './mod-index.js';
import { installMod, assertModInstallComplete, type InstallModInput } from './mod-install.js';
import { openRelayOperation, relayRequest, relayStatus, relayTransferVersion, relayInitialPublish, relayHostState, relayWithdrawOffer, relayRecoveryStatus, openRelayHostSession, relayLiveStats, relayHostConsole, relayHostConsoleCommand, HOST_CONSOLE_RING_MAX, HOST_CONSOLE_MIN_ASK_MS, HOST_CONSOLE_DEMAND_MS, validateConsoleCommand, type RelayConsoleCommandRequest, relayInvite, relayInviteFor, relayRemoveFriend, relayRecoverCheckout, relayRecoverStuckHosting, relayFriends, relaySetServerName, relaySetMembersCanResetWorld, relayDisbandGroup, relayDisbandStatus, relayDisbandNotice, relayLeaveGroup, RelayMembershipEnded, deniedByRelay, joinRelayInvite, validHostEndpoint, type RelayStatus, type RelayCustody, relayPublic, relaySharedAddress, relaySharedAddressKey, relaySetSharedAddress, type RelayHostSession, relayReleaseIdle, RelayTooOld, type RelayIdleRelease } from './relay-client.js';
import { decodeInvite, type Invite } from './invites.js';
import { relayAlwaysOnStatus, relayAlwaysOnYield, type AlwaysOnView } from './keep-online.js';
import { friendName, fingerprintOK } from './relay-friends-store.js';
import { initializeOnboardingScope, readOnboarding, saveOnboarding, validateOnboarding, onboardingChecks, type SetupConfiguration } from './onboarding.js';
import { readServerIconDataUrl, validateServerIcon, writeServerIcon } from './server-icon.js';
import { ServerSetupClient, probeJava, setupNameForExistingServer, SUPPORTED_SERVER_LOADERS, type CreateServerInput, type ServerLoader } from './server-setup.js';
import { validateSimpleProfileInput, validateCustomJavaArgs, withCustomJavaArgs, withoutJvmHeapArgs, type SimpleProfileInput } from './java-arguments.js';
import { findAlwaysOnPC, normalizePairingCode, pairingInvite, type FoundAlwaysOn } from './always-on.js';
import { readGameGateway, saveGameGatewayConfig, validateGameGateway } from './game-gateway-config.js';
import { gatewayStatus, startHostGameGateway } from './game-gateway.js';
import { privateLanAddresses, readServerPort } from './network-info.js';
import { GROUP_ADDRESS_DELETED, GROUP_ADDRESS_DELETED_MEMBER, GroupSharedAddress, groupAddressDir, groupAddressGoneAtPlayit, groupMembershipRefused, type SharedAddressDeps, type SharedAddressRecord, type SharedAddressStatus } from './group-address.js';
import { PlayitCleanupJobs } from './playit-cleanup.js';
import { GeyserDownloads, bedrockSupport, chooseBedrockPort, preferredBedrockPort, disableBedrock, enableBedrock, readBedrock, saveBedrockGroupAddress, withBedrockPort, type BedrockState } from './bedrock.js';
import { STUCK_HOST_TIMEOUT_MS } from './relay.js';
import { freemem, hostname, totalmem } from 'node:os';
import { adviseMemory, type MemoryAdvice } from './memory-advice.js';
import { deleteBackupNotesForServer, readBackupNotes, saveBackupNote } from './backup-notes.js';
import { listManagedFiles, readManagedText, writeManagedText, resolveServerPath } from './server-files.js';
import { assertServerFileTransactionsComplete } from './server-file-recovery.js';
import { PATH_TOO_LONG, SERVER_BACKUPS_FOLDER, SERVER_LOCATION_FOLDER, STORE_LONGEST_RELATIVE, ServerLocationError, checkServerLocation, chosenFolderOf, claimServerContainer, ownsContainer, chosenStoreFolderOf, clearMoveJournal, copyServerFolder, copyServerStore, defaultServerContainer, formatBytes, freeBytesAt, isDedicatedStoreDir, isServerFolderName, isStoreFolderName, newStoreFolderId, pathTooLong, readLastLocation, readMoveJournal, removeMovedFromSharedStore, samePath, scanServerFolder, scanServerStore, serverContainerFor, sharedDefaultStore, storeContainerFor, tidyEmptyContainer, tidyEmptyStoreContainer, within, writeLastLocation, writeMoveJournal } from './server-location.js';
import { ServerMetrics } from './server-metrics.js';
import { HOST_STATS_DEMAND_MS, HOST_STATS_INTERVAL_MS, HOST_STATS_MIN_ASK_MS, TICK_PROBE_INTERVAL_MS, MachineCpu, liveStatsRecord, logicalCores, machineMemory, parseMaxHeapMiB, serverCpuShare, type LiveStats } from './host-stats.js';
import { queryLocalMinecraft, type MinecraftStatusResult } from './minecraft-status.js';
import { announcement, welcome, idleSince, countdown, computeNextScheduleRun, createSchedule, readScheduleSnapshot, writeSchedules, validateScheduleInput, type ServerSchedule } from './server-scheduler.js';
import { worldPreset, applyGenerator, newServerProperties, patchLevelSeed, patchOptimizationProperties, patchServerProperties, readPropertyValues, readServerProperties, validateServerProperties } from './server-properties.js';
import { LIBRARY_MOD_IDS, PERFORMANCE_MODS, applyJvmPlan, applyPaperChanges, describeHardware, hardwareTier, javaOptionsCollector, optimizedJvmFlags, planMemory, planPaperConfig, planPerformanceMods, planProperties, summarizeBenchmark, PAPER_CONFIG_FILES, type BenchmarkReading, type JavaCollector, type MemoryPlan, type OptimizeHardware, type PaperChange, type PlannedMod, type PropertyChange } from './server-optimize.js';
import { changedPaths, probeHardware, readPcRecord, readWorldUndo, removePcRecord, runBenchmark, statTree, undoWorld, writePcRecord, writeWorldUndo, SPRINT_SINCE, UNDO_DIR } from './optimize-service.js';
import { readServerMods } from './mod-preflight.js';
import {
  CRASH_RESTART_WINDOW_MS, MAX_BACKUP_RETENTION, MAX_CRASH_RESTARTS_WINDOW, MAX_PINNED_BACKUPS, defaultHostingPrefs, defaultServerHostingPrefs, readHostingPrefs, validateServerHostingPrefsPatch, writeHostingPrefs,
  type HostingPrefsFile, type ServerHostingPrefs, type ServerHostingPrefsPatch,
} from './hosting-prefs.js';
import { diagnoseConsoleLines, isJvmHousekeepingLine, listCrashReports, readCrashReport, type CrashDiagnosis, type CrashReportSummary } from './crash-reports.js';
import { currentModIssues, issueKey, runModPreflight, refusedChangeMessage, type PreflightReport } from './mod-safety.js';
import { captureModSet, restoreModSet, rememberWorkingMods, workingModsUndo, LAST_WORKING_DIR } from './mod-guard.js';
import { describeBlockingIssues } from './mod-preflight.js';
import { readTextTail } from './fabric-loader.js';
import { detectServer, extractZip, findServerRoot, type DetectedServer, type ZipLimits } from './server-zip.js';
import { mirrorSnapshotToFolder, validateMirrorDir, type MirrorResult } from './backup-mirror.js';
import { buildOperatorPlayerCommand, buildRoutinePlayerCommand, editOfflineOperatorList, editOfflinePlayerList, isOperatorPlayerAction, isRoutinePlayerAction, parsePlayerLogLine, readServerPlayerLists, requiresPlayerName, sanitizePlayerReason } from './player-admin.js';
import { TICK_PROBE_COMMANDS, TickHealthTracker, isTickProbeLine, type TickHealthSample } from './tick-health.js';
import { exportClientMrpack, inspectMrpack, parseMrpackArchive, populateServerDirFromMrpack, type MrpackInspection } from './mrpack.js';
import { annotateVersions, applyPreparedServerUpgrade, compareGameVersions, previewServerUpgrade, switchBackupName, type ServerUpgradePreview } from './server-upgrade.js';
import {
  parseSavedState, validateLaunchProfile, validatePeer, validateRelayConfig, newServerId, isServerId,
  MAX_LIBRARY_SERVERS, MAX_PENDING_GROUPS,
  type LaunchProfile, type LaunchProfileInput, type RelayConfig, type SavedPeer, type SavedPendingGroup, type SavedServer, type SavedState,
} from './saved-state.js';

export interface LaunchApproval {
  readonly root: string;
  readonly serverDir: string;
  readonly snapshotId: string;
  readonly profile: { readonly executable: string; readonly args: readonly string[] };
}
export interface CleanUpResult { serverDirsRemoved: number; snapshotsRemoved: number; objectsRemoved: number; bytesFreed: number }
/** A backup row. `deleteBlock` says why it can't be deleted by hand (null: it can). */
export interface SnapshotRow { id: string; parentId: string | null; fileCount: number; bytes: number; current: boolean; pinned: boolean; manual: boolean; note: string | null; deleteBlock: 'current' | 'pinned' | 'group' | 'other-world' | null }
interface StoragePlanEntry { bytes: number; items: number; run: () => Promise<{ freedBytes: number; items: number }> }
const DELETE_BLOCKED: Record<NonNullable<SnapshotRow['deleteBlock']>, string> = {
  current: 'This is the world’s current backup, so it can’t be deleted.',
  pinned: 'This backup is pinned. Unpin it first.',
  group: 'The group still needs this backup.',
  'other-world': 'Another world still uses this backup.',
};
/**
 * The hosting-group context of one library world, for per-server UI/main helpers. `relay.endpoint` is the trusted
 * peer's endpoint; `relay` is null when the world is hosted only by this PC.
 */
export interface ServerGroupInfo {
  serverId: string;
  /** True when this exact world is bound to a hosting group. A pending group is never a property of a world. */
  bound: boolean;
  relay: { fingerprint: string; parkOnStop: boolean; name: string; endpoint: { host: string; port: number } | null } | null;
}
/** Result of accepting an invitation through joinHostingGroup: which local world (if any) the group now belongs to. */
export interface HostingGroupJoinResult { relayName: string; fingerprint: string; serverId: string | null; pending: boolean }
/** One hosting group on the Friends page. `closed`: the group's own always-on PC said it no longer admits this PC. */
export interface HostingGroupEntry { fingerprint: string; name: string; serverId: string | null; serverName: string | null; pending: boolean; localAuthority: boolean; closed: boolean }
/** A group after asking its always-on PC: who is in it (empty when it could not be asked or is closed). */
export interface HostingGroupCheck extends HostingGroupEntry { reachable: boolean; members: Array<{ name: string; you: boolean; owner: boolean }> }
/** A group that doesn't answer within this long is shown as "can't be reached right now", never as closed. */
const GROUP_CHECK_TIMEOUT_MS = 8000;
/** Whether a running Minecraft holds this world's session lock (Windows locks the file; elsewhere this is never sure). */
async function worldLockHeld(serverDir: string): Promise<boolean> {
  let level = 'world';
  try { const value = /^[ \t]*level-name[ \t]*[=:][ \t]*([^\r\n]*?)[ \t]*\r?$/m.exec(await readFile(path.join(serverDir, 'server.properties'), 'utf8'))?.[1]; if (value) level = value; }
  catch { /* the default world folder */ }
  // An unusual folder name can't be checked safely, so it counts as held.
  if (!/^[^\\/:*?"<>|\u0000-\u001f]{1,128}$/u.test(level) || level === '.' || level === '..') return true;
  let handle;
  try { handle = await open(path.join(serverDir, level, 'session.lock'), 'r+'); }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
  try { await handle.read(Buffer.alloc(1), 0, 1, 0); return false; }
  catch { return true; }
  finally { await handle.close().catch(() => undefined); }
}
/** Physical memory of this PC in MiB: the ceiling for any server's Java heap on it. */
export function systemMemoryMiB(): number { return Math.floor(totalmem() / 1048576); }
function assertMemoryFitsThisPC(memoryMiB: unknown): void {
  const total = systemMemoryMiB();
  if (typeof memoryMiB !== 'number' || !Number.isFinite(memoryMiB) || total <= 0 || memoryMiB <= total) return;
  const gb = total % 1024 === 0 ? String(total / 1024) : (total / 1024).toFixed(1);
  throw new Error(`This PC has ${gb} GB of memory. Choose ${gb} GB or less for this server.`);
}
interface ApplicationOptions {
  /** Fail-closed route ownership check, inside the ordinary launch operation lock. */
  beforeServerStart?: (server: { id: string; playerPort: number }) => Promise<void>;
  serverSetup?: ServerSetupClient;
  /** Trusted local embedding seam; never supplied by a peer or exposed as renderer command input. */
  resolveGroupLaunchProfile?: (serverDir: string, localProfile: Readonly<LaunchProfileInput>) => Promise<LaunchProfileInput>;
  /** Optional provider-retirement guard; called under the create operation lock. */
  chooseServerPort?: (id: string, occupied: number[]) => Promise<number>;
  /** Optimize: this PC's readings (tests fake a PC). */
  optimizeHardware?: (serverDir: string, javaMajor: number | null) => Promise<OptimizeHardware>;
  /** Optimize: the Java environment variables the server inherits (default: this process's). */
  javaOptionsEnv?: Record<string, string | undefined>;
  /** Optimize: measure the prepared benchmark copy another way (tests; the copy is still made and removed). */
  optimizeBenchmark?: (run: { dir: string; profile: LaunchProfile }) => Promise<BenchmarkReading>;
  modrinth?: ModrinthClient;
  /** GeyserMC download API client (a loopback fixture in tests). */
  geyser?: GeyserDownloads;
  /** Whether a UDP port is free for Geyser on this PC (tests fake it instead of binding real ports). */
  bedrockPortFree?: (port: number) => Promise<boolean>;
  confirmIncomingHandoff?: (source: string, snapshot: SnapshotManifest, offer: TransferOffer) => Promise<boolean>;
  /** playit vault/API seam for the group's one shared public address (a fake agent in tests). */
  groupAddress?: SharedAddressDeps;
  /**
   * How long a PC running the group's playit agent may go without confirming its hosting lease with the group's
   * host PC before it stops the agent and deletes the key. At most half the relay's stuck-host window, so the agent
   * is always gone before the owner is allowed to take the world over. Default two minutes.
   */
  groupLeaseGraceMs?: number;
  /** How often that PC confirms its lease while it runs the group's agent. Default 15 s (a quarter of a shorter grace). */
  groupLeaseCheckMs?: number;
  /** Host-side per-member rate limit for forwarded group console commands (default: 5 per 5 seconds). */
  groupConsoleRateLimit?: { max: number; windowMs: number };
  /** Base reconnect delay (ms) when a retained group host control session drops (default 500 ms). */
  groupHostReconnectMs?: number;
  /** Live host-stats sampling cadence; defaults are HOST_STATS_INTERVAL_MS / HOST_STATS_DEMAND_MS. Tests shorten them. */
  hostStatsTiming?: { intervalMs?: number; demandMs?: number };
  /**
   * Tests only: stand-in readings for this PC's whole-machine CPU (os.cpus() shape, logical core count) and memory, so
   * two apps in one process can be told apart. Never set in the desktop app.
   */
  hostMachine?: { cores?: number; cpus?: () => Array<{ times: Record<string, number> }>; memory?: () => { memoryUsedMiB: number | null; memoryTotalMiB: number | null } };
  /**
   * How often this PC checks for a group world it holds without hosting it (a failed Start, a crash, an edit whose
   * hand-back failed, a state left by an older version) and hands it back. Default 10 s; 0 turns the check off (tests
   * use that to stand in for an older app: a failed Start then also keeps the world, as 0.8.1 did).
   */
  groupDisbandCheckMs?: number;
  onMemberCopyRemoved?: (id: string) => Promise<void>;
  groupHandbackCheckMs?: number;
  /** How long Start or a change waits for another PC that holds the world without hosting it to hand it back. Default 45 s. */
  groupHandbackWaitMs?: number;
  /** TEST-ONLY pauses inside a server-files move: after the verified copy, and right after the library is switched. */
  serverMoveHooks?: { afterCopy?: () => Promise<void>; afterSwitch?: () => Promise<void> };
  /** TEST-ONLY tighter limits for unpacking a server .zip. */
  zipLimits?: Partial<ZipLimits>;
  /** Free space a server-files move must leave on the destination drive. Default 1 GiB. */
  serverMoveReserveBytes?: number;
  /** This app's version, so Free up space can tell finished update downloads from one still waiting to install. */
  appVersion?: string;
  /** Gets the file-safety checker ready ahead of a copy (tests count the calls). Default: start the Windows probe. */
  warmFileChecks?: () => void;
  /** Fired as soon as the Minecraft child process spawns, so public-address setup can run in parallel with world load. */
  onServerSpawned?: (info: { id: string; serverDir: string; playerPort: number }) => void;
}

/** A server .zip import in progress, for the import dialog's progress bar. */
export interface ZipImportProgress { phase: 'extracting' | 'checking' | 'java' | 'copying'; doneBytes: number; totalBytes: number; doneFiles: number; totalFiles: number }
/** A server-files move in progress, for the Files tab's progress bar. */
export interface ServerMoveProgress { serverId: string; phase: 'checking' | 'copying' | 'switching' | 'cleaning'; doneBytes: number; totalBytes: number; doneFiles: number; totalFiles: number }
export interface ServerMoveResult { serverId: string; serverDir: string; storeDir: string; chosenFolder: string | null; files: number; snapshots: number; bytes: number; oldFolderRemoved: boolean; oldStoreRemoved: boolean; leftover: string | null }
export interface ServerLocationView { folder: string; serverFolder: string; freeBytes: number | null; problem: string | null }
export interface SharedInstallLocationInfo { defaultFolder: string; defaultFreeBytes: number | null; last: ServerLocationView | null; worldBytes: number | null; requiredBytes: number | null; reserveBytes: number; groupName: string }
export interface ServerMoveInfo { serverId: string; serverName: string; serverDir: string; storeDir: string; chosenFolder: string | null; isDefault: boolean; defaultFolder: string; defaultFreeBytes: number | null; last: ServerLocationView | null; worldBytes: number | null; reserveBytes: number; blocker: string | null }
/** Where a shared world that is not on this PC yet is installed: a folder the user chose, or null for the default. */
export interface SharedInstallOptions { location?: string | null }

const DEFAULT_GROUP_LEASE_GRACE_MS = 2 * 60_000;
/** A player-count status ping is reused this long (the Performance tab refreshes about once a second). */
const PLAYER_SAMPLE_REUSE_MS = 2000;
const DEFAULT_GROUP_HANDBACK_CHECK_MS = 10_000;
const DEFAULT_GROUP_HANDBACK_WAIT_MS = 45_000;
/** The longest the background hand-back check waits between tries after failures or no-op results (shorter than the
 *  always-on PC's 3-minute idle grace, so a PC whose hand-back failed for a while still retries before it is released). */
const MAX_HANDBACK_BACKOFF_MS = 2 * 60_000;
/** A local ledger state, as the background hand-back check remembers it: any change (a claim, a Start) means look again. */
function handbackKey(local: { state: string; generation: number; snapshotId?: string | null; offer?: { target?: string } | null }): string {
  return `${local.state}:${local.generation}:${local.snapshotId ?? ''}:${local.offer?.target ?? ''}`;
}
/** The hosting lease behind the group's running playit agent on this PC (see armGroupLease). */
interface GroupLease {
  serverId: string; fingerprint: string; confirmedAt: number; probing: boolean;
  state: 'running' | 'lost' | 'revoked'; check?: NodeJS.Timeout; deadline?: NodeJS.Timeout; action: Promise<void>;
}

/** Revisions kept by cleanup: the current one plus this many ancestors. */
const CLEANUP_ANCESTORS = 2;

/**
 * A claim that already owns the world but could not finish its own server folder must say so plainly, and must give
 * the one next step that actually helps: finishing the install from the copy that is already on this PC.
 */
function installPendingMessage(error: unknown): string {
  const detail = String((error as Error)?.message ?? error).slice(0, 400);
  return `This PC owns the shared world and its verified copy is safe on disk, but the server folder could not be finished (${detail}). ` +
    'Nothing was lost and nothing needs to be downloaded again: start this world again, or reopen SeedHost, to finish installing it from the local copy.';
}

/** Run slow post-acknowledgement work after the transfer's ack frame has been handed to the socket. */
function afterAck<T>(work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    setImmediate(() => { work().then(resolve, reject); });
  });
}

export async function groupJavaLaunchArgs(serverDir: string, localArgs: string[] = []): Promise<string[]> {
  const launcher = localArgs.indexOf('-jar');
  if (localArgs.length && launcher < 0) throw new Error('Unsupported local Java launch plan; configure a supported JAR plan for this group');
  const prefix = localArgs.slice(0, Math.max(0, launcher));
  const heap = prefix.filter(arg => /^-Xm[sx]\d+[MG]$/i.test(arg));
  const custom = validateCustomJavaArgs(prefix.filter(arg => !heap.includes(arg)));
  const entries = await readdir(serverDir, { withFileTypes: true });
  if (entries.some(e => e.isFile() && /\.(?:sh|bat|cmd|ps1)$/i.test(e.name))) throw new Error('Group Start does not support a scripted server or launcher argument files; only unambiguous Vanilla/Fabric JAR plans are supported.');
  const candidates = entries.filter(e => e.isFile() && /^(?:server|minecraft_server[._][\w.+-]+|fabric-server-launch|paper-server|purpur-server)\.jar$/i.test(e.name));
  const allJars = entries.filter(e => e.isFile() && /\.jar$/i.test(e.name));
  const fabric = candidates.find(e => e.name === 'fabric-server-launch.jar');
  const jar = fabric && allJars.every(e => e.name === 'server.jar' || e.name === fabric.name) ? fabric.name : allJars.length === 1 && candidates.length === 1 ? candidates[0]!.name : undefined;
  if (!jar) throw new Error('Group Start requires an unambiguous Vanilla/Fabric/Paper/Purpur server JAR; unsupported layouts cannot use Group Start.');
  return [...heap, ...custom, '-jar', jar, 'nogui'];
}

const isStoppedState = (state: string | undefined) => state === undefined || state === 'offline' || state === 'failed';

const SNAPSHOT_OPTIONS = Object.freeze({ exclude: isEphemeralServerFile });

const OPTIMIZE_BACKUP = 'Before optimizing';
const UNDO_OPTIMIZE_BACKUP = 'Before undoing Optimize';
/** Names of the backups SeedHost pins by itself before a risky change (reset, Optimize, Undo, version switch). */
const AUTOMATIC_BACKUP_NAME = /^Before (resetting world|optimizing|undoing Optimize|switching to )/;
/** One line of Optimize's preview. `scope`: 'pc' settings belong to this PC only; 'world' ones travel with the world. */
export interface OptimizeChange { id: string; group: 'loader' | 'memory' | 'java' | 'game' | 'paper' | 'mods'; scope: 'pc' | 'world'; title: string; notice: string | null; caution: string | null; hint: string }
interface OptimizePlanInternal {
  hardware: OptimizeHardware; collector: JavaCollector | null; loader: string | null; gameVersion: string | null; switching: boolean;
  properties: PropertyChange[]; propertiesText: string; memory: MemoryPlan | null; newArgs: string[]; paper: PaperChange[];
  mods: { add: PlannedMod[]; skipped: Array<{ title: string; reason: string }>; present: string[] };
  fabricOffer: { mods: string[] } | null; changes: OptimizeChange[]; signature: string; previousTarget: unknown;
}
/** Write a file through a temporary file and a rename, so a crash never leaves it half written. */
async function atomicReplace(file: string, text: string): Promise<void> {
  const temporary = `${file}.seedhost-${randomUUID()}.tmp`;
  try { await writeFile(temporary, text, 'utf8'); await rename(temporary, file); }
  finally { await rm(temporary, { force: true }).catch(() => undefined); }
}

/**
 * Stable error code for a group Stop that really did stop and save the world here but could not hand it to the
 * always-on PC. The error is retryable by pressing Stop again (the no-process path republishes); the UI keys on
 * this code instead of parsing the message.
 */
export const GROUP_PUBLISH_PENDING = 'GROUP_PUBLISH_PENDING';

/** The relay operation for the newest transfer protocol both sides speak (a 1.0.5 relay knows only claim/claim-v3). */
function transferOp<T extends 'claim' | 'fetch'>(op: T, version: 2 | 3 | 4): T | `${T}-v3` | `${T}-v4` {
  return version === 4 ? `${op}-v4` : version === 3 ? `${op}-v3` : op;
}

export type AppPushEvent =
  | { type: 'log'; serverId: string; line: string }
  | { type: 'log-clear'; serverId: string }
  | { type: 'players'; serverId: string; online: Array<{ name: string; id?: string }> }
  | { type: 'state'; serverId: string | null; serverState: string; busy: string | null }
  | { type: 'crash'; serverId: string; diagnosis: CrashDiagnosis }
  /** An automatic (scheduled) backup failed; Run now reports its own error instead. */
  | { type: 'backup-failed'; serverId: string; message: string };

/** Fixed-capacity O(1) circular ring buffer with cached snapshot array. */
class LogRingBuffer {
  private readonly buffer: string[];
  private head = 0;
  private count = 0;
  private cached: string[] | null = null;
  constructor(private readonly capacity = 1000) {
    this.buffer = new Array<string>(capacity);
  }
  push(line: string): void {
    const idx = (this.head + this.count) % this.capacity;
    this.buffer[idx] = line;
    if (this.count < this.capacity) this.count++;
    else this.head = (this.head + 1) % this.capacity;
    this.cached = null;
  }
  toArray(): string[] {
    if (!this.cached) {
      const out = new Array<string>(this.count);
      for (let i = 0; i < this.count; i++) out[i] = this.buffer[(this.head + i) % this.capacity]!;
      this.cached = out;
    }
    return this.cached.slice();
  }
}

/** Only installation strictly before any authority write may produce a definitive decline. */
class IncomingPreAcceptanceDecline extends Error {}

export interface InstalledModDetails {
  kind: ModKind; name: string; size: number; projectId: string | null; slug: string | null; title: string | null;
  description: string | null; iconUrl: string | null; downloads: number | null; versionNumber: string | null;
  origin: 'modrinth' | 'identified' | 'manual'; update: { versionNumber: string } | null;
}

export class SeedHostApplication {
  private opened = false;
  private saved: SavedState = { version: 2, settings: defaultSettings(), servers: [], activeServerId: null, peers: [], pendingGroups: [], activation: null };
  private groupHostSession?: RelayHostSession;
  /** Retained host-session reconnect context & shared group console state while hosting. */
  private hostSessionRevision?: { generation: number; snapshotId: string; lineage: string; reservation: string; serverId: string; relayFingerprint: string };
  private hostSessionReconnectTimer?: NodeJS.Timeout;
  private hostSessionReconnectAttempt = 0;
  private lastPublishedEndpoint: { address: string; verifiedAt: number } | null = null;
  private hostConsoleWantedUntil = 0;
  private hostConsoleReady = false;
  private hostConsoleServerId?: string;
  private hostConsoleQueue: string[] = [];
  private hostConsoleFlushTimer?: NodeJS.Timeout;
  private hostConsoleMembersCache?: { fingerprint: string; fetchedAt: number; members: Map<string, string> };
  private readonly hostConsoleCommandTimes = new Map<string, number[]>();
  /** Per relay: pace consecutive shared-console reads cleanly inside the relay ask interval. */
  private readonly liveConsoleNextAsk = new Map<string, number>();
  /** Live stats are sampled only while a group member is viewing them (the relay forwards their requests). */
  private hostStatsWantedUntil = 0;
  private hostStatsTimer?: NodeJS.Timeout;
  private hostStatsRunning = false;
  private hostStatsCount = 0;
  private hostStatsFailureLogged = false;
  private machineCpuReader?: MachineCpu;
  /** The -Xmx the running server was launched with (the scale for its memory). */
  private launchHeap?: { process: ServerProcess; maxMiB: number | null };
  /** Quiet TPS/MSPT questions to the running server while someone watches its performance; answers stay out of the Console. */
  private tickProbe: { process?: ServerProcess; commands: string[]; ready: boolean; sentAt: number; hideUntil: number; sent: number } = { commands: [], ready: false, sentAt: 0, hideUntil: 0, sent: 0 };
  /** Per relay: when this PC may next ask for live stats (the relay refuses a viewer asking faster than HOST_STATS_MIN_ASK_MS). */
  private readonly liveStatsNextAsk = new Map<string, number>();
  /** Groups whose own always-on PC refused this PC after a verified handshake: the owner closed the group, or removed
   *  this PC. Learned from the group itself, never guessed from a network failure. Kept for this session only. */
  private readonly closedGroups = new Set<string>();
  /**
   * Groups whose own pinned always-on PC refused this PC after the verified handshake (closed by the owner, or this PC
   * removed). Saved, so the group stays "Closed" and removable after a restart and after that PC goes offline for good,
   * which is normal once a group is disbanded. A later admitted answer from it clears the entry.
   */
  private readonly confirmedClosed = new Set<string>();
  private confirmedClosedWrite: Promise<void> = Promise.resolve();
  /** Closed groups whose always-on PC now answers as another group this PC is in: they can never answer again. */
  private readonly replacedGroups = new Set<string>();
  private groupCheckInFlight?: Promise<HostingGroupCheck[]>;
  private hostingOverviewInFlight?: Promise<Array<{ serverId: string; hosting: boolean | null; holder: string | null; holderName: string | null; holderIsThisPc: boolean; error: string | null }>>;
  private groupHostReservation?: AdmissionJournal;
  /** The latest custody each group reported to this PC (group fingerprint → state, holder, revision). Memory only. */
  private readonly groupCustody = new Map<string, { state: string; owner: string; snapshotId: string }>();
  /** Set by a claim of the very revision this PC's folder already holds, so the claim reuses that folder. */
  private claimReuse?: { serverId: string; snapshotId: string };
  /** This PC's standby tunnels to the group address on the always-on PC, while it hosts a group world. */
  private groupGameTunnel?: { close: () => Promise<void> };
  private groupTunnelEpoch = 0;
  private groupTunnelState: { state: 'off' | 'connecting' | 'ready' | 'error'; detail: string } = { state: 'off', detail: 'This PC is not hosting a group world' };
  /** What each group last said about "keep this group online" (group fingerprint → view; null = unknown/older group). */
  private readonly groupKeepOnline = new Map<string, AlwaysOnView | null>();
  private readonly groupKeepOnlineAt = new Map<string, number>();
  private gatewayTunnel?: { close: () => Promise<void> };
  private gatewayEpoch = 0;
  private gatewayState: {state: 'off' | 'connecting' | 'ready' | 'error'; detail: string} = { state: 'off', detail: 'No local host tunnel is active' };
  private readonly serverLogRings = new Map<string, LogRingBuffer>();
  private readonly eventListeners = new Set<(event: AppPushEvent) => void>();
  private modVerificationCache: ModVerificationCache = new Map();
  private playerSamples = new Map<string, { identity: string; at: number; pending: Promise<MinecraftStatusResult> }>();
  private busy: string | null = null;
  private operationToken?: symbol;
  /** Server-folder installs in flight, keyed by server id, so a retry joins the copy already running. */
  private readonly installs = new Map<string, Promise<void>>();
  /** The server-files move in progress, if any (read by getState for the Files tab). */
  private serverMove: ServerMoveProgress | null = null;
  /** The server .zip import in progress, if any (read by getState for the import dialog). */
  private zipImport: ZipImportProgress | null = null;
  private zipImportEmittedAt = 0;
  private serverMoveEmittedAt = 0;
  private legacyOnboardingScope: { id: string; ledgerKey: string } | null = null;
  private process?: ServerProcess;
  private controlledProcess?: ServerProcess;
  /** The UDP port Geyser was started with, for the process that is running now. */
  private bedrockLaunch?: { process: ServerProcess; serverId: string; port: number };
  private failedStop?: { serverId: string; attemptId: string; process: ServerProcess };
  /** A group world a refused Quit stopped but couldn't hand to the always-on PC; the next Quit retries the hand-off. */
  private unpublishedOnQuit?: string;
  private unexpectedExit?: OwnershipLedger;
  private listener?: { host: string; port: number; close: () => Promise<void> };
  private readonly rotations = new Map<string,number>();
  private readonly greeted = new Set<string>();
  private emptySince: number|null = null;
  private nextIdleProbe = 0;
  private greetingWrite = Promise.resolve();
  private saveGreetings() {
    this.greetingWrite = this.greetingWrite.catch(()=>{}).then(()=>atomicReplace(path.join(this.root,'welcome-history.json'),JSON.stringify([...this.greeted].slice(-10000))));
    return this.greetingWrite;
  }
  private async knownPlayers(id:string):Promise<number|null> {
    const p=this.process, server=this.activeServer();
    if (!server || server.id!==id || !p?.pid || p.state!=='running') return null;
    const sample=await this.samplePlayers(id,await readServerPort(server.serverDir),p.pid).catch(()=>null);
    if (p!==this.process || !sample || sample.error || sample.max===null || sample.online===null) return null;
    return Math.max(sample.online,this.livePlayersByServer.get(id)?.size??0);
  }
  private schedules: ServerSchedule[] = [];
  private scheduleError: string | null = null;
  private scheduleRevision: string | null = null;
  private scheduleTimer?: ReturnType<typeof setInterval>;
  private scheduleTick?: Promise<void>;
  private readonly countdownControllers = new Map<string, AbortController>();
  private readonly admissionQueue = new AdmissionWriteQueue();
  private cancelCountdown(serverId?: string): void {
    if (serverId !== undefined) {
      const controller = this.countdownControllers.get(serverId);
      if (controller) {
        this.countdownControllers.delete(serverId);
        controller.abort();
      }
      return;
    }
    for (const [id, controller] of [...this.countdownControllers.entries()]) {
      this.countdownControllers.delete(id);
      controller.abort();
    }
  }
  private readonly metrics = new ServerMetrics();
  private hostingPrefs: HostingPrefsFile = defaultHostingPrefs();
  private readonly tickHealth = new TickHealthTracker();
  private readonly livePlayersByServer = new Map<string, Map<string, { name: string; id?: string }>>();
  private readonly recentUuidByServer = new Map<string, Map<string, string>>();
  private readonly overviewCache = new Map<string, { at: number; worldBytes: number | null; loaderVersion: string | null }>();
  private readonly crashRestartTimes = new Map<string, number[]>();
  private readonly crashRestartPaused = new Set<string>();
  private readonly lastCrashByServer = new Map<string, CrashDiagnosis & { at: number; filename: string | null }>();
  private crashRestartTimer?: ReturnType<typeof setTimeout>;
  private crashRestartPending: { serverId: string; at: number; attempt: number } | null = null;

  private readonly groupLeaseGraceMs: number;
  private readonly groupLeaseCheckMs: number;
  private readonly groupHandbackCheckMs: number;
  private readonly groupHandbackWaitMs: number;
  private handbackTimer?: ReturnType<typeof setInterval>;
  private handbackRun?: Promise<void>;
  private closing = false;
  /** Last reason a background hand-back could not finish, per server, so the log says it once instead of every check. */
  private readonly handbackNotes = new Map<string, string>();
  /** Per server: the local ledger state the always-on PC last confirmed has nothing to hand back (the group moved on). */
  private readonly handbackSettled = new Map<string, string>();
  /** Per server: consecutive checks that couldn't hand back, and when to look again. Any user action clears it. */
  private readonly handbackBackoff = new Map<string, { failures: number; until: number }>();

  constructor(readonly root: string, readonly identity: PeerIdentity, private readonly options: ApplicationOptions = {}) {
    const grace = options.groupLeaseGraceMs ?? DEFAULT_GROUP_LEASE_GRACE_MS;
    if (!Number.isSafeInteger(grace) || grace < 1 || grace > STUCK_HOST_TIMEOUT_MS / 2) throw new Error('The group lease grace period must be a whole number of milliseconds, at most half the relay’s stuck-host window');
    const check = options.groupLeaseCheckMs ?? Math.min(15_000, Math.max(1, Math.floor(grace / 4)));
    if (!Number.isSafeInteger(check) || check < 1 || check > grace) throw new Error('The group lease check interval must be between 1 ms and the grace period');
    this.groupLeaseGraceMs = grace;
    this.groupLeaseCheckMs = check;
    const handbackCheck = options.groupHandbackCheckMs ?? DEFAULT_GROUP_HANDBACK_CHECK_MS;
    const handbackWait = options.groupHandbackWaitMs ?? DEFAULT_GROUP_HANDBACK_WAIT_MS;
    if (!Number.isSafeInteger(handbackCheck) || handbackCheck < 0 || handbackCheck > 10 * 60_000) throw new Error('The group hand-back check interval must be between 0 (off) and ten minutes');
    if (!Number.isSafeInteger(handbackWait) || handbackWait < 0 || handbackWait > 10 * 60_000) throw new Error('The group hand-back wait must be between 0 and ten minutes');
    this.groupHandbackCheckMs = handbackCheck;
    this.groupHandbackWaitMs = handbackWait;
  }

  // ---------------------------------------------------------------- state and locking

  async open(): Promise<void> {
    this.closing = false;
    warmWindowsProbe();
    await mkdir(this.root, { recursive: true });
    let text: string | undefined;
    let legacyState = false;
    try { text = await readFile(path.join(this.root, 'state.json'), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (text !== undefined) {
      let value: unknown;
      try { value = JSON.parse(text); } catch { throw new Error('Invalid saved application state: state.json is not valid JSON. The file was left unchanged.'); }
      this.saved = parseSavedState(value);
      legacyState = (value as { version: number }).version === 1;
    }
    try { this.hostingPrefs = await readHostingPrefs(this.root); }
    catch (error) { this.hostingPrefs = defaultHostingPrefs(); this.log('Hosting preferences unreadable; defaults loaded: ' + String((error as Error).message).slice(0, 200)); }
    // A server-files move the app did not finish (it quit or crashed) is finished or undone before anything else.
    try { await this.recoverServerMove(); }
    catch (error) { this.log('An interrupted move of a server’s files could not be tidied up yet; it is retried next time. ' + String((error as Error).message).slice(0, 300)); }
    // Recovery must never abort startup: reconciling is idempotent and the journal is durable, so a ledger that
    // cannot be read right now keeps the journal for a later attempt instead of taking the whole app down.
    // Nothing about ownership is assumed either way.
    if (this.saved.activation) {
      try { await this.reconcileActivation(); }
      catch (error) { this.log('An interrupted claim could not be reconciled yet; the journal is kept for a later attempt. ' + String(error)); }
    }
    try { await this.sweepGroupAddresses(); }
    catch { this.log('A leftover copy of a hosting group’s playit key could not be deleted yet; it is never used and is retried at the next start.'); }
    this.legacyOnboardingScope = null;
    try {
      const active = this.activeServer();
      const scope = await initializeOnboardingScope(this.root, this.saved.activeServerId, legacyState && active ? this.onboardingLedgerKey(active) : undefined);
      if (scope?.serverId && scope.ledgerKey) this.legacyOnboardingScope = { id: scope.serverId, ledgerKey: scope.ledgerKey };
    }
    catch { this.log('Saved setup progress is unreadable; existing server controls remain available. Original metadata was left unchanged.'); }
    let reconciledSnapshot = false;
    const activeId = this.activeServer()?.id ?? null;
    for (const entry of this.saved.servers) {
      const ledger = new OwnershipLedger(entry.ledgerFile, this.identity.fingerprint);
      // A damaged ledger must never abort startup either: stay readable, keep every journal, and assume nothing.
      const ownership = await ledger.statusOrNull().catch(error => {
        if (entry.id === activeId) this.log('Ownership record is unreadable; this server stays fenced and nothing is assumed. ' + String(error));
        return undefined;
      });
      if (ownership === undefined) {
        // A pre-journal interrupted claim (state written by an older build) or an externally missing record:
        // keep state readable and leave the ordinary claim retry as the recovery path. Ownership is never assumed.
        if (entry.id === activeId) this.log('A server entry has no ownership record yet. State stays readable; an ordinary claim retry completes it, and nothing is assumed about ownership.');
      } else if (ownership.state === 'hosting') {
        await ledger.markUncertain();
        this.log('Previous hosting session is uncertain. Confirm that its process stopped before recovery.', entry.id);
      } else if (ownership.state === 'owned' && ownership.owner === this.identity.fingerprint && ownership.snapshotId && ownership.snapshotId !== entry.snapshotId) {
        // Crash between SQLite ledger update and state.json persist: reconcile ONLY when the saved snapshotId is a
        // verified ancestor of the ledger's newer snapshot (never silently mask corrupted/unrelated metadata).
        let isAncestor = false;
        if (entry.snapshotId) {
          let cursor: string | null = ownership.snapshotId;
          for (let depth = 0; cursor && depth < 16; depth++) {
            const manifest: SnapshotManifest | null = await loadManifest(entry.storeDir, cursor).catch(() => null);
            if (!manifest) break;
            if (manifest.parentId === entry.snapshotId) { isAncestor = true; break; }
            cursor = manifest.parentId;
          }
        }
        if (isAncestor) {
          entry.snapshotId = ownership.snapshotId;
          reconciledSnapshot = true;
          this.log(`Reconciled saved backup pointer for ${entry.name} from its ownership record.`, entry.id);
        }
      }
    }
    if (reconciledSnapshot) {
      await this.persist().catch(error => this.log('Reconciled snapshot pointer could not be persisted yet: ' + String((error as Error).message).slice(0, 200)));
    }
    try { const snapshot = await readScheduleSnapshot(this.root); this.schedules = snapshot.jobs; this.scheduleRevision = snapshot.revision; this.scheduleError = null; }
    catch (error) { this.scheduleError = 'Scheduler disabled: ' + String((error as Error).message).slice(0, 240); this.log(this.scheduleError); }
    this.startScheduleTimer();
    try { for (const k of JSON.parse(await readFile(path.join(this.root,'welcome-history.json'),'utf8'))) if(typeof k==='string')this.greeted.add(k); } catch { /* first run */ }
    await this.loadDisbands();
    await this.loadConfirmedClosed();
    this.opened = true;
    // A claim acknowledges ownership as soon as the verified replica is published; the (potentially very slow)
    // server-folder copy happens after that acknowledgement. If this app died or the copy failed, finish it now from
    // the local store — the world is never downloaded again, and it already has an owner.
    const unfinished = this.saved.servers.find(entry => entry.installPending);
    if (unfinished) {
      this.log('A shared world was downloaded but its server folder is not finished. Finishing the install from the local copy; it will not be downloaded again.', unfinished.id);
      void this.ensureInstalled(unfinished).catch(error => this.log(
        'The interrupted install could not be finished right now; start the world to retry it. ' + String((error as Error).message).slice(0, 400), unfinished.id));
    }
    this.startGroupChecks();
  }

  private startScheduleTimer(): void {
    if (!this.scheduleTimer && !this.scheduleError) {
      this.scheduleTimer = setInterval(() => { void this.tickServerSchedules().catch(error => this.log('Scheduler: ' + String((error as Error).message))); }, 1000);
      this.scheduleTimer.unref();
    }
  }

  /**
   * A group world this PC holds without hosting it (a Start that failed, a crash, a change whose hand-back didn't
   * finish, or a state an older version left behind) goes back to the group now, and is re-checked while the app runs.
   */
  private startGroupChecks(): void {
    const disbandInterval = this.options.groupDisbandCheckMs ?? (this.groupHandbackCheckMs ? 30000 : 0);
    if (disbandInterval > 0 && !this.disbandTimer) {
      this.disbandTimer = setInterval(() => this.pollDisbands(), disbandInterval);
      this.disbandTimer.unref();
      setTimeout(() => this.pollDisbands(), 100).unref();
    }
    if (this.groupHandbackCheckMs > 0 && !this.handbackTimer) {
      this.handbackTimer = setInterval(() => { void this.reconcileGroupHandbacks(); }, this.groupHandbackCheckMs);
      this.handbackTimer.unref();
      setTimeout(() => { void this.reconcileGroupHandbacks(); }, 0).unref();
    }
  }

  /** Quit was refused: the app keeps running, so everything close() paused must run again. */
  private resumeAfterRefusedClose(): void {
    if (!this.opened) return;
    this.closing = false;
    this.startScheduleTimer();
    this.startGroupChecks();
  }

  async getState() {
    const id = this.saved.activeServerId ?? 'app';
    let server = null;
    const active = this.activeServer();
    if (active) {
      // A damaged or not-yet-initialized ownership record must never block the whole state read: report it as
      // unknown, which every guarded action already treats as "no local authority on this PC".
      let ownershipError: string | null = null;
      const ownership = await this.ledger().statusOrNull().catch(error => {
        ownershipError = 'Ownership record is unreadable; hosting and transfers stay blocked until it is repaired. ' + String((error as Error).message).slice(0, 240);
        return undefined;
      })
        ?? { version: 1 as const, owner: '', generation: 0, snapshotId: '', state: 'unknown' as const };
      const serverDir = active.serverDir;
      // Optional catalogue state must never block lifecycle/ownership state or graceful shutdown.
      let mods: { server: Awaited<ReturnType<typeof indexedMods>>; client: Awaited<ReturnType<typeof indexedMods>> } = { server: [], client: [] };
      let target: Awaited<ReturnType<typeof modTarget>> = { loader: null, gameVersion: null, detected: true };
      let modsError: string | null = null;
      let modInstallError: string | null = null;
      try { await assertModInstallComplete(serverDir); }
      catch (error) { modInstallError = String((error as Error).message); }
      try {
        if (modInstallError) throw new Error(modInstallError);
        const index = await readModIndex(serverDir);
        target = await modTarget(serverDir, index);
        // Empty directories are not represented in snapshots. Restore only when owned.
        if (ownership.state === 'owned' && ownership.owner === this.identity.fingerprint && !this.process?.pid && !this.busy) await ordinaryDirectory(modsDirectory(serverDir, 'server', target.loader), true);
        mods = { server: await indexedMods(serverDir, 'server', index, this.modVerificationCache, target.loader), client: await indexedMods(serverDir, 'client', index, this.modVerificationCache, target.loader) };
      } catch (error) {
        modsError = `Mod information unavailable; repair the managed mod index/folders before changing mods. ${String((error as Error).message).slice(0, 240)}`;
      }
      server = { ...active, profile: { ...active.profile, args: [...active.profile.args] },
        state: this.process?.state ?? 'offline', ownership, ownershipError, ownerName: this.nameOf(ownership.owner), mods, modsError, modInstallError, modTarget: target,
        processAlive: this.process?.pid !== undefined, stopRecovery: this.stopRecovery(active.id),
        playerPort: await readServerPort(serverDir),
        icon: await readServerIconDataUrl(serverDir),
        hostingPrefs: this.serverHostingPrefs(active.id),
        tickHealth: this.tickHealth.snapshot(this.process?.state === 'running'),
        crashAutoRestart: this.crashAutoRestartState(active.id),
        lastCrash: this.lastCrashByServer.get(active.id) ?? null,
        ...(active.group ? { sharedGroupAddress: this.usesSharedGroupAddress(active), groupCopy: this.groupCopy(active) } : {}),
        location: this.locationView(active),
        bedrock: await this.bedrockView(active, target.loader),
        modSafety: await this.modSafetyView(active, target.loader),
        optimized: await this.optimizeStatusView(active, target) };
    }
    const relay = this.relayReadback();
    const gateway = await readGameGateway(this.root);
    if (gateway.error && this.gatewayTunnel) await this.closeGameGateway();
    return {
      version: '0.5.0',
      groupDisbands: structuredClone(this.disbands),
      deviceId: this.identity.fingerprint,
      settings: { ...this.saved.settings },
      appPrefs: { startMinimizedToTray: this.hostingPrefs.startMinimizedToTray },
      system: { totalMemoryMiB: systemMemoryMiB() },
      server,
      servers: await Promise.all(this.saved.servers.map(async (entry) => {
        let ownerName: string | null = null;
        let state: string = 'unknown';
        try {
          const ownership = entry.id === active?.id && server ? server.ownership : await new OwnershipLedger(entry.ledgerFile, this.identity.fingerprint).status();
          ownerName = this.nameOf(ownership.owner);
          state = entry.id === active?.id ? this.process?.state ?? 'offline' : 'offline';
        } catch { /* An unreadable ledger is unknown, not proof of local ownership. */ }
        return { id: entry.id, name: entry.name, active: entry.id === this.saved.activeServerId, state, ownerName, configured: Boolean(entry.profile.executable && entry.profile.args.length), playerPort: await readServerPort(entry.serverDir),
          icon: entry.id === active?.id && server ? server.icon : await readServerIconDataUrl(entry.serverDir),
          autoStart: this.serverHostingPrefs(entry.id).autoStart,
          ...(entry.installPending === true ? { installPending: true } : {}),
          group: entry.group ? { fingerprint: entry.group.fingerprint, parkOnStop: entry.group.parkOnStop } : null,
          ...(entry.group ? { sharedGroupAddress: this.usesSharedGroupAddress(entry) } : {}) };
      })),
      relay,
      /** Groups joined without a local world yet; claimPendingGroup turns one into a new library server. */
      pendingGroups: this.saved.pendingGroups.map((entry) => ({ ...this.groupReadback(entry, entry.relayName), since: entry.since })),
      peers: this.saved.peers.map((peer) => ({ ...peer })),
      logs: this.serverLogs(id),
      peerEndpoint: this.listener ? { host: this.listener.host, port: this.listener.port } : null,
      busy: this.busy,
      serverMove: this.serverMove ? { ...this.serverMove } : null,
      zipImport: this.zipImport ? { ...this.zipImport } : null,
      onboarding: await readOnboarding(this.root, Boolean(active), this.onboardingServerScope(active)),
      newServerOnboarding: await readOnboarding(this.root, false, null),
      gateway: { ...gateway, ...this.gatewayState, ...(gateway.error ? {state: 'error', detail: gateway.error} : {}) },
      lanAddresses: privateLanAddresses(),
      // A friendly default name for this PC in pairings ("DESKTOP-AB12CD3", "Alexs-Laptop").
      /** The owner's group-address setup for the selected world while it runs: the step it is on, else null. */
      groupAddressSetup: this.groupAddressSetupView(active),
      deviceName: (hostname().replace(/\.local$/i, '').replace(/[^\w .'-]/g, '').trim() || 'This PC').slice(0, 60),
    };
  }

  /**
   * Finish the recovery of a claim whose new server entry was published before its ownership authority was
   * initialized (the journalled append in `materializeGroupIncoming` / the fresh direct receive). Durable
   * evidence decides the outcome, never a guess: a missing/empty ownership database means no acceptance ever
   * committed, so the append is rolled back exactly like the in-process pre-authority rollback; a recorded
   * acceptance means the claim is durable and only the journal needs clearing.
   */
  private async reconcileActivation(): Promise<void> {
    const activation = this.saved.activation ?? null;
    if (!activation) return;
    const entry = this.saved.servers.find((server) => server.id === activation.serverId) ?? null;
    const row = entry ? await new OwnershipLedger(entry.ledgerFile, this.identity.fingerprint).statusOrNull() : undefined;
    if (entry && row === undefined) {
      this.saved.servers = this.saved.servers.filter((server) => server !== entry);
      if (this.saved.activeServerId === entry.id) {
        // Restore the world the user actually had selected, not merely the first library entry: a crash-recovery
        // rollback must never silently switch which world the library treats as active.
        const previous = activation.previousActiveServerId;
        this.saved.activeServerId = previous && this.saved.servers.some((server) => server.id === previous) ? previous : this.saved.servers[0]?.id ?? null;
      }
      // Defensive only: the normal path removed this group before persisting, so a duplicate can only come from
      // a hand-edited or partially written state file. Never list the same pending group twice.
      if (activation.pending && !this.saved.pendingGroups.some((group) => group.fingerprint === activation.pending!.fingerprint)) {
        this.saved.pendingGroups = [...this.saved.pendingGroups, activation.pending];
      }
      this.saved.activation = null;
      await this.persist();
      this.log('An interrupted claim was rolled back: no ownership was accepted and the shared world was not downloaded. The copied files were kept on disk, and the pending group can be downloaded again.');
      return;
    }
    // The acceptance is durably recorded (or the entry vanished): the journal is spent either way.
    this.saved.activation = null;
    await this.persist();
  }

  private assertStopped(): void {
    if (this.process?.pid || this.process?.state === 'starting' || this.process?.state === 'stopping') {
      throw new Error('Stop the server before this operation');
    }
  }

  async saveOnboarding(input: unknown, alwaysOn?: SetupConfiguration['alwaysOn'], serverId?: string | null): Promise<void> {
    await this.operation('saveOnboarding', async () => {
      const progress = validateOnboarding(input);
      if (serverId !== undefined && serverId !== null) {
        if (!isServerId(serverId)) throw new Error('Invalid server id');
        if (!this.saved.servers.some(entry => entry.id === serverId)) throw new Error('That server is no longer in the library. Refresh and try again.');
        if (this.saved.activeServerId !== serverId) throw new Error('The selected server changed. Refresh before continuing.');
      }
      const active = serverId === null ? null : this.activeServer();
      if (progress.completed && (!active || !active.profile.executable || !active.profile.args.length)) throw new Error('Configure a server and its launch profile before completing setup');
      if (progress.completed) {
        await assertModInstallComplete(active!.serverDir);
        const checks = onboardingChecks(progress, { server: active!, relay: active!.group, gateway: await readGameGateway(this.root), alwaysOn });
        if (checks.ready !== 'complete') throw new Error('Resolve Friends and Always-on PC, or explicitly skip those optional steps before completing setup');
      }
      await saveOnboarding(this.root, progress, this.onboardingServerScope(active));
    });
  }

  private onboardingLedgerKey(server: SavedServer): string {
    return createHash('sha256').update(server.ledgerFile).digest('hex');
  }

  /** Pre-library v1 parsing assigns a fresh in-memory id on each open. Keep only its optional guide stable;
   * never change library ids or persist authoritative state just to migrate progress. */
  private onboardingServerScope(server: SavedServer | null): string | null {
    if (!server) return null;
    const legacy = this.legacyOnboardingScope;
    if (legacy && this.onboardingLedgerKey(server) === legacy.ledgerKey &&
        !this.saved.servers.some(entry => entry.id === legacy.id && this.onboardingLedgerKey(entry) !== legacy.ledgerKey) &&
        this.saved.servers.filter(entry => this.onboardingLedgerKey(entry) === legacy.ledgerKey).length === 1) return legacy.id;
    return server.id;
  }

  private ledger(): OwnershipLedger {
    return new OwnershipLedger(this.requireActive().ledgerFile, this.identity.fingerprint);
  }

  /** The server the app currently shows and acts on. */
  private activeServer(): SavedServer | null {
    if (this.saved.activeServerId === null) return null;
    return this.saved.servers.find((entry) => entry.id === this.saved.activeServerId) ?? null;
  }

  private requireActive(): SavedServer {
    const server = this.activeServer();
    if (!server) throw new Error('No server imported');
    return server;
  }

  /**
   * Refuse a mutation that would grow `state.json` past the bounds `open()` enforces. Runs before any copy,
   * download or remote enrollment, so a refusal costs nothing and the profile always stays reopenable.
   */
  private assertCapacity(addingServers = 0, addingPendingGroups = 0): void {
    if (this.saved.servers.length + addingServers > MAX_LIBRARY_SERVERS) {
      throw new Error(`This PC’s library is full (${MAX_LIBRARY_SERVERS} servers). Delete a world you no longer need, then try again. Nothing was copied or changed.`);
    }
    if (this.saved.pendingGroups.length + addingPendingGroups > MAX_PENDING_GROUPS) {
      throw new Error(`This PC already belongs to the maximum of ${MAX_PENDING_GROUPS} hosting groups. Leave a group you no longer use, then try again. Nothing was downloaded or changed.`);
    }
  }

  private addServer(entry: SavedServer): void {
    // Defensive: every caller also checks capacity before doing expensive work.
    if (this.saved.servers.length >= MAX_LIBRARY_SERVERS) throw new Error(`This PC’s library is full (${MAX_LIBRARY_SERVERS} servers).`);
    const first = this.saved.servers.length === 0;
    this.saved.servers.push(entry);
    this.saved.activeServerId = entry.id;
    if (first) this.adoptPendingGroup(entry);
  }

  /**
   * A group joined (or chosen) while this PC still had no world belongs to the first world added afterwards —
   * ONLY for the explicit legacy single-world continuity (`adoptable`). Modern enrollment (account invitations and
   * joinHostingGroup) stays pending until an explicit download, so an unrelated local world can never be handed
   * to someone else's group implicitly. A world that already existed when the group was joined is never attached.
   */
  private adoptPendingGroup(entry: SavedServer): void {
    if (entry.group || this.saved.pendingGroups.length !== 1) return;
    const pending = this.saved.pendingGroups[0]!;
    if (!pending.adoptable) {
      this.log('A joined hosting group stays pending: it is not attached to ' + entry.name + ' automatically. Download the shared world as a new server when you want a copy here.');
      return;
    }
    entry.group = { fingerprint: pending.fingerprint, parkOnStop: pending.parkOnStop };
    this.saved.pendingGroups = [];
    this.log('The joined hosting group now belongs to ' + entry.name + '. Nothing was downloaded or started.');
  }

  /** Swap the active entry in place; `null` removes it, which is how a rolled-back activation is undone. */
  private replaceActive(entry: SavedServer | null): void {
    const index = this.saved.servers.findIndex((candidate) => candidate.id === this.saved.activeServerId);
    if (entry === null) {
      if (index >= 0) this.saved.servers.splice(index, 1);
      this.saved.activeServerId = this.saved.servers[0]?.id ?? null;
      return;
    }
    if (index >= 0) this.saved.servers[index] = entry; else this.saved.servers.push(entry);
    this.saved.activeServerId = entry.id;
  }

  /** Every revision any server sharing `storeDir` (or all servers if omitted) still needs. */
  private async retainedRevisions(storeDir?: string): Promise<string[]> {
    const keep: string[] = [];
    for (const entry of this.saved.servers) {
      if (storeDir !== undefined && !samePath(entry.storeDir, storeDir)) continue;
      keep.push(entry.snapshotId);
      try {
        const state = await new OwnershipLedger(entry.ledgerFile, this.identity.fingerprint).status();
        keep.push(state.snapshotId);
        if (state.offer) keep.push(state.offer.snapshotId);
      } catch { /* an unreadable ledger keeps its recorded revision, nothing more is assumed */ }
      if (storeDir !== undefined) {
        const prefs = this.serverHostingPrefs(entry.id);
        for (const snapId of prefs.pinnedSnapshots) {
          if (await stat(path.join(entry.storeDir, 'snapshots', `${snapId}.json`)).then(s => s.isFile()).catch(() => false)) keep.push(snapId);
        }
      }
    }
    return [...new Set(keep)];
  }

  private serverHostingPrefs(serverId: string): ServerHostingPrefs {
    const existing = this.hostingPrefs.servers[serverId];
    if (!existing) return defaultServerHostingPrefs();
    return { ...existing, pinnedSnapshots: [...existing.pinnedSnapshots], manualSnapshots: [...existing.manualSnapshots], releasedSnapshots: [...existing.releasedSnapshots] };
  }

  /**
   * A world that becomes part of a hosting group must not keep launch automation: starting or restarting it
   * unattended would take hosting away from the rest of the group. Clear the stored flags and say so once.
   */
  private async clearGroupLaunchAutomation(serverId: string): Promise<void> {
    const prefs = this.hostingPrefs.servers[serverId];
    if (prefs && this.crashRestartPending?.serverId === serverId) this.cancelPendingCrashRestart();
    if (!prefs || (!prefs.autoStart && !prefs.autoRestartOnCrash)) return;
    this.hostingPrefs.servers[serverId] = { ...prefs, autoStart: false, autoRestartOnCrash: false };
    try {
      await writeHostingPrefs(this.root, this.hostingPrefs);
      this.log('Auto-start and crash auto-restart were turned off for this world because it is now shared with a hosting group.', serverId);
    } catch (error) {
      this.log('This world is shared with a hosting group now, but its launch automation preferences could not be saved: ' + String((error as Error).message).slice(0, 200), serverId);
    }
  }

  private crashAutoRestartState(serverId: string): { enabled: boolean; recentAttempts: number; maxAttempts: number; paused: boolean; pendingAt: number | null } {
    const prefs = this.serverHostingPrefs(serverId);
    const now = Date.now();
    const recent = (this.crashRestartTimes.get(serverId) ?? []).filter(ts => now - ts < CRASH_RESTART_WINDOW_MS);
    const group = Boolean(this.saved.servers.find(entry => entry.id === serverId)?.group);
    return {
      // A shared world is never restarted automatically, so the preference is reported as off for it.
      enabled: prefs.autoRestartOnCrash && !group,
      recentAttempts: recent.length,
      maxAttempts: MAX_CRASH_RESTARTS_WINDOW,
      paused: this.crashRestartPaused.has(serverId),
      pendingAt: this.crashRestartPending?.serverId === serverId ? this.crashRestartPending.at : null,
    };
  }

  private cancelPendingCrashRestart(): void {
    if (this.crashRestartTimer) { clearTimeout(this.crashRestartTimer); this.crashRestartTimer = undefined; }
    this.crashRestartPending = null;
  }

  /** Best-effort off-PC ZIP backup mirror after a durable snapshot commits. Never fails the local backup. */
  private async maybeMirrorSnapshot(server: SavedServer): Promise<string | undefined> {
    const prefs = this.serverHostingPrefs(server.id);
    if (!prefs.backupMirrorDir) return;
    try {
      const res = await mirrorSnapshotToFolder({
        serverId: server.id,
        storeDir: server.storeDir,
        snapshotId: server.snapshotId,
        serverName: server.name,
        mirrorDir: prefs.backupMirrorDir,
        forbiddenRoots: [this.root, server.serverDir, server.storeDir],
        retentionCount: prefs.backupRetentionCount,
      });
      this.log(`Mirrored backup ZIP (${(res.bytes / 1024 ** 2).toFixed(1)} MiB, ${res.fileCount} files) to ${res.archivePath}.`, server.id);
    } catch (error) {
      // Errors can include paths; keep the detail in the local log, not in OS notifications.
      const detail = String((error as Error)?.message ?? error);
      const warning = /integrity|verification|mismatch/i.test(detail)
        ? 'External copy failed verification. Check the local backup before retrying.'
        : 'External copy incomplete. Local snapshot created. Check the drive and retry.';
      this.log(`${warning} ${detail.slice(0, 220)}`, server.id);
      this.emitEvent({ type: 'backup-failed', serverId: server.id, message: warning });
      return warning;
    }
  }

  /**
   * What automatic retention of `server`'s history must keep: every other world sharing its store keeps its current and
   * recorded revisions and its pins outright; this world's own pins count toward its retention. Throws while anything
   * that could still need old history is unresolved (a pending claim, an offer, a hosting session, unreconciled metadata).
   */
  private async retentionInputs(server: SavedServer): Promise<{ keep: string[]; pinned: string[] }> {
    // An unfinished claim (journalled in `activation`) may still need old history to recover. A joined group whose world
    // isn't downloaded yet has no history on this PC, so it must not switch clean-up off for every world.
    if (this.saved.activation) throw new Error('Pending claim or activation requires retained recovery evidence');
    const keep: string[] = [];
    const pinned: string[] = [];
    for (const entry of this.saved.servers) {
      if (!samePath(entry.storeDir, server.storeDir)) continue;
      const state = await new OwnershipLedger(entry.ledgerFile, this.identity.fingerprint).status();
      if (!['owned', 'transferred'].includes(state.state) || state.offer) throw new Error('Ownership or pending offer is unresolved');
      if (entry === server && state.snapshotId !== server.snapshotId) throw new Error('Backup metadata is not reconciled');
      const journal = await readAdmission(this.root, entry.id);
      if (journal && !['stopped', 'cancelled'].includes(journal.phase)) throw new Error('Hosting recovery journal is unresolved');
      // The completed revision is protected as `latest`; its own predecessor stays replaceable.
      if (entry !== server) keep.push(entry.snapshotId, state.snapshotId);
      const entryPrefs = this.serverHostingPrefs(entry.id);
      for (const snapId of entryPrefs.pinnedSnapshots) {
        const exists = await stat(path.join(entry.storeDir, 'snapshots', `${snapId}.json`)).then(s => s.isFile()).catch(() => false);
        // Our own pins count toward the retention cap; another server sharing this store keeps its pins outright.
        if (exists) (entry === server ? pinned : keep).push(snapId);
      }
    }
    return { keep: [...new Set(keep)], pinned: [...new Set(pinned)] };
  }

  /** Drop deleted revisions from a world's released/manual lists, so they never refer to backups that are gone. */
  private async forgetDeletedSnapshots(server: SavedServer): Promise<void> {
    const prefs = this.serverHostingPrefs(server.id);
    const present = async (ids: string[]) => {
      const out: string[] = [];
      for (const snapId of ids) if (await stat(path.join(server.storeDir, 'snapshots', `${snapId}.json`)).then(s => s.isFile()).catch(() => false)) out.push(snapId);
      return out;
    };
    const releasedSnapshots = await present(prefs.releasedSnapshots), manualSnapshots = await present(prefs.manualSnapshots);
    if (releasedSnapshots.length === prefs.releasedSnapshots.length && manualSnapshots.length === prefs.manualSnapshots.length) return;
    if (!this.hostingPrefs.servers[server.id]) return;
    this.hostingPrefs.servers[server.id] = { ...prefs, releasedSnapshots, manualSnapshots };
    await writeHostingPrefs(this.root, this.hostingPrefs).catch(() => undefined);
  }

  /** Best-effort only AFTER durable snapshot + ledger + library publication, inside the operation lock. */
  private async retainCompletedBackup(server: SavedServer): Promise<void> {
    try {
      const { keep, pinned } = await this.retentionInputs(server);
      const prefs = this.serverHostingPrefs(server.id);
      const result = await pruneBackupHistory(server.storeDir, server.snapshotId, keep, prefs.backupRetentionCount, pinned, prefs.releasedSnapshots);
      if (prefs.releasedSnapshots.length) {
        const stillPresent: string[] = [];
        for (const snapId of prefs.releasedSnapshots) {
          if (await stat(path.join(server.storeDir, 'snapshots', `${snapId}.json`)).then(s => s.isFile()).catch(() => false)) stillPresent.push(snapId);
        }
        if (stillPresent.length !== prefs.releasedSnapshots.length) {
          this.hostingPrefs.servers[server.id] = { ...this.serverHostingPrefs(server.id), releasedSnapshots: stillPresent };
          await writeHostingPrefs(this.root, this.hostingPrefs).catch(() => undefined);
        }
      }
      this.log(`Automatic backup retention removed ${result.snapshotsRemoved} old revision(s), ${result.objectsRemoved} unused object(s), ${result.bytesFreed} bytes freed. Operational/conflict copies are retained.`);
    } catch (error) {
      this.log('Backup saved; automatic retention deferred: ' + String((error as Error).message));
    }
  }

  /** Choose which server the app operates on. Custody that is still owed elsewhere is never hidden by switching. */
  async selectServer(id: string): Promise<void> {
    this.assertStopped();
    if (!isServerId(id)) throw new Error('Invalid server id');
    await this.operation('selectServer', async () => {
      const target = this.saved.servers.find((entry) => entry.id === id);
      if (!target) throw new Error('That server is no longer in the library. Refresh and try again.');
      if (this.saved.activeServerId === id) return;
      const current = this.activeServer();
      if (current) {
        // An unreadable record must not lock the library: the handoff guard applies only to a readable state,
        // and switching changes nothing about any ledger.
        const state = await this.ledger().status().catch(() => null);
        if (state === null) this.log('The current server’s ownership record is unreadable; switching anyway. Its record is kept for repair and nothing about ownership is assumed.');
        else if (state.state === 'offered') throw new Error('A handoff of this server is pending. Finish or cancel it before switching servers.');
      }
      this.cancelPendingCrashRestart();
      this.saved.activeServerId = id;
      await this.persist();
      this.log('Switched to ' + target.name + '. Its own launch profile and backups apply.');
    });
  }

  /** Remove one server from this PC. Only this app's managed copies go; a server whose custody is not safely held here is refused. */
  async deleteServer(id: string): Promise<{ deleted: true; serverId: string; playit: { groupAddress: 'removed' | 'pending' | 'unknown' | 'none' } }> {
    this.assertStopped();
    if (!isServerId(id)) throw new Error('Invalid server id');
    // A group world this PC handed back is only an outdated copy of the group's world: deleting it means leaving the
    // group (the group keeps the world). leaveGroup verifies that with the group's always-on PC, or finishes when it
    // no longer admits this PC (a closed group); an unreachable one changes nothing.
    const listed = this.saved.servers.find((candidate) => candidate.id === id);
    if (listed?.group) {
      const custody = await new OwnershipLedger(listed.ledgerFile, this.identity.fingerprint).status().catch(() => null);
      if (custody?.state === 'transferred' && custody.owner !== this.identity.fingerprint) {
        if (this.saved.activeServerId !== id) await this.selectServer(id);
        try { await this.leaveGroup(id, listed.group.fingerprint); }
        catch (error) {
          const said = (failure: unknown, depth = 0): string => !failure || depth > 6 ? '' : String((failure as Error).message ?? failure) + ' ' + said((failure as Error).cause, depth + 1);
          if (/owner cannot leave/i.test(said(error))) throw new Error('You own this group, so this world can’t be deleted while the group is open. Disband the group first (Sharing → Group → Disband group…), then delete the world.', { cause: error });
          throw error;
        }
        // A member's copy: the group keeps its address (only the owner closing the group removes it).
        return { deleted: true, serverId: id, playit: { groupAddress: 'none' } };
      }
    }
    return this.operation('deleteServer', async () => {
      const entry = this.saved.servers.find((candidate) => candidate.id === id);
      if (!entry) throw new Error('That server is no longer in the library. Refresh and try again.');
      const index = this.saved.servers.indexOf(entry);
      let status: Awaited<ReturnType<OwnershipLedger['status']>> | null = null;
      try { status = await new OwnershipLedger(entry.ledgerFile, this.identity.fingerprint).status(); } catch { status = null; }
      if (!status) throw new Error('This server’s ownership record cannot be read, so it cannot be deleted safely. Restore it from a backup first.');
      if (status.state !== 'owned' || status.owner !== this.identity.fingerprint) {
        throw new Error('Only a server whose ownership is safely held by this PC can be deleted. Recover it, or take it back from the other PC, first.');
      }
      // Drop the reference before the files: state never points at a half-deleted server.
      // The hosting group outlives the local copy: the relay still lists this PC as a member (and as owner, if it
      // is), so dropping the only local reference would orphan it with no way to leave, disband or restart it.
      // Keep it as a non-adoptable pending group, which is exactly "a group with no local world on this PC".
      const group = entry.group;
      // The owner deleting the group's world here: the group's address goes from playit.gg too (fetched now, while
      // this PC still holds the world). A member's PC never gets here with a group address to remove.
      let groupAddress: { record: SharedAddressRecord; key: string } | null = null, addressUnknown = false;
      if (group) {
        try { groupAddress = await this.groupAddressToRemove(group.fingerprint); }
        catch (error) { addressUnknown = true; this.log('The group’s playit.gg address could not be looked up, so it was kept: ' + String((error as Error)?.message ?? error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 200)); }
      }
      if (group && !this.saved.servers.some((other) => other !== entry && other.group?.fingerprint === group.fingerprint)
          && !this.saved.pendingGroups.some((pending) => pending.fingerprint === group.fingerprint)) {
        this.assertCapacity(0, 1);
        const peerName = this.saved.peers.find((peer) => peer.fingerprint === group.fingerprint)?.name?.trim();
        this.saved.pendingGroups = [...this.saved.pendingGroups, {
          fingerprint: group.fingerprint, parkOnStop: group.parkOnStop, since: Date.now(), adoptable: false,
          relayName: (peerName && peerName.length <= 100 && !/\p{Cc}/u.test(peerName) ? peerName : 'Hosting group'),
        }];
      }
      this.saved.servers.splice(index, 1);
      if (this.saved.activeServerId === id) this.saved.activeServerId = this.saved.servers[0]?.id ?? null;
      await this.persist();
      await this.removeServerFiles(entry);
      let removal: 'removed' | 'pending' | 'unknown' | 'none' = addressUnknown ? 'unknown' : 'none';
      if (group && groupAddress) {
        removal = await this.removeGroupAddressFromPlayit(groupAddress).catch(() => 'unknown' as const);
        // The group outlives this world: whoever hosts next is told its address is gone, and the owner can set one up.
        this.groupAddressGone.add(group.fingerprint);
        this.staleGroupAddressView(group.fingerprint);
      }
      return { deleted: true as const, serverId: id, playit: { groupAddress: removal } };
    });
  }

  /** Deletes a server's own files after it has already been dropped from the saved library. */
  private async removeServerFiles(entry: SavedServer): Promise<void> {
    const id = entry.id;
    const leftover: string[] = [];
    // The execution folder and the ownership record belong to this server alone. Only this profile's own managed
    // copy and ledger are ever deleted: a saved path anywhere else (a damaged or hand-edited profile) is left alone.
    const chosen = chosenFolderOf(this.root, entry.serverDir), ownFolder = chosen !== undefined;
    const ownLedger = path.dirname(path.resolve(entry.ledgerFile)) === path.resolve(this.root);
    if (ownFolder) { try { await rm(entry.serverDir, { recursive: true, force: true }); } catch { leftover.push(entry.serverDir); } }
    else leftover.push(entry.serverDir + ' (not a Seed Hosting managed copy, so it was not deleted)');
    // A folder the user chose keeps no leftovers of a deleted server: its older copies go too, and an emptied
    // “Seed Hosting servers” folder is removed. Seed Hosting's own folder is tidied by Clean up as before.
    if (typeof chosen === 'string') {
      const container = path.dirname(path.resolve(entry.serverDir));
      await this.sweepServerContainer(container).catch(() => undefined);
      await tidyEmptyContainer(this.root, container);
    }
    if (ownLedger) { try { await rm(entry.ledgerFile, { force: true }); } catch { leftover.push(entry.ledgerFile); } }
    else leftover.push(entry.ledgerFile + ' (outside Seed Hosting’s data folder, so it was not deleted)');
    // Per-server dedicated stores (in a chosen folder or managed/stores) are deleted outright once unused; the shared
    // AppData store only prunes revisions no remaining server references.
    let pruned = null;
    const storeStillUsed = this.saved.servers.some(other => samePath(other.storeDir, entry.storeDir));
    if (!storeStillUsed && isDedicatedStoreDir(this.root, entry.storeDir)) {
      try {
        await rm(entry.storeDir, { recursive: true, force: true });
        await tidyEmptyStoreContainer(this.root, path.dirname(path.resolve(entry.storeDir)));
      } catch { leftover.push(entry.storeDir); }
    } else if (!storeStillUsed && samePath(entry.storeDir, sharedDefaultStore(this.root))) {
      // The profile's shared store (imported worlds) with no world left using it: nothing in it can be restored any
      // more, and pruning refuses an empty keep-list, so the backups would otherwise stay on disk unseen.
      try { await rm(entry.storeDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }); }
      catch { leftover.push(entry.storeDir); }
    } else {
      try { pruned = await pruneStore(entry.storeDir, { keep: await this.retainedRevisions(entry.storeDir), ancestors: CLEANUP_ANCESTORS }); }
      catch (error) { this.log('Deleted ' + entry.name + ', but its backups could not be pruned: ' + String((error as Error).message)); }
    }
    if (leftover.length) this.log('Removed ' + entry.name + ' from the app, but some files could not be deleted: ' + leftover.join(', '));
    else this.log('Deleted ' + entry.name + ', its managed copy and its own backups' + (pruned ? ' (' + (pruned.bytesFreed / 1024 ** 2).toFixed(1) + ' MiB freed)' : '') + '. Other servers and your original folder were not touched.');
    this.cancelCountdown(id);
    this.lastCrashByServer.delete(id);
    this.crashRestartTimes.delete(id);
    this.crashRestartPaused.delete(id);
    this.overviewCache.delete(id);
    this.livePlayersByServer.delete(id);
    this.recentUuidByServer.delete(id);
    this.handbackNotes.delete(id);
    this.handbackSettled.delete(id);
    this.handbackBackoff.delete(id);
    const removedJobs = this.schedules.filter(job => job.serverId === id);
    if (removedJobs.length) {
      for (const job of removedJobs) this.rotations.delete(job.id);
      this.schedules = this.schedules.filter(job => job.serverId !== id);
      await this.persistSchedules(this.schedules).catch(() => undefined);
    }
    await deleteBackupNotesForServer(this.root, id).catch(() => undefined);
    if (this.hostingPrefs.servers[id]) {
      delete this.hostingPrefs.servers[id];
      await writeHostingPrefs(this.root, this.hostingPrefs).catch(() => undefined);
    }
  }

  /** Human name for an ownership fingerprint, for status lines and errors. */
  private nameOf(fingerprint: string): string | null {
    if (fingerprint === this.identity.fingerprint) return 'this PC';
    if (this.saved.servers.some((entry) => entry.group?.fingerprint === fingerprint) ||
        this.saved.pendingGroups.some((entry) => entry.fingerprint === fingerprint)) return 'the relay';
    return this.saved.peers.find((peer) => peer.fingerprint === fingerprint)?.name ?? null;
  }

  /**
   * The hosting group governing what the app shows now: the selected world's own binding, or — while this PC still
   * has no world — the single joined group (legacy single-world continuity). Several pending groups are ambiguous
   * and resolve to nothing until one is chosen explicitly.
   */
  private selectedGroup(): { relay: RelayConfig; name?: string } | null {
    const active = this.activeServer();
    if (active) return active.group ? { relay: active.group } : null;
    const pending = this.saved.pendingGroups;
    if (pending.length === 1) return { relay: { fingerprint: pending[0]!.fingerprint, parkOnStop: pending[0]!.parkOnStop }, name: pending[0]!.relayName };
    return null;
  }

  /** Readback for one binding: always names and locates the endpoint through the trusted peer entry. */
  private groupReadback(relay: { fingerprint: string; parkOnStop: boolean }, fallbackName?: string) {
    const peer = this.saved.peers.find((entry) => entry.fingerprint === relay.fingerprint);
    return { fingerprint: relay.fingerprint, parkOnStop: relay.parkOnStop, name: peer?.name ?? fallbackName ?? 'Relay',
      endpoint: peer ? { host: peer.host, port: peer.port } : null };
  }

  /** getState().relay keeps its contract: the selected world's group as { fingerprint, parkOnStop, name }, else null. */
  private relayReadback(): { fingerprint: string; parkOnStop: boolean; name: string } | null {
    const group = this.selectedGroup();
    if (!group) return null;
    const readback = this.groupReadback(group.relay, group.name);
    return { fingerprint: readback.fingerprint, parkOnStop: readback.parkOnStop, name: readback.name };
  }

  private relayPeer(): SavedPeer | undefined {
    const group = this.selectedGroup();
    return group ? this.saved.peers.find((peer) => peer.fingerprint === group.relay.fingerprint) : undefined;
  }

  private requireRelay(): SavedPeer {
    const group = this.selectedGroup();
    if (!group) {
      if (!this.activeServer() && this.saved.pendingGroups.length > 1) {
        throw new Error('This PC has joined more than one hosting group. Choose the group to use first.');
      }
      if (this.activeServer()) {
        throw new Error('This world is not part of a hosting group, so no relay applies to it. Choose a group for this world explicitly; a group joined without a local world is downloaded as a new server instead.');
      }
      throw new Error('No relay is configured. Trust the always-on PC as a peer, then choose it as the relay in Settings.');
    }
    const peer = this.saved.peers.find((entry) => entry.fingerprint === group.relay.fingerprint);
    if (!peer) throw new Error('This hosting group’s always-on PC is missing from trusted peers. Restore its peer entry before continuing.');
    return peer;
  }

  /** The hosting-group context of one library world, for per-server helpers. Read-only; any library server may be asked. */
  async getServerGroup(serverId: string): Promise<ServerGroupInfo> {
    if (!isServerId(serverId)) throw new Error('Invalid server id');
    const server = this.saved.servers.find((entry) => entry.id === serverId);
    if (!server) throw new Error('That server is no longer in the library. Refresh and try again.');
    return { serverId, bound: Boolean(server.group), relay: server.group ? this.groupReadback(server.group) : null };
  }

  // ---------------------------------------------------------------- one public address per hosting group

  private readonly groupAddresses = new Map<string, GroupSharedAddress>();
  private readonly groupAddressViews = new Map<string, { at: number; view: SharedAddressStatus }>();
  /** Whether each group has its one shared address, as last read from the group's host PC (unknown = not yet read). */
  private readonly groupAddressConfigured = new Map<string, boolean>();

  /**
   * A group world uses the group's shared address only once this PC has seen that the group has one. Until then
   * (every group from before shared addresses, and any group whose owner has not set one up) it keeps this PC's own
   * playit address like any other world, so upgrading never takes a working address away.
   */
  private usesSharedGroupAddress(server: SavedServer): boolean {
    return Boolean(server.group && (
      this.groupAddressConfigured.get(server.group.fingerprint) === true
      || Boolean(this.groupKeepOnline.get(server.group.fingerprint)?.alwaysOn)
    ));
  }

  private noteGroupAddressConfigured(fingerprint: string, configured: boolean): void {
    if (this.groupAddressConfigured.get(fingerprint) === configured) return;
    this.groupAddressConfigured.set(fingerprint, configured);
    this.emitStateEvent();
  }

  private groupAddressSetupView(server: SavedServer | null | undefined): { serverId: string; detail: string } | null {
    const status = server?.group ? this.groupAddresses.get(server.group.fingerprint)?.setupStatus() : null;
    return server && status ? { serverId: server.id, detail: status.detail } : null;
  }

  private groupAddressFor(fingerprint: string): GroupSharedAddress {
    const deps = this.options.groupAddress;
    if (!deps) throw new Error('Public addresses are not available in this build of Seed Hosting');
    let address = this.groupAddresses.get(fingerprint);
    if (!address) {
      // Each step of the owner's setup refreshes the UI, so the panel shows what the setup is waiting for.
      address = new GroupSharedAddress(this.root, fingerprint, { ...deps, onSetupProgress: (detail) => { try { deps.onSetupProgress?.(detail); } finally { this.emitStateEvent(); } } });
      this.groupAddresses.set(fingerprint, address);
    }
    return address;
  }

  /**
   * The group's public address as the group's host PC publishes it: the same on every member's PC, and readable
   * without a playit account. Reading it also brings the group's server name up to date on this PC, so an owner's
   * rename reaches every member without anyone re-downloading the world. `maxAgeMs` lets a polling UI reuse a
   * recent answer instead of opening a connection on every refresh.
   */
  async groupAddressStatus(serverId?: string | null, maxAgeMs = 0): Promise<SharedAddressStatus> {
    const server = serverId ? this.saved.servers.find((entry) => entry.id === serverId) : this.activeServer();
    const fingerprint = server?.group?.fingerprint ?? (serverId ? null : this.saved.pendingGroups[0]?.fingerprint ?? null);
    if (!fingerprint) return { configured: false, address: null, port: null, hosting: false, detail: 'This world is not part of a hosting group.' };
    const cached = this.groupAddressViews.get(fingerprint);
    if (cached && maxAgeMs > 0 && Date.now() - cached.at < maxAgeMs) return cached.view;
    // A direct read (after Start, Stop, setup or rename) always asks afresh; polls share one read in flight.
    const read = this.refreshGroupAddress(fingerprint, maxAgeMs <= 0);
    if (maxAgeMs <= 0) return read;
    // A polling page never waits on the group's host PC (an unreachable one would hold every refresh for the
    // connection timeout): it gets the last known answer now, and a state event once the fresh one arrives.
    void read.catch(() => undefined);
    return cached?.view ?? { configured: false, address: null, port: null, hosting: false, detail: 'Checking the group’s public address…' };
  }

  /** The address checks changed a verdict: every group world's address is read afresh on the next look. */
  invalidateGroupAddressViews(): void {
    for (const fingerprint of this.groupAddressViews.keys()) this.staleGroupAddressView(fingerprint);
    this.emitStateEvent();
  }

  /** Whether the owner's group-address setup (its playit approval) is running on this PC. */
  groupAddressSetupRunning(): boolean {
    for (const address of this.groupAddresses.values()) if (address.setupStatus()) return true;
    return false;
  }

  /** The last answer read for this group world's address (no connection is made), or null. */
  cachedGroupAddressStatus(serverId: string): SharedAddressStatus | null {
    const fingerprint = this.saved.servers.find((entry) => entry.id === serverId)?.group?.fingerprint;
    const cached = fingerprint ? this.groupAddressViews.get(fingerprint) : undefined;
    return cached ? { ...cached.view } : null;
  }

  private readonly groupAddressReads = new Map<string, Promise<SharedAddressStatus>>();
  private readonly groupAddressReadSequence = new Map<string, number>();
  private groupOnlineWatch?: { serverId: string; fingerprint: string; token: number; timer?: NodeJS.Timeout };
  private groupOnlineWatchToken = 0;

  private stopGroupOnlineWatch(): void {
    ++this.groupOnlineWatchToken;
    if (this.groupOnlineWatch?.timer) clearTimeout(this.groupOnlineWatch.timer);
    this.groupOnlineWatch = undefined;
  }

  /**
   * Immediately verify the group's public address after Minecraft finishes loading, retrying with short backoff
   * (250 ms -> 2 s up to 30 s) so the UI flips to Online within seconds once Minecraft answers through playit.
   */
  private watchGroupAddressOnline(serverId: string, fingerprint: string): void {
    this.stopGroupOnlineWatch();
    if (!this.options.groupAddress?.probe) return;
    const token = ++this.groupOnlineWatchToken;
    const startedAt = Date.now();
    this.groupOnlineWatch = { serverId, fingerprint, token };
    const backoff = [250, 500, 800, 1200, 1600, 2000];
    const schedule = (address: string, view: SharedAddressStatus, attempt: number) => {
      if (token !== this.groupOnlineWatchToken || !this.process?.pid) return;
      if (Date.now() - startedAt >= 30_000) return;
      const delay = backoff[Math.min(attempt, backoff.length - 1)]!;
      const timer = setTimeout(() => {
        if (this.groupOnlineWatch?.token === token) this.groupOnlineWatch.timer = undefined;
        void (async () => {
          if (token !== this.groupOnlineWatchToken || !this.process?.pid) return;
          const ok = await this.answersThrough(address);
          if (token !== this.groupOnlineWatchToken || !this.process?.pid) return;
          if (ok) {
            const verified: SharedAddressStatus = { ...view, hosting: true, verifiedAt: Date.now(), detail: 'Verified: Minecraft answered through this address just now.' };
            this.groupAddressViews.set(fingerprint, { at: Date.now(), view: verified });
            this.log(`Public address: ${address} is online (${((Date.now() - startedAt) / 1000).toFixed(1)}s after server start).`, serverId);
            this.emitStateEvent();
            this.stopGroupOnlineWatch();
            return;
          }
          schedule(address, view, attempt + 1);
        })().catch(() => undefined);
      }, delay);
      timer.unref();
      if (this.groupOnlineWatch?.token === token) this.groupOnlineWatch.timer = timer;
    };
    void this.groupAddressStatus(serverId, 0).then((view) => {
      if (token !== this.groupOnlineWatchToken || !this.process?.pid) return;
      if (!view.configured || !view.address || view.needsSetup) return;
      if (view.verifiedAt) {
        this.log(`Public address: ${view.address} is online (${((Date.now() - startedAt) / 1000).toFixed(1)}s after server start).`, serverId);
        this.stopGroupOnlineWatch();
        return;
      }
      schedule(view.address, view, 0);
    }).catch(() => undefined);
  }

  /** One read of the group's address at a time per group; a changed answer refreshes the UI. */
  private refreshGroupAddress(fingerprint: string, fresh: boolean): Promise<SharedAddressStatus> {
    let read = this.groupAddressReads.get(fingerprint);
    if (read && !fresh) return read;
    const sequence = (this.groupAddressReadSequence.get(fingerprint) ?? 0) + 1;
    this.groupAddressReadSequence.set(fingerprint, sequence);
    read = this.readGroupAddress(fingerprint).then((view) => {
      // An older read that finishes late never replaces a newer answer.
      if (this.groupAddressReadSequence.get(fingerprint) !== sequence) return view;
      const previous = this.groupAddressViews.get(fingerprint)?.view;
      this.groupAddressViews.set(fingerprint, { at: Date.now(), view });
      // A fresh answer through the address only matters to the UI when it changes verified/unverified.
      const shown = (value?: SharedAddressStatus) => value && { ...value, verifiedAt: Boolean(value.verifiedAt) };
      if (JSON.stringify(shown(previous)) !== JSON.stringify(shown(view))) this.emitStateEvent();
      return view;
    }).finally(() => { if (this.groupAddressReads.get(fingerprint) === read) this.groupAddressReads.delete(fingerprint); });
    this.groupAddressReads.set(fingerprint, read);
    return read;
  }

  /** The group's address may have changed (hosting started, stopped or moved): re-read it on the next look. */
  private staleGroupAddressView(fingerprint: string): void {
    const cached = this.groupAddressViews.get(fingerprint);
    if (cached) cached.at = 0;
  }

  private async readGroupAddress(fingerprint: string): Promise<SharedAddressStatus> {
    const peer = this.saved.peers.find((entry) => entry.fingerprint === fingerprint);
    if (!peer) return { configured: false, address: null, port: null, hosting: false, detail: 'The group’s host PC is not saved on this PC anymore.' };
    let remote: Awaited<ReturnType<typeof relaySharedAddress>>;
    try { remote = await relaySharedAddress(this.identity, peer); }
    catch (error) {
      if (groupMembershipRefused((error as Error)?.message ?? error)) {
        // This PC was removed from the group (or the group was disbanded): nothing it kept for the group's
        // address may stay here, even a leftover from a hosting session that never finished cleanly.
        if (!this.process?.pid) await this.purgeGroupAddress(fingerprint).catch(() => undefined);
        return { configured: false, address: null, port: null, hosting: false, detail: 'This PC is no longer in this hosting group.' };
      }
      return { configured: false, address: null, port: null, hosting: false, detail: 'The group’s host PC can’t be reached right now, so its public address is unknown.' };
    }
    await this.adoptGroupName(fingerprint, remote.name);
    const keep = await relayAlwaysOnStatus(this.identity, peer).catch(() => null);
    if (keep) {
      const prevKeep = Boolean(this.groupKeepOnline.get(fingerprint)?.alwaysOn);
      this.groupKeepOnline.set(fingerprint, keep);
      if (prevKeep !== Boolean(keep.alwaysOn)) this.emitStateEvent();
    }
    const keepOn = keep?.alwaysOn ?? null;
    const keepAddr = typeof keepOn?.address === 'string' && keepOn.address ? keepOn.address : null;
    const configured = Boolean((remote.configured && remote.address) || keepAddr);
    this.noteGroupAddressConfigured(fingerprint, configured);
    // The group's agent or tunnel was deleted on playit.gg: found by the PC that holds the group's key (it checks every
    // few minutes), or when hosting started here. Every PC says so; only the owner can set it up again.
    const youOwn = remote.owner ? remote.owner === this.identity.fingerprint : undefined;
    const deletedView = (address: string, port: number | null): SharedAddressStatus => ({ configured: true, address, port, hosting: remote.hosting, verifiedAt: null, needsSetup: true, deleted: true,
      ...(youOwn === undefined ? {} : { youOwn }), detail: youOwn === false ? GROUP_ADDRESS_DELETED_MEMBER : GROUP_ADDRESS_DELETED });
    const goneAtGroup = remote.configured && Boolean(remote.address) && (remote.gone || this.groupAddressGone.has(fingerprint));
    if (keepOn) {
      const address = keepAddr ?? (remote.configured ? remote.address : null);
      if (address && goneAtGroup && address === remote.address) return deletedView(address, remote.port);
      if (address && keepOn.addressDetail === GROUP_ADDRESS_DELETED) return deletedView(address, remote.port);
      if (!address) {
        if (keepOn.addressPhase === 'error' || keepOn.addressPhase === 'needs-setup') {
          return { configured: false, address: null, port: null, hosting: remote.hosting, verifiedAt: null, needsSetup: true, detail: keepOn.addressDetail || 'Set up the group’s address under Sharing → Group.' };
        }
        return { configured: false, address: null, port: null, hosting: remote.hosting, verifiedAt: null, detail: keepOn.addressDetail || `${keepOn.deviceName} keeps this group online.` };
      }
      if (keepOn.addressPhase === 'error' || keepOn.addressPhase === 'needs-setup') {
        return { configured: true, address, port: remote.port, hosting: remote.hosting, verifiedAt: null, needsSetup: true, detail: keepOn.addressDetail || GROUP_ADDRESS_DELETED };
      }
      const verifiedAt = remote.hosting && await this.answersThrough(address) ? Date.now() : null;
      return {
        configured: true, address, port: remote.port, hosting: remote.hosting, verifiedAt,
        detail: !remote.hosting
          ? (keepOn.addressPhase === 'online' ? `Kept online by ${keepOn.deviceName}. It answers whenever someone is hosting.` : keepOn.addressDetail || 'Reserved for this group. It answers whenever someone is hosting.')
          : verifiedAt ? 'Verified: Minecraft answered through this address just now.'
          : 'Someone is hosting, but Minecraft has not answered through this address yet. Seed Hosting checks again automatically.',
      };
    }
    if (!remote.configured || !remote.address) return { configured: false, address: null, port: null, hosting: false, detail: 'No public address is shared with this group yet.', verifiedAt: null };
    // "Someone is hosting" is not proof that players get in: only a real Minecraft answer through the address is.
    // Its agent or tunnel was deleted on playit.gg (found when hosting started here): it can't answer until set up again.
    if (goneAtGroup) return deletedView(remote.address, remote.port);
    const verifiedAt = remote.hosting && await this.answersThrough(remote.address) ? Date.now() : null;
    return { configured: true, address: remote.address, port: remote.port, hosting: remote.hosting, verifiedAt,
      detail: !remote.hosting ? 'Reserved for this group. It answers whenever someone is hosting.'
        : verifiedAt ? 'Verified: Minecraft answered through this address just now.'
        : 'Someone is hosting, but Minecraft has not answered through this address yet. Seed Hosting checks again automatically.' };
  }

  /** One Minecraft status ping through a public address (the same check a solo world's address gets). */
  private async answersThrough(address: string): Promise<boolean> {
    const probe = this.options.groupAddress?.probe;
    if (!probe) return false;
    try {
      const result = await probe({ host: address, port: 25565, serverName: address, direct: null });
      return result === true || (typeof result === 'object' && result?.ok === true);
    } catch { return false; }
  }

  /** The group's canonical server name (owner-authored on the group's host PC) replaces this PC's local title. */
  private async adoptGroupName(fingerprint: string, name: string | null): Promise<void> {
    // Never write state underneath a running operation; the next look picks the name up.
    if (!name || this.busy) return;
    const server = this.saved.servers.find((entry) => entry.group?.fingerprint === fingerprint);
    if (!server || server.name === name) return;
    const previous = server.name;
    server.name = name;
    try { await this.persist(); this.emitStateEvent(); }
    catch { server.name = previous; }
  }

  /**
   * Rename a server. Any authenticated member of a hosting group may rename the group's world (last write wins),
   * saving on the group's host PC first so every member picks it up automatically.
   */
  async renameServer(id: string, name: unknown): Promise<{ serverId: string; name: string }> {
    if (typeof name !== 'string' || !name.trim() || name.length > 100 || Buffer.byteLength(name.trim()) > 100 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('Enter a server name of up to 100 characters');
    const title = name.trim();
    const server = this.selectedServer(id);
    return this.operation('renameServer', async () => {
      const group = server.group;
      if (group) {
        const peer = this.saved.peers.find((entry) => entry.fingerprint === group.fingerprint);
        if (!peer) throw new Error('The group’s host PC is not saved on this PC anymore.');
        await relaySetServerName(this.identity, peer, title);
        this.staleGroupAddressView(group.fingerprint);
      }
      const previous = server.name;
      server.name = title;
      try { await this.persist(); }
      catch (error) { server.name = previous; throw error; }
      this.emitStateEvent();
      return { serverId: server.id, name: title };
    });
  }

  /** Read remote owner-controlled group settings over the pinned channel (works when Keep-online moved the group). */
  async getGroupSettings(fingerprint: string): Promise<{ fingerprint: string; youOwn: boolean; membersCanResetWorld: boolean }> {
    if (!fingerprintOK(fingerprint)) throw new Error('Invalid hosting group');
    const peer = this.saved.peers.find((entry) => entry.fingerprint === fingerprint);
    if (!peer) throw new Error('The group’s host PC is not saved on this PC anymore.');
    const friends = await relayFriends(this.identity, peer);
    return { fingerprint, youOwn: friends.owner === this.identity.fingerprint, membersCanResetWorld: friends.membersCanResetWorld === true };
  }

  /** Owner-only group setting: allow or disallow non-owner members resetting the world. */
  async setGroupMembersCanReset(fingerprint: string, enabled: boolean): Promise<{ fingerprint: string; membersCanResetWorld: boolean }> {
    if (!fingerprintOK(fingerprint) || typeof enabled !== 'boolean') throw new Error('Invalid world reset setting');
    const peer = this.saved.peers.find((entry) => entry.fingerprint === fingerprint);
    if (!peer) throw new Error('The group’s host PC is not saved on this PC anymore.');
    const saved = await relaySetMembersCanResetWorld(this.identity, peer, enabled);
    this.emitStateEvent();
    return { fingerprint, membersCanResetWorld: saved };
  }

  /**
   * Read the 64-bit seed of an existing world when `level-seed` is blank in server.properties, so "Same seed" keeps a
   * world that first generated with a random seed. Minecraft 26.x keeps it in `data/minecraft/world_gen_settings.dat`
   * (`data.seed`); 1.16–1.21 in level.dat `Data.WorldGenSettings.seed`; older versions in level.dat `Data.RandomSeed`.
   * Returns null when no readable seed exists. Never throws.
   */
  private async readWorldSeed(worldDir: string): Promise<string | null> {
    const modern = await this.readNbtLong(path.join(worldDir, 'data', 'minecraft', 'world_gen_settings.dat'), ['data/seed']);
    if (modern) return modern;
    return this.readNbtLong(path.join(worldDir, 'level.dat'), ['Data/WorldGenSettings/seed', 'Data/RandomSeed']);
  }

  /** First TAG_Long found at one of `wanted` (compound-name paths, in priority order) in a (gzipped) NBT file. */
  private async readNbtLong(file: string, wanted: string[]): Promise<string | null> {
    try {
      const raw = await readFile(file);
      if (raw.length > 4 * 1024 * 1024) return null;
      const buf = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw, { maxOutputLength: 4 * 1024 * 1024 }) : raw;
      let off = 0;
      const need = (n: number) => { if (off + n > buf.length) throw new Error('eof'); };
      const u8 = () => { need(1); return buf[off++]!; };
      const u16 = () => { need(2); const v = buf.readUInt16BE(off); off += 2; return v; };
      const i32 = () => { need(4); const v = buf.readInt32BE(off); off += 4; return v; };
      const i64 = () => { need(8); const v = buf.readBigInt64BE(off); off += 8; return v; };
      const str = () => { const len = u16(); need(len); const s = buf.toString('utf8', off, off + len); off += len; return s; };
      const found = new Map<string, string>();
      const skipPayload = (tag: number, depth: number, at: string | null): void => {
        if (depth > 32) throw new Error('depth');
        switch (tag) {
          case 1: need(1); off += 1; break;
          case 2: need(2); off += 2; break;
          case 3: need(4); off += 4; break;
          case 4: need(8); off += 8; break;
          case 5: need(4); off += 4; break;
          case 6: need(8); off += 8; break;
          case 7: { const n = i32(); if (n < 0) throw new Error('neg'); need(n); off += n; break; }
          case 8: { const n = u16(); need(n); off += n; break; }
          case 9: { const elem = u8(); const n = i32(); if (n < 0 || n > 100000) throw new Error('list'); for (let i = 0; i < n; i++) skipPayload(elem, depth + 1, null); break; }
          case 10: {
            for (;;) {
              const t = u8();
              if (t === 0) break;
              const name = str();
              const child = at === null ? null : at ? `${at}/${name}` : name;
              if (t === 4 && child !== null && wanted.includes(child)) { found.set(child, i64().toString()); continue; }
              skipPayload(t, depth + 1, child);
            }
            break;
          }
          case 11: { const n = i32(); if (n < 0) throw new Error('neg'); need(n * 4); off += n * 4; break; }
          case 12: { const n = i32(); if (n < 0) throw new Error('neg'); need(n * 8); off += n * 8; break; }
          default: throw new Error('tag');
        }
      };
      if (u8() !== 10) return null;
      str();
      skipPayload(10, 0, '');
      for (const key of wanted) { const seed = found.get(key); if (seed) return seed; }
      return null;
    } catch { return null; }
  }

  /**
   * Remove world dimension folders so Minecraft generates a fresh map on next start. Always creates a pinned named
   * backup first, keeps all settings/mods/plugins/whitelist/ops/bans, updates `level-seed` per chosen mode, and syncs
   * back to the hosting group as a new revision.
   */
  async resetWorld(id: string, input: { seedMode: 'random' | 'same' | 'custom'; customSeed?: string }): Promise<{
    serverId: string; backupSnapshotId: string; backupName: string; seedMode: 'random' | 'same' | 'custom'; removedFolders: string[];
  }> {
    if (!input || typeof input !== 'object' || !['random', 'same', 'custom'].includes(input.seedMode)) {
      throw new Error('Choose how to pick the new world seed.');
    }
    const seedMode = input.seedMode;
    const customSeed = seedMode === 'custom' ? String(input.customSeed ?? '').trim() : '';
    if (seedMode === 'custom' && (!customSeed || customSeed.length > 128 || /[\x00-\x1f\x7f]/.test(customSeed) || /[\ud800-\udfff]/u.test(customSeed))) {
      throw new Error('Enter a valid custom seed (1–128 characters).');
    }
    this.assertStopped();
    const selected = this.selectedServer(id);
    if (selected.group) {
      const peer = this.saved.peers.find((entry) => entry.fingerprint === selected.group!.fingerprint);
      if (!peer) throw new Error('The group’s host PC is not saved on this PC anymore.');
      const friends = await relayFriends(this.identity, peer);
      const isOwner = friends.owner === this.identity.fingerprint;
      if (!isOwner && !friends.membersCanResetWorld) {
        throw new Error('Only the group owner can reset this world. The owner can allow members in Group settings.');
      }
    }
    const BACKUP_NAME = 'Before resetting world';
    return this.operation('resetWorld', token => this.editGroupWorld(token, async () => {
      this.cancelPendingCrashRestart();
      const server = await this.editableServer(id);
      await Promise.all([assertModInstallComplete(server.serverDir), assertServerFileTransactionsComplete(server.serverDir)]);
      const propsPath = path.join(server.serverDir, 'server.properties');
      const propsExisted = await stat(propsPath).then(() => true, () => false);
      const propsRead = propsExisted ? await readManagedText(this.root, server.serverDir, 'server.properties') : null;
      const propsText = propsRead?.text ?? '';
      const propVals = readPropertyValues(propsText, ['level-name', 'level-seed']);
      const rawLevelName = (propVals['level-name'] ?? 'world').trim();
      const levelName = /^[A-Za-z0-9._ -]{1,64}$/.test(rawLevelName) && rawLevelName !== '.' && rawLevelName !== '..' ? rawLevelName : 'world';
      const existingSeed = (propVals['level-seed'] ?? '').trim();

      // Decide the seed before backing up or deleting anything: "Same seed" never silently becomes a random one.
      let nextSeed = '';
      if (seedMode === 'custom') nextSeed = customSeed;
      else if (seedMode === 'same') {
        nextSeed = existingSeed || (await this.readWorldSeed(path.join(server.serverDir, levelName))) || '';
        if (!nextSeed) throw new Error('Couldn’t find this world’s seed. Nothing was changed. Choose a new or custom seed.');
      }

      const ledger = this.ledger();
      this.setBusy('resetWorld: backing up the world');
      const safety = await createSnapshot(server.serverDir, server.storeDir, server.snapshotId, SNAPSHOT_OPTIONS);
      await ledger.updateSnapshot(safety.id);
      server.snapshotId = safety.id;
      await this.persist();
      await this.pinNamedBackup(server, safety.id, BACKUP_NAME);

      this.setBusy('resetWorld: removing old world');
      // Remove only world dimension folders (overworld / Paper nether & end / any directory with level.dat).
      const PROTECTED = new Set(['mods', 'plugins', 'config', 'libraries', 'versions', 'logs', 'crash-reports', 'datapacks', 'cache']);
      const candidates = new Set<string>([levelName, `${levelName}_nether`, `${levelName}_the_end`]);
      const entries = await readdir(server.serverDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.') || PROTECTED.has(entry.name.toLowerCase())) continue;
        const hasLevelDat = await stat(path.join(server.serverDir, entry.name, 'level.dat')).then((s) => s.isFile(), () => false);
        if (hasLevelDat) candidates.add(entry.name);
      }

      const removedFolders: string[] = [];
      for (const folder of candidates) {
        let resolved: string;
        try { resolved = await resolveServerPath(this.root, server.serverDir, folder, true); }
        catch { continue; }
        await rm(resolved, { recursive: true, force: true });
        removedFolders.push(folder);
      }

      // Update level-seed in server.properties, keeping every other setting intact.
      if (propsRead) {
        const nextText = patchLevelSeed(propsRead.text, nextSeed);
        if (nextText !== propsRead.text) {
          await writeManagedText(this.root, server.serverDir, 'server.properties', nextText, propsRead.hash);
        }
      } else if (nextSeed) {
        await writeFile(propsPath, `level-seed=${nextSeed}\n`, 'utf8');
      }

      // For solo worlds, record the post-reset snapshot so the pinned pre-reset backup stays distinct and restorable.
      // (Group worlds create and park the post-reset snapshot automatically inside editGroupWorld.)
      if (!server.group) {
        const after = await createSnapshot(server.serverDir, server.storeDir, server.snapshotId, SNAPSHOT_OPTIONS);
        await ledger.updateSnapshot(after.id);
        server.snapshotId = after.id;
        await this.persist();
      }
      this.log(`Reset world for ${server.name} (${seedMode === 'random' ? 'new random seed' : seedMode === 'same' ? 'same seed' : 'custom seed'}). Backup “${BACKUP_NAME}” is pinned in Backups.`, server.id);
      this.emitStateEvent();
      return { serverId: server.id, backupSnapshotId: safety.id, backupName: BACKUP_NAME, seedMode, removedFolders };
    }));
  }

  /**
   * Owner action, done once per group: approve ONE dedicated playit agent for the group (so the owner's personal
   * agent key is never shared), create the single tunnel every member will use, and save it with the group. The
   * agent is stopped again right afterwards; it only runs on the PC that currently holds the hosting lease, and
   * once the group holds the key this PC keeps no copy of its own.
   */
  async setUpGroupAddress(serverId?: string | null): Promise<SharedAddressStatus> {
    const server = serverId ? this.selectedServer(serverId) : this.requireActive();
    const group = server.group;
    if (!group) throw new Error('Join a hosting group before setting up its public address');
    // Setting up again an address that was deleted on playit.gg also works while this PC hosts the world: the new
    // address then starts right here, so hosting carries on with no second press.
    const again = this.groupAddressGone.has(group.fingerprint) || this.groupAddressViews.get(group.fingerprint)?.view.deleted === true;
    if (!again) this.assertStopped();
    const peer = this.saved.peers.find((entry) => entry.fingerprint === group.fingerprint);
    if (!peer) throw new Error('The group’s host PC is not saved on this PC anymore.');
    const port = await readServerPort(server.serverDir);
    return this.operation('setUpGroupAddress', async () => {
      this.staleGroupAddressView(group.fingerprint);
      const existing = await relaySharedAddress(this.identity, peer);
      this.noteGroupAddressConfigured(group.fingerprint, Boolean(existing.configured));
      const keepBroken = this.groupKeepOnline.get(group.fingerprint)?.alwaysOn?.addressPhase === 'error';
      if (existing.configured && !existing.gone && !this.groupAddressGone.has(group.fingerprint) && !keepBroken) return this.groupAddressStatus(server.id);
      if ((await relayFriends(this.identity, peer)).owner !== this.identity.fingerprint) throw new Error('Only the group owner can set up the group’s public address');
      const address = this.groupAddressFor(group.fingerprint);
      let provisioned: Awaited<ReturnType<GroupSharedAddress['provision']>>;
      try { provisioned = await address.provision(port); } finally { this.emitStateEvent(); }
      const { record, key } = provisioned;
      await relaySetSharedAddress(this.identity, peer, record, key);
      this.noteGroupAddressConfigured(group.fingerprint, true);
      this.groupAddressGone.delete(group.fingerprint);
      // The group holds the key now; keep no copy here (this PC fetches it again whenever it hosts).
      await address.forget().catch(() => undefined);
      await address.clearSetup().catch(() => undefined);
      this.log(`The group’s public address is set: ${record.address}. Whoever hosts publishes it from their own PC.`, server.id);
      // Set up again while this PC hosts the world: the address starts here now.
      if (this.process?.pid && this.activeServer() === server && !address.hosting) await this.startGroupSharedAddress(server);
      return this.groupAddressStatus(server.id);
    });
  }

  /** Lease holder only: run the group's agent here so the shared address answers from this PC. */
  private async startGroupSharedAddress(server: SavedServer): Promise<boolean> {
    const group = server.group;
    if (!group) return false;
    const peer = this.saved.peers.find((entry) => entry.fingerprint === group.fingerprint);
    if (!peer) return false;
    // "Keep this group online": the group's one address lives on the always-on PC and forwards to whoever hosts.
    const freshKeep = this.groupKeepOnline.has(group.fingerprint) && Date.now() - (this.groupKeepOnlineAt.get(group.fingerprint) ?? 0) < 5000;
    const keep = freshKeep
      ? this.groupKeepOnline.get(group.fingerprint) ?? null
      : await relayAlwaysOnStatus(this.identity, peer).catch(() => null);
    if (!freshKeep) {
      this.groupKeepOnline.set(group.fingerprint, keep);
      this.groupKeepOnlineAt.set(group.fingerprint, Date.now());
    }
    if (keep?.alwaysOn) return this.startGroupGameTunnel(server, peer, keep.alwaysOn.deviceName);
    if (!this.options.groupAddress) return false;
    this.staleGroupAddressView(group.fingerprint);
    try {
      const remote = await relaySharedAddress(this.identity, peer);
      this.noteGroupAddressConfigured(group.fingerprint, Boolean(remote.configured));
      if (!remote.configured) return false;
      const port = await readServerPort(server.serverDir);
      // The relay hands the key only to the exact lease holder.
      const { record, key } = await relaySharedAddressKey(this.identity, peer);
      const address = this.groupAddressFor(group.fingerprint);
      const launch = this.bedrockLaunch;
      const bedrockPort = launch && launch.serverId === server.id && launch.process === this.process ? launch.port : null;
      await address.startHosting(record, key, port, bedrockPort);
      if (bedrockPort !== null) {
        if (address.bedrockError) this.log('The group’s Bedrock address could not be published: ' + address.bedrockError, server.id);
        // Recorded in the world, so members that are not hosting still see the group's Bedrock address. When it could
        // not be published (or playit has not assigned it yet), the previous one is cleared instead of shown as current.
        await saveBedrockGroupAddress(server.serverDir, address.bedrockEndpoint).catch(() => undefined);
      }
      // Starting the agent can take a while: confirm the lease again now that it runs, and watch it from here on.
      const confirmedAt = performance.now();
      let status: RelayStatus | null;
      try { status = await relayStatus(this.identity, peer); }
      catch (error) { await address.stopHosting(); throw error; }
      if (status?.state !== 'transferred' || status.owner !== this.identity.fingerprint) {
        await address.stopHosting();
        throw new Error('This PC no longer holds the group’s world');
      }
      this.armGroupLease(server.id, group.fingerprint, confirmedAt);
      if (this.groupAddressGone.delete(group.fingerprint)) this.emitStateEvent();
      this.log(`The group’s public address ${record.address} is live from this PC.`, server.id);
      return true;
    } catch (error) {
      // The group's agent or tunnel was deleted on playit.gg: the saved address can never start again. Say so where
      // the address is shown, so the owner sets it up again (one press) instead of the start failing silently.
      if (groupAddressGoneAtPlayit(error)) {
        this.groupAddressGone.add(group.fingerprint);
        this.staleGroupAddressView(group.fingerprint);
        this.emitStateEvent();
        this.log(GROUP_ADDRESS_DELETED, server.id);
        return false;
      }
      this.log('The group’s shared public address could not start on this PC: ' + String((error as Error)?.message ?? error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 300), server.id);
      return false;
    }
  }

  /**
   * Hosting stopped or is about to move: the group agent stops here first and the key is deleted. A failure to stop
   * the agent propagates, so the world is not handed on while this PC might still answer the group's address.
   */
  /**
   * Open this PC's standby tunnels to the always-on PC's player port, so the group's one address reaches the world
   * running here. The always-on PC forwards a player only to the PC its ledger names as holding the world, and drops
   * these tunnels the moment that changes; this PC closes them before the world can move (stopGroupSharedAddress).
   */
  private async startGroupGameTunnel(server: SavedServer, peer: SavedPeer, keptBy: string): Promise<boolean> {
    await this.closeGroupGameTunnel();
    try {
      const ownership = await this.ledger().status();
      if (!ownership.lineage || ownership.owner !== this.identity.fingerprint) return false;
      const port = await readServerPort(server.serverDir);
      const epoch = ++this.groupTunnelEpoch;
      const tunnel = await startHostGameGateway(this.identity, peer, port, {
        expectedRoute: { generation: ownership.generation, lineage: ownership.lineage },
        onStatus: (status) => { if (epoch === this.groupTunnelEpoch) this.groupTunnelState = status; },
      });
      if (epoch !== this.groupTunnelEpoch) { await tunnel.close(); return false; }
      this.groupGameTunnel = tunnel;
      this.log(`Players reach this PC through the group’s address, which ${keptBy}’s PC keeps online.`, server.id);
      return true;
    } catch (error) {
      this.log('The group’s address could not reach this PC: ' + String((error as Error)?.message ?? error).slice(0, 300), server.id);
      return false;
    }
  }

  private async closeGroupGameTunnel(): Promise<void> {
    this.groupTunnelEpoch++;
    const tunnel = this.groupGameTunnel; this.groupGameTunnel = undefined;
    this.groupTunnelState = { state: 'off', detail: 'This PC is not hosting a group world' };
    await tunnel?.close().catch((error) => this.log('Group address tunnel cleanup: ' + String(error)));
  }

  private async stopGroupSharedAddress(): Promise<void> {
    this.stopGroupOnlineWatch();
    await this.closeGroupGameTunnel();
    const lease = this.groupLease;
    this.disarmGroupLease();
    // A lease check that is already releasing (or restarting) the agent finishes first; then nothing may restart it.
    await lease?.action;
    this.disarmGroupLease();
    for (const [fingerprint, address] of this.groupAddresses) { this.staleGroupAddressView(fingerprint); await address.stopHosting(); }
  }

  /**
   * While this PC runs the group's agent it keeps confirming, over the pinned group channel, that it still holds the
   * hosting lease. Every confirmation is also contact the relay records, and the owner may only take the world over
   * after STUCK_HOST_TIMEOUT_MS without contact. So when this PC cannot confirm its lease for `groupLeaseGraceMs`
   * (at most half that window) it stops the agent and deletes the key, well before any other PC may start it. When
   * the relay names another holder (or refuses this PC), the agent stops at once. Minecraft itself keeps running;
   * the address comes back only after a fresh confirmation that this PC still holds the lease.
   */
  private groupLease?: GroupLease;

  private armGroupLease(serverId: string, fingerprint: string, confirmedAt: number): void {
    this.disarmGroupLease();
    const lease: GroupLease = { serverId, fingerprint, confirmedAt, probing: false, state: 'running', action: Promise.resolve() };
    this.groupLease = lease;
    const current = () => this.groupLease === lease;
    const schedule = () => {
      clearTimeout(lease.deadline);
      const left = Math.max(0, this.groupLeaseGraceMs - (performance.now() - lease.confirmedAt));
      lease.deadline = setTimeout(() => { void release('lost'); }, left);
      lease.deadline.unref?.();
    };
    const release = (why: 'lost' | 'revoked'): Promise<void> => {
      if (!current() || lease.state === 'revoked' || (lease.state === 'lost' && why === 'lost')) return lease.action;
      const wasRunning = lease.state === 'running';
      lease.state = why;
      clearTimeout(lease.deadline);
      if (!wasRunning) return lease.action;
      lease.action = lease.action.then(() => this.releaseGroupAgent(lease, why));
      return lease.action;
    };
    const probe = async () => {
      if (lease.probing || !current()) return;
      lease.probing = true;
      // Contact is recorded by the relay while the request is in flight; counting from its start is conservative.
      const startedAt = performance.now();
      try {
        const relay = this.saved.peers.find((entry) => entry.fingerprint === fingerprint);
        if (!relay) { await release('revoked'); return; }
        let status: RelayStatus | null;
        try { status = await relayStatus(this.identity, relay); }
        catch (error) {
          // A relay that answers but refuses (removed, disbanded, untrusted) is not a lease; a silent one is unknown.
          if (/^Relay refused|untrusted|Invite required|disband/i.test(String((error as Error)?.message ?? error))) await release('revoked');
          return;
        }
        if (!current()) return;
        if (status?.state !== 'transferred' || status.owner !== this.identity.fingerprint) { await release('revoked'); return; }
        lease.confirmedAt = Math.max(lease.confirmedAt, startedAt);
        if (lease.state === 'running') { schedule(); return; }
        if (lease.state === 'lost' && !this.busy && this.process?.pid && this.activeServer()?.id === serverId) {
          lease.action = lease.action.then(async () => {
            const server = this.saved.servers.find((entry) => entry.id === serverId);
            if (!current() || lease.state !== 'lost' || this.busy || !this.process?.pid || !server) return;
            this.log('Contact with the group is back and this PC still holds the world, so the group’s public address is starting here again.', serverId);
            // One attempt per loss: a failure is logged once and the address stays off until the next Start.
            if (!await this.startGroupSharedAddress(server) && current()) lease.state = 'revoked';
          });
          await lease.action;
        }
      } finally { lease.probing = false; }
    };
    schedule();
    lease.check = setInterval(() => { void probe().catch(() => undefined); }, this.groupLeaseCheckMs);
    lease.check.unref?.();
  }

  private disarmGroupLease(): void {
    const lease = this.groupLease;
    if (!lease) return;
    this.groupLease = undefined;
    clearInterval(lease.check);
    clearTimeout(lease.deadline);
  }

  private async releaseGroupAgent(lease: GroupLease, why: 'lost' | 'revoked'): Promise<void> {
    const address = this.groupAddresses.get(lease.fingerprint);
    this.staleGroupAddressView(lease.fingerprint);
    try {
      await address?.stopHosting();
      this.log(why === 'lost'
        ? `This PC could not reach the group’s host PC for ${Math.round(this.groupLeaseGraceMs / 1000)} seconds, so it stopped publishing the group’s public address and deleted its key, before any other PC may take hosting over. Minecraft keeps running here; the address comes back if contact returns while this PC still holds the world.`
        : 'The group says this PC no longer holds the world, so this PC stopped publishing the group’s public address and deleted its key.', lease.serverId);
    } catch (error) {
      this.log('The group’s playit agent could not be stopped on this PC: ' + String((error as Error)?.message ?? error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 300) + ' Press Stop before anyone else hosts.', lease.serverId);
    }
  }

  // ---------------------------------------------------------------- removing a group's address from playit.gg

  /** Groups whose address playit no longer has (its agent or tunnel was deleted on playit.gg), found while hosting. */
  private readonly groupAddressGone = new Set<string>();
  private cleanupJobs?: PlayitCleanupJobs;

  private playitCleanup(): PlayitCleanupJobs | null {
    const deps = this.options.groupAddress;
    if (!deps) return null;
    return this.cleanupJobs ??= new PlayitCleanupJobs(this.root, { vault: deps.vault, api: deps.api, pollMs: deps.pollMs });
  }

  /** Retry the playit.gg removals that could not finish earlier (playit was unreachable). Safe to call any time. */
  async retryPlayitCleanup(): Promise<{ removed: number; waiting: number }> {
    const jobs = this.playitCleanup();
    return jobs ? jobs.run() : { removed: 0, waiting: 0 };
  }

  /**
   * The group's address and key, fetched before its owner closes the group or deletes its world on this PC (after a
   * group closes nobody can get the key any more). Only for the group owner, and only when the group has an address;
   * null otherwise. Throws when the group can't be asked.
   */
  private async groupAddressToRemove(fingerprint: string): Promise<{ record: SharedAddressRecord; key: string } | null> {
    if (!this.options.groupAddress) return null;
    const peer = this.saved.peers.find((entry) => entry.fingerprint === fingerprint);
    if (!peer) return null;
    // Only a confirmed owner ever removes the group's address: when the group can't say who owns it, nothing is claimed.
    const owner = await relayFriends(this.identity, peer).then((friends) => friends.owner, () => null);
    if (owner !== this.identity.fingerprint) return null;
    if (!(await relaySharedAddress(this.identity, peer)).configured) return null;
    return relaySharedAddressKey(this.identity, peer);
  }

  /** Remove the group's address from playit.gg now; when playit can't be reached, the saved removal is retried later. */
  private async removeGroupAddressFromPlayit(taken: { record: SharedAddressRecord; key: string }): Promise<'removed' | 'pending'> {
    const jobs = this.playitCleanup()!;
    const { removed } = await jobs.run(await jobs.add(taken.record, taken.key));
    this.log(removed ? 'The group’s address was removed from playit.gg.' : 'The group’s address could not be removed from playit.gg yet (playit can’t be reached). Seed Hosting keeps trying.');
    return removed ? 'removed' : 'pending';
  }

  /** Leaving or being removed from the group deletes this PC's every copy of the group credential. */
  private async purgeGroupAddress(fingerprint: string): Promise<void> {
    if (this.groupLease?.fingerprint === fingerprint) this.disarmGroupLease();
    const address = this.groupAddresses.get(fingerprint);
    this.groupAddresses.delete(fingerprint);
    this.groupAddressViews.delete(fingerprint);
    this.groupAddressConfigured.delete(fingerprint);
    try { await address?.purge(); }
    catch { /* the folder removal below still runs; a stale credential is never used */ }
    await rm(groupAddressDir(this.root, fingerprint), { recursive: true, force: true });
  }

  /**
   * At startup nothing is hosting yet, so no group key may be on this PC: delete leftovers of a hosting session
   * that never finished cleanly and anything kept for a group this PC no longer belongs to. Only the owner's
   * approved-but-unsaved setup for a current group is kept, so setting up never needs a second playit approval.
   */
  private async sweepGroupAddresses(): Promise<void> {
    const base = path.join(this.root, 'group-address');
    let names: string[];
    try { names = await readdir(base); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    const groups = new Map<string, string>();
    for (const fingerprint of [...this.saved.servers.map((entry) => entry.group?.fingerprint), ...this.saved.pendingGroups.map((entry) => entry.fingerprint)]) {
      if (fingerprint && fingerprintOK(fingerprint)) groups.set(path.basename(groupAddressDir(this.root, fingerprint)), fingerprint);
    }
    for (const name of names) {
      const fingerprint = groups.get(name);
      if (!fingerprint) { await rm(path.join(base, name), { recursive: true, force: true }); continue; }
      const address = new GroupSharedAddress(this.root, fingerprint, this.options.groupAddress ?? ({} as SharedAddressDeps));
      const stored = await address.read().catch(() => null);
      if (!stored || stored.hosting) await address.forget();
    }
  }

  onEvent(listener: (event: AppPushEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => { this.eventListeners.delete(listener); };
  }

  private emitEvent(event: AppPushEvent): void {
    for (const listener of this.eventListeners) {
      try { listener(event); } catch { /* Listener errors must never affect core state. */ }
    }
  }

  private emitStateEvent(): void {
    this.emitEvent({
      type: 'state',
      serverId: this.saved.activeServerId,
      serverState: this.process?.state ?? 'offline',
      busy: this.busy,
    });
  }

  private setBusy(value: string | null): void {
    if (this.busy === value) return;
    this.busy = value;
    this.emitStateEvent();
  }

  private get logs(): string[] {
    const out: string[] = [];
    for (const [id, ring] of this.serverLogRings) {
      for (const line of ring.toArray()) out.push('[' + id + '] ' + line);
    }
    return out;
  }

  private log(line: string, targetServerId?: string): void {
    // Console output is per server: switching servers must never blend two worlds' logs.
    const id = targetServerId ?? this.saved.activeServerId ?? 'app';
    const bounded = line.slice(0, 16384);
    let ring = this.serverLogRings.get(id);
    if (!ring) {
      ring = new LogRingBuffer(1000);
      this.serverLogRings.set(id, ring);
    }
    ring.push(bounded);
    this.emitEvent({ type: 'log', serverId: id, line: bounded });
    this.queueHostConsoleLine(id, bounded);
  }

  private serverLogs(id: string): string[] {
    return this.serverLogRings.get(id)?.toArray() ?? [];
  }

  /** Empty one world's console (what the window shows). Server log files on disk are never touched. */
  private clearServerLogs(id: string): void {
    this.serverLogRings.delete(id);
    this.emitEvent({ type: 'log-clear', serverId: id });
  }

  /** The console's Clear button: works any time, running or not, and changes nothing else. */
  async clearConsole(serverId: string): Promise<void> {
    if (!this.saved.servers.some(server => server.id === serverId)) throw new Error('Unknown server');
    this.clearServerLogs(serverId);
  }

  /** Atomically replace state.json: write and flush a temporary, rename it, then flush the directory entry. */
  private async persist(): Promise<void> {
    // Last line of defence: never durably replace state.json with a shape `open()` would refuse.
    if (this.saved.servers.length > MAX_LIBRARY_SERVERS || this.saved.pendingGroups.length > MAX_PENDING_GROUPS) {
      throw new Error('Refusing to save a library beyond its supported size; nothing was written.');
    }
    const file = path.join(this.root, 'state.json');
    const temporary = `${file}.${randomUUID()}.tmp`;
    const handle = await open(temporary, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify(this.saved)); await handle.sync(); }
    finally { await handle.close(); }
    try { await rename(temporary, file); }
    finally { await rm(temporary, { force: true }); }
    await syncDirectory(this.root);
  }

  private async fenceUnexpectedExit(): Promise<void> {
    while (this.unexpectedExit) {
      const ledger = this.unexpectedExit;
      this.unexpectedExit = undefined;
      try { await ledger.markUncertain(); }
      catch (error) { this.unexpectedExit = ledger; throw error; }
    }
  }

  /** One operation at a time. An unexpected server exit is fenced before the operation starts and before it releases. */
  private async operation<T>(name: string, work: (token: symbol) => Promise<T>): Promise<T> {
    // A background hand-back check takes a few seconds at most: a click made meanwhile waits for it instead of failing.
    if (this.busy && this.handbackRun && name !== 'groupHandback') await this.handbackRun;
    if (this.busy) throw new Error('An operation is already in progress');
    // Someone is using the app: the background hand-back check looks again at the next tick instead of after a long wait.
    if (name !== 'groupHandback') this.handbackBackoff.clear();
    this.setBusy(name);
    const token = Symbol(name);
    this.operationToken = token;
    try {
      await this.fenceUnexpectedExit();
      // No operation may run against a half-installed world. A claim acknowledges ownership before its own folder is
      // copied, so finish that copy first — from the published replica, never from the network.
      const pending = this.activeServer();
      if (pending?.installPending) await this.ensureInstalled(pending);
      return await work(token);
    } finally {
      try { await this.fenceUnexpectedExit(); }
      finally { this.operationToken = undefined; this.setBusy(null); }
    }
  }

  // ---------------------------------------------------------------- selected-server dashboard

  private selectedServer(id: string): SavedServer {
    if (!isServerId(id) || this.requireActive().id !== id) throw new Error('The selected server changed. Refresh before continuing.');
    return this.requireActive();
  }

  private samplePlayers(serverId: string, port: number, pid: number): Promise<MinecraftStatusResult> {
    const identity = `${pid}:${port}`, existing = this.playerSamples.get(serverId);
    if (existing?.identity === identity && Date.now() - existing.at < PLAYER_SAMPLE_REUSE_MS) return existing.pending;
    // Bounded cache; process stop/start explicitly invalidates it. No remote/public probes.
    if (this.playerSamples.size > this.saved.servers.length) this.playerSamples.clear();
    const entry = { identity, at: Date.now(), pending: queryLocalMinecraft(port) };
    this.playerSamples.set(serverId, entry);
    return entry.pending;
  }

  /** A narrow memory range for this world on this PC: its server type, mods, max players and view distance. */
  private async memoryAdviceFor(server: SavedServer, settings: Record<string, unknown>): Promise<MemoryAdvice | null> {
    const target = await modTarget(server.serverDir, await readModIndex(server.serverDir));
    const mods = target.loader ? await listMods(server.serverDir, 'server', target.loader).catch(() => []) : [];
    const number = (value: unknown) => typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : null;
    return adviseMemory({ totalMiB: systemMemoryMiB(), freeMiB: Math.floor(freemem() / 1048576), loader: target.loader ?? 'vanilla',
      modCount: mods.length, modBytes: mods.reduce((sum, mod) => sum + mod.size, 0), maxPlayers: number(settings['max-players']), viewDistance: number(settings['view-distance']) });
  }

  async getServerDashboard(id: string) {
    const server = this.selectedServer(id);
    const sampledProcess = this.process;
    const sampledState = sampledProcess?.state;
    const sampledPid = sampledProcess?.pid;
    const assertCurrent = () => {
      if (this.selectedServer(id) !== server) throw new Error('The selected server changed. Refresh before continuing.');
      if (this.process !== sampledProcess || this.process?.state !== sampledState || this.process?.pid !== sampledPid) throw new Error('Server process changed during dashboard sampling. Refresh before continuing.');
    };
    let settings = {};
    let settingsError: string | null = null;
    try { settings = readServerProperties((await readManagedText(this.root, server.serverDir, 'server.properties', false)).text); }
    catch (error) { settingsError = String((error as Error).message).slice(0, 300); }
    const playerLists = await readServerPlayerLists(server.serverDir).catch(() => ({ whitelist: [], ops: [], banned: [], known: [] }));
    const hostingPrefs = this.serverHostingPrefs(id);
    const crashAutoRestart = this.crashAutoRestartState(id);
    const lastCrash = this.lastCrashByServer.get(id) ?? null;
    const memoryAdvice = await this.memoryAdviceFor(server, settings).catch(() => null);
    const overview = await this.overviewFor(server, settings).catch(() => null);
    assertCurrent();
    if (sampledState === 'running' && sampledPid !== undefined) {
      const performancePending = this.metrics.sample(sampledPid);
      let players: { online: number | null; max: number | null; sample: Array<{ name: string; id?: string }>; error: string | null };
      try {
        const port = await readServerPort(server.serverDir);
        assertCurrent();
        players = await this.samplePlayers(server.id, port, sampledPid);
      }
      catch { players = { online: null, max: null, sample: [], error: 'Minecraft server status unavailable' }; }
      if (players.online === 0 && players.max === null && players.error === null) players = { online: null, max: null, sample: [], error: 'Minecraft status is unavailable: the running process is not accepting loopback status requests.' };
      const liveMap = this.livePlayersByServer.get(server.id);
      if (liveMap && liveMap.size > 0) {
        const merged = new Map<string, { name: string; id?: string }>();
        for (const p of players.sample) merged.set(p.name.toLowerCase(), { ...p });
        for (const [k, lp] of liveMap) {
          const prev = merged.get(k);
          if (!prev) merged.set(k, { ...lp });
          else if (!prev.id && lp.id) prev.id = lp.id;
        }
        players = {
          online: Math.max(players.online ?? 0, merged.size),
          max: players.max ?? (typeof (settings as Record<string, unknown>)['max-players'] === 'number' ? (settings as Record<string, unknown>)['max-players'] as number : null),
          sample: [...merged.values()],
          error: null,
        };
      }
      const raw = await performancePending;
      assertCurrent();
      // CPU as the server's share of the whole PC (0..100), the same number the Performance tab and group viewers get.
      const performance = { ...raw, cpuPercent: serverCpuShare(raw.cpuPercent, this.machineCores()), memoryMaxMiB: this.launchHeapOf(sampledProcess) };
      return { serverId: id, state: sampledState, performance, players, playerLists, overview,
        tickHealth: this.tickHealth.snapshot(true), hostingPrefs, crashAutoRestart, lastCrash, memoryAdvice,
        settings, settingsError, schedules: this.schedules.filter(job => job.serverId === id).map(job => ({ ...job })), scheduleError: this.scheduleError, logs: this.serverLogs(id) };
    }
    return { serverId: id, state: this.process?.state ?? 'offline',
      performance: { pid: null, cpuPercent: null, memoryMiB: null, uptimeSeconds: null, sampledAt: Date.now(), error: 'Server is not running' },
      players: { online: null, max: null, sample: [], error: 'Server is not running' },
      playerLists, overview, tickHealth: this.tickHealth.snapshot(false), hostingPrefs, crashAutoRestart, lastCrash, memoryAdvice,
      settings, settingsError, schedules: this.schedules.filter(job => job.serverId === id).map(job => ({ ...job })), scheduleError: this.scheduleError, logs: this.serverLogs(id) };
  }

  private clearLivePlayers(serverId: string): void {
    const had = (this.livePlayersByServer.get(serverId)?.size ?? 0) > 0;
    this.livePlayersByServer.delete(serverId);
    this.recentUuidByServer.delete(serverId);
    if (had) this.emitEvent({ type: 'players', serverId, online: [] });
  }

  private ingestPlayerLog(serverId: string, line: string): void {
    const ev = parsePlayerLogLine(line);
    if (!ev) return;
    if (ev.kind === 'uuid') {
      let uuids = this.recentUuidByServer.get(serverId);
      if (!uuids) { uuids = new Map(); this.recentUuidByServer.set(serverId, uuids); }
      uuids.set(ev.name.toLowerCase(), ev.uuid);
      if (uuids.size > 200) { const first = uuids.keys().next().value; if (first) uuids.delete(first); }
      return;
    }
    let live = this.livePlayersByServer.get(serverId);
    if (!live) { live = new Map(); this.livePlayersByServer.set(serverId, live); }
    const key = ev.name.toLowerCase();
    if (ev.kind === 'join') {
      this.emptySince=null;
      if (!live.has(key) && this.process?.state==='running' && this.activeServer()?.id===serverId) {
        for (const job of this.schedules) {
          if (!job.enabled || job.action!=='welcome' || job.serverId!==serverId || this.scheduleError) continue;
          const seen=`${serverId}:${job.id}:${key}`;
          if (job.firstOnly && this.greeted.has(seen)) continue;
          try {
            this.process.sendCommand(welcome(job.command!,ev.name));
            if (job.firstOnly) { this.greeted.add(seen); void this.saveGreetings().catch(()=>this.log('Could not save welcome history.',serverId)); }
            this.log(`Welcome sent to ${ev.name}.`,serverId);
          } catch { this.log('Could not send the welcome message.',serverId); }
        }
      }
      const uuid = this.recentUuidByServer.get(serverId)?.get(key);
      live.set(key, uuid ? { name: ev.name, id: uuid } : { name: ev.name });
      this.emitEvent({ type: 'players', serverId, online: [...live.values()] });
    } else if (ev.kind === 'leave') {
      if (live.delete(key)) {
        this.emitEvent({ type: 'players', serverId, online: [...live.values()] });
      }
    }
  }

  private async dirBytes(dir: string, budget = { left: 4000 }): Promise<number> {
    if (budget.left <= 0) return 0;
    let total = 0;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return 0; }
    for (const entry of entries) {
      if (budget.left <= 0) break;
      budget.left--;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) total += await this.dirBytes(full, budget);
      else if (entry.isFile()) {
        try { total += (await lstat(full)).size; } catch { /* skip unreadable */ }
      }
    }
    return total;
  }

  private async overviewFor(server: SavedServer, settings: Record<string, unknown>) {
    let lastBackupAt: number | null = null;
    let lastBackupBytes: number | null = null;
    if (server.snapshotId) {
      try {
        const snapFile = path.join(server.storeDir, 'snapshots', `${server.snapshotId}.json`);
        const info = await lstat(snapFile);
        if (info.isFile() && !info.isSymbolicLink()) {
          lastBackupAt = Math.round(info.mtimeMs);
          const manifest = await loadManifest(server.storeDir, server.snapshotId);
          lastBackupBytes = manifest.files.reduce((sum, f) => sum + f.size, 0);
        }
      } catch { /* no snapshot manifest readable */ }
    }
    const target = await modTarget(server.serverDir, await readModIndex(server.serverDir).catch(() => undefined)).catch(() => ({ loader: null, gameVersion: null, detected: false }));
    const cached = this.overviewCache.get(server.id);
    let worldBytes: number | null;
    let loaderVersion: string | null;
    if (cached && Date.now() - cached.at < 15_000) {
      worldBytes = cached.worldBytes;
      loaderVersion = cached.loaderVersion;
    } else {
      const levelName = typeof settings['level-name'] === 'string' && /^[A-Za-z0-9._ -]{1,64}$/.test(settings['level-name']) ? settings['level-name'] : 'world';
      const worldDirs = [levelName, `${levelName}_nether`, `${levelName}_the_end`];
      let bytes = 0;
      const budget = { left: 4000 };
      for (const wd of worldDirs) bytes += await this.dirBytes(path.join(server.serverDir, wd), budget);
      worldBytes = bytes > 0 ? bytes : lastBackupBytes;
      loaderVersion = await this.detectLoaderVersion(server.serverDir, target.loader);
      this.overviewCache.set(server.id, { at: Date.now(), worldBytes, loaderVersion });
    }
    return {
      lastBackupAt,
      lastBackupBytes,
      worldBytes,
      loader: target.loader,
      loaderVersion,
      gameVersion: target.gameVersion,
    };
  }

  private async detectLoaderVersion(serverDir: string, loader: string | null): Promise<string | null> {
    try {
      if (loader === 'fabric') {
        const libs = await readdir(path.join(serverDir, 'libraries', 'net', 'fabricmc', 'fabric-loader')).catch(() => []);
        const ver = libs.find((name) => /^\d+\.\d+(?:\.\d+)?/.test(name));
        if (ver) return ver;
      } else if (loader === 'quilt') {
        const libs = await readdir(path.join(serverDir, 'libraries', 'org', 'quiltmc', 'quilt-loader')).catch(() => []);
        const ver = libs.find((name) => /^\d+\.\d+(?:\.\d+)?/.test(name));
        if (ver) return ver;
      } else if (loader === 'neoforge') {
        const libs = await readdir(path.join(serverDir, 'libraries', 'net', 'neoforged', 'neoforge')).catch(() => []);
        const ver = libs.find((name) => /^\d+\.\d+(?:\.\d+)?/.test(name));
        if (ver) return ver;
      } else if (loader === 'forge') {
        const libs = await readdir(path.join(serverDir, 'libraries', 'net', 'minecraftforge', 'forge')).catch(() => []);
        const ver = libs.find((name) => /^\d+\.\d+/.test(name));
        if (ver) return ver.split('-')[1] ?? ver;
      }
    } catch { /* best-effort only */ }
    return null;
  }

  async isOnlineMode(id: string): Promise<boolean> {
    const server = this.selectedServer(id);
    try {
      const { text } = await readManagedText(this.root, server.serverDir, 'server.properties', false);
      return !/^\s*online-mode\s*=\s*false\s*$/im.test(text);
    } catch {
      return true;
    }
  }

  async resolveServerFolder(id: string): Promise<string> {
    const server = this.selectedServer(id);
    const folder = await resolveServerPath(this.root, server.serverDir, '', true);
    if (this.selectedServer(id) !== server) throw new Error('The selected server changed. Refresh before continuing.');
    return folder;
  }

  // ---------------------------------------------------------------- where a server's files live

  /** Where this server's folder and backup store live, and which folder the user chose (null = default). */
  private locationView(server: SavedServer): { folder: string; storeFolder: string; chosenFolder: string | null; isDefault: boolean } {
    const chosen = chosenFolderOf(this.root, server.serverDir);
    return { folder: server.serverDir, storeFolder: server.storeDir, chosenFolder: chosen ?? null, isDefault: chosen === null };
  }

  /** All configured off-PC backup mirror folders across the library, to prevent circular/nested server moves. */
  private allMirrorDirs(): string[] {
    return Object.values(this.hostingPrefs.servers).map(prefs => prefs.backupMirrorDir).filter((dir): dir is string => typeof dir === 'string' && dir.length > 0);
  }

  /** All snapshot root IDs belonging to `server` (current, ledger, pinned, manual, released). */
  private async serverSnapshotRoots(server: SavedServer): Promise<string[]> {
    const roots = [server.snapshotId];
    try {
      const state = await new OwnershipLedger(server.ledgerFile, this.identity.fingerprint).statusOrNull();
      if (state?.snapshotId) roots.push(state.snapshotId);
      if (state?.offer?.snapshotId) roots.push(state.offer.snapshotId);
    } catch { /* readable roots still included */ }
    const prefs = this.serverHostingPrefs(server.id);
    roots.push(...prefs.pinnedSnapshots, ...prefs.manualSnapshots, ...prefs.releasedSnapshots);
    return [...new Set(roots)];
  }

  /** A new folder for another copy of this server, next to its current one (in the folder the user keeps it in). */
  private newServerDirBeside(server: SavedServer): string {
    const container = chosenFolderOf(this.root, server.serverDir) === undefined ? defaultServerContainer(this.root) : path.dirname(path.resolve(server.serverDir));
    return path.join(container, randomUUID());
  }

  /** A folder the user picked, checked against this library. Refusals are plain sentences ending in what to do. */
  private async checkLocation(folder: unknown): Promise<string> {
    try { return await checkServerLocation(this.root, folder, this.saved.servers, { mirrorDirs: this.allMirrorDirs(), profile: this.identity.fingerprint }); }
    catch (error) {
      if (error instanceof ServerLocationError) throw new Error(error.message + ' Nothing was changed.');
      throw error;
    }
  }

  /** What the location prompt shows first: Seed Hosting's own folder and the last folder the user chose, with free space. */
  async serverLocationDefaults(): Promise<{ defaultFolder: string; defaultFreeBytes: number | null; last: ServerLocationView | null }> {
    const last = await readLastLocation(this.root);
    return { defaultFolder: defaultServerContainer(this.root), defaultFreeBytes: await freeBytesAt(this.root), last: last ? await this.inspectServerLocation(last) : null };
  }

  /** Check a folder for server files without changing anything: its free space, or the plain reason it can't be used. */
  async inspectServerLocation(folder: string, options: { serverId?: string | null } = {}): Promise<ServerLocationView> {
    try {
      const real = await checkServerLocation(this.root, folder, this.saved.servers, { mirrorDirs: this.allMirrorDirs(), profile: this.identity.fingerprint });
      const serverFolder = serverContainerFor(this.root, real);
      const storeFolder = storeContainerFor(this.root, real);
      let problem: string | null = null;
      if (options.serverId) {
        const target = this.saved.servers.find(entry => entry.id === options.serverId);
        if (target && samePath(path.dirname(path.resolve(target.serverDir)), serverFolder) &&
            samePath(path.dirname(path.resolve(target.storeDir)), storeFolder)) {
          problem = 'This server’s files are already in that folder.';
        }
      }
      if (!problem && (pathTooLong(path.join(serverFolder, randomUUID()), null) || pathTooLong(path.join(storeFolder, newStoreFolderId()), STORE_LONGEST_RELATIVE))) {
        problem = PATH_TOO_LONG;
      }
      return { folder: real, serverFolder, freeBytes: await freeBytesAt(real), problem };
    } catch (error) {
      if (!(error instanceof ServerLocationError)) throw error;
      return { folder: String(folder), serverFolder: '', freeBytes: null, problem: error.message };
    }
  }

  /** Location defaults plus the shared group world's size (when reachable) for the pre-download location prompt. */
  async sharedInstallLocationInfo(fingerprint: string): Promise<SharedInstallLocationInfo> {
    if (!fingerprintOK(fingerprint)) throw new Error('Invalid hosting group');
    const defaults = await this.serverLocationDefaults();
    const pending = this.saved.pendingGroups.find(entry => entry.fingerprint === fingerprint);
    const peer = this.saved.peers.find(entry => entry.fingerprint === fingerprint);
    const groupName = pending?.relayName ?? peer?.name ?? 'Shared world';
    const reserveBytes = this.options.serverMoveReserveBytes ?? 1024 ** 3;
    let worldBytes: number | null = null;
    if (peer) {
      try {
        const status = await Promise.race([
          this.reachRelay(peer, ''),
          new Promise<null>(resolve => setTimeout(() => resolve(null), 3000).unref()),
        ]);
        if (status && typeof status.worldBytes === 'number' && Number.isSafeInteger(status.worldBytes) && status.worldBytes >= 0) {
          worldBytes = status.worldBytes;
        }
      } catch { /* unreachable relay does not block opening the location prompt; download itself checks again */ }
    }
    // A first install stores both the verified backup snapshot and the working server folder on the destination drive.
    const requiredBytes = worldBytes !== null ? worldBytes * 2 : null;
    return { ...defaults, worldBytes, requiredBytes, reserveBytes, groupName };
  }

  /** Read-only summary for the Files tab's "Change location…" dialog: current paths, total size, defaults, and any blocker. */
  async serverMoveInfo(id: string): Promise<ServerMoveInfo> {
    const server = this.selectedServer(id);
    const defaults = await this.serverLocationDefaults();
    const reserveBytes = this.options.serverMoveReserveBytes ?? 1024 ** 3;
    const loc = this.locationView(server);
    let blocker: string | null = null;
    if (this.process?.pid) blocker = 'Stop the server before moving its files.';
    else if (server.installPending) blocker = 'This server is still being set up on this PC. Wait for it to finish, then move its files.';
    else {
      const ownership = await this.ledger().statusOrNull().catch(() => undefined);
      if (!ownership) blocker = 'This server’s ownership record can’t be read, so its files can’t be moved safely right now.';
      else if (ownership.state === 'hosting') blocker = 'Stop the server before moving its files.';
      else if (ownership.state === 'uncertain') blocker = 'Seed Hosting isn’t sure the server stopped cleanly. Press Confirm stopped & recover at the top of its page first, then move its files.';
      else if (ownership.state === 'offered' || ownership.offer) blocker = 'This world is being handed to another PC right now. Try again when that finishes.';
      else if (ownership.state === 'transferred' && !(server.group && ownership.owner === server.group.fingerprint)) {
        blocker = 'This world isn’t held by this PC right now. Take it back before moving its files.';
      }
    }
    let worldBytes: number | null = null;
    try {
      const folderScan = await scanServerFolder(server.serverDir);
      const storeShared = samePath(server.storeDir, sharedDefaultStore(this.root)) ||
        this.saved.servers.some(other => other.id !== server.id && samePath(other.storeDir, server.storeDir));
      const storePlan = await scanServerStore(server.storeDir, await this.serverSnapshotRoots(server), !storeShared);
      worldBytes = folderScan.bytes + storePlan.bytes;
    } catch { worldBytes = null; }
    const last = defaults.last ? await this.inspectServerLocation(defaults.last.folder, { serverId: server.id }) : null;
    return {
      serverId: server.id, serverName: server.name, serverDir: server.serverDir, storeDir: server.storeDir,
      chosenFolder: loc.chosenFolder, isDefault: loc.isDefault,
      defaultFolder: defaults.defaultFolder, defaultFreeBytes: defaults.defaultFreeBytes,
      last, worldBytes, reserveBytes, blocker,
    };
  }

  /** The `Seed Hosting servers` folder a shared world is installed into, checked before anything is downloaded. */
  private async sharedInstallContainer(location: string | null | undefined): Promise<string | undefined> {
    if (location === undefined) return undefined;
    if (location === null) { await writeLastLocation(this.root, null).catch(() => undefined); return undefined; }
    const real = await this.checkLocation(location);
    const container = serverContainerFor(this.root, real);
    const storeContainer = storeContainerFor(this.root, real);
    if (pathTooLong(path.join(container, randomUUID()), null) || pathTooLong(path.join(storeContainer, newStoreFolderId()), STORE_LONGEST_RELATIVE)) {
      throw new Error(PATH_TOO_LONG + ' Nothing was changed.');
    }
    await this.claimContainer(container);
    await writeLastLocation(this.root, real).catch(() => undefined);
    return container;
  }

  /** Mark a chosen location's “Seed Hosting servers” folder as this profile's. Another profile's folder is refused. */
  private async claimContainer(container: string): Promise<void> {
    try { await claimServerContainer(container, this.identity.fingerprint); }
    catch (error) {
      if (error instanceof ServerLocationError) throw new Error(error.message + ' Nothing was changed.');
      throw error;
    }
  }

  /** Remove or prune the old backup store after a server has switched to its new store. */
  private async cleanOldServerStore(fromStore: string, movedSnapshots: readonly string[]): Promise<{ removed: boolean; leftover: string | null }> {
    const resolved = path.resolve(fromStore);
    const stillUsed = this.saved.servers.some(entry => samePath(entry.storeDir, resolved));
    if (!stillUsed && isDedicatedStoreDir(this.root, resolved)) {
      try {
        await rm(resolved, { recursive: true, force: true });
        await tidyEmptyStoreContainer(this.root, path.dirname(resolved));
        return { removed: true, leftover: null };
      } catch (error) {
        return { removed: false, leftover: `The old backup folder in ${resolved} couldn’t be deleted yet (${String((error as NodeJS.ErrnoException).code ?? (error as Error).message)}). It isn’t used any more; you can delete it later.` };
      }
    }
    if (samePath(resolved, sharedDefaultStore(this.root)) || stillUsed) {
      // Other servers (or a claim still being set up) use this store: only the moved server's own revisions go, and
      // only those no other server's history still reaches. A pending claim keeps everything for its recovery; a joined
      // group whose world isn't downloaded yet has no history here and doesn't block this.
      if (this.saved.activation) {
        this.log('The moved server’s old backups were left in Seed Hosting’s folder while a shared world is being set up; Clean up removes them later.');
        return { removed: false, leftover: null };
      }
      try {
        const protectedRoots: string[] = [];
        for (const entry of this.saved.servers) {
          if (samePath(entry.storeDir, resolved)) protectedRoots.push(...await this.serverSnapshotRoots(entry));
        }
        await removeMovedFromSharedStore(resolved, movedSnapshots, protectedRoots);
        return { removed: true, leftover: null };
      } catch (error) {
        // Tidying the old store never fails a move that already finished.
        this.log('The moved server’s old backups could not be tidied from ' + resolved + ' yet: ' + String((error as Error).message).slice(0, 200));
        return { removed: false, leftover: null };
      }
    }
    return { removed: false, leftover: null };
  }

  /**
   * Remove old copies in a `Seed Hosting servers` folder: server folders no library entry uses, and install staging that
   * was clearly abandoned. Anything that is not one of this app's own folders is left alone. Returns how many went.
   */
  private async sweepServerContainer(container: string): Promise<number> {
    if (!samePath(container, defaultServerContainer(this.root)) && !await ownsContainer(container, this.identity.fingerprint)) return 0;
    let names: string[];
    try { names = await readdir(container); } catch { return 0; }
    const inUse = this.saved.servers.map(entry => entry.serverDir);
    let removed = 0;
    for (const name of names) {
      const dir = path.join(container, name);
      const info = await lstat(dir).catch(() => null);
      if (!info || info.isSymbolicLink() || !info.isDirectory()) continue;
      const staging = name.startsWith('.seedhost-staging-') || name.startsWith('.seedhost-previous-');
      if (staging ? Date.now() - info.mtimeMs <= 10 * 60 * 1000 : !isServerFolderName(name)) continue;
      if (inUse.some(used => samePath(used, dir))) continue;
      try { await rm(dir, { recursive: true }); removed++; } catch { /* in use; the next clean up retries */ }
    }
    // Backup folders no server uses: what a shared download left when the app closed before it finished. Every caller
    // holds the operation lock, so no download or move is writing here; anything touched in the last ten minutes and
    // anything a pending move names is still left alone.
    const backups = path.join(container, SERVER_BACKUPS_FOLDER);
    const journal = await readMoveJournal(this.root).catch(() => 'invalid' as const);
    if (journal === 'invalid') return removed;
    const keep = [...this.saved.servers.map(entry => entry.storeDir), ...(journal ? [journal.fromStore, journal.toStore, journal.stagingStore] : [])];
    let stores: string[];
    try { stores = await readdir(backups); } catch { return removed; }
    for (const name of stores) {
      if (!isStoreFolderName(name)) continue;
      const dir = path.join(backups, name);
      const info = await lstat(dir).catch(() => null);
      if (!info || info.isSymbolicLink() || !info.isDirectory() || Date.now() - info.mtimeMs <= 10 * 60 * 1000) continue;
      if (keep.some(used => samePath(used, dir) || within(used, dir))) continue;
      try { await rm(dir, { recursive: true }); } catch { /* in use; the next clean up retries */ }
    }
    await tidyEmptyStoreContainer(this.root, backups);
    return removed;
  }

  /** Delete a server folder that was moved away, if it is one of this app's own copies and nothing uses it. */
  private async removeOldServerFolder(from: string): Promise<{ removed: boolean; leftover: string | null }> {
    const chosen = chosenFolderOf(this.root, from);
    if (chosen === undefined) return { removed: false, leftover: `${from} was kept, because it isn’t one of Seed Hosting’s own folders.` };
    if (this.saved.servers.some(entry => samePath(entry.serverDir, from))) return { removed: false, leftover: null };
    try { await rm(from, { recursive: true, force: true }); }
    catch (error) {
      return { removed: false, leftover: `The old copy in ${from} couldn’t be deleted yet (${String((error as NodeJS.ErrnoException).code ?? (error as Error).message)}). It isn’t used any more; Clean up removes it later, or you can delete it yourself.` };
    }
    const container = path.dirname(path.resolve(from));
    // A folder the user chose that no server lives in any more holds only old copies: they go too.
    if (typeof chosen === 'string' && !this.saved.servers.some(entry => samePath(path.dirname(path.resolve(entry.serverDir)), container))) await this.sweepServerContainer(container);
    await tidyEmptyContainer(this.root, container);
    return { removed: true, leftover: null };
  }

  private reportMove(update: Partial<ServerMoveProgress>): void {
    if (!this.serverMove) return;
    this.serverMove = { ...this.serverMove, ...update };
    const now = Date.now();
    if (update.phase || now - this.serverMoveEmittedAt >= 250) { this.serverMoveEmittedAt = now; this.emitStateEvent(); }
  }

  /**
   * Move the selected server's working folder (world, mods, settings) AND its per-server backup/snapshot history to a
   * folder the user chose, or back to Seed Hosting's own folder with `null`. Shared app data (Java runtimes, AOT cache,
   * ownership records) stays in AppData. Allowed only while stopped and held by this PC (or parked at this world's
   * group relay, changing only where this PC's copy lives). Copy -> verify every file & backup -> atomic state.json
   * switch -> clean up old copies. A journal recovers if the app quits or crashes mid-move.
   */
  async moveServerFiles(id: string, folder: string | null): Promise<ServerMoveResult> {
    this.assertStopped();
    if (folder !== null && typeof folder !== 'string') throw new Error('Choose a folder for this server’s files');
    return this.operation('moveServerFiles', async () => {
      const server = this.selectedServer(id);
      this.assertStopped();
      this.serverMove = { serverId: server.id, phase: 'checking', doneBytes: 0, totalBytes: 0, doneFiles: 0, totalFiles: 0 };
      this.emitStateEvent();
      try { return await this.moveInsideOperation(server, folder); }
      finally { this.serverMove = null; this.emitStateEvent(); }
    });
  }

  private async moveInsideOperation(server: SavedServer, folder: string | null): Promise<ServerMoveResult> {
    const unchanged = ' Nothing was changed.';
    if (server.installPending) throw new Error('This server is still being set up on this PC. Wait for it to finish, then move its files.' + unchanged);
    const ownership = await this.ledger().statusOrNull().catch(() => undefined);
    if (!ownership) throw new Error('This server’s ownership record can’t be read, so its files can’t be moved safely right now.' + unchanged);
    if (ownership.state === 'hosting') throw new Error('Stop the server before moving its files.' + unchanged);
    if (ownership.state === 'uncertain') throw new Error('Seed Hosting isn’t sure the server stopped cleanly. Press Confirm stopped & recover at the top of its page first, then move its files.' + unchanged);
    if (ownership.state === 'offered' || ownership.offer) throw new Error('This world is being handed to another PC right now. Try again when that finishes.' + unchanged);
    if (ownership.state === 'transferred' && !(server.group && ownership.owner === server.group.fingerprint)) {
      throw new Error('This world isn’t held by this PC right now. Take it back before moving its files.' + unchanged);
    }
    if (server.group) await this.assertNoUnresolvedAdmission(server.id);
    await Promise.all([assertModInstallComplete(server.serverDir), assertServerFileTransactionsComplete(server.serverDir)]);
    const from = path.resolve(server.serverDir);
    const fromStore = path.resolve(server.storeDir);
    const chosen = folder === null ? null : await this.checkLocation(folder);
    const container = serverContainerFor(this.root, chosen);
    const storeContainer = storeContainerFor(this.root, chosen);
    const alreadyInServerContainer = samePath(path.dirname(from), container);
    const alreadyInDefaultStore = chosen === null && (samePath(fromStore, sharedDefaultStore(this.root)) || samePath(path.dirname(fromStore), storeContainer));
    const alreadyInChosenStore = chosen !== null && samePath(path.dirname(fromStore), storeContainer);
    if (alreadyInServerContainer && (alreadyInDefaultStore || alreadyInChosenStore)) {
      throw new Error('This server’s files are already in that folder.' + unchanged);
    }
    if (within(container, from) || within(storeContainer, from) || within(container, fromStore) || within(storeContainer, fromStore)) {
      throw new Error('Choose a folder outside this server’s own files.' + unchanged);
    }
    const scan = await scanServerFolder(from);
    const storeShared = samePath(fromStore, sharedDefaultStore(this.root)) ||
      this.saved.servers.some(other => other.id !== server.id && samePath(other.storeDir, fromStore));
    const storePlan = await scanServerStore(fromStore, await this.serverSnapshotRoots(server), !storeShared);
    const to = path.join(container, randomUUID());
    const toStore = path.join(storeContainer, newStoreFolderId());
    if (pathTooLong(to, scan.longest) || pathTooLong(toStore, STORE_LONGEST_RELATIVE)) throw new Error(PATH_TOO_LONG + unchanged);
    const totalBytes = scan.bytes + storePlan.bytes;
    const totalFiles = scan.files.length + storePlan.fileCount;
    const reserve = this.options.serverMoveReserveBytes ?? 1024 ** 3;
    const free = await freeBytesAt(chosen ?? this.root);
    if (free !== null && free < totalBytes + reserve) {
      throw new Error(`There isn’t enough free space on that drive: this server and its backups need ${formatBytes(totalBytes)} plus ${formatBytes(reserve)} to spare, and ${formatBytes(free)} is free. Free up some space or choose another drive.` + unchanged);
    }
    const staging = path.join(container, `.seedhost-staging-${randomUUID()}`);
    const stagingStore = path.join(storeContainer, `.seedhost-staging-${randomUUID()}`);
    const movedSnapshots = storePlan.snapshots.map(s => s.id);
    if (chosen === null) await mkdir(container, { recursive: true });
    else await this.claimContainer(container);
    await mkdir(storeContainer, { recursive: true });
    await writeMoveJournal(this.root, {
      version: 2, serverId: server.id, from, to, staging, fromStore, toStore, stagingStore, movedSnapshots, startedAt: Date.now(),
    });
    let switched = false, keepCopies = false;
    try {
      this.reportMove({ phase: 'copying', totalBytes, totalFiles });
      await copyServerFolder(from, staging, scan, progress => this.reportMove(progress));
      await copyServerStore(fromStore, stagingStore, storePlan, { doneBytes: scan.bytes, doneFiles: scan.files.length }, progress => this.reportMove(progress));
      await this.options.serverMoveHooks?.afterCopy?.();
      this.reportMove({ phase: 'switching' });
      await rename(staging, to);
      await rename(stagingStore, toStore);
      // Nothing may have started a server or changed this one while its files were copied.
      this.assertStopped();
      if (this.activeServer() !== server || !samePath(server.serverDir, from) || !samePath(server.storeDir, fromStore)) {
        throw new Error('The server changed while its files were being copied.' + unchanged);
      }
      server.serverDir = to;
      server.storeDir = toStore;
      try { await this.persist(); }
      catch (error) {
        // The save may or may not have reached the disk: put the old paths back, and keep both copies (and the journal)
        // unless that is saved for certain. The next start sorts out whichever one the library points at.
        server.serverDir = from;
        server.storeDir = fromStore;
        try { await this.persist(); } catch { keepCopies = true; }
        throw error;
      }
      switched = true;
    } catch (error) {
      if (!switched && !keepCopies) {
        await rm(staging, { recursive: true, force: true }).catch(() => undefined);
        await rm(to, { recursive: true, force: true }).catch(() => undefined);
        await rm(stagingStore, { recursive: true, force: true }).catch(() => undefined);
        await rm(toStore, { recursive: true, force: true }).catch(() => undefined);
        await clearMoveJournal(this.root).catch(() => undefined);
        await tidyEmptyStoreContainer(this.root, storeContainer);
        await tidyEmptyContainer(this.root, container);
      }
      if (error instanceof ServerLocationError) throw new Error(error.message);
      throw error;
    }
    this.modDetailsCache = null;
    this.modVerificationCache.clear();
    await this.options.serverMoveHooks?.afterSwitch?.();
    this.reportMove({ phase: 'cleaning' });
    const oldStore = await this.cleanOldServerStore(fromStore, movedSnapshots);
    const old = await this.removeOldServerFolder(from);
    await clearMoveJournal(this.root);
    if (chosen !== null) await writeLastLocation(this.root, chosen).catch(() => undefined);
    const leftover = [old.leftover, oldStore.leftover].filter(Boolean).join(' ') || null;
    this.log(`Moved ${server.name}’s files and ${storePlan.snapshots.length} backup(s) (${scan.files.length} files, ${formatBytes(totalBytes)}) to ${to}. ${old.removed ? 'The old copy was deleted.' : leftover ?? ''}`.trim(), server.id);
    return {
      serverId: server.id, serverDir: to, storeDir: toStore, chosenFolder: chosen,
      files: scan.files.length, snapshots: storePlan.snapshots.length, bytes: totalBytes,
      oldFolderRemoved: old.removed, oldStoreRemoved: oldStore.removed, leftover,
    };
  }

  /**
   * Finish or undo a server-files move that the app didn't finish (it quit or crashed). The saved library decides: if it
   * already points at the new folder & store, the old copies are cleaned up; otherwise the half-made copies are removed
   * and the server stays where it was. Only folders the move itself created are ever removed.
   */
  private async recoverServerMove(): Promise<void> {
    const journal = await readMoveJournal(this.root);
    if (journal === null) return;
    if (journal === 'invalid') {
      this.log('A note about an unfinished move of a server’s files couldn’t be read, so nothing was deleted. Your servers were not changed.');
      await rename(path.join(this.root, 'server-move.json'), path.join(this.root, `server-move.unreadable-${Date.now()}.json`)).catch(() => undefined);
      return;
    }
    const server = this.saved.servers.find(entry => entry.id === journal.serverId) ?? null;
    const name = server?.name ?? 'A server';
    if (server && samePath(server.serverDir, journal.to) && samePath(server.storeDir, journal.toStore)) {
      const oldStore = await this.cleanOldServerStore(journal.fromStore, journal.movedSnapshots);
      const old = await this.removeOldServerFolder(journal.from);
      const leftover = [old.leftover, oldStore.leftover].filter(Boolean).join(' ') || '';
      this.log(`Finished moving ${name}’s files and backups to ${journal.to}. ${old.removed ? 'The old copy was deleted.' : leftover}`.trim(), server.id);
    } else {
      for (const dir of [journal.staging, journal.to]) {
        if (!this.saved.servers.some(entry => samePath(entry.serverDir, dir))) await rm(dir, { recursive: true, force: true });
      }
      for (const dir of [journal.stagingStore, journal.toStore]) {
        if (!this.saved.servers.some(entry => samePath(entry.storeDir, dir))) await rm(dir, { recursive: true, force: true });
      }
      await tidyEmptyStoreContainer(this.root, path.dirname(path.resolve(journal.toStore)));
      await tidyEmptyContainer(this.root, path.dirname(path.resolve(journal.to)));
      this.log(`The move of ${name}’s files was interrupted before it finished, so it was undone. ${server ? `Its files are still in ${server.serverDir}.` : ''}`.trim(), server?.id);
    }
    await clearMoveJournal(this.root);
  }

  async listServerFiles(id: string, relative: string) {
    const server = this.selectedServer(id);
    const result = await listManagedFiles(this.root, server.serverDir, relative);
    if (this.selectedServer(id) !== server) throw new Error('The selected server changed. Refresh before continuing.');
    return { serverId: id, ...result };
  }

  async readServerFile(id: string, relative: string) {
    const server = this.selectedServer(id);
    const result = await readManagedText(this.root, server.serverDir, relative, false);
    if (this.selectedServer(id) !== server) throw new Error('The selected server changed. Refresh before continuing.');
    return { serverId: id, ...result };
  }

  private async editableServer(id: string): Promise<SavedServer> {
    this.assertStopped();
    const server = this.selectedServer(id);
    const ownership = await new OwnershipLedger(server.ledgerFile, this.identity.fingerprint).status();
    if (ownership.state !== 'owned' || ownership.owner !== this.identity.fingerprint) throw new Error(this.notHeldHere(server, ownership));
    await assertModInstallComplete(server.serverDir);
    return server;
  }

  async writeServerFile(id: string, relative: string, text: string, expectedHash: string) {
    this.selectedServer(id);
    return this.operation('writeServerFile', token => this.editGroupWorld(token, async () => {
      const server = await this.editableServer(id);
      const result = await writeManagedText(this.root, server.serverDir, relative, text, expectedHash);
      this.log('Saved ' + relative + '. Previous bytes retained in ' + result.backupFile);
      return { serverId: id, ...result };
    }));
  }

  /** Save or remove Minecraft's 64x64 server-icon.png. Group worlds sync the icon to every member. */
  async setServerIcon(id: string, data: string | null): Promise<{ serverId: string; icon: string | null }> {
    let bytes: Buffer | null = null;
    if (data !== null) {
      if (typeof data !== 'string' || !data || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
        throw new Error('Choose a valid 64 × 64 PNG server photo.');
      }
      bytes = Buffer.from(data, 'base64');
      validateServerIcon(bytes);
    }
    this.selectedServer(id);
    return this.operation('setServerIcon', token => this.editGroupWorld(token, async () => {
      const server = await this.editableServer(id);
      await writeServerIcon(server.serverDir, bytes);
      const icon = bytes ? `data:image/png;base64,${bytes.toString('base64')}` : null;
      this.log(icon ? 'Saved server photo (server-icon.png).' : 'Removed server photo (server-icon.png).', server.id);
      return { serverId: id, icon };
    }));
  }

  async saveServerSettings(id: string, settings: unknown) {
    const patch = validateServerProperties(settings);
    this.selectedServer(id);
    return this.operation('saveServerSettings', token => this.editGroupWorld(token, async () => {
      const server = await this.editableServer(id);
      const previous = await readManagedText(this.root, server.serverDir, 'server.properties');
      const result = await writeManagedText(this.root, server.serverDir, 'server.properties', patchServerProperties(previous.text, patch), previous.hash);
      this.log('Saved Minecraft properties for ' + server.name + '. They apply on the next start.');
      return { serverId: id, ...result };
    }));
  }

  private disableScheduler(error: unknown): Error {
    this.scheduleError = 'Scheduler disabled: ' + String((error as Error).message).slice(0, 240);
    if (this.scheduleTimer) { clearInterval(this.scheduleTimer); this.scheduleTimer = undefined; }
    return new Error(this.scheduleError);
  }

  private async checkScheduleRevision(): Promise<void> {
    if (this.scheduleError) throw new Error(this.scheduleError);
    try {
      const snapshot = await readScheduleSnapshot(this.root);
      if (snapshot.revision !== this.scheduleRevision) throw new Error('Schedule metadata changed. Restore the expected revision before reopening.');
    } catch (error) { throw this.disableScheduler(error); }
  }

  private async persistSchedules(jobs: ServerSchedule[]): Promise<void> {
    try { this.scheduleRevision = await writeSchedules(this.root, jobs, this.scheduleRevision); }
    catch (error) { throw this.disableScheduler(error); }
  }

  // Carry rules in the verified world revision. Run history, login settings and permission
  // for unattended commands belong to the PC, not to an incoming world.
  private async importSchedules(server:SavedServer) {
    if (!server.group || this.scheduleError) return;
    const file=path.join(server.serverDir,'seedhost-automation.json');
    const st=await lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
    if(!st)return;
    if(!st.isFile()||st.isSymbolicLink()||st.size>256*1024)throw new Error('Invalid shared schedules file');
    const input=JSON.parse(await readFile(file,'utf8'));
    if(input.version!==1||!Array.isArray(input.jobs)||input.jobs.length>50)throw new Error('Invalid shared schedules');
    const ids=new Set<string>();
    const jobs:ServerSchedule[]=input.jobs.map((raw:unknown)=>{
      const rule=validateScheduleInput(raw);
      if(!rule.id||ids.has(rule.id))throw new Error('Invalid shared schedule id');
      ids.add(rule.id);
      const old=this.schedules.find(j=>j.id===rule.id&&j.serverId===server.id);
      const job=createSchedule(server.id,rule);
      if(job.action==='command' && (!old || old.command!==job.command || !old.enabled)) {
        job.enabled=false; job.lastOutcome='Review and enable this command on this PC.';
      }
      if(old && old.action===job.action && old.dailyTime===job.dailyTime && old.intervalMinutes===job.intervalMinutes){
        job.lastRunAt=old.lastRunAt; job.lastOutcome??=old.lastOutcome;
        if(old.nextRunAt>Date.now())job.nextRunAt=old.nextRunAt;
      }
      return job;
    });
    const next=[...this.schedules.filter(j=>j.serverId!==server.id),...jobs];
    if(JSON.stringify(next)!==JSON.stringify(this.schedules)) {await this.persistSchedules(next);this.schedules=next;}
  }
  private async changeSchedule(id:string,token:symbol,edit:()=>Promise<ServerSchedule[]>) {
    const share=async()=>{
      const server=this.selectedServer(id);
      const before=this.schedules;
      const jobs=await edit();
      if(server.group){
        const rules=jobs.map(({serverId,nextRunAt,lastRunAt,lastOutcome,...rule})=>rule);
        try { await atomicReplace(path.join(server.serverDir,'seedhost-automation.json'),JSON.stringify({version:1,jobs:rules})); }
        catch(e){ await this.persistSchedules(before);this.schedules=before;throw e; }
      }
      return jobs;
    };
    return this.process?.state==='running'?share():this.editGroupWorld(token,share);
  }

  async saveServerSchedule(id: string, value: unknown) {
    const input = validateScheduleInput(value);
    this.selectedServer(id);
    return this.operation('saveServerSchedule', token => this.changeSchedule(id,token,async () => {
      await this.checkScheduleRevision();
      const server = this.selectedServer(id);
      const owner = await new OwnershipLedger(server.ledgerFile, this.identity.fingerprint).status();
      if (owner.owner !== this.identity.fingerprint || (owner.state !== 'owned' && owner.state !== 'hosting')) throw new Error(this.notHeldHere(server, owner));
      const previous = input.id ? this.schedules.find(job => job.id === input.id && job.serverId === id) : undefined;
      if (input.id && !previous) throw new Error('Schedule not found for this server');
      if (!previous && this.schedules.filter(job => job.serverId === id).length >= 50) throw new Error('This server already has 50 schedules');
      if(input.action==='idle') {
        if(this.schedules.some(other=>other.serverId===id && other.action==='idle' && other!==previous))throw new Error('Edit the existing auto-stop rule instead.');
        this.emptySince=null;this.nextIdleProbe=0;
      }
      const job = createSchedule(id, input);
      if (previous) { job.lastRunAt = previous.lastRunAt; job.lastOutcome = previous.lastOutcome; }
      const next = previous ? this.schedules.map(old => old === previous ? job : old) : [...this.schedules, job];
      await this.persistSchedules(next);
      this.schedules = next;
      return this.schedules.filter(job => job.serverId === id).map(job => ({ ...job }));
    }));
  }

  async managePlayer(id: string, action: string, name: string, reason?: string) {
    if (!isRoutinePlayerAction(action)) throw new Error('Invalid player action or Minecraft name');
    const cleanName = typeof name === 'string' ? name : '';
    if (requiresPlayerName(action) ? !/^[A-Za-z0-9_]{1,16}$/.test(cleanName) : cleanName !== '') {
      throw new Error('Invalid player action or Minecraft name');
    }
    const cleanReason = sanitizePlayerReason(reason);
    this.selectedServer(id);
    return this.operation('managePlayer', async (token) => {
      const server = this.selectedServer(id);
      const ownership = await new OwnershipLedger(server.ledgerFile, this.identity.fingerprint).status();
      const command = buildRoutinePlayerCommand(action, cleanName, cleanReason);
      if (this.process?.state === 'running' && ownership.state === 'hosting' && ownership.owner === this.identity.fingerprint) {
        this.process.sendCommand(command);
        return { serverId: id, sent: true, command };
      }
      const isStopped = !this.process || ['offline', 'failed'].includes(this.process.state);
      const offlineAllowed = ['ban', 'pardon', 'whitelist-add', 'whitelist-remove'].includes(action);
      if (isStopped && !offlineAllowed) {
        throw new Error('That player action only works while the server is running on this PC.');
      }
      const runOffline = async () => {
        const onlineMode = await this.isOnlineMode(server.id).catch(() => true);
        await editOfflinePlayerList(server.serverDir, action, cleanName, cleanReason, { onlineMode });
        this.log(`Updated player list offline: ${command}`, server.id);
        return { serverId: id, sent: true, offlineEdit: true, command };
      };
      if (isStopped && server.group) {
        return this.editGroupWorld(token, runOffline);
      }
      if (isStopped && ownership.state === 'owned' && ownership.owner === this.identity.fingerprint) {
        return runOffline();
      }
      throw new Error('Player actions require this owned server running or held stopped on this PC');
    });
  }

  /** Privileged operator grant/revoke path — separate from routine managePlayer and confirmed by main. */
  async manageOperator(id: string, action: string, name: string) {
    if (!isOperatorPlayerAction(action) || typeof name !== 'string' || !/^[A-Za-z0-9_]{1,16}$/.test(name)) {
      throw new Error('Invalid operator action or Minecraft name');
    }
    this.selectedServer(id);
    return this.operation('manageOperator', async (token) => {
      const server = this.selectedServer(id);
      const ownership = await new OwnershipLedger(server.ledgerFile, this.identity.fingerprint).status();
      const command = buildOperatorPlayerCommand(action, name);
      if (this.process?.state === 'running' && ownership.state === 'hosting' && ownership.owner === this.identity.fingerprint) {
        this.process.sendCommand(command);
        this.log(`Operator command sent: ${command}`, server.id);
        return { serverId: id, sent: true, command };
      }
      const isStopped = !this.process || ['offline', 'failed'].includes(this.process.state);
      const runOffline = async () => {
        const onlineMode = await this.isOnlineMode(server.id).catch(() => true);
        await editOfflineOperatorList(server.serverDir, action, name, { onlineMode });
        this.log(`Updated ops.json offline: ${command}`, server.id);
        return { serverId: id, sent: true, offlineEdit: true, command };
      };
      if (isStopped && server.group) {
        return this.editGroupWorld(token, runOffline);
      }
      if (isStopped && ownership.state === 'owned' && ownership.owner === this.identity.fingerprint) {
        return runOffline();
      }
      throw new Error('Operator actions require this owned server running or held stopped on this PC');
    });
  }

  /** Send /tps (Paper/Purpur) or /tick query (Vanilla/Fabric/NeoForge/Forge) to refresh tick health. */
  async probeTickHealth(id: string): Promise<TickHealthSample> {
    const server = this.selectedServer(id);
    if (this.process?.state !== 'running') return this.tickHealth.snapshot(false);
    const index = await readModIndex(server.serverDir).catch(() => null);
    const detected = index ? await modTarget(server.serverDir, index).catch(() => null) : null;
    const cmd = isPluginLoader(detected?.loader) ? 'tps' : 'tick query';
    const beforeAt = this.tickHealth.snapshot(true).sampledAt;
    this.trackTickProbe(this.process);
    this.tickProbe.hideUntil = Date.now() + 3000;
    this.process.sendCommand(cmd);
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 80));
      const next = this.tickHealth.snapshot(this.process?.state === 'running');
      if (next.sampledAt && next.sampledAt !== beforeAt) return next;
    }
    return this.tickHealth.snapshot(this.process?.state === 'running');
  }

  async listCrashReports(id: string): Promise<CrashReportSummary[]> {
    const server = this.selectedServer(id);
    return listCrashReports(server.serverDir);
  }

  async readCrashReport(id: string, filename: string) {
    const server = this.selectedServer(id);
    return readCrashReport(server.serverDir, filename);
  }

  async saveAppHostingPrefs(input: { startMinimizedToTray: boolean }): Promise<{ startMinimizedToTray: boolean }> {
    if (!input || typeof input.startMinimizedToTray !== 'boolean') throw new Error('Invalid app hosting preferences');
    return this.operation('saveAppHostingPrefs', async () => {
      this.hostingPrefs = { ...this.hostingPrefs, startMinimizedToTray: input.startMinimizedToTray };
      await writeHostingPrefs(this.root, this.hostingPrefs);
      return { startMinimizedToTray: this.hostingPrefs.startMinimizedToTray };
    });
  }

  async saveServerHostingPrefs(id: string, rawPatch: ServerHostingPrefsPatch & { clearBackupMirrorDir?: boolean }): Promise<ServerHostingPrefs> {
    if (!isServerId(id)) throw new Error('Invalid server id');
    const server = this.saved.servers.find((entry) => entry.id === id);
    if (!server) throw new Error('That server is no longer in the library. Refresh and try again.');
    const clearMirror = rawPatch?.clearBackupMirrorDir === true;
    const rest: Record<string, unknown> = { ...(rawPatch as Record<string, unknown>) };
    delete rest.clearBackupMirrorDir;
    delete rest.id;
    const patch = Object.keys(rest).length ? validateServerHostingPrefsPatch(rest) : {};
    return this.operation('saveServerHostingPrefs', async () => {
      const current = this.serverHostingPrefs(id);
      // A shared world is never started or restarted unattended, so those preferences are refused (or coerced off)
      // here instead of being silently skipped later. Only a CHANGE to on is an error: the renderer may send the
      // default autoRestartOnCrash:true together with unrelated preferences.
      if (server.group && patch.autoRestartOnCrash === true && !current.autoRestartOnCrash) throw new Error('Automatic crash restart is unavailable for a shared group world: hosting ownership must be recovered explicitly. Stop and recover the world, then start it again.');
      if (server.group && patch.autoStart === true) throw new Error('Auto-start on launch is unavailable for a shared group world: launching it would take hosting away from the rest of the group. Press Start server when you want to host it.');
      const next: ServerHostingPrefs = {
        ...current,
        ...patch,
        ...(clearMirror ? { backupMirrorDir: null } : {}),
      };
      if (server.group && next.autoRestartOnCrash) {
        // Never store an automation flag that the group rules cannot honour; report it as off everywhere.
        next.autoRestartOnCrash = false;
        this.log('Automatic crash restart stays off for this world: shared hosting groups are only restarted explicitly.', id);
      }
      if (next.autoRestartOnCrash && !current.autoRestartOnCrash) {
        this.crashRestartPaused.delete(id);
      }
      if (!next.autoRestartOnCrash && this.crashRestartPending?.serverId === id) {
        this.cancelPendingCrashRestart();
      }
      if (next.autoStart) {
        for (const [otherId, otherPrefs] of Object.entries(this.hostingPrefs.servers)) {
          if (otherId !== id && otherPrefs.autoStart) {
            this.hostingPrefs.servers[otherId] = { ...otherPrefs, autoStart: false };
          }
        }
      }
      this.hostingPrefs.servers[id] = next;
      await writeHostingPrefs(this.root, this.hostingPrefs);
      return this.serverHostingPrefs(id);
    });
  }

  /** Set off-PC backup mirror folder (path comes exclusively from main's native folder picker). */
  async setBackupMirrorDir(id: string, folder: string | null): Promise<ServerHostingPrefs> {
    if (!isServerId(id)) throw new Error('Invalid server id');
    const server = this.saved.servers.find((entry) => entry.id === id);
    if (!server) throw new Error('That server is no longer in the library. Refresh and try again.');
    return this.operation('setBackupMirrorDir', async () => {
      let verified: string | null = null;
      if (folder !== null) {
        verified = await validateMirrorDir(folder, [this.root, server.serverDir, server.storeDir]);
      }
      const current = this.serverHostingPrefs(id);
      this.hostingPrefs.servers[id] = { ...current, backupMirrorDir: verified };
      await writeHostingPrefs(this.root, this.hostingPrefs);
      if (verified) this.log(`Backup mirror folder set to ${verified}. Future backups will also copy as ZIPs there.`, id);
      else this.log('Backup mirror folder cleared.', id);
      return this.serverHostingPrefs(id);
    });
  }

  async mirrorLatestBackup(id: string): Promise<MirrorResult> {
    const server = this.selectedServer(id);
    const prefs = this.serverHostingPrefs(id);
    if (!prefs.backupMirrorDir) throw new Error('Choose a backup mirror folder first');
    return this.operation('mirrorLatestBackup', async () => {
      const res = await mirrorSnapshotToFolder({
        serverId: server.id,
        storeDir: server.storeDir,
        snapshotId: server.snapshotId,
        serverName: server.name,
        mirrorDir: prefs.backupMirrorDir!,
        forbiddenRoots: [this.root, server.serverDir, server.storeDir],
        retentionCount: prefs.backupRetentionCount,
      });
      this.log(`Mirrored backup ZIP (${(res.bytes / 1024 ** 2).toFixed(1)} MiB, ${res.fileCount} files) to ${res.archivePath}.`, server.id);
      return res;
    });
  }

  async pinSnapshot(id: string, snapshotId: string, pinned: boolean): Promise<{ pinnedSnapshots: string[] }> {
    const server = this.selectedServer(id);
    if (typeof snapshotId !== 'string' || !/^[a-f0-9]{64}$/.test(snapshotId)) throw new Error('Invalid snapshot revision');
    return this.operation('pinSnapshot', async () => {
      const current = this.serverHostingPrefs(server.id);
      const set = new Set(current.pinnedSnapshots);
      if (pinned && !set.has(snapshotId) && set.size >= MAX_PINNED_BACKUPS) {
        throw new Error(`You can pin up to ${MAX_PINNED_BACKUPS} backups — SeedHost keeps at most ${MAX_BACKUP_RETENTION} per server. Unpin one first.`);
      }
      if (pinned) set.add(snapshotId); else set.delete(snapshotId);
      const pinnedSnapshots = [...set];
      // An unpinned backup becomes an ordinary cleanup candidate on the next backup, even if it is no longer on the parent chain.
      const releasedSnapshots = pinned ? current.releasedSnapshots.filter(id => id !== snapshotId)
        : current.pinnedSnapshots.includes(snapshotId) ? [...new Set([...current.releasedSnapshots, snapshotId])].slice(-50) : current.releasedSnapshots;
      this.hostingPrefs.servers[server.id] = { ...current, pinnedSnapshots, releasedSnapshots };
      await writeHostingPrefs(this.root, this.hostingPrefs);
      return { pinnedSnapshots };
    });
  }

  async deleteServerSchedule(id: string, scheduleId: string) {
    this.selectedServer(id);
    return this.operation('deleteServerSchedule', token => this.changeSchedule(id,token,async () => {
      await this.checkScheduleRevision();
      if (!this.schedules.some(job => job.id === scheduleId && job.serverId === id)) throw new Error('Schedule not found for this server');
      const next = this.schedules.filter(job => job.id !== scheduleId || job.serverId !== id);
      await this.persistSchedules(next);
      this.schedules = next;
      return this.schedules.filter(job => job.serverId === id).map(job => ({ ...job }));
    }));
  }

  /** App-local scheduling only. Missed intervals collapse to one occurrence, with no automatic server switching. */
  async tickServerSchedules(now = Date.now()): Promise<void> {
    if (this.scheduleTick) return this.scheduleTick;
    if (this.scheduleError || this.busy) return;
    this.scheduleTick = (async () => {
      try { await this.checkScheduleRevision(); } catch { return; }
      for (const job of [...this.schedules].sort((a, b) => a.nextRunAt - b.nextRunAt)) {
        if (this.busy) break;
        if (!job.enabled || job.action==='welcome' || !this.schedules.includes(job)) continue;
        const active = this.activeServer();
        if (job.action==='idle') {
          if (job.serverId!==active?.id || this.process?.state!=='running' || now<this.nextIdleProbe) continue;
          this.nextIdleProbe=now+10000;
          const online=await this.knownPlayers(job.serverId);
          this.emptySince=idleSince(this.emptySince,online,now);
          if(this.emptySince===null || now-this.emptySince<job.intervalMinutes*60000 || this.busy || this.closing || !this.schedules.includes(job))continue;
        } else if(job.nextRunAt>now)continue;
        if (job.action==='announce' && (active?.id!==job.serverId||this.process?.state!=='running'))continue;
        try { await this.runSchedule(job, now); }
        catch (error) {
          this.log('Schedule “' + job.name + '”: ' + String((error as Error).message));
          if (job.action === 'backup') this.emitEvent({ type: 'backup-failed', serverId: job.serverId, message: String((error as Error)?.message ?? error).slice(0, 200) });
        }
      }
    })();
    try { await this.scheduleTick; } finally { this.scheduleTick = undefined; }
  }

  private async runRestartCountdown(serverId: string, totalSeconds: number, warning?: string, expectedProcess?: ServerProcess): Promise<boolean> {
    if (totalSeconds <= 0) return true;
    const proc = expectedProcess ?? this.process;
    if (!proc || this.process !== proc || proc.state !== 'running') return false;
    this.cancelCountdown(serverId);
    const controller = new AbortController();
    this.countdownControllers.set(serverId, controller);
    const onStopOrState = (nextState: string) => { if (nextState !== 'running') controller.abort(); };
    proc.on('state', onStopOrState);
    const sleepAbortable = (ms: number): Promise<boolean> => new Promise((resolve) => {
      if (controller.signal.aborted) { resolve(false); return; }
      const onAbort = () => { clearTimeout(timer); resolve(false); };
      const timer = setTimeout(() => { controller.signal.removeEventListener('abort', onAbort); resolve(true); }, ms);
      timer.unref?.();
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const sorted = countdown(totalSeconds);
      let remaining = sorted[0]!;
      for (let i = 0; i < sorted.length; i++) {
        if (controller.signal.aborted || this.closing || this.process !== proc || proc.state !== 'running') return false;
        const sec = sorted[i]!;
        const label = sec >= 60 && sec % 60 === 0 ? `${sec / 60} minute${sec === 60 ? '' : 's'}` : `${sec} seconds`;
        try { proc.sendCommand('say ' + (warning ? (warning.includes('{time}') ? warning.replaceAll('{time}', label) : `${warning} ${label}`) : `Server restarting in ${label}...`)); } catch { return false; }
        this.log(`Scheduled restart warning sent (${label} remaining).`, serverId);
        const nextMark = sorted[i + 1] ?? 0;
        const waitMs = Math.max(0, (remaining - nextMark) * 1000);
        remaining = nextMark;
        if (waitMs > 0) {
          const completedWait = await sleepAbortable(waitMs);
          if (!completedWait) return false;
        }
      }
      return !controller.signal.aborted && !this.closing && this.process === proc && proc.state === 'running';
    } finally {
      proc.off('state', onStopOrState);
      if (this.countdownControllers.get(serverId) === controller) this.countdownControllers.delete(serverId);
    }
  }

  private async runSchedule(job: ServerSchedule, now = Date.now()): Promise<void> {
    if (this.scheduleError) throw new Error(this.scheduleError);
    // Run any warning countdown OUTSIDE the global operation lock so console commands and manual Stop stay responsive.
    let countdownDone = false;
    if ((job.action === 'restart' || job.action === 'stop') && job.warnSeconds && job.warnSeconds > 0) {
      const server = this.saved.servers.find(entry => entry.id === job.serverId);
      const proc = this.process;
      if (server && server.id === this.saved.activeServerId && proc?.state === 'running') {
        if (job.action === 'restart' && job.skipEmpty && !(await this.knownPlayers(server.id))) {
          await this.operation('runServerSchedule', async () => {
            await this.checkScheduleRevision();
            const running = { ...job, lastRunAt: now, nextRunAt: computeNextScheduleRun(job, now), lastOutcome: 'Skipped: no players confirmed online' };
            this.schedules = this.schedules.map(old => old.id === job.id ? running : old);
            await this.persistSchedules(this.schedules);
          });
          return;
        }
        const proceeded = await this.runRestartCountdown(server.id, job.warnSeconds, job.warning, proc);
        if (!proceeded) {
          this.log(`Scheduled ${job.action} cancelled because the server stopped during the warning countdown.`, server.id);
          return;
        }
        countdownDone = true;
      }
    }
    await this.operation('runServerSchedule', async (token) => {
      await this.checkScheduleRevision();
      validateScheduleInput({
        name: job.name, action: job.action, intervalMinutes: job.intervalMinutes, enabled: job.enabled,
        ...(job.command!==undefined ? { command: job.command } : {}),
        ...(job.dailyTime ? { dailyTime: job.dailyTime } : {}),
        ...(job.warnSeconds !== undefined ? { warnSeconds: job.warnSeconds } : {}),
      });
      const running = { ...job, lastRunAt: now, nextRunAt: computeNextScheduleRun(job, now), lastOutcome: 'Started; completion unconfirmed' };
      const next = this.schedules.map(old => old === job ? running : old);
      // Claim this occurrence durably before side effects, so restart never replays an uncertain command.
      await this.persistSchedules(next);
      this.schedules = next;
      let failure: unknown;
      try {
        const server = this.saved.servers.find(entry => entry.id === job.serverId);
        if (!server) throw new Error('Scheduled server is no longer in this library');
        const ledger = new OwnershipLedger(server.ledgerFile, this.identity.fingerprint);
        const owner = await ledger.status();
        if (owner.owner !== this.identity.fingerprint || (owner.state !== 'owned' && owner.state !== 'hosting')) throw new Error('Schedule skipped: ownership is not safely held here');
        if (job.action==='announce') {
          if (server.id!==this.saved.activeServerId || this.process?.state!=='running' || owner.state!=='hosting')throw new Error('Start this world first.');
          const turn=this.rotations.get(job.id)??0;
          this.process.sendCommand(announcement(job.command!,turn));
          this.rotations.set(job.id,turn+1);
          running.lastOutcome='Announcement sent';
        } else if (job.action==='idle') {
          if (owner.state!=='hosting' || await this.knownPlayers(server.id)!==0 || this.emptySince===null || now-this.emptySince<job.intervalMinutes*60000)throw new Error('Waiting for a confirmed empty server.');
          this.log(`Nobody online for ${job.intervalMinutes} minutes. Saving and stopping.`,server.id);
          await this.stopServerInsideOperation();
          running.lastOutcome='Stopped after inactivity';
        } else if (job.action === 'command') {
          if (server.id !== this.saved.activeServerId || this.process?.state !== 'running' || owner.state !== 'hosting') throw new Error('Command schedule requires this server running on this PC');
          this.process.sendCommand(job.command!);
          running.lastOutcome = 'Command sent to the server console; execution is shown in Console';
        } else if (job.action === 'backup') {
          if (server.id === this.saved.activeServerId) this.assertStopped();
          if (owner.state !== 'owned') throw new Error('Backup requires a safely stopped server; no live file copy was attempted');
          await Promise.all([assertModInstallComplete(server.serverDir), assertServerFileTransactionsComplete(server.serverDir)]);
          const snapshot = await createSnapshot(server.serverDir, server.storeDir, server.snapshotId, SNAPSHOT_OPTIONS);
          await ledger.updateSnapshot(snapshot.id);
          server.snapshotId = snapshot.id;
          await this.persist();
          if (this.hostingPrefs.servers[server.id]) await this.retainCompletedBackup(server);
          const mirrorWarning = await this.maybeMirrorSnapshot(server);
          running.lastOutcome = mirrorWarning ?? 'Completed backup: ' + snapshot.id;
          this.log('Scheduled local backup saved for ' + server.name);
        } else if (job.action === 'stop') {
          if (server.id !== this.saved.activeServerId || this.process?.state !== 'running' || owner.state !== 'hosting') throw new Error('Stop schedule requires this server running on this PC');
          if (!countdownDone && job.warnSeconds && job.warnSeconds > 0) await this.runRestartCountdown(server.id, job.warnSeconds);
          await this.stopServerInsideOperation();
          running.lastOutcome = 'Completed graceful stop and final local backup';
        } else if (job.action === 'restart') {
          if (server.id !== this.saved.activeServerId || this.process?.state !== 'running' || owner.state !== 'hosting') throw new Error('Restart schedule requires this server running on this PC');
          if (job.skipEmpty && !(await this.knownPlayers(server.id))) {
            running.lastOutcome='Skipped: no players confirmed online';
            await this.persistSchedules(this.schedules); return;
          }
          if (!countdownDone && job.warnSeconds && job.warnSeconds > 0) await this.runRestartCountdown(server.id, job.warnSeconds,job.warning);
          await this.stopServerInsideOperation();
          if (server.group) await this.claimBoundServer(this.requireRelay(), token);
          this.clearServerLogs(server.id);
          // Bring the group's shared address back with the server, exactly like Start does; the Stop above shut it down.
          let groupAddress: Promise<boolean> | undefined;
          const startGroupAddress = () => this.timed('group address', () => this.startGroupSharedAddress(server)).catch((error) => {
            this.log('The group address did not come back after the scheduled restart: ' + String((error as Error)?.message ?? error).slice(0, 240), server.id);
            return false;
          });
          try {
            await this.launchInsideOperation(async () => true, server.group ? () => { groupAddress ??= startGroupAddress(); } : undefined);
          } catch (error) {
            if (groupAddress) { await groupAddress; await this.stopGroupSharedAddress().catch(() => undefined); }
            throw error;
          }
          if (server.group && this.process?.pid !== undefined) {
            await (groupAddress ?? startGroupAddress());
            this.watchGroupAddressOnline(server.id, server.group.fingerprint);
          }
          running.lastOutcome = 'Completed graceful restart and backup';
          this.log('Scheduled restart completed for ' + server.name, server.id);
        } else { throw new Error('Invalid server schedule action'); }
      } catch (error) { failure = error; running.lastOutcome = 'Failed: ' + String((error as Error).message).slice(0, 290); }
      await this.persistSchedules(this.schedules);
      if (failure) throw failure;
    });
  }

  async runServerSchedule(id: string, scheduleId: string) {
    this.selectedServer(id);
    const job = this.schedules.find(candidate => candidate.id === scheduleId && candidate.serverId === id);
    if (!job) throw new Error('Schedule not found for this server');
    await this.runSchedule(job);
    return this.schedules.filter(job => job.serverId === id).map(job => ({ ...job }));
  }

  // ---------------------------------------------------------------- server lifecycle

  async createServer(input: CreateServerInput & { difficulty?: string; hardcore?: boolean; seed?: string; worldType?: string }, downloadParent?: string): Promise<{ serverId: string }> {
    this.assertStopped();
    if (!input || input.eulaAccepted !== true) throw new Error('Explicit Minecraft EULA acceptance is required before creating a server');
    assertMemoryFitsThisPC(input.memoryMiB);
    // The setup guide's world choices (difficulty, Hardcore) are written into server.properties here; the download
    // itself only sees the server-setup fields.
    const { difficulty, hardcore, seed, worldType, ...setupInput } = { ...input }; // Capture consent before the lock's first asynchronous fence.
    if (difficulty !== undefined && !['peaceful', 'easy', 'normal', 'hard'].includes(difficulty)) throw new Error('Choose Peaceful, Easy, Normal or Hard difficulty');
    if (hardcore !== undefined && typeof hardcore !== 'boolean') throw new Error('Invalid Hardcore choice');
    const preset = worldPreset(input.gameVersion, worldType);
    if (seed !== undefined) patchLevelSeed('',seed);
    input = setupInput;
    const worldChoices: Record<string, string | boolean> = { ...(difficulty !== undefined ? { difficulty } : {}), ...(hardcore !== undefined ? { hardcore } : {}) };
    return this.operation('createServer', async () => {
      this.assertCapacity(1);
      let parent = this.root;
      if (downloadParent !== undefined) {
        if (typeof downloadParent !== 'string' || !path.isAbsolute(downloadParent)) throw new Error('Choose an absolute download folder');
        const selected = path.resolve(downloadParent), stat = await lstat(selected);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Download location must be an ordinary folder, not a link');
        const actual = await realpath(selected);
        const folded = (value: string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
        if (folded(actual) !== folded(selected)) throw new Error('Download location must not pass through links or junctions');
        const profile = folded(await realpath(this.root)), destination = folded(actual);
        if (destination === profile || destination.startsWith(profile + path.sep) || profile.startsWith(destination + path.sep)) throw new Error('Download location must be separate from app-owned storage');
        parent = actual;
      }
      const staging = await mkdtemp(path.join(parent, 'server-setup-'));
      const prepared = await (this.options.serverSetup ?? new ServerSetupClient()).prepare(staging, input, { runtimeRoot: path.join(this.root, 'runtimes') });
      if (prepared.loader !== 'vanilla' && isModLoader(prepared.loader)) {
        await prepared.assertSource();
        const index = await readModIndex(prepared.sourceDir);
        await prepared.assertSource();
        await writeModIndex(prepared.sourceDir, { ...index, target: { loader: prepared.loader, gameVersion: prepared.gameVersion } });
      }
      const serverId = newServerId();
      const occupied = await Promise.all(this.saved.servers.map(server => readServerPort(server.serverDir)));
      let port = 25565;
      if (this.options.chooseServerPort) port = await this.options.chooseServerPort(serverId, occupied);
      else while (occupied.includes(port) && port < 65535) port++;
      if (!Number.isInteger(port) || port < 1 || port > 65535 || occupied.includes(port)) throw new Error('No distinct Minecraft port is available for this server');
      await prepared.assertSource();
      {
        // Only our new, verified stopped source is changed; no existing world or external route is touched. Every new
        // world gets its own port and starts with the whitelist off, so friends can join as soon as it starts.
        const file = path.join(prepared.sourceDir, 'server.properties');
        const previous = await readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
        const portChoice: Record<string, number> = port !== await readServerPort(prepared.sourceDir) ? { 'server-port': port } : {};
        await prepared.assertSource();
        const handle = await open(file, 'wx');
        try { await handle.writeFile(applyGenerator(newServerProperties(previous, { ...portChoice, ...worldChoices }), seed, preset)); await handle.sync(); } finally { await handle.close(); }
      }
      await prepared.assertSource();
      const result = await importServer(prepared.sourceDir, path.join(this.root, 'managed'), SNAPSHOT_OPTIONS);
      const ledgerFile = path.join(this.root, `ownership-${randomUUID()}.sqlite`);
      await new OwnershipLedger(ledgerFile, this.identity.fingerprint).initialize(result.snapshot.id);
      this.addServer({
        id: serverId, name: input.name, serverDir: result.serverDir, storeDir: result.storeDir, snapshotId: result.snapshot.id,
        profile: validateLaunchProfile(prepared.profile), ledgerFile, group: null,
      });
      try { await this.persist(); }
      catch (error) { await new OwnershipLedger(ledgerFile, this.identity.fingerprint).markUncertain(); throw error; }
      if (downloadParent === undefined) await rm(staging, { recursive: true, force: true });
      else await writeLastLocation(this.root, parent).catch(() => undefined);
      this.log(downloadParent === undefined ? 'Created a verified managed server. Nothing was started.' : 'Downloaded verified server files into the selected folder and created a separate managed working copy. Nothing was started.');
      return { serverId };
    });
  }

  /** Create a managed server from a Modrinth modpack project or a native-picked local .mrpack file. */
  async createServerFromMrpack(input: {
    name: string;
    javaExecutable: string;
    memoryMiB: number;
    eulaAccepted: boolean;
    source: 'modrinth' | 'local';
    projectId?: string;
    mrpackPath?: string;
  }): Promise<{ serverId: string; inspection: MrpackInspection; filesInstalled: { serverFiles: number; clientMods: number; overridesApplied: number } }> {
    this.assertStopped();
    if (!input || input.eulaAccepted !== true) throw new Error('Explicit Minecraft EULA acceptance is required before creating a server');
    assertMemoryFitsThisPC(input.memoryMiB);
    const captured = { ...input };
    return this.operation('createServerFromMrpack', async () => {
      this.assertCapacity(1);
      const staging = await mkdtemp(path.join(this.root, 'mrpack-setup-'));
      try {
        let archivePath: string;
        if (captured.source === 'modrinth') {
          if (!captured.projectId || !isProjectKey(captured.projectId)) throw new Error('Invalid Modrinth modpack project id');
          const client = this.options.modrinth ?? new ModrinthClient();
          const version = await client.latestModpackVersion(captured.projectId);
          archivePath = await client.downloadMrpack(version.file, staging);
        } else {
          if (!captured.mrpackPath || !path.isAbsolute(captured.mrpackPath)) throw new Error('Choose a local .mrpack file');
          archivePath = captured.mrpackPath;
        }
        const parsed = await parseMrpackArchive(archivePath);
        const inspection: MrpackInspection = {
          name: parsed.name, versionId: parsed.versionId, summary: parsed.summary,
          gameVersion: parsed.gameVersion, loader: parsed.loader, loaderVersion: parsed.loaderVersion,
          serverFileCount: parsed.serverFileCount, clientOnlyFileCount: parsed.clientOnlyFileCount,
          overrideCount: parsed.overrideEntries.length, totalDownloadBytes: parsed.totalDownloadBytes,
        };
        const serverStage = await mkdtemp(path.join(staging, 'server-'));
        const prepared = await (this.options.serverSetup ?? new ServerSetupClient()).prepare(serverStage, {
          name: captured.name,
          loader: parsed.loader,
          gameVersion: parsed.gameVersion,
          javaExecutable: captured.javaExecutable,
          memoryMiB: captured.memoryMiB,
          eulaAccepted: true,
        }, { runtimeRoot: path.join(this.root, 'runtimes') });
        const filesInstalled = await populateServerDirFromMrpack(parsed, prepared.sourceDir);
        if (prepared.loader !== 'vanilla' && isModLoader(prepared.loader)) {
          const index = await readModIndex(prepared.sourceDir);
          await writeModIndex(prepared.sourceDir, { ...index, target: { loader: prepared.loader, gameVersion: prepared.gameVersion } });
        }
        const serverId = newServerId();
        const occupied = await Promise.all(this.saved.servers.map(server => readServerPort(server.serverDir)));
        let port = 25565;
        if (this.options.chooseServerPort) port = await this.options.chooseServerPort(serverId, occupied);
        else while (occupied.includes(port) && port < 65535) port++;
        if (!Number.isInteger(port) || port < 1 || port > 65535 || occupied.includes(port)) throw new Error('No distinct Minecraft port is available for this server');
        {
          // The pack's own server.properties settings are kept; keys it leaves out get the new-world defaults.
          const file = path.join(prepared.sourceDir, 'server.properties');
          const previous = await readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
          const portChoice: Record<string, number> = port !== await readServerPort(prepared.sourceDir) ? { 'server-port': port } : {};
          await writeFile(file, newServerProperties(previous, portChoice), 'utf8');
        }
        const result = await importServer(prepared.sourceDir, path.join(this.root, 'managed'), SNAPSHOT_OPTIONS);
        const ledgerFile = path.join(this.root, `ownership-${randomUUID()}.sqlite`);
        await new OwnershipLedger(ledgerFile, this.identity.fingerprint).initialize(result.snapshot.id);
        this.addServer({
          id: serverId, name: captured.name, serverDir: result.serverDir, storeDir: result.storeDir, snapshotId: result.snapshot.id,
          profile: validateLaunchProfile(prepared.profile), ledgerFile, group: null,
        });
        try { await this.persist(); }
        catch (error) { await new OwnershipLedger(ledgerFile, this.identity.fingerprint).markUncertain(); throw error; }
        this.log(`Created modpack server "${captured.name}" (${parsed.loader} ${parsed.gameVersion}): ${filesInstalled.serverFiles} server file(s), ${filesInstalled.clientMods} client mod(s), ${filesInstalled.overridesApplied} override(s).`, serverId);
        return { serverId, inspection, filesInstalled };
      } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      }
    });
  }

  /** Check mod/plugin compatibility before upgrading Minecraft or switching loader. Read-only. */
  async previewServerUpgrade(id: string, input: { targetGameVersion: string; targetLoader?: ServerLoader }): Promise<ServerUpgradePreview> {
    const server = this.selectedServer(id);
    return previewServerUpgrade(server.serverDir, this.options.modrinth ?? new ModrinthClient(), input);
  }

  /** The Minecraft versions this world can switch to (for its own server type, or `loader`), newest first, each marked
   * newer / current / older than the version it runs now. Read-only. */
  async listUpgradeVersions(id: string, input: { loader?: ServerLoader } = {}) {
    const server = this.selectedServer(id);
    const target = await modTarget(server.serverDir, await readModIndex(server.serverDir)).catch(() => null);
    const currentLoader: ServerLoader = target?.loader === 'quilt' ? 'fabric' : target?.loader ?? 'vanilla';
    const loader = input.loader ?? currentLoader;
    const versions = await (this.options.serverSetup ?? new ServerSetupClient()).listLoaderVersions(loader);
    const current = target?.gameVersion ?? null;
    return { loader, current, versions: annotateVersions(versions, current) };
  }

  /**
   * Switch Minecraft version (and/or loader) safely: a pinned, named backup first; then the new server files; each
   * mod updated to a build for the new version, and the ones with none turned off (moved to `mods-turned-off/`); then
   * the server is test-started until it is fully up and stopped again. If anything fails, the world, mods and launch
   * settings are put back exactly as the backup holds them and the error says why.
   */
  async upgradeServer(id: string, input: { targetGameVersion: string; targetLoader?: ServerLoader; updateMods: boolean; allowOlder?: boolean }) {
    this.assertStopped();
    if (!isGameVersion(input.targetGameVersion)) throw new Error('Choose a valid target Minecraft version');
    if (input.targetLoader !== undefined && !(SUPPORTED_SERVER_LOADERS as readonly string[]).includes(input.targetLoader)) {
      throw new Error('Choose a supported server loader');
    }
    return this.operation('upgradeServer', token => this.editGroupWorld(token, async () => {
      this.cancelPendingCrashRestart();
      const server = await this.editableServer(id);
      if (!server.profile.executable) throw new Error('Configure a Java runtime before upgrading this server');
      const ledger = this.ledger();
      await Promise.all([assertModInstallComplete(server.serverDir), assertServerFileTransactionsComplete(server.serverDir)]);
      const index = await readModIndex(server.serverDir);
      const currentTarget = await modTarget(server.serverDir, index);
      const fallbackLoader: ServerLoader = currentTarget.loader && currentTarget.loader !== 'quilt' ? currentTarget.loader : 'vanilla';
      const targetLoader: ServerLoader = input.targetLoader ?? fallbackLoader;
      const backupName = switchBackupName(targetLoader, input.targetGameVersion);
      const previousGameVersion = currentTarget.gameVersion ?? null;
      // Going back can damage a world: refuse until the person confirmed the warning, before anything is touched.
      if (previousGameVersion && compareGameVersions(input.targetGameVersion, previousGameVersion) < 0 && input.allowOlder !== true) {
        throw new Error(`Going back to Minecraft ${input.targetGameVersion} can damage your world. Confirm the warning first.`);
      }
      const previousProfile = validateLaunchProfile({ ...server.profile, args: [...server.profile.args] });

      // Always capture a durable, named pre-switch backup first.
      this.setBusy('upgradeServer: backing up the world');
      const safety = await createSnapshot(server.serverDir, server.storeDir, server.snapshotId, SNAPSHOT_OPTIONS);
      await ledger.updateSnapshot(safety.id);
      server.snapshotId = safety.id;
      await this.persist();
      await this.pinNamedBackup(server, safety.id, backupName);

      const xmxMatch = server.profile.args.find((a) => /^-Xmx(\d+)([mMgG])$/.exec(a));
      const parsedXmx = xmxMatch ? /^-Xmx(\d+)([mMgG])$/.exec(xmxMatch) : null;
      const memoryMiB = parsedXmx ? (parsedXmx[2]!.toLowerCase() === 'g' ? Number(parsedXmx[1]) * 1024 : Number(parsedXmx[1])) : 2048;
      const clampedMem = Math.max(512, Math.min(65536, Math.round(memoryMiB)));
      const modsUpdated: string[] = [];
      const modsTurnedOff: string[] = [];
      const modsFailed: Array<{ name: string; reason: string }> = [];
      let touched = false;
      let startFailed = false;
      let testStart: { ok: boolean; seconds?: number; skipped?: string } = { ok: false };
      try {
        this.setBusy(`upgradeServer: downloading Minecraft ${input.targetGameVersion}`);
        const staging = await mkdtemp(path.join(this.root, 'server-upgrade-'));
        try {
          const prepared = await (this.options.serverSetup ?? new ServerSetupClient()).prepare(staging, {
            name: setupNameForExistingServer(server.name),
            loader: targetLoader,
            gameVersion: input.targetGameVersion,
            javaExecutable: server.profile.executable,
            memoryMiB: clampedMem,
            eulaAccepted: true,
          }, { runtimeRoot: path.join(this.root, 'runtimes') });
          touched = true;
          server.profile = await applyPreparedServerUpgrade(server.serverDir, server.profile, prepared);
        } finally {
          await rm(staging, { recursive: true, force: true }).catch(() => undefined);
        }

        if (input.updateMods) {
          this.setBusy('upgradeServer: updating mods');
          const client = this.options.modrinth ?? new ModrinthClient();
          const prevIndex = await readModIndex(server.serverDir);
          const byProject = new Map<string, Array<{ kind: ModKind; name: string }>>();
          for (const mod of prevIndex.mods) {
            const list = byProject.get(mod.source.projectId) ?? [];
            list.push({ kind: mod.kind, name: mod.name });
            byProject.set(mod.source.projectId, list);
          }
          const canUpdate = targetLoader !== 'vanilla' && isModLoader(targetLoader);
          for (const [projectId, items] of byProject.entries()) {
            const itemNames = new Set(items.map(i => i.name));
            const fallbackTitle = prevIndex.mods.find(m => m.source.projectId === projectId)?.source.title ?? items[0]?.name ?? projectId;
            let latest: Awaited<ReturnType<ModrinthClient['compatibleVersion']>> | null = null;
            if (canUpdate) {
              try { latest = await client.compatibleVersion(projectId, { loader: targetLoader as ModLoader, gameVersion: input.targetGameVersion }, fallbackTitle); }
              catch (error) {
                const reason = String((error as Error).message);
                // No build for the new version: turn it off. Anything else (Modrinth unreachable) stops the switch.
                if (!/has no version for/.test(reason)) throw new Error(`Couldn’t update ${fallbackTitle}: ${reason.slice(0, 180)}`, { cause: error });
              }
            }
            if (latest) {
              try {
                const installed = await this.guardModChange(server, 'update', fallbackTitle, async () => {
                  const freshIdx = await readModIndex(server.serverDir);
                  for (const item of items) {
                    await removeMod(server.serverDir, item.kind, item.name, targetLoader as ModLoader).catch(() => undefined);
                    if (currentTarget.loader && currentTarget.loader !== targetLoader) {
                      await removeMod(server.serverDir, item.kind, item.name, currentTarget.loader).catch(() => undefined);
                    }
                  }
                  await writeModIndex(server.serverDir, { ...freshIdx, mods: freshIdx.mods.filter(m => m.source.projectId !== projectId) });
                  return installMod(server.serverDir, path.join(this.root, 'mod-downloads'), client, {
                    projectId, targets: [...new Set(items.map(i => i.kind))],
                  });
                }, value => value.installed.find(m => m.projectId === projectId)?.title ?? fallbackTitle,
                { restoreOnRefusal: true, restoreOnError: true, excludeFromKnownFiles: itemNames });
                modsUpdated.push(`${installed.installed[0]?.title ?? fallbackTitle} → ${latest.versionNumber}`);
                continue;
              } catch (error) {
                // The new build was refused (its jar disagrees with the server) and the old one is back: turn it off.
                modsFailed.push({ name: items[0]?.name ?? projectId, reason: String((error as Error).message).slice(0, 180) });
              }
            }
            await this.turnOffMods(server, projectId, items, [currentTarget.loader, targetLoader]);
            modsTurnedOff.push(fallbackTitle);
          }
        }

        this.setBusy('upgradeServer: test-starting the server');
        const check = await this.testStartServer(server);
        if ('reason' in check) { startFailed = true; throw new Error(check.reason); }
        testStart = check;
        this.log(check.ok ? `Test start on Minecraft ${input.targetGameVersion} worked: the server started and stopped normally in ${check.seconds} s.` : `The switched server wasn’t test-started: ${check.skipped}`, server.id);
      } catch (error) {
        const reason = String((error as Error)?.message ?? error).slice(0, 700).replace(/\s*$/, '');
        const back = previousGameVersion ? `Minecraft ${previousGameVersion}` : 'the previous version';
        try { await this.rollBackSwitch(server, safety.id, previousProfile, touched); }
        catch (rollback) {
          throw new Error(`The switch to Minecraft ${input.targetGameVersion} failed (${reason}), and the previous version couldn’t be put back automatically: ${String((rollback as Error)?.message ?? rollback).slice(0, 200)} Restore the backup “${backupName}” from Backups.`, { cause: error });
        }
        this.log(`Switch to ${targetLoader} ${input.targetGameVersion} undone: ${reason}`, server.id);
        const why = /[.!?]$/.test(reason) ? reason : reason + '.';
        throw new Error(startFailed
          ? `Switched back to ${back}: the server didn’t start on ${input.targetGameVersion}. ${why} Your world, mods and settings are back as they were.`
          : `Couldn’t switch to Minecraft ${input.targetGameVersion}: ${why} Your world, mods and settings are back as they were.`, { cause: error });
      }

      const upgradedSnap = await createSnapshot(server.serverDir, server.storeDir, server.snapshotId, SNAPSHOT_OPTIONS);
      await ledger.updateSnapshot(upgradedSnap.id);
      server.snapshotId = upgradedSnap.id;
      await this.persist();
      this.modDetailsCache = null;
      this.modVerificationCache.clear();
      this.log(`Switched ${server.name} to ${targetLoader} ${input.targetGameVersion}. Backup “${backupName}” is pinned in Backups.`, server.id);
      return {
        backupSnapshotId: safety.id,
        backupName,
        newSnapshotId: upgradedSnap.id,
        targetLoader,
        targetGameVersion: input.targetGameVersion,
        previousGameVersion,
        modsUpdated,
        modsTurnedOff,
        modsFailed,
        testStart,
      };
    }));
  }

  private reportZipImport(update: Partial<ZipImportProgress>): void {
    if (!this.zipImport) return;
    this.zipImport = { ...this.zipImport, ...update };
    const now = Date.now();
    if (update.phase || now - this.zipImportEmittedAt >= 250) { this.zipImportEmittedAt = now; this.emitStateEvent(); }
  }

  /** The name, EULA choice and memory an import was asked for, checked before any work starts. */
  private importInput(input: { name: string; eulaAccepted: boolean; memoryMiB?: number }): { name: string; eulaAccepted: boolean; memoryMiB: number | undefined } {
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    if (!name || Buffer.byteLength(name) > 100 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('Enter a server name of up to 100 characters');
    if (typeof input.eulaAccepted !== 'boolean') throw new Error('Invalid EULA choice');
    if (input.memoryMiB !== undefined && (!Number.isInteger(input.memoryMiB) || input.memoryMiB < 512 || input.memoryMiB > 1048576)) throw new Error('Choose 512 MiB or more memory');
    assertMemoryFitsThisPC(input.memoryMiB);
    return { name, eulaAccepted: input.eulaAccepted, memoryMiB: input.memoryMiB };
  }

  /** Read-only: which server `root` holds, the Java for its Minecraft version, and the memory to give it. */
  private async planImport(root: string, from: 'zip' | 'folder', memoryMiB: number | undefined, eulaAccepted: boolean) {
    const detected = await detectServer(root, from);
    // Refuse a missing EULA before fetching Java, which can be a download.
    if (!eulaAccepted && !/^\s*eula\s*=\s*true\s*$/im.test(await readFile(path.join(root, 'eula.txt'), 'utf8').catch(() => ''))) throw new Error('Accept the Minecraft EULA to import this server.');
    if (!detected.gameVersion || !isGameVersion(detected.gameVersion)) throw new Error(from === 'zip' ? 'Couldn’t tell which Minecraft version this server runs. Include the server .jar in the zip.' : 'Couldn’t tell which Minecraft version this server runs. Make sure the server .jar is in the folder.');
    this.reportZipImport({ phase: 'java' });
    const java = await (this.options.serverSetup ?? new ServerSetupClient()).javaForRelease(detected.gameVersion, path.join(this.root, 'runtimes'));
    const total = systemMemoryMiB();
    const preferred = memoryMiB ?? (detected.mods > 0 && detected.loader !== 'paper' && detected.loader !== 'purpur' ? 4096 : 2048);
    const memory = memoryMiB ?? (total > 0 ? Math.max(1024, Math.min(preferred, Math.floor(total / 2 / 512) * 512)) : preferred);
    return { detected, java, memoryMiB: memory };
  }

  /**
   * Make `dir` (Seed Hosting's own copy, never the user's files) ready to start: accept the EULA when the user did,
   * record the loader and version for the Mods tab, and keep the server's own port unless another world on this PC
   * already uses it. Returns whether any file changed.
   */
  private async prepareImportedFiles(dir: string, detected: DetectedServer & { gameVersion: string }, serverId: string, eulaAccepted: boolean): Promise<boolean> {
    let changed = false;
    const eulaFile = path.join(dir, 'eula.txt');
    const eula = await readFile(eulaFile, 'utf8').catch(() => '');
    if (!/^\s*eula\s*=\s*true\s*$/im.test(eula)) {
      if (!eulaAccepted) throw new Error('Accept the Minecraft EULA to import this server.');
      await writeFile(eulaFile, 'eula=true\n', 'utf8');
      changed = true;
    }
    if (isModLoader(detected.loader)) {
      const index = await readModIndex(dir);
      await writeModIndex(dir, { ...index, target: { loader: detected.loader, gameVersion: detected.gameVersion } });
      changed = true;
    }
    const occupied = await Promise.all(this.saved.servers.map(server => readServerPort(server.serverDir)));
    const propertiesFile = path.join(dir, 'server.properties');
    const previous = await readFile(propertiesFile, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    const ownPort = await readServerPort(dir);
    if (previous === null || occupied.includes(ownPort)) {
      let port = ownPort;
      if (occupied.includes(port)) {
        if (this.options.chooseServerPort) port = await this.options.chooseServerPort(serverId, occupied);
        else { port = 25565; while (occupied.includes(port) && port < 65535) port++; }
        if (!Number.isInteger(port) || port < 1 || port > 65535 || occupied.includes(port)) throw new Error('No distinct Minecraft port is available for this server');
      }
      await writeFile(propertiesFile, previous === null ? newServerProperties('', port !== 25565 ? { 'server-port': port } : {}) : patchServerProperties(previous, { 'server-port': port }), 'utf8');
      changed = true;
    }
    return changed;
  }

  /** Add an imported copy to the library and select it. The caller undoes this on a later failure. */
  private async addImportedServer(serverId: string, name: string, copy: { serverDir: string; storeDir: string; snapshotId: string }, plan: { detected: DetectedServer; java: { executable: string }; memoryMiB: number }, ledgerFile: string): Promise<void> {
    await new OwnershipLedger(ledgerFile, this.identity.fingerprint).initialize(copy.snapshotId);
    this.addServer({
      id: serverId, name, serverDir: copy.serverDir, storeDir: copy.storeDir, snapshotId: copy.snapshotId,
      profile: validateLaunchProfile({ executable: plan.java.executable, args: [`-Xms${Math.min(1024, plan.memoryMiB)}M`, `-Xmx${plan.memoryMiB}M`, ...plan.detected.args] }), ledgerFile, group: null,
    });
  }

  /** Never leave a half-imported server: undo the library entry and remove the copy and ownership record an import made. */
  private async undoImport(serverDir: string | null, ledgerFile: string | null, added: boolean): Promise<void> {
    if (added) {
      this.saved.servers = this.saved.servers.filter(server => server.serverDir !== serverDir);
      if (!this.saved.servers.some(server => server.id === this.saved.activeServerId)) this.saved.activeServerId = this.saved.servers[0]?.id ?? null;
    }
    if (serverDir) await rm(serverDir, { recursive: true, force: true }).catch(() => undefined);
    if (ledgerFile) await rm(ledgerFile, { force: true }).catch(() => undefined);
  }

  /**
   * Create a ready-to-start server from a .zip of a whole server folder: unpack it safely into a private folder in
   * the app's storage, find the server inside (even under one wrapping folder), detect its loader and Minecraft
   * version, pick Java and the launch command, then keep a managed copy exactly like a folder import. The server's
   * own settings, mods, configs and world are kept; only a port another world already uses is changed. The unpack
   * folder is always removed, and a failure leaves no server behind. The .zip itself is never changed.
   */
  async importServerZip(archive: string, input: { name: string; eulaAccepted: boolean; memoryMiB?: number }): Promise<{ serverId: string; loader: string; gameVersion: string; mods: number }> {
    this.assertStopped();
    if (typeof archive !== 'string' || !path.isAbsolute(archive) || !/\.zip$/i.test(archive)) throw new Error('Choose a .zip file of a whole server folder');
    const captured = this.importInput(input);
    return this.operation('importServerZip', async () => {
      this.assertCapacity(1);
      const staging = await mkdtemp(path.join(this.root, 'zip-import-'));
      let imported: { serverDir: string; storeDir: string } | null = null, ledgerFile: string | null = null, added = false;
      this.zipImport = { phase: 'extracting', doneBytes: 0, totalBytes: 0, doneFiles: 0, totalFiles: 0 };
      this.emitStateEvent();
      try {
        const unpacked = path.join(staging, 'files');
        await mkdir(unpacked);
        await extractZip(archive, unpacked, { limits: this.options.zipLimits, onProgress: progress => this.reportZipImport(progress) });
        this.reportZipImport({ phase: 'checking' });
        const root = await findServerRoot(unpacked);
        const plan = await this.planImport(root, 'zip', captured.memoryMiB, captured.eulaAccepted);
        const detected = plan.detected as DetectedServer & { gameVersion: string };
        const serverId = newServerId();
        // The unpacked files are Seed Hosting's own, so they are made ready before the first backup is taken.
        await this.prepareImportedFiles(root, detected, serverId, captured.eulaAccepted);
        this.reportZipImport({ phase: 'copying' });
        const result = await importServer(root, path.join(this.root, 'managed'), SNAPSHOT_OPTIONS);
        imported = result;
        ledgerFile = path.join(this.root, `ownership-${randomUUID()}.sqlite`);
        await this.addImportedServer(serverId, captured.name, { serverDir: result.serverDir, storeDir: result.storeDir, snapshotId: result.snapshot.id }, plan, ledgerFile);
        added = true;
        await this.persist();
        this.log(`Imported “${captured.name}” from a .zip (${detected.loader} ${detected.gameVersion}, Java ${plan.java.major}). The .zip was not changed.`, serverId);
        return { serverId, loader: detected.loader, gameVersion: detected.gameVersion, mods: detected.mods };
      } catch (error) {
        await this.undoImport(imported?.serverDir ?? null, ledgerFile, added);
        throw error;
      } finally {
        this.zipImport = null;
        await rm(staging, { recursive: true, force: true }).catch(() => undefined);
        this.emitStateEvent();
      }
    });
  }

  /**
   * Create a ready-to-start server from a server folder on this PC, through the same steps as a .zip: find the
   * server (even one folder down), detect its loader and Minecraft version, pick Java and the launch command, and
   * keep a managed copy under the name the user chose. Only that copy is made ready (EULA, a port another world
   * uses); the user's own folder is never changed. A failure leaves no server behind.
   */
  async importServerFolder(source: string, input: { name: string; eulaAccepted: boolean; memoryMiB?: number }): Promise<{ serverId: string; loader: string; gameVersion: string; mods: number }> {
    this.assertStopped();
    if (typeof source !== 'string' || !path.isAbsolute(source)) throw new Error('Choose a server folder');
    const captured = this.importInput(input);
    const info = await lstat(source).catch(() => null);
    if (!info?.isDirectory() || info.isSymbolicLink()) throw new Error('Choose a server folder');
    return this.operation('importServerFolder', async () => {
      this.assertCapacity(1);
      let imported: { serverDir: string; storeDir: string } | null = null, ledgerFile: string | null = null, added = false;
      this.zipImport = { phase: 'checking', doneBytes: 0, totalBytes: 0, doneFiles: 0, totalFiles: 0 };
      this.emitStateEvent();
      try {
        const root = await findServerRoot(source);
        const plan = await this.planImport(root, 'folder', captured.memoryMiB, captured.eulaAccepted);
        const detected = plan.detected as DetectedServer & { gameVersion: string };
        const serverId = newServerId();
        this.reportZipImport({ phase: 'copying' });
        const result = await importServer(root, path.join(this.root, 'managed'), SNAPSHOT_OPTIONS);
        imported = result;
        let snapshotId = result.snapshot.id;
        // The copy is made ready, then backed up again so a restore of the first backup still starts.
        if (await this.prepareImportedFiles(result.serverDir, detected, serverId, captured.eulaAccepted)) {
          snapshotId = (await createSnapshot(result.serverDir, result.storeDir, snapshotId, SNAPSHOT_OPTIONS)).id;
        }
        ledgerFile = path.join(this.root, `ownership-${randomUUID()}.sqlite`);
        await this.addImportedServer(serverId, captured.name, { serverDir: result.serverDir, storeDir: result.storeDir, snapshotId }, plan, ledgerFile);
        added = true;
        await this.persist();
        this.log(`Imported “${captured.name}” from a folder (${detected.loader} ${detected.gameVersion}, Java ${plan.java.major}). The original folder was not changed.`, serverId);
        return { serverId, loader: detected.loader, gameVersion: detected.gameVersion, mods: detected.mods };
      } catch (error) {
        await this.undoImport(imported?.serverDir ?? null, ledgerFile, added);
        throw error;
      } finally {
        this.zipImport = null;
        this.emitStateEvent();
      }
    });
  }

  /** Move a mod's files out of the folder the server loads (into `mods-turned-off/`) and out of the mod list. */
  private async turnOffMods(server: SavedServer, projectId: string, items: Array<{ kind: ModKind; name: string }>, loaders: Array<string | null | undefined>): Promise<void> {
    const parked = path.join(server.serverDir, 'mods-turned-off');
    for (const item of items) {
      const destination = item.kind === 'client' ? path.join(parked, 'client') : parked;
      await mkdir(destination, { recursive: true });
      for (const loader of new Set(loaders)) {
        const from = path.join(modsDirectory(server.serverDir, item.kind, (loader ?? null) as ModLoader | null), item.name);
        const found = await lstat(from).catch(() => null);
        if (!found?.isFile()) continue;
        await rename(from, path.join(destination, item.name));
        break;
      }
    }
    const fresh = await readModIndex(server.serverDir);
    await writeModIndex(server.serverDir, { ...fresh, mods: fresh.mods.filter(m => m.source.projectId !== projectId) });
  }

  /**
   * Start this (stopped, held-here) world's server until it reports it is fully up, then stop it. Nothing about
   * hosting changes: no address, group or crash handling. Returns why it failed, or why it couldn't be tried.
   */
  private async testStartServer(server: SavedServer): Promise<{ ok: true; seconds: number } | { ok: false; skipped: string } | { ok: false; reason: string }> {
    const eula = await readFile(path.join(server.serverDir, 'eula.txt'), 'utf8').catch(() => '');
    if (!/^\s*eula\s*=\s*true\s*$/m.test(eula)) return { ok: false, skipped: 'the Minecraft EULA isn’t accepted for this world yet.' };
    try { await preflightMinecraftPort(server.serverDir); }
    catch (error) { return { ok: false, skipped: String((error as Error)?.message ?? error).slice(0, 300) }; }
    const since = Date.now();
    const launched = new ServerProcess({
      executable: server.profile.executable, args: [...server.profile.args], cwd: server.serverDir,
      startTimeoutMs: server.profile.startTimeoutSeconds * 1000, stopTimeoutMs: server.profile.stopTimeoutSeconds * 1000,
    });
    launched.on('line', (line: string) => this.log(line, server.id));
    try { await launched.start(); }
    catch (error) {
      await launched.stop().catch(() => undefined);
      return { ok: false, reason: await this.startFailureReason(server, error, since, true) };
    }
    await launched.stop();
    return { ok: true, seconds: Math.max(1, Math.round((Date.now() - since) / 1000)) };
  }

  /** Put a switched world back exactly as its pre-switch backup holds it, with its previous launch settings. */
  private async rollBackSwitch(server: SavedServer, backupId: string, previousProfile: LaunchProfile, touched: boolean): Promise<void> {
    if (!touched) {
      server.profile = previousProfile;
      await this.persist();
      return;
    }
    const restoredDir = this.newServerDirBeside(server);
    await materializeSnapshot(server.storeDir, backupId, restoredDir);
    const broken = server.serverDir;
    this.replaceActive({ ...server, serverDir: restoredDir, snapshotId: backupId, profile: previousProfile });
    await this.persist();
    this.modDetailsCache = null;
    this.modVerificationCache.clear();
    await rm(broken, { recursive: true, force: true }).catch(() => undefined);
  }

  // ---------------------------------------------------------------- Optimize

  /** Everything Optimize would do to this world on THIS PC, read-only (see previewOptimize / optimizeServer). */
  private async optimizePlan(server: SavedServer, switchToFabric: boolean): Promise<OptimizePlanInternal> {
    const dir = server.serverDir;
    const index = await readModIndex(dir).catch(() => ({ version: 1 as const, target: null, mods: [] }));
    const target = await modTarget(dir, index).catch(() => ({ loader: null, gameVersion: null, detected: true }));
    const detected = target.loader ? null : await detectServer(dir).catch(() => null);
    const loader: string | null = target.loader ?? (detected?.loader === 'vanilla' ? 'vanilla' : detected?.loader ?? null);
    const gameVersion = target.gameVersion ?? detected?.gameVersion ?? null;
    const executable = server.profile.executable;
    const javaMajor = executable ? await probeJava(executable).then(runtime => runtime.major, () => null) : null;
    const hardware = await (this.options.optimizeHardware ?? probeHardware)(dir, javaMajor);
    if (hardware.javaMajor === null && javaMajor !== null) hardware.javaMajor = javaMajor;
    const collector = javaOptionsCollector(this.options.javaOptionsEnv ?? process.env);
    const switching = switchToFabric && loader === 'vanilla' && Boolean(gameVersion);
    const planLoader = switching ? 'fabric' : loader;
    const propertiesText = await readFile(path.join(dir, 'server.properties'), 'utf8').catch(() => '');
    const values = readPropertyValues(propertiesText, ['view-distance', 'simulation-distance', 'sync-chunk-writes', 'network-compression-threshold', 'entity-broadcast-range-percentage', 'max-players']);
    const properties = planProperties(hardware, values, planLoader);
    const number = (value: string | undefined) => value && /^\d{1,4}$/.test(value) ? Number(value) : null;
    const plannedView = number(properties.find(change => change.key === 'view-distance')?.to) ?? number(values['view-distance']);
    const modLoader = target.loader && ['fabric', 'quilt', 'forge', 'neoforge'].includes(target.loader) ? target.loader : null;
    const serverMods = modLoader ? await listMods(dir, 'server', modLoader).catch(() => []) : [];
    const args = server.profile.args;
    const currentHeap = parseMaxHeapMiB(args);
    // Forge-style argument files can set the heap themselves: never claim a memory change that can't be proven.
    let argFileHeap = false;
    for (const arg of args.filter(value => value.startsWith('@'))) {
      const text = await readFile(path.resolve(dir, arg.slice(1)), 'utf8').catch(() => '');
      if (/-Xm[sx]|-XX:\+Use\w+GC/.test(text)) argFileHeap = true;
    }
    const memory = executable && !argFileHeap ? planMemory(hardware, { loader: planLoader, modCount: serverMods.length, modBytes: serverMods.reduce((sum, mod) => sum + mod.size, 0), maxPlayers: number(values['max-players']), viewDistance: plannedView, currentHeapMiB: currentHeap }) : null;
    const heap = memory?.toMiB ?? currentHeap;
    const flags = executable && !argFileHeap ? optimizedJvmFlags(heap ?? 2048, hardware.javaMajor, collector) : [];
    const newArgs = flags.length ? applyJvmPlan(args, memory ? memory.toMiB : null, flags) : [...args];
    const withoutHeap = (list: readonly string[]) => list.filter(arg => !/^-Xm[sx]/.test(arg)).join('\u0000');
    const paperFiles: Record<string, string> = {};
    if (planLoader === 'paper' || planLoader === 'purpur') {
      for (const file of PAPER_CONFIG_FILES) { const text = await readFile(path.join(dir, ...file.split('/')), 'utf8').catch(() => null); if (text !== null) paperFiles[file] = text; }
    }
    const paper = planPaperConfig(paperFiles);
    const client = this.options.modrinth ?? new ModrinthClient();
    let installedIds: string[] = [];
    let contentMods = 0;
    if (modLoader && !switching) {
      installedIds = (await readServerMods(modsDirectory(dir, 'server', modLoader)).catch(() => [])).flatMap(mod => [mod.id, ...mod.provides.map(entry => entry.id)]);
      const known = new Set([...PERFORMANCE_MODS.map(mod => mod.modId), ...LIBRARY_MOD_IDS]);
      contentMods = (await readServerMods(modsDirectory(dir, 'server', modLoader)).catch(() => [])).filter(mod => !known.has(mod.id.toLowerCase())).length;
    }
    const mods = planLoader && ['fabric', 'quilt', 'forge', 'neoforge'].includes(planLoader)
      ? await planPerformanceMods(client, { loader: planLoader, gameVersion }, { projectIds: switching ? [] : index.mods.map(mod => mod.source.projectId), modIds: installedIds, contentMods })
      : { add: [], skipped: [], present: [] };
    let fabricOffer: { mods: string[] } | null = null;
    if (loader === 'vanilla' && gameVersion && !switching) {
      const offer = await planPerformanceMods(client, { loader: 'fabric', gameVersion }, { projectIds: [], modIds: [], contentMods: 0 });
      if (offer.add.length) fabricOffer = { mods: offer.add.map(mod => mod.title) };
    }
    const gb = (mib: number) => mib % 1024 === 0 ? String(mib / 1024) : (mib / 1024).toFixed(1);
    const changes: OptimizeChange[] = [];
    if (switching) changes.push({ id: 'loader:fabric', group: 'loader', scope: 'world', title: 'Switch to Fabric', notice: 'Players join with their normal game', caution: null, hint: 'Keeps your world. Fabric runs the performance mods below.' });
    if (memory && memory.toMiB !== memory.fromMiB) {
      changes.push({ id: 'memory', group: 'memory', scope: 'pc', title: memory.fromMiB === null ? `Memory ${gb(memory.toMiB)} GB` : `Memory ${gb(memory.fromMiB)} GB → ${gb(memory.toMiB)} GB`, notice: null, caution: memory.note, hint: `Sized for ${memory.reason} on this PC.` });
    }
    if (flags.length && withoutHeap(newArgs) !== withoutHeap(args)) {
      const gc = collector && collector !== 'G1' ? collector : 'G1';
      changes.push({ id: 'java', group: 'java', scope: 'pc', title: `Java tuned for ${gb(heap ?? 2048)} GB (${gc})`, notice: null, caution: null,
        hint: collector && collector !== 'G1' ? `Keeps ${collector}, which this PC sets for all Java programs. Fewer lag spikes.` : 'Garbage collection tuned for steady ticks: fewer lag spikes.' });
    }
    for (const change of properties) changes.push({ id: `property:${change.key}`, group: 'game', scope: 'world', title: change.title, notice: change.notice, caution: change.caution, hint: change.hint });
    for (const change of paper) changes.push({ id: `paper:${change.file}:${change.path}`, group: 'paper', scope: 'world', title: change.title, notice: null, caution: null, hint: `${change.file}: ${change.path} ${change.from} → ${change.to}` });
    for (const mod of mods.add) changes.push({ id: `mod:${mod.projectId}`, group: 'mods', scope: 'world', title: `Add ${mod.title}`, notice: null, caution: null, hint: `${mod.hint} Server only: players don’t need it.` });
    const signature = createHash('sha256').update(JSON.stringify({ switching, changes: changes.map(change => [change.id, change.title]), newArgs, properties: properties.map(change => [change.key, change.to]), mods: mods.add.map(mod => mod.versionId), paper: paper.map(change => [change.file, change.path, change.to]) })).digest('hex');
    return { hardware, collector, loader, gameVersion, switching, properties, propertiesText, memory, newArgs, paper, mods, fabricOffer, changes, signature, previousTarget: index.target };
  }

  /** Fast read-only summary of whether Optimize is active for this world's current loader & Minecraft version. */
  private async optimizeStatusView(server: SavedServer, currentTarget: { loader: string | null; gameVersion: string | null }) {
    const world = await readWorldUndo(server.serverDir).catch(() => null);
    const pc = await readPcRecord(this.root, server.id).catch(() => null);
    if (!world && !pc) return null;
    const recordedLoader = pc?.loader ?? world?.loader ?? null;
    const recordedVersion = pc?.gameVersion ?? world?.gameVersion ?? null;
    let currentLoader = currentTarget.loader;
    let currentVersion = currentTarget.gameVersion;
    if ((!currentLoader || !currentVersion) && (recordedLoader || recordedVersion)) {
      const detected = await detectServer(server.serverDir).catch(() => null);
      if (!currentLoader) currentLoader = detected?.loader ?? null;
      if (!currentVersion) currentVersion = detected?.gameVersion ?? null;
    }
    const versionChanged = Boolean(
      (recordedLoader && currentLoader && recordedLoader !== currentLoader) ||
      (recordedVersion && currentVersion && recordedVersion !== currentVersion),
    );
    return {
      active: !versionChanged,
      canUndo: true,
      here: Boolean(pc),
      versionChanged,
      at: Math.max(world?.at ?? 0, pc?.at ?? 0),
      summary: pc?.summary ?? world?.summary ?? null,
      loader: recordedLoader,
      gameVersion: recordedVersion,
      before: pc?.before ?? null,
      after: pc?.after ?? null,
    };
  }

  /** Read-only: this PC's hardware, every change Optimize would make, what it leaves out and why, and Undo's state. */
  async previewOptimize(id: string, input: { switchToFabric?: boolean } = {}) {
    const server = this.selectedServer(id);
    const plan = await this.optimizePlan(server, input.switchToFabric === true);
    if (this.selectedServer(id) !== server) throw new Error('The selected server changed. Refresh before continuing.');
    const optimized = await this.optimizeStatusView(server, { loader: plan.loader, gameVersion: plan.gameVersion });
    return {
      serverId: id,
      hardware: { ...plan.hardware, summary: describeHardware(plan.hardware), tier: hardwareTier(plan.hardware) },
      collector: plan.collector,
      loader: plan.loader, gameVersion: plan.gameVersion,
      changes: plan.changes,
      skipped: plan.mods.skipped,
      present: plan.mods.present,
      fabricOffer: plan.fabricOffer,
      measure: { supported: Boolean(plan.gameVersion && compareGameVersions(plan.gameVersion, SPRINT_SINCE) >= 0) },
      optimized,
      backupName: OPTIMIZE_BACKUP,
      signature: plan.signature,
    };
  }

  /**
   * A named backup SeedHost takes before a risky change (reset, Optimize, Undo, version switch), kept out of the
   * automatic clean-up (pinned) and shown by name in Backups. It may take a free pin slot or replace an older automatic
   * pin, but never a backup the person pinned: those are promised to survive clean-up. When every slot holds the
   * person's own pins, the backup is saved unpinned and the log says so.
   */
  private async pinNamedBackup(server: SavedServer, snapshotId: string, name: string): Promise<void> {
    const currentPrefs = this.serverHostingPrefs(server.id);
    const notes = (await readBackupNotes(this.root).catch(() => ({} as Awaited<ReturnType<typeof readBackupNotes>>)))[server.id] ?? {};
    const automatic = (id: string) => AUTOMATIC_BACKUP_NAME.test(notes[id] ?? '');
    const others = currentPrefs.pinnedSnapshots.filter((id) => id !== snapshotId);
    const dropped: string[] = [];
    while (others.length >= MAX_PINNED_BACKUPS) {
      const oldestAutomatic = others.findIndex(automatic);
      if (oldestAutomatic < 0) break;
      dropped.push(...others.splice(oldestAutomatic, 1));
    }
    const pinned = others.length < MAX_PINNED_BACKUPS;
    this.hostingPrefs.servers[server.id] = {
      ...currentPrefs,
      pinnedSnapshots: pinned ? [...others, snapshotId] : others,
      releasedSnapshots: [...new Set([...currentPrefs.releasedSnapshots, ...dropped])].slice(-50),
    };
    await writeHostingPrefs(this.root, this.hostingPrefs).catch(() => undefined);
    await saveBackupNote(this.root, server.id, snapshotId, name).catch(() => undefined);
    if (pinned) this.log(`Saved pinned backup “${name}” (${snapshotId}).${dropped.length ? ' It replaced the older automatic pinned backup.' : ''}`, server.id);
    else this.log(`Saved backup “${name}” (${snapshotId}). Kept your ${others.length} pinned backups, so this one isn’t pinned and later clean-up may remove it. Unpin one in Backups to keep it.`, server.id);
  }

  /** Measure on a throwaway copy with a fresh test world; never fails the caller (null = not measured). */
  private async measureOptimize(server: SavedServer, gameVersion: string | null): Promise<BenchmarkReading | null> {
    if (!server.profile.executable) return null;
    const profile = validateLaunchProfile({ ...server.profile, args: [...server.profile.args] });
    const parent = path.join(this.root, 'optimize', 'measure');
    try {
      await mkdir(parent, { recursive: true });
      const measure = this.options.optimizeBenchmark;
      const reading = await runBenchmark({
        serverDir: server.serverDir, scratchParent: parent, executable: profile.executable, args: profile.args, gameVersion,
        startTimeoutMs: Math.max(300, profile.startTimeoutSeconds) * 1000, stopTimeoutMs: Math.max(60, profile.stopTimeoutSeconds) * 1000,
        ...(measure ? { runServer: (dir: string) => measure({ dir, profile }) } : {}),
      });
      this.log(`Measured on a test copy: started in ${reading.startSeconds ?? '?'} s${reading.mspt !== null ? `, ${reading.mspt} ms per tick under load` : ''}${reading.memoryMiB !== null ? `, ${reading.memoryMiB} MiB of memory` : ''}.`, server.id);
      return { startSeconds: reading.startSeconds, mspt: reading.mspt, memoryMiB: reading.memoryMiB };
    } catch (error) {
      this.log('Couldn’t measure the server on a test copy: ' + String((error as Error)?.message ?? error).slice(0, 300), server.id);
      return null;
    }
  }

  /**
   * Optimize this world for THIS PC: a pinned “Before optimizing” backup first; a measurement on a test copy; then the
   * plan (Fabric for Vanilla when asked, performance mods, server.properties, Paper settings, memory and Java flags);
   * a test start until the server is fully up; a second measurement. Anything failing puts the world, mods, settings
   * and launch settings back exactly as the backup holds them. Undo (undoOptimize) takes it back later.
   * Group worlds: the files travel with the world; memory and Java flags stay this PC's own.
   */
  async optimizeServer(id: string, input: { switchToFabric?: boolean; signature?: string } = {}) {
    this.assertStopped();
    const switchToFabric = input.switchToFabric === true;
    return this.operation('optimizeServer', token => this.editGroupWorld(token, async () => {
      this.cancelPendingCrashRestart();
      const server = await this.editableServer(id);
      if (!server.profile.executable) throw new Error('Choose Java for this server first (Settings → Memory or the setup guide).');
      await Promise.all([assertModInstallComplete(server.serverDir), assertServerFileTransactionsComplete(server.serverDir)]);
      this.setBusy('optimizeServer: checking this PC');
      const plan = await this.optimizePlan(server, switchToFabric);
      if (input.signature !== undefined && input.signature !== plan.signature) throw new Error('The plan changed. Review it again.');
      if (!plan.changes.length) throw new Error('Already optimized for this PC. Nothing to change.');
      const ledger = this.ledger();
      const previousProfile = validateLaunchProfile({ ...server.profile, args: [...server.profile.args] });
      this.setBusy('optimizeServer: backing up the world');
      const safety = await createSnapshot(server.serverDir, server.storeDir, server.snapshotId, SNAPSHOT_OPTIONS);
      await ledger.updateSnapshot(safety.id);
      server.snapshotId = safety.id;
      await this.persist();
      await this.pinNamedBackup(server, safety.id, OPTIMIZE_BACKUP);
      this.setBusy('optimizeServer: measuring before');
      const before = await this.measureOptimize(server, plan.gameVersion);
      const applied: string[] = [];
      const skipped = [...plan.mods.skipped];
      const modsAdded: string[] = [];
      let touched = false, startFailed = false;
      let testStart: { ok: boolean; seconds?: number; skipped?: string } = { ok: false };
      let after: BenchmarkReading | null = null;
      try {
        const beforeFiles = await statTree(server.serverDir);
        let args = plan.newArgs;
        if (plan.switching) {
          this.setBusy('optimizeServer: switching to Fabric');
          const staging = await mkdtemp(path.join(this.root, 'server-upgrade-'));
          try {
            const prepared = await (this.options.serverSetup ?? new ServerSetupClient()).prepare(staging, {
              name: setupNameForExistingServer(server.name), loader: 'fabric', gameVersion: plan.gameVersion!, javaExecutable: server.profile.executable,
              memoryMiB: Math.max(512, Math.min(65536, parseMaxHeapMiB(server.profile.args) ?? 2048)), eulaAccepted: true,
            }, { runtimeRoot: path.join(this.root, 'runtimes') });
            touched = true;
            server.profile = await applyPreparedServerUpgrade(server.serverDir, server.profile, prepared);
          } finally { await rm(staging, { recursive: true, force: true }).catch(() => undefined); }
          const heap = plan.memory?.toMiB ?? parseMaxHeapMiB(server.profile.args);
          args = applyJvmPlan(server.profile.args, plan.memory ? plan.memory.toMiB : null, optimizedJvmFlags(heap ?? 2048, plan.hardware.javaMajor, plan.collector));
          applied.push('Switched to Fabric');
        }
        if (plan.mods.add.length) {
          this.setBusy('optimizeServer: adding performance mods');
          const client = this.options.modrinth ?? new ModrinthClient();
          for (const mod of plan.mods.add) {
            try {
              touched = true;
              const result = await this.guardModChange(server, 'add', mod.title,
                () => installMod(server.serverDir, path.join(this.root, 'mod-downloads'), client, { projectId: mod.projectId, targets: ['server'] }),
                value => value.installed[0]?.title ?? mod.title, { restoreOnRefusal: true, restoreOnError: true });
              modsAdded.push(...result.installed.map(entry => entry.projectId));
              applied.push(`Added ${mod.title}`);
            } catch (error) {
              skipped.push({ title: mod.title, reason: String((error as Error)?.message ?? error).replace(/\s+/g, ' ').slice(0, 160) });
            }
          }
        }
        this.setBusy('optimizeServer: tuning settings');
        if (plan.properties.length) {
          touched = true;
          const file = path.join(server.serverDir, 'server.properties');
          const current = await readFile(file, 'utf8').catch(() => '');
          await atomicReplace(file, patchOptimizationProperties(current, Object.fromEntries(plan.properties.map(change => [change.key, change.to]))));
          applied.push(...plan.properties.map(change => change.title));
        }
        for (const file of new Set(plan.paper.map(change => change.file))) {
          touched = true;
          const full = path.join(server.serverDir, ...file.split('/'));
          await atomicReplace(full, applyPaperChanges(await readFile(full, 'utf8'), plan.paper.filter(change => change.file === file)));
        }
        applied.push(...plan.paper.map(change => change.title));
        server.profile = validateLaunchProfile({ ...server.profile, args });
        await this.persist();
        applied.push(...plan.changes.filter(change => change.scope === 'pc').map(change => change.title));
        const changed = changedPaths(beforeFiles, await statTree(server.serverDir));
        const properties: Record<string, [string | null, string]> = {};
        const previousValues = readPropertyValues(plan.propertiesText, plan.properties.map(change => change.key));
        for (const change of plan.properties) properties[change.key] = [previousValues[change.key] ?? null, change.to];
        const finalLoader = plan.switching ? 'fabric' : plan.loader;
        await writeWorldUndo(server.serverDir, server.storeDir, safety.id, changed, { at: Date.now(), switchedToFabric: plan.switching, modsAdded, properties, previousTarget: plan.previousTarget, summary: null, loader: finalLoader, gameVersion: plan.gameVersion });
        this.setBusy('optimizeServer: test-starting the server');
        const check = await this.testStartServer(server);
        if ('reason' in check) { startFailed = true; throw new Error(check.reason); }
        testStart = check;
        this.setBusy('optimizeServer: measuring after');
        after = await this.measureOptimize(server, plan.gameVersion);
      } catch (error) {
        const reason = String((error as Error)?.message ?? error).slice(0, 700).replace(/\s*$/, '');
        try { await this.rollBackSwitch(server, safety.id, previousProfile, touched); }
        catch (rollback) {
          throw new Error(`Couldn’t optimize (${reason}), and the previous files couldn’t be put back automatically: ${String((rollback as Error)?.message ?? rollback).slice(0, 200)} Restore the backup “${OPTIMIZE_BACKUP}” from Backups.`, { cause: error });
        }
        this.log(`Optimize undone: ${reason}`, server.id);
        const why = /[.!?]$/.test(reason) ? reason : reason + '.';
        throw new Error(`Couldn’t optimize: ${startFailed ? `the server didn’t start with the changes. ${why}` : why} Your world, mods and settings are back as they were.`, { cause: error });
      }
      const summary = summarizeBenchmark(before, after);
      const recordFile = path.join(server.serverDir, UNDO_DIR, 'undo.json');
      const record = JSON.parse(await readFile(recordFile, 'utf8'));
      await writeFile(recordFile, JSON.stringify({ ...record, summary }, null, 2), 'utf8');
      await writePcRecord(this.root, { version: 1, at: Date.now(), serverId: server.id, previousProfile, appliedArgs: [...server.profile.args], summary, before, after, loader: plan.switching ? 'fabric' : plan.loader, gameVersion: plan.gameVersion });
      const done = await createSnapshot(server.serverDir, server.storeDir, server.snapshotId, SNAPSHOT_OPTIONS);
      await ledger.updateSnapshot(done.id);
      server.snapshotId = done.id;
      await this.persist();
      this.modDetailsCache = null;
      this.modVerificationCache.clear();
      this.log(`Optimized ${server.name} for this PC (${describeHardware(plan.hardware)}).${summary ? ' ' + summary + '.' : ''} Backup “${OPTIMIZE_BACKUP}” is pinned in Backups.`, server.id);
      return { backupSnapshotId: safety.id, backupName: OPTIMIZE_BACKUP, summary, before, after, applied, skipped, testStart };
    }));
  }

  /**
   * Take Optimize back: a pinned backup first, then every file it changed gets its previous bytes (a setting changed by
   * hand since is kept), and this PC's launch settings go back exactly. The world itself keeps its progress.
   */
  async undoOptimize(id: string): Promise<{ backupName: string; restored: number; kept: string[]; launchSettings: boolean }> {
    this.assertStopped();
    return this.operation('undoOptimize', token => this.editGroupWorld(token, async () => {
      this.cancelPendingCrashRestart();
      const server = await this.editableServer(id);
      const world = await readWorldUndo(server.serverDir);
      const pc = await readPcRecord(this.root, server.id);
      if (!world && !pc) throw new Error('Nothing to undo: this world isn’t optimized.');
      const ledger = this.ledger();
      const safety = await createSnapshot(server.serverDir, server.storeDir, server.snapshotId, SNAPSHOT_OPTIONS);
      await ledger.updateSnapshot(safety.id);
      server.snapshotId = safety.id;
      await this.persist();
      await this.pinNamedBackup(server, safety.id, UNDO_OPTIMIZE_BACKUP);
      const result = world ? await undoWorld(server.serverDir, world, patchOptimizationProperties) : { restored: 0, kept: [] };
      if (pc) {
        server.profile = validateLaunchProfile(pc.previousProfile);
        await this.persist();
        await removePcRecord(this.root, server.id);
      }
      const done = await createSnapshot(server.serverDir, server.storeDir, server.snapshotId, SNAPSHOT_OPTIONS);
      await ledger.updateSnapshot(done.id);
      server.snapshotId = done.id;
      await this.persist();
      this.modDetailsCache = null;
      this.modVerificationCache.clear();
      this.log(`Undid Optimize: ${result.restored} file(s) put back${result.kept.length ? `, ${result.kept.length} changed since and kept` : ''}${pc ? ', launch settings restored' : ''}.`, server.id);
      return { backupName: UNDO_OPTIMIZE_BACKUP, restored: result.restored, kept: result.kept, launchSettings: Boolean(pc) };
    }));
  }

  async importExisting(source: string, confirmedStopped: boolean): Promise<void> {
    this.assertStopped();
    if (!confirmedStopped) throw new Error('Confirm the source server is stopped before importing');
    await this.operation('importServer', async () => {
      this.assertCapacity(1);
      const result = await importServer(source, path.join(this.root, 'managed'), SNAPSHOT_OPTIONS);
      // A folder without server.properties would start with Minecraft's own file; write the new-world defaults into
      // the managed copy instead (never the user's folder). A server's own file is kept exactly as it is.
      const handle = await open(path.join(result.serverDir, 'server.properties'), 'wx').catch(error => { if (error.code === 'EEXIST') return null; throw error; });
      if (handle) try { await handle.writeFile(newServerProperties('')); await handle.sync(); } finally { await handle.close(); }
      const ledgerFile = path.join(this.root, `ownership-${randomUUID()}.sqlite`);
      await new OwnershipLedger(ledgerFile, this.identity.fingerprint).initialize(result.snapshot.id);
      this.addServer({
        id: newServerId(), name: path.basename(source), serverDir: result.serverDir, storeDir: result.storeDir, snapshotId: result.snapshot.id,
        profile: validateLaunchProfile({ executable: '', args: [] }, true), ledgerFile, group: null,
      });
      await this.persist();
      this.log('Imported a separate managed copy. Original folder was not modified.');
    });
  }

  async saveProfile(profile: LaunchProfileInput): Promise<void> {
    this.assertStopped();
    await this.operation('saveProfile', async () => {
      if (!this.activeServer()) throw new Error('No server imported');
      this.requireActive().profile = validateLaunchProfile(profile);
      await this.persist();
    });
  }

  async configureSimpleProfile(input: SimpleProfileInput): Promise<void> {
    this.assertStopped();
    input = validateSimpleProfileInput(input);
    assertMemoryFitsThisPC(input.memoryMiB);
    await this.operation('configureSimpleProfile', async () => {
      const server = this.activeServer();
      if (!server) throw new Error('No server imported');
      await probeJava(input.javaExecutable);
      let args = [...server.profile.args];
      if (!args.length) {
        const entries = await readdir(server.serverDir, { withFileTypes: true });
        if (entries.some(e => e.isFile() && /\.(?:sh|bat|cmd|ps1)$/i.test(e.name))) throw new Error('Use advanced Launch profile for a scripted server');
        const candidates = entries.filter(e => e.isFile() && /^(?:server|minecraft_server[._][\w.+-]+|fabric-server-launch|paper-server|purpur-server)\.jar$/i.test(e.name));
        const allJars = entries.filter(e => e.isFile() && /\.jar$/i.test(e.name));
        // A Fabric layout deliberately contains its Vanilla dependency beside its launcher.
        const fabric = candidates.find(e => e.name === 'fabric-server-launch.jar');
        const jar = fabric && allJars.every(e => e.name === 'server.jar' || e.name === fabric.name) ? fabric.name : allJars.length === 1 && candidates.length === 1 ? candidates[0]!.name : undefined;
        if (!jar) throw new Error('Use advanced Launch profile: no unambiguous server JAR command was found');
        args = ['-jar', jar, 'nogui'];
      }
      // JVM argument files may override later command-line heap flags; never claim a RAM change we cannot prove.
      for (const arg of args.filter(a => a.startsWith('@'))) {
        const filename = path.resolve(server.serverDir, arg.slice(1));
        if (!filename.startsWith(server.serverDir + path.sep)) throw new Error('Use advanced Launch profile for external argument files');
        let handle;
        try {
          const stat = await lstat(filename);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw new Error('Use advanced Launch profile for unsafe argument files');
          handle = await open(filename, 'r');
          const buffer = Buffer.alloc(65537); const {bytesRead} = await handle.read(buffer, 0, buffer.length, 0);
          if (bytesRead > 65536 || /-Xm[sx]|@[\w./\\]/.test(buffer.subarray(0, bytesRead).toString('utf8'))) throw new Error('Use advanced Launch profile: RAM is controlled by an argument file');
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        finally { await handle?.close(); }
      }
      args = withoutJvmHeapArgs(args);
      if (input.customJavaArgs) args = withCustomJavaArgs(args, input.customJavaArgs);
      const profile = validateLaunchProfile({ ...server.profile, executable: input.javaExecutable, args: ['-Xms512M', `-Xmx${input.memoryMiB}M`, ...args] });
      const previous = server.profile;
      server.profile = profile;
      try { await this.persist(); } catch (error) { server.profile = previous; throw error; }
    });
  }

  async saveGameGateway(input: unknown): Promise<void> {
    this.assertStopped();
    const config = validateGameGateway(input);
    await this.operation('saveGameGateway', async () => {
      if (config.enabled) this.requireRelay();
      await this.closeGameGateway();
      await saveGameGatewayConfig(this.root, config);
    });
  }

  private async closeGameGateway(): Promise<void> {
    this.gatewayEpoch++;
    const tunnel = this.gatewayTunnel;
    this.gatewayTunnel = undefined;
    this.gatewayState = { state: 'off', detail: 'No local host tunnel is active' };
    try { await tunnel?.close(); } catch (error) { this.log('Gateway cleanup error: ' + String(error)); }
  }

  private async startGameGateway(): Promise<void> {
    const config = await readGameGateway(this.root);
    if (config.error) { this.gatewayState = { state: 'error', detail: config.error }; return; }
    if (!config.enabled) return;
    const epoch = this.gatewayEpoch;
    // The shared player address forwards to the world THIS PC is hosting right now, on that world's own
    // server-port. Every world has its own port, and the saved value belongs to whichever world was selected
    // when it was written, so a stale port would hand friends to a different world on this PC (or to nothing).
    const running = this.activeServer();
    if (!running || this.process?.state !== 'running') {
      this.gatewayState = { state: 'error', detail: 'The shared player address forwards only while this PC is running a world; nothing is running here to forward to.' };
      this.log('Player gateway not started: no managed world is running on this PC. Its address is not ready.');
      return;
    }
    const localPort = await readServerPort(running.serverDir);
    if (epoch !== this.gatewayEpoch) return;
    if (localPort !== config.localPort) {
      try {
        await saveGameGatewayConfig(this.root, { enabled: true, localPort });
        this.log(`The shared player address now forwards to this world's Minecraft port ${localPort} (it pointed at ${config.localPort}).`);
      } catch (error) {
        this.log('The shared player address could not be pointed at this world’s Minecraft port: ' + String((error as Error).message).slice(0, 300));
      }
    }
    try {
      const ownership = await this.ledger().status();
      if (this.process?.state !== 'running' || ownership.owner !== this.identity.fingerprint || ownership.state !== 'hosting' || !ownership.lineage) throw new Error('Gateway requires the running local owner');
      const relay = this.requireRelay();
      const custody = await relayStatus(this.identity, relay);
      if (!custody || custody.owner !== this.identity.fingerprint || custody.state !== 'transferred' || custody.pendingTarget !== null || custody.generation !== ownership.generation) throw new Error('Park and Claim once to establish confirmed relay custody before forwarding');
      const tunnel = await startHostGameGateway(this.identity, relay, localPort, {
        expectedRoute: { generation: ownership.generation, lineage: ownership.lineage },
        onStatus: status => { if (epoch === this.gatewayEpoch) this.gatewayState = status; },
      });
      if (epoch !== this.gatewayEpoch || this.process?.state !== 'running') await tunnel.close();
      else this.gatewayTunnel = tunnel;
    } catch (error) {
      if (epoch === this.gatewayEpoch) this.gatewayState = { state: 'error', detail: String((error as Error).message).slice(0, 512) };
      this.log('Player gateway unavailable; local server remains running. ' + String((error as Error).message));
    }
  }

  async checkGameGateway() {
    const config = await readGameGateway(this.root);
    if (config.error || !this.relayPeer()) return { enabled: false, host: null, port: null, ready: false, detail: config.error ?? 'No relay is configured' };
    try { return await gatewayStatus(this.identity, this.requireRelay()); }
    catch (error) { return { enabled: false, host: null, port: null, ready: false, detail: String((error as Error).message).slice(0, 512) }; }
  }

  async startServer(approved: boolean): Promise<void> {
    if (!approved) throw new Error('Confirm that you trust the server executables and mods');
    await this.startServerWithApproval(async () => true);
  }

  /** `keepConsole` keeps the earlier output on screen (an automatic restart after a crash); every other start clears it. */
  async startServerWithApproval(confirm: (approval: LaunchApproval) => Promise<boolean>, options: { keepConsole?: boolean } = {}): Promise<void> {
    this.assertStopped();
    const group = this.activeServer()?.group;
    if (group) return this.startGroupWithApproval(group.fingerprint, confirm, { keepConsole: options.keepConsole === true });
    const active = this.activeServer();
    if (active && !options.keepConsole) this.clearServerLogs(active.id);
    const since = Date.now();
    await this.operation('startServer', async () => {
      try { await this.withStepTimer('Started', 'Start failed', () => this.launchInsideOperation(confirm)); }
      catch (error) {
        const server = this.activeServer();
        if (!server) throw error;
        const reason = await this.startFailureReason(server, error, since);
        if (reason === String((error as Error)?.message ?? error)) throw error;
        const plain = new Error(reason, { cause: error });
        const code = (error as { code?: unknown })?.code;
        if (typeof code === 'string') Object.assign(plain, { code });
        throw plain;
      }
    });
  }

  /** Explicit group-targeted execution consent, including membership with no local server. */
  async startGroup(fingerprint: string, approved: boolean, options: SharedInstallOptions = {}): Promise<void> {
    if (!approved) throw new Error('Confirm that you trust the server executables and mods');
    await this.startGroupWithApproval(fingerprint, async () => true, options);
  }

  /**
   * `options.location` is where a group world that is not on this PC yet is installed: a folder the user chose, or
   * null / absent for Seed Hosting's own folder. It is checked before anything is asked of the group, and ignored when
   * the world is already on this PC.
   */
  async startGroupWithApproval(fingerprint: string, confirm: (approval: LaunchApproval) => Promise<boolean>, options: SharedInstallOptions & { keepConsole?: boolean } = {}): Promise<void> {
    if (!fingerprintOK(fingerprint)) throw new Error('Invalid hosting group');
    this.assertStopped();
    if (!options.keepConsole) for (const server of this.saved.servers) if (server.group?.fingerprint === fingerprint) this.clearServerLogs(server.id);
    await this.operation('startGroup: syncing', token => this.withStepTimer('Started', 'Start failed', async () => {
      const endSync = this.stepTimer?.begin('group sync');
      // A world stranded in a group that doesn't store it goes back to the group that does, before anything else.
      const strandedWorld = this.saved.servers.find(server => server.group?.fingerprint === fingerprint);
      if (strandedWorld) fingerprint = (await this.repairBindingInside(strandedWorld))?.fingerprint ?? fingerprint;
      const pending = this.saved.pendingGroups.find(group => group.fingerprint === fingerprint);
      const bound = this.saved.servers.filter(server => server.group?.fingerprint === fingerprint);
      if (bound.length > 1) throw new Error('Ambiguous hosting group binding');
      if (pending && bound.length) throw new Error('Conflicting hosting group binding');
      if (!pending && !bound[0]) throw new Error('This PC has not joined that hosting group');
      const container = pending ? await this.sharedInstallContainer(options.location) : undefined;
      // Refuse a replacement start BEFORE any custody work: an unresolved admitted start (including a final
      // snapshot whose Stop acknowledgment was lost) still holds the exact reservation the relay can resolve.
      if (bound[0]) await this.assertNoUnresolvedAdmission(bound[0].id);
      const peer = this.saved.peers.find(peer => peer.fingerprint === fingerprint);
      if (!peer) throw new Error('Missing pinned hosting group endpoint');
      let initial = await this.reachRelay(peer, 'Hosting status is unknown; nothing was started.');
      if (initial?.state === 'offered' && initial.pendingTarget !== this.identity.fingerprint && (await relayFriends(this.identity, peer)).canManage) {
        await relayRecoverCheckout(this.identity, peer, initial.pendingTarget!);
        initial = await this.reachRelay(peer, 'Recovered checkout readback unavailable; nothing was started.');
      }
      // Fast-path: if this PC ALREADY holds matching local ownership for this bound world and no pending start,
      // launch directly without an unnecessary park+claim snapshot/copy round-trip. Stop will publish all changes.
      let fastLocalOwner = false;
      if (bound[0] && initial?.state === 'transferred' && initial.owner === this.identity.fingerprint && initial.pendingStart === false) {
        const local = await new OwnershipLedger(bound[0].ledgerFile, this.identity.fingerprint).statusOrNull().catch(() => undefined);
        if (local && local.state === 'owned' && local.owner === this.identity.fingerprint && !local.offer &&
            local.lineage && local.generation === initial.generation && local.snapshotId === initial.snapshotId &&
            bound[0].snapshotId === initial.snapshotId) {
          fastLocalOwner = true;
        }
      }
      // Reject a known local conflict before publishing or cycling this holder's custody.
      if (bound[0] && !fastLocalOwner) await preflightMinecraftPort(bound[0].serverDir);
      if (!initial) {
        this.setBusy('startGroup: publishing initial stopped server');
        if (bound[0]) {
          this.saved.activeServerId = bound[0].id;
          await this.park();
        } else await relayInitialPublish(this.identity, peer);
      }
      if (fastLocalOwner && bound[0]) {
        if (this.saved.activeServerId !== bound[0].id) {
          this.saved.activeServerId = bound[0].id;
          await this.persist();
        }
      } else {
        this.setBusy('startGroup: acquiring');
        if (pending) await this.claimIntoNewServer(pending, token, container);
        else {
          if (!bound[0]) throw new Error('This PC has not joined that hosting group');
          this.saved.activeServerId = bound[0].id;
          await this.persist();
          // Only the still safely-owned stopped holder may publish local edits; legacy uncertain holders remain fenced.
          let preStatus: RelayStatus | null | undefined = initial ?? undefined;
          if (initial?.state === 'transferred' && initial.owner === this.identity.fingerprint) {
            this.setBusy('startGroup: publishing stopped changes');
            await this.park();
            preStatus = undefined;
          }
          await this.claimBoundServer(this.requireRelay(), token, 'host', preStatus);
        }
      }
      endSync?.();
      const server = this.requireActive();
      // From here on this PC holds the group's world. If it doesn't end up hosting it — Java or a mod crashes while
      // starting, the port is taken, the launch settings are wrong, or the trust prompt is cancelled — the world goes
      // straight back to the group so anyone in it can start it, and the person who pressed Start sees why.
      const launchedAt = Date.now();
      let parallelGroupAddress: Promise<boolean> | undefined;
      try {
        const beforeProfile = JSON.stringify(server.profile);
        if (this.options.resolveGroupLaunchProfile) {
          server.profile = validateLaunchProfile(await this.options.resolveGroupLaunchProfile(server.serverDir, Object.freeze({ ...server.profile, args: [...server.profile.args] })));
        } else {
          if (!server.profile.executable) throw new Error('Configure an approved local Java runtime and launch profile before starting this group');
          const [, args] = await Promise.all([
            probeJava(server.profile.executable),
            groupJavaLaunchArgs(server.serverDir, server.profile.args),
          ]);
          server.profile = validateLaunchProfile({ ...server.profile, args });
        }
        if (JSON.stringify(server.profile) !== beforeProfile) await this.persist();
        this.setBusy('startGroup: starting');
        // Start the group's playit agent / game tunnel as soon as Minecraft spawns (in parallel with world loading).
        await this.launchInsideOperation(confirm, () => {
          parallelGroupAddress ??= this.timed('group address', () => this.startGroupSharedAddress(server)).catch(() => false);
        });
      } catch (error) {
        if (parallelGroupAddress) {
          await parallelGroupAddress.catch(() => undefined);
          await this.stopGroupSharedAddress().catch(() => undefined);
        }
        if (this.groupHandbackCheckMs === 0) throw error;
        throw await this.handBackAfterFailedStart(server, error, launchedAt);
      }
      if (this.process?.pid === undefined && this.groupHandbackCheckMs > 0) {
        if (parallelGroupAddress) {
          await parallelGroupAddress.catch(() => undefined);
          await this.stopGroupSharedAddress().catch(() => undefined);
        }
        // Nothing is running (the trust prompt was cancelled, or the server already exited): nothing to host.
        await this.handBackAfterFailedStart(server, null, launchedAt);
        return;
      }
      // Wait for the parallel group-address startup to settle (usually already finished while Minecraft loaded).
      if (parallelGroupAddress) await parallelGroupAddress;
      else await this.timed('group address', () => this.startGroupSharedAddress(server));
      if (server.group) this.watchGroupAddressOnline(server.id, server.group.fingerprint);
    }));
  }

  private async launchInsideOperation(confirm: (approval: LaunchApproval) => Promise<boolean>, onSpawned?: () => void): Promise<void> {
      let endChecks = this.stepTimer?.begin('checks');
      try { await this.launchTimed(confirm, () => { endChecks?.(); }, () => { endChecks = this.stepTimer?.begin('checks'); }, onSpawned); }
      finally { endChecks?.(); }
  }

  private async launchTimed(confirm: (approval: LaunchApproval) => Promise<boolean>, pauseChecks: () => void, resumeChecks: () => void, onSpawned?: () => void): Promise<void> {
      this.emptySince=null; this.nextIdleProbe=0;
      this.playerSamples.clear();
      const server = this.activeServer();
      // A claim's folder install may still be unfinished (crash during the copy). Finish it from the local store
      // before anything tries to launch a half-installed world.
      if (server?.installPending) await this.ensureInstalled(server);
      if (!server?.profile.executable) throw new Error('Configure a launch profile first');
      if (server.group) await this.importSchedules(server);
      if (server.group) await this.assertNoUnresolvedAdmission(server.id);
      await Promise.all([
        assertServerFileTransactionsComplete(server.serverDir),
        assertModInstallComplete(server.serverDir),
      ]);
      // Never launch Java into a failure the mods already show: fix what can be fixed (Fabric Loader, players'-game
      // mods, an older duplicate, a missing required mod), refuse the rest in plain words.
      await this.checkModsBeforeStart(server);
      const original = JSON.stringify(server);
      const approval: LaunchApproval = Object.freeze({
        root: this.root, serverDir: server.serverDir, snapshotId: server.snapshotId,
        profile: Object.freeze({ executable: server.profile.executable, args: Object.freeze([...server.profile.args]) }),
      });
      pauseChecks();
      const confirmed = await confirm(approval);
      resumeChecks();
      if (!confirmed) return;
      // Everything launched below comes from `approval` or from metadata proven identical to what was approved.
      const revalidate = () => {
        this.assertStopped();
        if (this.activeServer() !== server || JSON.stringify(server) !== original) {
          throw new Error('Server lineage or launch profile changed during approval; approve again');
        }
      };
      revalidate();
      const ledger = this.ledger();
      const [eula, ledgerStatus, , , playerPort] = await Promise.all([
        readFile(path.join(approval.serverDir, 'eula.txt'), 'utf8').catch(() => ''),
        ledger.status(),
        assertModInstallComplete(server.serverDir),
        assertServerFileTransactionsComplete(server.serverDir),
        readServerPort(server.serverDir),
      ]);
      if (!/^\s*eula\s*=\s*true\s*$/m.test(eula)) {
        throw new Error('Minecraft EULA acceptance is missing in the managed server copy; review and accept it yourself before launching');
      }
      if (ledgerStatus.snapshotId !== approval.snapshotId) throw new Error('Snapshot revision mismatch; reconcile metadata before hosting');
      revalidate();
      await this.options.beforeServerStart?.({ id: server.id, playerPort });
      revalidate();
      await preflightMinecraftPort(server.serverDir);
      revalidate();
      await ledger.startHosting();
      let admissionAttempted = false;
      let admitted = false;
      let spawned = false;
      let revision: { generation: number; snapshotId: string; lineage: string; reservation: string } | undefined;
      try {
        revalidate();
        // Recheck after the ledger's filesystem awaits, then spawn without another await.
        await this.options.beforeServerStart?.({ id: server.id, playerPort: await readServerPort(server.serverDir) });
        revalidate();
        if (server.group) {
          // A 0.9+ group: say this PC opens its tunnels to an address kept online elsewhere (an older group never sees it).
          let tunnels = false;
          try {
            const view = await relayAlwaysOnStatus(this.identity, this.requireRelay());
            this.groupKeepOnline.set(server.group.fingerprint, view);
            this.groupKeepOnlineAt.set(server.group.fingerprint, Date.now());
            tunnels = true;
          } catch (error) {
            if (error instanceof RelayTooOld) tunnels = false;
            else throw error;
          }
          revalidate();
          const authority = await ledger.status();
          if (!authority.lineage) throw new Error('Group hosting requires verified lineage');
          revision = { generation: authority.generation, snapshotId: authority.snapshotId, lineage: authority.lineage, reservation: randomUUID() };
          this.groupHostReservation = { version: 1, serverId: server.id, deviceId: this.identity.fingerprint, relayFingerprint: this.requireRelay().fingerprint, revision, attempted: true, acknowledged: false, stopped: false, recoverySnapshot: null, phase: 'attempted' };
          await saveAdmission(this.root, this.groupHostReservation);
          admissionAttempted = true;
          await relayHostState(this.identity, this.requireRelay(), 'host-start', revision, { tunnels });
          admitted = true;
          this.groupHostReservation.acknowledged = true;
          this.groupHostReservation.phase = 'acknowledged';
          await saveAdmission(this.root, this.groupHostReservation);
          revalidate();
        }
        await preflightMinecraftPort(server.serverDir);
        const [logGuard, aot] = await Promise.all([
          guardOversizedServerLog(approval.serverDir),
          resolveJavaAotArgs({
            cacheRoot: path.join(this.root, 'aot-cache'),
            serverDir: approval.serverDir,
            executable: approval.profile.executable,
            args: approval.profile.args,
          }),
        ]);
        if (logGuard.rotated) {
          this.log(`Trimmed oversized logs/latest.log (${((logGuard.originalBytes ?? 0) / (1024 * 1024)).toFixed(1)} MiB) before launch; tail preserved in ${logGuard.tailFile}.`, server.id);
        }
        if (aot.mode === 'use') {
          this.log('Using Java 25 AOT cache for faster startup.', server.id);
        }
        // Bedrock on: Geyser listens on a free UDP port (19132 when free), passed as a JVM property.
        const bedrock = await readBedrock(approval.serverDir).catch(() => null);
        // Only when the installed Geyser build matches what this server type can load: a world later switched to a
        // type Geyser cannot run on (or to another platform) never advertises Bedrock it cannot serve.
        const bedrockLoader = bedrock?.enabled ? await readModIndex(approval.serverDir).then((index) => modTarget(approval.serverDir, index)).then((target) => target.loader).catch(() => null) : null;
        const bedrockServable = Boolean(bedrock?.enabled && bedrock.platform && bedrockSupport(bedrockLoader).platform === bedrock.platform);
        if (bedrock?.enabled && !bedrockServable) this.log('Bedrock players are switched on, but Geyser can’t run on this server type, so Bedrock players can’t join. Turn the Bedrock switch off and on again after choosing a Paper, Purpur, Fabric or NeoForge server.', server.id);
        const wantedBedrockPort = preferredBedrockPort(await readServerPort(approval.serverDir).catch(() => null));
        const bedrockPort = bedrockServable ? await chooseBedrockPort(this.options.bedrockPortFree, wantedBedrockPort) : null;
        // Launch profiles start Java; a non-Java fixture process never receives the JVM property.
        const launchArgs = withBedrockPort(aot.args, bedrockPort, approval.profile.executable);
        revalidate();
        this.tickHealth.reset();
        this.clearLivePlayers(server.id);
        this.cancelPendingCrashRestart();
        this.crashRestartPaused.delete(server.id);
        const launched = new ServerProcess({
          executable: approval.profile.executable, args: launchArgs, cwd: approval.serverDir,
          startTimeoutMs: server.profile.startTimeoutSeconds * 1000, stopTimeoutMs: server.profile.stopTimeoutSeconds * 1000,
        });
        this.process = launched;
        this.controlledProcess = launched;
        this.launchHeap = { process: launched, maxMiB: parseMaxHeapMiB(launchArgs) };
        this.bedrockLaunch = bedrockPort === null ? undefined : { process: launched, serverId: server.id, port: bedrockPort };
        if (bedrockPort !== null) this.log(`Bedrock players can join on UDP port ${bedrockPort}${bedrockPort === wantedBedrockPort ? '' : ` (${wantedBedrockPort} is in use on this PC)`}.`, server.id);
        launched.on('line', (line: string) => {
          this.tickHealth.ingestLine(line);
          this.ingestPlayerLog(server.id, line);
          if (this.hideTickProbeReply(launched, line)) return;
          this.log(line, server.id);
        });
        let spawnNotified = false;
        launched.on('state', (state: string) => {
          if (state === 'offline' || state === 'failed') this.clearLivePlayers(server.id);
          // 'starting' is emitted synchronously after spawn; even a child that immediately exits
          // counts as launched. ENOENT with no child PID is provably pre-spawn.
          if (launched.pid !== undefined) spawned = true;
          if (state === 'starting' && launched.pid !== undefined && !spawnNotified) {
            spawnNotified = true;
            try { this.options.onServerSpawned?.({ id: server.id, serverDir: server.serverDir, playerPort }); } catch { /* callback must never break launch */ }
            try { onSpawned?.(); } catch { /* callback must never break launch */ }
          }
          // Name the process in the admission journal: after a restart that is how this PC proves it is gone before
          // handing the world back by itself.
          const journal = this.groupHostReservation;
          if (state === 'starting' && launched.pid !== undefined && journal?.serverId === server.id && journal.pid === undefined) {
            journal.pid = launched.pid;
            journal.launchedAt = Date.now();
            journal.executable = approval.profile.executable;
            void saveAdmission(this.root, journal).catch(() => undefined);
          }
          if (this.process === launched) this.emitStateEvent();
          if ((state !== 'offline' && state !== 'failed') || this.process !== launched || this.controlledProcess === launched) return;
          if (this.failedStop?.process === launched) {
            // The person pressed Stop and Java needed longer than the stop timeout. Its exit ends their Stop: it is
            // not a crash and must never restart the server. Ownership stays uncertain (set when the Stop timed out),
            // so Confirm stopped & recover still checks the save before anything else happens.
            this.failedStop = undefined;
            this.closeGroupHostSession();
            void this.closeGameGateway();
            this.log('Java finished stopping after the stop timeout. Its save was not verified: press Confirm stopped & recover to check it and take a fresh backup.', server.id);
            this.emitStateEvent();
            return;
          }
          this.closeGroupHostSession();
          void this.closeGameGateway();
          this.unexpectedExit = ledger;
          const exitServerId = server.id, exitServerDir = server.serverDir, isGroup = Boolean(server.group);
          const afterExit = () => { void this.handleUnexpectedCrash(exitServerId, exitServerDir, isGroup).catch(() => undefined); };
          // A group world whose server stopped by itself goes back to the group once the process has fully closed.
          if (isGroup) void launched.whenClosed().then(() => this.scheduleGroupHandback());
          if (!this.busy) void this.operation('processExit', async () => {}).then(afterExit, (error) => { this.log('Ownership recovery error: ' + String(error)); afterExit(); });
          else afterExit();
        });
        pauseChecks();
        await this.timed('Minecraft loaded in', () => launched.start());
        // These mods started: remember them, so a later change that breaks the server can be undone exactly.
        await this.rememberWorkingModsFor(server);
        if (server.group) {
          const authority = await ledger.status();
          if (!authority.lineage) throw new Error('Group hosting requires verified lineage');
          try {
            await this.openGroupHostSession(revision!, server.id, server.group.fingerprint);
          } catch (error) {
            // Execution was already admitted and the tracked process is running. Lost telemetry is UNKNOWN,
            // not a failed launch or released authority; keep the hosting ledger so orderly Stop can publish.
            this.hostSessionRevision = undefined;
            this.log('Hosting is running locally, but the group could not observe it: ' + String(error));
          }
        }
        await this.timed('public address', () => this.startGameGateway());
      } catch (error) {
        if (!spawned && (!admissionAttempted || admitted)) {
          try {
            // Only acknowledged exact admission and proven no-spawn permits cancellation.
            // A lost host-start acknowledgment remains fenced even on this still-running PC.
            if (admitted) await relayHostState(this.identity, this.requireRelay(), 'host-cancel', revision!);
            await ledger.stopHosting(approval.snapshotId);
            if (this.groupHostReservation) { this.groupHostReservation.phase = 'cancelled'; await saveAdmission(this.root, this.groupHostReservation); }
            this.groupHostReservation = undefined;
          } catch (cancelError) {
            await ledger.markUncertain();
            throw new AggregateError([error, cancelError], 'Start failed; exact admission cancellation is unverified. Explicit recovery required.');
          }
        } else if (!server.group && spawned && this.process?.pid === undefined && this.process?.state === 'failed') {
          // A solo launch that already exited before reaching "running" hosted nothing: return ownership cleanly so
          // the user can remove a broken mod or press "Undo the last mod change" right away.
          await ledger.stopHosting(approval.snapshotId);
        } else await ledger.markUncertain();
        throw error;
      } finally {
        this.controlledProcess = undefined;
      }
  }

  /** Diagnose unexpected exits from crash-reports/ or recent console lines, and schedule bounded auto-restart if enabled. */
  private async handleUnexpectedCrash(serverId: string, serverDir: string, isGroup: boolean): Promise<void> {
    // Minecraft is gone, so the group's address must not answer from this PC anymore (nor be left running while
    // the world is later handed on).
    if (isGroup) await this.stopGroupSharedAddress().catch(() => this.log('The group’s playit agent could not be stopped after the crash. Press Stop to retry before anyone else hosts.', serverId));
    let filename: string | null = null;
    let diagnosis: CrashDiagnosis = diagnoseConsoleLines(this.serverLogs(serverId)) ?? {
      category: 'unknown',
      headline: 'Server stopped unexpectedly',
      suggestion: 'Review recent Console output or Crash reports. Earlier backups remain safe in the Backups tab.',
      description: null,
      exception: null,
      suspectedMods: [],
    };
    try {
      const reports = await listCrashReports(serverDir);
      const newest = reports[0];
      if (newest && Date.now() - newest.timestampMs < 120_000) {
        filename = newest.filename;
        diagnosis = {
          category: newest.category,
          headline: newest.headline,
          suggestion: newest.suggestion,
          description: newest.description,
          exception: newest.exception,
          suspectedMods: [...newest.suspectedMods],
        };
      }
    } catch { /* fall back to console diagnosis */ }
    this.lastCrashByServer.set(serverId, { ...diagnosis, at: Date.now(), filename });
    this.emitEvent({ type: 'crash', serverId, diagnosis });
    this.log(`Crash diagnosis: ${diagnosis.headline} — ${diagnosis.suggestion}`, serverId);

    const prefs = this.serverHostingPrefs(serverId);
    if (!prefs.autoRestartOnCrash) return;
    if (isGroup) {
      this.log('Auto-restart is off for shared group worlds: the world goes back to the group instead, so anyone in it can start it again.', serverId);
      return;
    }
    if (diagnosis.category === 'port-conflict' || diagnosis.category === 'java-version' || diagnosis.category === 'world-corrupt') {
      this.log(`Auto-restart skipped: ${diagnosis.headline} needs attention before restarting${diagnosis.category === 'world-corrupt' ? ' (restarting could make world damage worse; restore a backup from the Backups tab)' : ''}.`, serverId);
      return;
    }
    const now = Date.now();
    const recent = (this.crashRestartTimes.get(serverId) ?? []).filter(ts => now - ts < CRASH_RESTART_WINDOW_MS);
    if (recent.length >= MAX_CRASH_RESTARTS_WINDOW) {
      this.crashRestartPaused.add(serverId);
      this.log(`Auto-restart paused after ${MAX_CRASH_RESTARTS_WINDOW} crashes in 10 minutes to prevent a crash loop. Review the crash report before restarting.`, serverId);
      this.emitStateEvent();
      return;
    }
    const backoffMs = [5000, 15000, 30000][recent.length] ?? 30000;
    const scheduledAt = now + backoffMs;
    this.cancelPendingCrashRestart();
    this.crashRestartPending = { serverId, at: scheduledAt, attempt: recent.length + 1 };
    this.log(`Server exited unexpectedly; auto-restarting in ${Math.round(backoffMs / 1000)}s (attempt ${recent.length + 1}/${MAX_CRASH_RESTARTS_WINDOW}).`, serverId);
    this.emitStateEvent();
    this.crashRestartTimer = setTimeout(() => {
      this.crashRestartTimer = undefined;
      this.crashRestartPending = null;
      void (async () => {
        if (!this.opened || this.saved.activeServerId !== serverId) return;
        if (this.busy) { this.log('Auto-restart skipped: another operation was in progress. Start the server manually when it finishes.', serverId); this.emitStateEvent(); return; }
        if (!this.serverHostingPrefs(serverId).autoRestartOnCrash) return;
        if (this.process?.pid) return;
        const currentRecent = (this.crashRestartTimes.get(serverId) ?? []).filter(ts => Date.now() - ts < CRASH_RESTART_WINDOW_MS);
        currentRecent.push(Date.now());
        this.crashRestartTimes.set(serverId, currentRecent);
        try {
          const ownership = await this.ledger().status();
          if (ownership.state === 'uncertain' && ownership.owner === this.identity.fingerprint && !ownership.offer) {
            await this.recoverStopped(true);
          }
          // The crash output stays on screen: this start keeps the console.
          await this.startServerWithApproval(async () => true, { keepConsole: true });
          this.log('Auto-restart succeeded.', serverId);
        } catch (error) {
          this.log(`Auto-restart failed: ${String((error as Error).message).slice(0, 220)}`, serverId);
        }
      })();
    }, backoffMs);
    this.crashRestartTimer.unref();
  }

  /**
   * An unresolved admitted start is not replaceable by a new Start: the durable journal holds the exact
   * reservation the relay can still resolve, so a replacement would orphan it. Explicit Stop (`stopServer`)
   * or confirmed stopped-process recovery finishes it first. A resolved journal never blocks later starts.
   */
  private async assertNoUnresolvedAdmission(serverId: string): Promise<void> {
    const reservation = this.groupHostReservation ?? await readAdmission(this.root, serverId);
    if (!reservation || reservation.serverId !== serverId || !reservation.attempted) return;
    if (reservation.phase === 'stopped' || reservation.phase === 'cancelled') return;
    // An unacknowledged reservation cannot fence this world: only an admission the relay was told about can
    // outlive this PC. When the relay provably never received this reservation id, cancel it locally instead of
    // blocking every later Start; a receipt the relay does hold keeps the existing fenced recovery path.
    if (reservation.phase === 'attempted' && !reservation.acknowledged && await this.relayNeverAdmitted(reservation)) {
      reservation.phase = 'cancelled';
      await saveAdmission(this.root, reservation);
      if (this.groupHostReservation === reservation) this.groupHostReservation = undefined;
      this.log('An unacknowledged hosting admission was cancelled locally: the relay never received it.', serverId);
      return;
    }
    throw new Error('A previous hosting admission for this server is unresolved; finish it with explicit Stop or confirmed stopped-process recovery before starting again');
  }

  /**
   * Whether the pinned relay's durable observation provably does not name this reservation. Any readback error,
   * missing peer or unknown custody is "unknown", never permission to cancel.
   */
  private async relayNeverAdmitted(reservation: AdmissionJournal): Promise<boolean> {
    const relay = this.relayPeer();
    if (!relay || relay.fingerprint !== reservation.relayFingerprint) return false;
    try {
      const remote = await relayRecoveryStatus(this.identity, relay);
      return !remote.observation || remote.observation.reservation !== reservation.revision.reservation;
    } catch { return false; }
  }

  /** Called only after graceful Stop or explicit stopped-process confirmation AND durable final snapshot. */
  private async finishGroupHostReservation(serverId: string): Promise<void> {
    const reservation = this.groupHostReservation ?? await readAdmission(this.root, serverId);
    if (!reservation || reservation.serverId !== serverId || !reservation.stopped || reservation.phase === 'stopped' || reservation.phase === 'cancelled') return;
    if (reservation.deviceId !== this.identity.fingerprint) throw new Error('Admission device mismatch');
    this.groupHostReservation = reservation;
    try {
      const peer = this.requireRelay();
      if (peer.fingerprint !== reservation.relayFingerprint) throw new Error('Hosting admission relay mismatch');
      await relayHostState(this.identity, peer, 'host-stopped', reservation.revision);
    }
    catch (error) { throw new Error('Group relay unreachable or stopped admission unresolved; final snapshot is retained. Retry Stop to resolve the exact reservation and publish.', { cause: error }); }
    reservation.phase = 'stopped';
    await saveAdmission(this.root, reservation);
    this.groupHostReservation = undefined;
  }

  sendCommand(command: string): void {
    if (this.busy) throw new Error('An operation is in progress');
    if (!this.process) throw new Error('Server not running');
    this.process.sendCommand(command);
  }

  async stopServer(): Promise<void> {
    this.cancelCountdown(this.activeServer()?.id);
    await this.operation('stopServer', () => this.stopServerInsideOperation());
  }

  private stopRecovery(serverId: string): { attemptId: string } | null {
    const attempt = this.failedStop;
    return attempt && attempt.serverId === serverId && attempt.process === this.process && attempt.process.pid !== undefined
      ? { attemptId: attempt.attemptId } : null;
  }

  async forceStopServer(serverId: string, attemptId: string): Promise<void> {
    this.cancelCountdown(serverId);
    await this.operation('forceStopServer', async () => {
      const server = this.activeServer(), process = this.process;
      if (!process || server?.id !== serverId || this.stopRecovery(serverId)?.attemptId !== attemptId) {
        throw new Error('This shutdown recovery action is stale; refresh the current server status.');
      }
      await this.ledger().markUncertain();
      this.controlledProcess = process;
      try {
        await process.forceStop();
        if (process.pid !== undefined) throw new Error('The owned Java process is still running.');
        this.failedStop = undefined;
        this.closeGroupHostSession();
        this.log('Java process force-stopped. Save unverified; existing world files and last verified backup were retained. No group ownership was released.');
      } finally { this.controlledProcess = undefined; }
    });
  }

  /**
   * Publish a stopped group world to the always-on PC. A group Stop ALWAYS hands the world over: that is what lets
   * friends take turns, so this deliberately ignores the park-on-stop preference. When publication fails the world is
   * already stopped and saved here, so the failure is reported with a stable code the UI can turn into a retry —
   * never as "nothing was changed".
   */
  private async publishStoppedGroupWorld(server: SavedServer, verifiedSnapshotId?: string): Promise<void> {
    try {
      await this.timed('group records', () => this.finishGroupHostReservation(server.id));
      await this.park(verifiedSnapshotId);
    } catch (error) {
      const reason = String((error as Error)?.message ?? error).slice(0, 300);
      throw Object.assign(new Error(`The server stopped and the world is saved on this PC, but the hand-off to the always-on PC did not finish: ${reason} Press Stop again to retry the hand-off.`), { code: GROUP_PUBLISH_PENDING, cause: error });
    }
  }

  private warmFileChecks(): void {
    if (this.options.warmFileChecks) this.options.warmFileChecks();
    else warmWindowsProbe();
  }

  /** The Start or Stop being timed right now (steps deeper in the call chain add their own timings to it). */
  private stepTimer?: PhaseTimer;

  /** Time `work` as one step of the current Start/Stop; just runs it when nothing is being timed. */
  private timed<T>(label: string, work: () => Promise<T>): Promise<T> {
    return this.stepTimer ? this.stepTimer.phase(label, work) : work();
  }

  /** Run a Start or Stop with a fresh step timer, then log how long it took and where the time went. */
  private async withStepTimer<T>(done: string, failed: string, work: () => Promise<T>): Promise<T> {
    const outer = this.stepTimer;
    if (outer) return work();
    const timer = new PhaseTimer();
    this.stepTimer = timer;
    try {
      const result = await work();
      this.log(timer.summary(done));
      return result;
    } catch (error) {
      this.log(timer.summary(failed));
      throw error;
    } finally {
      if (this.stepTimer === timer) this.stepTimer = undefined;
    }
  }

  private async stopServerInsideOperation(): Promise<void> {
    await this.withStepTimer('Stopped', 'Stop failed', () => this.stopServerTimed());
  }

  private async stopServerTimed(): Promise<void> {
      this.cancelPendingCrashRestart();
      this.emptySince=null; this.nextIdleProbe=0;
      this.playerSamples.clear();
      const server = this.activeServer();
      if (!server) throw new Error('No owned process is running');
      if (!this.process?.pid) {
        this.assertStopped();
        if (!server.group) throw new Error('No owned process is running');
        this.setBusy('stopServer: retrying publication');
        this.warmFileChecks();
        await this.timed('group address', () => this.stopGroupSharedAddress());
        await this.publishStoppedGroupWorld(server);
        await this.timed('tidying old backups', () => this.retainCompletedBackup(server));
        return;
      }
      if (this.stopRecovery(server.id)) throw new Error('Graceful shutdown did not finish. Wait for Java to exit or use the explicit Force stop action.');
      await this.timed('public address', () => this.closeGameGateway());
      const process = this.process;
      this.controlledProcess = process;
      let stoppedSnapshotId: string | undefined;
      try {
        this.setBusy('stopServer: stopping');
        // The safety copy checks every folder with the Windows file checker, which takes about half a second to start
        // when it has gone idle. Start it now, while Minecraft is still saving, so the copy never waits for it.
        this.warmFileChecks();
        try { await this.timed('Minecraft saved in', () => process.stop()); }
        catch (error) {
          if (process.pid !== undefined) this.failedStop = { serverId: server.id, attemptId: randomUUID(), process };
          throw error;
        }
        this.closeGroupHostSession();
        // createSnapshot returns only after objects, the manifest and their directories are flushed,
        // so the ledger never points at a revision that a power cut could lose.
        this.setBusy('stopServer: saving');
        const snapshot = await this.timed('safety copy', async () => {
          await assertServerFileTransactionsComplete(server.serverDir);
          return createSnapshot(server.serverDir, server.storeDir, server.snapshotId, SNAPSHOT_OPTIONS);
        });
        const endRecords = this.stepTimer?.begin('records');
        if (this.groupHostReservation?.serverId === server.id) {
          this.groupHostReservation.stopped = true; this.groupHostReservation.recoverySnapshot = snapshot.id; this.groupHostReservation.phase = 'snapshot-retained';
          await saveAdmission(this.root, this.groupHostReservation);
        }
        await this.ledger().stopHosting(snapshot.id);
        server.snapshotId = snapshot.id;
        stoppedSnapshotId = snapshot.id;
        await this.persist();
        endRecords?.();
        this.log('Stopped cleanly and committed final snapshot ' + snapshot.id);
      } catch (error) {
        await this.ledger().markUncertain();
        throw error;
      } finally {
        this.controlledProcess = undefined;
      }
      if (server.group) {
        // A captured group Stop includes publication. Failure leaves custody unavailable and is not success.
        this.setBusy('stopServer: publishing');
        // The group agent stops here, before the world is published, so two PCs never run it at once.
        await this.timed('group address', () => this.stopGroupSharedAddress());
        await this.publishStoppedGroupWorld(server, stoppedSnapshotId);
      }
      await this.timed('tidying old backups', () => this.retainCompletedBackup(server));
      if (this.serverHostingPrefs(server.id).backupMirrorDir) await this.timed('backup mirror', () => this.maybeMirrorSnapshot(server));
  }

  async createSnapshot(): Promise<void> {
    this.assertStopped();
    await this.operation('createSnapshot', async () => {
      const server = this.activeServer();
      if (!server) throw new Error('No server imported');
      const owner = await this.ledger().status();
      if (owner.state !== 'owned' || owner.owner !== this.identity.fingerprint) throw new Error(this.notHeldHere(server, owner));
      await Promise.all([assertModInstallComplete(server.serverDir), assertServerFileTransactionsComplete(server.serverDir)]);
      const snapshot = await createSnapshot(server.serverDir, server.storeDir, server.snapshotId, SNAPSHOT_OPTIONS);
      await this.ledger().updateSnapshot(snapshot.id);
      server.snapshotId = snapshot.id;
      await this.persist();
      const prefs = this.serverHostingPrefs(server.id);
      // Remember which backups were made on purpose so the list can label them "Manual".
      this.hostingPrefs.servers[server.id] = {
        ...prefs,
        manualSnapshots: [...new Set([...prefs.manualSnapshots, snapshot.id])].slice(-200),
      };
      await writeHostingPrefs(this.root, this.hostingPrefs).catch(() => undefined);
      this.log('Verified snapshot ' + snapshot.id);
      await this.retainCompletedBackup(server);
      await this.maybeMirrorSnapshot(server);
    });
  }

  async listSnapshots(): Promise<SnapshotRow[]> {
    const server = this.activeServer();
    if (!server) return [];
    const notes = (await readBackupNotes(this.root))[server.id] ?? {};
    const prefs = this.serverHostingPrefs(server.id);
    const pinnedSet = new Set(prefs.pinnedSnapshots);
    const manualSet = new Set(prefs.manualSnapshots);
    // Why a row cannot be deleted: the world is this backup, it is pinned, the ownership record (the group) points at
    // it, or another world sharing this store needs it. An unreadable record protects everything (fail closed).
    const ownership = await this.ledger().statusOrNull().catch(() => 'unreadable' as const);
    const recorded = new Set<string>(ownership && ownership !== 'unreadable' ? [ownership.snapshotId, ...(ownership.offer ? [ownership.offer.snapshotId] : [])] : []);
    const others = new Set(await this.otherWorldRevisions(server));
    const deleteBlock = (id: string, pinned: boolean): SnapshotRow['deleteBlock'] =>
      id === server.snapshotId ? 'current' : pinned ? 'pinned' : ownership === 'unreadable' || recorded.has(id) ? 'group' : others.has(id) ? 'other-world' : null;
    const row = (id: string, manifest: SnapshotManifest, pinned: boolean): SnapshotRow => ({ id, parentId: manifest.parentId, fileCount: manifest.files.length,
      bytes: manifest.files.reduce((sum, file) => sum + file.size, 0), current: id === server.snapshotId,
      pinned, manual: manualSet.has(id), note: notes[id] ?? null, deleteBlock: deleteBlock(id, pinned) });
    // Validate the store once instead of walking it on every revision in the chain.
    await assertSafeStore(server.storeDir);
    const rows: SnapshotRow[] = [];
    const seen = new Set<string>();
    let id: string | null = server.snapshotId;
    while (id && rows.length < 1000) {
      if (seen.has(id)) throw new Error('Snapshot history contains a cycle');
      seen.add(id);
      let manifest: SnapshotManifest;
      try { manifest = await loadManifest(server.storeDir, id); }
      catch (error) { if (rows.length && (error as NodeJS.ErrnoException).code === 'ENOENT') break; throw error; }
      rows.push(row(id, manifest, pinnedSet.has(id)));
      id = manifest.parentId;
    }
    // Retention, or deleting a backup by hand, can remove an intermediate revision, which ends the parent walk early.
    // Pinned backups and older ones cut off that way (released) are still retained and restorable, so list them too.
    for (const extraId of [...prefs.pinnedSnapshots, ...prefs.releasedSnapshots]) {
      if (seen.has(extraId)) continue;
      let manifest: SnapshotManifest;
      try { manifest = await loadManifest(server.storeDir, extraId); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
      seen.add(extraId);
      rows.push(row(extraId, manifest, pinnedSet.has(extraId)));
    }
    return rows;
  }

  /** Revisions other worlds sharing `server`'s store still use: their current and recorded revisions and their pins. */
  private async otherWorldRevisions(server: SavedServer): Promise<string[]> {
    const out: string[] = [];
    for (const entry of this.saved.servers) {
      if (entry === server || !samePath(entry.storeDir, server.storeDir)) continue;
      out.push(entry.snapshotId, ...this.serverHostingPrefs(entry.id).pinnedSnapshots);
      const state = await new OwnershipLedger(entry.ledgerFile, this.identity.fingerprint).statusOrNull().catch(() => null);
      if (state) out.push(state.snapshotId, ...(state.offer ? [state.offer.snapshotId] : []));
    }
    return out;
  }

  /**
   * Delete one backup of the open world by hand. Never the backup the world is now, a pinned one, one the ownership
   * record (the group) points at, or one another world uses. Files other backups share are kept, so what is freed can
   * be less than the backup's size; both are returned.
   */
  async deleteSnapshot(id: string, snapshotId: string): Promise<{ serverId: string; snapshotId: string; freedBytes: number; backupBytes: number }> {
    this.assertStopped();
    if (!isServerId(id)) throw new Error('Invalid server id');
    if (typeof snapshotId !== 'string' || !/^[a-f0-9]{64}$/.test(snapshotId)) throw new Error('Invalid backup');
    return this.operation('deleteSnapshot', async () => {
      const server = this.saved.servers.find((entry) => entry.id === id);
      if (!server || server.id !== this.saved.activeServerId) throw new Error('That world isn’t open any more. Refresh and try again.');
      if (this.saved.activation) throw new Error('A world is still being set up. Try again when it has finished.');
      const ownership = await this.ledger().status();
      if (ownership.state === 'hosting' || ownership.state === 'uncertain') throw new Error('Backups can’t be deleted while this world is hosting or needs recovery.');
      const rows = await this.listSnapshots();
      const row = rows.find((candidate) => candidate.id === snapshotId);
      if (!row) throw new Error('Choose a backup from this world’s list.');
      if (row.deleteBlock) throw new Error(DELETE_BLOCKED[row.deleteBlock]);
      // Older backups listed through the deleted one stay listed (and restorable) once the parent walk stops there.
      const manifests = await readStoreUsage(server.storeDir).then((usage) => usage.manifests);
      const reachable = new Set<string>();
      for (let cursor: string | null = server.snapshotId; cursor && cursor !== snapshotId && manifests.has(cursor) && !reachable.has(cursor);) {
        reachable.add(cursor); cursor = manifests.get(cursor)!.parentId;
      }
      const prefs = this.serverHostingPrefs(server.id);
      const cutOff = rows.filter((candidate) => candidate.id !== snapshotId && !reachable.has(candidate.id) && !candidate.pinned && !prefs.releasedSnapshots.includes(candidate.id)).map((candidate) => candidate.id);
      if (cutOff.length) {
        this.hostingPrefs.servers[server.id] = { ...prefs, releasedSnapshots: [...prefs.releasedSnapshots, ...cutOff].slice(-50) };
        await writeHostingPrefs(this.root, this.hostingPrefs);
      }
      const result = await deleteSnapshots(server.storeDir, [snapshotId]);
      await this.forgetDeletedSnapshots(server);
      this.log(`Deleted a backup by hand: ${(result.bytesFreed / 1024 ** 2).toFixed(1)} MiB freed of ${(row.bytes / 1024 ** 2).toFixed(1)} MiB (the rest is shared with other backups).`, server.id);
      return { serverId: server.id, snapshotId, freedBytes: result.bytesFreed, backupBytes: row.bytes };
    });
  }

  /** Read-only: what Free up space can clear, by category, with exact sizes. `world` covers the open world's backups and logs. */
  async scanStorage(input: { scope: StorageScope }): Promise<StorageScan> {
    this.assertStopped();
    if (!input || !isStorageScope(input.scope)) throw new Error('Invalid storage scope');
    return this.operation('scanStorage', async () => {
      const plan = await this.storagePlan(input.scope);
      const categories = STORAGE_CATEGORIES.map((id) => ({ id, bytes: plan.get(id)!.bytes, items: plan.get(id)!.items, selected: selectedByDefault(id) }));
      return { scope: input.scope, serverId: input.scope === 'world' ? this.activeServer()?.id ?? null : null, categories, totalBytes: categories.reduce((sum, entry) => sum + entry.bytes, 0) };
    });
  }

  /** Clear the chosen categories. The plan is worked out again here, under the lock, so nothing stale is deleted. */
  async freeUpSpace(input: { scope: StorageScope; categories: StorageCategoryId[] }): Promise<FreeUpSpaceResult> {
    this.assertStopped();
    if (!input || !isStorageScope(input.scope) || !Array.isArray(input.categories) || !input.categories.every(isStorageCategory)) throw new Error('Invalid storage categories');
    const chosen = new Set(input.categories);
    return this.operation('freeUpSpace', async () => {
      const plan = await this.storagePlan(input.scope);
      const categories: FreeUpSpaceResult['categories'] = [];
      for (const id of STORAGE_CATEGORIES) {
        if (!chosen.has(id)) continue;
        this.assertStopped();
        const freed = await plan.get(id)!.run();
        categories.push({ id, ...freed });
      }
      const freedBytes = categories.reduce((sum, entry) => sum + entry.freedBytes, 0);
      this.log(`Free up space cleared ${(freedBytes / 1024 ** 2).toFixed(1)} MiB (${categories.map((entry) => entry.id).join(', ') || 'nothing chosen'}).`);
      return { scope: input.scope, freedBytes, categories };
    });
  }

  /** Every Free up space category for a scope: its size now, and how to clear exactly that. Reads only. */
  private async storagePlan(scope: StorageScope): Promise<Map<StorageCategoryId, StoragePlanEntry>> {
    const active = this.activeServer();
    if (scope === 'world' && !active) throw new Error('No server imported');
    const worlds = scope === 'world' ? [active!] : [...this.saved.servers];
    const now = Date.now();
    const settled = (newestMs: number) => now - newestMs >= LEFTOVER_AGE_MS;
    const plan = new Map<StorageCategoryId, StoragePlanEntry>();
    const usages = new Map<string, Promise<StoreUsage | null>>();
    const usageOf = (storeDir: string) => {
      const key = path.resolve(storeDir).toLowerCase();
      if (!usages.has(key)) usages.set(key, readStoreUsage(storeDir).catch(() => null));
      return usages.get(key)!;
    };
    const stores = (entries: SavedServer[]) => [...new Map(entries.map((entry) => [path.resolve(entry.storeDir).toLowerCase(), entry.storeDir])).values()];
    // Files and folders: sized now, removed one by one later (each re-checked; one that can't go is skipped).
    const paths = async (candidates: string[], keep: (info: { bytes: number; newestMs: number }) => boolean = () => true): Promise<StoragePlanEntry> => {
      const items: Array<{ path: string; bytes: number }> = [];
      for (const candidate of candidates) {
        const info = await treeInfo(candidate);
        if (info && keep(info)) items.push({ path: candidate, bytes: info.bytes });
      }
      return {
        bytes: items.reduce((sum, item) => sum + item.bytes, 0), items: items.length,
        run: async () => {
          let freedBytes = 0, count = 0;
          for (const item of items) {
            const info = await lstat(item.path).catch(() => null);
            if (!info || info.isSymbolicLink()) continue;
            try { await rm(item.path, { recursive: true }); freedBytes += item.bytes; count++; } catch { /* in use: the next Free up space tries again */ }
          }
          return { freedBytes, items: count };
        },
      };
    };
    const inUseDirs = this.saved.servers.map((entry) => entry.serverDir);
    const journal = await readMoveJournal(this.root).catch(() => 'invalid' as const);
    const settling = Boolean(this.saved.activation) || journal !== null;

    // Old backups beyond what this world keeps (Backups → Keep backups), exactly as automatic retention would replace them.
    {
      const removals = new Map<string, { storeDir: string; ids: Set<string>; worlds: SavedServer[] }>();
      for (const world of worlds) {
        if (world.installPending) continue;
        const usage = await usageOf(world.storeDir);
        if (!usage || !usage.manifests.has(world.snapshotId)) continue;
        let inputs: { keep: string[]; pinned: string[] };
        try { inputs = await this.retentionInputs(world); } catch { continue; }
        const prefs = this.serverHostingPrefs(world.id);
        const { remove } = planBackupHistory(usage.manifests, world.snapshotId, inputs.keep, prefs.backupRetentionCount, inputs.pinned, prefs.releasedSnapshots);
        if (!remove.length) continue;
        const key = path.resolve(world.storeDir).toLowerCase();
        const entry = removals.get(key) ?? { storeDir: world.storeDir, ids: new Set<string>(), worlds: [] };
        for (const removeId of remove) entry.ids.add(removeId);
        entry.worlds.push(world);
        removals.set(key, entry);
      }
      let bytes = 0, items = 0;
      for (const [key, entry] of removals) { bytes += objectsFreedBy((await usages.get(key))!, entry.ids).bytes; items += entry.ids.size; }
      plan.set('old-backups', { bytes, items, run: async () => {
        let freedBytes = 0, count = 0;
        for (const entry of removals.values()) {
          const result = await deleteSnapshots(entry.storeDir, [...entry.ids]);
          freedBytes += result.bytesFreed; count += result.snapshotsRemoved;
          for (const world of entry.worlds) await this.forgetDeletedSnapshots(world);
        }
        return { freedBytes, items: count };
      } });
    }

    // Store data no backup uses: objects no revision references (older than a transfer could still be writing).
    {
      const found: Array<{ storeDir: string; bytes: number; items: number }> = [];
      if (!settling) for (const storeDir of stores(worlds)) {
        const usage = await usageOf(storeDir);
        if (!usage) continue;
        const orphans = unreferencedObjects(usage, LEFTOVER_AGE_MS, now);
        if (orphans.names.length) found.push({ storeDir, bytes: orphans.bytes, items: orphans.names.length });
      }
      plan.set('unused-store', { bytes: found.reduce((sum, entry) => sum + entry.bytes, 0), items: found.reduce((sum, entry) => sum + entry.items, 0), run: async () => {
        let freedBytes = 0, count = 0;
        for (const entry of found) { const result = await deleteSnapshots(entry.storeDir, [], { unreferencedMinAgeMs: LEFTOVER_AGE_MS }); freedBytes += result.bytesFreed; count += result.objectsRemoved; }
        return { freedBytes, items: count };
      } });
    }

    // Folders that hold this app's server copies: its own, and each chosen folder this profile owns.
    const containers = new Map<string, string>([[defaultServerContainer(this.root).toLowerCase(), defaultServerContainer(this.root)]]);
    for (const entry of this.saved.servers) {
      if (typeof chosenFolderOf(this.root, entry.serverDir) === 'string') { const container = path.dirname(path.resolve(entry.serverDir)); containers.set(container.toLowerCase(), container); }
    }
    const last = await readLastLocation(this.root).catch(() => null);
    if (last) { const container = serverContainerFor(this.root, last); containers.set(container.toLowerCase(), container); }
    const owned: string[] = [];
    for (const container of containers.values()) {
      if (samePath(container, defaultServerContainer(this.root)) || await ownsContainer(container, this.identity.fingerprint).catch(() => false)) owned.push(container);
    }

    // Leftover old server copies: this app's server folders no world uses.
    {
      const candidates: string[] = [];
      if (!settling) for (const container of owned) for (const name of await entriesOf(container)) {
        const dir = path.join(container, name);
        if (!isServerFolderName(name) || inUseDirs.some((used) => samePath(used, dir))) continue;
        if ((await lstat(dir).catch(() => null))?.isDirectory()) candidates.push(dir);
      }
      plan.set('old-server-copies', await paths(candidates));
    }

    // Unfinished downloads and staging: interrupted copies, installs, imports and transfers, once clearly abandoned.
    {
      const candidates: string[] = [];
      if (!settling) {
        for (const storeDir of stores(worlds)) for (const name of await entriesOf(storeDir)) {
          if (/^\.(?:staging|transfer)-/u.test(name)) candidates.push(path.join(storeDir, name));
        }
        for (const container of owned) {
          for (const name of await entriesOf(container)) {
            if (name.startsWith('.seedhost-staging-') || name.startsWith('.seedhost-previous-')) candidates.push(path.join(container, name));
          }
          // Backup folders no world uses: what a shared download left when the app closed before it finished.
          const backups = path.join(container, SERVER_BACKUPS_FOLDER);
          for (const name of await entriesOf(backups)) {
            const dir = path.join(backups, name);
            if (isStoreFolderName(name) && !this.saved.servers.some((entry) => samePath(entry.storeDir, dir) || within(entry.storeDir, dir))) candidates.push(dir);
          }
        }
        for (const name of await entriesOf(this.root)) {
          if (/^(?:server-setup|mrpack-setup|server-upgrade|zip-import)-/u.test(name)) candidates.push(path.join(this.root, name));
        }
      }
      plan.set('unfinished', await paths(candidates, (info) => settled(info.newestMs)));
    }

    // Mod download leftovers: every entry there is a temporary download or a change's stash.
    {
      const dir = path.join(this.root, 'mod-downloads');
      plan.set('mod-downloads', await paths((await entriesOf(dir)).map((name) => path.join(dir, name)), (info) => settled(info.newestMs)));
    }

    // Java runtimes Seed Hosting downloaded that no world's launch settings use.
    {
      const dir = path.join(this.root, 'runtimes');
      const candidates: string[] = [];
      for (const name of await entriesOf(dir)) {
        const runtime = path.join(dir, name);
        if (!(await lstat(runtime).catch(() => null))?.isDirectory()) continue;
        if (this.saved.servers.some((entry) => entry.profile.executable && within(entry.profile.executable, runtime))) continue;
        candidates.push(runtime);
      }
      // Downloads of Java run inside an operation (create, upgrade), so none is half-written while this one holds the lock.
      plan.set('java-runtimes', await paths(candidates));
    }

    // Update downloads for this version or older (already installed). A newer one waiting to install stays.
    {
      const dir = path.join(this.root, 'updates');
      const version = this.options.appVersion;
      const candidates: string[] = [];
      if (version) for (const name of await entriesOf(dir)) {
        const order = compareVersions(name.replace(/^v/u, ''), version);
        if (order !== null && order <= 0) candidates.push(path.join(dir, name));
      }
      plan.set('old-updates', await paths(candidates));
    }

    // Old logs and crash reports of stopped worlds: archived logs, the oversized-log tail, all but the newest crash report.
    {
      const candidates: string[] = [];
      for (const world of worlds) {
        if (chosenFolderOf(this.root, world.serverDir) === undefined) continue;
        for (const name of await entriesOf(path.join(world.serverDir, 'logs'))) {
          if (/\.log\.gz$/iu.test(name) || name === 'latest-truncated-tail.log') candidates.push(path.join(world.serverDir, 'logs', name));
        }
        const reports: Array<{ file: string; mtimeMs: number }> = [];
        for (const name of await entriesOf(path.join(world.serverDir, 'crash-reports'))) {
          const file = path.join(world.serverDir, 'crash-reports', name);
          const info = await lstat(file).catch(() => null);
          if (info?.isFile()) reports.push({ file, mtimeMs: info.mtimeMs });
        }
        reports.sort((a, b) => b.mtimeMs - a.mtimeMs);
        candidates.push(...reports.slice(1).map((report) => report.file));
      }
      plan.set('old-logs', await paths(candidates, () => true));
    }

    // Startup (Java AOT) cache: made by older versions; Java starts normally without it.
    {
      const dir = path.join(this.root, 'aot-cache');
      plan.set('startup-cache', await paths((await entriesOf(dir)).filter((name) => /^mc-[0-9a-f]+\.aot(?:\.config)?$/u.test(name)).map((name) => path.join(dir, name))));
    }
    return plan;
  }

  async restoreSnapshot(snapshotId: string): Promise<void> {
    this.assertStopped();
    if (typeof snapshotId !== 'string' || !/^[a-f0-9]{64}$/.test(snapshotId)) throw new Error('Invalid snapshot revision');
    await this.operation('restoreSnapshot', async () => {
      // Restoring is a deliberate recovery step: never let a pending crash auto-restart race it.
      this.cancelPendingCrashRestart();
      const server = this.activeServer();
      if (!server) throw new Error('No server imported');
      const ledger = this.ledger(), ownership = await ledger.status();
      if (ownership.state !== 'owned' || ownership.owner !== this.identity.fingerprint || ownership.offer) throw new Error(this.notHeldHere(server, ownership));
      if (ownership.snapshotId !== server.snapshotId) throw new Error('Snapshot revision mismatch; reconcile metadata before restoring');
      await assertModInstallComplete(server.serverDir);
      if (!(await this.listSnapshots()).some((row) => row.id === snapshotId)) throw new Error('Choose a retained revision from this server’s history');
      const serverDir = this.newServerDirBeside(server);
      let safety!: SnapshotManifest, restored!: SnapshotManifest;
      try {
        await materializeSnapshot(server.storeDir, snapshotId, serverDir);
        await assertModInstallComplete(serverDir);
        // Restored data is a NEW revision descending from a verified safety copy, not an authority rewind.
        await assertServerFileTransactionsComplete(server.serverDir);
        safety = await createSnapshot(server.serverDir, server.storeDir, server.snapshotId, SNAPSHOT_OPTIONS);
        await assertServerFileTransactionsComplete(serverDir);
        restored = await createSnapshot(serverDir, server.storeDir, safety.id, SNAPSHOT_OPTIONS);
        const current = await ledger.status();
        if (JSON.stringify(current) !== JSON.stringify(ownership)) throw new Error('Ownership changed while preparing restore; nothing activated');
        this.assertStopped();
        await assertModInstallComplete(server.serverDir);
      } catch (error) {
        // Nothing points at the new folder yet (no ledger or library change), so it is only a half-made copy of a
        // backup that is still in the store. Remove it so a failed restore leaves no stray world folder behind.
        await rm(serverDir, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
      let authorityAttempted = false;
      try {
        authorityAttempted = true;
        await ledger.updateSnapshot(safety.id);
        server.snapshotId = safety.id;
        await this.persist();
        await ledger.updateSnapshot(restored.id);
        this.replaceActive({ ...server, serverDir, snapshotId: restored.id });
        await this.persist();
        this.modVerificationCache.clear();
        this.log('Restored world into a separate folder. Previous world and safety revision retained: ' + safety.id);
      } catch (error) {
        if (authorityAttempted) await ledger.markUncertain();
        throw error;
      }
    });
  }

  /** Read-only, authenticated exact evidence. Unreachable authorities throw: unknown is not idle. */
  async groupRecoveryStatus() {
    const server = this.requireActive();
    if (!server.group) throw new Error('No hosting group is bound to this world');
    let admission = await readAdmission(this.root, server.id);
    // A settled (stopped or cancelled) session of the world's PREVIOUS group says nothing about this group.
    if (admission && admission.deviceId === this.identity.fingerprint && admission.relayFingerprint !== server.group.fingerprint &&
        (admission.phase === 'stopped' || admission.phase === 'cancelled')) admission = null;
    if (admission && (admission.deviceId !== this.identity.fingerprint || admission.relayFingerprint !== server.group.fingerprint)) {
      const other = this.saved.peers.find((peer) => peer.fingerprint === admission!.relayFingerprint);
      throw new Error(`This world’s last hosting session belongs to a different hosting group${other ? ` (${other.name} · ${other.host}:${other.port})` : ''} and isn’t finished. Make sure the PC that keeps that group online is on with Seed Hosting open, then quit and reopen Seed Hosting here to finish it.`);
    }
    // Nothing to recover on this PC: it never hosted this world in this group, or its last session here ended and the
    // world has since moved on (parked on the always-on PC). The relay only answers its current holder, so asking it
    // would turn the normal parked state into an error.
    if (!admission) return { serverId: server.id, groupFingerprint: server.group.fingerprint, admission: null, remote: null };
    if (admission.phase === 'stopped' || admission.phase === 'cancelled') {
      const custody = await new OwnershipLedger(server.ledgerFile, this.identity.fingerprint).statusOrNull().catch(() => undefined);
      if (custody?.state === 'transferred' && custody.owner !== this.identity.fingerprint) return { serverId: server.id, groupFingerprint: server.group.fingerprint, admission: null, remote: null };
    }
    const remote = await relayRecoveryStatus(this.identity, this.requireRelay());
    return { serverId: server.id, groupFingerprint: server.group.fingerprint, admission, remote };
  }

  async recoverStopped(confirmedStopped: boolean): Promise<void> {
    this.assertStopped();
    if (!confirmedStopped) throw new Error('Confirm all previous server processes are stopped');
    await this.operation('recoverStopped', async () => {
      const server = this.activeServer();
      if (!server) throw new Error('No server imported');
      await this.recoverStoppedInside(server);
    });
  }

  /** Stopped-process recovery of the selected world, inside an operation, once the process is known to be gone. */
  private async recoverStoppedInside(server: SavedServer): Promise<void> {
      const ledger = this.ledger(); let state = await ledger.status();
      if (server.group && state.owner === this.identity.fingerprint && ['offered', 'uncertain'].includes(state.state) && state.offer?.target === this.requireRelay().fingerprint) {
        const receipt = await relayWithdrawOffer(this.identity, this.requireRelay(), state.offer);
        await ledger.reconcileRecoveryOffer(state.offer, this.requireRelay().fingerprint, receipt.disposition);
        state = await ledger.status();
        if (receipt.disposition === 'accepted') { this.log('The relay had already accepted the exact offer. Transfer reconciled; this PC was not restored or started.'); return; }
      }
      if (state.owner !== this.identity.fingerprint || state.state !== 'uncertain' || state.offer) {
        throw new Error('Cannot recover transferred or pending-offer authority. Reconcile with the peer.');
      }
      const reservation = this.groupHostReservation ?? await readAdmission(this.root, server.id);
      if (server.group && (!reservation || reservation.serverId !== server.id ||
          reservation.deviceId !== this.identity.fingerprint || !reservation.attempted ||
          reservation.relayFingerprint !== this.requireRelay().fingerprint ||
          reservation.revision.generation !== state.generation || reservation.revision.lineage !== state.lineage ||
          (!reservation.stopped && reservation.recoverySnapshot !== state.snapshotId && reservation.revision.snapshotId !== state.snapshotId))) {
        // Only this acknowledged admission is recoverable. Restart/lost Start acknowledgment
        // requires a separate authenticated durable recovery handshake, not a guessed UUID.
        throw new Error('Exact acknowledged local hosting reservation is unavailable; group admission recovery is blocked.');
      }
      let cancelledObservation = false;
      let neverAdmitted = false;
      if (server.group) {
        const remote = await relayRecoveryStatus(this.identity, this.requireRelay());
        const observation = remote.observation;
        // An unacknowledged reservation the relay never received has nothing to resolve there: the explicit
        // confirmation is then the only evidence that exists, exactly like the cancelled case below.
        neverAdmitted = !reservation!.acknowledged && ['attempted', 'cancelled'].includes(reservation!.phase) &&
          (!observation || observation.reservation !== reservation!.revision.reservation);
        if (!neverAdmitted && (!observation || observation.reservation !== reservation!.revision.reservation || observation.generation !== reservation!.revision.generation ||
            observation.snapshotId !== reservation!.revision.snapshotId || observation.lineage !== reservation!.revision.lineage)) throw new Error('Exact group admission recovery evidence is unavailable');
        // A durable 'cancelled' observation is authenticated exact evidence that this reservation was
        // explicitly released after its acknowledgment was lost. It is recoverable — but only through
        // the cancellation itself: the protocol refuses host-stopped from a cancelled reservation, so a
        // recovery must never fabricate a stopped state.
        cancelledObservation = !neverAdmitted && observation?.state === 'cancelled';
      }
      await Promise.all([assertModInstallComplete(server.serverDir), assertServerFileTransactionsComplete(server.serverDir)]);
      const snapshot = await createSnapshot(server.serverDir, server.storeDir, state.snapshotId, SNAPSHOT_OPTIONS);
      server.snapshotId = snapshot.id;
      await this.persist();
      if (server.group) {
        if (neverAdmitted) { reservation!.recoverySnapshot = snapshot.id; reservation!.phase = 'cancelled'; }
        else if (cancelledObservation) { reservation!.recoverySnapshot = snapshot.id; reservation!.phase = 'cancelled'; }
        else { reservation!.stopped = true; reservation!.recoverySnapshot = snapshot.id; reservation!.phase = 'snapshot-retained'; }
        await saveAdmission(this.root, reservation!); this.groupHostReservation = reservation!;
      }
      await ledger.recoverStopped(true);
      await ledger.updateSnapshot(snapshot.id);
      if (server.group) {
        if (neverAdmitted) {
          // Nothing was admitted at the relay, so there is no admission to resolve there: keep the local
          // cancellation and leave the world safely held by this PC.
          this.groupHostReservation = undefined;
          this.log('Recovered a Start that never reached the relay: the local reservation was cancelled with the verified snapshot retained.');
        } else if (cancelledObservation) {
          // Re-acknowledge the exact cancellation (idempotent for the relay's allowed starting/cancelled
          // states) instead of a fabricated 'stopped' the protocol refuses. Local authority returns to this
          // device with the exact verified snapshot; no foreign recovery is attempted or permitted.
          try { await relayHostState(this.identity, this.requireRelay(), 'host-cancel', reservation!.revision); }
          catch (error) {
            await ledger.markUncertain();
            throw new Error('Exact group cancellation acknowledgment is unresolved; the final snapshot is retained. Retry explicit stopped-process recovery.', { cause: error });
          }
          this.groupHostReservation = undefined;
        } else {
          // The original admitted revision remains the protocol target, not the new snapshot.
          // Preserve its UUID for idempotent retry if the stopped acknowledgment is lost.
          reservation!.stopped = true;
          try { await this.finishGroupHostReservation(server.id); }
          catch (error) {
            await ledger.markUncertain();
            throw new Error('Exact group stopped admission unresolved; final snapshot is retained. Retry explicit stopped-process recovery with confirmation.', { cause: error });
          }
        }
      }
      this.log('Explicit stopped-process recovery completed with verified snapshot ' + snapshot.id + '. No uncertain remote takeover was performed.');
  }

  /**
   * Delete old execution directories, interrupted staging, and revisions older than the current one and its two
   * parents. The current server directory and every revision the ledger references are always kept.
   */
  async cleanUp(): Promise<CleanUpResult> {
    this.assertStopped();
    return this.operation('cleanUp', async () => {
      const server = this.activeServer();
      if (!server) throw new Error('No server imported');
      const ownership = await this.ledger().status();
      if (ownership.state === 'hosting' || ownership.state === 'uncertain') {
        throw new Error('Cleanup is blocked while ownership is uncertain or hosting. Recover or stop first.');
      }
      let serverDirsRemoved = 0;
      const serversDir = path.join(this.root, 'managed', 'servers');
      // Folders still used by any library entry are never cleanup targets.
      const inUse = new Set(this.saved.servers.map((entry) => entry.serverDir));
      if ([...inUse].some((dir) => path.dirname(dir) === serversDir)) {
        for (const name of await readdir(serversDir)) {
          const entry = path.join(serversDir, name);
          if (inUse.has(entry)) continue;
          const stat = await lstat(entry);
          if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Unexpected entry in managed servers; refusing cleanup: ${name}`);
          await rm(entry, { recursive: true });
          serverDirsRemoved++;
        }
      }
      // Folders the user chose hold only this app's server folders under “Seed Hosting servers”: old copies there go too.
      const chosenContainers = new Map<string, string>();
      for (const entry of this.saved.servers) {
        if (typeof chosenFolderOf(this.root, entry.serverDir) === 'string') { const container = path.dirname(path.resolve(entry.serverDir)); chosenContainers.set(container.toLowerCase(), container); }
      }
      // The folder chosen last time may hold only what an interrupted first download left (no server lives there yet).
      const last = await readLastLocation(this.root);
      if (last) { const container = serverContainerFor(this.root, last); chosenContainers.set(container.toLowerCase(), container); }
      for (const container of chosenContainers.values()) {
        serverDirsRemoved += await this.sweepServerContainer(container);
        await tidyEmptyContainer(this.root, container);
      }
      for (const name of await readdir(server.storeDir)) {
        if (/^\.(?:staging|transfer)-/u.test(name)) await rm(path.join(server.storeDir, name), { recursive: true, force: true });
      }
      const prefs = this.serverHostingPrefs(server.id);
      const protectedIds = [...prefs.pinnedSnapshots];
      const existingProtected: string[] = [];
      for (const snapId of protectedIds) {
        if (await stat(path.join(server.storeDir, 'snapshots', `${snapId}.json`)).then(s => s.isFile()).catch(() => false)) {
          existingProtected.push(snapId);
        }
      }
      const keep = [...new Set([server.snapshotId, ownership.snapshotId, ...(ownership.offer ? [ownership.offer.snapshotId] : []), ...existingProtected, ...(await this.retainedRevisions(server.storeDir))])];
      const pruned = await pruneStore(server.storeDir, { keep, ancestors: Math.max(CLEANUP_ANCESTORS, prefs.backupRetentionCount - 1) });
      this.log(`Cleanup removed ${serverDirsRemoved} old server folder(s), ${pruned.snapshotsRemoved} old revision(s) and ${pruned.objectsRemoved} unused object(s) (${(pruned.bytesFreed / 1024 ** 2).toFixed(1)} MiB of objects).`);
      return { serverDirsRemoved, ...pruned };
    });
  }

  // ---------------------------------------------------------------- mods

  async searchMods(input: { query: string; offset: number; sort?: ModSort } & ModSearchFilters) {
    const server = this.activeServer();
    if (!server) throw new Error('No server imported');
    const index = await readModIndex(server.serverDir);
    const target = await modTarget(server.serverDir, index);
    assertModTarget(target);
    const page = await (this.options.modrinth ?? new ModrinthClient()).search(input.query, input.offset, target, 20, input.sort, { category: input.category, environment: input.environment });
    const mods = [...await indexedMods(server.serverDir, 'server', index, undefined, target.loader), ...await indexedMods(server.serverDir, 'client', index, undefined, target.loader)];
    const installed = new Set(mods.flatMap((mod) => mod.source ? [mod.source.projectId] : []));
    return { ...page, hits: page.hits.map((hit) => ({ ...hit, installed: installed.has(hit.projectId) })) };
  }

  /** Setup guide / modpack gallery: browse Modrinth modpacks. Read-only. */
  async searchModpacks(input: { query: string; offset: number; gameVersion?: string; loader?: ModLoader; sort?: ModSort }) {
    return (this.options.modrinth ?? new ModrinthClient()).searchModpacks(input.query, input.offset, {
      gameVersion: input.gameVersion, loader: input.loader, sort: input.sort, limit: 20,
    });
  }

  /** Setup guide: browse mods/plugins for a world that does not exist yet. Read-only; nothing is downloaded. */
  async searchSetupMods(input: { query: string; gameVersion: string; offset: number; loader?: ModLoader; sort?: ModSort } & ModSearchFilters) {
    if (!input || !isGameVersion(input.gameVersion)) throw new Error('Choose a Minecraft version first');
    const loader: ModLoader = input.loader && isModLoader(input.loader) ? input.loader : 'fabric';
    return (this.options.modrinth ?? new ModrinthClient()).search(input.query, input.offset, { loader, gameVersion: input.gameVersion }, 20, input.sort, { category: input.category, environment: input.environment });
  }

  /** Setup guide: install the mods/plugins picked while creating a modded/plugin world, each with required dependencies. */
  async setupFabricMods(input: { projectIds: string[]; targets?: Record<string, ModSide[]> }): Promise<{ installed: string[]; failed: Array<{ projectId: string; reason: string }> }> {
    this.assertStopped();
    if (!input || !Array.isArray(input.projectIds) || input.projectIds.length > 50 || !input.projectIds.every(isProjectKey)) throw new Error('Invalid mod selection');
    const projectIds = [...new Set(input.projectIds)];
    // Where the player put each pick (server, client pack or both). A pick without a choice keeps the automatic placement.
    const chosen = new Map<string, ModSide[]>();
    if (input.targets !== undefined) {
      if (!input.targets || typeof input.targets !== 'object' || Array.isArray(input.targets)) throw new Error('Invalid mod targets');
      for (const [id, sides] of Object.entries(input.targets)) {
        if (!projectIds.includes(id) || !Array.isArray(sides) || !sides.length || sides.length > 2 || !sides.every(isModKind) || new Set(sides).size !== sides.length) throw new Error('Invalid mod targets');
        chosen.set(id, [...sides]);
      }
    }
    return this.operation('setupFabricMods', token => this.editGroupWorld(token, async () => {
      const server = await this.requireEditableServer();
      const target = await modTarget(server.serverDir, await readModIndex(server.serverDir));
      if (!target.loader || !isModLoader(target.loader)) throw new Error('Mods or plugins can be added while creating a modded or plugin world');
      const client = this.options.modrinth ?? new ModrinthClient();
      const installed: string[] = [], failed: Array<{ projectId: string; reason: string }> = [];
      for (const projectId of projectIds) {
        try {
          const targets = chosen.get(projectId);
          const result = await this.guardModChange(server, 'add', projectId, () => installMod(server.serverDir, path.join(this.root, 'mod-downloads'), client, { projectId, ...(targets ? { targets } : {}) }),
            value => joinTitles(value.installed.map(mod => mod.title)) || projectId);
          installed.push(...result.installed.map((mod) => mod.title));
        } catch (error) { failed.push({ projectId, reason: String((error as Error).message).slice(0, 240) }); }
      }
      if (installed.length) this.log(`Installed ${installed.length} verified Modrinth ${isPluginLoader(target.loader) ? 'plugin' : 'mod'}(s) for the new world, including required dependencies.`);
      return { installed, failed };
    }));
  }

  async saveModTarget(input: { loader: string; gameVersion: string }): Promise<void> {
    this.assertStopped();
    if (!input || !isModLoader(input.loader)) throw new Error('Invalid mod loader');
    if (!isGameVersion(input.gameVersion)) throw new Error('Invalid Minecraft version');
    const target = { loader: input.loader, gameVersion: input.gameVersion };
    await this.operation('saveModTarget', token => this.editGroupWorld(token, async () => {
      const server = await this.requireEditableServer();
      const index = await readModIndex(server.serverDir);
      await writeModIndex(server.serverDir, { ...index, target });
    }));
  }

  async installMod(input: InstallModInput) {
    this.assertStopped();
    return this.operation('installMod', token => this.editGroupWorld(token, async () => {
      const server = await this.requireEditableServer();
      const result = await this.guardModChange(server, 'add', input?.projectId ?? 'the mod', () => installMod(server.serverDir, path.join(this.root, 'mod-downloads'), this.options.modrinth ?? new ModrinthClient(), input),
        value => joinTitles(value.installed.map(mod => mod.title)) || 'the mod');
      if (result.installed.length) this.log(`Installed ${result.installed.length} verified Modrinth mod/plugin(s), including required dependencies. They travel with the next snapshot.`);
      return result;
    }));
  }

  // ---------------------------------------------------------------- Bedrock players (Geyser + Floodgate)

  /** What the server page and settings show for the "Let Bedrock players join" switch. */
  private async bedrockView(server: SavedServer, loader: unknown) {
    const support = bedrockSupport(loader);
    const saved: BedrockState = await readBedrock(server.serverDir).catch(() => ({ enabled: false, platform: null, files: [] }));
    const launch = this.bedrockLaunch;
    const running = Boolean(launch && launch.serverId === server.id && this.process === launch.process && this.process?.pid !== undefined && !['offline', 'failed'].includes(this.process.state));
    const group = server.group ? this.groupAddresses.get(server.group.fingerprint) : undefined;
    const live = running && group?.hosting ? group.bedrockEndpoint : null;
    return {
      supported: support.supported, reason: support.reason, enabled: saved.enabled, platform: saved.platform,
      port: running ? launch!.port : null,
      // A group world shows the group's Bedrock address: live from this PC while it hosts, else as last published.
      groupAddress: server.group && saved.enabled ? live ?? saved.groupAddress ?? null : null,
    };
  }

  /**
   * The one "Let Bedrock players join" switch. On: install Geyser and Floodgate for the server's type and Minecraft
   * version (verified downloads). Off: remove them. A group world changes for the whole group (one shared revision).
   */
  async setBedrock(id: string, enabled: unknown): Promise<{ serverId: string; enabled: boolean; platform: string | null }> {
    if (typeof enabled !== 'boolean') throw new Error('Invalid Bedrock setting');
    const selected = this.selectedServer(id);
    if (this.activeServer() !== selected) throw new Error('The selected server changed. Refresh before continuing.');
    this.assertStopped();
    return this.operation('setBedrock', token => this.editGroupWorld(token, async () => {
      const server = await this.requireEditableServer();
      if (enabled) {
        const result = await enableBedrock(server.serverDir, path.join(this.root, 'mod-downloads'), { geyser: this.options.geyser ?? new GeyserDownloads(), modrinth: this.options.modrinth ?? new ModrinthClient() });
        this.log(`Bedrock players can join this server now: installed ${result.files.map(file => `${file.name} (${file.version})`).join(' and ')}, both verified. Floodgate lets them join without a Java account; online-mode stays on.`);
        return { serverId: server.id, enabled: true, platform: result.platform };
      }
      const before = await readBedrock(server.serverDir);
      await disableBedrock(server.serverDir);
      if (before.enabled) this.log(`Bedrock players are off: removed ${before.files.map(file => file.name).join(' and ')} and their settings folders.`);
      return { serverId: server.id, enabled: false, platform: null };
    }));
  }

  /** Mods change the world's files, so they follow the same rule as snapshots: stopped, and owned by this PC. */
  private async requireEditableServer(): Promise<SavedServer> {
    const server = this.activeServer();
    if (!server) throw new Error('No server imported');
    const ownership = await this.ledger().status();
    if (ownership.state !== 'owned' || ownership.owner !== this.identity.fingerprint) {
      throw new Error('Mods can only change while this PC safely holds ownership of the stopped server');
    }
    // Fail closed for mod mutations, but never make optional metadata a lifecycle dependency.
    await assertModInstallComplete(server.serverDir);
    const index = await readModIndex(server.serverDir);
    const target = await modTarget(server.serverDir, index);
    await ordinaryDirectory(modsDirectory(server.serverDir, 'server', target.loader), false);
    await ordinaryDirectory(modsDirectory(server.serverDir, 'client', target.loader), false);
    return server;
  }

  /**
   * Every member changes a group world exactly like its owner: mods, game settings, server.properties and the
   * version/type. The relay's checkout is the lock that keeps those edits from overwriting each other:
   * 1. Refuse at once, changing nothing, while another PC holds the world (hosting, starting, mid-edit or taking it).
   *    The ownership ledger allows one holder at a time, so editing a copy behind a live host is never safe to queue.
   * 2. Otherwise check the newest revision out of the relay (this PC becomes its only holder), apply the edit to it,
   *    never to a possibly stale local copy, and park the result as the group's newest revision.
   * A relay that can't be reached refuses the edit: a change nobody else could see is not made.
   * A world the group has not published yet stays with the PC that holds it, as before; its first Start shares it.
   */
  private async editGroupWorld<T>(token: symbol, edit: () => Promise<T>): Promise<T> {
    const server = this.activeServer();
    if (!server?.group) return edit();
    this.assertStopped();
    const relay = this.requireRelay();
    let status = await this.reachRelay(relay, 'Nothing was changed: an edit made now could not reach the rest of the group.');
    if (!status) return edit();
    // Another PC holding the world without hosting it hands it back first (or is released): changes never wait on it.
    if (status.state === 'transferred' && status.owner !== this.identity.fingerprint && !status.hosting) status = await this.waitForGroupWorld(relay, status, 'edit');
    const refusal = this.groupEditRefusal(status);
    if (refusal) throw new Error(refusal);
    const me = this.identity.fingerprint;
    if (!(status.state === 'transferred' && status.owner === me)) {
      try { await this.claimBoundServer(relay, token, 'edit'); }
      catch (error) {
        // Another member may have taken the world between the status read and this claim: name them instead.
        const now = await relayStatus(this.identity, relay).catch(() => null);
        const late = now ? this.groupEditRefusal(now) : null;
        if (late) throw new Error(late, { cause: error });
        throw error;
      }
    }
    let result: T | undefined;
    let failure: unknown;
    let edited = false;
    try { result = await edit(); edited = true; }
    catch (error) { failure = error; }
    try { await this.park(); }
    catch (error) {
      const reason = String((error as Error)?.message ?? error).slice(0, 400);
      if (!edited) { this.log('The world could not be handed back to the always-on PC after a failed change: ' + reason); throw failure; }
      throw Object.assign(new Error(`Your change is saved on this PC, but it isn’t shared with the group yet: ${reason} It goes to the group by itself as soon as the always-on PC can be reached; you don’t need to do anything.`), { code: GROUP_PUBLISH_PENDING, cause: error });
    }
    if (!edited) throw failure;
    this.log('Shared the change with everyone in the hosting group as its newest revision.');
    return result as T;
  }

  /** Why another PC's hold on the group world refuses an edit right now, or null when this PC may check it out. */
  private groupEditRefusal(status: RelayStatus): string | null {
    const me = this.identity.fingerprint;
    const unchanged = ' Nothing was changed.';
    if (status.state === 'offered' && status.pendingTarget !== me) {
      return `${status.pendingName ?? 'Another member'} is taking the group’s world right now — try again in a moment.${unchanged}`;
    }
    if (status.state === 'transferred' && status.owner !== me) {
      const name = status.ownerName ?? 'Another member';
      return status.hosting || status.pendingStart
        ? `${name} is hosting right now — try again when they stop.${unchanged}`
        : `${name} has the group’s world right now — try again when they’re done.${unchanged}`;
    }
    if (status.pendingStart !== false) return `The always-on PC can’t confirm that nobody is starting the world — try again in a moment.${unchanged}`;
    return null;
  }

  /**
   * Bring this PC's copy of a group world it does not hold up to the group's newest revision: the mod list, settings
   * and client pack then show what everyone else sees. Replication only: custody, the ownership record and the
   * launch profile are untouched, and the previous folder is kept as the usual one-copy safety net.
   */
  async syncGroupWorld(): Promise<{ updated: boolean; snapshotId: string | null }> {
    this.assertStopped();
    return this.operation('syncGroupWorld', () => this.refreshGroupCopy());
  }

  private async refreshGroupCopy(): Promise<{ updated: boolean; snapshotId: string | null }> {
    const server = this.activeServer();
    if (!server) throw new Error('No server imported');
    const unchanged = { updated: false, snapshotId: server.snapshotId };
    if (!server.group || this.process?.pid || server.installPending) return unchanged;
    const local = await this.ledger().statusOrNull().catch(() => undefined);
    // Only a copy another PC (or the relay) holds: the holder's copy is the newest by definition, and anything
    // offered, uncertain or unreadable stays exactly as it is.
    if (local?.state !== 'transferred' || local.owner === this.identity.fingerprint) return unchanged;
    const relay = this.requireRelay();
    const status = await this.reachRelay(relay, 'This PC’s copy was not changed.');
    if (!status || status.snapshotId === server.snapshotId) return unchanged;
    const socket = await openRelayOperation(this.identity, relay, transferOp('fetch', relayTransferVersion(relay.fingerprint)));
    let received: SnapshotManifest | undefined;
    try {
      await receiveSnapshot(socket, relay.fingerprint, server.storeDir, async (snapshot, _source, offer) => {
        if (!offer) received = snapshot;
        return false;
      });
    } finally { socket.destroy(); }
    if (!received) throw new Error('The always-on PC sent no copy of the group’s world; this PC’s copy was not changed.');
    const serverDir = this.newServerDirBeside(server);
    await requireFreeSpaceFor(serverDir, received.files.reduce((sum, file) => sum + file.size, 0));
    await materializeSnapshot(server.storeDir, received.id, serverDir);
    // Nothing may have taken the world or switched servers while the copy was made.
    const after = await this.ledger().statusOrNull().catch(() => undefined);
    if (this.activeServer() !== server || this.process?.pid || JSON.stringify(after) !== JSON.stringify(local)) {
      await rm(serverDir, { recursive: true, force: true }).catch(() => undefined);
      throw new Error('The world changed while its copy was refreshed; this PC’s copy was not changed.');
    }
    server.serverDir = serverDir;
    server.snapshotId = received.id;
    await this.persist();
    this.modDetailsCache = null;
    this.modVerificationCache.clear();
    this.log(`Updated this PC’s copy of the group’s world to its newest revision ${received.id}.`, server.id);
    await this.reclaimSupersededServerDirs(serverDir, server.id);
    return { updated: true, snapshotId: received.id };
  }

  /** Server mods go into mods/ (or plugins/ for Paper/Purpur); client mods go into the client pack. */
  async addMods(kind: ModKind, files: string[]): Promise<string[]> {
    this.assertStopped();
    return this.operation('addMods', token => this.editGroupWorld(token, async () => {
      const server = await this.requireEditableServer();
      const target = await modTarget(server.serverDir, await readModIndex(server.serverDir));
      const added = await this.guardModChange(server, 'add', 'the mod', () => addMods(server.serverDir, kind, files, target.loader), value => joinTitles(value));
      this.log(`Added ${added.length} ${kind} ${isPluginLoader(target.loader) && kind === 'server' ? 'plugin' : 'mod'}(s): ${added.join(', ')}. ${kind === 'server' ? 'They load on the next start.' : 'Export the client pack to share them with players.'}`);
      return added;
    }));
  }

  private readonly modHashes = new Map<string, string>();
  private modDetailsCache: { key: string; at: number; value: InstalledModDetails[] } | null = null;
  private async modFileSha512(file: string): Promise<string> {
    const info = await stat(file);
    const key = `${file}|${info.size}|${info.mtimeMs}`;
    const cached = this.modHashes.get(key); if (cached) return cached;
    const hash = createHash('sha512');
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    const digest = hash.digest('hex');
    if (this.modHashes.size > 2000) this.modHashes.clear();
    this.modHashes.set(key, digest); return digest;
  }

  /**
   * Read-only display metadata for the selected server's installed mods: Modrinth title, summary, icon and whether a
   * newer compatible version exists. Jars added by hand are identified by SHA-512. Never changes files; a Modrinth
   * outage returns the local facts plus an error instead of failing.
   */
  async describeInstalledMods(): Promise<{ serverId: string; mods: InstalledModDetails[]; error: string | null }> {
    const server = this.activeServer();
    if (!server) throw new Error('No server imported');
    const index = await readModIndex(server.serverDir);
    const target = await modTarget(server.serverDir, index);
    const entries: Array<{ kind: ModKind; name: string; size: number; source?: { projectId: string; versionId: string; slug: string; title: string; versionNumber: string; sha512: string } }> = [];
    for (const kind of ['server', 'client'] as const) for (const entry of await indexedMods(server.serverDir, kind, index, this.modVerificationCache, target.loader)) entries.push({ kind, ...entry });
    const key = JSON.stringify([server.id, target.loader, target.gameVersion, entries.map(e => [e.kind, e.name, e.size, e.source?.versionId ?? null])]);
    if (this.modDetailsCache?.key === key && Date.now() - this.modDetailsCache.at < 10 * 60_000) return { serverId: server.id, mods: this.modDetailsCache.value, error: null };
    const hashes = new Map<string, string>();
    for (const entry of entries) {
      const id = `${entry.kind}/${entry.name}`;
      try { hashes.set(id, entry.source?.sha512 ?? await this.modFileSha512(path.join(modsDirectory(server.serverDir, entry.kind, target.loader), entry.name))); } catch { /* unreadable file: shown without metadata */ }
    }
    const client = this.options.modrinth ?? new ModrinthClient();
    let error: string | null = null;
    let identified: Record<string, { id: string; projectId: string; versionNumber: string }> = {};
    const updates = new Map<string, { id: string; versionNumber: string } | null>();
    const projects = new Map<string, { id: string; slug: string; title: string; description: string; iconUrl: string | null; downloads: number }>();
    try {
      identified = await client.versionsFromHashes(entries.filter(e => !e.source).map(e => hashes.get(`${e.kind}/${e.name}`)!).filter(Boolean));
      const projectIds = entries.map(e => e.source?.projectId ?? identified[hashes.get(`${e.kind}/${e.name}`) ?? '']?.projectId).filter((v): v is string => Boolean(v));
      for (const project of await client.projects(projectIds)) projects.set(project.id, project);
      // The same rule the Update button uses (ModrinthClient.updateFor), once per installed version.
      if (isModLoader(target.loader) && isGameVersion(target.gameVersion)) {
        const wanted = new Map<string, { projectId: string; versionId: string }>();
        for (const entry of entries) {
          const found = entry.source ? undefined : identified[hashes.get(`${entry.kind}/${entry.name}`) ?? ''];
          const projectId = entry.source?.projectId ?? found?.projectId, versionId = entry.source?.versionId ?? found?.id;
          if (projectId && versionId) wanted.set(`${projectId}/${versionId}`, { projectId, versionId });
        }
        const queue = [...wanted.entries()];
        let failure: string | null = null;
        await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
          for (let next = queue.shift(); next; next = queue.shift()) {
            const [key, mod] = next;
            try { const version = await client.updateFor(mod.projectId, mod.versionId, { loader: target.loader!, gameVersion: target.gameVersion! }); updates.set(key, version && { id: version.id, versionNumber: version.versionNumber }); }
            catch (e) { if ((e as { code?: unknown })?.code !== 'ENOENT') failure ??= String((e as Error).message).slice(0, 200); }
          }
        }));
        if (failure) error = failure;
      }
    } catch (e) { error = String((e as Error).message).slice(0, 200); }
    const refused = this.modUpdatesRefused.get(server.id);
    const value: InstalledModDetails[] = entries.map(entry => {
      const sha512 = hashes.get(`${entry.kind}/${entry.name}`) ?? null;
      const found = sha512 && !entry.source ? identified[sha512] : undefined;
      const projectId = entry.source?.projectId ?? found?.projectId ?? null;
      const project = projectId ? projects.get(projectId) : undefined;
      const versionId = entry.source?.versionId ?? found?.id ?? null;
      const newest = projectId && versionId ? updates.get(`${projectId}/${versionId}`) : undefined;
      return { kind: entry.kind, name: entry.name, size: entry.size, projectId,
        slug: project?.slug ?? entry.source?.slug ?? null, title: project?.title ?? entry.source?.title ?? null,
        description: project?.description || null, iconUrl: project?.iconUrl ?? null, downloads: project?.downloads ?? null,
        versionNumber: entry.source?.versionNumber ?? found?.versionNumber ?? null,
        origin: entry.source ? 'modrinth' as const : found ? 'identified' as const : 'manual' as const,
        update: newest && !refused?.has(newest.id) ? { versionNumber: newest.versionNumber } : null };
    });
    if (!error) this.modDetailsCache = { key, at: Date.now(), value };
    return { serverId: server.id, mods: value, error };
  }

  /** Per world: update versions that failed to install. The banner stops offering them until the app restarts. */
  private readonly modUpdatesRefused = new Map<string, Set<string>>();

  /**
   * Replace one installed mod with the version its Update banner offers (ModrinthClient.updateFor), plus required
   * dependencies. The old jar is kept aside until the replacement is downloaded, hash-verified and published; any
   * failure puts it back unchanged and stops offering that version.
   */
  async updateMod(input: { kind: ModKind; name: string }): Promise<{ updated: boolean; from: string | null; to: string | null; title: string }> {
    if (!input || !isModKind(input.kind) || !isModName(input.name)) throw new Error('Invalid mod');
    this.assertStopped();
    return this.operation('updateMod', token => this.editGroupWorld(token, async () => {
      const server = await this.requireEditableServer();
      // The mod list is re-read from disk afterwards, whatever happened.
      try { return await this.updateOneMod(server, input); } finally { this.modDetailsCache = null; }
    }));
  }

  /** Update every mod that shows an Update banner: one backup first, then each mod through the same guarded update. */
  async updateAllMods(): Promise<{ updated: Array<{ title: string; from: string | null; to: string }>; failed: Array<{ title: string; reason: string }> }> {
    this.assertStopped();
    return this.operation('updateAllMods', token => this.editGroupWorld(token, async () => {
      const server = await this.requireEditableServer();
      try {
        const details = await this.describeInstalledMods();
        if (details.serverId !== server.id) throw new Error('The selected world changed; nothing was updated.');
        // A mod on both sides (server and players' pack) moves together, so one update per project.
        const pending = details.mods.filter((mod, i, all) => mod.update && (!mod.projectId || all.findIndex(other => other.update && other.projectId === mod.projectId) === i));
        const updated: Array<{ title: string; from: string | null; to: string }> = [];
        const failed: Array<{ title: string; reason: string }> = [];
        if (!pending.length) return { updated, failed };
        this.setBusy('updateAllMods: backing up the world');
        await Promise.all([assertModInstallComplete(server.serverDir), assertServerFileTransactionsComplete(server.serverDir)]);
        const safety = await createSnapshot(server.serverDir, server.storeDir, server.snapshotId, SNAPSHOT_OPTIONS);
        await this.ledger().updateSnapshot(safety.id);
        server.snapshotId = safety.id;
        await this.persist();
        await saveBackupNote(this.root, server.id, safety.id, 'Before updating mods').catch(() => undefined);
        this.log(`Saved backup “Before updating mods” (${safety.id}).`, server.id);
        for (const [i, mod] of pending.entries()) {
          const title = mod.title ?? mod.name;
          this.setBusy(`updateAllMods: updating ${title} (${i + 1} of ${pending.length})`);
          try {
            const result = await this.updateOneMod(server, { kind: mod.kind, name: mod.name });
            if (result.updated && result.to) updated.push({ title: result.title, from: result.from, to: result.to });
            else failed.push({ title: result.title, reason: 'No newer version for this Minecraft version.' });
          } catch (error) {
            failed.push({ title, reason: String((error as Error)?.message ?? error).slice(0, 300) });
          }
        }
        this.log(`Updated ${updated.length} of ${pending.length} mods.${failed.length ? ` Not updated: ${failed.map(f => f.title).join(', ')}.` : ''}`, server.id);
        return { updated, failed };
      } finally { this.modDetailsCache = null; }
    }));
  }

  private async updateOneMod(server: SavedServer, input: { kind: ModKind; name: string }): Promise<{ updated: boolean; from: string | null; to: string | null; title: string }> {
    const client = this.options.modrinth ?? new ModrinthClient();
    const index = await readModIndex(server.serverDir);
    const target = await modTarget(server.serverDir, index);
    assertModTarget(target);
    const file = path.join(modsDirectory(server.serverDir, input.kind, target.loader), input.name);
    const record = index.mods.find(mod => mod.kind === input.kind && mod.name === input.name);
    let projectId = record?.source.projectId ?? null, versionId = record?.source.versionId ?? null, from = record?.source.versionNumber ?? null;
    if (!projectId || !versionId) {
      const found = (await client.versionsFromHashes([await this.modFileSha512(file)]))[await this.modFileSha512(file)];
      if (!found) throw new Error(`${input.name} isn’t on Modrinth, so it can’t be updated here. Replace the file by hand.`);
      projectId = found.projectId; versionId = found.id; from = found.versionNumber;
    }
    const latest = await client.updateFor(projectId, versionId, target);
    if (!latest) return { updated: false, from, to: from, title: record?.source.title ?? input.name };
    // Every copy of this project (server and client side) moves together, or the installer would see a version conflict.
    const affected = index.mods.filter(mod => mod.source.projectId === projectId);
    if (!affected.some(mod => mod.kind === input.kind && mod.name === input.name)) affected.push({ kind: input.kind, name: input.name, source: undefined as never });
    await mkdir(path.join(this.root, 'mod-downloads'), { recursive: true });
    const stage = await mkdtemp(path.join(this.root, 'mod-downloads', 'update-'));
    try {
      const kept: Array<{ kind: ModKind; source: string }> = [];
      for (const [i, mod] of affected.entries()) {
        const aside = path.join(stage, String(i)); await mkdir(aside);
        const copy = path.join(aside, mod.name);
        await copyFile(path.join(modsDirectory(server.serverDir, mod.kind, target.loader), mod.name), copy);
        kept.push({ kind: mod.kind, source: copy });
      }
      const affectedNames = new Set(affected.map(mod => mod.name));
      let restoredByGuard = false;
      try {
        const result = await this.guardModChange(server, 'update', record?.source.title ?? input.name, async () => {
          for (const mod of affected) await removeMod(server.serverDir, mod.kind, mod.name, target.loader);
          await writeModIndex(server.serverDir, { ...index, mods: index.mods.filter(mod => mod.source.projectId !== projectId) });
          // Exactly the version the banner named, not whatever the installer would pick on its own.
          return installMod(server.serverDir, path.join(this.root, 'mod-downloads'), client, { projectId: projectId!, versionId: latest.id, targets: [...new Set(affected.map(mod => mod.kind))] });
        }, value => value.installed.find(mod => mod.projectId === projectId)?.title ?? record?.source.title ?? input.name,
        { restoreOnRefusal: true, restoreOnError: true, excludeFromKnownFiles: affectedNames, onRestored: () => { restoredByGuard = true; } });
        const title = result.installed.find(mod => mod.projectId === projectId)?.title ?? record?.source.title ?? input.name;
        this.log(`Updated ${title} ${from ?? ''} → ${latest.versionNumber}. The previous version stays in earlier snapshots.`);
        return { updated: true, from, to: latest.versionNumber, title };
      } catch (error) {
        if (!restoredByGuard) {
          try {
            await this.dropModsNotIn(server, index, target.loader);
            await addModBatch(server.serverDir, kept, () => writeModIndex(server.serverDir, index), target.loader);
          } catch (restoreError) {
            throw new Error('The mod update failed and the previous version could not be put back. Open the Mods tab, remove the broken files and reinstall the mod.', { cause: new AggregateError([error, restoreError]) });
          }
        }
        // Don't keep offering a version that can't be installed here.
        const refused = this.modUpdatesRefused.get(server.id) ?? new Set<string>();
        refused.add(latest.id);
        this.modUpdatesRefused.set(server.id, refused);
        if ((error as { code?: unknown })?.code === 'MOD_CHANGE_REFUSED') throw error;
        throw new Error(`Kept the old version. ${(error as Error).message}`, { cause: error });
      }
    } finally { await rm(stage, { recursive: true, force: true }); }
  }

  /** What Seed Hosting fixed (or refused) at the last mod check, per server: shown in the Mods tab. */
  private readonly modNotices = new Map<string, { at: number; fixes: string[]; problem: string | null }>();

  private async modSafetyView(server: SavedServer, loader: ModLoader | null) {
    const undo = await workingModsUndo(server.serverDir, loader).catch(() => ({ available: false, savedAt: null, server: [] as string[] }));
    return { undo, notice: this.modNotices.get(server.id) ?? null };
  }

  private preflightDeps(server: SavedServer, allowInstall: boolean, busyPrefix: string | null) {
    return {
      serverDir: server.serverDir, executable: server.profile.executable || null,
      serverSetup: this.options.serverSetup ?? new ServerSetupClient(), modrinth: this.options.modrinth ?? new ModrinthClient(),
      stagingRoot: path.join(this.root, 'mod-downloads'), allowInstall,
      onLoaderUpdate: (version: string) => { if (busyPrefix) this.setBusy(`${busyPrefix}: updating Fabric Loader to ${version}`); },
      log: (line: string) => this.log(line, server.id),
    };
  }

  private noteModCheck(server: SavedServer, report: PreflightReport, problem: string | null): void {
    for (const fix of report.fixes) this.log(`${fix}.`, server.id);
    if (report.fixes.length || problem) this.modNotices.set(server.id, { at: Date.now(), fixes: [...report.fixes], problem });
    else this.modNotices.delete(server.id);
  }

  /** The mod check before Start: fixes what it can; anything left refuses the Start before Java runs. */
  private async checkModsBeforeStart(server: SavedServer): Promise<void> {
    const prefix = (this.busy ?? 'startServer').split(':')[0]!;
    const report = await runModPreflight(this.preflightDeps(server, true, prefix));
    if (!report) return;
    const problem = report.blocking.length ? describeBlockingIssues(report.blocking) : null;
    this.noteModCheck(server, report, problem);
    if (problem) throw Object.assign(new Error(`${problem}${await this.undoHint(server)}`), { code: 'MOD_CHECK_FAILED' });
  }

  /**
   * Run a mod change, then the mod check. Problems the change itself caused are refused: everything is put back
   * exactly (mods, players' mods, mod list, loader) and the reason is named. Fixes are applied and reported.
   */
  private async guardModChange<T>(server: SavedServer, phase: 'add' | 'update' | 'remove', fallbackName: string, change: () => Promise<T>, describe: (value: T) => string, options: { restoreOnRefusal?: boolean; restoreOnError?: boolean; excludeFromKnownFiles?: ReadonlySet<string>; onRestored?: () => void } = {}): Promise<T> {
    const target = await modTarget(server.serverDir, await readModIndex(server.serverDir)).catch(() => null);
    if (!target?.loader || !['fabric', 'quilt', 'forge', 'neoforge'].includes(target.loader)) return change();
    await mkdir(path.join(this.root, 'mod-downloads'), { recursive: true });
    const stash = await mkdtemp(path.join(this.root, 'mod-downloads', 'before-change-'));
    const busyPrefix = (this.busy ?? phase).split(':')[0]!;
    try {
      await captureModSet(server.serverDir, stash, target.loader);
      const before = await currentModIssues(server.serverDir, server.profile.executable || null).catch(() => []);
      const known = new Set(before.filter(issue => !options.excludeFromKnownFiles?.has(issue.file)).map(issueKey));
      let value: T;
      try { value = await change(); }
      catch (error) {
        if (options.restoreOnError) {
          try { await restoreModSet(server.serverDir, stash, target.loader); options.onRestored?.(); }
          catch (restoreError) { throw new AggregateError([error, restoreError], 'The mod change failed and the previous version could not be put back.'); }
        }
        throw error;
      }
      const report = await runModPreflight(this.preflightDeps(server, phase !== 'remove', busyPrefix));
      if (!report) return value;
      const introduced = report.blocking.filter(issue => !known.has(issueKey(issue)) && !issue.retryAtStart);
      if (introduced.length) {
        const message = refusedChangeMessage(phase, describe(value) || fallbackName, introduced);
        if (options.restoreOnRefusal !== false) { await restoreModSet(server.serverDir, stash, target.loader); options.onRestored?.(); }
        this.modNotices.set(server.id, { at: Date.now(), fixes: [], problem: message });
        this.log(message, server.id);
        throw Object.assign(new Error(message), { code: 'MOD_CHANGE_REFUSED' });
      }
      this.noteModCheck(server, report, report.blocking.length ? describeBlockingIssues(report.blocking) : null);
      return value;
    } finally { await rm(stash, { recursive: true, force: true }).catch(() => undefined); }
  }

  /** Remove server/client jars that the given mod list doesn't have and that weren't there (updateMod's rollback). */
  private async dropModsNotIn(server: SavedServer, index: Awaited<ReturnType<typeof readModIndex>>, loader: ModLoader | null): Promise<void> {
    const now = await readModIndex(server.serverDir).catch(() => index);
    for (const mod of now.mods) {
      if (index.mods.some(old => old.kind === mod.kind && old.name === mod.name)) continue;
      await rm(path.join(modsDirectory(server.serverDir, mod.kind, loader), mod.name), { force: true }).catch(() => undefined);
    }
    await writeModIndex(server.serverDir, index).catch(() => undefined);
  }

  private async rememberWorkingModsFor(server: SavedServer): Promise<void> {
    try {
      const target = await modTarget(server.serverDir, await readModIndex(server.serverDir));
      if (!target.loader) return;
      if (await rememberWorkingMods(server.serverDir, target.loader)) this.log('Saved this set of mods as the last one that worked.', server.id);
    } catch (error) { this.log('Couldn’t save a copy of the mods that work: ' + String((error as Error)?.message ?? error).slice(0, 200), server.id); }
  }

  /** " … press Undo the last mod change …" when mods changed since the world last started. */
  private async undoHint(server: SavedServer): Promise<string> {
    const target = await modTarget(server.serverDir, await readModIndex(server.serverDir).catch(() => undefined)).catch(() => null);
    const undo = await workingModsUndo(server.serverDir, target?.loader ?? null).catch(() => null);
    return undo?.available ? ' The mods changed since this world last started: press “Undo the last mod change” in the Mods tab to put back the mods that worked.' : '';
  }

  /** Put back exactly the mods (and mod loader) this world last started with. A group world shares the undo. */
  async undoModChange(): Promise<{ restored: string[] }> {
    this.assertStopped();
    return this.operation('undoModChange', token => this.editGroupWorld(token, async () => {
      const server = await this.requireEditableServer();
      const target = await modTarget(server.serverDir, await readModIndex(server.serverDir));
      const undo = await workingModsUndo(server.serverDir, target.loader);
      if (!undo.savedAt) throw new Error('There is no saved set of mods for this world yet: it hasn’t started with mods on this version of Seed Hosting.');
      if (!undo.available) throw new Error('The mods are already the ones that last worked.');
      const manifest = await restoreModSet(server.serverDir, path.join(server.serverDir, LAST_WORKING_DIR), target.loader);
      const message = 'Put back the mods that last worked';
      this.modNotices.set(server.id, { at: Date.now(), fixes: [message], problem: null });
      this.log(`${message} (${manifest.server.length} server mod${manifest.server.length === 1 ? '' : 's'}). Press Start.`, server.id);
      return { restored: manifest.server };
    }));
  }

  async removeMod(kind: ModKind, name: string): Promise<void> {
    this.assertStopped();
    await this.operation('removeMod', token => this.editGroupWorld(token, async () => {
      const server = await this.requireEditableServer();
      const index = await readModIndex(server.serverDir);
      const target = await modTarget(server.serverDir, index);
      await this.guardModChange(server, 'remove', name, async () => {
        await removeMod(server.serverDir, kind, name, target.loader);
        if (index.mods.some((mod) => mod.kind === kind && mod.name === name)) await writeModIndex(server.serverDir, { ...index, mods: index.mods.filter((mod) => mod.kind !== kind || mod.name !== name) });
      }, () => name);
      this.log(`Removed ${kind} ${isPluginLoader(target.loader) && kind === 'server' ? 'plugin' : 'mod'} ${name}. Earlier snapshots still contain it.`);
    }));
  }

  /** A member's client pack is the group's current one: refresh a copy this PC doesn't hold first, when possible. */
  private async refreshBeforeExport(): Promise<void> {
    if (!this.activeServer()?.group) return;
    try { await this.refreshGroupCopy(); }
    catch (error) {
      this.log('Exporting this PC’s copy of the group’s mods: the newest revision could not be fetched (' + String((error as Error)?.message ?? error).slice(0, 300) + '). It may miss changes made since this PC last synced.');
    }
  }

  /** Read-only, so it is allowed while hosting and on any PC that has the files. */
  async exportClientPack(destination: string): Promise<{ mods: number; bytes: number }> {
    return this.operation('exportClientPack', async () => {
      await this.refreshBeforeExport();
      const server = this.activeServer();
      if (!server) throw new Error('No server imported');
      await assertModInstallComplete(server.serverDir);
      await readModIndex(server.serverDir);
      const result = await exportClientPack(server.serverDir, destination);
      this.log(`Exported ${result.mods} client mod(s) to ${destination}.`);
      return result;
    });
  }

  /** Read-only Modrinth .mrpack export for friends using Modrinth App or Prism Launcher. */
  async exportClientMrpack(destination: string): Promise<{ mods: number; remoteMods: number; overrideMods: number; bytes: number }> {
    return this.operation('exportClientMrpack', async () => {
      await this.refreshBeforeExport();
      const server = this.activeServer();
      if (!server) throw new Error('No server imported');
      await assertModInstallComplete(server.serverDir);
      const result = await exportClientMrpack(server.serverDir, destination, {
        serverName: server.name,
        client: this.options.modrinth ?? new ModrinthClient(),
      });
      this.log(`Exported Modrinth client pack (${result.mods} mod(s), ${result.remoteMods} from CDN) to ${destination}.`);
      return result;
    });
  }

  /** Global, local-only membership overview. Never selects or opens a world, nor contacts a helper. */
  async listHostingGroups(localHelperFingerprints: readonly string[] = []) {
    if (!Array.isArray(localHelperFingerprints) || !localHelperFingerprints.every(fingerprintOK)) throw new Error('Invalid local helper fingerprint');
    const local = new Set(localHelperFingerprints);
    const groups = new Map<string, HostingGroupEntry>();
    for (const server of this.saved.servers) {
      if (!server.group) continue;
      const fingerprint = server.group.fingerprint;
      if (!fingerprintOK(fingerprint)) throw new Error('Invalid hosting group fingerprint');
      if (!groups.has(fingerprint)) groups.set(fingerprint, { fingerprint, name: this.groupReadback(server.group).name,
        serverId: server.id, serverName: server.name, pending: false, localAuthority: local.has(fingerprint), closed: this.closedGroups.has(fingerprint) });
    }
    for (const group of this.saved.pendingGroups) {
      const fingerprint = group.fingerprint;
      if (!fingerprintOK(fingerprint)) throw new Error('Invalid hosting group fingerprint');
      if (!groups.has(fingerprint)) groups.set(fingerprint, { fingerprint, name: this.groupReadback(group, group.relayName).name,
        serverId: null, serverName: null, pending: true, localAuthority: local.has(fingerprint), closed: this.closedGroups.has(fingerprint) });
    }
    return [...groups.values()];
  }

  /**
   * Asks each hosting group's own always-on PC who is in it, and whether it still admits this PC. A group whose owner
   * closed it (or removed this PC) refuses after the verified handshake: it is reported closed, so the Friends page
   * never offers to start it next to the real group. A group that can't be reached is only "not reachable now".
   * Read-only: nothing is joined, left, downloaded or started.
   */
  async checkHostingGroups(localHelperFingerprints: readonly string[] = []): Promise<HostingGroupCheck[]> {
    const groups = await this.listHostingGroups(localHelperFingerprints);
    if (this.groupCheckInFlight) return this.groupCheckInFlight;
    const run = (async (): Promise<HostingGroupCheck[]> => {
      const answers = await Promise.all(groups.map(async (group): Promise<{ check: HostingGroupCheck; wrongPeer: boolean }> => {
        const peer = this.saved.peers.find((entry) => entry.fingerprint === group.fingerprint);
        if (!peer) return { check: { ...group, reachable: false, members: [] }, wrongPeer: false };
        let timer: NodeJS.Timeout | undefined;
        try {
          const friends = await Promise.race([relayFriends(this.identity, peer),
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('The group did not answer in time')), GROUP_CHECK_TIMEOUT_MS); })]);
          this.closedGroups.delete(group.fingerprint);
          this.replacedGroups.delete(group.fingerprint);
          await this.noteConfirmedClosed(group.fingerprint, false);
          return { check: { ...group, closed: false, reachable: true,
            members: friends.members.map((member) => ({ name: member.name, you: member.you, owner: member.fingerprint === friends.owner })) }, wrongPeer: false };
        } catch (error) {
          if (!deniedByRelay(error)) return { check: { ...group, closed: this.confirmedClosed.has(group.fingerprint), reachable: false, members: [] }, wrongPeer: wrongPeerAnswered(error) };
          await this.noteConfirmedClosed(group.fingerprint, true);
          return { check: { ...group, closed: true, reachable: true, members: [] }, wrongPeer: false };
        } finally { clearTimeout(timer); }
      }));
      // An always-on PC serves one group at a time. When another group this PC belongs to now answers (and admits this
      // PC) at exactly the address saved for a group, that group was replaced there and can never answer again.
      const address = (fingerprint: string) => { const peer = this.saved.peers.find((entry) => entry.fingerprint === fingerprint); return peer ? `${peer.host.toLowerCase()}:${peer.port}` : null; };
      const liveAddresses = new Set(answers.filter(({ check }) => check.reachable && !check.closed).map(({ check }) => address(check.fingerprint)).filter(Boolean));
      return answers.map(({ check, wrongPeer }) => {
        if (!wrongPeer || !liveAddresses.has(address(check.fingerprint))) return check;
        this.closedGroups.add(check.fingerprint);
        this.replacedGroups.add(check.fingerprint);
        return { ...check, closed: true };
      });
    })();
    this.groupCheckInFlight = run;
    try { return await run; } finally { if (this.groupCheckInFlight === run) this.groupCheckInFlight = undefined; }
  }

  // ---------------------------------------------------------------- friends

  async createInvite() {
    return this.operation('createInvite', () => relayInvite(this.identity, this.requireRelay()));
  }

  /** Whether this PC owns or already belongs to the group pinned by `relayFingerprint`. */
  isOwnOrJoinedGroup(relayFingerprint: string): boolean {
    if (typeof relayFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(relayFingerprint)) return false;
    if (relayFingerprint === this.identity.fingerprint) return true;
    return this.saved.servers.some((entry) => entry.group?.fingerprint === relayFingerprint)
      || this.saved.pendingGroups.some((entry) => entry.fingerprint === relayFingerprint);
  }

  /**
   * Create a shareable 24-hour single-use invite code for a specific pinned hosting group.
   * Refuses stale context if the group or bound server changed.
   */
  async createGroupInvite(groupFingerprint: string, serverId: string | null = null): Promise<{ code: string; expiresAt: number; relayName: string; worldName: string | null }> {
    if (typeof groupFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(groupFingerprint)) throw new Error('Invalid hosting group');
    if (serverId !== null && !isServerId(serverId)) throw new Error('Invalid server id');
    return this.operation('createGroupInvite', async () => {
      const peer = this.saved.peers.find((entry) => entry.fingerprint === groupFingerprint);
      if (!peer) throw new Error('The hosting group changed. Refresh before creating an invite link.');
      const matchedServer = serverId !== null
        ? this.saved.servers.find((entry) => entry.id === serverId && entry.group?.fingerprint === groupFingerprint)
        : this.saved.servers.find((entry) => entry.group?.fingerprint === groupFingerprint);
      const stillRecorded = Boolean(matchedServer) || this.saved.pendingGroups.some((entry) => entry.fingerprint === groupFingerprint);
      if (!stillRecorded || (serverId !== null && !matchedServer)) {
        throw new Error('The selected server’s hosting group changed. Refresh before creating an invite link.');
      }
      const invite = await relayInvite(this.identity, peer);
      return { ...invite, relayName: peer.name, worldName: matchedServer?.name ?? null };
    });
  }

  /**
   * Legacy invitation protocol, kept backward compatible for internal callers: it never silently replaces the group
   * this PC already belongs to, and it never binds the selected world — a group accepted without an explicit target
   * stays a separate pending group until an explicit download/claim creates its new library server.
   */
  async joinWithInvite({ code, name }: { code: string; name: string }): Promise<{ relayName: string }> {
    this.assertStopped();
    const invite = decodeInvite(code);
    const memberName = friendName(name);
    if (invite.relayFingerprint === this.identity.fingerprint) throw new Error('Cannot join your own relay');
    return this.operation('joinWithInvite', async () => {
      const known = [...new Set([...this.saved.servers.flatMap((entry) => entry.group ? [entry.group.fingerprint] : []),
        ...this.saved.pendingGroups.map((entry) => entry.fingerprint)])];
      if (known.length > 0 && !known.includes(invite.relayFingerprint)) {
        throw new Error('This PC already uses another relay. Clear it explicitly in Settings before joining a different relay.');
      }
      const result = await this.enrollGroup({ code, invite, memberName, target: null, adoptable: true });
      return { relayName: result.relayName };
    });
  }

  /**
   * Accept an invitation for a hosting group and record where it belongs locally. This is the exact seam for main's
   * per-server helper and AccountIntegration:
   * - `serverId` present: only the CURRENTLY SELECTED server may be targeted (a stale id fails closed); the group is
   *   bound to that one world and to nothing else. An id already bound to another group is refused, never replaced.
   * - `serverId` absent or null: membership only. If a local world is already bound to the same group it is returned;
   *   otherwise the group is stored as a separate pending entry. No world is created, downloaded, started or changed.
   * A definitive refusal from the pinned relay surfaces unchanged (`code = 'PEER_AUTHORIZATION_DENIED'`, not retryable),
   * so AccountIntegration can mark the request declined instead of retrying it.
   */
  async joinHostingGroup(input: { code: string; name: string; serverId?: string | null; parkOnStop?: boolean; adoptable?: boolean }): Promise<HostingGroupJoinResult> {
    if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.code !== 'string' || typeof input.name !== 'string' ||
        (input.parkOnStop !== undefined && typeof input.parkOnStop !== 'boolean') || (input.adoptable !== undefined && typeof input.adoptable !== 'boolean') ||
        (input.serverId !== undefined && input.serverId !== null && typeof input.serverId !== 'string')) {
      throw new Error('Invalid invite code or friend name');
    }
    const invite = decodeInvite(input.code);
    const memberName = friendName(input.name);
    if (invite.relayFingerprint === this.identity.fingerprint) throw new Error('Cannot join your own relay');
    // Joining without a world only records membership: nothing is downloaded, started or replaced, so a friend's own
    // running server is no reason to refuse. Binding a world (or re-confirming one already in this group) still is.
    const binds = (input.serverId !== undefined && input.serverId !== null) || this.saved.servers.some((entry) => entry.group?.fingerprint === invite.relayFingerprint);
    if (binds) this.assertStopped();
    let target: SavedServer | null = null;
    if (input.serverId !== undefined && input.serverId !== null) {
      if (!isServerId(input.serverId)) throw new Error('Invalid server id');
      target = this.selectedServer(input.serverId);
      if (target.group && target.group.fingerprint !== invite.relayFingerprint) {
        throw new Error('This server already belongs to another hosting group. Clear it explicitly before joining a different group.');
      }
    }
    return this.operation('joinHostingGroup', () => this.enrollGroup({ code: input.code, invite, memberName, target, parkOnStop: input.parkOnStop, adoptable: input.adoptable === true }));
  }

  /** Redeem the pinned invitation, then persist the group's local association atomically (peers + binding or pending). */
  private async enrollGroup(input: { code: string; invite: Invite; memberName: string; target: SavedServer | null; parkOnStop?: boolean; adoptable: boolean }): Promise<HostingGroupJoinResult> {
    const previousPeers = this.saved.peers;
    const previousPending = this.saved.pendingGroups;
    const targetGroup = input.target ? input.target.group : undefined;
    // A join that only re-confirms known membership consumes no slot; a brand-new pending group must fit the
    // format `open()` accepts. Checked BEFORE redemption so a refusal never enrolls this PC on the relay.
    if (!input.target && !this.saved.servers.some((entry) => entry.group?.fingerprint === input.invite.relayFingerprint) &&
        !this.saved.pendingGroups.some((entry) => entry.fingerprint === input.invite.relayFingerprint)) {
      this.assertCapacity(0, 1);
    }
    // Never enroll a world that lives on another PC into a different group (checked before redemption).
    if (input.target) await this.assertRebindKeepsWorld(input.target, input.invite.relayFingerprint);
    const joined = await joinRelayInvite(this.identity, input.code, input.memberName);
    // Remember the route that actually reached the pinned relay (Tailscale or LAN), not merely the first one named.
    const peer = validatePeer({ name: joined.relayName, fingerprint: input.invite.relayFingerprint, host: joined.host, port: joined.port });
    // Re-verify the target after the await: a switch mid-enrollment must never rebind a different world.
    if (input.target && (!this.saved.servers.includes(input.target) || input.target.group !== targetGroup)) {
      throw new Error('The selected server changed. Refresh before continuing.');
    }
    this.saved.peers = [...previousPeers.filter((entry) => entry.fingerprint !== peer.fingerprint), peer];
    let serverId: string | null = null;
    if (input.target) {
      input.target.group = { fingerprint: peer.fingerprint, parkOnStop: targetGroup?.parkOnStop ?? input.parkOnStop ?? true };
      this.saved.pendingGroups = previousPending.filter(group => group.fingerprint !== peer.fingerprint);
      serverId = input.target.id;
    } else {
      const bound = this.saved.servers.find((entry) => entry.group?.fingerprint === peer.fingerprint);
      if (bound) serverId = bound.id;
      else {
        const existing = this.saved.pendingGroups.find((entry) => entry.fingerprint === peer.fingerprint);
        this.saved.pendingGroups = [...this.saved.pendingGroups.filter((entry) => entry.fingerprint !== peer.fingerprint),
          { fingerprint: peer.fingerprint, parkOnStop: existing?.parkOnStop ?? input.parkOnStop ?? true, relayName: joined.relayName,
            since: existing?.since ?? Date.now(), adoptable: existing?.adoptable ?? input.adoptable }];
      }
    }
    try { await this.persist(); }
    catch (error) {
      this.saved.peers = previousPeers;
      this.saved.pendingGroups = previousPending;
      if (input.target) input.target.group = targetGroup ?? null;
      throw new Error('The relay enrolled this PC, but its local settings could not be saved. Retry the same invite on this PC.', { cause: error });
    }
    this.log(`Joined ${joined.relayName} as ${input.memberName}. Nothing was downloaded or started.`);
    // The world is shared now: unattended launch automation would take hosting away from the group.
    if (serverId !== null) await this.clearGroupLaunchAutomation(serverId);
    return { relayName: joined.relayName, fingerprint: peer.fingerprint, serverId, pending: serverId === null };
  }

  /** One-click pairing with an always-on PC: find it on this network from its short code, join it, and turn on
   * the shared player address for this PC. The code is the only thing the user types. */
  async pairAlwaysOn({ code, name }: { code: string; name: string }, find: (code: string) => Promise<FoundAlwaysOn> = findAlwaysOnPC): Promise<{ relayName: string; gatewayOn: boolean }> {
    this.assertStopped();
    normalizePairingCode(code);
    const found = await find(code);
    if (found.fingerprint === this.identity.fingerprint) throw new Error('That code belongs to this PC. Type it on your gaming PC instead.');
    const invitation = await pairingInvite(code, found);
    // The selected world, when there is one, is the world this user is pairing; otherwise the group stays pending.
    const joined = await this.joinHostingGroup({ code: invitation, name, serverId: this.activeServer()?.id ?? null, adoptable: true });
    let gatewayOn = false;
    if (found.gamePort !== null) {
      try {
        const port = this.activeServer() ? await readServerPort(this.activeServer()!.serverDir) : 25565;
        await this.saveGameGateway({ enabled: true, localPort: port });
        gatewayOn = true;
      } catch (error) { this.log('Paired, but the shared player address could not be turned on: ' + String((error as Error).message)); }
    }
    return { relayName: joined.relayName, gatewayOn };
  }

  /** The always-on PC's public address, controlled from this member PC. */
  async publicAddress(op: 'public-status' | 'public-enable' | 'public-disable') {
    const status = await relayPublic(this.identity, this.requireRelay(), op);
    // The public address reaches whoever hosts only through each host's link to the always-on PC, so the one
    // button turns that link on here as well (only while stopped; it starts with the server).
    if (op !== 'public-disable' && status.state !== 'off' && status.state !== 'error' && status.state !== 'unsupported') {
      const gateway = await readGameGateway(this.root);
      if (!gateway.error && !gateway.enabled && !this.busy && isStoppedState(this.process?.state)) {
        const server = this.activeServer();
        await this.saveGameGateway({ enabled: true, localPort: server ? await readServerPort(server.serverDir) : 25565 }).catch((error) => this.log('Public address is on, but this PC’s link to the always-on PC could not be turned on: ' + String((error as Error).message)));
      }
    }
    return status;
  }

  async createInviteFor(fingerprint: string) {
    return this.operation('createInviteFor', () => relayInviteFor(this.identity, this.requireRelay(), fingerprint));
  }

  /** Self-revocation is authoritative at the pinned relay; local state is cleaned only after durable readback. */
  async leaveGroup(id: string | null, fingerprint: string) {
    if (!fingerprintOK(fingerprint)) throw new Error('Invalid hosting group');
    return this.operation('leaveGroup', async () => {
      this.assertStopped();
      const bound = this.saved.servers.filter(server => server.group?.fingerprint === fingerprint);
      if (bound.length > 1) throw new Error('Another local server uses this group; leave is blocked');
      const server = id === null ? null : this.selectedServer(id);
      if (server ? server.group?.fingerprint !== fingerprint : bound.length !== 0 || !this.saved.pendingGroups.some(group => group.fingerprint === fingerprint)) throw new Error('The server or pending group changed; refresh before leaving');
      let handedBack = false;
      if (server) {
        const custody = await new OwnershipLedger(server.ledgerFile, this.identity.fingerprint).status();
        // Safely held ('owned') or already handed off ('transferred') local custody is settled; only an
        // in-flight offer or a fenced/uncertain record must be resolved before this PC leaves the group.
        if (!['owned', 'transferred'].includes(custody.state)) throw new Error('Stop and publish or hand off this world before leaving; local custody is unresolved');
        handedBack = custody.state === 'transferred';
      }
      const peer = this.saved.peers.find(entry => entry.fingerprint === fingerprint);
      if (!peer) throw new Error('Pinned group relay is unavailable; local membership retained');
      const previous = server?.group, previousPending = this.saved.pendingGroups, previousActive = this.saved.activeServerId;
      let offlineClosed = false;
      try { await relayLeaveGroup(this.identity, peer); }
      catch (error) {
        // This PC already received the group's own authenticated refusal (closed, or this PC removed), and now its
        // always-on PC can't be reached (it is normally switched off after a disband). The membership already ended, so
        // removing the group finishes here instead of waiting forever. A handed-back copy is out of date (the group has
        // that world) and goes exactly as it does when the always-on PC is online; a copy this PC holds is kept.
        offlineClosed = this.confirmedClosed.has(fingerprint) && !deniedByRelay(error) && !(error instanceof RelayMembershipEnded);
        if (offlineClosed) {
          this.log('This group was already closed by its owner, and its always-on PC can’t be reached now, so this PC removed it from its list.');
        } else {
        // The group's own always-on PC refuses this PC (the group was disbanded, or this PC removed): the membership
        // already ended, so leaving finishes here. Offline or unverifiable answers still change nothing.
        // A group with no world on this PC whose always-on PC now answers as another of this PC's groups (it was
        // replaced there) can never answer again: removing it from the list finishes here too.
        const replaced = server === null && this.replacedGroups.has(fingerprint) && !deniedByRelay(error);
        if (!(error instanceof RelayMembershipEnded) && !replaced) throw error;
        this.log(replaced ? 'The group was replaced by a newer group on its always-on PC, so this PC removed it from its list.' : 'The group’s always-on PC no longer admits this PC (the group was closed or this PC was removed), so this PC has left it.');
        }
      }
      if (server && (this.selectedServer(id!) !== server || server.group !== previous)) throw new Error('The selected group changed after leave; refresh to finish cleanup');
      // The relay refuses to let the holder of the newest world leave, so the group keeps every change. A copy this
      // PC has handed back is only a stale local copy of the group's world, and leaving removes it from this PC.
      // A copy this PC still records as its own ('owned') is kept: fail closed when the two records disagree.
      const deleteCopy = server !== null && handedBack;
      const index = server ? this.saved.servers.indexOf(server) : -1;
      if (server) server.group = null;
      if (deleteCopy) {
        this.saved.servers.splice(index, 1);
        if (this.saved.activeServerId === id) this.saved.activeServerId = this.saved.servers[0]?.id ?? null;
      }
      this.saved.pendingGroups = previousPending.filter(group => group.fingerprint !== fingerprint);
      try { await this.persist(); }
      catch (error) {
        if (server) server.group = previous!;
        if (deleteCopy) { this.saved.servers.splice(index, 0, server!); this.saved.activeServerId = previousActive; }
        this.saved.pendingGroups = previousPending;
        throw new Error('Membership was revoked, but local cleanup could not be saved. Retry Leave on this PC.', {cause:error});
      }
      this.closedGroups.delete(fingerprint);
      this.replacedGroups.delete(fingerprint);
      await this.noteConfirmedClosed(fingerprint, false);
      // Membership is revoked and saved: everything below is local cleanup. A failing step never skips the next one
      // or turns the verified leave into an error; what is left over is logged (and swept at the next start).
      const cleanupFailed = (what: string) => (error: unknown) => this.log(`Left the group, but ${what}: ${String((error as Error)?.message ?? error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 300)}`);
      await this.purgeGroupAddress(fingerprint).catch(cleanupFailed('its saved playit credential could not be deleted yet (it is never used again and is deleted at the next start)'));
      if (server) await this.closeGameGateway().catch(cleanupFailed('the local game tunnel could not be closed'));
      if (deleteCopy) await this.removeServerFiles(server!).catch(cleanupFailed('some of this PC’s copy could not be deleted'));
      return {left:true,serverId:id,fingerprint,deleted:deleteCopy};
    });
  }

  private disbandTimer?: NodeJS.Timeout;
  private pollingDisbands = false;
  private disbands: {waiting: Array<{serverId:string;fingerprint:string;text:string}>; notices:Array<{id:string;text:string}>} = {waiting:[],notices:[]};
  private async loadConfirmedClosed(): Promise<void> {
    this.confirmedClosed.clear();
    try {
      const data = JSON.parse(await readFile(path.join(this.root, 'closed-groups.json'), 'utf8'));
      if (data?.version === 1 && Array.isArray(data.groups)) for (const pin of data.groups) if (typeof pin === 'string' && fingerprintOK(pin)) { this.confirmedClosed.add(pin); this.closedGroups.add(pin); }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.log('Could not read the list of closed hosting groups; they show as unreachable until checked again.'); }
  }
  private noteConfirmedClosed(pin: string, closed: boolean): Promise<void> {
    if (closed ? this.confirmedClosed.has(pin) : !this.confirmedClosed.has(pin)) return this.confirmedClosedWrite;
    if (closed) { this.confirmedClosed.add(pin); this.closedGroups.add(pin); } else this.confirmedClosed.delete(pin);
    const groups = [...this.confirmedClosed];
    this.confirmedClosedWrite = this.confirmedClosedWrite.catch(() => undefined)
      .then(() => atomicReplace(path.join(this.root, 'closed-groups.json'), JSON.stringify({ version: 1, groups })))
      .catch((error) => this.log('Could not save the list of closed hosting groups: ' + String((error as Error)?.message ?? error).slice(0, 200)));
    return this.confirmedClosedWrite;
  }
  private async loadDisbands() {
    try {
      const data = JSON.parse(await readFile(path.join(this.root, 'group-disbands.json'), 'utf8'));
      if (Array.isArray(data.waiting) && Array.isArray(data.notices) && data.waiting.every((w:any) => isServerId(w?.serverId) && typeof w.fingerprint === 'string' && typeof w.text === 'string')) this.disbands = data;
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.log('Could not read pending group closures. Check your groups.'); }
  }
  private async saveDisbands() {
    await atomicReplace(path.join(this.root, 'group-disbands.json'), JSON.stringify(this.disbands));
    this.emitStateEvent();
  }
  async cancelDisband(fingerprint:string) {
    if (this.busy === 'disbandGroup' || this.busy?.startsWith('disbandGroup:')) throw new Error('Already closing the group');
    this.disbands.waiting = this.disbands.waiting.filter(w => w.fingerprint !== fingerprint);
    await this.saveDisbands();
  }
  async dismissDisbandNotice(id:string) {
    this.disbands.notices = this.disbands.notices.filter(n => n.id !== id);
    await this.saveDisbands();
  }
  private pollDisbands() {
    if (!this.opened || this.closing || this.pollingDisbands || this.busy) return;
    this.pollingDisbands = true;
    void this.checkGroupDisbands().then(() => this.finishPendingDisbands()).catch(e => this.log('Group check: '+String(e).slice(0,160))).finally(() => {this.pollingDisbands=false;});
  }
  async finishPendingDisbands() {
    const finished: Array<{fingerprint:string}> = [];
    for (const w of [...this.disbands.waiting]) {
      if (this.busy || this.closing || this.process?.pid || this.activeServer()?.id !== w.serverId || this.activeServer()?.group?.fingerprint !== w.fingerprint) continue;
      const status = await relayStatus(this.identity,this.requireRelay()).catch(() => undefined);
      if (!status || status.hosting || status.pendingStart || status.pendingTarget || (status.state === 'transferred' && status.owner !== this.identity.fingerprint)) continue;
      if (!this.disbands.waiting.includes(w) || this.closing || this.busy) continue;
      const result = await this.disbandGroup(w.serverId,w.fingerprint);
      if (result.disbanded) finished.push(result);
    }
    return finished;
  }
  async checkGroupDisbands() {
    const removed: Array<{serverId:string; fingerprint:string}> = [];
    for (const entry of [...this.saved.servers]) {
      if (this.busy || this.closing || this.process?.pid || this.controlledProcess) break;
      const fp = entry.group?.fingerprint;
      const peer = this.saved.peers.find(p => p.fingerprint === fp);
      if (!fp || !peer || entry.installPending) continue;
      const ledger = new OwnershipLedger(entry.ledgerFile,this.identity.fingerprint);
      const held = await ledger.statusOrNull().catch(() => null);
      if (held?.state !== 'transferred' || held.owner !== fp) continue;
      // A refusal, timeout, or removal from the member list never authorizes deletion.
      const receipt = await relayDisbandNotice(this.identity,peer).catch(() => null);
      if (!receipt || this.closing || this.busy || !this.opened) continue;
      await this.operation('removeDisbandedCopy',async () => {
        this.assertStopped();
        const now = await ledger.status();
        if (now.state !== 'transferred' || now.owner !== fp || now.generation !== held.generation || entry.installPending || entry.group?.fingerprint !== fp || !this.saved.servers.includes(entry)) return;
        const original = this.saved;
        const servers = original.servers.filter(s => s !== entry);
        this.saved = {...original, servers, activeServerId:original.activeServerId === entry.id ? servers[0]?.id ?? null : original.activeServerId, pendingGroups:original.pendingGroups.filter(g => g.fingerprint !== fp)};
        try { await this.persist(); } catch (e) { this.saved=original; throw e; }
        this.closedGroups.delete(fp);
        this.disbands.notices.push({id:randomUUID(),text:`${receipt.owner} disbanded ${receipt.name}. Your copy of ${entry.name} was removed.`});
        await this.saveDisbands();
        await this.removeServerFiles(entry);
        await this.purgeGroupAddress(fp).catch(() => undefined);
        await this.options.onMemberCopyRemoved?.(entry.id);
        removed.push({serverId:entry.id,fingerprint:fp});
        await relayDisbandNotice(this.identity,peer,true).catch(() => undefined);
      });
    }
    return removed;
  }

  async checkGroupDisband(id: string, fingerprint: string) {
    // A stopped group world normally rests on the group's own always-on PC; disbandGroup takes it back first, so this
    // pre-check accepts exactly that state (and nothing else that isn't safely held here).
    this.assertStopped();
    const selected = this.selectedServer(id);
    const custody = await new OwnershipLedger(selected.ledgerFile, this.identity.fingerprint).status();
    const restingOnThisGroup = selected.group?.fingerprint === fingerprint && custody.state === 'transferred' && custody.owner === fingerprint;
    const server = restingOnThisGroup ? selected : await this.editableServer(id);
    if (server.group?.fingerprint !== fingerprint) throw new Error('The selected server’s group changed. Refresh before continuing.');
    if (this.saved.servers.some(other => other !== server && other.group?.fingerprint === fingerprint)) throw new Error('Another local server uses this group. Disbanding is blocked to protect its hosting role.');
    const peer = this.requireRelay();
    let status;
    try { status = await relayDisbandStatus(this.identity, peer); }
    catch (error) { throw new Error('Group-wide disband is unavailable: only the group owner can do this, and the relay must be online and support verified revocation. No local detach was performed.', { cause: error }); }
    if (this.selectedServer(id) !== server || server.group?.fingerprint !== fingerprint) throw new Error('The selected server changed.');
    return status;
  }

  async disbandGroup(id: string, fingerprint: string) {
    return this.operation('disbandGroup', async (token) => {
      // A stopped group world normally rests on the group's always-on PC. The owner takes it back first (refused, with
      // the reason, while someone else hosts it), so after the group closes the world is safely on this PC.
      const target = this.selectedServer(id);
      if (target.group?.fingerprint === fingerprint) {
        this.assertStopped();
        const custody = await new OwnershipLedger(target.ledgerFile, this.identity.fingerprint).status();
        if (custody.state === 'transferred' && custody.owner === fingerprint) {
          const check = await this.checkGroupDisband(id, fingerprint);
          const remote = !check.disbanded ? await relayStatus(this.identity,this.requireRelay()) : null;
          if (remote?.state === 'transferred' && remote.owner !== this.identity.fingerprint) {
            const waitingFor = remote.ownerName || 'Another member';
            if (remote.hosting || remote.pendingStart) throw new Error(`${waitingFor} is hosting right now. Ask them to stop, then disband.`);
            if (remote.pendingTarget) throw new Error('Wait for the hand-off to finish first.');
            this.disbands.waiting = [...this.disbands.waiting.filter(w => w.fingerprint !== fingerprint),{serverId:id,fingerprint,text:`Waiting for ${waitingFor}’s PC to send the newest version`}];
            await this.saveDisbands();
            return {disbanded:false, waitingFor, serverId:id,fingerprint};
          }
          this.setBusy('disbandGroup: taking the world back');
          await this.claimBoundServer(this.requireRelay(), token);
          this.setBusy('disbandGroup');
        }
      }
      const status = await this.checkGroupDisband(id, fingerprint);
      const server = this.selectedServer(id), previous = server.group;
      // The group's address goes from playit.gg with the group. Its key is fetched while the group still exists (once
      // it is closed nobody can get it); nothing is removed unless the group really closes.
      let groupAddress: { record: SharedAddressRecord; key: string } | null = null, addressUnknown = false;
      if (!status.disbanded) {
        try { groupAddress = await this.groupAddressToRemove(fingerprint); }
        catch (error) { addressUnknown = true; this.log('The group’s playit.gg address could not be looked up before closing the group: ' + String((error as Error)?.message ?? error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 200)); }
        try { await relayDisbandGroup(this.identity, this.requireRelay()); }
        catch (error) { throw new Error('Disband was not verified. The group may already be revoked; check its status before retrying. The local association and all world files are retained.', { cause: error }); }
      }
      await this.editableServer(id);
      if (server.group !== previous) throw new Error('The selected group changed after revocation. Refresh before continuing.');
      const previousPending = this.saved.pendingGroups;
      server.group = null;
      this.saved.pendingGroups = previousPending.filter(group => group.fingerprint !== fingerprint);
      try { await this.persist(); }
      catch (error) { server.group = previous; this.saved.pendingGroups = previousPending; throw new Error('The group is revoked, but its local association could not be saved. Retry to verify revocation and finish local cleanup.', { cause: error }); }
      if (this.disbands.waiting.some(w => w.fingerprint === fingerprint)) {
        this.disbands.waiting = this.disbands.waiting.filter(w => w.fingerprint !== fingerprint);
        await this.saveDisbands();
      }
      // The disband is verified and saved: local cleanup failing never turns it into an error (that would also skip
      // withdrawing the group's invitations). A leftover credential is never used and is deleted at the next start.
      await this.purgeGroupAddress(fingerprint).catch((error) => this.log('The group is disbanded, but its saved playit credential could not be deleted yet: ' + String((error as Error)?.message ?? error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 300)));
      await this.closeGameGateway();
      const playit = { groupAddress: groupAddress ? await this.removeGroupAddressFromPlayit(groupAddress).catch(() => 'unknown' as const) : addressUnknown ? 'unknown' as const : 'none' as const };
      // Only a group that had an address reports what happened to it.
      return { disbanded: true, serverId: id, fingerprint, ...(playit.groupAddress === 'none' ? {} : { playit }) };
    });
  }

  /**
   * Create an invitation for the group the user APPROVED — a pinned relay fingerprint captured before any
   * awaited directory lookup — instead of whatever happens to be selected when the lookup completes. Refuses
   * stale context: the group must still be one of this PC's groups and, when a server was part of the approval,
   * that server must still carry this exact group.
   */
  async createInviteForGroup(groupFingerprint: string, fingerprint: string, serverId: string | null = null) {
    if (typeof groupFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(groupFingerprint)) throw new Error('Invalid hosting group');
    if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error('Invalid peer fingerprint');
    if (serverId !== null && !isServerId(serverId)) throw new Error('Invalid server id');
    return this.operation('createInviteForGroup', async () => {
      const peer = this.saved.peers.find((entry) => entry.fingerprint === groupFingerprint);
      if (!peer) throw new Error('The hosting group changed. Refresh before inviting again.');
      const stillRecorded = this.saved.servers.some((entry) => entry.group?.fingerprint === groupFingerprint) ||
        this.saved.pendingGroups.some((entry) => entry.fingerprint === groupFingerprint);
      if (!stillRecorded) throw new Error('The hosting group changed. Refresh before inviting again.');
      if (serverId !== null && !this.saved.servers.some((entry) => entry.id === serverId && entry.group?.fingerprint === groupFingerprint)) {
        throw new Error('The selected server’s hosting group changed. Refresh before inviting again.');
      }
      return relayInviteFor(this.identity, peer, fingerprint);
    });
  }

  async removeFriend(fingerprint: string) {
    return this.operation('removeFriend', () => relayRemoveFriend(this.identity, this.requireRelay(), fingerprint));
  }

  async listFriends() {
    // Only the relay can report custody for its lineage; a local world may be unrelated.
    try { return await relayFriends(this.identity, this.requireRelay()); }
    catch (error) {
      // The group's own always-on PC refused this PC (not offline): the owner closed the group or removed this PC.
      if (deniedByRelay(error)) {
        const closed = this.selectedGroup()?.relay.fingerprint;
        if (closed) await this.noteConfirmedClosed(closed, true);
        throw new Error('The group’s always-on PC no longer admits this PC: the group was closed or this PC was removed.', { cause: error });
      }
      throw error;
    }
  }

  // ---------------------------------------------------------------- settings and peers

  async saveSettings(settings: Settings): Promise<void> {
    await this.operation('saveSettings', async () => {
      this.saved.settings = validateSettings(settings);
      await this.persist();
      if (settings.persistentAddress) this.log('Persistent-address preference saved. Gateway is unconnected; no routing or public availability is established.');
    });
  }

  async addPeer(input: SavedPeer): Promise<void> {
    const peer = validatePeer(input);
    if (peer.fingerprint === this.identity.fingerprint) throw new Error('Cannot trust your own identity as a peer');
    await this.operation('addPeer', async () => {
      await this.closeGameGateway();
      this.saved.peers = this.saved.peers.filter((existing) => existing.fingerprint !== peer.fingerprint);
      this.saved.peers.push(peer);
      await this.persist();
      if (this.listener) {
        // Restart so the listener's pin set includes the new peer.
        const port = this.listener.port;
        await this.listener.close();
        this.listener = undefined;
        await this.listen(port);
      }
      this.log('Saved trusted peer ' + peer.name + '. Fingerprint trust does not establish connectivity.');
    });
  }

  /**
   * A world this PC has handed on (parked on an always-on PC, or hosted by another PC) lives there until it is taken
   * back. Pointing it at another group, or at none, would strand it: the new group has no copy and its real holder is
   * no longer asked. Only the holder's own group (or the current one) may be chosen; that also repairs a world that
   * was pointed elsewhere before this check existed.
   */
  private async assertRebindKeepsWorld(server: SavedServer, next: string | null): Promise<void> {
    if ((server.group?.fingerprint ?? null) === next) return;
    const custody = await new OwnershipLedger(server.ledgerFile, this.identity.fingerprint).statusOrNull().catch(() => undefined);
    if (!custody || custody.state !== 'transferred' || custody.owner === this.identity.fingerprint || custody.owner === next) return;
    const holder = this.saved.peers.find((peer) => peer.fingerprint === custody.owner);
    const where = holder ? `the always-on PC of another hosting group (${holder.name} · ${holder.host}:${holder.port})` : `another PC (${this.nameOf(custody.owner)})`;
    throw new Error(`${server.name} is stored on ${where}, so it stays with that group. ${holder ? 'Seed Hosting moves it back to that group by itself when it opens while that PC is on' : 'Take the world back first'}; nothing was changed.`);
  }

  /**
   * A world attached to one group while ANOTHER group's always-on PC stores it can't be started or shared from the
   * group it is in (builds before 0.8.0 let a parked world be moved to a new group). When the PC this world was
   * handed to is a saved relay that confirms, over its pinned connection, that it holds this exact revision (or a
   * later one), the world goes back to that group. Nothing else changes: no files move, the Stop setting is kept.
   * Returns the group the world was re-attached to, or null when there was nothing (safe) to repair.
   */
  private async repairBindingInside(server: SavedServer): Promise<SavedPeer | null> {
    const bound = server.group;
    if (!bound) return null;
    const custody = await new OwnershipLedger(server.ledgerFile, this.identity.fingerprint).statusOrNull().catch(() => undefined);
    if (!custody || custody.state !== 'transferred' || custody.owner === this.identity.fingerprint || custody.owner === bound.fingerprint) return null;
    const holder = this.saved.peers.find((peer) => peer.fingerprint === custody.owner);
    // Another world of this PC already uses that group: which world belongs there is the user's call.
    if (!holder || this.saved.servers.some((other) => other !== server && other.group?.fingerprint === holder.fingerprint)) return null;
    let status: RelayStatus | null;
    try { status = await relayStatus(this.identity, holder); }
    catch { return null; } // offline, or not a relay at all (a PC handed the world directly): leave it as it is
    if (!status || status.generation < custody.generation || (status.generation === custody.generation && status.snapshotId !== custody.snapshotId)) return null;
    if (server.group !== bound || !this.saved.servers.includes(server)) return null; // changed while asking
    server.group = { fingerprint: holder.fingerprint, parkOnStop: bound.parkOnStop };
    const previousPending = this.saved.pendingGroups;
    this.saved.pendingGroups = previousPending.filter((group) => group.fingerprint !== holder.fingerprint);
    try { await this.persist(); }
    catch (error) { server.group = bound; this.saved.pendingGroups = previousPending; throw error; }
    this.log(`${server.name} was attached to a hosting group that doesn’t have it. It is back in the group whose always-on PC stores it (${holder.name} · ${holder.host}:${holder.port}). Nothing was copied or deleted.`, server.id);
    return holder;
  }

  /** Relays that store a world of this PC right now (its ledger handed the world to them). Their always-on helpers
   *  must run even when no world is attached to that group any more, or the world could never be reached. */
  async custodyHolders(): Promise<string[]> {
    const holders = new Set<string>();
    for (const server of this.saved.servers) {
      const custody = await new OwnershipLedger(server.ledgerFile, this.identity.fingerprint).statusOrNull().catch(() => undefined);
      if (custody?.state === 'transferred' && custody.owner !== this.identity.fingerprint) holders.add(custody.owner);
    }
    return [...holders];
  }

  /** Re-attach every stranded world (see repairBindingInside). Best effort: a world that can't be confirmed stays as it is. */
  async repairGroupBindings(): Promise<{ serverId: string; name: string; fingerprint: string }[]> {
    if (!this.saved.servers.some((server) => server.group)) return [];
    try { this.assertStopped(); } catch { return []; } // a running world is held here: nothing is stranded
    return this.operation('repairGroupBindings', async () => {
      const repaired: { serverId: string; name: string; fingerprint: string }[] = [];
      for (const server of [...this.saved.servers]) {
        const holder = await this.repairBindingInside(server).catch(() => null);
        if (holder) repaired.push({ serverId: server.id, name: server.name, fingerprint: holder.fingerprint });
      }
      return repaired;
    });
  }

  /** Plain words for "this PC doesn't hold the world right now": where it is, and what to do about it. */
  private notHeldHere(server: SavedServer, custody: { state: string; owner: string }): string {
    if (custody.state === 'transferred' && custody.owner !== this.identity.fingerprint) {
      if (custody.owner === server.group?.fingerprint) return `${server.name} is resting on its group’s always-on PC, not on this PC. Press Start server to take it back first. Nothing was changed.`;
      const holder = this.saved.peers.find((peer) => peer.fingerprint === custody.owner);
      if (holder) return `${server.name} isn’t on this PC: it is stored on another PC (${holder.name} · ${holder.host}:${holder.port}), not in the group it is in now. Make sure that PC is on and Seed Hosting is open there, then press Start server again. If it still refuses, quit and reopen Seed Hosting here while that PC is on: it moves the world back to that group by itself. Nothing was changed.`;
      return `${server.name} isn’t on this PC: another PC${this.nameOf(custody.owner) ? ` (${this.nameOf(custody.owner)})` : ''} has it. Ask that PC to hand it back first. Nothing was changed.`;
    }
    if (custody.state === 'offered') return `A hand-off of ${server.name} is still waiting for an answer, so this PC keeps it locked. Retry or withdraw that hand-off first. Nothing was changed.`;
    if (custody.state === 'hosting') return `${server.name}’s last session on this PC didn’t finish cleanly, so it stays locked. Make sure no Java process is still running, then use Confirm stopped & recover on the server page. Nothing was changed.`;
    return `Seed Hosting can’t confirm how ${server.name}’s last session or hand-off ended, so this PC keeps it locked. Make sure no Java process is still running, then use Confirm stopped & recover on the server page. Nothing was changed.`;
  }

  /** Choose (or clear) the always-on group of the SELECTED world. With no world yet, the choice is the PC's single
   *  pending group, which continues onto the first world added later. It must already be a trusted peer. */
  async saveRelay(input: RelayConfig | null): Promise<void> {
    const relay = validateRelayConfig(input);
    if (relay && !this.saved.peers.some((peer) => peer.fingerprint === relay.fingerprint)) {
      throw new Error('The relay must be a trusted peer first: add its fingerprint and endpoint under Peers.');
    }
    if (relay?.fingerprint === this.identity.fingerprint) throw new Error('This PC cannot be its own relay');
    await this.operation('saveRelay', async () => {
      const selected = this.activeServer();
      if (selected) await this.assertRebindKeepsWorld(selected, relay?.fingerprint ?? null);
      await this.closeGameGateway();
      const active = this.activeServer();
      const previous = active ? active.group : this.saved.pendingGroups;
      const previousPending = this.saved.pendingGroups;
      if (active) {
        active.group = relay ? { ...relay } : null;
        if (relay) this.saved.pendingGroups = previousPending.filter(group => group.fingerprint !== relay.fingerprint);
      } else this.saved.pendingGroups = relay ? [{ fingerprint: relay.fingerprint, parkOnStop: relay.parkOnStop,
        relayName: this.saved.peers.find((peer) => peer.fingerprint === relay.fingerprint)?.name ?? 'Relay', since: Date.now(), adoptable: true }] : [];
      try { await this.persist(); }
      catch (error) {
        if (active) active.group = previous as RelayConfig | null;
        this.saved.pendingGroups = previousPending;
        throw error;
      }
      if (relay) this.log(`Relay set to ${this.relayPeer()?.name ?? 'the relay'}${active ? ` for ${active.name}` : ''}${relay.parkOnStop ? '; the server is parked there after each clean stop' : ''}.`);
      else this.log(active ? `Relay cleared for ${active.name}.` : 'Relay cleared.');
      // Choosing a group in Settings is also 'this world is shared now': drop unattended launch automation.
      if (active && relay) await this.clearGroupLaunchAutomation(active.id);
    });
  }

  private async listen(port = 0): Promise<void> {
    this.listener = await listenPeer(this.identity, this.saved.peers.map((peer) => peer.fingerprint),
      (socket, source) => { void this.handleIncoming(socket, source); }, { host: '127.0.0.1', port });
  }

  async startPeerListener(): Promise<void> {
    await this.operation('startPeerListener', async () => {
      if (this.listener) throw new Error('Peer listener already active');
      await this.listen();
      this.log('Peer listener is loopback-only for local testing. No public or LAN connectivity is claimed.');
    });
  }

  // ---------------------------------------------------------------- replication and handoff

  async sendSnapshot(fingerprint: string): Promise<unknown> {
    this.assertStopped();
    return this.operation('sendSnapshot', async () => {
      const peer = this.saved.peers.find((entry) => entry.fingerprint === fingerprint), server = this.activeServer();
      if (!peer || !server) throw new Error('Missing peer or imported server');
      if (this.isRelay(peer)) throw new Error('The relay stores the server only through Park; a plain snapshot send is not accepted.');
      const ownership = await this.ledger().status();
      if (ownership.owner !== this.identity.fingerprint || ownership.state !== 'owned') throw new Error(this.notHeldHere(server, ownership));
      const result = await sendSnapshotToPeer(this.identity, peer, server.storeDir, server.snapshotId);
      this.log(`Peer confirmed verified snapshot ${server.snapshotId}; ${result.filesSent} files / ${result.bytesSent} bytes transferred directly. Hosting ownership unchanged.`);
      return result;
    });
  }

  /**
   * Hand hosting to a trusted peer. The first attempt captures a final snapshot and durably fences this device with an
   * offer. If the attempt fails for any reason other than an explicit decline, the same offer can be retried: the
   * recipient re-acknowledges an offer it already committed instead of applying it twice.
   * Handing off to the configured relay is the same as parking on it.
   */
  async handoff(fingerprint: string): Promise<void> {
    this.assertStopped();
    await this.operation('handoff', async () => {
      const peer = this.saved.peers.find((entry) => entry.fingerprint === fingerprint);
      if (!peer) throw new Error('Missing peer or imported server');
      await this.transferOwnership(peer);
    });
  }

  /** Park the stopped server on the always-on relay, so any trusted PC can claim it later, even while this one is off. */
  async parkAtRelay(): Promise<void> {
    this.assertStopped();
    await this.operation('parkAtRelay', () => this.park());
  }

  /** Same-PC helper callback: resolve only the durable enrolled world, never an arbitrary path. */
  async publishStoppedInitialGroup(fingerprint: string, owner = this.identity.fingerprint): Promise<void> {
    if (!this.opened) throw new Error('The bound group owner application is offline or closed');
    if (!fingerprintOK(fingerprint) || owner !== this.identity.fingerprint) throw new Error('Initial publication owner mismatch');
    this.assertStopped();
    await this.operation('publishStoppedInitialGroup', async () => {
      const bindings = this.saved.servers.filter(server => server.group?.fingerprint === fingerprint);
      if (bindings.length !== 1) throw new Error('Initial publication requires one enrolled managed world');
      const previous = this.saved.activeServerId;
      this.saved.activeServerId = bindings[0]!.id;
      try {
        const peer = this.requireRelay();
        const members = await relayFriends(this.identity, peer);
        if (members.owner !== owner) throw new Error('Initial publication requires the enrolled group owner');
        if (await this.reachRelay(peer, 'Initial publication is unavailable.')) return;
        await this.park();
      } finally { this.saved.activeServerId = previous; await this.persist(); }
    });
  }

  /**
   * Best-effort join-address telemetry for the ACTIVE host session: the verified public address (or null to
   * clear). Never fails hosting — a missing session is a quiet no-op and any transport failure is logged.
   */
  async publishHostEndpoint(endpoint: { address: string; verifiedAt: number } | null): Promise<void> {
    this.lastPublishedEndpoint = endpoint ? { ...endpoint } : null;
    const session = this.groupHostSession;
    if (!session) return;
    try {
      if (endpoint !== null && !validHostEndpoint(endpoint)) throw new Error('Invalid join address');
      await session.sendEndpoint(endpoint);
    } catch (error) {
      this.log('Join address telemetry could not be published: ' + String((error as Error)?.message ?? error).slice(0, 300));
    }
  }

  private clearHostConsoleState(): void {
    clearTimeout(this.hostConsoleFlushTimer);
    this.hostConsoleFlushTimer = undefined;
    this.hostConsoleQueue = [];
    this.hostConsoleReady = false;
    this.hostConsoleWantedUntil = 0;
  }

  private closeGroupHostSession(): void {
    clearTimeout(this.hostSessionReconnectTimer);
    this.hostSessionReconnectTimer = undefined;
    this.hostSessionReconnectAttempt = 0;
    this.hostSessionRevision = undefined;
    this.lastPublishedEndpoint = null;
    this.hostConsoleServerId = undefined;
    this.hostConsoleMembersCache = undefined;
    this.clearHostConsoleState();
    this.groupHostSession?.close();
    this.groupHostSession = undefined;
  }

  private async openGroupHostSession(revision: { generation: number; snapshotId: string; lineage: string; reservation: string }, serverId: string, relayFingerprint: string): Promise<void> {
    clearTimeout(this.hostSessionReconnectTimer);
    this.hostSessionReconnectTimer = undefined;
    this.hostSessionRevision = { ...revision, serverId, relayFingerprint };
    this.hostConsoleServerId = serverId;
    this.clearHostConsoleState();
    const peer = this.saved.peers.find((entry) => entry.fingerprint === relayFingerprint);
    if (!peer) throw new Error('Group relay peer is missing');
    const session = await openRelayHostSession(this.identity, peer, revision, {
      onStatsWanted: () => this.hostStatsWanted(),
      onConsoleWanted: () => this.hostConsoleWanted(session),
      onConsoleCommand: (req) => this.handleRemoteConsoleCommand(session, req),
      onClose: () => {
        if (this.groupHostSession === session) {
          this.groupHostSession = undefined;
          this.clearHostConsoleState();
          this.scheduleHostSessionReconnect();
        }
      },
    });
    if (!this.opened || this.process?.state !== 'running' || this.hostSessionRevision?.reservation !== revision.reservation) {
      session.close();
      return;
    }
    this.groupHostSession = session;
    this.hostSessionReconnectAttempt = 0;
    if (this.lastPublishedEndpoint) {
      void session.sendEndpoint(this.lastPublishedEndpoint).catch(() => {});
    }
  }

  private scheduleHostSessionReconnect(): void {
    if (!this.opened || this.hostSessionReconnectTimer) return;
    const rev = this.hostSessionRevision;
    if (!rev || this.process?.state !== 'running' || this.activeServer()?.id !== rev.serverId) return;
    const base = Number.isSafeInteger(this.options.groupHostReconnectMs) && (this.options.groupHostReconnectMs as number) >= 20 ? this.options.groupHostReconnectMs as number : 500;
    const delayMs = Math.min(10000, base * Math.min(16, 2 ** this.hostSessionReconnectAttempt));
    this.hostSessionReconnectAttempt = Math.min(10, this.hostSessionReconnectAttempt + 1);
    this.hostSessionReconnectTimer = setTimeout(() => {
      this.hostSessionReconnectTimer = undefined;
      const current = this.hostSessionRevision;
      if (!this.opened || !current || this.process?.state !== 'running' || this.activeServer()?.id !== current.serverId || this.groupHostSession) return;
      void this.openGroupHostSession({
        generation: current.generation, snapshotId: current.snapshotId, lineage: current.lineage, reservation: current.reservation,
      }, current.serverId, current.relayFingerprint).catch(() => {
        this.scheduleHostSessionReconnect();
      });
    }, delayMs);
    this.hostSessionReconnectTimer.unref?.();
  }

  /** A group member opened Console: announce console support and flush recent bounded backlog without blocking Minecraft. */
  private hostConsoleWanted(session: RelayHostSession): void {
    if (this.groupHostSession !== session || !this.opened) return;
    this.hostConsoleWantedUntil = Date.now() + HOST_CONSOLE_DEMAND_MS;
    if (this.hostConsoleReady) return;
    this.hostConsoleReady = true;
    const serverId = this.hostConsoleServerId;
    const backlog = serverId ? this.serverLogs(serverId).slice(-HOST_CONSOLE_RING_MAX) : [];
    void session.sendConsoleReady()
      .then(() => (backlog.length && this.groupHostSession === session ? session.sendConsoleLines(backlog, true) : undefined))
      .catch(() => {});
  }

  private queueHostConsoleLine(serverId: string, line: string): void {
    const session = this.groupHostSession;
    if (!session || !this.hostConsoleReady || this.hostConsoleServerId !== serverId || Date.now() > this.hostConsoleWantedUntil) return;
    this.hostConsoleQueue.push(line);
    if (this.hostConsoleQueue.length > HOST_CONSOLE_RING_MAX) {
      this.hostConsoleQueue.splice(0, this.hostConsoleQueue.length - HOST_CONSOLE_RING_MAX);
    }
    if (this.hostConsoleFlushTimer) return;
    this.hostConsoleFlushTimer = setTimeout(() => {
      this.hostConsoleFlushTimer = undefined;
      const active = this.groupHostSession;
      if (!active || active !== session || !this.hostConsoleQueue.length) { this.hostConsoleQueue = []; return; }
      const batch = this.hostConsoleQueue.splice(0, this.hostConsoleQueue.length);
      void active.sendConsoleLines(batch, false).catch(() => {});
    }, 40);
    this.hostConsoleFlushTimer.unref?.();
  }

  /** Host-side independent membership verification: never trust the sender identity from a single frame alone. */
  private async verifyGroupConsoleSender(relayFingerprint: string, senderFingerprint: string): Promise<string | null> {
    if (!fingerprintOK(senderFingerprint)) return null;
    const peer = this.saved.peers.find((entry) => entry.fingerprint === relayFingerprint);
    if (!peer) return null;
    const now = Date.now();
    const cached = this.hostConsoleMembersCache;
    if (cached && cached.fingerprint === relayFingerprint && now - cached.fetchedAt < 15000 && cached.members.has(senderFingerprint)) {
      return cached.members.get(senderFingerprint)!;
    }
    try {
      const info = await relayFriends(this.identity, peer);
      const members = new Map<string, string>();
      for (const m of info.members) members.set(m.fingerprint, m.name);
      this.hostConsoleMembersCache = { fingerprint: relayFingerprint, fetchedAt: Date.now(), members };
      return members.get(senderFingerprint) ?? null;
    } catch {
      return null;
    }
  }

  /** Validate, authorize, rate-limit, attribute and execute a forwarded group member command on this hosting PC. */
  private async evaluateRemoteConsoleCommand(sender: string, command: string): Promise<{ ok: boolean; error?: string; attributed?: string }> {
    const rev = this.hostSessionRevision;
    const server = this.activeServer();
    if (!rev || !server || server.id !== rev.serverId || server.group?.fingerprint !== rev.relayFingerprint || this.process?.state !== 'running') {
      return { ok: false, error: 'This PC is not hosting that world right now.' };
    }
    let cleanCommand: string;
    try { cleanCommand = validateConsoleCommand(command); }
    catch (error) { return { ok: false, error: (error as Error).message }; }
    const memberName = await this.verifyGroupConsoleSender(rev.relayFingerprint, sender);
    if (!memberName) {
      return { ok: false, error: 'Only current group members can send console commands.' };
    }
    const rl = this.options.groupConsoleRateLimit;
    const max = rl && Number.isSafeInteger(rl.max) && rl.max >= 1 ? rl.max : 5;
    const windowMs = rl && Number.isSafeInteger(rl.windowMs) && rl.windowMs >= 100 ? rl.windowMs : 5000;
    const now = Date.now();
    const recent = (this.hostConsoleCommandTimes.get(sender) ?? []).filter((at) => now - at < windowMs);
    if (recent.length >= max) {
      return { ok: false, error: 'Too many commands at once — wait a few seconds and try again.' };
    }
    recent.push(now);
    this.hostConsoleCommandTimes.set(sender, recent);
    if (this.hostConsoleCommandTimes.size > 256) this.hostConsoleCommandTimes.clear();
    const tag = friendName(memberName, 40).replace(/^@+/, '').replace(/\s+/g, '_') || 'member';
    const attributed = `@${tag}: ${cleanCommand}`;
    // Log first so both host and every group viewer see who sent the command right before Minecraft's response.
    this.log(attributed, server.id);
    try {
      this.process.sendCommand(cleanCommand);
    } catch (error) {
      return { ok: false, error: (error as Error).message || 'Could not send command to Minecraft.' };
    }
    return { ok: true, attributed };
  }

  private async handleRemoteConsoleCommand(session: RelayHostSession, req: RelayConsoleCommandRequest): Promise<void> {
    if (this.groupHostSession !== session) return;
    const verdict = await this.evaluateRemoteConsoleCommand(req.sender, req.command);
    if (this.groupHostSession === session) {
      await session.sendConsoleCommandResult({ id: req.id, ...verdict }).catch(() => {});
    }
  }

  /** Test-only seam to exercise host-side membership enforcement directly against forged sender fingerprints. */
  async handleRemoteConsoleCommandForTest(sender: string, _senderName: string, command: string): Promise<{ ok: boolean; error?: string; attributed?: string }> {
    return this.evaluateRemoteConsoleCommand(sender, command);
  }

  /** Sampling cadence actually in use (diagnostics and tests). */
  hostStatsTiming(): { intervalMs: number; demandMs: number } {
    const timing = this.options.hostStatsTiming ?? {};
    const ok = (value: unknown, fallback: number) => Number.isSafeInteger(value) && (value as number) >= 100 && (value as number) <= 600000 ? value as number : fallback;
    return { intervalMs: ok(timing.intervalMs, HOST_STATS_INTERVAL_MS), demandMs: ok(timing.demandMs, HOST_STATS_DEMAND_MS) };
  }

  /** How many live stats samples this PC has published as a host (diagnostics and tests). */
  hostStatsPublished(): number { return this.hostStatsCount; }

  /** A group member is viewing this host's stats: sample now and every interval until the demand window lapses. */
  private hostStatsWanted(): void {
    const { intervalMs, demandMs } = this.hostStatsTiming();
    this.hostStatsWantedUntil = Date.now() + demandMs;
    if (this.hostStatsRunning) return;
    this.hostStatsRunning = true;
    const tick = async () => {
      this.hostStatsTimer = undefined;
      const session = this.groupHostSession;
      if (!session || !this.opened || Date.now() > this.hostStatsWantedUntil) { this.hostStatsRunning = false; return; }
      try {
        await session.sendStats(await this.sampleHostStats());
        this.hostStatsCount++;
        this.hostStatsFailureLogged = false;
      } catch (error) {
        if (!this.hostStatsFailureLogged) this.log('Live host stats could not be shared with the group: ' + String((error as Error)?.message ?? error).slice(0, 200));
        this.hostStatsFailureLogged = true;
      }
      if (this.groupHostSession !== session || !this.opened || Date.now() > this.hostStatsWantedUntil) { this.hostStatsRunning = false; return; }
      this.hostStatsTimer = setTimeout(() => { void tick(); }, intervalMs);
      this.hostStatsTimer.unref?.();
    };
    void tick();
  }

  /** Numbers only: the same live reading this PC's own Performance tab shows. */
  private async sampleHostStats(): Promise<LiveStats> {
    return (await this.sampleLive()).stats;
  }

  private machineCpu(): MachineCpu { return this.machineCpuReader ??= new MachineCpu(this.options.hostMachine?.cpus); }
  private machineCores(): number | null {
    const cores = this.options.hostMachine?.cores;
    return typeof cores === 'number' && Number.isSafeInteger(cores) && cores > 0 ? cores : logicalCores();
  }
  private launchHeapOf(process: ServerProcess | undefined): number | null {
    return process && this.launchHeap?.process === process ? this.launchHeap.maxMiB : null;
  }

  /**
   * One live reading of the server running on this PC: whole-PC CPU and memory, the server process tree's CPU share
   * and memory (with its -Xmx), players and TPS/MSPT from the server itself, and uptime from the server's start.
   * Group viewers receive exactly this record. A first reading waits briefly so CPU is a measurement, not "unknown".
   */
  private async sampleLive(): Promise<{ stats: LiveStats; pid: number | null; processCount: number | null; sampledAt: number; error: string | null }> {
    const hosted = this.process;
    const pid = hosted?.state === 'running' ? hosted.pid : undefined;
    const server = this.activeServer();
    this.quietTickProbe();
    const cpu = this.machineCpu();
    if (!cpu.primed()) cpu.sample();
    let performance = pid !== undefined ? await this.metrics.sample(pid) : null;
    if (performance && performance.cpuPercent === null && !performance.error && pid !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      if (this.process === hosted && hosted?.state === 'running') performance = await this.metrics.sample(pid);
    } else if (!cpu.primed() || performance === null) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    let playersOnline: number | null = null, playersMax: number | null = null;
    if (pid !== undefined && server) {
      try {
        const players = await this.samplePlayers(server.id, await readServerPort(server.serverDir), pid);
        // Same rule as the dashboard: "0 online, no limit" means the process is not answering status, not an empty server.
        if (!players.error && !(players.online === 0 && players.max === null)) { playersOnline = players.online; playersMax = players.max; }
      } catch { /* unknown player count stays null */ }
    }
    const running = pid !== undefined && this.process === hosted;
    const tick = this.tickHealth.snapshot(running);
    const memory = this.options.hostMachine?.memory?.() ?? machineMemory();
    const stats = liveStatsRecord({ cpuPercent: cpu.sample(), memoryUsedMiB: memory.memoryUsedMiB, memoryTotalMiB: memory.memoryTotalMiB,
      serverMemoryMiB: running ? performance?.memoryMiB ?? null : null, playersOnline, playersMax, uptimeSeconds: running ? performance?.uptimeSeconds ?? null : null,
      serverCpuPercent: running ? serverCpuShare(performance?.cpuPercent ?? null, this.machineCores()) : null, serverMemoryMaxMiB: running ? this.launchHeapOf(hosted) : null,
      tps: running ? tick.tps1m : null, mspt: running ? tick.mspt : null });
    return { stats, pid: running ? pid! : null, processCount: running ? performance?.processCount ?? null : null, sampledAt: Date.now(),
      error: !running ? 'Server is not running' : performance?.error ?? null };
  }

  /** The Performance tab's live reading for the server on this PC (about once a second while the tab is open). */
  async getServerPerformance(id: string) {
    this.selectedServer(id);
    const live = await this.sampleLive();
    this.selectedServer(id);
    return { serverId: id, state: this.process?.state ?? 'offline', ...live, cores: this.machineCores(), tickHealth: this.tickHealth.snapshot(live.pid !== null) };
  }

  /** How many quiet TPS questions this PC has sent to its server (diagnostics and tests). */
  tickProbesSent(): number { return this.tickProbe.sent; }

  private trackTickProbe(process: ServerProcess): void {
    if (this.tickProbe.process === process) return;
    this.tickProbe = { process, commands: [], ready: false, sentAt: 0, hideUntil: 0, sent: this.tickProbe.sent };
    const server = this.activeServer();
    const probe = this.tickProbe;
    void (async () => {
      const index = server ? await readModIndex(server.serverDir).catch(() => null) : null;
      const loader = server && index ? (await modTarget(server.serverDir, index).catch(() => null))?.loader : undefined;
      probe.commands = isPluginLoader(loader) ? [TICK_PROBE_COMMANDS.plugins] : loader === 'forge' ? [TICK_PROBE_COMMANDS.vanilla, TICK_PROBE_COMMANDS.forge]
        : loader === 'neoforge' ? [TICK_PROBE_COMMANDS.vanilla, TICK_PROBE_COMMANDS.neoforge] : [TICK_PROBE_COMMANDS.vanilla];
      probe.ready = true;
      if (this.tickProbe === probe) this.quietTickProbe();
    })();
  }

  /** Ask the running server for its tick speed at most every TICK_PROBE_INTERVAL_MS, only while someone is watching. */
  private quietTickProbe(): void {
    const process = this.process;
    if (process?.state !== 'running' || process.pid === undefined) return;
    this.trackTickProbe(process);
    const probe = this.tickProbe, now = Date.now();
    if (!probe.ready || !probe.commands.length || now - probe.sentAt < TICK_PROBE_INTERVAL_MS) return;
    probe.sentAt = now; probe.hideUntil = now + 3000; probe.sent++;
    try { process.sendCommand(probe.commands[0]!); } catch { /* the next reading tries again */ }
  }

  /**
   * True for a reply to one of those questions (kept out of the Console). A server too old for the command answers
   * "unknown command": the next command in the list is tried, and with none left the server is not asked again.
   */
  private hideTickProbeReply(process: ServerProcess, line: string): boolean {
    const probe = this.tickProbe;
    if (probe.process !== process || Date.now() > probe.hideUntil || !isTickProbeLine(line)) return false;
    if (/Unknown or incomplete command|Unknown command\./i.test(line) && probe.sentAt) { probe.commands.shift(); probe.sentAt = 0; }
    return true;
  }

  private groupPeer(serverId: string): { server: SavedServer; peer: SavedPeer } {
    if (!isServerId(serverId)) throw new Error('Invalid server id');
    const server = this.saved.servers.find((entry) => entry.id === serverId);
    if (!server) throw new Error('That server is no longer in the library. Refresh and try again.');
    if (!server.group) throw new Error('This server is not shared with a hosting group.');
    const peer = this.saved.peers.find((entry) => entry.fingerprint === server.group!.fingerprint);
    if (!peer) throw new Error('This hosting group’s always-on PC is missing from trusted peers.');
    return { server, peer };
  }

  /** Who is hosting this group server right now, since when, at which address, and that PC's live stats. Read-only. */
  async groupHostStats(serverId: string) {
    const { peer } = this.groupPeer(serverId);
    // Never ask one relay faster than it answers a viewer (a second page or a manual refresh waits its turn).
    const now = Date.now(), next = Math.max(now, (this.liveStatsNextAsk.get(peer.fingerprint) ?? 0));
    this.liveStatsNextAsk.set(peer.fingerprint, next + HOST_STATS_MIN_ASK_MS + 50);
    if (next > now) await new Promise((resolve) => setTimeout(resolve, next - now));
    const reply = await relayLiveStats(this.identity, peer);
    return { serverId, ...reply, holderIsThisPc: reply.holder === this.identity.fingerprint };
  }

  /** Read the shared live console (backlog + incremental lines) from the group's active host PC. Mixed-version safe. */
  async groupHostConsole(serverId: string, after = 0) {
    if (!Number.isSafeInteger(after) || after < 0) throw new Error('Invalid console cursor');
    const { peer } = this.groupPeer(serverId);
    const now = Date.now(), next = Math.max(now, (this.liveConsoleNextAsk.get(peer.fingerprint) ?? 0));
    this.liveConsoleNextAsk.set(peer.fingerprint, next + HOST_CONSOLE_MIN_ASK_MS + 10);
    if (next > now) await new Promise((resolve) => setTimeout(resolve, next - now));
    const reply = await relayHostConsole(this.identity, peer, after);
    return { serverId, ...reply, holderIsThisPc: reply.holder === this.identity.fingerprint };
  }

  /** Send a console command as an authenticated member to the PC currently hosting this group world. */
  async groupConsoleCommand(serverId: string, command: string) {
    const clean = validateConsoleCommand(command);
    const { peer } = this.groupPeer(serverId);
    const res = await relayHostConsoleCommand(this.identity, peer, clean);
    return { serverId, sent: true, attributed: res.attributed };
  }

  /** Home: for every group server in the library, whether some PC is hosting it right now and who. Read-only. */
  async groupHostingOverview() {
    if (this.hostingOverviewInFlight) return this.hostingOverviewInFlight;
    const run = Promise.all(this.saved.servers.filter((entry) => entry.group).map(async (entry) => {
      try {
        const { peer } = this.groupPeer(entry.id);
        const status = await relayStatus(this.identity, peer);
        this.noteGroupCustody(peer.fingerprint, status);
        const hosting = status?.hosting === true;
        return { serverId: entry.id, hosting, holder: hosting ? status!.owner : null, holderName: hosting ? status!.ownerName : null,
          holderIsThisPc: hosting && status!.owner === this.identity.fingerprint, error: null };
      } catch (error) {
        return { serverId: entry.id, hosting: null, holder: null, holderName: null, holderIsThisPc: false, error: String((error as Error)?.message ?? error).slice(0, 200) };
      }
    }));
    this.hostingOverviewInFlight = run;
    try { return await run; } finally { if (this.hostingOverviewInFlight === run) this.hostingOverviewInFlight = undefined; }
  }

  private async park(verifiedSnapshotId?: string): Promise<void> {
    // The group's always-on PC refuses a hand-off while this PC's last hosting session is still unresolved there.
    // A Stop that couldn't reach it leaves exactly that state; resolve it first (a no-op when nothing is pending),
    // so the automatic hand-back and "Give the world back" work instead of retrying a refusal forever.
    const server = this.activeServer();
    if (server?.group) await this.finishGroupHostReservation(server.id);
    await this.transferOwnership(this.requireRelay(), verifiedSnapshotId);
    if (server && this.unpublishedOnQuit === server.id) this.unpublishedOnQuit = undefined;
  }

  private isRelay(peer: SavedPeer): boolean {
    return peer.fingerprint === this.selectedGroup()?.relay.fingerprint;
  }

  /** Remember what a group's always-on PC last said about its world, for the "do I have the latest copy" answer. */
  private noteGroupCustody(fingerprint: string, status: RelayCustody | null): void {
    if (status) this.groupCustody.set(fingerprint, { state: status.state, owner: status.owner, snapshotId: status.snapshotId });
  }

  /**
   * Whether this PC's copy of a group world is the group's latest revision: 'latest' when the group stores exactly this
   * revision (or this PC holds the world), 'behind' when the group stores a different one, 'unknown' when this PC has not
   * heard from the group yet or another PC holds the world.
   */
  private groupCopy(server: SavedServer): 'latest' | 'behind' | 'unknown' {
    const known = server.group ? this.groupCustody.get(server.group.fingerprint) : undefined;
    if (!known) return 'unknown';
    if (known.state === 'transferred' && known.owner === this.identity.fingerprint) return 'latest';
    if (known.state !== 'owned') return 'unknown';
    return !server.installPending && known.snapshotId === server.snapshotId ? 'latest' : 'behind';
  }

  private async reachRelay(relay: SavedPeer, consequence: string, options: { retries?: number } = {}): Promise<RelayStatus | null> {
    try { const status = await relayStatus(this.identity, relay, options); this.noteGroupCustody(relay.fingerprint, status); return status; }
    catch (error) {
      if (/^Relay refused/.test((error as Error).message)) throw error;
      throw new Error(`The relay is unreachable (${(error as Error).message}). ${consequence}`, { cause: error });
    }
  }

  private async transferOwnership(peer: SavedPeer, verifiedSnapshotId?: string): Promise<void> {
    const server = this.activeServer();
    if (!server) throw new Error('Missing peer or imported server');
    // A world this PC doesn't safely hold can't be handed anywhere: say where it is before anything is touched.
    const custody = await this.ledger().status();
    const retrying = custody.state === 'offered' && custody.owner === this.identity.fingerprint && !!custody.offer;
    if (!retrying && (custody.state !== 'owned' || custody.owner !== this.identity.fingerprint)) throw new Error(this.notHeldHere(server, custody));
    // Any handoff: the group's agent stops (and its key leaves this PC) before the world can move.
    await this.stopGroupSharedAddress();
    const relay = this.isRelay(peer);
    // Capture the selected server and its title before any await. Hosting members cannot overwrite the owner title.
    const canonicalName = server.name;
    const target = relay ? 'the relay' : 'the recipient';
    const ledger = this.ledger(), state = await ledger.status();
    let offer: TransferOffer;
    if (state.state === 'offered' && state.owner === this.identity.fingerprint && state.offer) {
      if (state.offer.target !== peer.fingerprint) {
        throw new Error(`A handoff is pending to another peer (${this.nameOf(state.offer.target) ?? 'unknown'}). Retry that peer; a pending offer cannot be redirected.`);
      }
      offer = state.offer;
      this.log(`Retrying the pending handoff of ${offer.snapshotId} to ${target}. This PC stays fenced until it answers.`);
    } else {
      if (state.state !== 'owned' || state.owner !== this.identity.fingerprint) throw new Error(this.notHeldHere(server, state));
      await assertModInstallComplete(server.serverDir);
      // Fencing is only worth it if the relay can actually take the server right now.
      if (relay) {
        const status = await this.reachRelay(peer, 'The server stays on this PC; nothing was changed.');
        if (status && status.pendingStart !== false) throw new Error('Group hosting Start admission is pending or unknown; resolve the exact reservation before Park. Nothing was changed.');
        // Publish the owner-authored canonical title only after local safety checks and a confirmed
        // reachable relay, so unreachable relays keep the wrapped refusal above instead of leaking
        // raw transport errors and local fences stay ahead of any network work.
        const members = await relayFriends(this.identity, peer);
        if (members.owner === this.identity.fingerprint && members.serverMetadata?.name !== canonicalName) {
          await relaySetServerName(this.identity, peer, canonicalName);
        }
      }
      let snapshotId = verifiedSnapshotId;
      if (!snapshotId || snapshotId !== server.snapshotId || state.snapshotId !== snapshotId) {
        const snapshot = await this.timed('group copy check', async () => {
          await assertServerFileTransactionsComplete(server.serverDir);
          return createSnapshot(server.serverDir, server.storeDir, server.snapshotId, SNAPSHOT_OPTIONS);
        });
        await ledger.updateSnapshot(snapshot.id);
        server.snapshotId = snapshot.id;
        await this.persist();
        snapshotId = snapshot.id;
      }
      offer = await ledger.prepareTransfer(peer.fingerprint, snapshotId);
      this.log(`Source fenced before offering ownership to ${target}. A failed or unanswered attempt keeps it fenced until a retry succeeds or ${target} declines.`);
    }
    let result: Awaited<ReturnType<typeof sendSnapshotToPeer>>;
    try {
      result = await this.timed('group copy', () => sendSnapshotToPeer(this.identity, peer, server.storeDir, offer.snapshotId, offer,
        relay ? { preface: relayRequest('park'), protocolVersion: relayTransferVersion(peer.fingerprint) } : {}));
    } catch (error) {
      const message = String((error as Error)?.message ?? error);
      // A relay that cannot store the world because its own volume is full needs a different next step than a
      // transient network failure: the receiver names its side, and this tells the user which PC to fix.
      const diskFull = /insufficient disk space|free-space reserve/i.test(message);
      const action = relay
        ? (diskFull ? 'Free space on the always-on PC, then try again' : 'Park on the relay again')
        : 'Retry the handoff to the same peer';
      throw new Error(`Handoff did not complete (${message}). This PC stays fenced because ${target} may have accepted. ${action}; it will not be applied twice.`, { cause: error });
    }
    if (!result.ownershipAccepted) {
      // A pinned acknowledgment with ownershipAccepted:false is sent only when the recipient committed nothing.
      await ledger.cancelTransfer(offer.id, peer.fingerprint);
      if (relay) {
        const status = await relayStatus(this.identity, peer).catch(() => null);
        if (!status) {
          // The relay holds no world yet: only its owner may establish the first lineage. Say so, instead of
          // reporting a revision conflict that never happened.
          const members = await relayFriends(this.identity, peer).catch(() => null);
          const ownerName = members?.owner && members.owner !== this.identity.fingerprint
            ? members.members.find(member => member.fingerprint === members.owner)?.name ?? 'the group owner' : null;
          this.log('The relay has no world yet and refused this PC as its first publisher. Ownership was restored on this PC.');
          throw new Error(ownerName
            ? `This group has no world yet, and only its owner (${ownerName}) can publish it the first time. Ask ${ownerName} to press Start server once from the PC that has the world, then start it here.`
            : 'This group has no world yet and this PC may not establish it. Ask the group owner to start it once from the PC that has the world.');
        }
        const holder = ` It holds generation ${status.generation}${status.ownerName ? `, checked out by ${status.ownerName}` : ''}.`;
        this.log('The relay declined the server. Ownership was restored on this PC.');
        throw new Error(`The relay declined the server: this PC's copy is not the newest it has seen.${holder} Ownership was restored on this PC.`);
      }
      this.log('The other PC declined or did not answer within 2 minutes. Ownership was restored on this PC.');
      throw new Error('The other PC declined or didn’t answer within 2 minutes. Ownership was restored on this PC.');
    }
    await ledger.confirmTransfer(offer.id, peer.fingerprint);
    // The group now stores exactly this PC's revision: until someone else hosts, this copy is the latest.
    if (relay) this.groupCustody.set(peer.fingerprint, { state: 'owned', owner: peer.fingerprint, snapshotId: offer.snapshotId });
    this.log(relay
      ? `Parked ${offer.snapshotId} on the relay. Any trusted PC can claim it, even while this one is off.`
      : 'Recipient confirmed verified revision and ownership. Hosting is now blocked on this device.');
  }

  /**
   * Take the server from the RELAY BOUND TO THE SELECTED WORLD. Clicking Claim is the consent, so no second dialog is
   * shown. A claim whose acknowledgment is lost is completed by claiming again; the relay keeps it pending for this PC
   * only. Before any world exists, the single joined group is downloaded into a new library server instead.
   */
  async claimFromRelay(): Promise<void> {
    this.assertStopped();
    const active = this.activeServer();
    if (!active) {
      const pending = this.saved.pendingGroups;
      if (pending.length === 1) {
        const group = pending[0]!;
        await this.operation('claimFromRelay', (token) => this.claimIntoNewServer(group, token));
        return;
      }
      if (pending.length > 1) throw new Error('This PC has joined more than one hosting group. Choose the group to download first.');
    }
    const relay = this.requireRelay();
    await this.operation('claimFromRelay', token => this.claimBoundServer(relay, token));
  }

  private async claimBoundServer(relay: SavedPeer, token: symbol, purpose: 'host' | 'edit' = 'host', precheckedStatus?: RelayStatus): Promise<void> {
      const me = this.identity.fingerprint;
      let status: RelayStatus | null = precheckedStatus ?? await this.reachRelay(relay, 'Nothing was changed.');
      if (!status) throw new Error('The relay holds no server yet. Park one on it from the PC that has it.');
      if (status.state === 'transferred') {
        if (status.owner === me) throw new Error('This PC already holds the server; there is nothing to claim.');
        status = await this.waitForGroupWorld(relay, status, purpose);
      }
      if (status.state === 'offered' && status.pendingTarget !== me) {
        throw new Error(`The server is pending checkout to ${status.pendingName ?? 'another PC'}; that PC must retry its claim first.`);
      }
      const canonicalName = (await relayFriends(this.identity, relay)).serverMetadata?.name;
      // The group stores exactly the revision this PC handed over: if the folder still holds it, no copy is made.
      const held = this.activeServer();
      this.claimReuse = held && !held.installPending && status.state === 'owned' && status.snapshotId === held.snapshotId && await this.folderHolds(held)
        ? { serverId: held.id, snapshotId: held.snapshotId } : undefined;
      const socket = await openRelayOperation(this.identity, relay, transferOp('claim', relayTransferVersion(relay.fingerprint)));
      let activation: Promise<void> | undefined;
      let accepted = false;
      let decline: IncomingPreAcceptanceDecline | undefined;
      let installError: Error | undefined;
      try {
        const targetStore = this.activeServer()?.storeDir ?? sharedDefaultStore(this.root);
        await receiveSnapshot(socket, relay.fingerprint, targetStore, async (snapshot, source, offer) => {
          try { accepted = await this.considerIncoming(socket, token, snapshot, source, offer, (pending) => { activation = pending; }, { approved: true, canonicalName, adoptNewerGroupRevision: true }); }
          catch (error) { if (!(error instanceof IncomingPreAcceptanceDecline)) throw error; decline = error; }
          return accepted;
        });
      } catch (error) {
        throw new Error(`Claim did not complete (${(error as Error).message}). Nothing was started. A failed download does not grant ownership. If acceptance may have completed, retry this PC's exact claim to reconcile it safely; it is never applied twice.`, { cause: error });
      } finally {
        // The acknowledgment is already on the wire here; this only waits for the local install and its housekeeping.
        await activation?.catch((error) => { installError = error as Error; this.log('Claim activation failed: ' + String(error)); });
        socket.destroy();
        this.claimReuse = undefined;
      }
      if (decline) throw decline;
      if (!accepted) throw new Error('The relay sent no ownership offer; nothing changed.');
      // The claim itself succeeded (this PC owns the world); only the folder install failed, with the next step in
      // the message. Ownership is never rolled back for a failed local copy.
      if (installError) throw installError;
      this.log(purpose === 'edit'
        ? 'Checked out the group’s newest world to apply your change; it is handed straight back to the always-on PC.'
        : 'Claimed the server from the relay. Configure this PC\'s launch profile and approve executable/mod trust before starting.');
  }

  /**
   * The world is checked out to another PC that isn't hosting it (live host sessions are refused before this). Ask the
   * always-on PC for it, then wait: a current Seed Hosting on that PC hands an idle world back by itself within
   * seconds, and the always-on PC releases a PC that never got the world running and has gone quiet. Returns the
   * relay's status once the world is free for this PC; otherwise explains, in plain words, what is still holding it.
   */
  private async waitForGroupWorld(relay: SavedPeer, initial: RelayStatus, purpose: 'host' | 'edit'): Promise<RelayStatus> {
    const me = this.identity.fingerprint;
    const unchanged = purpose === 'edit' ? ' Nothing was changed.' : ' Nothing was started.';
    const deadline = Date.now() + this.groupHandbackWaitMs;
    let status: RelayStatus | null = initial;
    let release: RelayIdleRelease | null = null;
    let oldRelay = false;
    let asked = 0;
    let yielded = false;
    let pollDelayMs = 500;
    const previousBusy = this.busy;
    try {
      for (;;) {
        if (!status) throw new Error('The group’s always-on PC no longer has a copy of the world.' + unchanged);
        if (status.state !== 'transferred' || status.owner === me) return status;
        const name = status.ownerName ?? 'Another member';
        if (status.hosting && !yielded) {
          // "Address + server": the always-on PC runs the world only while nobody else does; it hands it over now.
          const keep = await relayAlwaysOnStatus(this.identity, relay).catch(() => null);
          if (keep?.alwaysOn?.mode === 'server' && keep.alwaysOn.device === status.owner) {
            this.setBusy(`${purpose === 'edit' ? 'groupEdit' : 'startGroup'}: waiting for the always-on PC`);
            yielded = true;
            await relayAlwaysOnYield(this.identity, relay).catch((error) => {
              throw new Error(`The always-on PC couldn’t hand the world over (${String((error as Error)?.message ?? error).replace(/^Relay refused: /, '')}).${unchanged}`, { cause: error });
            });
            status = await this.reachRelay(relay, unchanged.trim());
            continue;
          }
        }
        if (status.hosting) throw new Error(`${name} is hosting right now — try again when they stop.${unchanged}`);
        this.setBusy(`${purpose === 'edit' ? 'groupEdit' : 'startGroup'}: waiting for hand-back`);
        // Ask now and every few seconds: the always-on PC may release a quiet PC as soon as its short grace is over.
        if (!oldRelay && Date.now() - asked >= 3000) {
          asked = Date.now();
          try { release = await relayReleaseIdle(this.identity, relay); }
          catch (error) {
            if (error instanceof RelayTooOld) oldRelay = true;
            else if (!/^Relay refused/.test(String((error as Error)?.message ?? error))) throw new Error(`The relay is unreachable (${(error as Error).message}).${unchanged}`, { cause: error });
          }
          if (release?.released) { status = await this.reachRelay(relay, unchanged.trim()); continue; }
          // That PC started the world and it ran: waiting can't free it, so say so at once.
          if (release?.observed === 'hosting') throw new Error(this.heldElsewhereMessage(name, release, false) + unchanged);
        }
        if (Date.now() >= deadline) throw new Error(this.heldElsewhereMessage(name, release, oldRelay) + unchanged);
        await new Promise(resolve => setTimeout(resolve, pollDelayMs));
        pollDelayMs = Math.min(1500, pollDelayMs + 250);
        status = await this.reachRelay(relay, unchanged.trim());
      }
    } finally { if (this.busy !== null) this.setBusy(previousBusy); }
  }

  /** Why another PC still holds the group's world after the wait, and what the person who asked can do about it. */
  private heldElsewhereMessage(name: string, release: RelayIdleRelease | null, oldRelay: boolean): string {
    const graceMinutes = Math.max(1, Math.round((release?.releaseAfterMs ?? 3 * 60_000) / 60_000));
    if (oldRelay) return `${name}’s PC has the world but isn’t hosting it, and it hasn’t handed it back. The group’s always-on PC runs an older Seed Hosting, so it can’t take the world back: update Seed Hosting on every PC in the group, then try again.`;
    if (release?.observed === 'hosting' && (release.silentForMs ?? 0) < 60_000) return `${name} is hosting right now — try again when they stop.`;
    if (release?.observed === 'hosting') return `${name}’s PC was hosting the world and stopped answering. If that PC is gone for good, anyone in the group can take the world back with Sharing → Group → Recover stuck host… once it has been quiet for 10 minutes (anything played on it since its last hand-off is lost).`;
    if (release?.observed === 'stopped') return `${name} stopped the world, but their PC hasn’t finished handing it back, so the newest progress is only on that PC. Ask ${name} to open Seed Hosting so it can finish handing the world back.`;
    const quiet = release?.silentForMs ?? 0;
    const starting = release?.observed === 'starting' ? ' (its Start never finished)' : '';
    const minutes = `${graceMinutes} minute${graceMinutes === 1 ? '' : 's'}`;
    if (release?.observed === 'starting' && quiet < 15_000) return `${name} is starting the world right now, or their Start got stuck. Try again in a minute. If this keeps happening, ask ${name} to update Seed Hosting, or to close Seed Hosting completely: the world then comes back to the group by itself about ${minutes} later.`;
    if (quiet >= 15_000) return `${name}’s PC has the world but isn’t hosting it${starting}, and it has gone quiet. The group takes the world back by itself once that PC has been quiet for ${graceMinutes} minute${graceMinutes === 1 ? '' : 's'}; try again then.`;
    return `${name}’s PC has the world but isn’t hosting it${starting}, and it hasn’t handed it back. Ask ${name} to update Seed Hosting, or to close Seed Hosting completely: the world then comes back to the group by itself about ${graceMinutes} minute${graceMinutes === 1 ? '' : 's'} later.`;
  }

  // ---------------------------------------------------------------- group hand-back

  /**
   * The rule a hosting group runs on: whenever nobody is hosting its world, the always-on PC holds it, so anyone in the
   * group can press Start or change its mods and settings. This hands back every group world this PC holds without
   * hosting it — after a failed Start, a crash, a Force stop, a change whose hand-back didn't finish, or a state an
   * older version left behind. It runs when the app opens, every groupHandbackCheckMs, and right after a group server
   * stops by itself, and never while an operation or a server process is running.
   */
  async reconcileGroupHandbacks(): Promise<void> {
    if (this.handbackRun) return this.handbackRun;
    const run = (async () => {
      try { await this.reconcileGroupHandbacksOnce(); }
      catch (error) { this.log('Checking for a group world to hand back failed: ' + String((error as Error)?.message ?? error).slice(0, 300)); }
      finally { this.handbackRun = undefined; }
    })();
    this.handbackRun = run;
    return run;
  }

  /** A quick follow-up check (a group server just stopped by itself): retried a few times while another operation finishes. */
  private scheduleGroupHandback(attempt = 0): void {
    if (!this.opened || this.groupHandbackCheckMs === 0 || attempt > 20) return;
    setTimeout(() => {
      if (!this.opened || this.closing) return;
      if (this.busy || this.handbackRun) { this.scheduleGroupHandback(attempt + 1); return; }
      void this.reconcileGroupHandbacks();
    }, 250).unref();
  }

  private async reconcileGroupHandbacksOnce(): Promise<void> {
    const me = this.identity.fingerprint;
    for (const server of [...this.saved.servers]) {
      if (!this.opened || this.closing || this.busy || this.process?.pid !== undefined || this.controlledProcess) return;
      if (!server.group || server.installPending) continue;
      const local = await new OwnershipLedger(server.ledgerFile, me).statusOrNull().catch(() => undefined);
      const held = local?.owner === me && (local.state === 'owned' || local.state === 'uncertain' ||
        (local.state === 'offered' && local.offer?.target === server.group.fingerprint));
      if (!held || !local) { this.forgetHandback(server.id); continue; }
      // Settled: nothing to hand back while this PC's ledger stays exactly as it was when the relay said so.
      const key = handbackKey(local);
      if (this.handbackSettled.get(server.id) === key) continue;
      const wait = this.handbackBackoff.get(server.id);
      if (wait && Date.now() < wait.until) continue;
      // The read-only look comes first and holds no lock: the app is never busy (and a click never waits) unless there
      // really is something to hand back.
      let verdict: 'hand back' | 'nothing to do';
      try { verdict = await this.handbackPrecheck(server, local); }
      catch (error) { this.handbackFailed(server, error); continue; }
      if (verdict === 'nothing to do') {
        this.handbackSettled.set(server.id, key);
        this.handbackBackoff.delete(server.id); this.handbackNotes.delete(server.id);
        continue;
      }
      if (!this.opened || this.closing || this.busy || this.process?.pid !== undefined || this.controlledProcess) return;
      try {
        if (await this.operation('groupHandback', () => this.onServer(server.id, () => this.handBackGroupWorld()))) {
          this.forgetHandback(server.id);
        } else {
          // Nothing was handed back after all. When the ledger changed meanwhile (the group moved on while this PC was
          // away), the next tick takes another read-only look; otherwise look again later, not every tick.
          const now = await new OwnershipLedger(server.ledgerFile, me).statusOrNull().catch(() => undefined);
          if (now && handbackKey(now) !== key) this.handbackBackoff.delete(server.id);
          else this.handbackFailed(server, null);
        }
      } catch (error) {
        if (/operation is already in progress/.test(String((error as Error)?.message))) return;
        this.handbackFailed(server, error);
      }
    }
  }

  private forgetHandback(serverId: string): void {
    this.handbackNotes.delete(serverId); this.handbackSettled.delete(serverId); this.handbackBackoff.delete(serverId);
  }

  /** A check that couldn't hand back (`error`) or found nothing it could do (null): wait longer before the next one. */
  private handbackFailed(server: SavedServer, error: unknown): void {
    const failures = (this.handbackBackoff.get(server.id)?.failures ?? 0) + 1;
    const delayMs = Math.min(this.groupHandbackCheckMs * 2 ** (failures + 1), Math.max(this.groupHandbackCheckMs, MAX_HANDBACK_BACKOFF_MS));
    this.handbackBackoff.set(server.id, { failures, until: Date.now() + delayMs });
    if (error === null) return;
    const reason = String((error as Error)?.message ?? error).slice(0, 400);
    if (this.handbackNotes.get(server.id) !== reason) {
      this.handbackNotes.set(server.id, reason);
      this.log(`This PC has the group’s world without hosting it and couldn’t hand it back yet: ${reason} It keeps trying by itself.`, server.id);
    }
  }

  /**
   * Without taking the operation lock: is there something to hand back right now? Throws when there is but it can't
   * be done yet (a server process may still run, or the always-on PC can't be reached).
   */
  private async handbackPrecheck(server: SavedServer, local: { state: string; generation: number }): Promise<'hand back' | 'nothing to do'> {
    const relay = this.saved.peers.find((peer) => peer.fingerprint === server.group?.fingerprint);
    if (!relay) throw new Error('The group’s always-on PC isn’t in this PC’s list of trusted PCs.');
    if (local.state === 'uncertain' && !await this.serverProcessGone(server, await readAdmission(this.root, server.id).catch(() => null))) {
      throw new Error('A server process for this world may still be running on this PC, so it was left alone. Close it (or restart this PC); the world then goes back by itself.');
    }
    const status = await this.reachRelay(relay, 'The world stays on this PC for now.', { retries: 0 });
    if (local.state !== 'owned') return 'hand back';
    // A world the group never published stays here until its first Start shares it; a world the group moved on with
    // (taken back while this PC was away) is adopted by the next Start here. Neither is handed over anything.
    return status && status.state === 'transferred' && status.owner === this.identity.fingerprint ? 'hand back' : 'nothing to do';
  }

  /** Run `work` with another library world selected, inside the current operation; the selection is restored after. */
  private async onServer<T>(serverId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.saved.activeServerId;
    if (previous === serverId) return work();
    if (!this.saved.servers.some(entry => entry.id === serverId)) throw new Error('That world is no longer in this library');
    this.saved.activeServerId = serverId;
    try { return await work(); }
    finally { this.saved.activeServerId = previous; await this.persist().catch(() => undefined); }
  }

  /**
   * Inside an operation, with the world selected: if this PC holds the group's world and isn't hosting it, put it back
   * on the group's always-on PC. Returns true when it was handed back. Throws when it should be, but can't be yet.
   */
  private async handBackGroupWorld(): Promise<boolean> {
    const server = this.requireActive();
    if (!server.group || this.process?.pid !== undefined) return false;
    const me = this.identity.fingerprint;
    await this.fenceUnexpectedExit();
    let local = await this.ledger().status();
    if (local.owner !== me) return false;
    if (local.state === 'uncertain') {
      if (!await this.recoverExitedGroupStart(server)) return false;
      local = await this.ledger().status();
    }
    if (local.state === 'owned') {
      const status = await this.reachRelay(this.requireRelay(), 'The world stays on this PC for now.');
      // A world the group never published stays with this PC until its first Start shares it.
      if (!status) return false;
      // The group moved on without this PC (it was taken back while this PC was away): the next Start here adopts the
      // group's newer revision, and nothing is handed over it.
      if (status.state !== 'transferred' || status.owner !== me) return false;
    } else if (!(local.state === 'offered' && local.offer?.target === server.group.fingerprint)) return false;
    this.setBusy('groupHandback: handing back');
    await this.stopGroupSharedAddress();
    await this.park();
    this.log('This PC wasn’t hosting the group’s world, so it handed it back to the group. Anyone in the group can start it now.', server.id);
    return true;
  }

  /**
   * A group world left "uncertain" after its server process ended: a Start that failed after the always-on PC
   * admitted it, a server that stopped by itself, a Force stop, or an app that quit mid-start (including the state
   * 0.8.1 left behind). It is recovered by itself only when this PC can show the process is gone. Returns true when the
   * world is held safely here again and can be handed back.
   */
  private async recoverExitedGroupStart(server: SavedServer): Promise<boolean> {
    const reservation = await readAdmission(this.root, server.id).catch(() => null);
    if (!await this.serverProcessGone(server, reservation)) {
      throw new Error('A server process for this world may still be running on this PC, so it was left alone. Close it (or restart this PC); the world then goes back by itself.');
    }
    const status = await this.reachRelay(this.requireRelay(), 'The world stays on this PC for now.');
    const local = await this.ledger().status();
    if (status && !(status.state === 'transferred' && status.owner === this.identity.fingerprint) && status.generation > local.generation) {
      // The group already took the world back while this PC was away: this PC's unfinished Start is moot.
      if (reservation && !['stopped', 'cancelled'].includes(reservation.phase)) { reservation.phase = 'cancelled'; await saveAdmission(this.root, reservation); }
      if (this.groupHostReservation?.serverId === server.id) this.groupHostReservation = undefined;
      await this.ledger().recoverStopped(true);
      this.log('The group took this world back while this PC was away, so there was nothing to hand back. Press Start to get the group’s newest copy.', server.id);
      return false;
    }
    await this.recoverStoppedInside(server);
    const after = await this.ledger().status();
    return after.owner === this.identity.fingerprint && after.state === 'owned';
  }

  /**
   * Proof that no server process for this world is running on this PC. A journal that names the process is checked
   * directly: a live id counts as running unless this PC restarted since the launch, or the id now runs another program
   * than the one launched (ids are reused). Older journals name none: then nothing may answer on the world's Minecraft
   * port and nothing may hold its world lock.
   */
  private async serverProcessGone(server: SavedServer, reservation: AdmissionJournal | null): Promise<boolean> {
    if (this.process?.pid !== undefined) return false;
    if (reservation?.pid !== undefined) {
      try { globalThis.process.kill(reservation.pid, 0); }
      catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
      if (reservation.launchedAt !== undefined && launchedBeforeBoot(reservation.launchedAt)) return true;
      if (reservation.executable !== undefined) {
        const image = await processImageName(reservation.pid).catch(() => null);
        if (image !== null && !sameProgram(image, reservation.executable)) return true;
      }
      return false;
    }
    try { await preflightMinecraftPort(server.serverDir); } catch { return false; }
    return !await worldLockHeld(server.serverDir);
  }

  /**
   * A group Start that didn't end up hosting: hand the world back (unless a server process is still running) and turn
   * the failure into what the person who pressed Start needs to know. `error` is null for a cancelled Start.
   */
  private async handBackAfterFailedStart(server: SavedServer, error: unknown, since: number): Promise<Error> {
    const reason = error === null ? '' : await this.startFailureReason(server, error, since);
    let handedBack = false, handBackError: unknown;
    if (this.process?.pid === undefined) {
      try { this.setBusy('startGroup: handing back'); handedBack = await this.handBackGroupWorld(); }
      catch (failure) { handBackError = failure; }
    }
    const pending = handBackError ? ` The world is still on this PC and goes back to the group by itself as soon as it can (${String((handBackError as Error)?.message ?? handBackError).slice(0, 240)})` : '';
    if (error === null) {
      this.log(handedBack ? 'Start was cancelled, so the world went back to the group.' : 'Start was cancelled.' + pending, server.id);
      return new Error('Start was cancelled');
    }
    const after = handedBack ? ' The world went back to the group, so anyone in it (you too) can start it again.' : pending;
    const result = new Error(`${reason}${after}`, { cause: error });
    const code = (error as { code?: unknown })?.code;
    if (typeof code === 'string') Object.assign(result, { code });
    return result;
  }

  /** The real reason a Start failed, in plain words: the crash diagnosis (naming a suspected mod) when the server died while starting. */
  private async startFailureReason(server: SavedServer, error: unknown, since: number, quiet = false): Promise<string> {
    const message = String((error as Error)?.message ?? error);
    const exited = /Server exited before stdout readiness/.exec(message);
    const timedOut = /Server stdout readiness timed out/.test(message);
    if (!exited && !timedOut) return message;
    const startup = (message.includes('Startup log:\n') ? message.slice(message.indexOf('Startup log:\n') + 13).split('\n').filter(Boolean) : [])
      .filter(line => !isJvmHousekeepingLine(line));
    // The console keeps only the last lines; the server's own log has the whole story (Fabric's mod report included).
    const latest = await readTextTail(path.join(server.serverDir, 'logs', 'latest.log'));
    const latestLines = latest && latest.mtimeMs >= since - 2000 ? latest.text.split(/\r?\n/).filter(Boolean) : [];
    let diagnosis: CrashDiagnosis | null = diagnoseConsoleLines(latestLines) ?? diagnoseConsoleLines(startup);
    let filename: string | null = null;
    try {
      const newest = (await listCrashReports(server.serverDir))[0];
      if (newest && newest.timestampMs >= since - 1000) {
        filename = newest.filename;
        diagnosis = { category: newest.category, headline: newest.headline, suggestion: newest.suggestion, description: newest.description, exception: newest.exception, suspectedMods: [...newest.suspectedMods] };
      }
    } catch { /* the console lines are enough */ }
    const code = /\(code (-?\d+), signal/.exec(message)?.[1];
    const what = timedOut ? 'The server didn’t finish starting in time, so it was stopped.' : `The server stopped while it was starting${code ? ` (exit code ${code})` : ''}.`;
    const undo = quiet ? '' : await this.undoHint(server);
    if (diagnosis) {
      if (!quiet) {
        this.lastCrashByServer.set(server.id, { ...diagnosis, at: Date.now(), filename });
        this.emitEvent({ type: 'crash', serverId: server.id, diagnosis });
      }
      return `${what} ${diagnosis.headline}. ${diagnosis.suggestion}${undo}`;
    }
    const errors = latestLines.filter(line => /\/(?:ERROR|FATAL)\]|Exception|Error:/.test(line));
    const fallback = errors.length ? errors : startup.length ? startup : latestLines;
    const last = fallback.slice(-3).map(line => line.trim()).filter(Boolean).join(' · ').slice(0, 400);
    return `${what}${last ? ` Last lines from the server: ${last}` : ' Check the Console for the reason.'}${undo}`;
  }

  /**
   * Download a joined group's world on request, even while OTHER unrelated worlds are in the library: the newest
   * revision is materialized into a NEW library server bound to that group. Existing worlds are never replaced.
   */
  async claimPendingGroup(fingerprint: string, options: SharedInstallOptions = {}): Promise<void> {
    this.assertStopped();
    if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error('Invalid hosting group');
    const pending = this.saved.pendingGroups.find((entry) => entry.fingerprint === fingerprint);
    if (!pending) {
      const bound = this.saved.servers.filter((entry) => entry.group?.fingerprint === fingerprint);
      if (bound.length === 1 && this.saved.activeServerId === bound[0]!.id) { await this.claimFromRelay(); return; }
      if (bound.length > 0) throw new Error('That hosting group is already part of this library. Select its server and use Claim instead.');
      throw new Error('This PC has not joined that hosting group. Accept its invitation first.');
    }
    await this.operation('claimPendingGroup', async (token) => this.claimIntoNewServer(pending, token, await this.sharedInstallContainer(options.location)));
  }

  /** Claim the group's world into a NEW library server. Never touches the files or ledger of any existing world. */
  private async claimIntoNewServer(group: SavedPendingGroup, token: symbol, container?: string): Promise<void> {
    const me = this.identity.fingerprint;
    this.assertCapacity(1);
    const peer = this.saved.peers.find((entry) => entry.fingerprint === group.fingerprint);
    if (!peer) throw new Error('This hosting group’s always-on PC is missing from trusted peers. Restore its peer entry before claiming.');
    let status = await this.reachRelay(peer, 'Nothing was changed.');
    if (!status) throw new Error('The group holds no server yet. Park one on it from the PC that has it.');
    if (status.state === 'transferred') {
      if (status.owner === me) throw new Error('This PC already holds the server; there is nothing to claim.');
      status = await this.waitForGroupWorld(peer, status, 'host');
    }
    if (status.state === 'offered' && status.pendingTarget !== me) {
      throw new Error(`The server is pending checkout to ${status.pendingName ?? 'another PC'}; that PC must retry its claim first.`);
    }
    const canonicalName = (await relayFriends(this.identity, peer)).serverMetadata?.name;
    // A folder the user chose: check its drive against the world's size BEFORE claiming custody or downloading, so the
    // location prompt's "not enough space" is final. "Use default" keeps the checks every shared download already had
    // (the transfer and the install each need the world's size plus a reserve on that drive, and decline before
    // ownership is accepted), so default installs refuse exactly as before this feature.
    const reserve = this.options.serverMoveReserveBytes ?? 1024 ** 3;
    const free = container ? await freeBytesAt(path.dirname(path.resolve(container))) : null;
    const neededBytes = typeof status.worldBytes === 'number' && Number.isSafeInteger(status.worldBytes) && status.worldBytes >= 0 ? status.worldBytes * 2 : 0;
    if (container && free !== null && free < neededBytes + reserve) {
      throw new Error(neededBytes > 0
        ? `There isn’t enough free space on that drive: this shared world needs about ${formatBytes(neededBytes)} (world and backup copy) plus ${formatBytes(reserve)} to spare, and ${formatBytes(free)} is free. Free up some space or choose another drive. Nothing was changed.`
        : `There isn’t enough free space on that drive (${formatBytes(free)} free; Seed Hosting keeps ${formatBytes(reserve)} to spare). Free up some space or choose another drive. Nothing was changed.`);
    }
    const targetStoreDir = container ? path.join(container, SERVER_BACKUPS_FOLDER, newStoreFolderId()) : sharedDefaultStore(this.root);
    if (container && pathTooLong(targetStoreDir, STORE_LONGEST_RELATIVE)) throw new Error(PATH_TOO_LONG + ' Nothing was changed.');
    const socket = await openRelayOperation(this.identity, peer, transferOp('claim', relayTransferVersion(peer.fingerprint)));
    let activation: Promise<void> | undefined;
    let accepted = false;
    let decline: IncomingPreAcceptanceDecline | undefined;
    let installError: Error | undefined;
    try {
      await receiveSnapshot(socket, peer.fingerprint, targetStoreDir, async (snapshot, source, offer) => {
        try { accepted = await this.considerIncoming(socket, token, snapshot, source, offer, (pending) => { activation = pending; }, { approved: true, appendGroup: group, canonicalName, container, storeDir: targetStoreDir }); }
        catch (error) { if (!(error instanceof IncomingPreAcceptanceDecline)) throw error; decline = error; }
        return accepted;
      });
    } catch (error) {
      if (container && !accepted) {
        await rm(targetStoreDir, { recursive: true, force: true }).catch(() => undefined);
        await tidyEmptyStoreContainer(this.root, path.dirname(targetStoreDir));
      }
      throw new Error(`Claim did not complete (${(error as Error).message}). Nothing was started. A failed download does not grant ownership. If acceptance may have completed, retry this PC's exact claim to reconcile it safely; it is never applied twice.`, { cause: error });
    } finally {
      // The acknowledgment is already on the wire here; this only waits for the local install and its housekeeping.
      await activation?.catch((error) => { installError = error as Error; this.log('Claim activation failed: ' + String(error)); });
      if (container && !accepted) {
        await rm(targetStoreDir, { recursive: true, force: true }).catch(() => undefined);
        await tidyEmptyStoreContainer(this.root, path.dirname(targetStoreDir));
      }
      socket.destroy();
    }
    if (decline) throw decline;
    if (!accepted) throw new Error('The group sent no ownership offer; nothing changed.');
    if (installError) throw installError;
    this.log('Claimed the group’s world into a new library server. Configure this PC’s launch profile and approve executable/mod trust before starting.');
  }

  /** What the relay currently holds and who has it checked out. Read-only. */
  async checkRelay(): Promise<RelayStatus | null> {
    return this.reachRelay(this.requireRelay(), 'Nothing was changed.');
  }

  /**
   * The group owner's escape hatch for a PC that vanished while it held the world: a Start it admitted and never
   * finished, or a host session that never reported a Stop. The relay refuses this while that PC looks alive (it
   * must have been silent for ten minutes and must have no live session), and it always takes back only the LAST
   * PUBLISHED revision. Anything the lost PC changed since its last hand-off is not kept.
   */
  async recoverStuckHosting(confirmed: boolean): Promise<{ generation: number; silentForMs: number }> {
    if (confirmed !== true) throw new Error('Confirm that the other PC is gone before recovering the world');
    this.assertStopped();
    return this.operation('recoverStuckHosting', async () => {
      const relay = this.requireRelay();
      const result = await relayRecoverStuckHosting(this.identity, relay);
      this.log(`The always-on PC took the world back at generation ${result.generation} after ${Math.max(1, Math.round(result.silentForMs / 60_000))} minutes without contact. Anything the other PC changed since its last hand-off was not kept. Press Start server to sync the world here.`);
      return result;
    });
  }

  /**
   * Owner-confirmed release of a DIRECT hand-off that its recipient never answered. This never grants the world to
   * anybody: it moves this PC's pending offer to "uncertain" so the ordinary "Confirm stopped & recover" step can
   * restore hosting here. A recipient that is still reachable is refused: the hand-off must be retried or declined.
   */
  async withdrawDirectHandoff(confirmed: boolean): Promise<void> {
    this.assertStopped();
    if (confirmed !== true) throw new Error('Confirm that the other PC is not hosting this world');
    await this.operation('withdrawDirectHandoff', async () => {
      const server = this.activeServer();
      if (!server) throw new Error('No server imported');
      const ledger = this.ledger(), state = await ledger.status();
      if (state.state !== 'offered' || !state.offer || state.owner !== this.identity.fingerprint) throw new Error('This PC has no pending hand-off to withdraw');
      const offer = state.offer;
      if (offer.target === this.selectedGroup()?.relay.fingerprint) {
        throw new Error('This hand-off is to the always-on PC. Use the always-on PC recovery instead.');
      }
      // A reachable recipient is alive, and only it can answer for the offer: never assume it did not take the world.
      const peer = this.saved.peers.find((entry) => entry.fingerprint === offer.target);
      let reachable = false;
      if (peer) {
        try { (await connectPeer(this.identity, peer.fingerprint, peer.host, peer.port)).destroy(); reachable = true; }
        catch { reachable = false; }
      }
      const name = this.nameOf(offer.target) ?? 'that PC';
      if (reachable) throw new Error(`${name} is online. Retry the hand-off there, or ask them to decline it; this PC keeps the world until then.`);
      await ledger.abandonUnansweredOffer(offer.id, offer.target);
      this.log(`The hand-off to ${name} never completed and that PC is not reachable. Use Confirm stopped & recover to host here again; anything it may have received is not verified.`);
    });
  }

  private async handleIncoming(socket: TLSSocket, source: string): Promise<void> {
    try {
      await this.operation('receiveSnapshot', async (token) => {
        let activation: Promise<void> | undefined;
        try {
          const targetStore = this.activeServer()?.storeDir ?? sharedDefaultStore(this.root);
          await receiveSnapshot(socket, source, targetStore,
            (snapshot, authenticatedSource, offer) => this.considerIncoming(socket, token, snapshot, authenticatedSource, offer,
              (pending) => { activation = pending; }));
        } finally {
          // Drain only activation, not a potentially abandoned native dialog, before releasing the operation.
          await activation?.catch((error) => this.log('Incoming activation failed: ' + String(error)));
        }
      });
    } catch (error) {
      this.log('Peer receive failed: ' + String(error));
    } finally {
      socket.destroy();
    }
  }

  /**
   * The only install cost allowed inside the transfer's approval callback: a free-space probe for the copy the
   * install will need. It is a fast statfs; the copy and its re-hash happen after the acknowledgement (see
   * `installServerCopy`), because a world can take far longer than the transfer's fixed 120 s approval window.
   */
  private async requireIncomingInstallSpace(serverDir: string, snapshot: SnapshotManifest): Promise<void> {
    try {
      await requireFreeSpaceFor(serverDir, snapshot.files.reduce((sum, file) => sum + file.size, 0));
    } catch (error) {
      throw new IncomingPreAcceptanceDecline(`Checkout declined before ownership acceptance: ${(error as Error).message}`, { cause: error });
    }
  }

  /** One install per server at a time; every caller joins the copy already in flight instead of starting a second. */
  private installOnce(server: SavedServer): Promise<void> {
    const running = this.installs.get(server.id);
    if (running) return running;
    const task = (async () => {
      try { await this.installServerCopy(server); }
      finally { this.installs.delete(server.id); }
    })();
    this.installs.set(server.id, task);
    return task;
  }

  /**
   * Copy a published, hash-verified replica into the world's own server folder, then clear the durable
   * `installPending` marker. This runs AFTER the transfer acknowledgement and outside the 120 s approval window, so
   * ownership is proven for the replica instead of for the copy. A failure keeps the marker and the verified copy,
   * so the next Start/open resumes from the local store and never downloads the world again.
   */
  private async installServerCopy(server: SavedServer): Promise<void> {
    try {
      const snapshot = await loadManifest(server.storeDir, server.snapshotId);
      await materializeSnapshot(server.storeDir, snapshot.id, server.serverDir);
    } catch (error) {
      const message = installPendingMessage(error);
      this.log(message, server.id);
      throw new Error(message, { cause: error });
    }
    server.installPending = undefined;
    await this.persist();
    await this.importSchedules(server).catch(e => this.log('Could not import shared schedules: '+String(e).slice(0,140),server.id));
    this.log('Finished installing ' + server.snapshotId + ' into this PC’s server folder. The world is ready to configure and start.', server.id);
    await this.reclaimSupersededServerDirs(server.serverDir, server.id);
  }

  /** Finish a claim's folder install that the ownership acknowledgement deliberately did not wait for. */
  private async ensureInstalled(server: SavedServer): Promise<void> {
    if (!server.installPending) return;
    await this.installOnce(server);
  }

  /**
   * Resume (or wait for) an unfinished install. Public because startup, the launcher and the UI all need it after an
   * interrupted claim; it only copies objects already verified in the local store.
   */
  async finishPendingInstall(serverId?: string): Promise<void> {
    const server = serverId === undefined ? this.activeServer() : this.saved.servers.find(entry => entry.id === serverId);
    if (!server) throw new Error('No server is selected, so there is no install to finish');
    const running = this.installs.get(server.id);
    if (running) return running;
    if (!server.installPending) return;
    if (this.busy) throw new Error('Another operation is in progress; wait for it to finish, then finish the install');
    await this.ensureInstalled(server);
  }

  /**
   * Remove server folders this claim superseded. `managed/servers` only ever holds copies this app created, and a
   * folder referenced by any library entry is never touched. The newest unreferenced copy is kept as a safety net,
   * older ones are removed. A folder still in use on Windows (EBUSY/EPERM) is logged and left for the next sweep:
   * housekeeping must never fail a claim that already owns the world.
   */
  private async reclaimSupersededServerDirs(currentDir: string, serverId: string): Promise<void> {
    // Seed Hosting's own folder, or the “Seed Hosting servers” folder in a location the user chose.
    if (chosenFolderOf(this.root, currentDir) === undefined) return;
    const serversDir = path.dirname(path.resolve(currentDir));
    // A chosen folder is swept only when it is marked as this profile's own.
    if (!samePath(serversDir, defaultServerContainer(this.root)) && !await ownsContainer(serversDir, this.identity.fingerprint)) return;
    if (this.process?.pid) {
      this.log('Old server folders were left alone while a server process is running; the next claim or Clean up removes them.', serverId);
      return;
    }
    let names: string[];
    try { names = await readdir(serversDir); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    const inUse = new Set(this.saved.servers.map(entry => path.resolve(entry.serverDir)));
    const current = path.resolve(currentDir);
    const candidates: Array<{ dir: string; mtimeMs: number }> = [];
    const staging: Array<{ dir: string; mtimeMs: number }> = [];
    for (const name of names) {
      const dir = path.join(serversDir, name);
      const resolved = path.resolve(dir);
      let stat;
      try { stat = await lstat(dir); } catch { continue; }
      if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
      if (name.startsWith('.seedhost-staging-') || name.startsWith('.seedhost-previous-')) {
        // Interrupted install staging is only removed once it is clearly abandoned (a crash mid-copy).
        if (Date.now() - stat.mtimeMs > 10 * 60 * 1000) staging.push({ dir, mtimeMs: stat.mtimeMs });
        continue;
      }
      // Only this app's own execution directories; anything else in the folder is not ours to delete.
      if (!/^[0-9a-f]{32}$|^[0-9a-f-]{36}$/i.test(name)) continue;
      if (resolved === current || inUse.has(resolved)) continue;
      candidates.push({ dir, mtimeMs: stat.mtimeMs });
    }
    for (const entry of staging) {
      await rm(entry.dir, { recursive: true, force: true }).catch((error) => {
        this.log('Abandoned install staging could not be removed yet (' + path.basename(entry.dir) + '); it will be retried later. ' + String((error as Error).message).slice(0, 200), serverId);
      });
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    // Keep the single newest superseded copy: if the freshly installed folder ever turns out unusable, the previous
    // world is still on disk. Everything older is redundant.
    let removed = 0;
    for (const entry of candidates.slice(1)) {
      try { await rm(entry.dir, { recursive: true }); removed++; }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        this.log('An old server folder is still in use and was kept for now (' + path.basename(entry.dir) + '); the next claim or Clean up removes it. ' + String(code ?? (error as Error).message).slice(0, 120), serverId);
      }
    }
    if (removed) this.log(`Removed ${removed} superseded server folder(s); one previous copy is kept as a safety net.`, serverId);
  }

  /**
   * Decide on a verified incoming snapshot. Returning false is a definitive decline (nothing was committed);
   * throwing leaves the sender fenced because authority may or may not have committed.
   * `approved` means the user already consented by starting this transfer (a relay claim).
   */
  private async considerIncoming(socket: TLSSocket, token: symbol, snapshot: SnapshotManifest, authenticatedSource: string,
    offer: TransferOffer | undefined, track: (work: Promise<void>) => void,
    { approved = false, appendGroup = null, canonicalName, adoptNewerGroupRevision = false, container, storeDir: incomingStoreDir }: { approved?: boolean; appendGroup?: SavedPendingGroup | null; canonicalName?: string; adoptNewerGroupRevision?: boolean; container?: string; storeDir?: string } = {}): Promise<boolean> {
    this.log('Received verified snapshot ' + snapshot.id + ' from ' + (this.nameOf(authenticatedSource) ?? authenticatedSource) + '. Replication alone does not grant hosting ownership.');
    if (!offer) return false;
    if (appendGroup) return this.materializeGroupIncoming(socket, token, snapshot, authenticatedSource, offer, track, appendGroup, canonicalName, container, incomingStoreDir);
    const previous = this.activeServer(), original = JSON.stringify(this.activeServer());
    /** Set when this claim legitimately adopts the group relay's newer revision over a stale local 'owned' copy. */
    let adoptFrom: string | undefined;
    let originalAuthority: string | undefined;
    if (previous) {
      const ledger = this.ledger();
      if (offer.target === this.identity.fingerprint && await ledger.hasAccepted(offer.id)) {
        this.log('Re-acknowledged handoff ' + offer.id + ', which this PC already accepted.');
        // A retry of a claim whose own folder install did not finish finishes that install now. The transfer itself
        // is never repeated, because the verified replica is already published here.
        if (previous.installPending && previous.snapshotId === snapshot.id) track(afterAck(() => this.installOnce(previous)));
        return true;
      }
      const state = await ledger.statusOrNull();
      this.assertStopped();
      originalAuthority = JSON.stringify(state);
      // The tolerant read exists so state retrieval and claim recovery survive a damaged or absent ledger
      // (see reconcileActivation) - never so an incoming offer can manufacture authority over a world whose
      // local authority is unknown. A missing record is refused explicitly instead of reaching the
      // "no state means accept" branch of canAcceptOffer.
      if (state === undefined) {
        // A missing record is not permission to accept an offer nobody asked for: an unsolicited handoff over a
        // world whose local authority is unknown is still refused. A claim this PC itself started (the user
        // pressed Claim) is the documented recovery path for an interrupted pre-authority append, so it may
        // complete - the relay only offers it to a device it authorises, and the local world is retained.
        if (!approved) throw new Error('This PC has no ownership record for the selected server, so this handoff cannot be verified. Verified replica retained without activation; recover or re-import this server first.');
        this.log('This PC had no ownership record for the selected server; the claim you started applies the offered revision.');
      }
      if (!canAcceptOffer(state, offer, authenticatedSource, this.identity.fingerprint)) {
        // A group world this PC still believes it owns can legitimately be handed a NEWER revision of the same
        // lineage by the group's own relay: that is how a PC whose custody was recovered while it was gone rejoins.
        // Deliberately narrow: same lineage, higher generation, offered by the pinned relay, this PC provably stopped
        // with nothing pending. Anything else stays a hard conflict.
        const adopt = adoptNewerGroupRevision && previous?.group !== undefined && previous?.group !== null &&
          state?.state === 'owned' && state.owner === this.identity.fingerprint && !state.offer &&
          typeof state.lineage === 'string' && state.lineage === offer.lineage &&
          offer.generation > state.generation && authenticatedSource === previous.group.fingerprint;
        if (!adopt) throw new Error('Incoming ownership conflicts with this server. Verified replica retained without activation.');
        adoptFrom = authenticatedSource;
        this.log('This PC’s copy was behind the group’s latest revision; adopting the always-on PC’s newer revision ' + offer.snapshotId + '.');
      }
    }
    this.assertStopped();
    const revalidate = (expected: SavedServer | null = previous, metadata: string = original) => {
      try {
        if (this.operationToken !== token || socket.destroyed || socket.readableEnded || socket.writableEnded) throw new Error('Incoming session or operation has ended');
        this.assertStopped();
        if (this.activeServer() !== expected || JSON.stringify(this.activeServer()) !== metadata) throw new Error('Incoming server lineage changed during approval');
      } catch (error) {
        this.log('Incoming handoff activation refused: ' + String(error));
        throw error;
      }
    };
    if (!approved && (!this.options.confirmIncomingHandoff || !await this.options.confirmIncomingHandoff(authenticatedSource, snapshot, offer))) return false;
    revalidate();
    if (previous) {
      const current = await this.ledger().statusOrNull();
      revalidate();
      if (JSON.stringify(current) !== originalAuthority) throw new Error('Incoming ownership changed during approval');
    }
    const storeDir = previous ? previous.storeDir : sharedDefaultStore(this.root);
    // Taking back the very revision this PC handed over (nobody changed the world since): the folder already holds it,
    // so it is hosted from there with no second copy. Checked by re-reading the folder, never assumed.
    const reuse = this.claimReuse;
    const reuseDir = Boolean(previous && reuse && reuse.serverId === previous.id && reuse.snapshotId === snapshot.id && !previous.installPending && previous.snapshotId === snapshot.id);
    // A newer copy of a world already on this PC goes next to its current folder (wherever the user keeps it).
    const serverDir = reuseDir ? previous!.serverDir : previous ? this.newServerDirBeside(previous) : path.join(defaultServerContainer(this.root), randomUUID());
    // Fast pre-acceptance check only: the copy needs room on its own volume. The copy itself is not made here.
    if (!reuseDir) await this.requireIncomingInstallSpace(serverDir, snapshot);
    revalidate();
    const ledgerFile = previous?.ledgerFile ?? path.join(this.root, `ownership-${randomUUID()}.sqlite`);
    const profile = previous ? { ...previous.profile, args: [...previous.profile.args] } : validateLaunchProfile({ executable: '', args: [] }, true);
    // The durable marker is written BEFORE the acknowledgement: if this app dies or the copy fails between the ack
    // and a finished folder, the next Start/open installs from the published replica instead of downloading again.
    const candidate: SavedServer = { id: previous?.id ?? newServerId(), name: previous?.group?.fingerprint === authenticatedSource && canonicalName !== undefined ? canonicalName : previous?.name ?? 'Received server', serverDir, storeDir, snapshotId: snapshot.id, profile, ledgerFile, group: previous?.group ?? null, ...(reuseDir ? {} : { installPending: true as const }) };
    let authorityAttempted = false;
    this.replaceActive(candidate);
    // A fresh direct receive journals its append too, so an interruption between the state write and the
    // ownership transaction is distinguishably pre-authority on restart.
    if (!previous) this.saved.activation = { serverId: candidate.id, pending: null, previousActiveServerId: null };
    const candidateMetadata = JSON.stringify(candidate);
    let accept!: (value: boolean) => void;
    let refuse!: (error: unknown) => void;
    // The acknowledgement may be written as soon as authority is durable; `activation` below keeps the operation
    // lock held until the local copy is finished too, so a transfer that stops waiting can never release it early.
    const decision = new Promise<boolean>((resolve, reject) => { accept = resolve; refuse = reject; });
    decision.catch(() => {});
    const activation = (async () => {
      try {
        // Record the candidate (and any activation journal) before authority. Missing/mismatched ledgers fail closed on restart.
        await this.persist();
        revalidate(candidate, candidateMetadata);
        if (previous) {
          const current = await new OwnershipLedger(ledgerFile, this.identity.fingerprint).statusOrNull();
          revalidate(candidate, candidateMetadata);
          if (JSON.stringify(current) !== originalAuthority) throw new Error('Incoming ownership changed before activation');
        }
        authorityAttempted = true;
        await new OwnershipLedger(ledgerFile, this.identity.fingerprint).acceptTransfer(offer, authenticatedSource, snapshot.id,
          adoptFrom ? { adoptNewerFrom: adoptFrom } : undefined);
        if (!previous) { this.saved.activation = null; await this.persist(); }
        else if (this.saved.activation?.serverId === candidate.id) {
          // A retried claim that started as a journalled fresh append just committed; the journal is spent.
          this.saved.activation = null;
          await this.persist();
        }
        // Once authority may have committed, a lost acknowledgment must never roll it back.
        this.log('Accepted ownership of ' + snapshot.id + '. Installing this world into its own server folder from the verified local copy; superseded copies are removed once it is in place. Configure a local launch profile and approve executable/mod trust before starting.');
      } catch (error) {
        if (!authorityAttempted) { if (!previous) this.saved.activation = null; this.replaceActive(previous); await this.persist(); }
        else this.log('Ownership acceptance may have committed; candidate retained for explicit reconciliation.');
        refuse(error);
        throw error;
      }
      // Ownership is durable, so the acknowledgement can go out now. Only the (potentially very slow) copy is left.
      accept(true);
      if (reuseDir) { this.log('Took back revision ' + snapshot.id + ', which this PC’s folder already holds; no copy was needed.'); return; }
      await afterAck(() => this.installOnce(candidate));
    })();
    activation.catch(() => {});
    track(activation);
    return decision;
  }

  /** Whether a stopped world's folder still holds exactly its own latest revision (read-only re-check). */
  private async folderHolds(server: SavedServer): Promise<boolean> {
    try { return await folderMatchesSnapshot(server.serverDir, server.storeDir, await loadManifest(server.storeDir, server.snapshotId), SNAPSHOT_OPTIONS); }
    catch { return false; }
  }

  /**
   * Claim a group's world into a NEW library server: append-only and independent of the selected world, whose files and
   * ledger are never read or replaced. The entry is recorded before authority; a pre-authority failure rolls the whole
   * append back, while authority that may have committed is retained for explicit reconciliation.
   */
  private async materializeGroupIncoming(socket: TLSSocket, token: symbol, snapshot: SnapshotManifest, authenticatedSource: string,
    offer: TransferOffer, track: (work: Promise<void>) => void, group: SavedPendingGroup, canonicalName?: string, container?: string, incomingStoreDir?: string): Promise<boolean> {
    // Clicking Claim is this PC's consent; there is no second dialog and no read of the selected world's ledger.
    this.assertStopped();
    const previousActive = this.saved.activeServerId;
    const previousPending = this.saved.pendingGroups;
    const storeDir = incomingStoreDir ?? sharedDefaultStore(this.root);
    // The folder the user picked for this shared world (Seed Hosting's own folder when none was picked).
    const serverDir = path.join(container ?? defaultServerContainer(this.root), randomUUID());
    // Fast pre-acceptance check only: the copy needs room on its own volume. The copy itself is not made here.
    await this.requireIncomingInstallSpace(serverDir, snapshot);
    // The durable marker is written before the acknowledgement so an interrupted install resumes locally.
    const candidate: SavedServer = { id: newServerId(), name: canonicalName ?? 'Shared server (name unavailable)', serverDir, storeDir, snapshotId: snapshot.id,
      profile: validateLaunchProfile({ executable: '', args: [] }, true), ledgerFile: path.join(this.root, `ownership-${randomUUID()}.sqlite`),
      group: { fingerprint: group.fingerprint, parkOnStop: group.parkOnStop }, installPending: true };
    const assertSession = () => {
      if (this.operationToken !== token || socket.destroyed || socket.readableEnded || socket.writableEnded) throw new Error('Incoming session or operation has ended');
      this.assertStopped();
    };
    const revalidate = () => {
      assertSession();
      if (!this.saved.servers.includes(candidate) || this.saved.activeServerId !== candidate.id) throw new Error('Claimed server entry changed during activation');
    };
    assertSession();
    let authorityAttempted = false;
    this.saved.servers.push(candidate);
    this.saved.activeServerId = candidate.id;
    this.saved.pendingGroups = this.saved.pendingGroups.filter((entry) => entry.fingerprint !== group.fingerprint);
    // Journal the append so a crash between this write and the ownership transaction has durable, unambiguous
    // recovery evidence: journal + no ledger row = nothing was accepted and the append rolls back on restart.
    this.saved.activation = { serverId: candidate.id, pending: group, previousActiveServerId: previousActive };
    let accept!: (value: boolean) => void;
    let refuse!: (error: unknown) => void;
    // Acknowledged as soon as authority is durable; the tracked activation keeps the lock until the copy is done.
    const decision = new Promise<boolean>((resolve, reject) => { accept = resolve; refuse = reject; });
    decision.catch(() => {});
    const activation = (async () => {
      try {
        // Record the new server and its journal before authority. Missing/mismatched ledgers fail closed on restart.
        await this.persist();
        revalidate();
        authorityAttempted = true;
        await new OwnershipLedger(candidate.ledgerFile, this.identity.fingerprint).acceptTransfer(offer, authenticatedSource, snapshot.id);
        // The acceptance is durable; the journal is spent.
        this.saved.activation = null;
        await this.persist();
        this.log('Accepted ownership of ' + snapshot.id + ' as a new library server. Existing worlds were not changed. Installing the server folder from the verified local copy; configure a local launch profile and approve executable/mod trust before starting.');
      } catch (error) {
        if (!authorityAttempted) {
          this.saved.servers = this.saved.servers.filter((entry) => entry !== candidate);
          this.saved.activeServerId = previousActive;
          this.saved.pendingGroups = previousPending;
          this.saved.activation = null;
          await this.persist();
        } else this.log('Ownership acceptance may have committed; the new server entry is retained for explicit reconciliation.');
        refuse(error);
        throw error;
      }
      // Ownership is durable, so the acknowledgement can go out now. Only the (potentially very slow) copy is left.
      accept(true);
      await afterAck(() => this.installOnce(candidate));
    })();
    activation.catch(() => {});
    track(activation);
    return decision;
  }

  async close(): Promise<void> {
    this.closing = true;
    this.cancelCountdown();
    clearInterval(this.disbandTimer); this.disbandTimer = undefined;
    clearInterval(this.handbackTimer); this.handbackTimer = undefined;
    if (this.handbackRun) await this.handbackRun;
    if (this.busy) { this.resumeAfterRefusedClose(); throw new Error('An operation is in progress; wait before closing'); }
    this.cancelPendingCrashRestart();
    clearInterval(this.scheduleTimer); this.scheduleTimer = undefined;
    if (this.scheduleTick) await this.scheduleTick;
    try {
      await this.closeGameGateway();
      if (this.process?.pid) await this.stopServer();
      else {
        // An earlier Quit stopped a group world but couldn't hand it to the always-on PC. Retry that hand-off now;
        // closing quietly would strand the session's progress on this PC.
        const pending = this.unpublishedOnQuit;
        if (pending && this.saved.servers.some(entry => entry.id === pending)) {
          await this.operation('stopServer', () => this.onServer(pending, () => this.stopServerInsideOperation()));
        }
      }
      this.unpublishedOnQuit = undefined;
    } catch (error) {
      if ((error as { code?: string })?.code === GROUP_PUBLISH_PENDING) this.unpublishedOnQuit ??= this.activeServer()?.id;
      this.resumeAfterRefusedClose();
      throw error;
    }
    await this.stopGroupSharedAddress().catch(() => undefined);
    if (this.listener) { await this.listener.close(); this.listener = undefined; }
    this.closeGroupHostSession();
    clearTimeout(this.hostStatsTimer); this.hostStatsTimer = undefined; this.hostStatsWantedUntil = 0; this.hostStatsRunning = false;
    if (this.installs.size) await Promise.allSettled([...this.installs.values()]);
    this.opened = false;
  }
}

/** "Clumps", "Clumps and Fabric API", "Clumps, Fabric API and 3 more". */
function joinTitles(names: readonly string[]): string {
  const unique = [...new Set(names.filter(Boolean))];
  if (unique.length <= 2) return unique.join(' and ');
  return `${unique.slice(0, 2).join(', ')} and ${unique.length - 2} more`;
}
