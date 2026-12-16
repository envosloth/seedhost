# SeedHost desktop renderer

## Surface and files

The renderer is the UI of the one app window. It is an **Operate** surface, not a marketing page or a simulated dashboard:

- **Frameless window, no title strip:** the sidebar reaches the top edge, and a transparent drag row on the page carries the live activity line (`#activity-message`: Ready, a busy label, or offline) and the window controls. The controls are minimize, a middle button and close. The middle button (and double-clicking the drag row) switches between fullscreen and the resizable borderless window; if Windows itself maximized the window (for example by snapping it), the same button restores it first. The close button hides to the tray or quits safely, following **App settings → App → Close button (✕)**. F11 toggles fullscreen; Esc leaves it when no dialog or text field has focus. The window is resizable and frameless.
- **Splash** inside the one app window. It is never a second `BrowserWindow`, so QA's `firstWindow()` and `getAllWindows()[0]` stay the app window. It covers the first authoritative state read (at least 920 ms, so the mark finishes drawing) and is never shown for more than 6 s. The first-run setup guide is modal and opens above it.
- **Sidebar:** the brand (**Seed Hosting**, with a release-channel chip read from the version: ALPHA, BETA, TEST or RC, hidden for a plain version), **Search or jump…** (`Ctrl K`, opens the command palette), the app places **Home** and **Friends**, the **Worlds** rail with a **+** button, then **Setup guide**, **App settings**, Profile, notifications, Quit safely, the version / update pill and the sidebar collapse button. The sidebar collapses to a 60 px icon rail (`Ctrl \`). When the page is 700 px wide or less (for example at high zoom), it uses the icon rail automatically without changing the saved preference.
- **Home** (`#home-panel`): a world library, not a server page. It has New server and Import actions, a running strip for the one world that can run at a time, and one card per world with its state pill (**Running on this PC**, **Hosted by \<name\>**, **Stopped** or **Failed**), join address and Copy button. Each card has one of [twelve local landscapes](world-scenes.md), picked from its id so it stays the same through renames and reordering. Only the background is blurred; photos and controls stay sharp. The world name is the card's **Open** button; Copy and Delete are separate controls beside it, so screen readers hear a list of worlds rather than one large button. Choosing a world opens its workspace.
- **World workspace:** the header shows the server photo, the world name (click to rename), Start / Stop, and the address bubble (click to copy). Below it are **7 tabs**: **Overview**, **Console**, **Players**, **Mods**, **Backups**, **Sharing** (sub-tabs **Group**, **Addresses**) and **Settings** (sub-tabs **Server**, **Automation**, **Storage**). "Multi-host" is now **Sharing → Group**; "Tunnels" is now **Sharing → Addresses**. Sub-tabs are only on screen while their group is open, and each group remembers its last sub-tab.
  - **Overview:** the server card (name, photo, start / stop, backup, free up space, console peek, technical details) and the group world card. The hosting banner is in the shared world header.
  - **Console:** live output, filter, copy, clear, jump to latest, and the command line.
  - **Players:** online players with OP / Kick / Ban, played-before list, whitelist, add-by-username.
  - **Mods:** installed server and client mods, Modrinth search and install, client pack export.
  - **Backups:** create, pin, restore, delete one, mirror to another drive, and free up space.
  - **Sharing → Group:** hosting group members and invitations, **Keep this group online**, group settings (a sheet), and Disband / Leave with in-place confirmation.
  - **Sharing → Addresses:** the public address card, the Bedrock players row, the group address, and the advanced "use your own playit.gg agent" panel.
  - **Settings → Server:** server properties (auto-saved), Bedrock players, memory allocation, automation and crash recovery, the Minecraft version switch, advanced launch settings, and Reset world.
  - **Settings → Automation:** schedules that run while the app is open.
  - **Settings → Storage:** where the world's files and backups live, moving them, and opening the folder.
- **Friends** (`#friends-panel`): the account strip, **Requests & invites**, **Your hosting groups** (with New group and how groups work), and the **Friends** list.
- **Setup guide** (`#setup-dialog`): a two-column dialog with a rail (`.setup-rail`, five `[data-setup-step]` buttons) and a content column. The stages are **Your server**, **Public address**, **Memory**, **Friends** and **Done**. The first stage offers Create a new world, Install a modpack, Use a server I already have, or Join a friend's world. Game type is a set of `.option-tile` radios; memory is a slider with an adaptive low/mid/high guide. The hidden `#setup-loader` select (`.select-bridge`, not tab-reachable) stays the form value the guide reads and validates: picks write into it, and programmatic or `selectOption` changes flow back onto the tiles (`syncBridges`).
- **App settings** (`#settings-panel`): five categories. **Appearance** holds theme (dark / light / system), accent colour, background colour, surface style (Soft / Tactile), density, motion and interface sounds. **App** holds the close button, start at login, start minimized to tray, the fullscreen shortcut and updates. **Advanced** holds the manual direct PC-to-PC transfers. **Storage** holds Free up space. **Help** holds Report an issue, which opens a prefilled GitHub issue for review. There is no **Network** category any more: the old displayed-player-address and relay settings were removed when the group address moved into **Keep this group online** on Sharing → Group.
- **Tooltips:** `tooltips.js` turns `data-hint` (and legacy `data-tooltip` / `title`) into one themed, viewport-clamped tooltip linked with `aria-describedby`. It shows after about 400 ms on hover, at once on keyboard focus, and closes on Esc, scroll, pointer down, window blur or page change.
- **Memory sliders** (`#setup-runtime-memory` and Settings' `#settings-memory-slider`) share one guide in `dashboard.js` (`window.seedDashboard.memory`): `max` is this PC's memory from `state.system.totalMemoryMiB`, presets above it are disabled, and `.has-zones` paints the track from `--ram-low-end` / `--ram-high-start` (set through CSSOM, which the CSP allows) with `--warning` / `--success` / `--danger`. `#setup-memory-zone` / `#settings-memory-zone` (`.ram-zone[data-zone=low|good|high]`) name the zone, which is also in `aria-valuetext`.
- **Brand:** `tools/generate-icon.mjs` draws the Seed Hosting pixel-art sprout and the twelve frames in `sprout.png`. The splash and setup guide play the strip once and finish on the launcher mark. Reduced motion shows the final frame immediately.
- **Profile:** when signed out, Profile opens the username and password form directly. Switching between Log in and Sign up keeps the username and clears the password. Signed-in users still see their profile settings.
- **Create a world:** `.world-preview` mirrors the form live (`renderWorldPreview`: name, game type, version, memory, and the missing items before creation). `#setup-random-name` rolls a friendly name. Setup shows compatible mods and plugins in a grid by default. The layout buttons beside Search switch between grid and list without repeating the search or clearing selections.
- **Page visibility** lives on the page wrappers. Sections the state hides (`#console-section`, `#mods-details`, …) are inside them, so the two never fight over `hidden`. `revealElement` opens the page or category that holds a control before validation focuses it. QA scripts do the same through `reveal()` in `tools/desktop-test-setup.mjs`, by clicking the real tabs.
- **Design:** the tokens are in `tokens.css`. Dark is the default theme and light is a full theme. Status colours never follow the accent: running is green, starting / warnings amber, failed red, "hosted by a friend" blue. The user picks one of **six accents**: Sprout (default), Teal, Ocean, Violet, Amber or Rose, and one of four backgrounds: Moss (default), Slate, Ink or Sand. Type is Segoe UI Variable → Inter → Cantarell → system, with Cascadia Mono for addresses and the console; no fonts are bundled. Depth comes from tonal surfaces, hairline borders and tight shadows, with inputs in inset wells. There is deliberately no bloom: no glows, cloud gradients or backdrop blur. Motion is 80 / 140 / 200 / 280 ms, and one reduced-motion rule set covers both the OS setting and **App settings → Appearance → Motion**. No external assets, fonts or renderer packages, and no renderer build step; icons are an inline SVG sprite, and `tools/generate-icon.mjs` makes `icon.png` (window and tray) and `icon-256.png` (Linux launcher).
- **Layout:** one centred content column (`--content-max` 1120 px) on every page, with a 232 px sidebar (60 px collapsed). The BrowserWindow minimum is 960 × 660 (`apps/desktop/main.ts`); `tests/desktop-window.test.mjs` audits overlap, clipped text and horizontal overflow at 1000 × 700 and larger, on every page and settings category, in both themes, compact density and fullscreen.

Runtime files are `apps/desktop/index.html`, the stylesheets (`tokens.css`, `style.css`, the screen layers and `components.css`), `apps/desktop/renderer.js`, `dashboard.js`, `nav.js`, `shell.js` and the feature scripts (`tooltips.js`, `sounds.js`, `hosting.js`, `accounts.js`, `profiles.js`, `server-header.js`, `optimize.js`, `performance.js`, `storage.js`, `mod-picker.js`, `bedrock.js`, `server-names.js` and others). Main and preload are separate and are not implemented by these files.

## Bridge contract

The only privileged interface is `window.seedhost.call(method, payload)`, returning a Promise. Rejected promises show the actual error in a dismissible alert. The renderer contains no fallback data or standalone mock mode. Opening its HTML outside the Electron application, without a bridge, shows an honest unavailable error and blocks actions.

The authoritative method list and payload validation live in `src/core/ipc-policy.ts`; `apps/desktop/preload.cts` mirrors the allowed names and `apps/desktop/main.ts` implements them. A representative sample:

| Method | Payload |
| --- | --- |
| `getState` | None |
| `chooseServerImport` | None, or `{ path }` for a dropped folder; main opens the native picker for a `.zip` or any file inside a server folder |
| `createSnapshot` | None |
| `saveProfile` | `{ executable, args: string[] }` |
| `startServer` / `stopServer` | None |
| `sendCommand` | `{ command }` |
| `saveSettings` | `{ persistentAddress, gatewayAddress, startAtLogin }`; the UI no longer edits the first two and sends their saved values back unchanged |
| `startPeerListener` | None |
| `addPeer` | `{ name, fingerprint, host, port }` |
| `sendSnapshot` | `{ fingerprint }` |
| `previewInvite` | `{ code }`; local-only validated decoding, no token in result, no enrollment/network request |
| `joinWithInvite` | `{ code, name }`; independently decoded native consent before enrollment |
| `createInvite` / `listFriends` | None |
| `keepOnlineStatus` | `{ fingerprint }` |
| `keepOnlineSet` | `{ fingerprint, mode }` where mode is `off`, `address` or `server` |
| `getWindowState` / `windowMinimize` / `windowToggleMaximize` / `windowToggleFullscreen` | None; returns `{ fullScreen, maximized }` |
| `windowClose` | None; same as pressing the window's close button (hides to tray, or quits if so configured) |
| `quitApp` | None; runs main's safe-quit path (busy / hosting checks and native confirmation) |
| `groupHostingOverview` | None; for each group world in the library, `{ serverId, hosting, holder, holderName, holderIsThisPc, error }` from the group PC's status |
| `groupHostStats` | `{ id }`; `{ serverId, hosting, holder, holderName, holderIsThisPc, hostingForMs, endpoint, stats, statsAgeMs }`. Asking is what makes the host sample |

`getState` returns `{ version, deviceId, settings, server, peers, logs, peerEndpoint, busy }` plus the current extras (worlds, groups, public address, keep-online status and app preferences). `deviceId` is displayed and copied verbatim as the device fingerprint; main must supply its public peer identity, never a private key. Ownership is expected to be a ledger object with `state` and `owner`; hosting and snapshots require `state === 'owned'` and `owner === deviceId`. Missing, uncertain, foreign, offered, or transferred ownership fails closed.

Process states recognized by the renderer are `offline`, `failed`, `starting`, `running`, and `stopping`. Only `offline` / `failed` are treated as stopped. Unknown process states block import, profile edits, snapshots, and start. Commands require `running`; Stop is available for `running` or `starting` when the app is not busy. Backend checks remain authoritative.

## Update and action rules

- Initial authoritative read, then main's push events drive updates: about every 5 s when idle and 2 s while a server is active or a mutation is pending. A bridge without push events falls back to a 1 s poll. Hidden windows stop polling; becoming visible reads immediately. Reads coalesce so no two `getState` requests overlap.
- One mutation at a time. Local pending state and main's `busy` disable mutations. Polling continues during a pending operation so actual logs / process state can update.
- Every completed or rejected mutation gets an authoritative read-back after any older polling read finishes. Profile, settings, and peer saves explicitly compare the saved fields before clearing drafts.
- State / connection failures disable actions. A later successful state read can clear a recovered connection error; polling does not dismiss an operation error.
- Polls preserve unsaved profile and settings edits. Importing a different server resets that server's profile draft. Start is blocked while its profile has unsaved edits.
- Snapshot creation and sending are unavailable while hosting, starting, stopping, or under uncertain ownership. Snapshot send requires a confirmation dialog showing the full recipient fingerprint and snapshot ID. A changed snapshot / removed peer invalidates that confirmation.
- Empty console, absent server, no peers, and inactive listener states are explicit. Saved peers are not presented as connected peers. Counts come only from the actual returned peer array.

## Sound cues

- `apps/desktop/sounds.js` owns `window.seedSounds`. Every cue is a short two- or three-note Web Audio tone synthesised at play time: no audio file ships, nothing is fetched, and the CSP below needs no `media-src`.
- Sound set (eight cues): `click` (a switch or segmented setting changed), `confirm` (a deliberate send or destructive step: delete, restore, leave or disband, invite or friend request sent), `success` (create, import, backup, save, join a group / accept an invitation or friend, create a hosting group, success toast), `error` (an error banner or error toast), `start` / `stop` (the user's own Start or Stop verified), `receive` (a new friend request or hosting invitation), `transfer` (an update download, mod install/update, export or backup mirror finished).
- Central mapping: `ACTIONS` in `sounds.js` maps bridge method names (plus `errorShown`, `successShown`, `requestReceived`, `toggle`) to cues; `seedSounds.action(name)` is the only way callers sound. Anything not listed is silent, so new methods never chime by default. `runAction` sounds its method once after verified read-back (the toast it shows passes `null` so it is not doubled); `accounts.js` sounds each social action after the directory confirms it; `showToast` takes an optional fourth argument naming the action or `null`.
- No spam: nothing plays until the user's first click or key press, so app load (first state read, post-update toast, requests already pending) is silent. Background polling never calls in; a failed state read (`showError(..., 'state')`) is shown but silent, and a re-shown identical banner does not re-sound. Requests are keyed by id (`seedSounds.once`) and the first request sync after sign-in is a silent baseline. An update download sounds only if the user started it. The same cue fired twice within 400 ms (banner + toast for one failure) is heard once.
- **App settings → Appearance → Sound**: on/off (default on) and volume 0–100 % (default 40 %, peak gain 0.28 × volume) persist in `localStorage` under `seedhost.sounds`, like `seedhost.appearance`, and fall back to defaults if unreadable. Muting disables the slider and silences every cue.
- Tests: `tests/sounds-mapping.test.mjs` (pure table, gesture arming, dedupe, storage round-trip in a VM) and `tests/sounds-renderer.test.mjs` (real renderer in headless Chromium with a TEST-ONLY bridge and a recording `AudioContext`; not audio-hardware or Electron evidence).

## Someone else is hosting

- `apps/desktop/hosting.js` (`window.seedHosting`) owns the pure mapping and a small controller; `hosting.css` styles it.
- **Home:** each card's state pill is `homeState(entry, remote, deviceId)`: **Running on this PC** (green), **Hosted by \<name\>** (accent colour, tinted pill and a pulsing live ring, the card border picks up the accent), or **Stopped** (grey). Only a group world whose group PC reports a live host session for another PC is "hosted elsewhere"; an unreachable group PC is shown as Stopped, never as hosted. The overview (`groupHostingOverview`) is read every 5 s only while Home is on screen and the window is visible.
- **World header:** `#hosted-elsewhere` sits in the shared world header (so it is on every section of that world). It says who is hosting, since when, the published join address, and the host PC's CPU %, RAM used / total, server memory, players online and uptime. `groupHostStats` is read about once a second only while that world's page is open and visible. `data-stats-state` is `live`, `stale` (older than 5 s: **Last updated Xs ago**, values dimmed), `waiting` (up to 12 s for a first sample) or `unavailable` (a plain message; the banner stays if Home already knows who hosts). The stat cells wrap onto a second row (`auto-fit`) rather than cut a value off, so all five read in full at the minimum window.
- **World header agrees with the banner:** `seedHosting.hostedElsewhere(id)` returns the live remote host's name (the page's own stats reply first, else Home's overview) and `seedhost-hosting-changed` fires when it changes. While it names someone and this PC's copy is stopped, `renderer.js` shows the header pill as **Hosted by \<name\>** (`.badge.is-elsewhere` with the same pulsing dot), replaces the "Press Start server to sync…" hint with "\<name\> is hosting right now; you can host after they stop.", hides the group recovery line (the group PC refusing this PC's recovery read is the expected answer then, not an error) and gives the sidebar dot the accent colour.
- Motion: the ring stops pulsing (a still ring remains) under `prefers-reduced-motion: reduce` and under the app's own Motion setting (`data-motion="reduced"` / `"none"`).
- Tests: `tests/hosting-indicator.test.mjs` (mapping in a VM; the real renderer in headless Chromium with a TEST-ONLY bridge for Home, reduced motion, the banner's live / stale / unavailable states and poll scoping) and `tests/host-stats-relay.test.mjs` (real in-process group PC, real apps, the directory route). The visible Electron check is `node tools/desktop-hosting-indicator-check.mjs --profile-root=<disposable dir>` (a real group PC, a real hosting app with the fixture server process, Alice's real Electron app; writes screenshots of both pages).

## Validation and security

- CSP: `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'none'; img-src 'self' data: https://cdn.modrinth.com; object-src 'none'; base-uri 'none'; form-action 'none'`.
- No Node access, `require`, direct filesystem access, network requests, or executable strings in event attributes. Untrusted data (paths, filenames, log output, peer names, pins) is never parsed as HTML or assigned through `innerHTML`; it uses `textContent`, `.value` and DOM creation APIs. Static markup may use `innerHTML` with fixed strings.
- Java path is a single executable string, not a shell command. Arguments must be JSON containing an array of strings. NUL / line breaks are rejected. Forge / NeoForge argument-file entries are preserved literally. Prominent copy warns that JARs, mods, and executables run code on this PC.
- Commands are one process-console line, not a shell command. Empty, NUL-containing, multiline, and over-4096-character input is rejected. Failed commands keep their input.
- Peer fingerprints require **exactly 64 lowercase hexadecimal characters**. No whitespace stripping, case normalization, truncation, or guessed pin. Self-pins are rejected. Trust needs a recognizable name, a separate ASCII DNS or IPv4 host, and an integer port from 1 through 65535 (IPv6 is not supported).
- Explicit labels, visible focus rings, skip link, alert / status announcements, keyboard tab navigation, native disclosure controls, and a modal confirmation with Cancel focused first. Follow output can be turned off to read older console lines.

## Alpha honesty

Direct hosting on this PC is the default. A public address is optional and provided through playit.gg with an approved agent; it does not change a router or firewall, and an address is not proof of public reachability until the app verifies it. Shared hosting uses a Seed Hosting account and hosting groups through the configured account directory. **Keep this group online** is optional and belongs to the group, not to this PC's personal address.

Invitations are sent by username and accepted in the app. There is no automatic discovery or NAT traversal, and the advanced direct listener is explicitly loopback-only. Sending a snapshot shares server files, potentially including configuration or player data; it does not transfer hosting authority. A hand-off is a separate, explicitly confirmed action. The renderer warns before sending and reflects whatever ownership main actually returns.

Start-at-login is applied as a real login item through Electron, not just a saved flag. Close-to-tray is explained in the UI; actual tray / quit behaviour belongs to main. No renderer control changes startup, router, firewall, services, or existing external servers.

## Verification performed

- `tests/desktop-window.test.mjs` drives the real Electron window at the minimum and larger sizes, on every page and settings category, in both themes, compact density and fullscreen, and checks overlap, clipped text and horizontal overflow.
- UI states are captured and walked with `node tools/redesign-baseline.mjs --profile-root=<scratch> --out=<dir>` (57+ states with scroll parts), `node tools/redesign-walkthrough.mjs --profile-root=<scratch>` (keyboard journeys, focus rings, console errors), and `node tools/redesign-contrast-check.mjs <root>` (every accent × theme pair). These use a test-only fixture bridge: no real backend, playit or Minecraft.
- Renderer-level suites include `tests/sounds-mapping.test.mjs`, `tests/sounds-renderer.test.mjs`, `tests/hosting-indicator.test.mjs`, `tests/dashboard-renderer.test.mjs` and `tests/beginner-ux-renderer.test.mjs`.
- These are renderer / browser checks, **not Electron preload/main, Minecraft, Java-process, socket, public-connectivity, or real snapshot proof**. Parent integration verification must exercise the visible real Electron application and actual backend independently.

## Friends and hosting groups

- The **Friends** page is where an account signs in, sends and answers friend requests, and sees hosting groups. Friendships share nothing by themselves.
- A **hosting group** is made for one world from **Sharing → Group** or with **New group** on Friends. The owner invites friends by username; the invitee accepts on Friends. Accepting shares hosting and world-file access with the group, so only accept people you trust.
- Group members take turns hosting one world. The ownership ledger decides who holds it; missing, uncertain or foreign ownership fails closed and the UI never claims a hand-off succeeded. **Keep this group online** can keep the group's address up and store the world between hosts.
- **Leave group…** (members only) and **Disband** confirm in place (`#leave-confirm`, `#disband-confirm`, Cancel focused, Escape cancels); there is no native popup. When leaving deletes this PC's copy, the renderer confirms from a fresh state read that the world and group are gone, then returns to Home with a toast. A mismatch is reported as unconfirmed, never as success.
- `tools/desktop-friends-check.mjs` and `tests/friends-ux-desktop.test.mjs` exercise isolated visible Electron profiles and a real loopback directory. Timing-only IPC substitutions are explicitly labelled in their concurrency cases. They are not two-physical-PC or Minecraft-gameplay evidence.
