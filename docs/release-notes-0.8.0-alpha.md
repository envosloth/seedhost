# Seed Hosting 0.8.0-alpha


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
