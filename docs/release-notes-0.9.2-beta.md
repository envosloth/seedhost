# Seed Hosting 0.9.2-beta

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
