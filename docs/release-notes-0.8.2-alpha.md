# Seed Hosting 0.8.2-alpha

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
