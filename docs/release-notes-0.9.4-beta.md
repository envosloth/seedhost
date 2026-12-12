# Seed Hosting 0.9.4-beta

Unsigned portable Windows and Linux x64 beta. Adds a real-time shared live console for hosting groups (with authenticated member commands), faster parallel playit.gg public address startup, an info-only **Keep this group online** view for non-owner members with stable outage hysteresis, collaborative group rename/photo edits, **Reset world** with seed choice and automatic pinned backup, debounced server properties autosave, one-step **Import**, a standout **Optimize server** button that hides once done, and flicker-free Group refreshes. Keep independent world backups.

### Shared live group console

- **Real-time shared console for hosting groups.** When anyone in a hosting group hosts a world, other members who open its **Console** tab now see the host's live output (recent backlog first, then streaming updates) with a **Hosted by** badge, plus the same Filter, Copy, local Clear, Follow output, and Jump to latest controls. When nobody is hosting, the console states so clearly.
- **Everyone in the group can type commands.** Authenticated group members can run console commands directly on the currently hosting PC across both local networks and the directory relay; commands are verified and rate-limited by both the group and the hosting PC, and appear in everyone's console attributed to who sent them (for example `@pugsy: /time set day`).
- **Quiet reconnect and mixed-version safety.** Dropped host sessions reconnect quietly in the background without stopping Minecraft, console history stays strictly bounded in memory, and older Seed Hosting versions degrade quietly without errors.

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

### Import, Optimize & group flicker fixes

- **One-step Import file window.** Clicking **Import** (Home, empty Home, setup guide, command palette, or `Ctrl+Shift+O`) now opens one standard file picker directly — choose a `.zip` or any file inside a server folder (even inside `mods/` or `world/`) and Seed Hosting finds the server root automatically with no folder-vs-zip chooser step. Dragging a `.zip` or server folder onto the app continues to work.
- **Standout Optimize button that hides once done.** **Optimize server** now stands out on **Overview** with a primary accent button and icon, and hides everywhere (both **Overview** and **Settings**) once the world is optimized — leaving a quiet **Optimized** status (hover for summary) with **Undo**. It automatically reappears if you undo or change the world's Minecraft version or loader.
- **No more Group section flicker or vertical jumping.** Background member/presence refreshes on **Sharing → Group** and **Friends** no longer hide **Disband hosting group**, **Leave group**, or **Group settings…** or flash placeholder *"Checking members…"* text while polls run, and presence dots update in place without rebuilding group cards.
