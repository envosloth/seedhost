# Seed Hosting 0.9.0-beta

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
