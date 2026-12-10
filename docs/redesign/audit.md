# Seed Hosting redesign — Phase 1 audit (v0.8.2-alpha baseline)

Card "Redesign 1/7". Companion files: `plan.md` (design direction, new IA, mapping table, card split) and
`inventory-ids.md` (every element id in the live renderer, with how many tests name it).

## 0. Method and what the baseline does and does not prove

- **Baseline screenshots:** `C:\Users\angel\seedhost-wt\_redesign\baseline\` — 57 states × {1000×700, 1440×900} ×
  {dark, light} = 228 captures, 384 PNGs (long pages are captured in scroll parts `-part2…-part6`). File names are
  `<state>--<theme>-<W>x<H>[-partN].png`. `index-<size>-<theme>.json` lists every capture and which `<section>`,
  `<dialog>`, `<details>` and tab panel was on screen in it; `inventory.json` is the raw id inventory.
- **Tool:** `tools/redesign-baseline.mjs` (new, QA-only). It drives the real renderer (`apps/desktop/index.html` + every
  renderer script) in a real Electron window through the TEST-ONLY bridge `tools/dashboard-fixture-preload.cjs`.
  Re-run: `node tools/redesign-baseline.mjs --profile-root=<scratch dir> --out=<dir> [--only=<state>]
  [--sizes=1000x700,1440x900] [--themes=dark,light] [--inventory]`. Later cards can point `--out` at their own
  `after\` folder and get the same states for a before/after comparison.
- **Coverage check:** all 58 `section`/`dialog`/`details` ids (static in `index.html` plus the ones `dashboard.js`
  builds) appear on screen in at least one capture. Two of them are **not reachable in 0.8.2** and were forced
  visible so they are on record: the old always-on PC screen `#setup-gateway` (hidden inside Multi-host; no setup step
  shows it) — state `legacy-multi-host-always-on-forced`. `#add-peer-details` is reachable (Settings → Advanced
  direct transfers → Trust a peer).
- I looked at the screenshots myself: every dark 1440×900 key screen at full size, plus contact sheets of the light
  1000×700 set. Findings below cite the state names.
- **Fixture artefacts (not app bugs):** Performance shows "Unavailable" for a running local server because the fixture
  does not answer `getServerPerformance`; the Tunnels card's line "needs-always-on" is the fixture's raw default
  `detail` value (the real core never sends that string — but the renderer prints unknown `detail` strings verbatim,
  which is a robustness point, see P-16). "Hosted by unknown" on Sky Islands is fixture data (`ownerName: null`),
  but it is also exactly what a real world with no owner name shows.
- **Not inspected:** the packaged app on real data (by rule: never touch the live app), Linux/Hyprland (mini PC),
  Windows display scaling above 100 %, `prefers-reduced-motion` (the app's own "Reduced" setting was not toggled for
  the baseline), real playit approval windows. The redesign cards must cover reduced motion and 150 % scaling.

## 1. Architecture (renderer)

### 1.1 Process and data flow

```
main.ts (Electron main, frameless BrowserWindow 1280×820, min 960×660, sandbox, contextIsolation)
   └─ ipcMain.handle('seedhost:call', method, payload)  ← validated by src/core/ipc-policy.ts (METHODS + NO_PAYLOAD +
                                                           DASHBOARD_METHODS = ~150 methods) then dispatched to core
preload.cts → window.seedhost.call(method, payload)       ← the ONLY privilege boundary; renderer has no Node
renderer: plain browser scripts, no framework, no bundler, CSP 'self' only
```

- **State:** `renderer.js` `refresh()` calls `getState` (whole app state: servers, selected server, relay, peers,
  settings, onboarding, gateway, logs…), stores it, and broadcasts `seedhost-state-read` (CustomEvent with the state).
  Every other script listens to that event (`accounts.js`, `hosting.js`, `playit.js`, `dashboard.js`…) and re-renders
  its own part. `seedhost-account-changed` and `seedhost-page-changed` are the other two app events.
- **Polling:** state is re-read after every action and on focus/visibility; per-feature timers: relay status 8 s,
  account/friends 15 s (backs off to 5 min), Home hosting overview 5 s, host stats 1 s while a group world's page is
  open, public address (variable), always-on 4 s while its panel is live, update progress 1.3 s, incoming hand-off
  1 s. **Every state read re-renders whole sections**, which wipes transient text a click handler wrote (known
  pitfall: long actions keep a module-level "working" flag).
- **Actions:** `runAction(method, payload)` in `renderer.js` wraps an IPC call with the global busy line
  (`#action-loading`, text from `busyLabels`), a sound cue, error banner (`#error-banner`, "Couldn’t <label>: <reason>")
  and a state refresh. Toasts come from `window.seedToast` (`loading.js`).

### 1.2 Scripts (load order in `index.html`) and what each owns

| file | lines | owns |
|---|---|---|
| `loading.js` | 77 | busy line + toasts (`seedLoading`, `seedToast`) |
| `sounds.js` | 148 | generated UI sound cues (`seedSounds`), setting persisted in localStorage |
| `hosting.js` | 227 | "hosted on another PC" overview + live host stats banner (`#hosted-elsewhere`) |
| `bedrock.js` | 96 | Bedrock switch component used in setup and server settings |
| `location-dialog.js` | 235 | `#server-location-dialog` (where to store a shared world / move server files) |
| `dashboard.js` | 1485 | **the navigation**: builds `#home-panel`, the server workspace header, `#server-tabs`, and the Players, Mods, Backups, Tunnels, Scheduler, Server Settings and Files panels; **relocates** static controls from `index.html` into them (never clones); performance card, crash card, overview facts, properties form, schedules, files, memory card, upgrade card |
| `performance.js` | 496 | Performance card sampling and sparklines |
| `mod-picker.js`, `mod-safety.js` | 263 | mod filters popover, placement chooser, mod safety notices |
| `renderer.js` | 3401 | app state, `runAction`, busy labels, setup guide, public address card, relay/recovery, settings form, appearance (localStorage `APPEARANCE_KEY`), updates, console, server list rendering hooks |
| `playit.js` | 107 | group shared address section (`#group-address`) |
| `shell.js` | 30 | purely presentational: profile chip initial, notification dot, server tile icon |
| `notifications.js` | 71 | notification history (localStorage per account) |
| `profiles.js` | 278 | profile looks: avatar paint, colours, bio, photo cropper |
| `accounts.js` | 937 | account sign-in/out, Friends page, invitations, hosting groups list + row menus, Group settings dialog, Multi-host invite lists |

CSS: `style.css` (1028 lines, tokens + base components), `shell.css` (474, sidebar/workspace/setup), `dashboard.css`
(167), `friends.css` (111), `mod-picker.css` (88), `profiles.css` (87), `hosting.css` (53), `accounts.css` (31),
`playit.css` (13) — 2,052 lines, **loaded in two batches with renderer scripts in between**, later files override
earlier ones.

### 1.3 Theming knobs that already exist (must be preserved)

`<html data-theme data-accent data-density data-depth data-motion>` driven by the Appearance settings and saved in
localStorage (`renderer.js` `appearanceChoices`): theme dark/light/system, accent sprout/teal/ocean/violet/amber/rose,
surface style soft/tactile, density comfortable/compact, motion full/reduced, close button tray/quit. Tokens today:
`--bg --bg-deep --surface-fill --raised --well --text --muted --dim --line --line-strong --warning --danger
--success --a1 --a2 --a-ink --a-light --ctl-h --card-pad --gap --radius --radius-sm` and shadow tokens.

### 1.4 What couples tests to the DOM (constraints for every later card)

- **510 of 820 element ids are named by tests or QA tools** (`inventory-ids.md`). Renderer tests (Playwright on
  `tools/ui-renderer-fixture.mjs` / `tools/dashboard-fixture-main.cjs`) click by id, assert exact strings and assert
  relationships (focus returns to `#rename-server`, `#home-panel` is the first page, `#hosting-request-list` lives in
  `#friends-panel` not `#peers-panel`, …).
- **20 test files read renderer source text** and slice it by regex/anchor (e.g. `busy-labels`, `hosting-indicator`,
  `public-address-ui`, `dashboard-regressions`, `group-shared-address`, `sounds-renderer`). Renaming a function,
  moving a block between files or reformatting an anchored statement breaks them even when behaviour is unchanged.
  Grep `tests/` for an anchor before touching code around it.
- `ipc-preload-parity` (method lists), `busy-labels` (every `operation('X'` has a busy label), and the main-process
  tests that slice `case '<method>':` blocks out of `dist/apps/desktop/main.js`.
- `tools/desktop-feature-qa-check.mjs` scenarios (layout/contrast audits, `HEADER_CLIP`, `PROFILE_CLIP`) assert
  geometry and contrast ratios of specific selectors.
- `dashboard.js` `TAB_ORDER`/`GLOBAL_PAGES` define navigation; tests assume `home`, `friends`, `settings` are the
  global pages and the rest are server tabs inside `#server-tabs`.

## 2. Preservation inventory

Every screen, feature, workflow, setting and IPC-backed action in 0.8.2, with the ids tests rely on (full id list:
`inventory-ids.md`). **Inventory numbers (I-xx) are used by the mapping table in `plan.md` §4.** IPC methods named
in parentheses.

### Shell (always visible)

| # | feature | ids | IPC |
|---|---|---|---|
| I-01 | App navigation: Home, Friends, Settings (vertical tablist, arrow/Home/End keys) | `home-tab` `friends-tab` `settings-tab`; badges `nav-requests-count`, `nav-update-badge` | — |
| I-02 | Server rail: list of servers with live LED and state, + New server | `rail-servers` `rail-add-server` `rail-empty` `nav-server-led` | `selectServer` |
| I-03 | Setup guide entry | `nav-setup` | — |
| I-04 | Profile chip (avatar, name, app-connection LED) → Profile dialog | `profile-open` `profile-avatar` `profile-name` `device-led` | — |
| I-05 | Notifications bell with unread count → Notifications dialog | `notifications-open` `notifications-count` | — |
| I-06 | Quit safely (refuses while a server is busy) | `quit-app` | `quitApp` |
| I-07 | Sidebar update pill; app version line | `sidebar-update-pill` `app-version` | — |
| I-08 | Window controls: minimize, maximize/restore, fullscreen/borderless (F11, Esc), close to tray / quit | `window-minimize` `window-maximize` `window-mode` `window-close` | `windowMinimize` `windowToggleMaximize` `windowToggleFullscreen` `windowClose` `getWindowState` |
| I-09 | Activity line + busy indicator (plain-English busy labels) | `activity-message` `action-loading` | all actions |
| I-10 | Update banner: download / view details / later | `update-banner` `update-banner-action` `update-banner-details` `update-banner-dismiss` | `updateDownload` |
| I-11 | Error banner with dismiss and "Undo the last mod change" | `error-banner` `error-text` `dismiss-error` `error-undo-mods` | `undoModChange` |
| I-12 | App notice line; incoming world hand-off offer (accept/decline, expiry) | `app-notice` `incoming-handoff` `incoming-handoff-accept` `incoming-handoff-decline` `incoming-handoff-expiry` | `respondIncomingHandoff` |
| I-13 | Splash while services start; background group-world sync on load | `splash` `splash-status` | `getState` `syncGroupWorld` |
| I-14 | Toasts | `toast-stack` | — |
| I-15 | Tray menu (Open, Quit safely) and View menu | `apps/desktop/menu.ts` | — |

### Home

| # | feature | ids | IPC |
|---|---|---|---|
| I-20 | Server library: one card per world — state pill, owner/host line, hosting indicator, own playit address + Copy, Delete… (with in-app confirm) | `server-list` `.server-row[data-server-id]` `[data-action=open]` `button[data-copy-address]` | `selectServer` `deleteServer` `groupHostingOverview` |
| I-21 | New server… / Import a server… | `add-server` `import-server` | `importServer`, opens setup |
| I-22 | Running world strip: open / stop first (one server runs at a time) | `home-running` `home-open-running` `home-stop-first` `home-selection-hint` `home-concurrency` | `stopServer` |
| I-23 | Empty state + getting-started checklist | `server-empty` `create-server-empty` `import-server-empty` `getting-started` | — |

### Server workspace (selected server)

| # | feature | ids | IPC |
|---|---|---|---|
| I-30 | Header: server tile, kind eyebrow, name, status pill (Stopped/Starting/Hosting/Failed/Hosted by X) | `server-workspace-header` `server-name` `server-status` `server-heading` | — |
| I-31 | Rename (inline form, byte limit, group rules) | `rename-server` `rename-server-form` `rename-server-input` `rename-server-save` `rename-server-cancel` `rename-server-error` `rename-server-count` `rename-server-hint` | `renameServer` |
| I-32 | Start / Stop (power switch with phases), Force stop…, lifecycle stepper | `power-switch` `start-server` `stop-server` `force-stop-server` `lifecycle-stepper` `stop-recovery-reminder` | `startServer` `stopServer` `forceStopServer` |
| I-33 | Start trust notice | `server-start-trust` | — |
| I-34 | Recovery: confirm stopped & recover; group recovery status, Try Stop again, Hand off to always-on PC | `recover-ownership` `server-recovery-reminder` `group-recovery-status` `group-recovery-actions` `recovery-stop` `recovery-park` | `recoverStopped` `groupRecoveryStatus` `parkAtRelay` |
| I-35 | Hosted on another PC banner with live host stats | `hosted-elsewhere` and its children | `groupHostStats` `groupHostingOverview` |
| I-36 | Server action hint, hand-off publish pending + Retry | `server-action-hint` `publish-pending` `retry-publish` | `parkAtRelay` |
| I-37 | Server tabs + "Refresh data" | `server-tabs` `dashboard-refresh` `dashboard-status` | `getServerDashboard` |
| I-38 | **Overview**: crash diagnosis card (category, headline, suggestion, inspect reports, dismiss) | `crash-diagnosis-card` `crash-headline` `crash-open-reports` `crash-dismiss` | `listCrashReports` |
| I-39 | Overview facts: players online, join address, port, server mods | `overview-facts` `overview-*` | — |
| I-40 | Performance card: CPU, server memory, host memory, uptime, sparklines, tick health + Check TPS | `performance-card` `performance-*` `tick-health-bar` `probe-tps` | `getServerPerformance` `probeTickHealth` |
| I-41 | Console peek + Open console; Technical details (server folder, backup store, latest backup, who can host) | `console-peek` `open-console` `server-details` `server-info` | — |
| I-42 | **Console**: live output, filter, warn/error counts, copy, follow output, command input with history | `console-output` `console-lines` `console-filter` `console-counts` `console-copy` `follow-logs` `server-command` `send-command` | `sendCommand` |
| I-43 | Crash reports & plain-English diagnostics (list, read, copy) | `crash-reports-details` `crash-reports-list` `crash-report-copy` | `listCrashReports` `readCrashReport` |
| I-44 | **Players**: online sample with Kick/Ban, whitelist on/off, player action form | `players-count` `whitelist-toggle` `players-list` `player-form` `player-name` `player-action` `player-submit` | `managePlayer` |
| I-45 | Operators with in-app confirmation; saved lists (whitelist/ops/banned) | `operator-card` `operator-form` `operator-confirm-yes` `operator-confirm-cancel` `player-lists-card` `whitelist-entries` `ops-entries` `banned-entries` | `manageOperator` |
| I-46 | **Mods**: installed server mods / client pack, filter, add .jar, remove, update, export .zip/.mrpack, mod safety notice + undo, group edit hint | `mods-details` `installed-mod-query` `server-mods` `client-mods` `add-server-mods` `add-client-mods` `export-client-pack` `export-client-mrpack` `mod-safety` `mod-undo` `group-edit-hint` | `addMods` `removeMod` `updateMod` `describeInstalledMods` `exportClientPack` `exportClientMrpack` `undoModChange` |
| I-47 | Modrinth browser: search, filters popover, sort, compatibility target (loader + version), results, paging, open mod page, placement chooser | `mod-browser` `mod-search-form` `mod-query` `mod-filters-button` `mod-sort` `mod-target-form` `mod-loader` `mod-game-version` `save-mod-target` `mod-results` `mod-previous` `mod-next` | `searchMods` `installMod` `saveModTarget` `openModPage` |
| I-48 | **Backups**: save backup, free up space, retention (1–3), off-PC mirror folder (choose/mirror now/clear), list with pin/restore | `create-snapshot` `clean-up` `snapshot-history` `refresh-snapshots` `backup-retention` `pick-backup-mirror` `mirror-backup-now` `clear-backup-mirror` `snapshot-list` | `createSnapshot` `cleanUp` `listSnapshots` `restoreSnapshot` `pinSnapshot` `saveServerHostingPrefs` `pickBackupMirrorDir` `mirrorLatestBackup` |
| I-49 | **Multi-host**: always-on PC card (holder, join, hand off, check status, recover stuck host) | `relay-card` `relay-holder` `relay-join` `relay-join-copy` `park-relay` `check-relay` `recover-stuck` `recover-stuck-go` `recover-stuck-cancel` | `checkRelay` `parkAtRelay` `claimFromRelay` `recoverStuckHosting` `withdrawDirectHandoff` |
| I-50 | Hosting with friends: sign-in prompt, create my group, group members (refresh, remove), current holder | `hosting-card` `hosting-status` `hosting-open-account` `hosting-create-group` `hosting-start-group` `friends-controls` `refresh-friends` `friend-list` `friend-holder` `group-status` | `accountStartGroup` `startGroup` `listFriends` `removeFriend` `claimPendingGroup` |
| I-51 | Invite a friend to host (friend list with Invite buttons, add friend by username) | `hosting-invite-section` `hosting-friend-list` `hosting-add-form` `hosting-add-username` `hosting-add-submit` `hosting-server-name` | `accountSend` `accountFriendSend` `createInvite` |
| I-52 | Leave group… (inline confirm), Disband hosting group | `leave-group` `leave-confirm` `leave-confirm-yes` `leave-confirm-no` `disband-group` | `leaveGroup` `disbandGroup` |
| I-53 | This PC's always-on role (enable/disable) | `multi-always-on-enable` `multi-always-on-disable` | `alwaysOnEnable` `alwaysOnDisable` `alwaysOnStatus` |
| I-54 | (hidden, legacy) always-on PC pairing screen: be the always-on PC / pair with code / connection check / player port | `setup-gateway` `always-on-*` `setup-gateway-*` `setup-storage-check` | `alwaysOnNewCode` `pairAlwaysOn` `saveGameGateway` `checkGameGateway` |
| I-55 | **Tunnels**: own public address card (get address, approval steps, live address + copy, reserved name, fix port, disconnect locally) | `public-card` `public-go` `public-approve` `public-copy` `public-value` `public-port-settings` `public-off` `public-steps` | `publicAddressStatus` `publicAddressEnable` `publicAddressDisable` `publicAddressReapprove` `publicAddressOpenApproval` |
| I-56 | Group address (shared playit address for the group; owner sets it up) | `group-address` `group-address-value` `group-address-status` `group-address-setup` | `groupAddressSetup` |
| I-57 | Always-on PC address (player gateway status) | `player-gateway` `player-gateway-status` `player-address` `open-gateway-setup` | `checkGameGateway` |
| I-58 | Advanced: your own playit agent (get, connect existing, create, check, copy, disconnect) | `playit-panel` `playit-setup` `playit-connect` `playit-create` `playit-check` `playit-copy` `playit-disconnect` | `playitSetup` `playitImport` `playitCreate` `playitCheck` `playitDisconnect` `playitStatus` |
| I-59 | **Scheduler**: list (run now, edit, delete), new/edit form (name, action, warning, command, cadence, interval/daily time, enabled) | `schedule-list` `schedule-form` `schedule-*` | `saveServerSchedule` `deleteServerSchedule` `runServerSchedule` |
| I-60 | **Server Settings**: server.properties form (motd, port, max players, difficulty, gamemode, pvp, whitelist, view/simulation distance, hardcore, spawn protection, allow flight) | `properties-form` `property-*` `properties-save` | `saveServerSettings` |
| I-61 | Bedrock players switch | `server-bedrock-card` `settings-bedrock-switch` `settings-bedrock-*` | `setBedrock` |
| I-62 | Memory (RAM slider with zones and presets) | `server-memory-card` `settings-memory-*` | `configureSimpleProfile` |
| I-63 | Hosting preferences: start this server with the app, restart after a crash | `hosting-prefs-card` `pref-autostart` `pref-autorestart` | `saveServerHostingPrefs` `saveAppHostingPrefs` |
| I-64 | Upgrade Minecraft/loader with mod compatibility preview | `server-upgrade-card` `upgrade-*` | `previewServerUpgrade` `upgradeServer` |
| I-65 | Advanced launch settings (Java path, args JSON, start/stop timeouts) | `profile-details` `profile-form` `java-executable` `java-args` `start-timeout` `stop-timeout` `save-profile` | `saveProfile` |
| I-66 | **Files**: server files & backups paths, storage badge, open folder, change location / move to default (location dialog) | `file-open-folder` `file-change-location` `file-move-default` | `openServerFolder` `serverMoveInfo` `pickServerLocation` `moveServerFiles` |
| I-67 | (IPC only) server file list/read/write with conflict hash — the core and IPC policy support it and the fixture fakes it, but **no 0.8.2 renderer code calls it** (only a busy label remains). Keep the IPC; a future in-app editor would live in Files. | — | `listServerFiles` `readServerFile` `writeServerFile` |

### Friends (global)

| # | feature | ids | IPC |
|---|---|---|---|
| I-70 | Account strip (signed in as, directory) / Create account or sign in | `account-card` `account-status` `account-open` `account-directory-note` | `accountStatus` |
| I-71 | Requests & invites inbox: friend requests and hosting-group invitations (accept/decline, connection details), count | `friends-inbox` `friend-request-list` `hosting-request-list` `friend-requests-count` `hosting-request-feedback` `friend-requests-refresh` | `accountFriendRequests` `accountFriendAccept` `accountFriendDecline` `accountRequests` `accountAccept` `accountDecline` `previewInvite` `friendAlerts` |
| I-72 | Your hosting groups: list with role pill, Open / Start server, row menu (open server overview, Group settings…, Disband/Leave), Check groups | `hosting-groups-card` `hosting-group-list` `hosting-requests-refresh` `[data-hosting-group]` `.card-menu` `[data-control-route]` | `listHostingGroups` `checkHostingGroups` `claimPendingGroup` |
| I-73 | Friends list: presence, remove, add a friend by username | `friends-list-card` `account-friends-list` `friend-add-form` `friend-add-username` `friend-add-submit` `friends-count` | `accountFriends` `accountFriendPresence` `accountFriendSend` `accountFriendRemove` |
| I-74 | Group settings dialog: members can invite (switch), invitation address (route chips, host, port) | `hosting-route-dialog` `hosting-members-invite` `hosting-route-form` `hosting-route-host` `hosting-route-port` `hosting-route-save` | `setGroupMemberInvites` `getHostingControlRoute` `setHostingControlRoute` |

### App Settings (global)

| # | feature | ids | IPC |
|---|---|---|---|
| I-80 | Appearance: theme, accent, surface style, density, motion, reset (localStorage) | `appearance-theme` `appearance-accent` `appearance-depth` `appearance-density` `appearance-motion` `reset-appearance` | — |
| I-81 | Sound: interface sounds on/off, volume | `sound-enabled` `sound-volume` | — |
| I-82 | Network: displayed player address (stable address switch + gateway address) | `persistent-address` `gateway-address` `gateway-status` | `saveSettings` |
| I-83 | Network: Relay (always-on relay peer select) | `relay-peer` | `saveRelay` |
| I-84 | App: close button behaviour, start at login, start minimized to tray, fullscreen hint | `appearance-close` `start-at-login` `start-minimized-to-tray` | `saveAppHostingPrefs` |
| I-85 | Updates: status, check, download, restart & update, notes | `update-badge` `update-check` `update-download` `update-restart` `update-feedback` `update-version` | `updateStatus` `updateCheck` `updateDownload` `updateInstall` |
| I-86 | Save bar for Network/App settings | `settings-savebar` `save-settings` `settings-feedback` | `saveSettings` |
| I-87 | Advanced: direct PC-to-PC transfers — device fingerprint + copy, receive snapshots listener, trusted peers list (send snapshot, hand off), trust a peer form | `advanced-peers` `device-fingerprint` `copy-fingerprint` `start-listener` `copy-peer-details` `peer-list` `add-peer-details` `peer-form` `add-peer` | `startPeerListener` `addPeer` `sendSnapshot` `handoff` |

### Dialogs and flows

| # | feature | ids | IPC |
|---|---|---|---|
| I-90 | Setup guide: 5 steps (Your server, Public address, Memory, Friends, Done) with progress saved, skip/unskip, set up later, close without saving | `setup-dialog` `[data-setup-step]` `setup-back` `setup-next` `setup-skip` `setup-unskip` `setup-later` `setup-save-close` `setup-close-unsaved` | `saveOnboarding` |
| I-91 | Step 1 choices: create, modpack, use existing folder, join a friend | `setup-choices` `setup-choose-create` `setup-choose-modpack` `setup-import` `setup-choose-join` | `importServer` |
| I-92 | Create form: name (+ surprise me), loader tiles, version (+ older), difficulty + hardcore, optional mods search, EULA, Create | `setup-create-form` `setup-name` `setup-random-name` `setup-loader` `setup-version` `setup-all-versions` `setup-difficulty` `setup-hardcore` `setup-mods` `setup-create` | `listServerVersions` `searchSetupMods` `setupFabricMods` `createServer` `openSetupLink` |
| I-93 | Modpack form: search Modrinth modpacks, pick local .mrpack, selected pack + name, install | `setup-modpack-form` `setup-modpack-*` `setup-mrpack-pick` | `searchModpacks` `pickMrpack` `createServerFromMrpack` |
| I-94 | Step 2 public address: connect playit once, approval steps, world address + copy, Bedrock switch | `setup-address-card` `setup-address-connect` `setup-address-enable` `setup-address-reopen` `setup-address-copy` `setup-bedrock-switch` | `playitAgentConnect` `playitAgentStatus` `playitAgentOpenApproval` `publicAddressEnable` `setBedrock` |
| I-95 | Step 3 memory: RAM slider/presets, advanced Java + custom args, open advanced launch settings | `setup-runtime-form` `setup-runtime-memory` `setup-runtime-java` `setup-runtime-pick` `setup-custom-java-args` `setup-profile-save` `setup-advanced` | `discoverJava` `pickJava` `configureSimpleProfile` |
| I-96 | Step 4 friends: send friend request, answer requests, open Friends | `setup-friend-add-form` `setup-friend-send` `setup-friend-request-list` `setup-open-friends` | `accountFriendSend` `accountFriendAccept` |
| I-97 | Step 5 done: summary + how to play | `setup-ready` `setup-ready-list` | — |
| I-98 | Sign in / create account dialog (mode switch, use offline) | `account-dialog` `account-form` `account-username` `account-password` `account-submit` `account-mode` `account-offline` | `accountRegister` `accountLogin` |
| I-99 | Profile dialog: look (colour, bio, photo upload + crop), account settings (sign in, sign out, username, password change) | `profile-dialog` `profile-look` `profile-colors` `profile-bio` `profile-photo-*` `profile-crop-*` `profile-look-save` `account-signout` `profile-signin` `account-profile-form` `profile-*` | `accountProfiles` `accountProfileSave` `accountProfilePhoto` `accountUpdateProfile` `accountLogout` |
| I-100 | Notifications dialog: history, mark all read, clear | `notifications-dialog` `notifications-list` `notifications-mark-read` `notifications-clear` | — |
| I-101 | Storage location dialog (shared world / move files): destination, free space, browse, use default, confirm | `server-location-dialog` `location-*` | `sharedInstallLocation` `pickServerLocation` |
| I-102 | (IPC only) legacy invite-code flow — `createInvite`, `joinWithInvite`, `claimFromRelay` keep busy/error labels in `renderer.js` but no 0.8.2 control calls them; "Join a friend’s world" in setup now points to username invitations. Keep the labels (the `busy-labels` test reads them). | `setup-choose-join` | `createInvite` `joinWithInvite` `previewInvite` `claimFromRelay` |

Workflows to re-test end to end after each card: create (vanilla / modded / modpack / import) → start → join
address → stop (auto backup) → restore; add mod → start fails → undo; sign in → add friend → accept request →
create group → invite to host → friend accepts → hand-off; get public address (approval window); update available →
download → restart; quit safely with a running server.

## 3. Ranked problems

Severity: **H** = gets in the way of a core task or misleads; **M** = friction/inconsistency; **L** = polish.

### 3.1 Navigation and information architecture

- **P-01 (H) Ten server tabs, flat.** Overview, Console, Players, Mods, Backups, Multi-host, Tunnels, Scheduler,
  Settings, Files sit in one row (`server-*-stopped` states). At 1000×700 "Refresh data" wraps under the row
  (`server-overview-stopped--dark-1000x700`). Rarely used tools (Scheduler, Files, Tunnels' advanced agent) weigh the
  same as Overview and Console.
- **P-02 (H) Sharing is split across three places with internal names.** How friends join (Tunnels: own address,
  group address, always-on PC address, own playit agent), who can host (Multi-host), and the people themselves
  (Friends) are three different tabs/pages. "Tunnels" and "Multi-host" are architecture words, not tasks. A user who
  wants "let my friends play" has to know which one.
- **P-03 (H) Two "Settings" with different meanings.** Sidebar Settings (app) vs server tab Settings (server.properties,
  memory, launch). Both are labelled "Settings"; the server one also holds Bedrock, auto-start and upgrade.
- **P-04 (H) Server list shown twice.** Home shows world cards *and* the sidebar rail lists the same servers; clicking
  either opens the server. Home adds little beyond what the rail shows (`home-library`).
- **P-05 (M) "Where am I" is weak in the server workspace.** The sidebar highlights the server in the rail but no
  top-level item; the page H1 repeats the tab name ("Mods", "Settings"), so "Settings" appears as the H1 for two
  different places.
- **P-06 (M) Advanced direct transfers live at the bottom of App Settings, under every category** (it is appended to
  the page, not to a category: `settings-appearance--dark-1440x900-part2`). Fingerprints/peers/listener are
  developer-grade and full of jargon.
- **P-07 (M) Hidden/legacy always-on UI coexists with the new role buttons:** Settings → Network "Relay" select and
  "Displayed player address", Multi-host always-on card, Tunnels "Always-on PC address", the hidden pairing screen.
  (Replaced by "Always-on 2/2"; do not polish, but the IA must give the new switch one home.)
- **P-08 (M) Opening the Files tab opens Explorer.** `server-files-tab` click calls `openServerFolder`
  ("Opened this server’s folder in File Explorer" — `server-files-stopped`): navigation with an OS side effect.

### 3.2 UX friction and clarity

- **P-10 (H) Contradictory status in the hosted-elsewhere state** (`server-overview-group-hosted-by-friend`): the
  banner shows the address `friends-smp.joinmc.link` while Overview's Join address says "No group address yet";
  the banner shows CPU 23.4 % while Performance says Server CPU "Unavailable"; units mix GB and GiB; the banner
  pushes the tabs 230 px down and Start (disabled) floats alone on the right.
- **P-11 (H) Crashed server offers "Stop server"** (`server-overview-crashed`): status "Failed", primary button Stop.
  The next action (fix the mod, start again, open crash report) is a secondary button inside the card.
- **P-12 (H) Copy and jargon.** "Hosted by unknown", "Playit address not set", "PLAYIT ADDRESS", "Relay", "peer",
  "fingerprint", "listener", "Hand off (Park)", "control route", "reachable hosting control host", "custody",
  "Membership is not online presence", "Shows the selected server’s hosting group. Friendships and the always-on PC
  role are app-wide…". Long legal-style paragraphs sit above most panels (Tunnels, Group settings, Scheduler,
  Advanced transfers).
- **P-13 (M) Persistent warnings as body text.** "Clicking Start executes your configured Java command…" sits under
  every server header forever; "Mods run code on every PC…", trust warnings in yellow paragraphs. They train users to
  ignore warnings.
- **P-14 (M) Over-signalling.** An available update shows five indicators at once: banner, sidebar pill, NEW badge
  on Settings, dot on the App category, badge in the Updates card, plus a toast (`settings-app-update-available`).
- **P-15 (M) Empty states are thin or contradictory.** Home empty shows the "Your servers" label over nothing and the
  concurrency rule above the welcome; the CTA is lower-case "create a server"; the checklist still advertises the old
  "Add an always-on PC" (`home-empty-first-run`). Multi-host signed-out shows four stacked "sign in" sentences.
- **P-16 (M) Unknown status details are printed verbatim** (fixture: "needs-always-on" under "Let friends join from
  anywhere"). Map details to copy, fall back to a generic sentence.
- **P-17 (M) Errors lack a next step.** "Couldn’t switch servers: <reason>" with only Dismiss (`home-error-banner`);
  no retry, no link to the place to fix it.
- **P-18 (M) "Refresh data" / "Check groups" / "Refresh members" / "Refresh" buttons** everywhere expose polling. Data
  should feel live; keep one quiet refresh affordance per page at most.
- **P-19 (M) Profile dialog** mixes look and account-security in one long scrolling dialog; shows "Sign in again"
  while signed in (`dialog-profile-signed-in`).
- **P-20 (L) Setup guide** step 1 opens straight into the create form for a first-run user with no way to see the
  four choices unless they press Back; "Untitled world / Still needed" card duplicates the form.

### 3.3 Visual consistency

- **P-30 (H) No shared scale.** CSS uses 26 font sizes (9–34 px, many half-pixels), 18 border radii, 8 font weights,
  99 distinct hex colours, 43 `!important`, ~40 transition durations; 9 CSS files override each other in load order.
- **P-31 (H) Content width changes per page.** Home and server pages are full width, Friends and Settings are a
  centred ~860 px column, Mods is inset again; page headers start at different x positions.
- **P-32 (M) Boxes in boxes.** Cards contain wells contain rows with their own borders (Multi-host, Mods, Backups,
  Settings switch rows boxed while text inputs are not — `server-settings-stopped`). Many borders, little hierarchy.
- **P-33 (M) Accent overuse.** Green is the accent *and* the success/running colour *and* links, primary buttons,
  text buttons, eyebrows, mod letter tiles, request cards' border. With the accent set to Rose, "running" and
  "primary" stop being distinguishable from "danger".
- **P-34 (M) Eyebrow labels everywhere** ("JAVA SERVER", "OPTIONAL", "YOUR SERVERS", "PLAYERS ONLINE", "SERVER
  FILES") in tracked caps compete with headings.
- **P-35 (L) Text-buttons styled as links in accent** ("Check status", "Refresh members", "Dismiss", "Reset to
  default") next to bordered buttons with the same weight.

### 3.4 Loading, empty and error states

- **P-40 (M)** One global busy line in the top bar is the only loading indicator; panels have no skeletons; values
  show "—" or "Unavailable" in the same weight as real data.
- **P-41 (M)** Missing values sometimes use the accent colour (rule: muted). Check every "Unavailable/—/not set".
- **P-42 (M)** No undo except mods; destructive actions use inline confirms with varying wording and placement.

### 3.5 Accessibility

- **P-50 (H) No keyboard shortcuts** beyond F11/Esc, tab-list arrows and console history. No command palette, no
  shortcut to start/stop, switch server, search.
- **P-51 (M) Focus rings:** only 14 `:focus-visible` rules across 9 CSS files; many custom controls (chips, row
  menus, tiles) rely on default or no ring. Must be verified with keyboard in card 2.
- **P-52 (M) Contrast:** tertiary text (`--dim #73818e` on `#0b0e11`) passes AA for body only at ≥ 4.5 — borderline
  on raised surfaces; light theme muted text on `--raised` is close to the limit. The new palette sets explicit
  pairs.
- **P-53 (L)** Sidebar nav items have `nav-sub` subtitles that are hidden (title attribute only) — fine, but tab
  `title`s duplicate visible text.

### 3.6 Motion today

Animations exist (splash logo, LED pulse, setup orb, dialogs, inline confirms, filters popover) but are ad hoc:
~40 different durations, reduced-motion handled in 12 separate places via both `@media (prefers-reduced-motion)`
and `[data-motion="reduced"]`/`[data-motion="none"]`, not both everywhere. No page transitions, no state transition
on the power button beyond colour, no list enter/exit.

## 4. Animation opportunities (purposeful only)

1. **Server lifecycle** — the status dot and power button morph through stopped → starting (pulsing ring, stepper
   progress) → running (steady glow) → stopping (draining ring) → failed (shake once, red); the rail LED mirrors it.
2. **Page/view transitions** — 160–200 ms cross-fade + 4 px rise on page change; tabs slide an underline indicator.
3. **Menus, popovers, dialogs** — scale-from-origin 0.96→1 + fade 140 ms; backdrop fade; exit 100 ms.
4. **Lists** — new friend request / invitation / server card enters with height + fade; removed rows collapse.
5. **Copy address** — the copy icon morphs into a check for 1.2 s; the address briefly highlights.
6. **Success moments** — first successful start ("Your world is live") and public address ready get a single,
   short sprout/leaf flourish (reuse the logo leaves), never on background refresh.
7. **Progress** — determinate bars for downloads (server jar, Java, mods, update), indeterminate shimmer skeletons
   for loading panels.
8. **Live numbers** — performance values tween; sparklines draw; players online count ticks.
9. **Toasts** — slide up from bottom-right with stacking; progress bar for auto-dismiss; pause on hover.

## 5. Technical constraints

- No framework and no bundler; plain scripts with `defer`, strict CSP (`script-src 'self'`, `style-src 'self'`; no
  inline styles in HTML attributes is not enforced for `style` properties set from JS, which the code uses). No
  network fonts (CSP `default-src 'self'`); a font would have to ship in the app.
- `dashboard.js` *moves* existing DOM nodes into the panels it creates; ids must stay unique and nodes must not be
  cloned (listeners are attached once by `renderer.js`).
- Sections re-render on every state read: animations keyed to "element appeared" must not replay on re-render
  (compare a signature, as `players-list` does with `dataset.signature`).
- Frameless window with our own window controls on every platform (Windows and Hyprland). Minimum window 960×660;
  we design for ≥ 1000×700 and must not break at the minimum.
- Renderer test contracts (§1.4): keep ids, strings and source anchors or update tests deliberately in the same commit.
- `apps/desktop/main.ts` native `confirm(` count stays 2; new confirmations are in-app.
- Preferences live in localStorage (appearance, sounds, notifications) and `saveSettings`/`saveAppHostingPrefs`
  (main process). New preference values must be added to `appearanceChoices` with a fallback so older saved values
  keep working.
- Performance: polling already runs at up to 1 s; animations must be transform/opacity only, no layout-thrashing
  tweens, no infinite animations off-screen (pause when `document.hidden`), no backdrop blur on large areas.
