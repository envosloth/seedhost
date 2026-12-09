# Bedrock players (Geyser + Floodgate)

Optional and off by default. One switch, **Let Bedrock players join**, lets friends on Minecraft Bedrock Edition
(phones, tablets, consoles, Windows Bedrock) join a Java server. It is in **Server settings → Bedrock players** and
on the **Setup guide → Public address** step; both are the same setting.

## Which servers can use it

| Server type | What is installed | Where |
|---|---|---|
| Paper, Purpur | Geyser-Spigot and Floodgate (Spigot) | `plugins/` |
| Fabric | Geyser-Fabric, Floodgate (Fabric) and Fabric API if it is missing | `mods/` |
| NeoForge | Geyser-NeoForge and Floodgate (NeoForge) | `mods/` |
| Vanilla, Forge, Quilt | Nothing. The switch is shown disabled: *Bedrock players need a Paper, Purpur, Fabric or NeoForge server.* | — |

Geyser on Fabric and NeoForge only supports the newest Minecraft versions. When no Geyser build supports the server's
version, turning the switch on is refused with *Geyser doesn’t support Minecraft X on Fabric yet* and nothing changes.

## Where the files come from

- **Geyser (every server type) and Floodgate for Paper/Purpur** come from GeyserMC's official download API,
  `https://download.geysermc.org/v2/projects/...`. Each download is checked against the SHA-256 that GeyserMC
  publishes for that exact build. A mismatch is refused (*failed its GeyserMC checksum*) and nothing is installed.
  Only that host is contacted, over HTTPS, without following redirects.
- **Which Geyser build fits the server's Minecraft version** is read from GeyserMC's own Modrinth listing
  (project `wKkoqHrH`, version numbers like `2.12.2-b1327`, which name the GeyserMC version and build). The download
  API itself does not say which Minecraft versions a build supports. The bytes still come from GeyserMC's API.
- **Floodgate for Fabric and NeoForge** is published by GeyserMC only on Modrinth (project `bWrNNfkb`,
  "Floodgate-Modded"), not on the download API. It is installed through Seed Hosting's normal verified Modrinth
  installer (SHA-512 from Modrinth's metadata), like any other mod. Fabric API (`P7dR8mSH`) is added the same way
  when Geyser-Fabric needs it and the server does not have it yet.

Downloads are fully checked before the server folder changes. If anything fails part-way, the files this attempt
added are removed again.

## What it changes

- Floodgate lets Bedrock players join **without a Java account**. Minecraft's `online-mode` stays **on**; Java
  players still need a real Java account, and the whitelist works as before.
- Seed Hosting records what it installed in `seedhost-bedrock.json` inside the server folder. That file travels with
  the world (backups, handoffs and a hosting group's shared world), so the switch is part of the world.
- **Turning it off** removes Geyser, Floodgate and the folders they created on first start
  (`plugins/Geyser-Spigot`, `plugins/floodgate`, `config/Geyser-Fabric`, `config/Geyser-NeoForge`,
  `config/floodgate`), then the record. Fabric API stays: other mods often need it. Remove it under **Mods** if
  nothing else does.
- The switch only changes while the server is stopped and this PC may edit it.

## The Bedrock port

Bedrock uses **UDP**, not TCP. Every world has its own UDP port for Geyser on this PC, derived from its Java port:
**19132** (Bedrock's usual port) for a world on 25565, 19133 for 25566, and so on. Two worlds on one PC therefore
never share a Bedrock port, so one world's public Bedrock address can never lead into another world while that one
runs. When a world's port is busy, the next free one from 19132 up is used for that start. It is passed to Geyser as the
JVM property `-DgeyserUdpPort=<port>`, which Geyser reads at start. The console shows
*Bedrock players can join on UDP port N*, and **Server settings → Bedrock players** shows it while the server runs.

On the same network, Bedrock players add a server with this PC's LAN address and that port.

## Public Bedrock address (playit.gg)

Bedrock needs **both an address and a port**: the Bedrock *Add Server* screen has separate fields. The server
page shows them separately (**BEDROCK ADDRESS** and **PORT**), and so does **Server settings → Bedrock players**.

- **A world of your own:** when this PC's playit agent is approved (see [public address](playit.md)), starting the
  server also makes one playit **UDP** tunnel (`minecraft-bedrock`) next to the Java tunnel, on the same agent,
  pointing at Geyser's port. It is created once and reused; when Geyser gets a different port on a later start, the
  same tunnel is re-pointed (same public address and port). Turning Bedrock off, or deleting the server, deletes
  that tunnel. The Java address is never touched.
- **A hosting group's world:** the switch is shared with the whole group: changing it is a group edit (the same
  check-out and park as mods and settings), and every member's copy picks it up. Whoever hosts runs the group's one
  playit agent, which now also carries the group's one Bedrock tunnel (`Seed Hosting Bedrock group`), pointed at
  the hosting PC's Geyser port. The hosting PC records the Bedrock address in the world, so members who are not
  hosting see the last published one. When the switch is off, the next PC that hosts deletes the group's Bedrock
  tunnel (only the hosting PC holds the group's key).

A Bedrock tunnel failure never stops the server or the Java address; the reason is shown and logged.

## Verification and limits

- Unit and integration tests use loopback fixtures for GeyserMC and Modrinth and a fake playit API
  (`tests/bedrock*.test.mjs`): install and removal per server type, a checksum mismatch, the disabled state, the
  UDP tunnel created/re-pointed/removed, the group switch syncing and the group agent carrying the tunnel. They do
  not download real Geyser, run Minecraft, or contact playit.gg.
- Not verified here: a real Bedrock client joining through Geyser, the exact form of playit's live Bedrock address
  listing (the endpoint is read from the tunnel's `connect_addresses`; a name without a port is never shown), and
  Windows Firewall prompts for Java's UDP port.
- Changing the server's type or Minecraft version afterwards does not reinstall Geyser. Turn the switch off and on
  again after an upgrade.
