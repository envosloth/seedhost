# Relay: an always-on PC that stores the server between hosts

Direct handoff needs both PCs online at the same moment. A relay removes that requirement: the PC that last hosted
**parks** the server on the relay, and any trusted PC can later **claim** it, even while the first PC is switched off.

The relay is a small headless Node program (`seedhost-relay`). It never runs Minecraft, never unpacks the world, and
needs no Java. A mini PC, NAS, Raspberry Pi-class box or an always-on desktop all work; storage is roughly one copy of
the server plus changed files from the last ten parks.

## How it works

Parking and claiming are ordinary SeedHost handoffs, so every existing guarantee carries over: pinned mutual TLS,
SHA256-verified head-only transfers, and exactly one owner at a time.

| Step | Ownership |
| --- | --- |
| A parks | A is fenced, the relay owns the server (generation *n*) |
| B claims | The relay is fenced, B owns it (*n*+1). While B has it, nobody else can claim it |
| B parks | The relay owns it again (*n*+2) |
| A comes back and claims | A owns it (*n*+3), skipping the generations it missed while off |

What keeps this safe:

- **Lineage.** Each import gets a random lineage id, carried by every offer. A device that gave the server away
  accepts it back only from the *same lineage* with a *higher generation*, from any trusted device. A different server,
  however high its generation, is refused. A replayed old offer is refused.
- **Checked out means checked out.** While a PC holds the server, the relay refuses other claims and names the holder.
  To move the server, that PC parks it (or hands it off directly).
- **Lost acknowledgments.** If a claim's reply is lost, the claim stays pending for *that PC only*, and claiming again
  finishes it without a second copy or a second owner. If that PC parks again instead, the relay treats the new park as
  proof that the claim landed.
- **An unreachable relay changes nothing.** Before fencing, SeedHost checks that the relay answers. If it doesn't,
  the server simply stays on this PC.
- **A newer copy wins.** The relay declines a park that isn't newer than what it has seen, so a stale PC gets its
  ownership restored with an explanation instead of overwriting newer work.

The relay keeps the last ten parked revisions (`--keep`) and never prunes the one it holds.

## Setup — one click (recommended)

No Node.js, terminal or commands. Install Seed Hosting on the always-on PC too, then:

1. **On the always-on PC:** Setup guide → **Always-on PC** → **This PC stays on**. Approve the confirmation. Seed
   Hosting starts the relay and the shared player address inside the app and shows a pairing code such as
   `7KQ4-M2XD-9PRT`. It restarts automatically whenever the app opens; keep the PC on with the app in the tray.
2. **On each gaming PC:** Setup guide → **Always-on PC** → **I play on this PC**, type the code, **Connect**.

The gaming PC finds the always-on PC on the local network (UDP broadcast on port 47625), joins it, enables
park-on-stop and turns on the shared player address. Players join the always-on PC's address shown on its screen.

How the code stays safe: both PCs stretch the code with scrypt into a lookup id, a single-use invitation token and a
MAC key. The always-on PC answers a lookup only with a MAC over its certificate fingerprint, so the gaming PC pins a
certificate proven by the code — not whoever answered first. Codes expire after 30 minutes, work once, and a wrong code
connects to nothing. Seed Hosting still never changes routers or firewalls: if Windows asks to allow Seed Hosting on
private networks, allow it. For PCs on different networks, put both on Tailscale; the always-on PC also shows its
Tailscale address.

## Setup — manual (headless relay)

For a NAS or a box without a desktop:

On the always-on PC (needs Node 22.5+ with `node:sqlite`; development used Node 26):

```sh
git clone https://github.com/envosloth/seedhost && cd seedhost
npm ci --ignore-scripts && npm run build
node dist/src/relay/cli.js init --root ~/seedhost-relay
# prints FINGERPRINT=<64 hex>
```

On each host PC, copy **Your device fingerprint** from the Peers panel, then on the relay:

```sh
node dist/src/relay/cli.js trust --root ~/seedhost-relay --name "Desktop" --fingerprint <host fingerprint>
```

Start it. It binds `127.0.0.1` unless you choose an address, so reaching it from other PCs is an explicit decision:

```sh
node dist/src/relay/cli.js serve --root ~/seedhost-relay --host 0.0.0.0 --port 47625
```

SeedHost does not open firewall ports or change routers. Allow TCP 47625 yourself on the relay's firewall, or bind the
relay's Tailscale address and skip the LAN entirely. Run `serve` under systemd, a Windows service wrapper or similar
to keep it up; `SIGTERM` is a clean shutdown.

In SeedHost on each host PC: **Peers → Trust a peer** with the relay's fingerprint and `host:47625`, then
**Settings → Relay**, pick it. Stopping a group world always saves it and hands it to the relay — that is what lets
friends take turns, and it happens even when the relay is the only PC that stays on.

`node dist/src/relay/cli.js status --root ~/seedhost-relay` shows what the relay holds and whom it trusts.

## One public address for the group

A group's world has **one** playit.gg address, not one per PC. The group owner approves a dedicated agent
for the group once (**Set up the group's address** on the world's server page), and the relay stores that
agent's binding — tunnel id, address, Minecraft port — plus the key in encrypted form.

From then on:

- Whoever holds the hosting lease starts the group's playit agent on their own PC, so players connect
  directly to the PC that is hosting. The owner's PC does not relay their traffic.
- The relay gives the agent key to **only** the device named by the current custody record. Every other
  member, and any PC that merely belongs to the group, is refused. That single rule is what makes "two
  PCs never run the shared agent" hold even while custody is moving.
- Stopping the world (or a crash, or any handoff) stops the group's agent and deletes the key on that PC
  before the world can move, so a handoff never leaves two agents running.
- A hosting PC that cannot confirm its lease with the relay for two minutes (it re-confirms about every
  15 seconds; both are options of `SeedHostApplication`, `groupLeaseGraceMs` and `groupLeaseCheckMs`, and
  the grace is capped at half of `STUCK_HOST_TIMEOUT_MS`) stops the group's agent and deletes the key.
  Every confirmation is contact the relay records, and stuck-host recovery needs ten minutes without
  contact, so a cut-off PC's agent is gone before the owner may hand the world to anyone else. A relay
  that names another holder, or refuses the PC, stops the agent at once; the agent restarts on its own
  only after a fresh confirmation that the PC still holds the world.
- If the hosting PC's copy listens on a different Minecraft port, it re-points the group's one tunnel to
  that port through playit's API; the address stays the same.
- Every member's server page shows the same address, whether or not that PC is the one hosting, and no
  member needs a playit.gg account. The same answer carries the group's server name, so an owner's rename
  reaches every member.
- Leaving, being removed, or disbanding deletes that PC's copy of the key; removing or re-appointing the
  owner, or disbanding, drops the group's address on the relay.
- The relay keeps the key encrypted with its PC's OS key store, so the group's address needs a group
  host PC running the desktop app. The headless `relay/cli.js` relay has no key store and refuses it.

The key never appears in a snapshot, a relay transfer, a world folder or a log; see
[public addresses](playit.md#one-address-for-a-whole-hosting-group).

## Every member can change the world

Group members manage the shared world exactly like its owner: add, remove and update mods and plugins, change the
mod target (game version and loader), the Minecraft properties, and the server version/type through the guided
upgrade. RAM and the Java path are this PC's own launch settings and never leave it.

Each change is a short checkout, so two members can never overwrite each other's work:

1. Seed Hosting asks the always-on PC who has the world. If another PC is hosting it, starting it, or has it
   checked out, the change is refused at once and nothing is touched: **"Sam is hosting right now — try again
   when they stop."** (or "Sam has the group's world right now — try again when they're done."). Edits are never
   queued behind a live host, because one holder at a time is what keeps the world safe.
2. Otherwise this PC checks out the group's **newest** revision, applies the change to that copy (never to an
   older local copy), and parks the result straight back. It is now the group's newest revision; whoever hosts next
   gets it.
3. If the change itself fails, the unchanged world is still parked back, so nobody is left waiting. If the park
   cannot finish, the change is kept on this PC and **Stop** shares it (`GROUP_PUBLISH_PENDING`), like an
   interrupted Stop.
4. An unreachable always-on PC refuses the change: an edit nobody else could see is not made.

Seeing the latest changes needs no checkout. While a member looks at a group world it doesn't hold, Seed Hosting
compares its copy with the group's newest revision and, when it is behind, downloads that revision as a plain copy
(the relay's `fetch` operation: replication only, custody never moves). The mod list, properties and client pack
export then show exactly what everyone else sees. Exporting the client pack does the same check first.

## Day to day

- **Done playing:** **Stop**. SeedHost saves the world and hands it to the always-on PC. If that hand-off cannot
  finish (relay offline, relay disk full), the server is still stopped and the world is saved on this PC: Seed Hosting
  reports the failure with the code `GROUP_PUBLISH_PENDING`, and pressing **Stop** again retries the hand-off.
- **Want to host:** **Take over hosting**. The world appears in a new folder; set the launch profile once per PC.
- **Check relay** shows whether the server is stored, pending, or checked out and by whom.
- **A friend's PC vanished** (killed mid-start, reinstalled, PC gone): the group owner can take the world back from
  the relay's last save once that PC has been silent for ten minutes and has no live host session. Anything that PC
  changed after its last hand-off is not kept. The relay's `status` and the app's Multi-host card both offer this.

A takeover acknowledges ownership as soon as the verified copy is downloaded, then copies the world into its own
folder. For a multi-GB world that copy can take minutes; if SeedHost is closed or the disk fills during it, the world
is still owned by this PC and pressing **Start** (or reopening SeedHost) finishes the install from the downloaded
copy — it is never downloaded again. The folder a claim replaced is removed once the new one is in place, keeping one
previous copy as a safety net.

## Who is hosting right now, and that PC's live stats

While a member hosts the group's world, every other member sees it: Home shows the world as **Hosted by <name>** with
a pulsing ring, and the server page shows a banner with who is hosting, since when, the join address and the host PC's
live stats (whole-PC CPU %, RAM used / total, the server process's memory, players online, server uptime).

- The stats travel host PC → group relay (or the always-on helper) → members over the same pinned TLS channel as
  everything else, including through the account directory's splice. The host PC already keeps one authenticated
  control session open to the relay while it hosts; the stats ride on it as one small `host-stats` frame (seven numbers,
  no names, paths, addresses or process lists). The relay accepts only that exact shape from the current holder.
- Nothing is sampled unless someone is looking. A member's server page asks the relay (`host-stats`) about every five
  seconds; the relay forwards at most one `stats-wanted` signal per two seconds to the host, and the host samples every
  five seconds for twenty seconds after the last signal, then stops. Home only reads the ordinary relay `status`.
- The relay reports the sample's age and how long the session has been hosting on its own clock, so PCs with different
  clocks still show correct "updated Xs ago" and "since" values. A sample older than fifteen seconds is shown as
  **Last updated Xs ago**; an unreachable relay or a host that never answers shows a plain "unavailable" message.
- A relay or host PC running an older Seed Hosting simply shows the stats as unavailable; hosting is unaffected.

## Limits

- The relay's private key is stored in `identity.json` with owner-only permissions (0600), because headless boxes
  have no desktop keychain. Protect the relay's disk. Host PCs still keep their keys in the OS keychain.
- An interrupted park (power cut, killed relay) can leave a partial copy in the relay's `store/.transfer-*`. The relay
  reclaims those when it starts, and `node dist/src/relay/cli.js clean --root ~/seedhost-relay` reports and removes any
  that remain. Stored worlds and backups are never touched.
- The desktop app's own peer listener is still loopback-only; the relay is the supported way to move a server between
  machines that aren't on at the same time.
- One relay stores one server lineage. Run a second relay root (with a different port) for another server.
- This is tested with real TLS on loopback, real processes and disposable fixture servers, **not** real Minecraft
  worlds, cross-household networks, or power loss on the relay.

## Friends on other networks: connections through the account directory

A group's control route is usually a Tailscale or LAN address, so a friend on a different home network cannot open a
connection to it directly. Every PC can already reach the SeedHost account directory (that is where invitations
arrive), so the directory also acts as a rendezvous:

- While Seed Hosting is open, each group helper on the host PC keeps one outbound control connection to the directory,
  authenticated with the group's own relay certificate (`relay-host`). Only the holder of that key can receive the
  group's connections.
- A friend's app first tries the advertised route directly. If it cannot connect, it asks the directory for the
  group's fingerprint (`relay-connect`). The directory tells the host PC, which opens a second outbound connection
  (`relay-accept`), and the directory splices the two byte streams.
- The group's ordinary pinned TLS handshake then runs end to end inside the splice. The directory forwards only
  ciphertext; it cannot read, alter or impersonate either side, and the host PC applies the same certificate pin and
  membership checks as for a direct connection. Refusals are never retried another way.
- A peer last reached through the directory is tried that way first for ten minutes, so later connections do not
  wait for the direct timeout again.
- If the host PC is not connected to the directory, the friend sees "The group's host PC is offline right now" instead
  of a silent timeout. An older directory without these operations degrades to direct routes only.

The directory caps concurrent splices per group, per client address and in total, and its listener accepts up to
1024 connections. Deploying the directory update is required for this route to work.

