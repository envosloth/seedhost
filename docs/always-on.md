# Keeping a hosting group online (the always-on PC)

This replaces the pairing-code "always-on PC" and the group's extra playit agent with one switch:
**Keep this group online**, turned on from the PC that stays on.

## Words used here

- **Group home**: the PC whose Seed Hosting runs the group's authority. The authority is the group's own TLS
  identity (the fingerprint every member pins), its member list, its ownership ledger and the world revisions
  stored between hosts. Today the home is the PC that created the group (the owner's PC). Members reach it directly
  (LAN/Tailscale) or through the account directory's encrypted rendezvous, which routes by the group fingerprint and
  not by address.
- **Always-on**: an optional setting on the group home: `off`, `address` ("Address + hand-offs") or `server`
  ("Address + server").

User-facing text never uses "relay", "lease", "fingerprint", "ledger", "home" or "park": it says "the PC that keeps
this group online", "stores the world", "hosting moves to …".

## States

| Setting | Where the world rests between hosts | Group address | Who runs Minecraft |
| --- | --- | --- | --- |
| Off (default for new groups) | the group home (unchanged from 0.8.2) | the hosting PC's own playit address; the older per-group shared address only if the owner set one up and playit allows it | whoever pressed Start |
| Address + hand-offs | the group home, which is the PC that stays on | one address on the home's own playit agent, forwarded to whoever hosts | whoever pressed Start; the home never runs Minecraft |
| Address + server | the group home | the same one address | a member who pressed Start; otherwise the home itself |

"Off" is exactly the 0.8.2 behaviour. Note for reviewers: in 0.8.2 a stopped group world already rests on the group
home (it is never left on the last host's PC), so "the world stays with the last host" was never how groups worked;
nothing about the off state changes in this build.

The setting is stored in the group's own `relay.json` as `alwaysOn: { mode, device, since }` where `device` is the
Seed Hosting device on the home PC. Members read it through the `status`/`friends` answers (`alwaysOn` field).

## Who may turn it on, and where

- The switch is on the PC that stays on, in the group's settings.
- **On the group home itself** (for example the owner's PC that created the group): the owner's device turns it on
  at once.
- **On another member's PC** (the user's case: the mini PC): that PC asks the group home to move to it. The owner's
  device approves the move; when the owner's own device asks, no approval is needed. Until approved the switch shows
  "Waiting for <owner> to allow this". The owner sees the request next to the group (Allow / Decline) and always sees
  which PC keeps the group online ("Kept online by <PC name>").
- Changing the PC: flip the switch on the new PC (same approval). Turning it off on the home keeps the world where
  it is (the home still stores it; members still need that PC online), and removes the address and auto-hosting.
- No pairing codes, LAN discovery, relay/gateway/peer settings or command lines are involved.

## The switch in the app (Always-on 2/2)

Sharing → Group → **Keep this group online** (`#keep-online-card`, renderer `renderKeepOnline`):

- One switch (`#keep-online-switch`, a checkbox with `role=switch`) meaning "this PC keeps the group online", and the two
  modes as radio cards (`#keep-online-mode-address`, `#keep-online-mode-server`) with one line each. While off, a mode is
  only a choice; flipping the switch sends `keepOnlineSet { fingerprint, mode }` and the card says "Turning on (…)…"
  until the answer. While on here, picking the other mode sends it at once; switching off sends `mode: 'off'`.
- Facts (`#keep-online-facts`), shown once any PC keeps the group online: kept online by (This PC / the PC's name),
  mode, status (Online / Setting up the address / Offline: from the address state on the keeping PC; for members,
  whether the group's PC answered), the group's address (copy field, only on the PC that knows it; members see "Shown on
  <PC>", never a made-up value), and who is hosting now (this PC, the other host from the hosting overview, or in
  Address + server "<PC>, while nobody else hosts").
- `#keep-online-explain` tells everyone what Start does in the current mode. An answer that fails after a good one keeps
  the last facts and marks them Offline ("Can't reach <PC> right now").
- `migrated: true` in `keepOnlineStatus` (set by the upgrade) shows `#keep-online-migrated`.
- The owner's Allow / Decline for another PC's request, and the "waiting for the group owner" line, are unchanged.
- If this PC still runs the old app-wide always-on role (`alwaysOnStatus().enabled`), `#keep-online-legacy` offers
  "Turn off the old setting" (`alwaysOnDisable`).
- Sharing → Addresses: while any PC keeps the group online, the older per-group address section (extra playit agent)
  steps aside and `#group-address-kept` points to the one group address.

Old screens removed, and what covers each job now:

| Old screen | Now |
| --- | --- |
| Setup guide always-on step, pairing code, "Test player address", "Check always-on PC connection" | The switch; the move to the PC that stays on is automatic and needs no code; the card shows Online/Offline and the address |
| Multi-host "Always-on PC" Enable / Disable (app-wide role) | The per-group switch; a PC still running the old role gets "Turn off the old setting" on the card |
| "Hand off to always-on PC" / "Hand off (Park) to always-on PC" | Stop gives a group world back by itself; when that didn't finish, "Give the world back to the group" (same `parkAtRelay`) appears on the group card and in the stop-recovery actions |
| "Always-on PC" card on Sharing → Group (holder, hints, check status) | Renamed "The group's world" and shown only when there is something to act on (a problem reaching the group, a stuck host, a world to give back, a hand-over, a friend's live address); the switch card shows who keeps it online and who hosts |
| "Always-on PC address" card | The group's address on the switch card |
| App settings → Network: Displayed player address, Relay | The switch card's group address; the group's PC comes from its invitation and moves with the switch. Saved values are kept and sent back unchanged |
| Friends → Advanced peers wording about the always-on PC | The direct PC-to-PC tools stay; their help text no longer points at the always-on PC |
| Recover stuck host… | Kept, on the group card |

The IPC methods of the old screens (`alwaysOnEnable`, `pairAlwaysOn`, `saveRelay`, `saveGameGateway`, `checkGameGateway`, …)
stay in the main process for compatibility; the renderer no longer calls them except `alwaysOnStatus`/`alwaysOnDisable`.

## Moving the group to the PC that stays on (crash-safe)

The authority moves as one unit; members keep their pin because the identity moves with it.

1. **Request** (`keep-online-request`, from the target PC T): recorded on the home H as
   `keepOnline: { device: T, mode, at }`. Refused unless T is a member.
2. **Approve** (`keep-online-approve`, owner device only, or automatic when T is the owner device).
3. **Freeze and copy** (`home-move`, from T after approval). H checks that nobody holds the world (it rests on H, no
   pending or running start, no host session, no pending checkout) and durably writes `moving: { to: T, id }`. From now
   on every member operation on H waits ("This group is moving to <T>'s PC; try again in a minute"). H then streams its
   group files over the pinned group channel: `relay.json` (with the always-on setting for T), `contacts.json`,
   `host-observation.json`, `invites/`, a consistent copy of `ownership.sqlite` (`VACUUM INTO`) and the group's private
   key, each with its size and SHA-256, then the stored world's current revision through the ordinary verified snapshot
   transfer. (Older stored revisions stay on H as backups; only the current one moves.) T verifies everything into
   `<groups>/<uuid>.staging`, re-encrypts the key with its own OS key store, fsyncs, and renames the folder into place
   with a `home-pending.json` marker. If the copy fails on H's side, H drops `moving` at once.
4. **Commit** (`home-move-status` with the move id, a new connection from T): H durably replaces `moving` with
   `movedTo: { device: T, id, done: false }`. This write is the single commit point. From then on H refuses every
   member operation ("This group now runs on <T>'s PC") and answers only T's move questions. T records `committed` in
   its marker.
5. **Hand over** (`home-move-done`): H marks the move done and stops serving the group (listener and directory
   registration). T removes its marker and serves the group: its listener, its directory registration (only now, so the
   two PCs never fight over the directory), the address and, in Address + server, the runner.

Failure cases:

| Crash / loss | Result |
| --- | --- |
| H dies or the copy breaks before the commit | On restart H drops `moving` and serves again; T's staging copy is deleted and its later confirmation is answered "cancelled". Nothing changed for members. |
| T never confirms (crash, network) | H's freeze expires after 10 minutes (`MOVE_CONFIRM_MS`); a confirmation after that is refused as stale, because members may have changed the world meanwhile. T deletes its copy. |
| Lost commit reply | T asks `home-move-status` again; H answers "committed" for that id. |
| H is unreachable after the commit | T keeps asking at start-up and every 15 s; after its committed marker is 10 minutes old it serves anyway. H can never serve again after the commit (`movedTo` survives restarts, and H does not even listen once it is done), so two PCs never run the group. |
| T dies after the commit | On restart T finishes the hand-over from its marker, then serves. |

While a received folder still carries its marker, every background step of T's `KeepOnlineService` (start-up, then
every 15 s) finishes it first (`finishPendingMoves`) and never fetches the same group a second time. Each row above
has a test: `tests/keep-online-move.test.mjs` (never commits, lost commit reply, stale confirmation) and
`tests/keep-online-service.test.mjs` (lost reply and old PC offline after the commit, both recovered in the same run;
restart after the commit). The service tests put a faulty loopback link between the two PCs that can drop the old
PC's answer after the request reached it, or make the old PC unreachable.

Members are not told anything: their next connection to H's old address fails (nothing listens there) and falls back
to the account directory, which reaches T by the group fingerprint. Members on the same LAN/Tailscale as T get T's
direct address in the next `status` answer (`route`), and remember it.

## Address routing (no extra playit agent)

- The group home listens on a player port (the 0.8.2 game gateway, `RelayGameGateway`) and its **own** playit agent
  (the one the PC already uses for its own worlds) gets one Minecraft tunnel pointed at that port. Nothing creates a
  new agent, so playit's agent limit (`AgentDisabledOverLimit`) can't be hit by this feature. If the home PC has no
  approved agent yet, the switch shows "Approve playit on this PC to get the group's address" and the usual one-time
  approval runs there.
- The hosting PC (any member, or the home in mode B) keeps two standby tunnels open to the home over the pinned group
  channel (`game-tunnel`), which goes through the account directory when there is no direct route. The home forwards
  each player connection to the PC that holds the world, and only after re-checking its ledger. When hosting moves,
  the home drops the old host's tunnels and the new host's tunnels take over; the address never changes.
- When nobody hosts, the home answers Minecraft itself: the server list shows "Nobody is hosting <world> right now",
  and joining shows "Nobody is hosting right now. Ask someone in the group to press Start." (mode A), or "The world is
  starting on the always-on PC, try again in a minute." (mode B while it starts).
- playit refusals (agent over the account limit, invalid key, tunnel limit, disabled tunnel) are shown with the
  plain, actionable messages already used for a PC's own address.
- With always-on off, nothing about addresses changes from 0.8.2 (the hosting PC's own address, or the legacy shared
  group address if one exists). A user's personal address is never taken away.

## Mode B: the always-on PC runs the world

- Before saving mode B the home checks that it can run the world: an approved Java runtime (Seed Hosting's managed
  runtime or one chosen in the world's settings). If none, it says exactly that ("Address + server needs Java on this
  PC: …") and keeps the previous mode.
- Whenever the world rests on the home and nobody is starting or hosting it, the home starts it itself, a few seconds
  after the last stop (so a member's immediate re-start wins).
- A member's Start (or mod/settings change) while the home runs the world: the member's app sends `always-on-yield`. The home saves and stops
  its server, the world goes back to the group exactly like any Stop, and the member's Start continues with the
  ordinary checkout. Players are disconnected for the switch and reconnect to the same address.
- When that member stops, the world comes back to the home and the home starts it again.
- If the home can't stop its server within 90 seconds, the member's Start fails with "The always-on PC couldn't hand
  the world over; try again" and nothing moves.

## Members on older versions

Groups need every PC on 0.9.0 or newer (`GROUP_MIN_VERSION`): an 0.8.2 member hosting would not open its tunnels to
the address, so friends would see "nobody is hosting" while it hosts. The usual "update Seed Hosting" refusal covers
it.

## Migration from 0.8.2

- A group whose home already runs on this PC and which already worked as an always-on store (every 0.8.2 group: the
  world rests on the home between hosts) becomes **Address + hand-offs on this PC** the first time the new build
  opens it, recorded with `migrated: true`. No world is moved, rebuilt, or deleted; the ledger and store are
  untouched.
- The address part starts only when the home's own playit agent is approved; the legacy shared group address (extra
  agent) is no longer used while always-on is on, and is left in the playit account untouched.
- The old pairing-code always-on role keeps running if it was turned on; the new UI removes it.

## The "sync the latest world" hint

A member whose copy is already the group's latest revision (for example right after they stopped hosting) is not
told to sync: the hint appears only when the group's latest revision differs from this PC's copy. Start then claims
the world without downloading or re-copying it (the claimed revision is the copy already in the folder).

## Live proof (this PC and the Omarchy mini PC, through the live account directory)

`tools/live-keep-online/` drives two full Seed Hosting cores (app + group helpers + keep-online service), one per
machine, from the same build. The group's helper advertises an unroutable address, so every connection between the
machines goes through the live directory's encrypted rendezvous, and this PC reaches the directory over the public
internet. Synthetic server processes (NOT Minecraft) and a 16 MB random world. The group address is the always-on PC's
real loopback player port, but playit itself is faked: no playit agent was created on anyone's account, so a real
playit tunnel in front of that port is untested here. The rig creates no directory accounts.

Checked in one run (22 checks; two consecutive full passes after the fixes below):

- The mini PC asks to keep the group online, the owner sees the request and allows it, and the group moves to the
  mini PC by itself; the owner's PC records the move as done and stops serving the group; members see "Mini PC".
- Address + hand-offs: nobody hosting, so the address answers "Nobody is hosting … right now"; the owner hosts and the
  address reaches the owner; the owner stops and goes offline; pugsy starts and gets the owner's latest edits; the
  same address reaches pugsy; the mini PC never runs the world.
- Address + server: the mini PC runs the world with pugsy's edits and the address reaches it; pugsy presses Start and
  hosting moves to pugsy with the mini PC's latest world, the mini PC stops its copy, the address follows; pugsy stops
  and the mini PC runs it again; once more straight away.
- Back to Address + hand-offs stops the world the mini PC ran by itself. With Seed Hosting closed on the mini PC,
  pugsy's Start says the group's PC is offline; reopened, pugsy starts with the latest world, still kept online by the
  mini PC.

Bugs the live run found (each fixed test-first): a member's Start in Address + server was refused because restarting
the runner's timer dropped its yield handler; a PC whose group moved away kept dialling the group's old loopback
address with no fallback to the directory; switching back from Address + server left the world running; the PC that
keeps the group online reached its own group through the internet directory (now `registerLocalPeer`: a group served
in this process is dialled locally); and a host's single dropped answering connection to the directory left a friend
waiting 15 s for "did not answer in time" (it now retries at once).
