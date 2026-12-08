# Seed Hosting 0.7.2-alpha


Unsigned portable Windows alpha. A Multi-host fix: friends on other networks can accept hosting invitations.
**Update every PC in a group** (the owner and every friend) before inviting again. Keep independent world backups.

### Multi-host

- **Friends anywhere can join your hosting group.** Invitations name your PC's Tailscale or home-network address,
  which a friend on a different internet connection cannot reach, so Accept timed out. When a direct connection is
  not possible, Seed Hosting now connects through the SeedHost account directory instead. The group's pinned TLS
  connection runs end to end inside it: the directory only forwards ciphertext and grants no access, and your PC
  still checks every friend's certificate and membership exactly as before.
- **Clear reason when the host PC is offline.** A friend now sees "The group's host PC is offline right now" instead
  of a silent timeout. The owner's PC must have Seed Hosting open while friends accept or start the shared world.
- **No more flickering invitations or lost Accept clicks.** Background refreshes rebuilt the invitation cards every
  few seconds, restarting their animation and replacing the Accept button mid-click. Cards now redraw only when they
  actually change.
- The hosting route dialog shows whether friends on other networks can currently reach the group.
