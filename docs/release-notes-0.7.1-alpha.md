# SeedHost 0.7.1-alpha

Unsigned portable Windows alpha. A reliability release for public addresses, Multi-host groups and in-app updates.
**Update every hosting PC in a group together** before using Multi-host Start. Keep independent world backups.

## In-app updates

- **Updates are obvious now.** When a newer version is found, a banner appears at the top of every page with
  **Download update**, then **Restart & update** once the download is verified. The sidebar Settings item shows a
  **NEW** / **READY** badge and a one-click update button sits above the version number.
- **The app checks** shortly after it opens and every four hours while it runs.
- **Restart & update reopens the app reliably.** The installer waits for every Seed Hosting process to exit, relaunches
  the new version as a visible window and retries if it closes early; the new version comes to the front and confirms
  "Updated to Seed Hosting v…". Updating is refused while any server is still running.
- Note: updating *from* 0.7.0 still uses 0.7.0's installer, so you may need to open Seed Hosting yourself once after
  that update. Updates after 0.7.1 restart on their own.

## Public addresses (playit.gg)

- Imported servers get a public address automatically, like new ones.
- An existing address is always shown with a copy button and an honest status line, instead of being hidden while DNS
  catches up. Verification now checks the tunnel directly and asks playit's own DNS servers.
- Deleting a server deletes its playit tunnel, and leftover tunnels from deleted servers are cleaned up at startup.

## Multi-host

- A large world no longer makes taking over hosting time out: the world is accepted first, then installed from the
  verified local copy. If installing is interrupted, nothing is lost: start the world again (or reopen the app) and it
  finishes from the local copy.
- Each takeover no longer leaves a stale full copy of the world behind; old copies are cleaned up automatically.
- The owner can take the world back from a host PC that vanished mid-session (after ten minutes without contact).
- A direct hand-off offer can be withdrawn; a hand-off that could not be published is shown as a next step with a
  **Retry hand-off** button instead of a failed stop; the incoming offer shows a countdown.
- The game gateway targets the running world's own port; group worlds are never auto-started or auto-restarted
  unattended; Tailscale addresses are preferred over other 100.x addresses; invitation expiry follows the group's
  always-on PC clock.
- Clearer group status (HOSTING / NOT HOSTING) that refreshes on its own while visible.
