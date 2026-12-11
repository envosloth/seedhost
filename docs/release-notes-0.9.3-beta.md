# Seed Hosting 0.9.3-beta

Unsigned portable Windows and Linux x64 beta. Adds in-app updates on Linux (for both packaged Linux `.tar.gz` releases and existing Linux git source-checkout installs), ships verified portable `SeedHost-0.9.3-beta-linux-x64.tar.gz` archives alongside Windows `.zip` releases, and fixes two Linux mini-PC bugs in **Keep this group online** (allowing the group's home PC to re-enable its own switch and shortening playit's UNIX socket path under `$XDG_RUNTIME_DIR`). Keep independent world backups.

### Keep this group online on Linux

- **Group home PC can turn its switch back on.** Fixed `KeepOnlineService.set()` rejecting a non-owner group home PC when turning **Keep this group online** back on while no PC is marked as keeper; owner approval still guards taking the role away from another PC.
- **Fixed Linux playit agent crash (`sun_path` limit).** Moved playit's Linux UNIX control socket from the deeply nested `keep-online/` profile directory into `$XDG_RUNTIME_DIR/seedhost-playit-<hash>.sock` (falling back to `/tmp`), keeping it well under Linux's 108-byte `sun_path` limit and cleaning up stale sockets on start/stop.

### Linux in-app updates & packaged Linux releases

- **In-app updates on Linux source checkouts.** Linux installs set up via `tools/install-linux-launcher.sh` (such as on Omarchy Linux) now check official GitHub releases instead of falsely reporting *"Up to date"*, verify the release tag's authoritative commit SHA against the GitHub API, refuse dirty working trees, fetch and verify the tag, rebuild automatically (running `npm ci` only when `package-lock.json` changed and rolling back automatically on build failure), and relaunch cleanly with `--password-store=gnome-libsecret`.
- **Packaged Linux x64 releases (`.tar.gz`) and self-updater.** Releases now include a verified portable `SeedHost-0.9.3-beta-linux-x64.tar.gz` archive (with explicit `0755`/`0644` POSIX permissions, bundled `seedhost-launch.sh`, and `install-launcher.sh`) alongside the Windows `.zip` and a shared `SHA256SUMS.txt`. Packaged Linux installs verify SHA-256 and archive paths before extracting, swap files safely after exit, and relaunch automatically.
