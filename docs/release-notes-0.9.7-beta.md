# Seed Hosting 0.9.7-beta

**Website and setup guides:** https://seedhost.org · **Download page:** https://seedhost.org/download

Unsigned portable builds for Windows and Linux x64. Speeds up multi-host connections and world copies, and makes the account directory sturdier as more groups use it, while carrying forward everything from `0.9.6-beta`. **Update every PC in the hosting group, including the always-on PC.** Keep an independent backup before resetting a world or disbanding a group.

### Multi-host connections

- **Friends connect faster:** friends on other networks reach a group through the SeedHost directory with one less round trip. A group that friends just used keeps two ready connections there, and if the host PC drops for a moment a waiting friend connects as soon as it is back, or sees the offline message right away instead of after 15 seconds.
- **Joining together works:** several players joining a group address at once no longer see "Nobody is hosting right now". The hosting PC checks the address every 15 seconds instead of twice a second.
- **Busier directory:** group connections have their own request limits, so busy groups no longer cause "Too many requests" for sign-in and friend lists. The directory's database uses a faster journal mode, and apps reuse connections for repeated look-ups. Older apps and directories keep working with the new ones.

### World copies

- World transfers between updated PCs send the world as raw data instead of text, about a quarter less traffic, and the receiving PC checks and saves files in parallel. Large modded worlds copy faster.

### Updates and fixes

- In-app updates now refuse to install when SeedHost runs from a folder that also holds other files, such as Downloads or the Desktop, because the update replaces the whole folder. The message names the files and asks you to move SeedHost into a folder of its own first.

### Installation

Extract the archive for your platform into a new folder. On Windows, run `SeedHost.exe`. On Linux, use the included launcher (`seedhost-launch.sh` or `install-launcher.sh`). Existing `0.9.6-beta` installs can also update directly in-app once published.
