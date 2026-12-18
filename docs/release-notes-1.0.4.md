# SeedHost 1.0.4

Stable release for Windows and Linux x64. Both portable builds are unsigned.

- **Updates:** In-app updates no longer fail on slower connections. A download only gives up when no data arrives for a full minute, and the error says so in plain words.
- **Fabric mods:** Adding or updating a mod no longer fails with "Fabric API has a conflicting installed version; remove it first" when an older Fabric API that still fits is installed. If a newer one is really needed, you are told to update it, not remove it.
- **Stopping:** A Stop that takes longer than the stop timeout is no longer reported as a crash later, and the server you stopped is never restarted. Use Confirm stopped & recover to check the save.
- **Hosting groups:** A world whose Stop could not reach the always-on PC is handed back by itself once that PC is reachable. **Give the world back** works again, and members are no longer told you are hosting when you are not.
- **Hosting groups:** If Quit is refused because the hand-off could not finish, quitting again retries the hand-off or refuses again. It never closes with that session's progress left only on this PC. Background hand-back keeps running in the meantime.
- **Hosting groups:** A scheduled restart now brings the group's shared address back with the server.
- **Public address (Windows):** A brief file lock from antivirus or indexing no longer breaks the public address, and Disconnect and Quit always work.
- **Backups:** Backups taken automatically before a reset, Optimize, Undo optimize or a version switch never unpin a backup you pinned. If all pin slots hold your own pins, the automatic backup is saved unpinned and the log says so.
- **Backups:** Deleting the last imported world also deletes its backups instead of leaving them on disk.
- **Backups:** Joining a group without downloading its world no longer stops old backups from being cleaned up.

**Upgrading:** Update every PC in your hosting group. Nothing in your worlds, backups or settings needs converting.
