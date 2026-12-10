# Seed Hosting redesign — before / after and final verification (card 7/7)

This closes the redesign chain on `kb/redesign` (base: published v0.8.2-alpha). It records the final screenshots, pairs
them with the Phase 1 baseline, lists what each pair changed, the environments and journeys that were checked, the
preservation inventory from `audit.md` item by item, and what was NOT checked.

## 1. Where the pictures are

| set | folder (under `C:\Users\angel\seedhost-wt\_redesign\`) | what |
|---|---|---|
| baseline | `baseline\` | 57 states of v0.8.2 × {1000×700, 1440×900} × {dark, light} (Phase 1) |
| final | `final\` | 127 states of the finished redesign (the 55 baseline states that still exist + every state the redesign cards added: `tools-*`, `ao-*`, `social-*`, `c6-*`, `shell-*`) × {1000×700, 1440×900} × {dark, light}; scrolling pages in `-partN` files; `index-1000x700_1440x900-<theme>.json` lists every capture and the sections on screen |
| environments | `final\env\` | 16 key states at 2560×1440 (dark, light), 1920×1080 (light), 1000×700 with the OS reduced-motion preference (`-reduced`) and at 150 % display scaling (`-x1.5`, 1500×1050 px) |
| walkthrough | `final\walk\` | screenshots and a JSON report per run of `tools/redesign-walkthrough.mjs` |
| card 7 fixes | `card7\after\` | the states this card changed, captured right after each fix; `card7\sheets\` holds the contact sheets used for review |
| inventory | `final\inventory\inventory.json` | every element id in the finished renderer (compare `baseline\inventory.json`) |

Re-run: `node tools/redesign-baseline.mjs --profile-root=<scratch> --out=<dir> [--only=<state>] [--sizes=..]
[--themes=..] [--reduced-motion] [--scale=1.5] [--inventory]` and `node tools/redesign-walkthrough.mjs
--profile-root=<scratch> [--out=<dir>] [--size=WxH] [--theme=dark|light] [--reduced-motion]`. Both drive the real
renderer through the TEST-ONLY fixture bridge; nothing touches a real profile, playit or Minecraft.

## 2. Before / after pairs

Every pair below exists at both sizes and in both themes with the same file name pattern
(`<state>--<theme>-<W>x<H>.png`); the table names the dark 1440×900 file. "7/7" marks what this card changed.

| state | before | after | what improved |
|---|---|---|---|
| shell-splash | `baseline\shell-splash--dark-1440x900.png` | `final\shell-splash--dark-1440x900.png` | Restyled splash: one centred logo mark, a progress line and a plain status line, the same in both themes. |
| home-empty-first-run | `baseline\home-empty-first-run--dark-1440x900.png` | `final\home-empty-first-run--dark-1440x900.png` | One welcome with one **Create a server** button and four short steps; the old "Add an always-on PC" step is gone; no empty "Your servers" label or concurrency rule above the welcome (P-15). |
| home-library | `baseline\home-library--dark-1440x900.png` | `final\home-library--dark-1440x900.png` | World cards with one status pill, "Stored on this PC" instead of "Hosted by unknown", the join address as a labelled copy field; one page header with New server / Import (P-12, P-34). |
| home-server-running | `baseline\home-server-running--dark-1440x900.png` | `final\home-server-running--dark-1440x900.png` | "Mossy Hollow is running" strip with Open / Stop server; the other world dims in the sidebar. |
| home-update-banner | `baseline\home-update-banner--dark-1440x900.png` | `final\home-update-banner--dark-1440x900.png` | One banner plus one sidebar pill, instead of banner + pill + NEW badge + dot + card badge + toast (P-14). |
| home-error-banner | `baseline\home-error-banner--dark-1440x900.png` | `final\home-error-banner--dark-1440x900.png` | The plain error keeps its message and gains **Copy details**; it sits in the content column under the title bar. |
| home-group-hosted-elsewhere | `baseline\home-group-hosted-elsewhere--dark-1440x900.png` | `final\home-group-hosted-elsewhere--dark-1440x900.png` | "Hosted by Bob" pill with Bob's avatar and a muted line instead of a contradictory address/state (P-10). |
| home-incoming-handoff | `baseline\home-incoming-handoff--dark-1440x900.png` | `final\home-incoming-handoff--dark-1440x900.png` | **7/7:** the offer is a styled card under the title bar (it pushed the window buttons down, unstyled) and says "Bob's PC wants to hand a world over to this PC" instead of "offers world revision … authorize". |
| server-overview-stopped | `baseline\server-overview-stopped--dark-1440x900.png` | `final\server-overview-stopped--dark-1440x900.png` | World header with kind line, status pill, Rename…, one primary Start server; 7 tabs instead of 10 (P-01); facts row with a join-address copy field; "Refresh data" no longer wraps at 1000×700. |
| server-overview-starting | `baseline\server-overview-starting--dark-1440x900.png` | `final\server-overview-starting--dark-1440x900.png` | Lifecycle stepper and amber pill. **7/7:** Performance says "Starting…" and Tick health "Measured once the server has finished starting." instead of "Not running / Start the server". |
| server-overview-running | `baseline\server-overview-running--dark-1440x900.png` | `final\server-overview-running--dark-1440x900.png` | Hosting pill, red Stop server, "Measuring…" in grey until the first reading (live values: `final\tools-performance-live--*`). |
| server-overview-stopping | `baseline\server-overview-stopping--dark-1440x900.png` | `final\server-overview-stopping--dark-1440x900.png` | Stepper Saving world → Stopping JVM → Snapshotting → Saved. **7/7:** Performance "Stopping…", Tick health "The server is stopping." |
| server-overview-crashed | `baseline\server-overview-crashed--dark-1440x900.png` | `final\server-overview-crashed--dark-1440x900.png` | Crash card first with **Start again** / Inspect crash reports; the header button reads Start again instead of Stop (P-11). |
| server-overview-public-live | `baseline\server-overview-public-live--dark-1440x900.png` | `final\server-overview-public-live--dark-1440x900.png` | Join address as a copy field; header, Overview and Addresses agree. |
| server-overview-public-approve | `baseline\server-overview-public-approve--dark-1440x900.png` | `final\server-overview-public-approve--dark-1440x900.png` | Overview stays calm; the approval steps live on Sharing → Addresses (`final\c6-addr-approve--*`). |
| server-overview-group-owner | `baseline\server-overview-group-owner--dark-1440x900.png` | `final\server-overview-group-owner--dark-1440x900.png` | "No group address yet" is muted, not accent green (P-41). |
| server-overview-group-hosted-by-friend | `baseline\server-overview-group-hosted-by-friend--dark-1440x900.png` | `final\server-overview-group-hosted-by-friend--dark-1440x900.png` | One "Bob is hosting this server" banner with live stats, Performance labelled "On Bob's PC", no duplicated "Unavailable" CPU (P-10). **7/7:** Start/Stop stay on the title row above the banner. |
| server-overview-rename | `baseline\server-overview-rename--dark-1440x900.png` | `final\server-overview-rename--dark-1440x900.png` | Inline rename with counter, Save / Cancel; focus lands in the field. |
| server-console-stopped | `baseline\server-console-stopped--dark-1440x900.png` | `final\server-console-stopped--dark-1440x900.png` | Filter, Copy, Follow output and a command box that says it works while running. |
| server-console-running | `baseline\server-console-running--dark-1440x900.png` | `final\server-console-running--dark-1440x900.png` | Coloured levels, warn count; **Jump to latest** when scrolled up (`final\tools-console-paused--*`). |
| server-players-stopped | `baseline\server-players-stopped--dark-1440x900.png` | `final\server-players-stopped--dark-1440x900.png` | Flat rows. **7/7:** "Server offline" and "Start the server to see who's online." instead of "Unavailable / Unavailable online" and "No player names reported." Empty running list: `final\c6-players-empty--*` ("0 / 20 online", "No players online."). |
| server-players-running | `baseline\server-players-running--dark-1440x900.png` | `final\server-players-running--dark-1440x900.png` | "3 / 20 online", Kick / Ban per row, whitelist state on one line. |
| server-mods-stopped | `baseline\server-mods-stopped--dark-1440x900.png` | `final\server-mods-stopped--dark-1440x900.png` | Compact installed cards, client pack exports, Modrinth browser below; **Undo** toast after a change (`final\tools-mods-undo-toast--*`). |
| server-backups-stopped | `baseline\server-backups-stopped--dark-1440x900.png` | `final\server-backups-stopped--dark-1440x900.png` | Save backup / Free up space on top, "Copy to another drive" instead of OFF-PC MIRROR, Pin / Restore per backup. Empty state: `final\c6-backups-empty--*` ("No backups yet. One is saved each time you stop the server."). |
| server-multi-host-stopped | `baseline\server-multi-host-stopped--dark-1440x900.png` | `final\server-multi-host-stopped--dark-1440x900.png` | Now **Sharing → Group**: signed out says so once, not four times (P-15). **7/7:** intro "This is this world's group. Add friends on the Friends page, then invite them to host it here." |
| server-multi-host-group-owner | `baseline\server-multi-host-group-owner--dark-1440x900.png` | `final\server-multi-host-group-owner--dark-1440x900.png` | The group's world card, members, **Keep this group online**, Invite a friend, Group settings…, Disband with an in-page confirmation. |
| server-multi-host-group-member | `baseline\server-multi-host-group-member--dark-1440x900.png` | `final\server-multi-host-group-member--dark-1440x900.png` | **7/7:** the card says "Bob is hosting the world right now" (it said "waiting with the group. Press Start server to host it here" next to the "Hosted by Bob" banner), drops "has not published a join address" when the banner shows it, and "With Bob · hosting" keeps the name's case. |
| server-tunnels-stopped | `baseline\server-tunnels-stopped--dark-1440x900.png` | `final\server-tunnels-stopped--dark-1440x900.png` | Now **Sharing → Addresses**: one plain sentence, one address card, a Bedrock row that links to its switch. |
| server-tunnels-public-live | `baseline\server-tunnels-public-live--dark-1440x900.png` | `final\server-tunnels-public-live--dark-1440x900.png` | "Your world is open to friends" with a copy field; Bedrock address and port when on (`final\c6-addr-bedrock--*`). |
| server-tunnels-group-owner | `baseline\server-tunnels-group-owner--dark-1440x900.png` | `final\server-tunnels-group-owner--dark-1440x900.png` | Group worlds explain the shared address once; no relay / route / provider words or raw status codes (P-12, P-16). |
| server-scheduler-stopped | `baseline\server-scheduler-stopped--dark-1440x900.png` | `final\server-scheduler-stopped--dark-1440x900.png` | Now **Settings → Automation**: flat rows, plain cadence, Undo after delete (`final\tools-schedules--*`). |
| server-settings-stopped | `baseline\server-settings-stopped--dark-1440x900.png` | `final\server-settings-stopped--dark-1440x900.png` | Now **Settings → Server**: properties grouped with one help line each, switches unboxed, unsaved-changes count (`final\tools-settings-unsaved--*`). |
| server-files-stopped | `baseline\server-files-stopped--dark-1440x900.png` | `final\server-files-stopped--dark-1440x900.png` | Now **Settings → Storage**: full paths with copy buttons; opening the tab no longer opens File Explorer (P-08). |
| friends-signed-out | `baseline\friends-signed-out--dark-1440x900.png` | `final\friends-signed-out--dark-1440x900.png` | One account card and three "how groups work" steps instead of three empty boxes. |
| friends-signed-in | `baseline\friends-signed-in--dark-1440x900.png` | `final\friends-signed-in--dark-1440x900.png` | Account on one line; Requests & invites in one list; groups and friends as calm lists with presence dots; **New group**. |
| dialog-group-row-menu | `baseline\dialog-group-row-menu--dark-1440x900.png` | `final\dialog-group-row-menu--dark-1440x900.png` | The row menu uses the app's one menu style. |
| dialog-group-settings | `baseline\dialog-group-settings--dark-1440x900.png` | `final\dialog-group-settings--dark-1440x900.png` | Group settings is a right-side sheet with plain labels (Invitation address, Address, Port). |
| dialog-account-sign-in | `baseline\dialog-account-sign-in--dark-1440x900.png` | `final\dialog-account-sign-in--dark-1440x900.png` | Restyled sign-in: field help under each field, one primary button, plain links. |
| dialog-profile-signed-out | `baseline\dialog-profile-signed-out--dark-1440x900.png` | `final\dialog-profile-signed-out--dark-1440x900.png` | Profile sheet with one sign-in button. |
| dialog-profile-signed-in | `baseline\dialog-profile-signed-in--dark-1440x900.png` | `final\dialog-profile-signed-in--dark-1440x900.png` | Profile · Account switch; "Sign in again" is a small link, not a big button while signed in (P-19). |
| dialog-notifications | `baseline\dialog-notifications--dark-1440x900.png` | `final\dialog-notifications--dark-1440x900.png` | A small popover by the bell; unread rows have a dot instead of a thick bar. |
| dialog-storage-location | `baseline\dialog-storage-location--dark-1440x900.png` | `final\dialog-storage-location--dark-1440x900.png` | Restyled. **7/7:** the capture now passes the dialog's real input, so the folder path and free space show (the baseline "–" was the capture tool passing wrong field names, not an app bug). |
| settings-appearance | `baseline\settings-appearance--dark-1440x900.png` | `final\settings-appearance--dark-1440x900.png` | "App settings" (no second "Settings", P-03) with Appearance / App / Advanced; rows instead of boxes; every accent passes contrast. |
| settings-app | `baseline\settings-app--dark-1440x900.png` | `final\settings-app--dark-1440x900.png` | Window & startup and Updates as calm rows; the save bar only where saving is needed. |
| settings-app-update-available | `baseline\settings-app-update-available--dark-1440x900.png` | `final\settings-app-update-available--dark-1440x900.png` | Version, notes and Download update once; download progress bar (`final\c6-update-downloading--*`). |
| settings-advanced-direct-transfers-open | `baseline\settings-advanced-direct-transfers-open--dark-1440x900.png` | `final\settings-advanced-direct-transfers-open--dark-1440x900.png` | Direct transfers have their own Advanced category instead of hanging under every category (P-06). **7/7:** tag "This PC only" instead of "Fingerprints". |
| settings-network | `baseline\settings-network--dark-1440x900.png` | — (screen removed) | Removed by Always-on 2/2 (Displayed player address, Relay select). Replaced by Sharing → Group → **Keep this group online** (`final\ao-*`); `final\ao-old-settings-network--*` shows App settings without it. |
| setup-first-run-empty | `baseline\setup-first-run-empty--dark-1440x900.png` | `final\setup-first-run-empty--dark-1440x900.png` | Same welcome as Home; the guide opens with its choices. |
| setup-1-choose | `baseline\setup-1-choose--dark-1440x900.png` | `final\setup-1-choose--dark-1440x900.png` | Choices first (Create / Modpack / Existing folder / Join a friend) with a Recommended tag (P-20). |
| setup-1-create-form | `baseline\setup-1-create-form--dark-1440x900.png` | `final\setup-1-create-form--dark-1440x900.png` | World preview with "Still needed" chips, numbered sections, loader tiles in one grid. **7/7:** a missing version list shows "Couldn't load Minecraft versions. Check your internet connection, then try again." instead of a JavaScript error. |
| setup-1-modpack | `baseline\setup-1-modpack--dark-1440x900.png` | `final\setup-1-modpack--dark-1440x900.png` | Modpack search with a clear Back link and an empty-result line. |
| setup-1-existing-server | `baseline\setup-1-existing-server--dark-1440x900.png` | `final\setup-1-existing-server--dark-1440x900.png` | One confirmation line and one primary Continue. |
| setup-2-address | `baseline\setup-2-address--dark-1440x900.png` | `final\setup-2-address--dark-1440x900.png` | "Connect playit.gg once" card with one button; plain error titles and **Manage agents on playit.gg** (`final\c6-setup-address-*`). **7/7:** that link waits while the app is busy. |
| setup-3-memory | `baseline\setup-3-memory--dark-1440x900.png` | `final\setup-3-memory--dark-1440x900.png` | Memory slider with zones and presets; advanced Java collapsed. |
| setup-4-friends | `baseline\setup-4-friends--dark-1440x900.png` | `final\setup-4-friends--dark-1440x900.png` | **7/7:** no longer points at the removed "Multi-host" page; names Sharing → Group and the Friends page. |
| setup-5-done | `baseline\setup-5-done--dark-1440x900.png` | `final\setup-5-done--dark-1440x900.png` | Checklist with done / not-done marks and a short How to play box. |
| legacy-multi-host-always-on-forced | `baseline\legacy-multi-host-always-on-forced--dark-1440x900.png` | — (screen removed) | The hidden pairing screen was removed by Always-on 2/2; its replacement is the **Keep this group online** switch (`final\ao-switch-off`, `ao-on-online-*`, `ao-friend-*`, `ao-owner-request`, `ao-migrated`). |

New states with no baseline (screens the redesign added or made reachable): `shell-command-palette*`, `shell-shortcuts`,
`shell-sidebar-collapsed`, `shell-focus-ring`, `tools-*`, `ao-*`, `social-*`, `c6-*` — all in `final\`.

## 3. What this card found and fixed

Found by looking at all 127 final states at 1000×700 dark (32 contact sheets, each opened and read), a light 1440×900
sample of 24 key states, the 2560×1440 / 150 % / reduced-motion sets, and by walking the journeys below:

1. A world stored with another group said "Choose that group in Settings → Relay" (UI and four core/main messages);
   that control was removed by Always-on 2/2. Messages now name the real repair: the app re-attaches the world to the
   group that stores it at start-up (`repairGroupBindings`) when that group's PC is on.
2. `#setup-address-agents` stayed enabled while the app was busy.
3. The direct-transfers summary was tagged "Fingerprints".
4. The setup guide's Friends step, a Storage hint and five core messages still sent people to "Multi-host" (page, tab,
   "Multi-host Start", "Multi-host → Recover stuck host"); two Settings → Automation tooltips said "multi-host groups …
   ownership handoffs".
5. Starting / stopping worlds showed "Not running" and "Start the server to measure TPS" next to a Starting… button;
   Players showed "Unavailable / Unavailable online".
6. Sharing → Group (member, friend hosting) said "The world is waiting with the group. Press Start server to host it
   here" and "has not published a join address" beside a "Bob is hosting" banner that showed the address; the holder
   pill lower-cased names ("With bob").
7. The incoming hand-off offer rendered above the title bar, unstyled, in jargon.
8. With the live-host banner showing, Start/Stop dropped to their own row under the banner.
9. The setup guide printed a raw JavaScript error when the version list came back empty.
10. Two `desktop-feature-qa` scenarios failed before this card: Profile measured mid-slide (13 px off-window) and an
    outdated members-line expectation. The test now measures the sheet at rest and expects the live-host wording.

Not changed (judged fine or out of scope): the Disband help paragraph is long but accurate; Group settings →
Invitation address keeps technical wording under its "Advanced" tag; App settings → Advanced keeps developer words
(fingerprint, listener, peer) inside the collapsed direct-transfers section, which is a developer feature; the
owner-side "This PC still holds the stopped world" next to "Waiting with the group" in `server-multi-host-group-owner`
comes from fixture data that contradicts itself (this PC's record says it holds the world while the group says the
group does), not from the renderer.

## 4. Environments and journeys

| check | how | result |
|---|---|---|
| 1000×700 and 1440×900, dark and light | `redesign-baseline.mjs`, all 127 states | 508 captures, 0 failed states, 0 page errors (both runs) |
| 1920×1080 light, 2560×1440 dark + light | `--sizes`, 16 key states | captured; content keeps the centred column (sidebar + one column, no stretched lines) |
| reduced motion (OS preference) | `--reduced-motion` + walkthrough `--reduced-motion` | no element stuck mid-animation; one CSS rule set (tokens.css) zeroes every animation and transition for both the OS preference and the app's Motion setting |
| 150 % display scaling | `--scale=1.5` (Chromium device scale factor; 1000×700 window = 1500×1050 px) | text, icons, hairlines and switches crisp; no clipping |
| keyboard-only journeys (brief §10C) | `redesign-walkthrough.mjs` at 1000×700 dark, 2560×1440 light, 1000×700 light reduced | 9/9 each: open & navigate (Ctrl+K, Alt+1…7, Alt+↑/↓, Ctrl+1/2/,, Alt+←), create a world (Ctrl+N → createServer), start (Ctrl+Enter) and stop, copy join address (Ctrl+Shift+C), create a group (Friends → New group → Sharing → Group → Create), invite a friend (accountSend), App settings (arrows, Space, Save), error banner Dismiss, Escape closes Profile and returns focus |
| visible focus | walkthrough Tab walk on Home, World overview, Friends, App settings | 21 / 21 / 22 / 24 stops, 0 without a focus indicator |
| console and page errors | walkthrough listens to `console` errors and `pageerror` | 0 and 0 in all three runs |
| contrast | `tools/redesign-contrast-check.mjs` | all accent × theme pairs ≥ 4.5:1 |
| app logs | the fixture has no backend, so there are no main-process logs to read; renderer console errors are covered above | — |

## 5. Preservation inventory (`audit.md` §2)

Method: `--inventory` on the final renderer lists every element id (`final\inventory\inventory.json`, 881 ids; baseline
820). Every id named in the audit's tables is present except the 45 ids of the old always-on screens, which Always-on 2/2
removed on purpose. IPC: the renderer calls 110 methods (baseline 113); the six it no longer calls (`alwaysOnEnable`,
`alwaysOnNewCode`, `pairAlwaysOn`, `checkGameGateway`, `saveGameGateway`, `saveRelay`) belonged to those screens and are
replaced by `keepOnlineSet`, `keepOnlineApprove`, `keepOnlineStatus`; no method was removed from `ipc-policy.ts` or the
preload list. "Works" = exercised by the walkthrough, by the focused test files below, or by the earlier cards' tests;
the full suite runs in the test-build card.

| # | feature | status | where it is now |
|---|---|---|---|
| I-01 | App navigation | ✅ | sidebar Home, Friends; App settings in the sidebar footer; arrow keys; Ctrl+1/2/, |
| I-02 | Server rail | ✅ | sidebar "Worlds" with live dots, + new server |
| I-03 | Setup guide entry | ✅ | sidebar footer, Home empty state, palette |
| I-04 | Profile chip | ✅ | sidebar footer → Profile sheet |
| I-05 | Notifications | ✅ | bell → popover |
| I-06 | Quit safely | ✅ | sidebar footer power button, tray |
| I-07 | Update pill, version | ✅ | sidebar footer (one update cue) |
| I-08 | Window controls | ✅ | title row (unchanged) |
| I-09 | Activity + busy line | ✅ | title row |
| I-10 | Update banner | ✅ | banner column under the title bar |
| I-11 | Error banner + undo mods | ✅ | banner column, + Copy details |
| I-12 | App notice, incoming hand-off | ✅ | banner column under the title bar (moved there by 7/7) |
| I-13 | Splash, group sync on load | ✅ | splash overlay (restyled) |
| I-14 | Toasts | ✅ | bottom-right, with tone icons and Undo/View actions |
| I-15 | Tray / View menu | ✅ (not re-inspected: native menus are outside the renderer) | `menu.ts` unchanged |
| I-20 | World cards | ✅ | Home → Your worlds |
| I-21 | New server / Import | ✅ | Home header, rail +, palette, Ctrl+N |
| I-22 | Running strip | ✅ | Home "… is running" with Open / Stop server |
| I-23 | Empty state + checklist | ✅ | Home empty state (no always-on step) |
| I-30 | World header + status | ✅ | world header |
| I-31 | Rename | ✅ | header **Rename…** → inline form |
| I-32 | Start / Stop / Force stop / stepper | ✅ | header right; Force stop while stopping; stepper under the header |
| I-33 | Start trust notice | ✅ | Settings → Server → Advanced launch settings |
| I-34 | Recovery actions | ✅ | header row when needed (Confirm stopped & recover), group recovery on Sharing → Group |
| I-35 | Hosted elsewhere banner + stats | ✅ | header banner (Start/Stop beside the name since 7/7), Performance "On Bob's PC" |
| I-36 | Action hint, publish pending + Retry | ✅ | under the header |
| I-37 | Tabs + Refresh data | ✅ | 7 tabs + sub-tabs; Refresh data at the right of the tab row |
| I-38 | Crash diagnosis | ✅ | Overview top |
| I-39 | Overview facts | ✅ | Overview facts row (copy field) |
| I-40 | Performance + tick health | ✅ | Overview |
| I-41 | Console peek, technical details | ✅ | Overview |
| I-42 | Console | ✅ | Console tab |
| I-43 | Crash reports | ✅ | Console tab |
| I-44 | Players, whitelist, actions | ✅ | Players tab |
| I-45 | Operators, saved lists | ✅ | Players tab |
| I-46 | Installed mods, client pack, safety, undo | ✅ | Mods tab |
| I-47 | Modrinth browser | ✅ | Mods tab (`/` focuses search) |
| I-48 | Backups | ✅ | Backups tab |
| I-49 | The group's world card (give back, check, recover stuck host) | ✅ | Sharing → Group (shown when there is something to do) |
| I-50 | Hosting with friends, members | ✅ | Sharing → Group |
| I-51 | Invite a friend to host | ✅ | Sharing → Group → Invite |
| I-52 | Leave / Disband | ✅ | Sharing → Group (in-page confirm), Friends row menu |
| I-53 | This PC's always-on role | ↪ replaced | Always-on 2/2: Sharing → Group → **Keep this group online** (old role can still be turned off there) |
| I-54 | Legacy pairing screen | ↪ removed | Always-on 2/2 (it was unreachable in 0.8.2) |
| I-55 | Own public address card | ✅ | Sharing → Addresses (+ Overview copy field) |
| I-56 | Group address | ✅ | Sharing → Addresses |
| I-57 | Always-on PC address | ↪ replaced | Always-on 2/2: the group address shown in Keep this group online |
| I-58 | Own playit agent (advanced) | ✅ | Sharing → Addresses → Advanced (collapsed) |
| I-59 | Scheduler | ✅ | Settings → Automation |
| I-60 | server.properties | ✅ | Settings → Server |
| I-61 | Bedrock switch | ✅ | Settings → Server (address on Sharing → Addresses) |
| I-62 | Memory | ✅ | Settings → Server |
| I-63 | Start with app / restart after crash | ✅ | Settings → Server (Automation & crash recovery card) |
| I-64 | Upgrade Minecraft / loader | ✅ | Settings → Server |
| I-65 | Advanced launch settings | ✅ | Settings → Server (collapsed) |
| I-66 | Files: paths, open folder, change location | ✅ | Settings → Storage |
| I-67 | File list/read/write IPC (no UI) | ✅ | unchanged |
| I-70 | Account strip | ✅ | Friends header line + Profile → Account |
| I-71 | Requests & invites | ✅ | Friends → Requests & invites; toast with View |
| I-72 | Hosting groups + row menu | ✅ | Friends → Your hosting groups |
| I-73 | Friends list, add friend | ✅ | Friends → Friends |
| I-74 | Group settings | ✅ | Group settings sheet (Friends row menu + Sharing → Group) |
| I-80 | Appearance | ✅ | App settings → Appearance |
| I-81 | Sound | ✅ | App settings → Appearance → Sound |
| I-82 | Displayed player address (stable-address switch) | ↪ removed | Always-on 2/2 removed App settings → Network; the setting stays in saved data (`persistentAddress`, default off) but has no switch any more — flagged below |
| I-83 | Relay select | ↪ replaced | Always-on 2/2: per-group Keep this group online; worlds re-attach to the group that stores them at start-up |
| I-84 | Window & startup | ✅ | App settings → App |
| I-85 | Updates | ✅ | App settings → App → Updates |
| I-86 | Save bar | ✅ | App settings |
| I-87 | Direct PC-to-PC transfers | ✅ | App settings → Advanced |
| I-90 – I-97 | Setup guide and its five steps | ✅ | setup dialog (choices first) |
| I-98 | Sign-in dialog | ✅ | dialog |
| I-99 | Profile | ✅ | Profile sheet: Profile · Account |
| I-100 | Notifications | ✅ | popover (same ids) |
| I-101 | Storage location dialog | ✅ | dialog |
| I-102 | Legacy invite-code IPC (no UI) | ✅ | unchanged; busy labels kept |

## 6. Not checked / limits (said plainly)

- **Linux (mini PC, Omarchy/Hyprland, Wayland): not tested.** The only display there runs the user's live SeedHost;
  opening a fixture window on it was not done. Nothing in this card is Linux-specific, but frameless-window behaviour,
  fonts and scaling on Hyprland are unverified.
- **The packaged app on real data was not opened** (by rule). Everything above is the real renderer with the TEST-ONLY
  fixture bridge: no backend, playit, account directory or Minecraft. Real playit approval windows, real hand-offs and
  two-PC group behaviour are not covered by these pictures.
- **150 % scaling** is Chromium's device scale factor on a 100 % Windows desktop, not a real Windows display-scaling
  change (which also affects the native frame and the tray).
- **Native menus** (tray, View menu) and the Windows "Security Alert" / file pickers are outside the renderer.
- **I-82**: there is no switch any more for the old "stable address" (persistentAddress) setting. Its replacement is
  the per-group shared address; if anyone relied on the switch, it needs a decision, not a renderer fix.
- The full test suite was not run here; the test-build card runs it once.
