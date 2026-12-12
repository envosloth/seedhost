# Seed Hosting 0.9.5-beta

Unsigned portable builds for Windows and Linux x64. **Update every PC in the hosting group, including the always-on PC.** Keep an independent backup before resetting a world or disbanding a group.

### Hosting with friends

- **Setup guide:** Choose whether to share hosting. Invite existing friends or add a new friend and queue a hosting invitation for when they accept. You can still set up a solo world.
- **Closing a group:** Stop hosting first. If another member has the newest world, the owner waits for its return and can cancel while waiting. Keep the owner’s world selected until the transfer finishes. The owner keeps the world. After confirming closure with the group, other members’ apps remove their returned copies and associated backups. Offline PCs need to reconnect for cleanup.
- **Addresses:** When a group address replaces a personal one, the owner can keep the old address or remove it. SeedHost checks for deleted playit.gg tunnels and agents twice before offering to replace them.

### Server setup and automation

- Create a world with a custom seed and a terrain preset. **Same seed** now reads Minecraft 26.x world generation data. If the seed cannot be recovered, the reset stops rather than generating a random world.
- Schedule restarts with custom countdowns, rotate announcements, welcome players and stop an empty server after a chosen interval. On Windows, a solo server can start at sign-in. Review transferred console commands before enabling them on a different host.
- Friend and group invitations, approvals, failures and group hosting changes get prominent alerts. Routine activity stays in the notification list.

### Mods

- Update now installs the compatible version shown in the banner. Stable installations stay on stable releases. Duplicate records no longer list the same file twice.
- **Update all** backs up the world once and reports which updates succeeded and which could not be installed.

### Installation

Extract the archive for your platform into a new folder. On Windows, run `SeedHost.exe`. On Linux, use the included launcher. If you ran `0.9.5-test.1`, switch to this beta manually: the test label sorts above the same-number beta in the updater.
