# SeedHost desktop renderer

## Surface and files

This is an **Operate** surface, not a marketing page or simulated dashboard:

- **Frameless window, no title strip:** the sidebar (with the brand at its top) reaches the top edge; a transparent, borderless drag row on the page carries the live activity line (`#activity-message`, with a ready / busy / offline dot) and minimize / fullscreen ⇄ borderless / close. The window test asserts there is no title band. Borderless offers only fullscreen; fullscreen offers only borderless. F11 toggles; Esc leaves fullscreen when no dialog or text field has focus.
- **Splash** inside the one app window. It is never a second `BrowserWindow`, so QA's `firstWindow()` and `getAllWindows()[0]` stay the app window. It covers the first authoritative state read (at least 1.3 s, so the mark finishes drawing) and is never shown for more than 6 s. The first-run setup guide is modal and opens above it.
- **Sidebar page tabs** (vertical ARIA tablist; arrow keys, Home and End move between them):
  - **My server** (`#operate-panel`): a status marquee with four gauges and a ticker that mirrors state and offers no actions; the server card (getting started, how to join, lifecycle buttons, latest console line, always-on PC, technical details); backups; mods; advanced launch settings.
  - **Console** (`#console-panel`): the tab is hidden until a server exists.
  - **Friends** (`#peers-panel`): a Configure surface with **Invite a friend** / **I have an invitation** intent buttons, one focused form, local invitation review, group membership/custody, player-only instructions, and folded *Advanced: direct PC-to-PC transfers*.
  - **Settings** (`#settings-panel`): category tabs **Appearance**, **Network** (displayed player address, relay) and **App** (close button, start at login).
  - Only the selected tab is marked active, and focus stays on the tab that was clicked.
  - **Setup guide** is a separate button that opens the dialog.
- **Setup guide** (`#setup-dialog`): a two-column dialog with a rail (`.setup-rail`, the five `[data-setup-step]` buttons) and a content column. Game type (`.option-tile`) and memory (`.chip-options`) are radio tiles and chips. The hidden `#setup-loader`, `#setup-memory` and `#setup-runtime-memory` selects (`.select-bridge`, not tab-reachable) stay the form values the guide reads and validates. Picks write into them, and programmatic or `selectOption` changes flow back onto the tiles (`syncBridges`).
- **Memory sliders** (`#setup-runtime-memory` and Settings' `#settings-memory-slider`) share one guide in `dashboard.js` (`window.seedDashboard.memory`): `max` is this PC's memory from `state.system.totalMemoryMiB`, presets above it are disabled, and `.has-zones` paints the track from `--ram-low-end` / `--ram-high-start` (set through CSSOM, which the CSP allows) with `--warning` / `--success` / `--danger`. `#setup-memory-zone` / `#settings-memory-zone` (`.ram-zone[data-zone=low|good|high]`) name the zone, which is also in `aria-valuetext`.
- **Brand:** the visible name is **Seed Hosting**; the mark (cream seed sprouting two green leaves on a fixed forest-green tile, independent of the accent) is the `#logo` symbol and `tools/generate-icon.mjs` uses the same geometry. Decorative `svg.phyllo` elements are filled at load with a golden-angle (sunflower) seed spiral.
- **Create a world:** `.world-preview` mirrors the form live (`renderWorldPreview`: name, game type, version, memory, and the missing items before creation). `#setup-random-name` rolls a friendly name.
- **Page visibility** lives on the page wrappers. Sections the state hides (`#console-section`, `#mods-details`, …) are inside them, so the two never fight over `hidden`. `revealElement` opens the page or category that holds a control before validation focuses it. QA scripts do the same through `reveal()` in `tools/desktop-test-setup.mjs`, by clicking the real tabs.
- **Appearance** (theme dark / light / system, five accents, surface Soft or Tactile, density, motion, close behavior) lives in `localStorage` under `seedhost.appearance`. It applies instantly and falls back to defaults if storage is unavailable. The Sound card next to it keeps interface sounds on/off and volume under `seedhost.sounds`. It is separate from the backend settings form; *Save settings* appears only on the Network and App categories, or while edits are unsaved.
- **Design:** clean and crisp. Depth comes from tonal steps (page → card → raised control), hairline borders and tight shadows; inputs and tracks sit in inset wells. There is deliberately no bloom: no glows, cloud gradients or backdrop blur. The standard dark mode is a deep ink (`#0f1116` page, `#161920` cards). Tactile adds crisp bevels and console scanlines. Affordance never relies on shadow alone: accent colour, borders and focus rings carry it, and text tokens meet WCAG AA in both themes. No external assets, fonts, packages, or build step. Icons are an inline SVG sprite. `tools/generate-icon.mjs` rasterizes the same mark to `icon.png` (window and tray) and `icon-256.png` (Linux launcher).
- **Layout:** the minimum window is **1000 × 700**. `tests/desktop-window.test.mjs` audits overlap, clipped text and horizontal overflow on every page and settings category, in both themes, compact density and fullscreen.

Runtime files are `apps/desktop/index.html`, `apps/desktop/style.css`, and `apps/desktop/renderer.js`. Main and preload are separate and are not implemented by these files.

## Bridge contract

The only privileged interface is `window.seedhost.call(method, payload)`, returning a Promise. Rejected promises show the actual error in a dismissible alert. The renderer contains no fallback data or standalone mock mode. Opening its HTML outside the Electron application, without a bridge, shows an honest unavailable error and blocks actions.

| Method | Payload |
| --- | --- |
| `getState` | None |
| `importServer` | None; main opens the native folder picker |
| `createSnapshot` | None |
| `saveProfile` | `{ executable, args: string[] }` |
| `startServer` | None |
| `stopServer` | None |
| `sendCommand` | `{ command }` |
| `saveSettings` | `{ persistentAddress, gatewayAddress, startAtLogin }` |
| `startPeerListener` | None |
| `addPeer` | `{ name, fingerprint, host, port }` |
| `sendSnapshot` | `{ fingerprint }` |
| `previewInvite` | `{ code }`; local-only validated decoding, no token in result, no enrollment/network request |
| `joinWithInvite` | `{ code, name }`; independently decoded native consent before enrollment |
| `createInvite` / `listFriends` | None; require a configured relay |
| `getWindowState` / `windowMinimize` / `windowToggleFullscreen` | None; returns `{ fullScreen, maximized }` |
| `windowClose` | None; same as closing the window (hides to tray) |
| `quitApp` | None; runs main's safe-quit path (busy / hosting checks and native confirmation) |
| `groupHostingOverview` | None; for each group world in the library, `{ serverId, hosting, holder, holderName, holderIsThisPc, error }` from the relay's status |
| `groupHostStats` | `{ id }`; `{ serverId, hosting, holder, holderName, holderIsThisPc, hostingForMs, endpoint, stats, statsAgeMs }`. Asking is what makes the host sample |

`getState` returns `{ version, deviceId, settings, server, peers, logs, peerEndpoint, busy }` as specified by the app contract. `deviceId` is displayed and copied verbatim as the device fingerprint; main must supply its public peer identity, never a private key. Ownership is expected to be a ledger object with `state` and `owner`; hosting and snapshots require `state === 'owned'` and `owner === deviceId`. Missing, uncertain, foreign, offered, or transferred ownership fails closed.

Process states recognized by the renderer are `offline`, `failed`, `starting`, `running`, and `stopping`. Only `offline` / `failed` are treated as stopped. Unknown process states block import, profile edits, snapshots, and start. Commands require `running`; Stop is available for `running` or `starting` when the app is not busy. Backend checks remain authoritative.

## Update and action rules

- Initial authoritative read, then a one-second delay between reads while visible. Hidden windows stop scheduling polls; becoming visible reads immediately. Reads coalesce so no two `getState` requests overlap.
- One mutation at a time. Local pending state and main’s `busy` disable mutations. Polling continues during a pending operation so actual logs / process state can update.
- Every completed or rejected mutation gets an authoritative read-back after any older polling read finishes. Profile, settings, and peer saves explicitly compare the saved fields before clearing drafts.
- State / connection failures disable actions. A later successful state read can clear a recovered connection error; polling does not dismiss an operation error.
- Polls preserve unsaved profile and settings edits. Importing a different server resets that server’s profile draft. Start is blocked while its profile has unsaved edits.
- Snapshot creation and sending are unavailable while hosting, starting, stopping, or under uncertain ownership. Snapshot send requires a confirmation dialog showing the full recipient fingerprint and snapshot ID. A changed snapshot / removed peer invalidates that confirmation.
- Empty console, absent server, no peers, and inactive listener states are explicit. Saved peers are not presented as connected peers. Counts come only from the actual returned peer array.

## Sound cues

- `apps/desktop/sounds.js` owns `window.seedSounds`. Every cue is a short two- or three-note Web Audio tone synthesised at play time: no audio file ships, nothing is fetched, and the CSP below needs no `media-src`.
- Sound set (eight cues): `click` (a switch or segmented setting changed), `confirm` (a deliberate send or destructive step: delete, restore, leave or disband, invite or friend request sent), `success` (create, import, backup, save, join a group / accept an invitation or friend, create a hosting group, success toast), `error` (an error banner or error toast), `start` / `stop` (the user's own Start or Stop verified), `receive` (a new friend request or hosting invitation), `transfer` (an update download, mod install/update, export or backup mirror finished).
- Central mapping: `ACTIONS` in `sounds.js` maps bridge method names (plus `errorShown`, `successShown`, `requestReceived`, `toggle`) to cues; `seedSounds.action(name)` is the only way callers sound. Anything not listed is silent, so new methods never chime by default. `runAction` sounds its method once after verified read-back (the toast it shows passes `null` so it is not doubled); `accounts.js` sounds each social action after the directory confirms it; `showToast` takes an optional fourth argument naming the action or `null`.
- No spam: nothing plays until the user's first click or key press, so app load (first state read, post-update toast, requests already pending) is silent. Background polling never calls in; a failed state read (`showError(..., 'state')`) is shown but silent, and a re-shown identical banner does not re-sound. Requests are keyed by id (`seedSounds.once`) and the first request sync after sign-in is a silent baseline. An update download sounds only if the user started it. The same cue fired twice within 400 ms (banner + toast for one failure) is heard once.
- Settings → Appearance → **Sound**: on/off (default on) and volume 0–100 % (default 40 %, peak gain 0.28 × volume) persist in `localStorage` under `seedhost.sounds`, like `seedhost.appearance`, and fall back to defaults if unreadable. Muting disables the slider and silences every cue.
- Tests: `tests/sounds-mapping.test.mjs` (pure table, gesture arming, dedupe, storage round-trip in a VM) and `tests/sounds-renderer.test.mjs` (real renderer in headless Chromium with a TEST-ONLY bridge and a recording `AudioContext`; not audio-hardware or Electron evidence).

## Someone else is hosting

- `apps/desktop/hosting.js` (`window.seedHosting`) owns the pure mapping and a small controller; `hosting.css` styles it.
- **Home:** each card's state pill is `homeState(entry, remote, deviceId)`: **Running on this PC** (green), **Hosted by
  <name>** (accent colour, tinted pill and a pulsing live ring, the card border picks up the accent), or **Stopped**
  (grey). Only a group world whose relay reports a live host session for another PC is "hosted elsewhere"; an
  unreachable relay is shown as Stopped, never as hosted. The overview (`groupHostingOverview`) is read every 5 s only
  while Home is on screen and the window is visible.
- **Server page:** `#hosted-elsewhere` sits in the shared server header (so it is on every section of that server). It
  says who is hosting, since when, the published join address, and the host PC's CPU %, RAM used / total, server
  memory, players online and uptime. `groupHostStats` is read every 5 s only while that server's page is open and
  visible. `data-stats-state` is `live`, `stale` (older than 15 s: **Last updated Xs ago**, values dimmed), `waiting`
  or `unavailable` (a plain message; the banner stays if Home already knows who hosts). The stat cells wrap onto a
  second row (`auto-fit`) rather than cut a value off, so all five read in full at the minimum 1000 × 700 window.
- **Server header agrees with the banner:** `seedHosting.hostedElsewhere(id)` returns the live remote host's name
  (the page's own stats reply first, else Home's overview) and `seedhost-hosting-changed` fires when it changes.
  While it names someone and this PC's copy is stopped, `renderer.js` shows the header pill as **Hosted by <name>**
  (`.badge.is-elsewhere` with the same pulsing dot), replaces the "Press Start server to sync…" hint with
  "<name> is hosting right now; you can host after they stop.", hides the group recovery line (the relay refusing
  this PC's recovery read is the expected answer then, not an error) and gives the sidebar dot the accent colour.
- Motion: the ring stops pulsing (a still ring remains) under `prefers-reduced-motion: reduce` and under the app's own
  Motion setting (`data-motion="reduced"` / `"none"`).
- Tests: `tests/hosting-indicator.test.mjs` (mapping in a VM; the real renderer in headless Chromium with a TEST-ONLY
  bridge for Home, reduced motion, the banner's live / stale / unavailable states and poll scoping) and
  `tests/host-stats-relay.test.mjs` (real in-process relay, real apps, the directory route). The visible Electron check
  is `node tools/desktop-hosting-indicator-check.mjs --profile-root=<disposable dir>` (real relay, a real hosting app
  with the fixture server process, Alice's real Electron app; writes screenshots of both pages).

## Validation and security

- CSP: `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'none'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'`.
- No Node access, `require`, direct filesystem access, network requests, `innerHTML`, HTML parsing of logs, or executable strings in event attributes. Dynamic paths, filenames, log output, peer names, and pins are assigned with `textContent`, `.value`, and DOM creation APIs.
- Java path is a single executable string, not a shell command. Arguments must be JSON containing an array of strings. NUL / line breaks are rejected. Forge / NeoForge argument-file entries are preserved literally. Prominent copy warns that JARs, mods, and executables run code on this PC.
- Commands are one process-console line, not a shell command. Empty, NUL-containing, multiline, and over-4096-character input is rejected. Failed commands keep their input.
- Peer fingerprints require **exactly 64 lowercase hexadecimal characters**. No whitespace stripping, case normalization, truncation, or guessed pin. Self-pins are rejected. Trust needs a recognizable name, separate host, and integer port from 1 through 65535.
- Opted-in gateways require `hostname:port` with a port from 1 through 65535. Protocols, paths, and whitespace are rejected. Turning opt-in off disables the address input without discarding its draft.
- Explicit labels, visible focus rings, skip link, alert / status announcements, keyboard tab navigation, native disclosure controls, and a modal confirmation with Cancel focused first. Follow output can be turned off to read older console lines.

## Alpha honesty

Direct hosting on **this Windows PC** is the default. A persistent address is optional and off by default. The gateway badge always says **Unconnected** because this contract has no gateway-connection operation or proof of public incoming reachability. Saving a preference does not connect, deploy, change a router / firewall, or prove public availability.

Hosting invitations enroll members of an existing optional relay. **Check invitation** only decodes metadata; it does not prove authenticity, reachability, or that the token is unused. **Review & join group** shows native consent based on the original code, not renderer-supplied preview details. Compare the full fingerprint through a trusted channel. There is no automatic discovery or NAT traversal. The advanced direct listener is explicitly loopback-only; a separately configured reachable relay is needed between separate PCs.

Sending shares server files, potentially including configuration or player data. It does not claim that an ownership handoff completed. The renderer warns before sending and reflects whatever ownership main actually returns.

Start-at-login is labeled a saved preference only in this alpha, not a Windows startup registration. Close-to-tray is explained in the UI; actual tray / quit behavior belongs to main. No renderer control changes startup, router, firewall, services, or existing external servers.

## Verification performed

- `command node --check apps/desktop/renderer.js`: passed (also `sounds.js`, `loading.js`, `notifications.js`).
- Strict RED/GREEN development with a temporary **explicitly synthetic DOM + bridge** fixture harness outside the repository: **13 tests passed**. Covered empty states, literal untrusted strings, running / unknown / foreign-ownership locks, payloads and read-back, JSON validation, draft preservation, busy serialization, actual errors, manual trust / confirmation, opt-in settings, visible polling, and bridge recovery.
- Headed Chromium loaded the actual local HTML / CSS / JS at **1100 × 760** with an explicitly synthetic bridge. Exercised import-state rendering, profile validation / save, listener / peer trust, send cancellation / confirmation, hosting locks, command errors / retry, settings save, and keyboard tabs. No horizontal overflow, no remote requests, and no page / console errors. Screenshots inspected for layout and copy.
- These are renderer / browser checks, **not Electron preload/main, Minecraft, Java-process, socket, public-connectivity, or real snapshot proof**. Parent integration verification must exercise the visible real Electron application and actual backend independently.
- Sound cues: `tests/sounds-mapping.test.mjs` (4 cases) and `tests/sounds-renderer.test.mjs` (9 cases) over the real renderer with a TEST-ONLY bridge and a recording `AudioContext` (no audio device).

Temporary harnesses and screenshots live under the Hermes scratch directory, not the app or repository; none is a production fallback.

## Guided friends flow

- A hosting invitation grants access to world/configuration files and the ability to share hosting. Players who only join Minecraft need a player address, not enrollment.
- Without a relay, the join form is the default; the invite view offers **Set up shared hosting** rather than an unexplained disabled action.
- The preview displays group name, endpoint and expiry using text nodes; the full fingerprint is under **Verify details with your friend**. Editing the code/name or closing setup invalidates pending and completed previews. Joining requires an exact current, unexpired preview. Main independently repeats decoding/validation.
- Codes and display-name drafts are transient, not saved in onboarding progress or local storage. Guide closure and play-only navigation are blocked while a mutation is pending; once idle, closing clears invitation drafts. Native cancellation preserves entries for retry; errors never echo invitation tokens. A verified successful retry clears the earlier cancellation/failure notice.
- Successful enrollment requires authoritative read-back of the relay and endpoint. Joining does not create/download/start a server. Clean stops attempt to park at the relay; an offline relay leaves the world local.
- **Members confirmed** means a successful membership read, not online presence. A failed refresh clears stale members. Custody remains based only on the relay's ledger, never an unrelated local server.
- **Leave group…** (members only, enabled once the world is handed back) opens an in-app confirmation (`#leave-confirm`, Cancel focused, Escape cancels) that names the world to be deleted from this PC; there is no native popup. When `leaveGroup` returns `deleted: true`, the renderer confirms from a fresh state read that the world and group are gone, then returns to Home with a toast. A mismatch is reported as unconfirmed, never as success.
- `tools/desktop-friends-check.mjs` and `tests/friends-ux-desktop.test.mjs` exercise isolated visible Electron profiles and a real loopback relay. Timing-only IPC substitutions are explicitly labelled in their concurrency cases. They are not two-physical-PC or Minecraft-gameplay evidence.
