# Seed Hosting 0.9.1-beta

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
