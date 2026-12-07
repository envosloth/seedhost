# SeedHost 0.7.0-alpha

Unsigned portable Windows alpha. A large quality-of-life release: more server types, modpacks, crash recovery, player
admin, safer backups and guided upgrades, on top of the redesigned two-level layout, automatic playit.gg addresses and
the Friends/Multi-host fixes. **Update every hosting PC in a group together** before using Multi-host Start. Keep
independent world backups.

## New

- **Six server types:** Vanilla, Fabric, Paper, Purpur, NeoForge and Forge. Paper and Purpur install Modrinth plugins;
  the rest install mods. Downloads are checksum-verified.
- **Modpacks:** search and install Modrinth modpacks from the Setup guide, or import a local `.mrpack`. Export your
  server's mods as a `.mrpack` friends can open in Modrinth App or Prism Launcher.
- **Start with Windows**, **start minimized to the tray**, and **auto-start one chosen server** when the app opens.
- **Crash recovery:** crashes are explained in plain English with a suggestion and a crash-report viewer.
  **Auto-restart is on by default** (up to 3 tries in 10 minutes, then it pauses). It never restarts after a port
  conflict, wrong Java version or world damage, or for shared group worlds.
- **Scheduled restarts** with in-game countdown warnings, and schedules at a daily clock time.
- **Players:** ban/unban, per-player game mode, whitelist on/off, and the whitelist, operator and ban lists. Granting or
  removing OP asks for confirmation inside the app.
- **Backups:** at most 3 per server (keep 1, 2 or 3). Pin up to 2 to keep them. Optional copy of every new backup to a
  USB drive or cloud-synced folder as a ZIP.
- **Live TPS/MSPT** on Overview.
- **Guided upgrades:** change Minecraft version or server type with an automatic pinned safety backup and a mod/plugin
  compatibility check.

## Also in this release

- Redesigned layout: sidebar with Home, Friends, Settings and a live server list; each server has its own tabs.
  Start/Stop is one animated button. Installed mods are cards with one-click **Update**.
- Automatic public playit.gg address for every new world after a one-time in-app sign-in.
- Friends & Multi-host: new account directory host, Tailscale-first invitations with a LAN fallback, owner-only
  invites by default, and security fixes (friends-only hosting invitations, clock-skew tolerance, offline sign-out).
- A Minecraft server that will not exit after Stop now gets an explicit **Force stop** instead of a stuck app.
- Faster on Windows: a warm helper process instead of repeated PowerShell launches, Java 25 AOT cache when available,
  and oversized logs trimmed before launch.

## Known limits

- Real downloads of Paper, Purpur, NeoForge and Forge server files are not part of the automated test run (the live
  download test is opt-in); they were verified against the live upstream APIs while building this release.
- Crash auto-restart was tested with a process fixture, not a real Minecraft crash.
- Public-provider allocation, different-network handover and authenticated Minecraft gameplay are not certified by the
  automated process/socket tests.

Full details: `CHANGELOG.md`.
