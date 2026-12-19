// In-app updates for the desktop app (Windows packaged, Linux packaged, and Linux source-checkout installs).
//
// Flow:
// - Packaged Windows / Linux: check the project's official GitHub releases for the newest non-draft release
//   with a matching platform package, download it into the profile, verify its published SHA-256, extract it
//   with path-traversal checks, and launch a detached apply script that waits for this app to exit, mirrors
//   the staged files over the install folder, and relaunches the app.
// - Linux source checkout (e.g. installed via tools/install-linux-launcher.sh): check official GitHub releases
//   for the newest non-draft semver tag, verify the tag's authoritative commit SHA from the GitHub API, fetch
//   and verify that exact commit in the local git checkout (refusing dirty working trees), and launch a detached
//   bash script that waits for exit, checks out the verified tag, rebuilds (with automatic rollback on failure),
//   and relaunches SeedHost.
//
// Everything network-facing is deliberately narrow: HTTPS only (or one explicit test origin), no URL
// credentials/ports/queries/hashes, bounded response sizes, manual redirects with every hop re-validated
// against the allowed hosts, and cryptographic integrity verified before anything is staged. Nothing is
// replaced while the app is open; the swap happens only after the app has fully exited.
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { checkInstallFolder } from './install-folder-guard.js';
import { windowsPowerShellPath } from './windows-probe.js';

export const UPDATE_REPO = 'seedhost/seedhost';
const RELEASES_ORIGIN = 'https://api.github.com';
const METADATA_HOSTS = ['api.github.com'];
const ASSET_HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];
const MAX_METADATA_BYTES = 1024 * 1024;
const MAX_CHECKSUM_BYTES = 64 * 1024;
const MAX_PACKAGE_BYTES = 512 * 1024 * 1024;
const SAFE_TAG_RE = /^v?\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z][0-9A-Za-z.-]{0,63})?$/;
const SHA1_RE = /^[0-9a-f]{40}$/i;

export type UpdateInstallMode = 'package' | 'source' | 'unsupported';

export interface UpdaterOptions {
  /** Directory that holds downloaded/staged updates (inside the profile). */
  root: string;
  currentVersion: string;
  packaged: boolean;
  platform: NodeJS.Platform;
  arch: string;
  /** Test-only origin override; when set, every URL (and redirect) must stay on this exact origin. */
  apiOrigin?: string;
  repo?: string;
  /** Executable to replace/relaunch; defaults to the running app. Injectable for tests. */
  executablePath?: string;
  /** Process id the apply script must wait for before swapping; defaults to this process. */
  waitPid?: number;
  /** Isolated profile folder to hand back to the relaunched app (never set for the normal profile). */
  profileRoot?: string;
  /** Local git repository root for an unpackaged Linux source-checkout install. */
  sourceRoot?: string;
  /** Optional launcher command (e.g. ~/.local/bin/seedhost) to invoke when relaunching on Linux. */
  relaunchCommand?: string;
  /** Test-only git remote URL override for source-checkout fetch tests. */
  gitRemoteUrl?: string;
  /** How long a package download may receive no data before it gives up. Test-only override; default 60 s. */
  downloadStallMs?: number;
  /** Optional pinned Ed25519 SPKI public key (PEM) for verifying SHA256SUMS.txt.sig before installing. */
  releasePublicKeyPem?: string;
  /** Whether to consider prerelease builds; defaults to false on stable >=1.0.0 builds and true on prerelease/0.x builds. */
  allowPrerelease?: boolean;
}
export interface UpdateAssetRef { name: string; url: string; size: number; }
export interface UpdateCandidate {
  version: string;
  tag: string;
  notes: string;
  publishedAt: string;
  asset: UpdateAssetRef | null;
  checksum: UpdateAssetRef | null;
  checksumSignature?: UpdateAssetRef | null;
  mode?: 'package' | 'source';
}
export interface UpdateStaged {
  version: string;
  tag: string;
  directory: string;
  payloadRoot: string;
  mode?: 'package' | 'source';
  commitSha?: string;
  needsNpmInstall?: boolean;
}
export interface UpdaterStatus {
  current: string;
  packaged: boolean;
  platform: string;
  installMode: UpdateInstallMode;
  canInstall: boolean;
  checkedAt: string | null;
  latest: UpdateCandidate | null;
  upToDate: boolean;
  error: string | null;
  busy: 'checking' | 'downloading' | null;
  downloading: { received: number; total: number } | null;
  staged: UpdateStaged | null;
}

/** Parse `1.2.3` / `1.2.3-alpha` / `1.2.3-alpha.2`; null when it is not a strict three-part version. */
export function parseVersion(value: string): { numbers: [number, number, number]; prerelease: string[] } | null {
  const match = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-([0-9A-Za-z][0-9A-Za-z.-]{0,63}))?$/.exec(value.trim());
  if (!match || match[1] === undefined || match[2] === undefined || match[3] === undefined) return null;
  const numbers: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (numbers.some((part) => !Number.isSafeInteger(part))) return null;
  return { numbers, prerelease: match[4] ? match[4].split('.') : [] };
}

/** Standard semver-ish ordering (prerelease < release, numeric identifiers sort below text). */
export function compareVersions(a: string, b: string): number | null {
  const left = parseVersion(a), right = parseVersion(b);
  if (!left || !right) return null;
  for (let index = 0; index < 3; index++) {
    const x = left.numbers[index] ?? 0, y = right.numbers[index] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  const l = left.prerelease, r = right.prerelease;
  if (l.length === 0 && r.length === 0) return 0;
  if (l.length === 0) return 1;
  if (r.length === 0) return -1;
  for (let index = 0; index < Math.max(l.length, r.length); index++) {
    const x = l[index], y = r[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNumeric = /^\d+$/.test(x), yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) { const xn = Number(x), yn = Number(y); if (xn !== yn) return xn < yn ? -1 : 1; continue; }
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** `v0.6.0-alpha` -> `0.6.0-alpha`; null when the tag is not a plain version. */
export function normalizeTag(tag: unknown): string | null {
  if (typeof tag !== 'string') return null;
  const version = tag.startsWith('v') ? tag.slice(1) : tag;
  return parseVersion(version) ? version : null;
}

export function packageNameFor(version: string, platform: NodeJS.Platform, arch: string): string | null {
  if (platform === 'win32' && arch === 'x64') return `SeedHost-${version}-win32-x64.zip`;
  if (platform === 'linux' && arch === 'x64') return `SeedHost-${version}-linux-x64.tar.gz`;
  return null;
}

function packageFallbackPattern(platform: NodeJS.Platform, arch: string): RegExp | null {
  if (platform === 'win32' && arch === 'x64') return /^SeedHost-.+-win32-x64\.zip$/;
  if (platform === 'linux' && arch === 'x64') return /^SeedHost-.+-linux-x64\.tar\.gz$/;
  return null;
}

export function resolveInstallMode(options: Pick<UpdaterOptions, 'platform' | 'arch' | 'packaged' | 'sourceRoot'>): UpdateInstallMode {
  if (options.packaged && packageNameFor('0.0.0', options.platform, options.arch)) return 'package';
  if (!options.packaged && options.platform === 'linux' && Boolean(options.sourceRoot)) return 'source';
  return 'unsupported';
}

interface ParsedRelease {
  version: string;
  tag: string;
  notes: string;
  publishedAt: string;
  prerelease: boolean;
  asset: UpdateAssetRef | null;
  checksum: UpdateAssetRef | null;
  checksumSignature: UpdateAssetRef | null;
  mode: 'package' | 'source';
}

function parseRelease(raw: unknown, platform: NodeJS.Platform, arch: string, mode: 'package' | 'source' = 'package'): ParsedRelease | null {
  if (!raw || typeof raw !== 'object') return null;
  const release = raw as Record<string, unknown>;
  if (release.draft === true) return null;
  const version = normalizeTag(release.tag_name);
  if (!version) return null;
  const tag = String(release.tag_name ?? version);
  if (!SAFE_TAG_RE.test(tag)) return null;
  const parsedVer = parseVersion(version);
  const prerelease = release.prerelease === true || (parsedVer?.prerelease.length ?? 0) > 0;
  const notes = typeof release.body === 'string' ? release.body.slice(0, 4000) : '';
  const publishedAt = typeof release.published_at === 'string' ? release.published_at : '';
  if (mode === 'source') {
    return { version, tag, notes, publishedAt, prerelease, asset: null, checksum: null, checksumSignature: null, mode: 'source' };
  }
  const expected = packageNameFor(version, platform, arch);
  const fallback = packageFallbackPattern(platform, arch);
  if (!expected || !fallback) return null;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const ref = (name: string): UpdateAssetRef | null => {
    const found = assets.find((entry) => {
      if (!entry || typeof entry !== 'object') return false;
      const asset = entry as Record<string, unknown>;
      return asset.name === name && typeof asset.browser_download_url === 'string' && Number.isSafeInteger(asset.size) && Number(asset.size) > 0;
    });
    if (!found) return null;
    const asset = found as Record<string, unknown>;
    return { name, url: asset.browser_download_url as string, size: Number(asset.size) };
  };
  const fallbackEntry = assets.find((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    const candidate = entry as Record<string, unknown>;
    return typeof candidate.name === 'string' && fallback.test(candidate.name)
      && (candidate.name.includes(version) || candidate.name.includes(`-${version}-`))
      && typeof candidate.browser_download_url === 'string' && Number.isSafeInteger(candidate.size) && Number(candidate.size) > 0;
  }) as Record<string, unknown> | undefined;
  const asset = ref(expected) ?? (fallbackEntry
    ? { name: fallbackEntry.name as string, url: fallbackEntry.browser_download_url as string, size: Number(fallbackEntry.size) }
    : null);
  if (!asset) return null;
  const checksum = ref('SHA256SUMS.txt') ?? ref(`${asset.name}.sha256`);
  const checksumSignature = checksum ? (ref(`${checksum.name}.sig`) ?? ref('SHA256SUMS.txt.sig')) : null;
  return { version, tag, notes, publishedAt, prerelease, asset, checksum, checksumSignature, mode: 'package' };
}

/** Newest non-draft release that is newer than `currentVersion` and matches the requested mode/platform/channel. */
export function selectUpdate(
  releases: unknown,
  currentVersion: string,
  platform: NodeJS.Platform,
  arch: string,
  options?: { mode?: 'package' | 'source'; allowPrerelease?: boolean },
): UpdateCandidate | null {
  if (!Array.isArray(releases)) return null;
  const mode = options?.mode ?? 'package';
  const currentParsed = parseVersion(currentVersion);
  const isStableChannel = currentParsed !== null && currentParsed.numbers[0] >= 1 && currentParsed.prerelease.length === 0;
  const allowPrerelease = options?.allowPrerelease ?? !isStableChannel;
  let best: ParsedRelease | null = null;
  for (const raw of releases) {
    const parsed = parseRelease(raw, platform, arch, mode);
    if (!parsed) continue;
    if (!allowPrerelease && parsed.prerelease) continue;
    const order = compareVersions(parsed.version, currentVersion);
    if (order === null || order <= 0) continue;
    if (!best || (compareVersions(parsed.version, best.version) ?? 0) > 0) best = parsed;
  }
  if (!best) return null;
  return {
    version: best.version,
    tag: best.tag,
    notes: best.notes,
    publishedAt: best.publishedAt,
    asset: best.asset,
    checksum: best.checksum,
    ...(best.checksumSignature ? { checksumSignature: best.checksumSignature } : {}),
    mode: best.mode,
  };
}

/** The Windows apply script executed after the app exits. Fixed content; all paths arrive as -File parameters. */
export const APPLY_UPDATE_SCRIPT = `param(
  [Parameter(Mandatory=$true)][int]$WaitPid,
  [Parameter(Mandatory=$true)][string]$Source,
  [Parameter(Mandatory=$true)][string]$Target,
  [Parameter(Mandatory=$true)][string]$Exe,
  [string]$CleanupDir = '',
  [string]$ProfileRoot = '',
  [string]$LogFile = ''
)
$log = if ($LogFile) { $LogFile } else { Join-Path ([System.IO.Path]::GetTempPath()) ("seedhost-update-apply-" + $WaitPid + ".log") }
$logDir = Split-Path -Parent $log
if ($logDir) { New-Item -ItemType Directory -Path $logDir -Force -ErrorAction SilentlyContinue | Out-Null }
function Write-Log([string]$message) { Add-Content -LiteralPath $log -Value ((Get-Date -Format o) + ' ' + $message) -ErrorAction SilentlyContinue }
function Format-WinArg([string]$Value) {
  $escaped = [regex]::Replace($Value, '(\\\\*)"', '$1$1\\"')
  $escaped = [regex]::Replace($escaped, '(\\\\+)$', '$1$1')
  return '"' + $escaped + '"'
}
function Start-Relaunch([string]$Path, [string]$WorkDir, [string[]]$ExtraArgs) {
  $isExe = $Path -match '\\.exe$'
  for ($attempt = 1; $attempt -le 4; $attempt++) {
    try {
      $params = @{ FilePath = $Path; WorkingDirectory = $WorkDir; WindowStyle = 'Normal'; PassThru = $true }
      if ($isExe -and $ExtraArgs -and $ExtraArgs.Count -gt 0) { $params.ArgumentList = $ExtraArgs }
      $proc = Start-Process @params
      if (-not $isExe) {
        Write-Log ("relaunched pid=" + $proc.Id + " attempt=" + $attempt)
        return $true
      }
      Start-Sleep -Milliseconds 1500
      if (-not $proc.HasExited) {
        Write-Log ("relaunched pid=" + $proc.Id + " attempt=" + $attempt)
        return $true
      }
      Write-Log ("relaunch exited early (code=" + $proc.ExitCode + ", attempt=" + $attempt + "); retrying")
    } catch {
      Write-Log ("relaunch attempt " + $attempt + " failed: " + $_.Exception.Message)
    }
    Start-Sleep -Milliseconds 1500
  }
  return $false
}
Write-Log ("starting; source=" + $Source + " target=" + $Target + " exe=" + $Exe)
$deadline = (Get-Date).AddSeconds(180)
while ($true) {
  if (-not (Get-Process -Id $WaitPid -ErrorAction SilentlyContinue)) { break }
  if ((Get-Date) -gt $deadline) { Write-Log 'timed out waiting for the app to exit; nothing was changed'; exit 1 }
  Start-Sleep -Milliseconds 300
}
# Wait briefly for Electron helper processes (GPU, renderer, network service) inside $Target to finish exiting
# so files and Chromium's single-instance lock are completely released before mirroring and relaunching.
$targetPrefix = ([System.IO.Path]::GetFullPath($Target)).TrimEnd('\\') + '\\'
$childDeadline = (Get-Date).AddSeconds(15)
while ((Get-Date) -lt $childDeadline) {
  $remaining = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $p = $null; try { $p = $_.Path } catch {}
    $p -and $p.StartsWith($targetPrefix, [System.StringComparison]::OrdinalIgnoreCase)
  })
  if ($remaining.Count -eq 0) { break }
  Start-Sleep -Milliseconds 300
}
Start-Sleep -Milliseconds 500
$robocopyExe = Join-Path ($env:SystemRoot) 'System32\\robocopy.exe'
if (-not (Test-Path -LiteralPath $robocopyExe)) { $robocopyExe = 'robocopy.exe' }
$backup = $null
try {
  if (-not (Test-Path -LiteralPath (Join-Path $Source 'SeedHost.exe'))) { throw 'the staged update is missing SeedHost.exe' }
  $targetFull = ([System.IO.Path]::GetFullPath($Target)).TrimEnd('\\')
  $parentDir = Split-Path -Parent $targetFull
  $leafName = Split-Path -Leaf $targetFull
  if ($parentDir -and $leafName) {
    $backup = Join-Path $parentDir ('.' + $leafName + '.update-backup-' + $WaitPid)
    if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue }
    $null = & $robocopyExe $Target $backup /MIR /R:4 /W:1 /NFL /NDL /NJH /NJS /NP
    $backupCode = $LASTEXITCODE
    Write-Log ("backup robocopy exit " + $backupCode)
    if ($backupCode -ge 8) {
      Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue
      $backup = $null
      throw ("could not back up the current installation (robocopy exit " + $backupCode + ")")
    }
  }
  $result = & $robocopyExe $Source $Target /MIR /R:8 /W:1 /NFL /NDL /NJH /NJS /NP
  $code = $LASTEXITCODE
  Write-Log ("robocopy exit " + $code)
  if ($code -ge 8) {
    if ($backup -and (Test-Path -LiteralPath $backup)) {
      Write-Log 'robocopy failed; restoring previous installation from backup'
      $null = & $robocopyExe $backup $Target /MIR /R:8 /W:1 /NFL /NDL /NJH /NJS /NP
      $restoreCode = $LASTEXITCODE
      Write-Log ("restore robocopy exit " + $restoreCode)
      if ($restoreCode -lt 8) { Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue }
    }
    throw ("robocopy failed with exit " + $code)
  }
  if ($backup -and (Test-Path -LiteralPath $backup)) {
    Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue
  }
  $relaunchArgs = @('--updated')
  if ($ProfileRoot) { $relaunchArgs += (Format-WinArg ('--profile-root=' + $ProfileRoot)) }
  if (-not (Start-Relaunch -Path $Exe -WorkDir $Target -ExtraArgs $relaunchArgs)) {
    Write-Log 'relaunch did not stay running after retries'
  }
  if ($CleanupDir -and (Test-Path -LiteralPath $CleanupDir)) {
    Start-Sleep -Seconds 4
    Remove-Item -LiteralPath $CleanupDir -Recurse -Force -ErrorAction SilentlyContinue
  }
} catch {
  Write-Log ("failed: " + $_.Exception.Message)
  # Never report success or switch profiles on a failed apply.
  $fallbackArgs = @('--update-failed')
  if ($ProfileRoot) { $fallbackArgs += (Format-WinArg ('--profile-root=' + $ProfileRoot)) }
  [void](Start-Relaunch -Path $Exe -WorkDir $Target -ExtraArgs $fallbackArgs)
}
`;

/** The Linux packaged apply script executed after the app exits. Fixed LF content; paths arrive as positional arguments. */
export const APPLY_LINUX_UPDATE_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail
trap '' HUP
WAIT_PID="$1"
SOURCE="$2"
TARGET="$3"
EXE="$4"
CLEANUP_DIR="\${5:-}"
PROFILE_ROOT="\${6:-}"
RELAUNCH_CMD="\${7:-}"
LOG_FILE="\${8:-}"

if [ -n "$LOG_FILE" ]; then
  mkdir -p "$(dirname "$LOG_FILE")" 2>/dev/null || true
  LOG="$LOG_FILE"
else
  LOG="\${TMPDIR:-/tmp}/seedhost-update-apply-\${WAIT_PID}.log"
fi
log() { printf '%s %s\\n' "$(date -Is 2>/dev/null || date)" "$1" >> "$LOG" 2>/dev/null || true; }
log "starting; source=$SOURCE target=$TARGET exe=$EXE"

deadline=$((SECONDS + 180))
while kill -0 "$WAIT_PID" 2>/dev/null; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    log "timed out waiting for app pid $WAIT_PID to exit; nothing was changed"
    exit 1
  fi
  sleep 0.3
done

target_real="$(readlink -f "$TARGET" 2>/dev/null || printf '%s' "$TARGET")"
target_prefix="\${target_real%/}/"
child_deadline=$((SECONDS + 15))
while [ "$SECONDS" -lt "$child_deadline" ]; do
  remaining=0
  for proc_exe in /proc/[0-9]*/exe; do
    [ -e "$proc_exe" ] || continue
    pid_dir="\${proc_exe%/exe}"
    pid="\${pid_dir#/proc/}"
    [ "$pid" = "$$" ] && continue
    link="$(readlink -f "$proc_exe" 2>/dev/null || true)"
    case "$link" in
      "\${target_prefix}"*) remaining=1; break ;;
    esac
  done
  [ "$remaining" -eq 0 ] && break
  sleep 0.3
done
sleep 0.5

# $1 is --updated after a clean apply and --update-failed otherwise, so the app never reports a failed update as done.
relaunch() {
  local outcome="\${1:---update-failed}"
  local cmd="$EXE"
  local -a args=()
  if [ -n "$RELAUNCH_CMD" ] && [ -x "$RELAUNCH_CMD" ]; then
    cmd="$RELAUNCH_CMD"
  elif [ -x "$TARGET/seedhost-launch.sh" ]; then
    cmd="$TARGET/seedhost-launch.sh"
  else
    args+=(--password-store=gnome-libsecret)
  fi
  args+=("$outcome")
  if [ -n "$PROFILE_ROOT" ]; then
    args+=("--profile-root=$PROFILE_ROOT")
  fi
  local attempt
  for attempt in 1 2 3 4; do
    nohup "$cmd" "\${args[@]}" >/dev/null 2>&1 </dev/null &
    local child=$!
    sleep 1.5
    if kill -0 "$child" 2>/dev/null; then
      log "relaunched pid=$child attempt=$attempt cmd=$cmd"
      return 0
    fi
    local rc=0
    wait "$child" 2>/dev/null || rc=$?
    log "relaunch exited early (code=$rc, attempt=$attempt); retrying"
    sleep 1.5
  done
  log "relaunch did not stay running after retries"
  return 1
}

fix_modes() {
  local dir="$1"
  chmod +x "$dir/SeedHost" 2>/dev/null || true
  local item
  for item in seedhost-launch.sh install-launcher.sh chrome-sandbox chrome_crashpad_handler; do
    [ -f "$dir/$item" ] && chmod +x "$dir/$item" 2>/dev/null || true
  done
}

apply_files() {
  [ -f "$SOURCE/SeedHost" ] || { log "staged update is missing SeedHost"; return 1; }
  fix_modes "$SOURCE"
  local parent base staging backup
  parent="$(dirname "$target_real")"
  base="$(basename "$target_real")"
  staging="$parent/.\${base}.update-new.$$"
  backup="$parent/.\${base}.update-old.$$"
  rm -rf "$staging" "$backup"
  if command -v rsync >/dev/null 2>&1; then
    mkdir -p "$staging" || { log "could not create staging directory"; return 1; }
    rsync -a --delete "$SOURCE/" "$staging/" || { rm -rf "$staging" 2>/dev/null || true; log "rsync failed to copy the update"; return 1; }
  else
    cp -a "$SOURCE" "$staging" || { rm -rf "$staging" 2>/dev/null || true; log "copying the update failed"; return 1; }
  fi
  mv "$target_real" "$backup" || { rm -rf "$staging" 2>/dev/null || true; log "could not set the old app aside"; return 1; }
  if ! mv "$staging" "$target_real"; then
    mv "$backup" "$target_real" 2>/dev/null || true
    rm -rf "$staging" 2>/dev/null || true
    log "could not move updated app into place; restored previous version"
    return 1
  fi
  rm -rf "$backup" 2>/dev/null || true
  fix_modes "$target_real"
}

if apply_files; then
  log "files updated cleanly"
  relaunch --updated || true
  if [ -n "$CLEANUP_DIR" ] && [ -d "$CLEANUP_DIR" ]; then
    sleep 4
    rm -rf "$CLEANUP_DIR" 2>/dev/null || true
  fi
else
  log "failed to apply update; relaunching existing app"
  relaunch --update-failed || true
  exit 1
fi
`.replace(/\r\n/g, '\n');

/** The Linux source-checkout apply script executed after the app exits. Checks out the verified tag, rebuilds, rolls back on failure, and relaunches. */
export const APPLY_LINUX_SOURCE_UPDATE_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail
trap '' HUP
WAIT_PID="$1"
SOURCE_ROOT="$2"
TAG="$3"
COMMIT_SHA="$4"
NEEDS_NPM="$5"
ELECTRON_BIN="$6"
CLEANUP_DIR="\${7:-}"
PROFILE_ROOT="\${8:-}"
RELAUNCH_CMD="\${9:-}"
NODE_BIN="\${10:-}"
LOG_FILE="\${11:-}"

if [ -n "$LOG_FILE" ]; then
  mkdir -p "$(dirname "$LOG_FILE")" 2>/dev/null || true
  LOG="$LOG_FILE"
else
  LOG="\${TMPDIR:-/tmp}/seedhost-update-apply-\${WAIT_PID}.log"
fi
log() { printf '%s %s\\n' "$(date -Is 2>/dev/null || date)" "$1" >> "$LOG" 2>/dev/null || true; }
log "starting source update; repo=$SOURCE_ROOT tag=$TAG commit=$COMMIT_SHA needs_npm=$NEEDS_NPM"

if [ -n "$NODE_BIN" ] && [ -x "$NODE_BIN" ]; then
  export PATH="$(dirname "$NODE_BIN"):$PATH"
elif [ -x "\${HOME:-}/.local/share/mise/installs/node/latest/bin/node" ]; then
  export PATH="\${HOME}/.local/share/mise/installs/node/latest/bin:$PATH"
fi

deadline=$((SECONDS + 180))
while kill -0 "$WAIT_PID" 2>/dev/null; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    log "timed out waiting for app pid $WAIT_PID to exit; nothing was changed"
    exit 1
  fi
  sleep 0.3
done

repo_real="$(readlink -f "$SOURCE_ROOT" 2>/dev/null || printf '%s' "$SOURCE_ROOT")"
repo_prefix="\${repo_real%/}/"
child_deadline=$((SECONDS + 15))
while [ "$SECONDS" -lt "$child_deadline" ]; do
  remaining=0
  for proc_exe in /proc/[0-9]*/exe; do
    [ -e "$proc_exe" ] || continue
    pid_dir="\${proc_exe%/exe}"
    pid="\${pid_dir#/proc/}"
    [ "$pid" = "$$" ] && continue
    link="$(readlink -f "$proc_exe" 2>/dev/null || true)"
    case "$link" in
      "\${repo_prefix}"*) remaining=1; break ;;
    esac
  done
  [ "$remaining" -eq 0 ] && break
  sleep 0.3
done
sleep 0.5

# $1 is --updated after a clean apply and --update-failed otherwise, so the app never reports a failed update as done.
relaunch() {
  local outcome="\${1:---update-failed}"
  local -a cmd=()
  if [ -n "$RELAUNCH_CMD" ] && [ -x "$RELAUNCH_CMD" ]; then
    cmd=("$RELAUNCH_CMD")
  elif [ -x "$ELECTRON_BIN" ]; then
    cmd=("$ELECTRON_BIN" --password-store=gnome-libsecret "$SOURCE_ROOT/dist/apps/desktop/main.js")
  else
    cmd=("$SOURCE_ROOT/node_modules/electron/dist/electron" --password-store=gnome-libsecret "$SOURCE_ROOT/dist/apps/desktop/main.js")
  fi
  cmd+=("$outcome")
  if [ -n "$PROFILE_ROOT" ]; then
    cmd+=("--profile-root=$PROFILE_ROOT")
  fi
  local attempt
  for attempt in 1 2 3 4; do
    cd "$SOURCE_ROOT"
    nohup "\${cmd[@]}" >/dev/null 2>&1 </dev/null &
    local child=$!
    sleep 1.5
    if kill -0 "$child" 2>/dev/null; then
      log "relaunched pid=$child attempt=$attempt cmd=\${cmd[0]}"
      return 0
    fi
    local rc=0
    wait "$child" 2>/dev/null || rc=$?
    log "relaunch exited early (code=$rc, attempt=$attempt); retrying"
    sleep 1.5
  done
  log "relaunch did not stay running after retries"
  return 1
}

cd "$SOURCE_ROOT"
PREV_HEAD="$(git rev-parse HEAD)"
PREV_BRANCH="$(git symbolic-ref --short -q HEAD || true)"
DIST_BACKUP=""
NM_BACKUP=""

rollback() {
  log "rolling back to \${PREV_BRANCH:-$PREV_HEAD}"
  git checkout --quiet "\${PREV_BRANCH:-$PREV_HEAD}" 2>>"$LOG" || git checkout --quiet "$PREV_HEAD" 2>>"$LOG" || true
  if [ -n "$NM_BACKUP" ] && [ -d "$NM_BACKUP" ]; then
    rm -rf "$SOURCE_ROOT/node_modules" 2>/dev/null || true
    mv "$NM_BACKUP" "$SOURCE_ROOT/node_modules" 2>>"$LOG" || true
    NM_BACKUP=""
  fi
  if [ -n "$DIST_BACKUP" ] && [ -d "$DIST_BACKUP" ]; then
    rm -rf "$SOURCE_ROOT/dist" 2>/dev/null || true
    mv "$DIST_BACKUP" "$SOURCE_ROOT/dist" 2>>"$LOG" || true
    DIST_BACKUP=""
  elif [ -f node_modules/typescript/bin/tsc ]; then
    node node_modules/typescript/bin/tsc -p tsconfig.json >>"$LOG" 2>&1 || true
  fi
}

apply_source() {
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    log "refusing update: repository has uncommitted tracked changes"
    return 1
  fi
  local actual_sha
  actual_sha="$(git rev-parse "\${TAG}^{commit}")"
  if [ "\${actual_sha,,}" != "\${COMMIT_SHA,,}" ]; then
    log "refusing update: tag $TAG resolves to $actual_sha, expected $COMMIT_SHA"
    return 1
  fi
  # Called from an if, where set -e is off: every step must fail the apply on its own.
  git checkout --quiet "$TAG" >>"$LOG" 2>&1 || { log "git checkout of $TAG failed"; return 1; }
  if [ "$NEEDS_NPM" = "1" ]; then
    log "package-lock.json changed; backing up node_modules and running npm ci --ignore-scripts"
    if [ -d "$SOURCE_ROOT/node_modules" ]; then
      NM_BACKUP="$SOURCE_ROOT/.seedhost-update-nm-backup.$$"
      rm -rf "$NM_BACKUP" 2>/dev/null || true
      mv "$SOURCE_ROOT/node_modules" "$NM_BACKUP" || { NM_BACKUP=""; log "could not back up node_modules"; return 1; }
    fi
    npm ci --ignore-scripts >>"$LOG" 2>&1 || { log "npm ci failed"; return 1; }
    if [ -f node_modules/electron/install.js ]; then
      node node_modules/electron/install.js >>"$LOG" 2>&1 || { log "electron install failed"; return 1; }
    fi
  fi
  log "building TypeScript sources"
  if [ -d "$SOURCE_ROOT/dist" ]; then
    DIST_BACKUP="$SOURCE_ROOT/.seedhost-update-dist-backup.$$"
    rm -rf "$DIST_BACKUP" 2>/dev/null || true
    mv "$SOURCE_ROOT/dist" "$DIST_BACKUP" || { DIST_BACKUP=""; log "could not back up dist"; return 1; }
  fi
  node node_modules/typescript/bin/tsc -p tsconfig.json >>"$LOG" 2>&1 || { log "tsc build failed"; return 1; }
}

if apply_source; then
  [ -n "$DIST_BACKUP" ] && rm -rf "$DIST_BACKUP" 2>/dev/null || true
  [ -n "$NM_BACKUP" ] && rm -rf "$NM_BACKUP" 2>/dev/null || true
  log "source checkout updated to $TAG ($COMMIT_SHA)"
  relaunch --updated || true
  if [ -n "$CLEANUP_DIR" ] && [ -d "$CLEANUP_DIR" ]; then
    sleep 4
    rm -rf "$CLEANUP_DIR" 2>/dev/null || true
  fi
else
  log "source update failed; restoring previous version"
  rollback
  relaunch --update-failed || true
  exit 1
fi
`.replace(/\r\n/g, '\n');

function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

const MAX_COMMAND_BUFFER_BYTES = 16 * 1024 * 1024;

function runCommandAsync(
  command: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv; maxBuffer?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const maxBuffer = options.maxBuffer ?? MAX_COMMAND_BUFFER_BYTES;
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (err) reject(err);
      else resolve({ stdout, stderr });
    };
    const timer = options.timeoutMs
      ? setTimeout(() => {
          child.kill();
          finish(new Error(`${path.basename(command)} timed out`));
        }, options.timeoutMs)
      : null;
    const collect = (chunks: Buffer[]) => (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > maxBuffer) {
        child.kill();
        finish(new Error(`${path.basename(command)} output exceeded maxBuffer`));
        return;
      }
      chunks.push(buf);
    };
    child.stdout?.on('data', collect(stdoutChunks));
    child.stderr?.on('data', collect(stderrChunks));
    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      if (code === 0) finish();
      else {
        const stdout = Buffer.concat(stdoutChunks).toString('utf8');
        const stderr = Buffer.concat(stderrChunks).toString('utf8');
        const detail = stderr.trim().split(/\r?\n/).find(Boolean) || stdout.trim().split(/\r?\n/).find(Boolean) || `exit ${code}`;
        finish(new Error(`${path.basename(command)} failed: ${detail}`));
      }
    });
  });
}

function windowsTarExe(): string {
  const raw = process.env.SystemRoot || 'C:\\Windows';
  const root = path.win32.resolve(raw);
  if (!/^[A-Za-z]:\\/i.test(root)) throw new Error('Windows SystemRoot must be on a local drive');
  return path.win32.join(root, 'System32', 'tar.exe');
}

async function isOrdinaryFile(filePath: string): Promise<boolean> {
  try {
    const st = await lstat(filePath);
    return st.isFile() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

function assertSafeTarEntries(listing: string): void {
  const lines = listing.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) throw new Error('The update archive is empty');
  for (const entry of lines) {
    if (entry.includes('\0')) throw new Error('The update archive contains an invalid path');
    const normalized = entry.replaceAll('\\', '/');
    if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
      throw new Error('The update archive contains an unsafe absolute path');
    }
    const parts = normalized.split('/');
    if (parts.includes('..')) {
      throw new Error('The update archive contains an unsafe parent path');
    }
  }
}

function assertSafeTarVerboseEntries(listing: string): void {
  const lines = listing.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) throw new Error('The update archive is empty');
  for (const line of lines) {
    if (!/^[-d][rwxstST-]{9}/.test(line)) {
      throw new Error('The update archive contains an unsupported link or special file');
    }
  }
}

async function detectLinuxRelaunchCommand(sourceRoot: string, configured?: string): Promise<string> {
  if (configured && existsSync(configured)) return configured;
  const xdgBin = process.env.XDG_BIN_HOME || path.join(os.homedir(), '.local', 'bin');
  const candidate = path.join(xdgBin, 'seedhost');
  try {
    const content = await readFile(candidate, 'utf8');
    if (content.includes(sourceRoot)) return candidate;
  } catch { /* no user launcher or unreadable */ }
  return '';
}

function detectLinuxNodeBinary(): string {
  const candidates = [
    process.env.SEEDHOST_NODE ?? '',
    path.join(os.homedir(), '.local', 'share', 'mise', 'installs', 'node', 'latest', 'bin', 'node'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return '';
}

export class Updater {
  private readonly options: UpdaterOptions;
  private readonly state: UpdaterStatus;

  constructor(options: UpdaterOptions) {
    this.options = options;
    // Validate any configured apiOrigin up front (must be numeric loopback only).
    this.testOrigin();
    const installMode = resolveInstallMode(options);
    this.state = {
      current: options.currentVersion,
      packaged: options.packaged,
      platform: options.platform,
      installMode,
      canInstall: installMode !== 'unsupported',
      checkedAt: null,
      latest: null,
      upToDate: false,
      error: null,
      busy: null,
      downloading: null,
      staged: null,
    };
  }

  status(): UpdaterStatus {
    return {
      ...this.state,
      latest: this.state.latest ? { ...this.state.latest } : null,
      downloading: this.state.downloading ? { ...this.state.downloading } : null,
      staged: this.state.staged ? { ...this.state.staged } : null,
    };
  }

  private selectionMode(): 'package' | 'source' {
    return this.state.installMode === 'source' ? 'source' : 'package';
  }

  private testOrigin(): string | null {
    const raw = this.options.apiOrigin;
    if (!raw) return null;
    let url: URL;
    try { url = new URL(raw); }
    catch { throw new Error('Update test origin must be a valid numeric loopback URL (127.0.0.1 or [::1])'); }
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:')
      || !['127.0.0.1', '[::1]'].includes(url.hostname)
      || url.username
      || url.password
      || (url.pathname !== '/' && url.pathname !== '')
      || url.search
      || url.hash
    ) {
      throw new Error('Update test origin must be an explicit numeric loopback URL (127.0.0.1 or [::1])');
    }
    return url.origin;
  }

  private assertUrl(raw: string, hosts: string[], allowQuery = false): URL {
    const url = new URL(raw);
    const test = this.testOrigin();
    // Download hops may carry GitHub's signed CDN parameters; API requests and everything else may not.
    if (url.username || url.password || url.hash || (!allowQuery && url.search)) throw new Error('Update URL is not an allowed endpoint');
    if (test) { if (url.origin !== test) throw new Error('Update URL left the allowed test origin'); return url; }
    if (url.protocol !== 'https:' || url.port !== '' || !hosts.includes(url.hostname)) throw new Error('Update URL is not an allowed endpoint');
    return url;
  }

  private headless(): string[] { return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass']; }

  private gitEnv(): NodeJS.ProcessEnv {
    return { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  }

  private async readBounded(raw: string, hosts: string[], maxBytes: number, accept: string, allowQuery = false): Promise<Buffer> {
    let url = this.assertUrl(raw, hosts, allowQuery);
    for (let hop = 0; hop < 4; hop++) {
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30000), headers: { 'User-Agent': 'SeedHost-Updater', Accept: accept } });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => undefined);
        if (!location) throw new Error('An update redirect is missing its destination');
        url = this.assertUrl(new URL(location, url).href, hosts, allowQuery);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`The update service answered ${response.status}`);
      }
      const length = Number(response.headers.get('content-length') ?? '0');
      if (Number.isFinite(length) && length > maxBytes) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error('The update response is larger than expected');
      }
      if (!response.body) return Buffer.alloc(0);
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          total += chunk.value.byteLength;
          if (total > maxBytes) throw new Error('The update response is larger than expected');
          chunks.push(chunk.value);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      return Buffer.concat(chunks, total);
    }
    throw new Error('The update download redirected too many times');
  }

  private async streamToFile(raw: string, destination: string, expectedSize: number, onProgress: (received: number) => void): Promise<void> {
    let url = this.assertUrl(raw, ASSET_HOSTS, true);
    // Judge the download by progress, not total time: a release is well over 100 MB, so any fixed limit fails slow
    // connections. Abort only when no response or data arrives for the whole stall window.
    const stallMs = this.options.downloadStallMs ?? 60_000;
    const controller = new AbortController();
    let stalled = false;
    let stallTimer: NodeJS.Timeout | undefined;
    const armStall = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => { stalled = true; controller.abort(); }, stallMs);
      stallTimer.unref?.();
    };
    try {
      armStall();
      await this.streamToFileWith(url, destination, expectedSize, onProgress, controller.signal, armStall);
    } catch (error) {
      if (stalled) throw new Error(`The update download stopped receiving data for ${Math.round(stallMs / 1000)} seconds. Check your internet connection and try again.`);
      throw error;
    } finally {
      clearTimeout(stallTimer);
    }
  }

  private async streamToFileWith(url: URL, destination: string, expectedSize: number, onProgress: (received: number) => void, signal: AbortSignal, progressed: () => void): Promise<void> {
    let response: Response | null = null;
    for (let hop = 0; hop < 4 && !response; hop++) {
      const candidate = await fetch(url, { redirect: 'manual', signal, headers: { 'User-Agent': 'SeedHost-Updater', Accept: 'application/octet-stream' } });
      progressed();
      if (candidate.status >= 300 && candidate.status < 400) {
        const location = candidate.headers.get('location');
        await candidate.body?.cancel().catch(() => undefined);
        if (!location) throw new Error('An update redirect is missing its destination');
        url = this.assertUrl(new URL(location, url).href, ASSET_HOSTS, true);
        continue;
      }
      response = candidate;
    }
    if (!response || !response.ok || !response.body) {
      await response?.body?.cancel().catch(() => undefined);
      throw new Error('The update package could not be downloaded');
    }
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared && declared !== expectedSize) {
      await response.body.cancel().catch(() => undefined);
      throw new Error('The update package size does not match the release metadata');
    }
    await rm(destination, { force: true });
    const handle = await open(destination, 'wx', 0o600);
    const reader = response.body.getReader();
    try {
      let received = 0, lastReport = 0;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        progressed();
        received += chunk.value.byteLength;
        if (received > MAX_PACKAGE_BYTES) throw new Error('The update package is larger than expected');
        let offset = 0;
        while (offset < chunk.value.byteLength) {
          const { bytesWritten } = await handle.write(chunk.value, offset, chunk.value.byteLength - offset);
          if (!bytesWritten) throw new Error('The update package could not be written to disk');
          offset += bytesWritten;
        }
        const now = Date.now();
        if (now - lastReport > 250) { lastReport = now; onProgress(received); }
      }
      onProgress(received);
      if (received !== expectedSize) throw new Error('The update package size does not match the release metadata');
      await handle.sync();
    } finally {
      await reader.cancel().catch(() => undefined);
      await handle.close();
    }
  }

  private async verifyChecksumSignature(checksumBytes: Buffer, candidate: UpdateCandidate): Promise<void> {
    const pem = this.options.releasePublicKeyPem;
    if (!pem) return;
    if (!candidate.checksumSignature) {
      throw new Error('The release has no SHA-256 checksum signature (SHA256SUMS.txt.sig); refusing to install it');
    }
    const sigRaw = await this.readBounded(candidate.checksumSignature.url, ASSET_HOSTS, 4096, 'application/octet-stream', true);
    let sigBytes: Buffer;
    if (sigRaw.length === 64) {
      sigBytes = sigRaw;
    } else {
      const trimmed = sigRaw.toString('utf8').trim();
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
        throw new Error('The update checksum signature is malformed; nothing was installed');
      }
      const decoded = Buffer.from(trimmed, 'base64');
      if (decoded.length !== 64) {
        throw new Error('The update checksum signature is malformed; nothing was installed');
      }
      sigBytes = decoded;
    }
    const publicKey = createPublicKey(pem);
    if (publicKey.asymmetricKeyType !== 'ed25519') {
      throw new Error('Configured release signing key must be Ed25519');
    }
    const ok = cryptoVerify(null, checksumBytes, publicKey, sigBytes);
    if (!ok) {
      throw new Error('The update checksum signature failed verification; nothing was installed');
    }
  }

  private async expectedDigest(candidate: UpdateCandidate): Promise<string | null> {
    if (!candidate.checksum || !candidate.asset) return null;
    const body = await this.readBounded(candidate.checksum.url, ASSET_HOSTS, MAX_CHECKSUM_BYTES, 'text/plain', true);
    await this.verifyChecksumSignature(body, candidate);
    const text = body.toString('utf8');
    const zipName = path.basename(new URL(candidate.asset.url).pathname);
    if (/^[a-f0-9]{64}$/i.test(text.trim())) return text.trim().toLowerCase();
    for (const line of text.split(/\r?\n/)) {
      const match = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim());
      if (match && match[1] !== undefined && match[2] !== undefined) {
        const name = match[2].trim();
        if (name === candidate.asset.name || name === zipName || path.basename(name) === zipName) return match[1].toLowerCase();
      }
    }
    return null;
  }

  private async extract(archive: string, destination: string): Promise<string | null> {
    if (this.options.platform === 'win32') {
      const tarExe = windowsTarExe();
      const { stdout: listing } = await runCommandAsync(tarExe, ['-tf', archive], { timeoutMs: 60000 });
      assertSafeTarEntries(listing);
      const { stdout: verbose } = await runCommandAsync(tarExe, ['-tvf', archive], { timeoutMs: 60000 });
      assertSafeTarVerboseEntries(verbose);
      await mkdir(destination, { recursive: true });
      await runCommandAsync(tarExe, ['-xf', archive, '-C', destination], { timeoutMs: 180000 });
      if (await isOrdinaryFile(path.join(destination, 'SeedHost.exe'))) return destination;
      const entries = await readdir(destination, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const root = path.join(destination, entry.name);
        if (await isOrdinaryFile(path.join(root, 'SeedHost.exe'))) return root;
      }
      return null;
    }
    if (this.options.platform === 'linux') {
      const tarExe = process.platform === 'win32' ? windowsTarExe() : 'tar';
      const { stdout: listing } = await runCommandAsync(tarExe, ['-tzf', archive], { timeoutMs: 60000 });
      assertSafeTarEntries(listing);
      const { stdout: verbose } = await runCommandAsync(tarExe, ['-tvzf', archive], { timeoutMs: 60000 });
      assertSafeTarVerboseEntries(verbose);
      await mkdir(destination, { recursive: true });
      const extractArgs = process.platform === 'win32'
        ? ['-xzf', archive, '-C', destination]
        : ['-xzf', archive, '--no-same-owner', '--no-same-permissions', '-C', destination];
      await runCommandAsync(tarExe, extractArgs, { timeoutMs: 180000 });
      const locate = async (): Promise<string | null> => {
        if (await isOrdinaryFile(path.join(destination, 'SeedHost'))) return destination;
        const entries = await readdir(destination, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
          const root = path.join(destination, entry.name);
          if (await isOrdinaryFile(path.join(root, 'SeedHost'))) return root;
        }
        return null;
      };
      const payloadRoot = await locate();
      if (payloadRoot && process.platform !== 'win32') {
        for (const bin of ['SeedHost', 'seedhost-launch.sh', 'install-launcher.sh', 'chrome-sandbox', 'chrome_crashpad_handler']) {
          await chmod(path.join(payloadRoot, bin), 0o755).catch(() => undefined);
        }
      }
      return payloadRoot;
    }
    return null;
  }

  private async resolveTagCommitSha(tag: string): Promise<string> {
    if (!SAFE_TAG_RE.test(tag)) throw new Error('The release tag format is not valid');
    const origin = this.testOrigin() ?? RELEASES_ORIGIN;
    const repo = this.options.repo ?? UPDATE_REPO;
    const refUrl = `${origin}/repos/${repo}/git/ref/tags/${tag}`;
    const refBody = await this.readBounded(refUrl, METADATA_HOSTS, MAX_METADATA_BYTES, 'application/vnd.github+json');
    const refJson = JSON.parse(refBody.toString('utf8')) as { object?: { type?: unknown; sha?: unknown } };
    let type = typeof refJson.object?.type === 'string' ? refJson.object.type : '';
    let sha = typeof refJson.object?.sha === 'string' ? refJson.object.sha : '';
    for (let hop = 0; hop < 3 && type === 'tag' && SHA1_RE.test(sha); hop++) {
      const tagUrl = `${origin}/repos/${repo}/git/tags/${sha}`;
      const tagBody = await this.readBounded(tagUrl, METADATA_HOSTS, MAX_METADATA_BYTES, 'application/vnd.github+json');
      const tagJson = JSON.parse(tagBody.toString('utf8')) as { object?: { type?: unknown; sha?: unknown } };
      type = typeof tagJson.object?.type === 'string' ? tagJson.object.type : '';
      sha = typeof tagJson.object?.sha === 'string' ? tagJson.object.sha : '';
    }
    if (type !== 'commit' || !SHA1_RE.test(sha)) {
      throw new Error('The release tag could not be verified against GitHub');
    }
    return sha.toLowerCase();
  }

  private async downloadSource(candidate: UpdateCandidate): Promise<void> {
    const sourceRoot = this.options.sourceRoot;
    if (!sourceRoot) throw new Error('Automatic source updates require a local git checkout');
    if (!SAFE_TAG_RE.test(candidate.tag)) throw new Error('The release tag format is not valid');
    const env = this.gitEnv();
    const { stdout: inside } = await runCommandAsync('git', ['-C', sourceRoot, 'rev-parse', '--is-inside-work-tree'], { env, timeoutMs: 15000 })
      .catch(() => { throw new Error('This Seed Hosting folder is not a git checkout, so it cannot self-update from source'); });
    if (inside.trim() !== 'true') throw new Error('This Seed Hosting folder is not a git checkout, so it cannot self-update from source');
    const { stdout: dirty } = await runCommandAsync('git', ['-C', sourceRoot, 'status', '--porcelain', '--untracked-files=no'], { env, timeoutMs: 15000 });
    if (dirty.trim().length > 0) {
      throw new Error('This Seed Hosting folder has uncommitted local changes. Commit or stash them before updating.');
    }
    const expectedSha = await this.resolveTagCommitSha(candidate.tag);
    const repo = this.options.repo ?? UPDATE_REPO;
    const remoteUrl = this.options.gitRemoteUrl ?? `https://github.com/${repo}.git`;
    await runCommandAsync(
      'git',
      ['-C', sourceRoot, 'fetch', '--no-tags', '--force', remoteUrl, `refs/tags/${candidate.tag}:refs/tags/${candidate.tag}`],
      { env, timeoutMs: 120000 },
    );
    const { stdout: actualRaw } = await runCommandAsync('git', ['-C', sourceRoot, 'rev-parse', `${candidate.tag}^{commit}`], { env, timeoutMs: 15000 });
    const actualSha = actualRaw.trim().toLowerCase();
    if (!SHA1_RE.test(actualSha) || actualSha !== expectedSha) {
      throw new Error('The downloaded release commit did not match GitHub’s published tag; nothing was installed');
    }
    const { stdout: lockDiff } = await runCommandAsync(
      'git',
      ['-C', sourceRoot, 'diff', '--name-only', 'HEAD', expectedSha, '--', 'package-lock.json'],
      { env, timeoutMs: 15000 },
    ).catch(() => ({ stdout: '' }));
    const needsNpmInstall = lockDiff.trim().length > 0;
    const directory = path.join(this.options.root, candidate.tag);
    await mkdir(directory, { recursive: true });
    this.state.staged = {
      version: candidate.version,
      tag: candidate.tag,
      directory,
      payloadRoot: sourceRoot,
      mode: 'source',
      commitSha: expectedSha,
      needsNpmInstall,
    };
    await this.pruneOtherStaged(candidate.tag);
  }

  private async clearStaged(): Promise<void> {
    const staged = this.state.staged;
    this.state.staged = null;
    if (staged) await rm(staged.directory, { recursive: true, force: true }).catch(() => undefined);
  }

  private async pruneOtherStaged(keepTag: string): Promise<void> {
    let names: string[];
    try { names = await readdir(this.options.root, { withFileTypes: true }).then((entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)); }
    catch { return; }
    for (const name of names) {
      if (name === keepTag || name === 'logs') continue;
      await rm(path.join(this.options.root, name), { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async check(): Promise<UpdaterStatus> {
    if (this.state.busy) throw new Error('An update operation is already running');
    this.state.busy = 'checking';
    this.state.error = null;
    try {
      const origin = this.testOrigin() ?? RELEASES_ORIGIN;
      // No query string: the default page already lists up to 30 releases, and the URL policy bans queries.
      const url = `${origin}/repos/${this.options.repo ?? UPDATE_REPO}/releases`;
      const body = await this.readBounded(url, METADATA_HOSTS, MAX_METADATA_BYTES, 'application/vnd.github+json');
      const releases: unknown = JSON.parse(body.toString('utf8'));
      if (!Array.isArray(releases)) throw new Error('The update service answered an unexpected format');
      const candidate = selectUpdate(releases, this.options.currentVersion, this.options.platform, this.options.arch, {
        mode: this.selectionMode(),
        allowPrerelease: this.options.allowPrerelease,
      });
      this.state.latest = candidate;
      this.state.upToDate = !candidate;
      this.state.checkedAt = new Date().toISOString();
      if (this.state.staged) {
        const order = compareVersions(this.state.staged.version, this.options.currentVersion);
        if (order === null || order <= 0 || !candidate || candidate.version !== this.state.staged.version) await this.clearStaged();
      }
    } catch (error) {
      this.state.error = String((error as Error).message ?? error);
    } finally { this.state.busy = null; }
    return this.status();
  }

  async download(): Promise<UpdaterStatus> {
    if (this.state.busy) throw new Error('An update operation is already running');
    const candidate = this.state.latest;
    if (!candidate) throw new Error('No update is available to download');
    this.state.busy = 'downloading';
    this.state.error = null;
    if (candidate.mode === 'source' || this.state.installMode === 'source') {
      try {
        await this.downloadSource(candidate);
      } catch (error) {
        this.state.error = String((error as Error).message ?? error);
        throw error;
      } finally { this.state.busy = null; }
      return this.status();
    }
    if (!packageNameFor(candidate.version, this.options.platform, this.options.arch) || !candidate.asset) {
      this.state.busy = null;
      throw new Error('Automatic updates are not available for this platform');
    }
    const directory = path.join(this.options.root, candidate.tag);
    const archive = path.join(directory, candidate.asset.name);
    const temporary = `${archive}.part`;
    try {
      await mkdir(directory, { recursive: true });
      this.state.downloading = { received: 0, total: candidate.asset.size };
      await this.streamToFile(candidate.asset.url, temporary, candidate.asset.size, (received) => { this.state.downloading = { received, total: candidate.asset!.size }; });
      this.state.downloading = null;
      const expected = await this.expectedDigest(candidate);
      if (!expected) throw new Error('The release has no usable SHA-256 checksum; refusing to install it');
      const digest = await sha256File(temporary);
      if (digest !== expected) throw new Error('The update package failed its SHA-256 check; nothing was installed');
      await rm(archive, { force: true });
      await rename(temporary, archive);
      const stagedDir = path.join(directory, 'staged');
      await rm(stagedDir, { recursive: true, force: true });
      const payloadRoot = await this.extract(archive, stagedDir);
      if (!payloadRoot) throw new Error('The update package did not contain the app executable');
      this.state.staged = { version: candidate.version, tag: candidate.tag, directory, payloadRoot, mode: 'package' };
      await this.pruneOtherStaged(candidate.tag);
    } catch (error) {
      this.state.downloading = null;
      this.state.error = String((error as Error).message ?? error);
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    } finally { this.state.busy = null; }
    return this.status();
  }

  /** Refuse to mirror the update over a folder that holds anything besides SeedHost (see install-folder-guard.ts). */
  private async assertDedicatedInstallFolder(targetDirectory: string, payloadRoot: string): Promise<void> {
    const verdict = await checkInstallFolder(targetDirectory, payloadRoot, { platform: this.options.platform });
    if (!verdict.ok) {
      this.state.error = verdict.message;
      throw new Error(verdict.message);
    }
  }

  private spawnDetachedBash(args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn('bash', args, { detached: true, stdio: 'ignore' });
      child.once('error', (error) => reject(new Error(`The update helper could not be started: ${error.message}`)));
      child.once('spawn', () => { child.unref(); resolve(); });
    });
  }

  /** Write the apply script and start it as an independent process. The caller quits the app so the swap can proceed. */
  async install(): Promise<{ scriptPath: string; targetDirectory: string; executable: string; logHint: string }> {
    const staged = this.state.staged;
    if (!staged) throw new Error('No verified update is staged');
    const configured = this.options.waitPid;
    const waitPid = Number.isSafeInteger(configured) && (configured as number) > 0 ? configured as number : process.pid;

    const logsDir = path.join(this.options.root, 'logs');
    await mkdir(logsDir, { recursive: true, mode: 0o700 });
    const logHint = path.join(logsDir, `seedhost-update-apply-${waitPid}.log`);

    if (this.options.platform === 'linux' && staged.mode === 'source') {
      const sourceRoot = this.options.sourceRoot ?? staged.payloadRoot;
      if (!sourceRoot || !staged.commitSha || !SHA1_RE.test(staged.commitSha)) {
        throw new Error('The staged source update is incomplete; download it again');
      }
      const executable = this.options.executablePath ?? process.execPath;
      const scriptPath = path.join(staged.directory, 'apply-source-update.sh');
      await writeFile(scriptPath, APPLY_LINUX_SOURCE_UPDATE_SCRIPT, 'utf8');
      await chmod(scriptPath, 0o700).catch(() => undefined);
      const relaunchCmd = await detectLinuxRelaunchCommand(sourceRoot, this.options.relaunchCommand);
      const nodeBin = detectLinuxNodeBinary();
      await this.spawnDetachedBash([
        scriptPath,
        String(waitPid),
        sourceRoot,
        staged.tag,
        staged.commitSha,
        staged.needsNpmInstall ? '1' : '0',
        executable,
        staged.directory,
        this.options.profileRoot ?? '',
        relaunchCmd,
        nodeBin,
        logHint,
      ]);
      return { scriptPath, targetDirectory: sourceRoot, executable, logHint };
    }

    if (!this.options.packaged) throw new Error('Updates install only in the packaged app');

    if (this.options.platform === 'linux') {
      const executable = this.options.executablePath ?? process.execPath;
      const targetDirectory = path.dirname(executable);
      await this.assertDedicatedInstallFolder(targetDirectory, staged.payloadRoot);
      const scriptPath = path.join(staged.directory, 'apply-update.sh');
      await writeFile(scriptPath, APPLY_LINUX_UPDATE_SCRIPT, 'utf8');
      await chmod(scriptPath, 0o700).catch(() => undefined);
      const relaunchCmd = this.options.relaunchCommand ?? '';
      await this.spawnDetachedBash([
        scriptPath,
        String(waitPid),
        staged.payloadRoot,
        targetDirectory,
        executable,
        staged.directory,
        this.options.profileRoot ?? '',
        relaunchCmd,
        logHint,
      ]);
      return { scriptPath, targetDirectory, executable, logHint };
    }

    if (this.options.platform !== 'win32') throw new Error('Automatic install is available on Windows and Linux only');
    const executable = this.options.executablePath ?? process.execPath;
    const targetDirectory = path.dirname(executable);
    await this.assertDedicatedInstallFolder(targetDirectory, staged.payloadRoot);
    const scriptPath = path.join(staged.directory, 'apply-update.ps1');
    await writeFile(scriptPath, APPLY_UPDATE_SCRIPT, 'utf8');
    // Launch through Start-Process so the helper is independent of this app and survives the restart; a
    // direct (even 'detached') child can be torn down with its parent, which would silently cancel the swap.
    const psExe = windowsPowerShellPath(process.env.SystemRoot || 'C:\\Windows');
    const childArguments = [
      ...this.headless(), '-WindowStyle', 'Hidden', '-File', scriptPath,
      '-WaitPid', String(waitPid), '-Source', staged.payloadRoot, '-Target', targetDirectory, '-Exe', executable, '-CleanupDir', staged.directory,
      '-LogFile', logHint,
      ...(this.options.profileRoot ? ['-ProfileRoot', this.options.profileRoot] : []),
    ];
    const escapeWinArg = (value: string): string => `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
    const argumentLine = childArguments.map(escapeWinArg).join(' ');
    const launch = `Start-Process -FilePath '${psExe.replaceAll("'", "''")}' -ArgumentList '${argumentLine.replaceAll("'", "''")}' -WindowStyle Hidden`;
    const wrapper = spawnSync(psExe, [...this.headless(), '-Command', launch], { encoding: 'utf8', timeout: 20000, windowsHide: true });
    if (wrapper.error || wrapper.status !== 0) {
      const detail = wrapper.error ? wrapper.error.message : String(wrapper.stderr ?? '').trim().split('\n')[0] ?? '';
      throw new Error(`The update helper could not be started${detail ? `: ${detail}` : ''}`);
    }
    return { scriptPath, targetDirectory, executable, logHint };
  }
}
