# Public Minecraft address with playit.gg

Optional. Local hosting and the relay never need it.

A **relay player address** (see [game gateway](game-gateway.md)) lets friends reach your server over
Tailscale or your LAN. That is not a public address: a friend with no VPN, on another network, cannot
use it. To give everyone one ordinary Minecraft address — `something.tun.ply.gg` — Seed Hosting can
connect to a free [playit.gg](https://playit.gg) agent that already runs on your always-on PC.

The one-click option below downloads and runs playit's official agent for you. The advanced option uses an
agent you already run. Seed Hosting never changes your router, firewall or startup entries either way.

## Why the address points at the always-on PC

Outside a hosting group, the public address forwards to the relay's player gateway, not to whichever
PC currently hosts. That is what keeps one address stable: when hosting moves between PCs, players
keep using the same address, and the relay keeps forwarding to the current confirmed holder. The relay
and the playit agent must both be online, and a server must be running, for the address to answer.

A **hosting group** works differently and is described below: its one address follows whoever holds the
hosting lease, so players connect straight to the PC that is hosting.

If no always-on PC is configured, set one up first — **Setup guide → Always-on PC** — and make sure
the player gateway is enabled on it.

## Automatic public address per server (recommended)

In the **Setup guide → Public address** step (shown right after creating a world), press **Sign in with playit.gg**:

1. Seed Hosting downloads playit.gg's official agent (`v1.0.10`, SHA-256 checked) into its own profile folder.
2. A sandboxed playit.gg sign-in window opens inside Seed Hosting. Sign in (or make a free account) and press **Approve**. The window closes automatically once approved.
3. You only do this once per PC. Every world you create from then on automatically gets its own playit tunnel and public address (`*.tun.ply.gg`, `*.joinmc.link`, or `*.gl.joinmc.link`) with no extra steps. Minecraft's `online-mode` stays on.

## One click for an always-on PC

On the always-on PC: **Setup guide → Always-on PC** (turn on **This PC stays on** first) → **Get a public address**.

1. Seed Hosting downloads playit.gg's official agent for this computer from the pinned GitHub release
   (v1.0.10) and refuses it unless its SHA-256 matches the published digest. Nothing is installed
   system-wide; it lives in Seed Hosting's profile folder and needs no admin rights.
2. playit.gg opens in your browser. Sign in (or make a free account) and press **Approve**. This is the
   only step Seed Hosting can't do for you. playit then hands the agent key straight to Seed Hosting,
   which keeps it OS-encrypted.
3. Seed Hosting runs the agent hidden in the background, creates one Minecraft tunnel to this PC's player
   port (reusing it if it already exists), and shows the address — something like `name.tun.ply.gg` —
   once playit has assigned it. **Live** means a real Minecraft status ping answered through that public
   address; **ready** means the address exists and will answer whenever someone is hosting.

The agent restarts with the app (and after a crash, up to five times in ten minutes). **Turn off** stops the
agent; turning it back on reuses the approved agent and the same address, with no browser step. The plain
agent key is on disk only for the first seconds of each agent start, in an owner-only file, then deleted.

## One address for a whole hosting group

Once the group owner sets it up, a world shared in a hosting group has exactly **one** public address,
and every member sees the same one. It is not a per-PC address, and it does not change when hosting moves.

**Until then, nothing changes from v0.7.2.** A group without a shared address (every group created before
v0.7.3, and any group whose owner has not set one up) keeps using the hosting PC's own playit address for
the world, exactly like a solo world: it is restored at launch and set up on Start, Bedrock included. An
upgrade never takes a working address away. The Server page says plainly that this is the PC's own address,
so friends need the current host's address when another member hosts. When the owner then sets up the
group's address, each PC's own address for that world is switched off (its tunnel stays in the playit
account) so the group never advertises two addresses.

The group's address is shown as working ("Friends can join now") only after Minecraft really answered
through it (a status ping), never just because someone is hosting.

1. **The group owner sets it up once.** On the group world's server page, **Set up the group's address**
   approves one dedicated playit agent for the group. This is one extra claim at playit.gg, deliberately
   separate from the owner's own agent: only this agent's key ever leaves the owner's PC.
2. **Whoever hosts publishes it.** When a PC takes the hosting lease and starts the world, it asks the
   group's host PC (the always-on helper) for the group's agent key, checks at playit that the key is the
   group's agent and that the group's tunnel still has the group's address, points that same tunnel at
   its own Minecraft port if this copy uses a different one, and runs the agent itself. Players connect
   straight to that PC.
3. **Stop, and it stops.** Stopping the world (or Minecraft crashing, or handing the world on) stops the
   group's agent on that PC before the world can move, so two PCs never run it at the same time —
   including the owner's PC while a member hosts. If the agent cannot be stopped, Stop fails and the
   world stays on that PC instead of being handed on.
4. **Lose contact, and it stops too.** While it runs the group's agent, the hosting PC keeps confirming
   with the group's host PC (about every 15 seconds) that it still holds the hosting lease. If it cannot
   confirm that for two minutes — a network cut, a sleeping router — it stops the agent and deletes the
   key, while Minecraft keeps running for anyone on the LAN. The group owner may only take a silent PC's
   world back after ten minutes without contact, so the agent is always gone long before another PC can
   start it. When contact returns and the PC still holds the world, the address starts again by itself;
   if the group says another PC holds the world now, it stays off.

What makes this safe:

- **The key travels only over the group's pinned TLS channel**, and only to the PC that currently holds
  the group's world (the PC hosting it; the relay's custody record is the lease). A member that is merely in
  the group never receives it. A member that checks the world out only to apply a mod or settings change
  holds custody for those seconds too, but never fetches the key or starts the agent: only Start does.
- **A PC keeps the key only while it hosts.** It is stored OS-encrypted through the same vault as every
  other credential, in the app's own group folder (never in the server folder, so it cannot reach a
  snapshot, a zip, a relay transfer, or a log line), and Stop deletes it. The owner's PC keeps it only
  between approving the agent and the group saving it. The group's host PC keeps it encrypted with its
  own vault. As for every playit agent, the plain key is on disk for the first seconds of each agent
  start, in an owner-only file, then deleted.
- **Leaving or being removed from the group deletes the key on that PC**, and a PC that restarts after
  an unclean hosting session (a power cut while hosting) deletes any leftover copy at startup. A removed
  PC also deletes leftovers the next time it opens the world's page.
- **Members never need a playit account.** Only the owner approves the group's agent; a member's PC
  runs the group's agent with the group's key and is never shown a playit approval page.
- **Same tunnel, same address.** Setting the address up again never approves a second agent or creates a
  second tunnel. When a copy of the world listens on a different `server-port`, the hosting PC re-points
  the group's one tunnel to its own port through playit's API; the address does not change.
- **The group's server name is the owner's.** The owner renames the server with **Rename…** next to its
  name (members are not offered the button); the group's host PC keeps the name, and every member's page
  picks it up the next time it looks. The server page never waits on the group's host PC: if it can't be
  reached, the page keeps showing the last known address while it checks again in the background.
- Worlds that are **not** in a hosting group keep their current per-server automatic playit address. A
  group world with a shared address never gets a per-PC address of its own; one without keeps the PC's own.
- The group's address needs a group host PC running the desktop app (it keeps the key with the OS key
  store). A headless relay started with `dist/src/relay/cli.js` has no such store and refuses to keep it.

## Bedrock players (UDP)

When a world has **Let Bedrock players join** on (see [Bedrock players](bedrock.md)), the same playit agent also
carries one **UDP** tunnel of type `minecraft-bedrock` next to the Java tunnel, pointed at Geyser's UDP port on the
hosting PC (the world's own UDP port, 19132 for a world on 25565). A Bedrock player needs the address **and** the port, so both are shown separately.

- A world of your own gets its Bedrock tunnel when it starts on a PC whose agent is approved. It is created once,
  re-pointed (same address and port) if Geyser's local port changes, and deleted when Bedrock is turned off or the
  world is deleted.
- A hosting group's world uses the group's agent: the PC that hosts creates or re-points the group's one Bedrock
  tunnel; with Bedrock off, the next host deletes it.
- Re-pointing uses playit's `/tunnels/update` route (the same one the group's Java tunnel uses when a copy listens
  on another `server-port`).

## Advanced: use your own playit agent

If you already run playit yourself (for example as a system service), keep using it:

Do this on the machine that runs the relay, not on the PC that hosts Minecraft.

1. Download and install the playit agent from <https://playit.gg/download> and approve it in the
   browser when it asks. The agent keeps running in the background afterwards.
2. Find its agent secret file. It is a text file containing one long hexadecimal string; on Linux
   the agent prints the path with `playit-cli secret-path`, and it is usually
   `~/.local/share/playit/secret.txt`.
3. In Seed Hosting open **My server → Public address · playit.gg → Connect existing agent…** and pick
   that file through the native picker. Approve the confirmation.

Seed Hosting stores only an OS-encrypted copy (`safeStorage`: Windows DPAPI, macOS Keychain, Linux
Secret Service) inside its own profile folder, in `playit.json`. It refuses to store the credential
if OS-protected storage is unavailable. The credential is never written to a snapshot, a handoff, a
relay transfer, the console log, or any screen.

## Create and check the address

1. **Create public address.** Seed Hosting reuses a compatible tunnel if one already exists and only
   creates one when there is none, so pressing it twice does not litter your account with tunnels.
   If the always-on player gateway is missing, or its player port equals its control port, creation
   is refused instead of guessing a target.
2. The playit account may need a moment to allocate the address. **Waiting for playit** means the
   tunnel exists but has no address yet.
3. **Check address** verifies all of this before calling the address reachable: the tunnel belongs to
   *this* agent, it is enabled, it is not disabled by playit, its target IP and port are exactly the
   configured always-on player gateway, and a real Minecraft Server List Ping answered through the
   public address. The ping follows the same `_minecraft._tcp` SRV record a Minecraft client uses, so
   a pass means the address a friend types — without a port — is the address that answered. A reserved
   address is reported as **reserved** until that ping succeeds.
4. **Copy address** copies the address the check just confirmed. The address is only shown after a
   check, and it is cleared when a later check fails, so a stale address is never presented as live.

## What "reachable" does and does not mean

- **Reachable** means a Minecraft 26.2 Server List Ping from this PC to the public address returned a
  real status response. It is protocol-level proof, not proof that a specific friend's network,
  client version or account can join, and not proof that the relay will stay up.
- The address stays reserved while the tunnel exists. Stopping the agent, the relay, or the server
  makes it stop answering without losing the address.
- Anyone who knows the address can attempt to join. Keep Minecraft's `online-mode` on, and add a
  whitelist for private play. A public address is not access control.
- Free playit tunnels are rate-limited and have no uptime guarantee. Seed Hosting cannot promise
  always-on availability.

## Disconnecting

**Disconnect from app** removes only Seed Hosting's encrypted copy of the credential. The tunnel and
the external agent keep running, and the address stays public. To stop public access, disable or
delete the tunnel in your playit account (or stop the agent). Seed Hosting never operates your
playit account on your behalf beyond the one Minecraft Java tunnel described above (and, with Bedrock players on,
the one Bedrock UDP tunnel per world).

## Troubleshooting

| What you see | What it means |
|---|---|
| *No Minecraft tunnel points to this always-on player gateway* | The agent has no tunnel for this target. Use **Create public address**. |
| *The playit tunnel is offline* | playit or the agent reports it disabled or offline. Check the agent on the always-on PC. |
| *Address reserved, but Minecraft did not answer* | The tunnel and gateway agree, but the public ping failed: the server may be stopped, the relay down, or the tunnel still warming up. |
| *Could not verify playit* | A network or approval problem. Local hosting is unaffected; nothing else changes. |
| *Configure the always-on player gateway first* | The relay endpoint is missing, or the player port is the relay's control port. Fix **Setup guide → Always-on PC**. |
| *Only the PC that holds the hosting lease can run the group's public address* | Normal: the group's address answers from whoever hosts. Start the world on this PC to publish it from here. |
| *This PC could not reach the group's host PC … so it stopped publishing the group's public address* | Normal after a network cut while hosting: the address is off so another PC can safely take over. It comes back by itself when contact returns; Minecraft kept running on this PC. |
| *playit did not re-point the group's tunnel to this PC's Minecraft port* | The tunnel could not be moved to this copy's `server-port`. The world still runs locally; check the group's playit tunnel or use the group's usual `server-port`. |
| *The group's playit key belongs to a different agent* / *tunnel is gone* | The group's agent or tunnel was changed or deleted in the playit account. Nothing different is advertised; the owner sets the address up again. |

This feature is new in the alpha and is verified only against one playit agent and one always-on PC
on Tailscale. It has not been tested across regions, with a paid allocation, or with a dedicated IP.
