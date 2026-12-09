# Seed Hosting 0.8.1-alpha

Unsigned portable Windows alpha. Fixes for closing a hosting group. **Update every PC in a group** (the owner and
every friend) to 0.8.1-alpha before hosting together. Keep independent world backups.

- **Disband works for a stopped group world.** In 0.8.0 the button was enabled, but pressing it still said the world
  was "resting on its group's always-on PC… Nothing was changed." Disband now takes the world back from the always-on
  PC first, then closes the group.
- **Friends can remove a closed group's world.** After the owner disbands a group, **Delete…** on a friend's PC
  removes their outdated copy of the world. Before, it said "Only a server whose ownership is safely held by this PC
  can be deleted" and nothing could remove it. The friend's Multi-host tab now says **Group closed** (instead of
  "Unreachable") and offers **Leave group…** too.
- **Delete on a friend's copy of an open group leaves the group.** The group keeps the world with every change that
  friend handed back. The group's owner is told to disband the group first.
- **The Linux app shows its real version** instead of "v0.0".
