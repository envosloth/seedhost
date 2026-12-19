# Changelog

## 1.0.7

Stable release for Windows and Linux x64. Both portable builds are unsigned.

- **Backups:** Every newly saved backup file is read back and checked again before the backup counts as saved, as in 1.0.5. 1.0.6 skipped that check for new files, so a file damaged while it was being written could be recorded as a good backup and then fail to restore.

## 1.0.6

Stable release for Windows and Linux x64. Both portable builds are unsigned.

- **Public address (first-time setup):** Significantly faster initial `playit.gg` setup with background binary prefetching into a shared verified cache, progressive fast polling, live `knownAgentId` reuse, immediate `reserved` address display for stopped worlds, and push updates straight into the Setup Guide.
- **New server chooser:** Opening setup via **New server…**, the sidebar **+** button, `Ctrl+N`, **Create a server**, or reopening with an uncreated draft now always shows all four choices (**Create a new world**, **Install a modpack**, **Use a server I already have**, **Join a friend’s world**) while keeping saved draft values when you pick **Create a new world**. Replaces the inline **Install a modpack instead** banner.
- **Hosting groups (Keep this group online):** Added a live 3-step setup progress indicator, **Open playit.gg again** and **Manage agents on playit.gg** buttons, bounded retry backoff that stops on permanent errors, deleted-agent/tunnel recovery, and fallback join addresses (direct IP, Tailscale, LAN, and per-host mode).
- **Group hosting deep links:** Sharing a group now copies a `https://seedhost.org/join#code=…` link (keeping the bearer token strictly in the URL fragment). Friends with Seed Hosting open it straight to a **Join hosting group?** confirmation prompt via `seedhost://`; friends without it are routed to download and prompted to join automatically after opening Seed Hosting. Also adds **Join with link…** on the Friends tab.
- **Friends:** Server-side refusal for duplicate recipient-pinned invitations plus live membership syncing and stale guide-invite pruning so the invite option always disappears on join and returns on leave across Friends, Sharing → Group, and the Setup Guide.
- **Reliability & hardening:** Hardened transport timeouts/RST handling, safe server upgrades with rollback, async ZIP handling and zip-bomb checks, POSIX/Windows server-file recovery and backup pruning, bounded launcher line capture and grandchild cleanup, and `deleteServer` cleanup for schedules and backup notes.
- **Mixed versions:** PCs on 1.0.6 and 1.0.5 in the same hosting group can hand big worlds to each other. The new "still checking" and batched-request messages are only used when both sides run 1.0.6.
- **Version switch:** If a failed version switch can't put an original server file back (for example, a file lock), that file is kept and the error says where. Before, it could be deleted.
- **Editing server files:** An unfinished save of a datapack or world config file (for example `world/serverconfig`) is found again before the next start or backup. The editor no longer writes inside game-data folders such as `region`, `playerdata` and `logs`.
- **Keep this group online:** "Needs address setup" shows as something to do, not as a pulsing "setting up" status.

## 1.0.5

Stable release for Windows and Linux x64. Both portable builds are unsigned.

- **New server:** The create form now offers **Install a modpack instead**. Pick a modpack from Modrinth or open a local .mrpack file, and Seed Hosting sets up the loader, Java and mods for the new world. **Back** returns to the create form with what you typed.
- **Friends:** A friend who is already in one of your hosting groups is no longer offered an invite to it: not in their Friends menu, not in the world's Sharing list and not in the setup guide. When they leave the group, the invite comes back.
- **Hosting groups:** A group its owner closed can now be removed from your list even when the owner's always-on PC is switched off. Before, **Remove from list** failed with "Leave was not verified" forever. The group also stays marked Closed after a restart. An out-of-date copy of its world is removed, the same as when that PC is online.

## 1.0.4

Stable release for Windows and Linux x64. Both portable builds are unsigned.

- **Updates:** In-app updates no longer fail on slower connections. A download only gives up when no data arrives for a full minute, and the error says so in plain words.
- **Fabric mods:** Adding or updating a mod no longer fails with "Fabric API has a conflicting installed version; remove it first" when an older Fabric API that still fits is installed. If a newer one is really needed, you are told to update it, not remove it.
- **Stopping:** A Stop that takes longer than the stop timeout is no longer reported as a crash later, and the server you stopped is never restarted. Use Confirm stopped & recover to check the save.
- **Hosting groups:** A world whose Stop could not reach the always-on PC is handed back by itself once that PC is reachable. **Give the world back** works again, and members are no longer told you are hosting when you are not.
- **Hosting groups:** If Quit is refused because the hand-off could not finish, quitting again retries the hand-off or refuses again. It never closes with that session's progress left only on this PC. Background hand-back keeps running in the meantime.
- **Hosting groups:** A scheduled restart now brings the group's shared address back with the server.
- **Public address (Windows):** A brief file lock from antivirus or indexing no longer breaks the public address, and Disconnect and Quit always work.
- **Backups:** Backups taken automatically before a reset, Optimize, Undo optimize or a version switch never unpin a backup you pinned. If all pin slots hold your own pins, the automatic backup is saved unpinned and the log says so.
- **Backups:** Deleting the last imported world also deletes its backups instead of leaving them on disk.
- **Backups:** Joining a group without downloading its world no longer stops old backups from being cleaned up.

## 1.0.3

Stable release for Windows and Linux x64. Both portable builds are unsigned.

- Each world now keeps its external ZIP backups in a separate `SeedHost <world ID>` folder. Renaming a world no longer changes which copies it keeps, and similar world names cannot cause one world to delete another's backups.
- Seed Hosting checks each file against the snapshot and reads the finished ZIP back from the destination before replacing older copies. If verification fails, previous copies stay in place.
- If an automatic external copy fails, Seed Hosting alerts you separately from the local save. Check the drive and retry from Backups.
- The setup guide keeps a new world's name, seed, world type, difficulty and Hardcore choice when you close it before pressing Create. Nothing is created until you press Create.

**Upgrading:** Older name-based backup folders are left untouched and do not count toward the new retention limit. Allow space for a new copy. This update cannot repair or recover previously damaged or deleted archives. Keep an independent backup and update every PC in your hosting group.

## 1.0.2

Stable release for Windows and Linux x64. Both portable builds are unsigned.

- Fixed a reliability pass found by a full app audit: moving data back to the default folder keeps the data-location pointer if a file is locked; corrupt `always-on.json` no longer blocks startup; backup mirror slugs cannot escape the chosen folder; moving a server keeps its released backups; upgraded or Fabric-switched worlds with punctuation in their names no longer fail validation; the always-on runner re-checks a member's Start during its settle delay; expired or revoked invitations report the real reason and stay in the inbox; update checks choose only the matching-version asset and report short writes as disk errors; modpack downloads validate every redirect hop; mod-update rollback failures are reported honestly; setup staging names are sanitised; and Java preflight cache entries follow file changes. On Windows, brief relay-lock contention during a friend removal now retries instead of failing.
- Fixed a UI and lifecycle pass: long notification titles wrap and the popover stays on screen in narrow windows; the first-run Home panel fits narrow widths; focus outlines meet contrast in light theme across controls; the world tab underline follows wrapped tabs; the report-issue button uses the external-link icon; a saved background palette applies before first paint; a fresh Setup guide clears Hardcore, difficulty and modpack drafts; delete confirmation keeps focus and Escape across refreshes; Ctrl+Shift+C copies the header join address; startup failures show an error dialog; renderer crashes recover once; data moves cannot overlap; and update restarts recover if a quit is refused. README and renderer docs now match the app.
- Settings → Help → Report an issue opens a clean report form: check any issue types, add a title and description, optional steps, expected behaviour, server version and extra context, then review the prefilled GitHub issue and press Create issue. The app sends only the report fields and opens GitHub externally; nothing is posted from the app.
- The app icon returns to the heart-shaped soil block and two leaves, refined with cleaner dirt texture and smoother leaf shading; the teal sparkle stays gone. Updated across the window, tray, launcher, splash strip, README lockups, banner and website assets.

## 1.0.1

Stable release for Windows and Linux x64. Both portable builds are unsigned.

Accounts, friends and group invitations are available again through `accounts.seedhost.org:443`. The dedicated server keeps the original directory identity and existing accounts. Local hosting still works offline. If you manually configured the old directory, that setting takes priority over the new default; update its host and port without changing the fingerprint.

- New passwords must be at least 12 characters. Existing passwords still work. Sign-in attempts are limited by both account and address.
- Moving app data now updates saved server paths. Failed restores wait for active copies before cleaning up temporary files, and off-PC backup retention respects the selected count.
- Stopping a server avoids re-reading unchanged files before pruning backups. Paper and Purpur servers can save their mod target again.
- Failed Linux updates are reported as failures. Player head downloads have a size limit and respect cache expiry.

Update every PC in a hosting group before playing together. Keep an independent backup of your worlds before updating.

## 1.0.0

Seed Hosting reaches 1.0: unsigned portable builds for Windows and Linux x64 with a calmer desktop, safer storage, one-step updates and the full local-first hosting stack from the 0.9.x series.

### Desktop
- Settings → App keeps the Updates card aligned with the rest of the panel, and the app now sets a stable Windows AppUserModelID beside the multi-size sprout window and tray icon.
- Everything from 0.9.9-beta: notifications beside the bell with clean exit motion, **Minimize when I start a server**, **Clear cache**, safe **Change location…** for moving data, shared **UI hints** in Setup and Settings, and the slower sprout startup.

### The full 1.0 release

- **Local-first hosting** — managed worlds on your own PC with automatic snapshots, restore into a separate folder, and fail-closed ownership handoffs.
- **Shared hosting groups** — friends join through one group address and can take turns hosting; **Keep this group online** lets a spare PC keep the world reachable.
- **Mods and plugins** — Modrinth browsing, dependency checks, SHA-512 verification, server/client pack split and client pack export.
- **Public addresses and Bedrock** — optional playit.gg addresses with live status checks, plus Geyser and Floodgate for Bedrock players.
- **Shared group world fixes** — group addresses stay readable on every member's PC, with a restyled Home join-address card and a copy control.
- **Updates** — SHA-256 verified in-app **Update & restart**, with safe handling while a world is running.
- **Desktop refresh** — twelve original sky-and-terrain landscapes, the Seed Hosting wordmark, the pixel sprout icon, a rebuilt Setup guide and redesigned sign-in.
- **Personalisation** — light/dark/system themes, six accent colours, four backgrounds (Moss, Slate, Ink, Sand), density, surface style, motion, UI hints and interface sounds.
- **Storage control** — Review space, Cache-only **Clear cache**, and moving Seed Hosting data to another drive with a verified copy.

## 0.9.9-beta

Unsigned portable builds for Windows and Linux x64. Fixes notification placement and exit polish, and adds server-start minimize, cache cleanup, movable data folder, setup hints and a calmer startup animation.

- Notifications open beside the bell again with a cleaner card and close smoothly from the X, Escape, or an outside click — without the flash on exit.
- **Settings → App** has **Minimize when I start a server**. It hides the window only after you press Start; automatic and always-on starts leave it alone.
- **Settings → Storage** now has a shorter **Review space** button, a **Clear cache** button for old updates, mod download leftovers and Java caches, and a **Data location** section with **Change location…**.
- Moving Seed Hosting data copies every file to an empty folder on another drive, verifies the copy, updates the startup pointer, removes the old copy and reopens Seed Hosting. Running servers must be stopped first, and a failed copy leaves the old data untouched.
- The UI hints switch now appears in the Setup guide too and stays in sync with Settings. Its row and toggle outline are cleaned up.
- The startup seed animation runs a little slower so the rock, squash and growth read clearly, while still completing in about a second.
- Windows packages keep the multi-size sprout ICO for the window and tray.

## 0.9.8-beta

Unsigned portable builds for Windows and Linux x64. Refreshes the desktop look and fixes the notification, hover-hint, background and tray-icon rough edges from 0.9.7-beta.

- Choose **Update & restart** to download, verify and reopen Seed Hosting in one step. While a server is running you can download the update without restarting. Stop the server and choose when to restart.
- Dismiss a yellow notice without it coming back on the next refresh. Short alerts fit their message, and pop-ups have a close button separate from actions such as Undo.
- Turn off **UI hints** in Settings → Appearance to hide hover and keyboard tips. Your choice is saved on this PC.
- The new Seed Hosting lettering and sprout appear across the app. The block rocks gently before the leaves open on startup and in Setup. Reduced motion shows the finished sprout straight away.
- Home has twelve redrawn landscapes with softer backgrounds. World photos and controls stay sharp. Windows builds check the sprout icon at every size in the executable.
- Settings has a cleaner layout and four **Background** colours (Moss, Slate, Ink, Sand) independent of the accent colour. Each choice remembers itself on this PC.
- Notifications close from the X, Escape, or by clicking outside, with a short exit animation. The close hint no longer sticks, and hints stay hidden until the pointer moves after a dialog closes.
- The Home join-address card is restyled for quick reading: uppercase label, clearer monospace address, and a copy button with an icon.
- Windows builds use the multi-size ICO for the window and system tray so the sprout stays visible in the taskbar and notification area.
- Small interface transitions for tabs, switches, swatches, dialogs and settings pages. Reduced motion still disables them, and they only animate transform and opacity.

## 0.9.7-beta

Unsigned portable builds for Windows and Linux x64. Speeds up multi-host connections and world copies, and makes the account directory sturdier as more groups use it, while carrying forward everything from `0.9.6-beta`. **Update every PC in the hosting group, including the always-on PC.** Keep an independent backup before resetting a world or disbanding a group.

### Multi-host connections

- **Friends connect faster:** friends on other networks reach a group through the SeedHost directory with one less round trip. A group that friends just used keeps two ready connections there, and if the host PC drops for a moment a waiting friend connects as soon as it is back, or sees the offline message right away instead of after 15 seconds.
- **Joining together works:** several players joining a group address at once no longer see "Nobody is hosting right now". The hosting PC checks the address every 15 seconds instead of twice a second.
- **Busier directory:** group connections have their own request limits, so busy groups no longer cause "Too many requests" for sign-in and friend lists. The directory's database uses a faster journal mode, and apps reuse connections for repeated look-ups. Older apps and directories keep working with the new ones.

### World copies

- World transfers between updated PCs send the world as raw data instead of text, about a quarter less traffic, and the receiving PC checks and saves files in parallel. Large modded worlds copy faster.

### Updates and fixes

- In-app updates now refuse to install when SeedHost runs from a folder that also holds other files, such as Downloads or the Desktop, because the update replaces the whole folder. The message names the files and asks you to move SeedHost into a folder of its own first.
## 0.9.6-beta

Unsigned portable builds for Windows and Linux x64. Refreshes the desktop app across Home world cards, the Setup guide, mod browsing, Profile sign-in, and borderless window controls while carrying forward everything from `0.9.5-beta`. Keep an independent backup before resetting a world or disbanding a group.

### Home & desktop look

- Home now uses twelve original, text-free landscapes, from cherry orchards to glacial inlets. They load from your PC with a soft blur behind the controls, while your own world photos stay sharp.
- Home gently zooms the scenery when you point at a world or focus its name while keeping buttons still. Turn on reduced motion in Settings or on your PC to skip the animation.
- The new pixel-art sprout icon grows from a seed on a block at startup and when you open the setup guide. With reduced motion on, the finished sprout appears immediately.
- Both light and dark themes have clearer controls and more readable text. The sidebar shows the actual app version and keeps the collapse button within reach during updates, switching to the compact sidebar at high zoom so world names and addresses stay readable.
- Screen readers announce your worlds as a list, with separate controls to open a world, copy its address or delete it.

### Setup guide, mod browsing & sign-in

- The first setup screen fits all four choices in a smaller window. Setup now shows your step number and illustrated starting choices instead of the green stripe, adds more space below **Create my world**, and keeps the form in place when changing game types.
- Setup shows mods and plugins in a grid first; switch to a list beside Search without losing your picks or scroll position. The repeated loader, version and sort line is gone.
- Difficulty and other dropdowns follow your theme. The Hardcore checkmark pops into place without a mouse-click outline while keeping keyboard focus visible.
- When you're signed out, Profile opens a centred window with Username and Password. Choose **Log in** or **Sign up**; switching keeps your username and clears your password.

### Window controls

- The middle window button switches between fullscreen and a resizable borderless window, with Minimize and Close beside it (`F11` and `Esc` still work).
- Removed the extra outline around the borderless window on Windows, and hovering over the Setup guide’s **X** no longer shows a tooltip.

## 0.9.5-beta

Unsigned portable builds for Windows and Linux x64. **Update every PC in the hosting group, including the always-on PC.** Keep an independent backup before resetting a world or disbanding a group.

### Hosting with friends

- **Setup guide:** Choose whether to share hosting. Invite existing friends or add a new friend and queue a hosting invitation for when they accept. You can still set up a solo world.
- **Closing a group:** Stop hosting first. If another member has the newest world, the owner waits for its return and can cancel while waiting. Keep the owner’s world selected until the transfer finishes. The owner keeps the world. After confirming closure with the group, other members’ apps remove their returned copies and associated backups. Offline PCs need to reconnect for cleanup.
- **Addresses:** When a group address replaces a personal one, the owner can keep the old address or remove it. SeedHost checks for deleted playit.gg tunnels and agents twice before offering to replace them.

### Server setup and automation

- Create a world with a custom seed and a terrain preset. **Same seed** now reads Minecraft 26.x world generation data. If the seed cannot be recovered, the reset stops rather than generating a random world.
- Schedule restarts with custom countdowns, rotate announcements, welcome players and stop an empty server after a chosen interval. On Windows, a solo server can start at sign-in. Review transferred console commands before enabling them on a different host.
- Friend and group invitations, approvals, failures and group hosting changes get prominent alerts. Routine activity stays in the notification list.

### Mods

- Update now installs the compatible version shown in the banner. Stable installations stay on stable releases. Duplicate records no longer list the same file twice.
- **Update all** backs up the world once and reports which updates succeeded and which could not be installed.

### Installation

Extract the archive for your platform into a new folder. On Windows, run `SeedHost.exe`. On Linux, use the included launcher. If you ran `0.9.5-test.1`, switch to this beta manually: the test label sorts above the same-number beta in the updater.

## 0.9.4-beta

Unsigned portable Windows and Linux x64 beta. Adds a real-time shared live console for hosting groups (with authenticated member commands), faster parallel playit.gg public address startup, an info-only Keep this group online view for non-owner members with stable outage hysteresis, collaborative group rename/photo edits, Reset world with seed choice and automatic pinned backup, debounced server properties autosave, one-step Import, standout Optimize CTA, and flicker-free Group refreshes. Keep independent world backups.

### Import, Optimize & group flicker fixes

- **One-step Import file window.** Clicking **Import** (Home, empty Home, setup guide, command palette, or `Ctrl+Shift+O`) now opens one standard file picker directly — choose a `.zip` or any file inside a server folder (even inside `mods/` or `world/`) and Seed Hosting finds the server root automatically with no folder-vs-zip chooser step. Dragging a `.zip` or server folder onto the app continues to work.
- **Standout Optimize button that hides once done.** **Optimize server** now stands out on **Overview** with a primary accent button and icon, and hides everywhere (both **Overview** and **Settings**) once the world is optimized — leaving a quiet **Optimized** status (hover for summary) with **Undo**. It automatically reappears if you undo or change the world's Minecraft version or loader.
- **No more Group section flicker or vertical jumping.** Background member/presence refreshes on **Sharing → Group** and **Friends** no longer hide **Disband hosting group**, **Leave group**, or **Group settings…** or flash placeholder *"Checking members…"* text while polls run, and presence dots update in place without rebuilding group cards.

### Faster public address startup

- **Public address comes online within seconds of server start.** Both solo and hosting-group playit.gg agents now start in parallel while Minecraft loads instead of waiting until `Done!`, eliminating the fixed 1.5 s agent startup sleep, duplicate playit API round trips, and 15–30 s polling delays. Fast short-backoff reachability checks push the live status to the UI as soon as Minecraft actually answers through the tunnel.

### Keep this group online: member info view & stable connection

- **Info-only view when another PC keeps the group online.** Non-owner members no longer see the turn-on switch or mode choices once another PC keeps the group online — they see who keeps it online, the copyable group address, the mode, and whether that PC is online (with a relative *"last seen"* time when offline). Group owners see the same info plus **Turn off** and **Move to another PC**, while the keeper PC retains its full controls.
- **No more brief false "disconnected" errors.** Shortened directory keepalive intervals and reconnect backoffs, added silent single-retry recovery on transient blips, and added a ~35-second sustained-outage threshold before reporting the keeper PC offline (recovering cleanly without layout shift or flicker).

### Group edits, Reset world & properties autosave

- **Any group member can rename and change the server photo.** Confirmed hosting-group members can now rename a shared world inline and upload or remove its 64×64 server photo while the server is stopped, syncing cleanly to the rest of the group (last write wins).
- **Reset world with seed choice.** Added a **Reset world** danger section at the bottom of **Settings → Server** that always creates a pinned backup (`Before resetting world`) first, lets you choose **New random seed** (default), **Same seed** (preserving `level-seed` or the existing `level.dat` seed), or **My own seed**, and removes only world map folders while keeping settings, mods, ops, bans, and whitelist intact.
- **Owner control for group resets.** On hosting-group worlds, **Reset world** is owner-only by default; the group owner can allow members to reset the world via **Members can reset the world** in **Group settings**.
- **Server properties autosave.** Removed the **Save properties** button in **Settings → Server**; changes now autosave with a short debounce (showing a **Saved** pill and inline validation errors for invalid numbers without saving invalid values) and take effect on the next start.

### Shared live group console

- **Real-time shared console for hosting groups.** When anyone in a hosting group hosts a world, other members who open its **Console** tab now see the host's live output (recent backlog first, then streaming updates) with a **Hosted by** badge, plus the same Filter, Copy, local Clear, Follow output, and Jump to latest controls. When nobody is hosting, the console states so clearly.
- **Everyone in the group can type commands.** Authenticated group members can run console commands directly on the currently hosting PC across both local networks and the directory relay; commands are verified and rate-limited by both the group and the hosting PC, and appear in everyone's console attributed to who sent them (for example `@pugsy: /time set day`).
- **Quiet reconnect and mixed-version safety.** Dropped host sessions reconnect quietly in the background without stopping Minecraft, console history stays strictly bounded in memory, and older Seed Hosting versions degrade quietly without errors.

## 0.9.3-beta

Unsigned portable Windows and Linux x64 beta. Adds in-app updates on Linux (for both packaged Linux `.tar.gz` releases and existing Linux git source-checkout installs), ships verified portable `SeedHost-0.9.3-beta-linux-x64.tar.gz` archives alongside Windows `.zip` releases, and fixes two Linux mini-PC bugs in **Keep this group online** (allowing the group's home PC to re-enable its own switch and shortening playit's UNIX socket path under `$XDG_RUNTIME_DIR`). Keep independent world backups.

### Keep this group online on Linux

- **Group home PC can turn its switch back on.** Fixed `KeepOnlineService.set()` rejecting a non-owner group home PC when turning **Keep this group online** back on while no PC is marked as keeper; owner approval still guards taking the role away from another PC.
- **Fixed Linux playit agent crash (`sun_path` limit).** Moved playit's Linux UNIX control socket from the deeply nested `keep-online/` profile directory into `$XDG_RUNTIME_DIR/seedhost-playit-<hash>.sock` (falling back to `/tmp`), keeping it well under Linux's 108-byte `sun_path` limit and cleaning up stale sockets on start/stop.

### Linux in-app updates & packaged Linux releases

- **In-app updates on Linux source checkouts.** Linux installs set up via `tools/install-linux-launcher.sh` (such as on Omarchy Linux) now check official GitHub releases instead of falsely reporting *"Up to date"*, verify the release tag's authoritative commit SHA against the GitHub API, refuse dirty working trees, fetch and verify the tag, rebuild automatically (running `npm ci` only when `package-lock.json` changed and rolling back automatically on build failure), and relaunch cleanly with `--password-store=gnome-libsecret`.
- **Packaged Linux x64 releases (`.tar.gz`) and self-updater.** Releases now include a verified portable `SeedHost-0.9.3-beta-linux-x64.tar.gz` archive (with explicit `0755`/`0644` POSIX permissions, bundled `seedhost-launch.sh`, and `install-launcher.sh`) alongside the Windows `.zip` and a shared `SHA256SUMS.txt`. Packaged Linux installs verify SHA-256 and archive paths before extracting, swap files safely after exit, and relaunch automatically.

## 0.9.2-beta

Unsigned portable Windows beta. One-button hardware-aware server optimization (with an optional Vanilla → Fabric switch and byte-exact Undo), manual backup deletion and a full Free up space cleanup scan, reliable Keep this group online alerts and group-address fixes, a redesigned Players tab with offline OP/Ban even on group worlds, cleaner Overview tiles, automatic Console reset with a Clear button, unified folder/.zip Import, smarter and much larger random server names, and a single Maximize/Restore titlebar button. Keep independent world backups.

### Window controls, offline player management & group-address fixes

- **Single maximize/restore window button.** Removed the duplicate fullscreen button next to Maximize in the window titlebar, leaving the standard Minimize, Maximize/Restore, and Close controls (F11 and Escape still toggle fullscreen).
- **Offline OP and Ban on group worlds.** OP, De-op, Ban, Unban, and Whitelist now work while a server is stopped even for parked hosting-group worlds (syncing changes back to the group) and look up online-mode Mojang UUIDs for new usernames; only Kick requires the server to be running.
- **Group address & Keep this group online fixes.** Fixed pending keep-online gateways getting stuck in *"Setting up the address"* by actively refreshing them; properly disabled keep-online gateways when turned off or moved; published the live keep-online address and real status to every group member (in **Sharing → Group**, **Sharing → Addresses**, and the top-right address bubble); prevented moved-away group folders from shadowing a group moved back to the same PC; opened the playit approval window reliably from **Set up the group's address**; avoided creating duplicate personal tunnels when Keep this group online manages the group's address; eliminated 2-second Windows loopback fallback stalls on moved groups; and added live polling while setting up or waiting for owner approval.

### Cleaner Overview tiles and redesigned Players tab

- **Useful world info on Overview.** The redundant Join address tile (now in the top-right header bubble) is replaced
  with **Version** (loader, loader version, and Minecraft version) and **Last backup** (relative time and world size).
- **Redesigned Players tab.** Online players now appear at the top with their Minecraft skin head and one-click **OP /
  De-op**, **Kick**, and **Ban** buttons (with inline confirmations and an optional ban reason). A **Played before**
  list below shows everyone from `usercache.json` and the server's player lists so you can OP, De-op, Ban, Unban, or
  whitelist offline players even while the server is stopped. A compact single-line bar at the bottom lets you add a
  player by username without the old dropdown form.

### Console, importing and world names

- **The console starts fresh every time the server starts.** Output from earlier runs no longer piles up. An automatic
  restart after a crash keeps the crash output on screen. Log files on disk are not touched.
- **New Clear button in the console** empties it any time, running or not. Follow output and Jump to latest keep
  working afterwards.
- **One Import button for folders and .zip files.** Home, the empty Home screen, the setup guide, the command palette
  and Ctrl+Shift+O all open the same small chooser: pick a server folder or a .zip, or drop either onto the window.
  The separate "Import .zip" buttons are gone.
- **Importing a folder now asks for the server's name**, prefilled from the folder name, just like a .zip. Folders go
  through the same checks as a .zip: the loader, Minecraft version and Java are found for you, a port another world
  uses is moved, progress is shown, and a failed import leaves nothing behind. Your own folder is never changed.
- **Clever, funny "Surprise me" world names.** Replaced the old generic presets with 9,000+ coherent, funny combinations
  plus 75+ hand-crafted Minecraft and meme server names, skipping names your worlds already use and keeping a 120-entry
  session history so rolls rarely repeat.

### Backups & storage cleanup

- **Delete individual backups by hand.** Every backup row on the **Backups** tab now has a **Delete** button with an inline confirmation. Backups the world is currently on, pinned backups (unpin first), and backups the group or another world still needs cannot be deleted and explain why on hover/focus. Deleting prunes unreferenced backup data and reports the actual space freed, noting when other backups share the remaining files.
- **Free up space scans and previews before deleting.** Pressing **Free up space** on a world's **Backups** tab — or in **App settings → Storage** for every world at once — now scans disk usage by category (old backups beyond retention, unused backup data, old server copies, unfinished downloads, mod download leftovers, unused Java runtimes, old app updates, old logs and crash reports, and Java startup cache), lets you tick what to clear with safe defaults, and reports the exact bytes freed (or why nothing needs clearing). Active worlds, pinned backups, group-needed backups, and running servers are never touched.

### Keep this group online

- **Impossible-to-miss requests.** When another PC in a hosting group asks to keep the group online, the group owner now receives a Windows notification (clicking it opens that group), an app-wide banner across the top of the app with **Allow**, **Decline**, and **View**, and red alert badges on that world and on **Friends** in the sidebar. All of them clear as soon as the request is answered, withdrawn, or expires, and survive app restarts while still pending. The asking PC sees a clear *"Waiting for &lt;owner&gt;"* banner with no Allow/Decline controls.
- **No endless "Setting up address…".** Both the world header address bubble and **Sharing → Group** now report the real address phase (`Online`, `Setting up`, `Set up group address` / `Needs setup`, or `Offline` with **Try again**) and time out stuck setups into an actionable error instead of spinning forever.
- **Automatic reuse or inline setup when turning on.** Turning **Keep this group online** on automatically reuses the group's existing address (including moving it with the group and sharing its key from the owner's PC once for older groups); when no address exists yet, **Set up the group's address** appears immediately and takes focus right inside the card.

### One-button hardware-aware server optimization

- **Optimize server for this PC.** A new **Optimize server** card in **Settings → Server** (with a quick **Optimize server** button on **Overview → Performance**) detects this PC's CPU threads, RAM, disk type (SSD vs hard drive), and Java version along with the world's loader, Minecraft version, and installed mods, then shows a full preview of every change before touching anything.
- **Tuned settings, JVM flags, and server-side performance mods.** Adjusts memory and garbage-collection flags to match this PC (respecting any system-wide collector), tunes `server.properties` (and Paper/Purpur configs where present) with clear player-impact notes and cautions, and adds compatible server-side performance mods (such as Lithium, FerriteCore, ModernFix, Krypton, ScalableLux, Very Many Players, C2ME for unmodded worlds, or Canary on Forge) while skipping known clashes or Modrinth incompatibilities.
- **Vanilla → Fabric offer.** Plain Vanilla worlds offer an optional one-click switch to Fabric inside the preview to unlock server-side performance mods while keeping the world intact and letting friends join with normal Minecraft.
- **Safe apply, measured results, and byte-exact Undo.** Saves a pinned **"Before optimizing"** backup first, measures before and after on a disposable loopback test copy, test-starts the server (rolling back automatically if startup fails), reports the measured gains (e.g. faster tick time, lower memory, faster startup), and offers **Undo optimization** with an inline confirmation that restores previous files and launch settings while preserving world progress and later manual edits. On group worlds, mods and properties travel with the world while memory and Java flags stay per PC.

## 0.9.1-beta

Unsigned portable Windows beta. Much faster server Stop, a flicker-free and calmer interface with hover descriptions instead of long paragraphs, click-to-rename and server photos in the world header, importing a server directly from a .zip, safe Minecraft version switching with a version dropdown and narrower memory recommendations, and automatic playit.gg clean-up and recovery. Keep independent world backups.

### Cleaner, quieter interface with hover descriptions

- **Hover over a feature to see what it does.** Long explanation paragraphs across Home, Friends, App settings,
  Overview, Console, Players, Mods, Backups, Sharing, Server settings, Automation, Storage, and dialogs now live in
  themed hover descriptions that appear after a short pause (400 ms) or immediately when navigating with the keyboard,
  and dismiss with Escape.
- **Less clutter on every screen.** Main screens now have 43% fewer words at rest (short, scannable labels where text
  stays visible) while keeping live values, statuses, addresses, memory recommendations, errors, and data-protection
  warnings always visible.

### Smoother, flicker-free interface

- **No flicker on live updates.** World cards on Home, the sidebar list, Friends, hosting groups, installed mods,
  Modrinth search results, online players, backups, schedules, and status indicators now update only the item that
  changed instead of rebuilding whole lists — keeping images, open menus, scroll positions, and keyboard focus steady.
- **No spinner flashes on fast actions.** The top-bar and dialog loading spinners now wait 300 ms before appearing so
  quick actions finish cleanly without flashing in and out.
- **Steady layout when live stats arrive.** Overview facts, Performance metrics, and the "hosted by a friend" banner
  reserve their space while loading so cards don't jump up and down when live numbers or addresses arrive.
- **No startup theme flash.** The window now opens with your saved dark or light theme background on the very first
  frame instead of flashing the wrong theme at startup.

### Cleaner world header and server photo

- **Click the server name to rename it.** The separate Rename button and the Stopped/Online pill next to it are gone;
  click the server name to edit it inline (Enter or clicking away saves, Esc cancels; group worlds remain owner-only).
- **Start server sits right next to the name**, adjusting with the name's length, and a new **public address bubble**
  in the top-right corner shows the world's address and its status (`Online`, `Offline`, `Starting`, or `Not set up`).
  Click the bubble to copy the address (or open **Sharing → Addresses** when none is set up).
- **Server photo.** Click the world icon in the header to upload a PNG, JPEG or WebP picture, drag a square to pick the
  crop, and save it as Minecraft's 64×64 `server-icon.png` so it appears in both Seed Hosting (header, Home cards and
  sidebar) and Minecraft's multiplayer list. Group worlds sync the photo to every member.
- **Less clutter in Sharing → Group.** The "Address + hand-offs" and "Address + server" choices stay hidden while
  **Keep this group online** is turned off.

### Importing a server from a .zip

- **Import a server from a .zip.** Drop a zipped server folder on Home or the setup guide, or press **Import .zip…**.
  Seed Hosting unzips it safely, finds the server (even inside one folder), recognises Vanilla, Fabric, Quilt, Paper,
  Purpur, Forge and NeoForge and the Minecraft version, sets up the right Java and start command, keeps your settings,
  mods, configs and world, and opens the new world's Overview ready to Start. Progress shows while it unzips. Zips that
  aren't a whole server, or that are unsafe (paths outside the folder, links, zip bombs), are refused with a short
  reason and leave nothing behind. The .zip itself isn't changed.

### Switching Minecraft versions safely

- **Pick the version from a list.** World Settings → Server → **Minecraft version** now lists the versions that exist
  for this world's server type (Vanilla, Fabric, Paper, Purpur, NeoForge or Forge), newest first, with the current one
  marked and newer and older versions in separate groups. Snapshots and pre-releases appear only after ticking
  **Show test versions**. No more typing a version number.
- **A switch can't leave you with a broken server.** Before switching, Seed Hosting saves a pinned backup with a name
  you can find in Backups ("Before switching to Fabric 26.4"). It then updates each mod to its build for the new
  version, turns off mods that have none (they are moved to a `mods-turned-off` folder and listed by name), and
  **test-starts the server** until it is fully up, then stops it. If that test start fails, the previous version, mods,
  settings and world are put back automatically and the card says why.
- **Going back to an older version** is allowed after a warning that it can damage your world, naming the backup.
- A summary after the switch says the test start worked, which mods were updated and which were turned off.

### Memory recommendation

- **A narrow recommended memory range** (about 1.5 GB wide) for each world, from this PC's memory, the server type, how
  many mods it has and how big they are, max players and view distance, with the reason in a few words ("Recommended:
  2.5–4 GB for Fabric with 24 mods, 10 players, view distance 12"). It warns when this PC can't spare the ideal amount
  or when little memory is free right now. Amounts above the range are shown as more than the world needs.

### playit.gg addresses

- **A deleted playit agent no longer leaves you stuck.** When playit says it no longer knows a saved agent (you deleted
  it on playit.gg), pressing **Set up the group’s address…** or **Turn on** forgets the dead approval, opens the playit
  approval window again by itself and finishes the address in that same press. It tries this once per press, never in
  a loop. If playit then turns the new agent off because the account has too many agents, the message comes with a
  **Manage agents on playit.gg** button.
- **A group address deleted on playit.gg says so.** If the group’s playit agent or address was deleted on playit.gg,
  starting the world now says the address stopped working, and the group owner gets **Set up the group’s address
  again…**. Pressing it while hosting sets up a new address and starts it straight away.
- **Deleting a world cleans up playit.gg.** Its address is removed from playit.gg. When no other world on this PC uses
  this PC’s playit agent, the agent is stopped and forgotten here too, and a **Manage agents on playit.gg** button shows
  where to remove it (playit doesn’t let apps delete agents). For a group you own, closing the group (or deleting the
  group’s world from your PC) removes the group’s address as well. A friend deleting their copy never touches the
  group’s address. The delete confirmation says what goes from playit.gg.
- **playit unreachable during a delete?** The world is still deleted, and Seed Hosting keeps retrying the playit.gg
  clean-up in the background (also after a restart) until playit confirms it.

### Faster Start and Stop

- **Much faster server Stop (and clearer Stop progress).** Seed Hosting no longer asks Java to record a fresh AOT cache on exit (which added 5–19 seconds to Stop while saving almost nothing on modded starts), warms the file-safety checker while Minecraft is still saving so the safety copy doesn't wait for it, and reuses the just-saved safety copy when handing a group world back instead of scanning the server folder twice. Stop still waits until every safety copy and group hand-off finishes, and now says which step it is on (saving, safety copy, sending to the group) and logs how long each Start and Stop step took.

## 0.9.0-beta

Unsigned portable Windows beta. A redesigned app that is easier to find your way around, one switch to keep a hosting
group online (with a group address that stays the same and needs no extra playit agent), and fixes to hand-offs and
playit errors. **Update every PC in a group** (the owner, every friend and the PC that keeps the group online) to
0.9.0-beta before hosting together: hosting groups now refuse older versions and say so. Keep independent world backups.

### New look and easier navigation

- **A calmer, consistent look.** One set of colours, text sizes, spacing, corners and animation speeds now drives the
  whole app in both dark and light themes. Buttons, fields, switches, menus, dialogs and notifications share one style
  with clear hover, pressed, focus and disabled states. Running is always green, problems always red and "starting"
  always amber, whatever accent colour you pick; every accent now meets text-contrast guidelines in the light theme.
- **Simpler sidebar.** Home and Friends at the top, your worlds below, and Setup guide, **App settings** (the old
  "Settings"), Profile, notifications and Quit safely at the bottom. A new **Search or jump…** box (Ctrl+K) finds any
  world, page, setting or action. The sidebar can shrink to icons (button at the bottom, or Ctrl+\\).
- **Seven tabs per world instead of ten.** Overview, Console, Players, Mods, Backups, **Sharing** and **Settings**.
  Sharing holds *Group* (was Multi-host) and *Addresses* (was Tunnels); Settings holds *Server* (properties, memory,
  Bedrock, upgrades), *Automation* (was Scheduler) and *Storage* (was Files). Everything that was there is still there.
- **Keyboard shortcuts.** Ctrl+1 / Ctrl+2 / Ctrl+, for Home, Friends and App settings; Alt+1…7 for a world's tabs;
  Alt+↑/↓ to switch worlds; Alt+←/→ to go back and forward; Ctrl+N new server; Ctrl+Enter start; Ctrl+Shift+C copy the
  join address; press **?** for the full list. Every control shows a clear focus ring when you use the keyboard.
- **Smooth but quick transitions** between pages and tabs (a short fade, a sliding tab underline). Reduce motion in
  Windows or in App settings → Appearance → Motion turns them off everywhere.

### Home and world pages

- **Home** greets a first-time user with one welcome, a **Create a server** button and four short steps (the old "Add
  an always-on PC" step is gone; step 4 is now sharing a public address). With worlds, it shows "Your worlds" as
  cards with a coloured status, where the latest copy is kept ("Stored on this PC", "Resting with the group") instead
  of "Hosted by unknown", and the join address labelled plainly. A card without an address says "No public address
  yet" in grey. The "one server at a time" note only appears once you have two or more worlds.
- **Delete… asks in the card first**: it says what is removed (the world, its backups, its public address), what is
  kept (other worlds, the folder you imported from) and that it can't be undone, with Cancel first; Esc cancels.
  Windows still asks for the final confirmation.
- **World header**: a sentence-case kind line ("Java server · Fabric 1.21.1"), and one status dot that changes colour
  as the world starts (amber), runs (green), stops or fails (red). After a crash the main button reads **Start
  again**, and the crash card on Overview has the same button. While a friend hosts a group world, the header no
  longer shows a greyed-out Start: the status says who is hosting. The Java trust note moved from under every header
  to Settings → Server → Advanced launch settings.
- **Overview**: the join address is a copy field (full address, never cut off, a copy button that turns into a check);
  while a friend hosts, it shows the address their PC is using right now instead of "No group address yet". Labels
  are plain sentence case, numbers use the normal text colour, and missing values are grey. The port is read from the
  server settings when the app doesn't have it yet.
- **Start and Stop say how it went**: "Mossy Hollow is running", "Starting Mossy Hollow…", "Mossy Hollow stopped and
  saved" (and "… is running" once a slow start finishes).
- **Error banners** keep their plain message and gain **Copy details**.

### A world's tools

- **Console** pauses following by itself when you scroll up to read, and a **Jump to latest** button brings you back.
  New lines are added without redrawing the whole log, so a busy server's console stays smooth. Copy shows a tick.
- **Mods:** after adding or removing a mod, the result message has an **Undo** button (it puts back the mods this
  world last started with, like "Undo the last mod change"). The installed list is calmer and more compact.
- **Performance** says "Measuring…" in grey until the first reading arrives, instead of "Unavailable".
- **Settings → Server:** server properties are grouped into World, Players, Performance and Connection, each with a
  plain name and one line of help (the server.properties key stays visible, small). Switches are no longer boxed, and
  "2 unsaved changes" next to Save shows what you haven't saved yet.
- **Settings → Storage** no longer opens File Explorer just because you opened the tab; use **Open folder**. Both
  folders are shown in full with a copy button.
- **Settings → Automation:** a deleted schedule can be brought back with **Undo**; schedules read "Save backup · daily
  at 04:00 · On" instead of internal names, and the help text is plainer.
- **Players** and **Automation** lists are flat rows instead of boxes, and the Players help text is plainer.
- **Backups:** "Copy to another drive" replaces the shouty "OFF-PC MIRROR" label, and an empty folder reads "Not set".

### Friends, groups and your profile

- **Friends page:** your account is one line with your avatar at the top; requests and invitations sit together in one
  list (only when something is waiting); hosting groups and friends are calm lists instead of boxes in boxes. Online
  friends show a green dot. Signed out, the page shows one sign-in card and what groups are for, not three empty boxes.
- **Making a group is easy to find:** **New group** on the Friends page lists your worlds that aren't in a group yet
  and opens the chosen world's Sharing → Group page. With no groups yet, three short steps explain how groups work
  (make one from a world, invite friends, take turns hosting one at a time).
- **Sharing → Group** explains what friends in a group can do before you create one (host the world on their own PC,
  play with every change, only people you invite), and its button now reads **Create a group for this world**. Signed
  out, it says so once instead of four times. Invite buttons simply read **Invite**.
- **Disband now asks first**, right on the page ("Disband “Friends SMP”?", with Cancel first). Before, Sharing → Group
  disbanded on the first click. Leave already asked.
- **Leaving a group is explained in plain words:** the Leave help, its confirmation and the message when leaving
  can't be confirmed no longer mention "the relay"; they say the group must be reachable to confirm you left.
- **Group settings** opens as a panel from the right, and the group's owner can open it from Sharing → Group too
  (**Group settings…**), not only from the Friends page. Its wording is plainer: "Invitation address", "Address",
  "Port", with a note that most groups never need to change it.
- **Profile** opens as a panel from the right with a **Profile · Account** switch at the top. Signed in, "Sign in
  again" is a small link ("Something not working?") instead of a big button.
- **New friend requests and invitations** pop up with a **View** button that takes you straight to them.
- **Notifications** open as a small panel next to the bell; unread ones have a dot instead of a thick green bar.
- **Warnings and errors read as warnings and errors:** an invitation to a friend whose Seed Hosting is too old is shown
  in amber, and a failed acceptance (with its **Copy details** button) in red.

### Setup, addresses, App settings and updates

- **"Your playit.gg account has too many agents"**: when playit switches this PC's address off because the account
  has more agents than its plan allows, the address card and setup step 2 now say exactly that, with a **Manage agents
  on playit.gg** button that opens the page where you remove old ones, then **Try again**. Other failures get a plain
  title ("Couldn't set up the address", "Couldn't connect playit.gg") and their reason once, without "Press the button".
- **Sharing → Addresses** explains itself in one plain sentence, shows the address card as one calm panel (amber when
  it needs you, green when it is ready), never prints an internal status code, and no longer talks about relays,
  routes or providers. A group world with nobody hosting says "Resting with the group".
- **Bedrock players on Addresses**: the Bedrock address and port show next to the Java address with **Copy address**;
  when Bedrock is off, the row says so and **Bedrock setting** takes you to the switch.
- **Updates are announced once**: the banner on top and the update pill under the sidebar (the App settings badge
  only stands in for the pill when the sidebar is shrunk to icons). The extra "Update available" pop-up is gone.
  While an update downloads, a progress bar shows how far it got, in the banner and in App settings → App.
- **App settings → Advanced**: direct PC-to-PC transfers moved out from under every settings page into their own
  category. The page header lost its "OPTIONAL" label and no longer mentions the removed Network settings.
- **Notifications have an icon** for their kind (done, problem, information) so they don't rely on colour alone.
- Labels next to addresses ("Bedrock address", "Your world's address") are written normally instead of in capitals.

### Final polish

- **App settings → Advanced:** the direct PC-to-PC transfers section is labelled "This PC only" instead of
  "Fingerprints".
- **No more "Multi-host" instructions.** The setup guide's Friends step and several messages (moving files, deleting a
  group world, a stuck host, auto-start) still sent people to the old Multi-host page or a "Multi-host Start" button.
  They now name Sharing → Group, the Friends page, Start server and Confirm stopped & recover.
- **Starting and stopping read as such.** While a world starts or stops, the Overview's Players online and Performance
  say "Starting…"/"Stopping…", and Tick health says when it will be measured, instead of "Not running" next to a Starting…
  button. Players says "Server offline", "Server starting…" or "Hosted by Bob" instead of "Unavailable / Unavailable
  online". A running world that doesn't report a player limit shows "3 online" instead of "3 / ? online".
- **Sharing → Group agrees with the banner.** When a friend is hosting, the group's world card says so ("Bob is hosting
  the world right now") instead of "Press Start server to host it here", drops the "has not published a join address"
  note when the banner already shows the address, and writes names as they are ("With Bob · hosting", not "With bob").
- **Incoming hand-off offers sit under the title bar.** The offer to receive a world from another PC used to appear
  above the window buttons, unstyled; it is now a card under the title bar with the other notices, and says "Bob's PC
  wants to hand a world over to this PC" instead of "offers world revision".
- **Players on a stopped world** says "Start the server to see who's online." instead of "No player names reported."
- **Start stays beside the world's name** when the "Bob is hosting this server" banner shows, instead of dropping
  under the banner on its own row.
- **Sharing → Group** opens with one plain line ("This is this world's group. Add friends on the Friends page, then
  invite them to host it here.") instead of a sentence about "the selected server's group page".
- **Setup guide:** if the list of Minecraft versions (or installed Java) can't be read, it says so in plain words and
  what to do, instead of showing a JavaScript error.
- The tooltips on "Start with the app" and "Restart after a crash" for group worlds explain why they are off without
  "multi-host" or "ownership hand-off" wording.

### Keep a hosting group online

- **One switch: "Keep this group online".** On the PC that stays on (for example a mini PC), open the world's
  Sharing → Group page and choose how it keeps the group online. No pairing codes, network settings or commands: it uses
  the group and account you already have, and works across different home networks. Off is the default and works as
  before.
  - **Address + hand-offs:** that PC keeps the group's address working and stores the world between hosts, so anyone
    in the group can press Start even when the last host's PC is off. It never runs Minecraft itself.
  - **Address + server:** the same, and that PC also runs the world whenever nobody else is hosting. When a friend
    presses Start, it saves and stops the world and hosting moves to that friend's PC; when they stop, it runs the world
    again. Players keep using the same address. It first checks that the PC can run Minecraft (Java) and says what's
    missing if it can't.
- **Turning it on from another PC asks the group owner.** When the switch is flipped on a member's PC, the owner sees
  "<PC> wants to keep this group online" with Allow and Decline. Once allowed, the group (members, settings and the
  world) moves to that PC by itself, safely: if either PC goes off in the middle, nothing changes and the group stays
  where it was. Every member sees which PC keeps the group online. If the old PC's last answer gets lost, or it
  switches off right after the move, the new PC finishes the move by itself (within about 10 minutes at most) without
  restarting Seed Hosting.
- **The group's address stays the same and doesn't need another playit agent.** It is one tunnel on the always-on
  PC's own playit agent, and that PC forwards players to whoever is hosting over the group's encrypted connection. This
  fixes the group address that never came online because playit refused an extra agent ("over the agent limit").
- **"Nobody is hosting right now."** While nobody hosts, players who try the address see that in the server list and
  when they join, instead of a timeout.
- **Upgrading keeps everything where it is.** A group whose world was already stored on its PC becomes "Address +
  hand-offs" on that PC automatically. No world is moved, rebuilt or deleted.
- **Every PC in a group needs Seed Hosting 0.9.0 or newer.** An older PC that tries to host a group kept online is told
  to update Seed Hosting first, instead of hosting where friends can't reach it.
- **What everyone sees (Sharing → Group).** "Keep this group online" is one switch with the two modes side by
  side, each explained in one line. Choose a mode, flip the switch, and it says "Turning on…" until it's done; while
  it's on, picking the other mode changes it at once. Underneath, everyone in the group sees the same facts in plain
  words: which PC keeps it online, the mode, Online / Offline / Setting up the address, the group's address (in full,
  with a copy button, on the PC that has it) and who is hosting right now. Friends are told what Start does in each
  mode. If the group's PC can't be reached, the card says so and keeps showing the last known setting.
- **Upgraded groups show the switch already on** in Address + hand-offs, with a note that it was turned on during the
  update and nothing was moved.
- **The old always-on screens are gone:** the setup guide's always-on step and pairing code, the "Always-on PC"
  Enable/Disable card, "Hand off to always-on PC" and "Hand off (Park)", the "Always-on PC address" card, and App
  settings → Network (Displayed player address and Relay). Stopping a group world already gives it back to the group;
  when that didn't finish, **Give the world back to the group** appears to try again, and **Recover stuck host…** is
  still there when a host's PC vanished. A PC that still has the old always-on setting on can turn it off from the new
  card. Saving App settings keeps any address you saved before.
- **Sharing → Addresses** points to the group's one address while a PC keeps the group online, instead of offering the
  older per-group address that needed an extra playit agent.

### Hand-offs

- **No more "sync the latest world" right after you hosted.** The hint to sync now appears only when a friend has
  hosted since and your copy really is behind; otherwise it says you have the latest version. Starting again on the
  latest copy hosts it from the same folder, with no download and no second copy.

### Public addresses

- **A clear reason when playit turns a new agent off.** If your playit.gg account already has more agents than its
  plan allows, playit switches the new one off and only ever says it isn't online yet. Setting up the group's address
  (or this PC's own address) used to wait a minute and a half and then blame the internet connection. It now stops
  within seconds and says what happened: delete old agents you no longer use at playit.gg/account/agents, then press
  the button again. Your approval is kept, so you won't need to approve again.

## 0.8.2-alpha

Unsigned portable Windows alpha. Mods that can't break your server, a redesigned Friends tab, profiles with photos,
an accurate Performance tab, a choice of where server files are kept, and many hosting-group fixes. **Update every PC
in a group** (the owner and every friend) to 0.8.2-alpha before hosting together: friends on 0.8.1 or older can't
accept invitations from another network. Keep independent world backups.

### Mods & Fabric Loader

- **New Fabric servers start on the current stable Fabric Loader.** Instead of a fixed older version that newer mods
  refused to load on, new Fabric worlds (and exported `.mrpack` client packs) use the latest stable Fabric Loader for
  your Minecraft version.
- **Adding, updating or removing a mod checks compatibility right away and fixes what it can.** Before a server starts
  and after every mod change (including mod updates during a server upgrade), Seed Hosting inspects every mod jar and:
  - updates Fabric Loader in place when a mod needs a newer one (keeping your world, settings and mods, and sharing the
    update with everyone in a hosting group);
  - installs missing required mods from Modrinth automatically;
  - moves players'-game-only mods (like Sodium) to the players' client pack so they don't break the server;
  - removes older duplicate copies of the same mod;
  - refuses incompatible mods (wrong Minecraft version, wrong mod loader, wrong Java version, or conflicting mods)
    before Java even launches, naming the mod and what to do in plain words.
- **One-click "Undo the last mod change".** Seed Hosting remembers the last set of mods (and loader) that started your
  world cleanly. If a mod change ever causes a crash when starting, the error names the real cause from the server log
  (never Java AOT cache lines) and offers **Undo the last mod change** right in the error banner and on the Mods tab —
  and for hosting groups, the undo travels with the world to every member.
- **Cleaner startup diagnostics and AOT cache.** Start failures skip JVM/AOT housekeeping messages, explain Fabric's
  "Incompatible mods found!" errors in plain English, and never keep or reuse an AOT cache from a failed start or an
  older Fabric Loader.

### Performance

- **Accurate, faster Performance monitor — on your PC and when a friend is hosting.** The Performance card on Overview
  now shows the same live numbers whether this PC or a group member is hosting, clearly labelled with whose PC it is
  (`On this PC` or `On <name>’s PC`). Server CPU is measured as the Minecraft process tree’s share of the whole PC with
  whole-PC CPU beside it, server memory is measured against the configured `-Xmx` limit alongside host PC memory, and
  TPS/MSPT, players online, and uptime update about once a second while you’re watching (backing off when you switch
  away or minimise the app, and stopping on remote hosts soon after nobody is watching). Readings older than five
  seconds dim and show `Waiting for <name>’s PC…`, values clear as soon as the server stops, quiet TPS checks stay out
  of the Console, and the rolling 3-minute charts keep their history across refreshes and tab switches.

### Where server files are kept

- **Choose where a shared world is saved.** When you start a group world that isn't on this PC yet, Seed Hosting now
  asks where to save its files and backups. It starts on the folder you used last (or Seed Hosting's own folder), and
  **Use default** is one click away. It shows how big the world is and how much space the drive has. A folder you
  pick is refused before downloading if its drive is too full (it needs room for the world and its backup, plus 1 GB
  to spare). Seed Hosting's own folder is never blocked: if that drive looks tight you see a warning, and the download
  checks the space itself and stops without changing anything if the world doesn't fit, as it did before. **Clean up**
  also removes what an interrupted download left in a folder you chose.
- **Move a server's files from the Files tab.** The Files tab shows where the server's files and backups are saved,
  with **Open folder**, **Change location…** and **Move back to default**. Moving works while the server is stopped,
  also to another drive. Every file and backup is copied and checked before the server switches over, and only then is
  the old copy deleted; a progress bar shows how far it is. If Seed Hosting closes during a move, it finishes or undoes
  the move the next time it opens, so the world is never lost. A group world stored on your always-on PC can be moved
  too: only where this PC keeps its copy changes. A folder that another copy of Seed Hosting already uses is refused,
  so the two can't delete each other's worlds.

### Friends

- **Simpler Friends tab.** The Friends page is now laid out cleanly from top to bottom in three areas: **Requests &
  invites** (shown only when something is waiting, with plain-English cards and clear **Accept** / **Decline** buttons),
  **Your hosting groups** (one card per group showing members, online status dots, and one main **Start server** or
  **Open** button with secondary actions tucked into a **…** menu), and **Friends** (Add a friend at the top, online
  status dots, and **Invite to group** / **Remove friend** in each friend's **…** menu).
- **No more duplicate or closed "Start server" groups.** Each real group appears once. The app now asks each group
  whether it is still open: a group its owner closed (or replaced with a newer group), or that removed this PC, is
  labelled **Closed** with **Remove from list** only — never a misleading **Start server** button. A group that can't
  be reached right now says so and offers **Check again** instead of a Start that would fail. Friends who have Seed
  Hosting open show a green **Online** dot (once the account service is updated).
- **Hard-to-miss friend requests and group invitations.** A red numbered badge on **Friends** in the sidebar counts
  waiting requests and invitations and stays visible until you answer them. New requests play a chime and show an in-app
  toast while the window is open, or pop a Windows notification (clicking it jumps straight to the request) and badge
  the tray icon and tooltip while the window is hidden or minimised.

### Other changes

- **New worlds start with the whitelist off**, so friends can join as soon as the server is up. This applies to worlds
  made in the setup guide or with New server…, modpacks, and imported folders that have no server settings of their
  own. Worlds you already have keep their settings. The Players page now says whether the whitelist is on or off, and
  one button turns it on (or off), even while the server is stopped.
- **Hardcore means Hard.** Turning Hardcore on sets the difficulty to Hard and locks it, with a short note saying
  why. Turning Hardcore off unlocks it again (it stays on Hard until you change it). The setup guide now lets you pick
  the difficulty and Hardcore when you create a world; server Settings works the same way.
- After you approve a new playit agent (because the old one was deleted on playit.gg), the Bedrock address is set
  up again on the new agent by itself, and the orange "Bedrock players … could not be set up" banner goes away. No
  server restart is needed.
- When playit no longer has this PC's agent, the Tunnels card offers only **Approve a new playit agent**. It no
  longer shows a "Fix server port" button that had nothing to do with the problem.

- **Choose where each mod goes.** When you add a mod in the setup guide or install one on the Mods tab, Seed Hosting
  now asks where it should go: **Server** (everyone gets it automatically), **Players' game** (it goes in the client
  pack your friends install), or **Both**. It starts on the best choice for that mod and explains it in one line.
  Choices that can't work are greyed out with the reason, for example a shader or minimap mod that only runs in
  players' games can't go on the server. Plugins still always go on the server.
- **Tidier mod browser.** Sorting, the new category and "works on" filters, and (on the Mods tab) the game version now
  sit in one **Filters** dropdown next to the search box, with a badge that counts the filters you have on and a
  Reset button. Press Esc to close it. It's the same dropdown in the setup guide and on the Mods tab.

- **The group's shared address now finishes setting up.** After the owner approves the group's agent on playit.gg,
  Seed Hosting waits for playit to see the new agent come online and then for playit to hand out the address,
  instead of failing straight away with "this agent is too old" or "has not assigned the group's address yet". The
  Group address section shows which step it is waiting for.
- **Trying again picks up where it stopped.** If the setup is interrupted (slow internet, playit busy), pressing
  **Set up the group's address…** again reuses the approval and the address already made, so you don't approve a
  second agent and no unused agents pile up on your playit account. Error messages say what to do next.
- **This PC's own address** also waits for a newly approved agent to come online instead of failing the first time.

### Multi-host: accepting a friend's hosting invitation

- **A failed Accept now says why, in plain words.** Instead of a long message full of addresses, a friend sees one
  reason, for example "The group's always-on PC isn't reachable from the internet right now. Ask @owner to open Seed
  Hosting on the PC that runs the group…", "This invitation was replaced by a newer one…", "This invitation expired…"
  or "@owner's Seed Hosting is older than yours — both need 0.8.2 or newer". A **Copy details** button next to it copies
  what the owner needs to see (versions, the group, the time and the technical cause) so the friend can send it on.
  The invitation stays in the list so Accept can be pressed again.
- **The owner is told when a friend's Seed Hosting is too old.** Seed Hosting now tells the account directory which
  version each signed-in PC runs. When you invite a friend whose app is older than 0.8.2, the confirmation says so and
  asks them to update (Settings → App → Updates). Friends on 0.7.1 and older cannot accept from another network at all:
  their app has no way to reach the group except directly. This needs the updated account directory; with the old one,
  versions are simply not shown.
- **Accept works while your own server is running.** Joining a group only records that you belong to it (nothing is
  downloaded or started), so it no longer says "Stop the server before this operation".
- **Joining through the invitation's second address is confirmed.** When the group was reached through its other
  address (for example the owner's home network instead of Tailscale), Accept joined but then said "Group enrollment
  could not be confirmed". It now shows Joined.

- **A new Profile page you can make your own.** Open **Profile** (bottom left) to pick a colour, write a short bio
  (up to 80 characters) and upload a photo. A preview shows exactly how your friends and hosting groups see you.
- **Profile photos.** Choose a PNG, JPEG or WebP picture, then drag and zoom it to fit the circle. Seed Hosting shrinks
  it on your PC before it is uploaded (256 × 256, 128 KB at most). **Remove photo** takes it away again.
- **See your friends' faces.** Photos and colours now appear next to names in your friends list, friend requests,
  hosting invitations, a group's member list and wherever it says who is hosting a world. People without a photo
  show their first letter on their colour.
- **Who can see your look:** you, your friends, someone you sent a friend request to, anyone you have a hosting
  invitation with, and everyone a group's owner has invited to that group (even if they said no or left later) until
  the group is closed. Nobody else.
- **Account settings moved into Profile.** Changing your username or password, signing in again and **Sign out** are
  now in Profile → **Account settings**. They work exactly as before (Sign out is no longer on the Friends page).
- If your account directory has not been updated yet, the Profile page says so and everything else keeps working.
  Older versions of the app keep working with an updated directory; they just don't show photos.

### Multi-host: a failed Start no longer strands a group world

- **A failed Start no longer locks the group out of its world.** When a friend's server crashed while starting (for
  example because of a broken mod), their PC kept the world and everyone else got "The server is checked out by …;
  hosting status is unknown", even though nobody was hosting. Now, whenever nobody is hosting a group world, it goes
  back to the group's always-on PC by itself, so anyone in the group can press Start or change mods and settings:
  - After a Start that fails, is cancelled, or a server that stops by itself, the world goes straight back to the
    group (keeping anything played on it). The person who pressed Start sees the real reason, such as the mod that
    crashed.
  - A change made by a friend (adding or removing a mod, settings) always hands the world back, and keeps retrying by
    itself if the always-on PC can't be reached right then.
  - When Seed Hosting opens, and every few seconds while it runs, it hands back any group world it has but isn't
    hosting. This also frees a world an older version left stuck: update Seed Hosting on that PC and open it. The
    check runs quietly in the background: it never makes the app look busy, waits longer between tries while the
    always-on PC is off, and isn't fooled when Windows reuses an old server's process number after a restart.
  - If another PC has the world without hosting it, Start and mod or settings changes get it back from that PC
    first. A PC that never got the world running and has gone quiet for 3 minutes is released by the always-on PC
    (nothing was played on it, and its old copy can never overwrite the group's world later).
  - **Remove** and the other mod buttons stay usable while nobody hosts, and a change that fails always says why.
- **Recover stuck host…** is available to everyone in the group, not only the owner, once a PC that was hosting has
  been silent for ten minutes.
- Clearer messages, such as "Sam is starting the world right now…" or "Sam's PC has the world but isn't hosting
  it…", replace "checked out by …; hosting status is unknown".

## 0.8.1-alpha

Unsigned portable Windows alpha. Fixes for closing a hosting group. **Update every PC in a group** (the owner and
every friend) to 0.8.1-alpha before hosting together. Keep independent world backups.

- **Disband works for a stopped group world.** In 0.8.0 the button was enabled, but pressing it still said the world
  was "resting on its group's always-on PC… Nothing was changed." Disband now takes the world back from the always-on
  PC first, then closes the group.
- **Friends can remove a closed group's world.** After the owner disbands a group, **Delete…** on a friend's PC
  removes their outdated copy of the world. Before, it said "Only a server whose ownership is safely held by this PC
  can be deleted" and nothing could remove it. The friend's Multi-host tab now says **Group closed** (instead of
  "Unreachable") and offers **Leave group…** too.
- **Delete on a friend's copy of an open group leaves the group.** The group keeps the world with every change that
  friend handed back. The group's owner is told to disband the group first.
- **The Linux app shows its real version** instead of "v0.0".

## 0.8.0-alpha

Unsigned portable Windows alpha. Hosting groups get one shared identity, with one name and one public address for
everyone, plus Bedrock players, members who can manage mods and settings, a clear "who's hosting" indicator, and sound
effects. **Update every PC in a group** (the owner and every friend) to 0.8.0-alpha before hosting together: older
versions don't know the group's new operations. Keep independent world backups.

### Sound effects

- **Quiet sounds confirm what you did.** Starting and stopping a server, creating and deleting one, friend requests,
  invitations, joining a group and a finished update download each have a short synthesized sound, and errors have
  their own. Nothing plays when the app opens or refreshes in the background. **Settings** has an on/off switch
  and a volume slider, and both are remembered.

### Setup and settings

- **Plain-English progress.** Every longer action now says what it is doing (for example "Setting up the group's
  address: sign in to playit.gg and press Approve in the window that opened…") instead of an internal name.
- **The memory slider stops at this PC's memory.** In the setup guide's Memory step and in a server's Settings, the
  slider now ends at the memory this PC actually has instead of 64 GB, and presets larger than that are unavailable.
  Seed Hosting also refuses to save or create a server with more memory than the PC has.
- **Colour zones show how much memory to give.** The slider track is amber below 2 GB (too little), green up to about
  half of this PC's memory (recommended, leaving the rest for the PC and your own game) and red above that (too
  much). A label under the slider and the help text name the recommended range for this PC.

### Bedrock players

- **One switch lets Bedrock players join.** **Let Bedrock players join** (Server settings, and the Setup guide's
  Public address step) installs Geyser and Floodgate for Paper, Purpur, Fabric and NeoForge servers, so friends on
  phones, consoles and Windows Bedrock can join without a Java account. online-mode stays on. Downloads come from
  GeyserMC's official download API and are SHA-256 checked; Floodgate for Fabric/NeoForge and Fabric API come through
  the verified Modrinth installer. Other server types show the switch disabled with the reason. Off by default;
  turning it off removes Geyser, Floodgate and their settings folders.
- **A Bedrock address next to the Java one.** Geyser gets a free UDP port (19132 when free), and the playit agent
  adds one UDP Bedrock tunnel next to the Java tunnel. The server page shows the Bedrock address and port
  separately. In a hosting group the switch is shared with everyone and the group's agent carries the Bedrock
  tunnel from whichever PC hosts.

### Multi-host

- **One public address for the whole group.** The owner sets up the group's playit.gg address once, from the
  **Group address** card on the server page (**Set up the group's address…**). Whoever hosts publishes that same address from their own PC,
  so friends always join the same address, whoever hosts. Members never sign in to playit: the group's key is
  kept, encrypted, only on the PC that is hosting right now, and is deleted when hosting stops or moves. A hosting PC
  that loses contact with the group for two minutes stops publishing, so two PCs never answer the same address.
- **Your existing playit address keeps working.** Until the group has a shared address, a group world keeps using
  this PC's own playit address, so upgrading changes nothing for you.
- **A world stays with the group that stores it.** While a world is parked on an always-on PC (or hosted by another
  PC), it can't be moved to a different group or to none. A world that already ended up attached to the wrong group
  (earlier builds allowed it, and Start then failed with "Handoff requires safely held ownership") is put back in
  the group whose always-on PC stores it, automatically when Seed Hosting opens or when you press Start. If that PC
  can't confirm it, the server page says **Stored with another group**, Start says where the world is, and
  Settings → Relay marks the group that stores it.
- **Setting up the group's address finishes even when playit closes its window itself.** Pressing Create agent on
  playit closes the window straight away; the app used to give up ("The playit window was closed before the approval
  finished") although playit had approved. It now keeps asking playit for a few seconds after the window closes.
- **The group owner can disband a group again.** Disband needed the stopped world "safely owned here", but stopping a
  group world always hands it to the always-on PC, so the button never enabled. Disband now takes the world back
  from the always-on PC first; the world stays on this PC.
- **A deleted playit agent can be replaced.** When you delete this PC's agent on playit.gg, the address card now says
  so (instead of "playit request failed… uncertain") and its button **Approve a new playit agent** forgets the dead
  agent, opens playit once, and gives the server a new address.
- **Setting up the group's address shows what it is doing.** The button reads "Waiting for playit…", the steps stay
  on screen until it ends, and the result shows as Done with the address (or the reason it failed). Each playit
  approval has its own window, so this PC's own address can't close the group's window, and every approval step is
  written to `logs/playit-approval.log` (no keys).
- **No false recovery warnings.** A world resting on its always-on PC, or a brand-new group that stores nothing
  yet, no longer shows "Couldn't check whether this world needs recovering" ("Only the exact current holder…",
  "Recovery journal binding mismatch", or a file path from the always-on PC).
- **Plain words when a world isn't on this PC.** Backups, restores and hand-offs of a world this PC doesn't hold
  right now say where it is and what to do (for example "…is resting on its group's always-on PC. Press Start
  server to take it back first.") instead of "requires safely held ownership".
- **The group owner can rename the group's world** (**Rename…** on the server page), and every member sees the new
  name.
- **See who's hosting.** Home shows **Hosted by <name>** with a pulsing dot on a group world, and the server page shows
  a banner with the host PC's live CPU, memory, players and uptime. While someone else hosts, the server page says
  so instead of "Stopped", and Start explains "<name> is hosting right now; you can host after they stop."
- **Leaving a group removes your copy of its world from this PC.** Leave now asks first, inside the app, and names
  the world that will be deleted. The group keeps the world with every change you handed back; the relay still
  refuses a leave while this PC holds the newest copy, so nothing is lost. The copy's SeedHost backups and its playit
  address are removed too, exactly as with Delete. A copy this PC still records as its own is never deleted.
- **Invitations for a closed group no longer block a friend.** After a group was disbanded and recreated, a friend
  could see two invitations with the same name and the older one, for the closed group, was listed first; accepting it
  only said the always-on PC refused it. Now:
  - Invitations are listed newest first, and each says when it was sent and, if several are from the same friend,
    which one is newest.
  - When Accept is refused because the group was closed, the app removes that invitation and says so: “That
    invitation was for a group @owner has since closed, so it was removed. Accept the newer invitation from @owner.”
    The other invitations stay put on screen.
  - Disbanding a group (or creating a new one in its place) withdraws the invitations already sent for it, and the
    app withdraws any left over from groups closed earlier when it starts. This never holds up or undoes a disband.
- **Recovery buttons work again.** **Take the world back** (a stuck host) and **Withdraw the hand-off** were refused
  with "Unknown method" since 0.7.1-alpha: the app's bridge did not expose them. They now reach the always-on PC, which
  still enforces its own rules (owner only, ten minutes without contact, no live host session).
- **Leaving never deletes anything outside Seed Hosting's own copy**, and once the relay has confirmed the leave (or a
  disband), a local cleanup step that fails is logged instead of failing or undoing it; the closed group's
  invitations are still withdrawn.
- **Closed-group invitations are withdrawn once each.** The app remembers which closed groups it already withdrew,
  so a PC with more than 20 closed groups reaches the rest on later starts instead of repeating the first 20.
- **Account directory update needed for withdrawal.** The account directory gains a `retract` operation and lists
  invitations newest first; until the directory is updated, the friend-side cleanup above still applies.
- **Every group member can change the world like its owner.** Members can add, remove and update mods, change the
  game version/loader, server properties and the server version, and the change becomes the group's newest world
  for everyone. Each change briefly checks the world out of the always-on PC and parks it straight back, so two
  members' changes never overwrite each other. While someone is hosting, a change is refused with "<name> is
  hosting right now — try again when they stop" and nothing is touched. RAM and Java stay per PC.
- **Members see the latest mods and settings without hosting.** A member's copy of a group world updates itself to
  the group's newest revision when they look at it, and the client pack export always uses the current mods.

## 0.7.2-alpha

Unsigned portable Windows alpha. A Multi-host fix: friends on other networks can accept hosting invitations.
**Update every PC in a group** (the owner and every friend) before inviting again. Keep independent world backups.

### Multi-host

- **Friends anywhere can join your hosting group.** Invitations name your PC's Tailscale or home-network address,
  which a friend on a different internet connection cannot reach, so Accept timed out. When a direct connection is
  not possible, Seed Hosting now connects through the SeedHost account directory instead. The group's pinned TLS
  connection runs end to end inside it: the directory only forwards ciphertext and grants no access, and your PC
  still checks every friend's certificate and membership exactly as before.
- **Clear reason when the host PC is offline.** A friend now sees "The group's host PC is offline right now" instead
  of a silent timeout. The owner's PC must have Seed Hosting open while friends accept or start the shared world.
- **No more flickering invitations or lost Accept clicks.** Background refreshes rebuilt the invitation cards every
  few seconds, restarting their animation and replacing the Accept button mid-click. Cards now redraw only when they
  actually change.
- The hosting route dialog shows whether friends on other networks can currently reach the group.

## 0.7.1-alpha

Unsigned portable Windows alpha. A reliability release for public addresses, Multi-host groups and in-app updates.
**Update every hosting PC in a group together** before using Multi-host Start. Keep independent world backups.

### In-app updates

- **Updates are obvious now.** When a newer version is found, a banner appears at the top of every page with
  **Download update**, then **Restart & update** once the download is verified. The sidebar Settings item shows a
  **NEW** / **READY** badge and a one-click update button sits above the version number.
- **The app checks** shortly after it opens and every four hours while it runs.
- **Restart & update reopens the app reliably.** The installer waits for every Seed Hosting process to exit, relaunches
  the new version as a visible window and retries if it closes early; the new version comes to the front and confirms
  "Updated to Seed Hosting v…". Updating is refused while any server is still running.
- Note: updating *from* 0.7.0 still uses 0.7.0's installer, so you may need to open Seed Hosting yourself once after
  that update. Updates after 0.7.1 restart on their own.

### Public addresses (playit.gg)

- Imported servers get a public address automatically, like new ones.
- An existing address is always shown with a copy button and an honest status line, instead of being hidden while DNS
  catches up. Verification now checks the tunnel directly and asks playit's own DNS servers.
- Deleting a server deletes its playit tunnel, and leftover tunnels from deleted servers are cleaned up at startup.

### Multi-host

- A large world no longer makes taking over hosting time out: the world is accepted first, then installed from the
  verified local copy. If installing is interrupted, nothing is lost: start the world again (or reopen the app) and it
  finishes from the local copy.
- Each takeover no longer leaves a stale full copy of the world behind; old copies are cleaned up automatically.
- The owner can take the world back from a host PC that vanished mid-session (after ten minutes without contact).
- A direct hand-off offer can be withdrawn; a hand-off that could not be published is shown as a next step with a
  **Retry hand-off** button instead of a failed stop; the incoming offer shows a countdown.
- The game gateway targets the running world's own port; group worlds are never auto-started or auto-restarted
  unattended; Tailscale addresses are preferred over other 100.x addresses; invitation expiry follows the group's
  always-on PC clock.
- Clearer group status (HOSTING / NOT HOSTING) that refreshes on its own while visible.

## 0.7.0-alpha

Unsigned portable Windows alpha. A large quality-of-life release: more server types, modpacks, crash recovery, player
admin, safer backups and guided upgrades. Update every hosting PC in a group together before using Multi-host Start.

- **Six server types.** Create Vanilla, Fabric, Paper, Purpur, NeoForge or Forge servers. Paper and Purpur install
  Modrinth *plugins* into `plugins/`; the others install mods. Server jars and installers are checksum-verified
  (Paper Fill v3 SHA-256, Purpur MD5, NeoForge SHA-256, Forge SHA-1).
- **Modpacks.** Search and install Modrinth modpacks from the Setup guide, or import a local `.mrpack` (the file path
  never leaves the main process). A Fabric/NeoForge/Forge server's mods can be exported as a `.mrpack` that friends open
  in Modrinth App or Prism Launcher.
- **Start with Windows**, **start minimized to the tray**, and **auto-start one chosen server** when the app opens
  (solo worlds only; group worlds are never started unattended).
- **Crash recovery.** Crashes are explained in plain English from `crash-reports/` or the console (out of memory,
  wrong Java, mod problem, port in use, world damage, frozen server) with a suggestion and a crash-report viewer.
  **Auto-restart is on by default**: up to 3 tries in 10 minutes with 5/15/30 s backoff, then it pauses. It never
  restarts after a port conflict, wrong Java version or world damage, never for group worlds, and a restore or upgrade
  cancels a pending restart. A graceful Stop is never treated as a crash.
- **Schedules** gain *Restart* with in-game countdown warnings and daily clock times (for example 04:00 every day).
- **Players.** Ban/unban, per-player game mode, whitelist on/off, and the whitelist, operator and ban lists. Granting
  or removing OP uses its own privileged channel and an explicit in-app confirmation; routine player actions can never
  grant OP.
- **Backups are capped at 3 per server** (keep 1, 2 or 3; default 1). Pin up to 2 backups to keep them; pins count
  toward the cap and stay listed and restorable after cleanup. Optional off-PC mirror: each new backup is also copied as
  a ZIP to a USB drive or cloud-synced folder.
- **Live tick health.** Overview shows TPS/MSPT parsed from Vanilla `/tick query`, Paper/Purpur `/tps` and `/mspt`,
  Spark/Carpet output and "Can't keep up" warnings.
- **Guided upgrades.** Change Minecraft version or server type from Settings: SeedHost takes and pins a safety backup,
  checks every Modrinth mod/plugin for a compatible build, and keeps `eula.txt`, `server.properties` and memory.
- **Faster and steadier on Windows.** One warm helper process answers system checks instead of a new PowerShell per
  call, Java 25's AOT cache is used for faster boots when available, and oversized `latest.log` files are trimmed
  before launch. Fixed a race where overlapping Stop requests could fail on Windows.
- Fixed while testing: the backup "keep" setting could not be saved (wrong field name), pinned backups could vanish
  from the list, and pinning used to keep every older backup forever.

- Automatic public Minecraft addresses when creating a server: sign in to playit.gg once inside Seed Hosting (in a
  sandboxed in-app window that closes itself on approval — no browser tab or separate playit app needed), and every
  new world created on this PC gets its own public playit address automatically, with Minecraft's `online-mode` kept
  on. The Setup guide adds a **Public address** step right after creating a world, with one-click Copy. Regional
  `*.gl.joinmc.link` addresses are now accepted alongside `*.tun.ply.gg` and `*.joinmc.link`.
- Installed mods are now a library of cards: Modrinth icon, name, summary, version and download count, with a
  "View on Modrinth" link and Remove. Jars added by hand are identified by their SHA-512 hash. When a newer
  compatible version exists, an **Update** button swaps it in (verified download; the old jar is put back if
  anything fails). Works offline with local facts only.
- Start and Stop are one button that morphs through Starting… / Stopping… with a spinner; while Minecraft
  boots it offers "Cancel start" on hover. Respects reduced-motion.
- The notifications bell is centred in its button.
- Redesigned desktop layout with two navigation levels. The sidebar holds Home, Friends and Settings plus a live list of
  every server: one click opens a world, and status dots show what is running. Each server gets a header with its name,
  status and Start/Stop, and its sections become tabs: Overview, Console, Players, Mods, Backups, Multi-host, Tunnels,
  Scheduler, Settings and Files. Home leads with a "now running" strip. Overview opens with players, join address, port
  and mod count. Friends uses two columns (people / things waiting for you) with avatars. Multi-host shows only "Create
  group" until a group exists. The sidebar footer is a compact profile chip, notifications bell and quit button. Copy is
  shortened throughout.
- Friends: if two people send each other requests, sending back now accepts the pending one immediately and atomically.
- Multi-host: invitations prefer this PC's Tailscale address and carry the LAN address as a second route (version-2
  invitation codes). Accepting tries both, authenticated by the same relay pin, and saves the route that worked.
  **Group settings** (formerly "Configure hosting connection") offers labeled one-click Tailscale and same-network
  addresses.
- Multi-host: new groups are owner-invite-only. Owners can switch on **Members can invite people** in Group settings;
  switching it off revokes members' open invitations. Existing groups keep their saved setting.
- Account polling backs off (up to 5 minutes) while the directory is unreachable and stops re-reading friend lists
  offline. It resumes immediately on window focus or when the network returns.
- The bundled account directory moved to a new host, reachable from the internet through
  Tailscale Funnel. The old pre-reflash host was unreachable, so Friends could not connect. The directory accepts a
  PROXY v1 header only from configured local forwarders (`--proxy-protocol-from`), so per-IP rate limits apply to the
  real client and not to the tunnel.
- Friends & Multi-host audit fixes:
  - Hosting invitations are friends-only. The account directory now refuses `lookup` and `send` to anyone who is not an
    accepted friend, so a stranger can no longer learn a user's device fingerprints or deliver a relay address that the
    recipient might accept. Removing a friend also revokes any pending hosting invitation or friend request between the two.
  - A directory whose clock runs ahead of this PC (a few seconds is enough) no longer makes the whole friends list
    unreadable ("Invalid friendship list") or fails the readback of a just-accepted friend.
  - Sign out works when the account directory cannot be reached; the saved session is removed from this PC and the app says
    the directory could not be told.
  - Windows virtual adapters (WSL/Hyper-V `vEthernet`, VirtualBox, VMware, loopback pseudo-interfaces) are never advertised as
    a LAN route for hosting-group invitations or the always-on address.
  - Deleting a world that is bound to a hosting group keeps the group as a pending group instead of orphaning it, so it can
    still be started, left or disbanded from Multi-host. It is never auto-attached to another world.
  - Sending a friend request to someone who already sent you one now says so instead of "already waiting".

- A Minecraft server whose Java process does not exit after `stop` no longer leaves the app with Stop permanently
  disabled and no way forward. A failed graceful Stop now records that specific attempt, keeps the world and last
  verified backup untouched, marks ownership `uncertain` and offers an explicit, confirmed **Force stop** for that same
  world and attempt only. Force stop releases no group custody and never creates a snapshot from an unverified save.
- A shutdown that logs `Exception stopping the server` but still exits with status zero is no longer published as a
  clean save. Every mod that fails during world unload (for example SeedRenderer with Distant Horizons) could exit zero
  with the JVM's world-unload threads gone, so the previous check trusted the exit code alone.

## 0.6.9-alpha

Unsigned portable Windows alpha. Update the group relay and every participating hosting PC together before using
Multi-host Start: an older relay does not enforce the durable checkout fence, and an older host does not read the
replay-safe retention rules. Keep independent world backups. Publishing this release does not install anything, migrate
a live world, or repair the historical pending checkout described below.

- The relay's retention now always keeps the revision its custody ledger currently holds, and an accepted retry of an
  older park is an acknowledgment only. Before this change a replayed retry could prune the authoritative revision, so
  the group still looked checked out but the next claim failed because the world's manifest was gone. Retention and
  acceptance now run under the same cross-process lock.
- The Minecraft port a world actually binds is read with the same Java-properties rules as launch preflight (repeat keys
  where the last wins, `:`/whitespace separators, escaped keys). Public-tunnel reservations and Start admission were
  previously given the first simple text match, so a guard could protect a port the server never bound.
- A library or group list is refused before it would exceed the size the saved-state format accepts. Importing,
  creating, claiming and joining at the limit now fail with an actionable message instead of persisting a profile the
  app refuses to reopen on the next launch.
- ZIP exports continue after a short file write and fail if a write makes no progress, so a client pack can no longer be
  reported as complete while truncated. `writeZip` still publishes only through a flushed temporary file.
- A failed Java runtime download cancels its remaining workers and waits for all of them before deleting staging, so no
  worker can recreate the download folder and keep writing after setup reported failure.
- The desktop runtime moves to Electron 44.10.1, which carries the certificate mitigation and embeds Undici 7.30.1;
  build tooling pins patched `glob`/`minimatch`/`undici` through package overrides. `npm audit` is clean for this tree.
- A recipient that runs out of space before accepting ownership no longer leaves the hosting group permanently reserved
  to that PC. The relay durably fences and releases proven pre-acceptance failures.
- Installation-volume checks include the materialized working copy. Installation failures before authority return a
  definitive decline while retaining the actionable disk error and the member's previous world.
- Group-owner Start and member removal recover abandoned pre-complete checkout after restart; stale transfer streams
  cannot subsequently authorize ownership.
- Lost acknowledgments, legacy records without completion evidence, and other completed streams that might still accept
  remain fenced. This is not a force-unlock or an automatic repair of historical pending checkouts.
- Update the group relay and participating hosting PCs together, with old relay writers stopped.

Known limits: a legacy pending checkout created before this release (for example the historical `jyzputin` record) is
still not auto-cleared — unknown acceptance is not permission to host. Replayed parks are accepted, but the relay now
prunes while holding its mutation lock, so retention on a very large store delays concurrent parks and claims.

## 0.6.8-alpha

Unsigned portable Windows alpha. Update all participating hosting PCs and the group relay before testing. Keep independent world backups; no automatic installation or live-world migration is performed by publishing this release.

- Installed server and client mods appear first and can be filtered without searching the online catalogue. Discovery, compatibility checks and guarded mod operations remain available.
- Quick setup's X and Escape cancel an uncreated server instead of forcing creation. Selecting a setup stage explicitly saves draft progress; an in-flight creation remains guarded.
- Only the hosting-group owner can disband the group. Members can leave with a pinned-relay acknowledgment and durable local readback; failed or uncertain removal is not reported as success.
- The group owner's canonical server name is published through the pinned relay and used when members download the server. Name publication follows local safety checks and confirmed relay reachability.
- Local operator revocation of the appointed owner clears owner-authored metadata in the same durable update, allowing a clean relay restart and explicit replacement-owner appointment without restoring the revoked owner.
- Save backup and successful Stop retain the newest completed ordinary backup automatically. Older ordinary revisions and unused objects are pruned only after the replacement is verified durable. Other worlds, custody references, recovery evidence and conflict branches remain protected; unresolved state defers cleanup, so more than one revision may remain.
- The Multi-host Take over button and generic hosting-authority warning are removed. Group guidance points to ordinary Start server; exclusive ownership, pending-Start and uncertainty fences remain enforced.
- The optional always-on player gateway remains the way to share one persistent group address. Automatic per-server Playit setup still requires the provider's first-time account approval; no account-free provider workflow or portable tunnel credential is added.

Known limits: scheduled backup-only jobs, profile-update backups and old materialized server folders are not covered by automatic revision retention. Ordinary replaced revisions no longer appear as restore choices; protected retained history remains available. Public-provider allocation, different-network handover and authenticated Minecraft gameplay are not certified by the automated process/socket tests.

## 0.6.6-alpha

Unsigned portable Windows alpha. Update both hosting PCs and retain independent world backups.

- Initial group publication now allows up to two minutes for the owner's stopped-world snapshot and park instead of expiring after five seconds. Ordinary control-request deadlines stay unchanged; timeout still does not authorize takeover or launch on uncertain custody.
- Playit status polling no longer reports a missing tunnel while its first creation is still in progress. Saved-route validation resumes only after the tunnel binding is persisted; genuinely missing or changed routes still refuse.
- Real isolated pinned-TLS regressions reproduce both failures and cover delayed publication, bounded expiry without a late launch, concurrent setup polling and changed-route rejection. This is not different-network Minecraft gameplay certification.

## 0.6.5-alpha

Unsigned portable Windows alpha for one-click group hosting. Both hosts should update; keep independent world backups before testing.

- Group **Start server** synchronizes the latest safely saved world, mods, configuration and deletions, then acquires exclusive authority and launches locally. Pending membership creates a new managed server without replacing an unrelated world.
- Active hosts block competing Starts. Concurrent Starts admit one winner. Durable starting reservations fence revocation and handoff races; unreachable or uncertain custody never means idle.
- Group Stop must save and publish before another host can start, even with the legacy park-on-stop option off. Failed publication remains fenced and retryable.
- Explicit group binding consumes only its matching pending membership; Windows setup-progress saves retry transient reader-held atomic replacement failures without deleting the old file.
- Automatic group launch supports validated unambiguous Vanilla/Fabric JAR layouts and approved local Java. Script/argument-file/ambiguous modloader layouts refuse; advanced launch is not a group bypass.
- Crash/restart or lost Start acknowledgment may conservatively strand a pending admission. No automatic expiry, takeover or unsafe recovery was added.
- Real Electron and synthetic Java process/file checks cover latest bytes, deletions, A→B→A rotation, active-host refusal and single-spawn competition. These are not Minecraft gameplay, arbitrary modpack or different-network certification.

## 0.6.4-alpha

Unsigned portable Windows alpha. Includes the previously local 0.6.3-alpha ownership/revocation fixes below; keep independent world backups.

- World-scoped setup-guide progress completes friend actions in place and rejects stale workflow results; the optional always-on role is no longer a guide prerequisite.
- Mods discovery, compatibility options and installed server/client lists are visible together.
- Native download-folder selection supports quiet cancellation, retains the verified source and adopts a separate managed copy. Captured directory identity remains checked through adoption awaits; exclusive configuration creation refuses aliased existing files.
- Routine actions explain consequences inline instead of warning popups. Incoming handoffs require request-scoped inline accept/decline with expiry to refusal; busy-operation and safe-stop quit guards remain. Server deletion retains a Cancel-default confirmation.
- Accessible server cards open by click/Enter/Space, excluding nested copy/delete actions. Unchanged hosting-group cards retain their DOM, focus and opacity through polling.
- Friends labels show each group's associated world or explicit pending/serverless membership. Ordinary friendship grants no world access.
- Server files opens the validated managed OS folder through ID-only privileged IPC.
- Dashboard status shares concurrent probes and bounds sample freshness by world/process/port; unavailable players remain unknown. This reduces duplicate polling, not a measured Minecraft TPS or internet-latency improvement.
- New worlds initiate their own Playit setup using the exact created-world ID and distinct reserved ports. Provider approval, pending allocation and failure remain explicit; local/direct hosting works without a helper or public address.

## 0.6.3-alpha

Local unsigned alpha for this PC, installed beside 0.6.2-alpha. Not published to GitHub.

- Hosting invitations: resending for the same friend and hosting group atomically replaces the pending request (fresh id and endpoint) instead of refusing "An invitation is already waiting"; other groups coexist; exact retries stay idempotent.
- Revocation: removal is serialized on the relay queue and the cross-process lock; a handoff still pending to that device is refused; revoking a settled holder still cuts access (pinned by the gateway suites).
- Park/claim decisions commit under the same cross-process lock as revocation; the first world lineage is established by the configured group owner (ownerless legacy groups keep the previous behavior).
- A damaged ownership record no longer blocks startup or the library: the recovery journal is kept, ownership stays fenced, healthy worlds remain selectable.
- Concurrent group creation reserves the primary helper atomically.
- Tests: the concurrent-junction-replacement regression tolerates the transient Windows EBADF realpath race (reproduced 1/10 on the unmodified baseline); new falsification-tested regressions for the fixes above.

## 0.6.1-alpha

Unsigned portable Windows alpha. Preserve independent world backups.

- Setup-guide progress is isolated per server, with a separate new-server draft and guarded legacy migration.
- Slow foreground actions show accessible loading feedback; background polling stays quiet.
- Cancelling Create, Import, or Java-profile confirmation is quiet rather than reporting a false failure.
- Windows snapshot safety walks retry transient delete-pending children within a bounded budget while persistent denial and unsafe links still fail closed.
- Performance memory displays GiB correctly; friend lists refresh correctly with isolated account fixtures.

Verification of the preceding feature commit: canonical build/test gate 869 passed, 0 failed, 1 skipped; packaged usability check passed. Release-version gate and published-asset validation are recorded with the release notes.

## 0.5.0-alpha — 2026-10-05

**Unsigned portable alpha. Keep your own world backups.** Windows packaging is verified; this release is not Windows runtime or remote-friend gameplay certification.

### Added
- **Accounts and username invitations.** First-use signup, private invitation inboxes, recipient/device-bound invitations and explicit owner-only member removal. Sessions are OS-encrypted on the client and bound to the pinned directory identity. The directory stores account and invitation metadata only, never world files.
- **Cross-network hosting groups.** Both directory and group transport support publicly reachable pinned TLS, including DNS SNI through raw TCP ingress. Configured friends can join without installing Tailscale; the administrator’s always-on PC and connection must remain available. Existing Playit player routing is independent.
- **One-click public address.** A **Let friends join from anywhere** card sits on **My server** with one button, **Get my address**, on any PC. On a gaming PC paired with an always-on PC, the always-on PC makes the address (no browser step when it already has a playit agent, e.g. `seedhost-relay serve --playit-secret <file> --playit-external yes`) and this PC's link to it is switched on too. On the always-on PC itself — or on a PC with no always-on PC yet, which becomes one — Seed Hosting downloads playit.gg's official agent (pinned v1.0.10, SHA-256 checked, no admin rights), opens playit's approval page as the only manual step (a free playit account is required; playit no longer offers guest accounts), runs the agent hidden with crash restarts, and makes or reuses one Minecraft tunnel. The card shows numbered progress, then the address with **Copy**, and says *open to friends* only after a real Minecraft ping through it. The bring-your-own-agent panel is now **Advanced: use your own playit.gg agent**.
- **One-click always-on PC.** The setup guide's Always-on PC step is now two buttons. **This PC stays on** runs the relay and the shared player address inside Seed Hosting itself — no Node.js, terminal or commands — restarts it with the app, and shows a 12-character pairing code. **I play on this PC** takes that code, finds the always-on PC on the network, joins it with the code-derived single-use invitation (certificate pinned via a code-keyed MAC, not first-responder trust), turns on park-on-stop and the player address. The old terminal instructions moved to [the relay guide](docs/relay.md) for headless boxes; port and connection checks sit under **Advanced**.
- **Pick mods while creating a Fabric world.** The create form shows a Modrinth browser filtered to Fabric and the chosen Minecraft version, most popular first, with search. Picked mods install right after the world is created, each with its required dependencies (e.g. Fabric API), all checksum-verified; one mod that can't be installed is reported by name and doesn't stop the others. Changing the version clears picks, since mods are version-specific.
- **Automatic Java.** Creating a world no longer asks about Java. Seed Hosting reuses a runtime it installed before, else a compatible Java already on the PC, else downloads Mojang's official runtime for that Minecraft release (the one the Minecraft launcher uses) into its own profile folder. The runtime manifest is SHA-1-pinned by Mojang's runtime list, every file is size- and SHA-1-checked, entries that would escape the folder are refused, and the install is atomic — a failed or tampered download leaves nothing behind. Nothing is installed system-wide. The **Memory** step keeps Java selection in a collapsed **Advanced: change Java** section for imported servers or deliberate changes; creating a world never asks for a runtime. The memory shown after creation matches the saved choice.
- **New logo.** A clean sprout mark — two leaves on a stem rising from a seed — on a graphite tile, painted in your accent colour. The splash builds it in sequence (seed lands, stem draws, leaves unfold, glow breathes) and small marks nudge on hover; reduced-motion settings are respected. App, tray, launcher and Windows icons are regenerated from the same geometry.

### Changed
- **No EULA checkbox.** The create form states “By creating a world you agree to the Minecraft EULA” with a link beside **Create my world**, and the native confirmation repeats it with the EULA address; the backend still refuses creation without that consent.
- The join panel note now points at the public-address option as well as the always-on PC and VPN choices.
- **Several servers on one PC.** **My server → Your servers** lists every server this PC holds, marks the one in use, and switches between them with **Use this server**. Creating or importing another server now adds it instead of being refused; each keeps its own world, launch settings, backups and ownership record. Only the server in use can run, and switching is refused while one is running.
- **Delete a server.** **Delete…** removes one server after a native confirmation: its managed copy, the backups it alone kept and its ownership record. A server whose ownership is not safely held here (uncertain, fenced, or hosted elsewhere) refuses to be deleted, because that record is what blocks double-hosting. The folder you originally imported, other servers, your group and your playit tunnel are never touched.
- `npm run check:library` — visible Electron check: import adds a second server, the list marks the one in use, switching moves it, cancelling the native confirmation keeps everything, and approving deletes that server and falls back to the one that is left.
- **Advanced bring-your-own-agent support.** The optional advanced panel connects to an already approved playit agent on the always-on PC and creates or reuses one Minecraft Java tunnel. Automatic agent installation and management belong to the normal one-click workflow described above. Neither workflow changes router, firewall or startup settings. The credential is imported only through the native file picker and stored OS-encrypted (`safeStorage`), never in snapshots, logs or on screen. **Create public address** reuses a matching tunnel instead of creating duplicates, and refuses to act unless the always-on player gateway is configured and its player port differs from its control port. **Check address** reports *reachable* only after verifying the tunnel belongs to this agent, is enabled, targets exactly the configured gateway, and answers a real Minecraft Server List Ping through the public address; a reserved-but-unreachable address says so, and the copy button stays disabled until a check succeeds. See [public address](docs/playit.md).
- `npm run check:playit` — visible Electron check for the panel: opt-in default state, native file-picker cancel, safe failure message, and persistence across reload.

### Fixed
- **Graceful relay readiness.** The CLI installs shutdown handlers before announcing its listening ports, avoiding abrupt termination during public-address initialization.
- **Wayland minimize.** Tiling compositors that ignore native minimize can hide Seed Hosting to its recoverable tray instead. Desktop checks resize an isolated floating window and use the real Linux Secret Service.
- **Group verification errors.** Contradictory membership data no longer masquerades as a network/VPN failure; unverified holder claims remain hidden.
- **Deleting a server no longer risks other servers' backups.** Backup objects live in one content-addressed store shared by every server on the PC, so deletion now removes only the deleted server's own execution folder and ownership record, then prunes the revisions nothing references. The same share also fixed **Free up space**, which previously would have removed another server's execution folder and its revisions.
- **The join panel no longer implies a VPN address works for everyone.** The always-on PC address is now labelled *Through your always-on PC (may require VPN)*, so it is not mistaken for a public address.


## 0.4.0-alpha

**Alpha. Keep your own world backups.** Everything is renamed to **seedhost**: the repository, package, Windows executable (`SeedHost.exe`), relay binary, IPC channel, profile folder (`%APPDATA%/SeedHost`) and invitation code prefix (`SEEDHOST-…`).

### Added
- **Guided friend invitations.** Friends offers two clear paths — **Invite a friend** and **I have an invitation**. **Check invitation** reviews the group, address, expiry and full relay fingerprint from the code itself, locally: it never contacts the relay, consumes the invitation or proves connectivity. **Review & join group** shows a native confirmation built from the independently decoded code, re-checks it after consent, and verifies the saved relay and endpoint before reporting success. Nothing is downloaded or started.
- **Clear recovery.** Cancelling keeps your entries for a retry; a used code asks for a fresh invitation; damaged or expired codes explain the next step; a different configured group is never silently replaced, and joining requires a stopped server. Codes that only work on the same PC say so and explain how to get one for another PC.

### Changed
- **Renamed to `seedhost`** (see above). Invitation codes created before the rename are not accepted; ask for a fresh invitation. A leftover profile from an earlier alpha under the old folder name is not read or moved automatically.
- **Honest membership wording.** "Members confirmed" is a successful read of the relay's membership, not who is online; failed refreshes show *Unreachable · retry* and clear stale members.

## 0.3.0-alpha

**Still an alpha. Keep your own world backups.** The app is now presented as **Seed Hosting**; your existing profile, worlds and identity are kept.

### Fixed
- **Creating a Fabric server on Minecraft 26.x failed** with "Fabric profile is missing its loader or intermediary". Releases from 26.1 on are unobfuscated, so Fabric's official server profile has no intermediary mappings (its loader metadata declares the placeholder `intermediary:0.0.0`). Setup now requires exactly the mappings Fabric declares: a matching intermediary on older releases, none on unobfuscated ones. Anything else still fails closed.
- Error messages read as plain sentences ("Couldn’t create the server: …") instead of internal method names and Electron IPC wrapper text.

### Changed
- **Seed Hosting.** The app's display name, logo and marquee are now Seed Hosting, with a cream seed sprouting two green leaves on a forest-green tile as the mark. Internal names were left unchanged at the time so existing worlds, identity and settings stayed where they are; everything was later renamed to `seedhost`.
- **Forest-night dark theme** with **Sprout** green as the standard accent (Lagoon and the others remain). Decorations use a sunflower seed-spiral pattern instead of a grid.
- **Creating a world is more interactive:** a live "Your new world" preview follows every choice and lists what's still needed, a dice button suggests world names, and picks animate.
- **New look.** A clean, crisp theme with a new deep-ink standard dark mode (no glows, haze or blur), soft tonal surfaces (or skeuomorphic "Tactile" ones, with crisp bevels and a CRT-style console), a new logo and app icon, and an animated splash screen.
- **Redesigned first-run setup guide.** A roomy two-column layout: a brand rail with the five steps, big picture cards for create / import / join, and a create form in clear numbered sections. Game type is picked with large tiles and memory with GB chips instead of dropdowns.
- **Separate pages.** My server, Console, Friends and Settings are now their own sidebar tabs instead of a right-hand inspector. Settings is split into Appearance, Network and App categories. A status marquee on My server shows the server, hosting, friends and backup state at a glance.
- **Frameless window, no title strip.** The sidebar runs to the top edge and the window buttons sit on the page itself: minimize, a fullscreen ⇄ borderless toggle (F11; Esc leaves fullscreen) and ✕. **Quit safely** now lives in the sidebar, because the native menu bar is gone with the frame.

### Added
- **Windows icon** (`apps/desktop/icon.ico`, 16–256 px), generated from the same mark, for shortcuts and packaging.
- **Appearance settings**, remembered on this PC: dark / light / system theme, five accent colours, Soft or Tactile surfaces, comfortable or compact density, reduced motion, and whether ✕ hides to the tray (default) or quits safely.

## 0.2.1-alpha

**Still an alpha. Keep your own world backups.**

### Added
- **Setup guide for new users.** First launch asks one plain question: create a new world, use a server you already have, or join a friend’s world. Progress saves automatically; reopen it any time from the sidebar. Friends and always-on PC steps are optional and skippable.
- **Create a server in-app.** Vanilla or Fabric, downloaded from official sources and checked before use. The latest Minecraft version and newest installed Java are picked for you; memory is a simple GB menu. Explicit Minecraft EULA consent; nothing starts until you press Start.
- **How to join** panel: shows `localhost`, this PC’s home-network address and port (from `server.properties`), and any always-on PC address.
- **Getting-started checklist** on an empty My server page, plus the big **create a server** button.
- **Backups** list with restore. Restoring keeps your current world and backs it up first; ownership is never rewound.
- **Mod browser** (Modrinth search, compatible versions, required dependencies) with repair/check for interrupted installs.
- **Friends groups** with single-use invitation codes on your always-on PC.
- **Player address through the always-on PC** (opt-in TCP gateway): players use one address; only the confirmed current host receives traffic.
- Simple Java & memory settings that preserve modpack argument files.

### Changed
- Plain-language UI: My server, Start/Stop server, Save backup, Free up space, Hand off to always-on PC, Take over hosting. File paths, IDs and fingerprints are folded under Technical details or Advanced.
- Mods, launch settings and console stay hidden until a server exists.

### Validation notes
- 383 automated tests pass (0 failed, 0 skipped); all 8 visible Electron desktop checks pass, including official Vanilla 1.21.1 creation through the new wizard.
- Earlier in this cycle, real Vanilla and Fabric 1.21.1 servers started, answered Minecraft status requests, saved, and moved between two profiles on one PC through the always-on PC path.
- **Not tested:** real player login/gameplay, two physical PCs over the internet, arbitrary modpacks, power loss. The Windows build is unsigned.
