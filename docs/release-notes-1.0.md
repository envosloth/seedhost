![Seed Hosting 1.0](https://raw.githubusercontent.com/seedhost/seedhost/v1.0.0/docs/images/seed-hosting-1.0-banner.png)

**Seed Hosting 1.0** is here: a local-first Minecraft server manager and shared hosting group for you and your friends. Run worlds on your own PC, take turns hosting, and keep every backup and hand-off verified.

This release rolls up everything from the 0.9.x series into a calmer, cleaner desktop app, with the full hosting stack underneath.

## What's new in the desktop app

- **Twelve original landscapes** on Home, drawn from scratch in a pixel-block style and softly blurred behind world cards. Your own world photos and all controls stay sharp.
- **The Seed Hosting identity** — a custom outlined wordmark, a crisp 32-pixel sprout icon at every size, and a short startup animation where the block rocks, squashes and releases the sprout.
- **A rebuilt Setup guide** — illustrated start choices, clearer steps, themed dropdowns, a smooth Hardcore tick, and a hint toggle you can set before you begin.
- **Grid-first mod browsing in Setup** — browse mods and plugins as visual cards or a compact list, switch layouts without losing picks or scroll position, and see clear loading, empty and error states.
- **Centered sign-in** — open Profile while signed out and get a clean Username and Password dialog with Log in / Sign up, an offline option and a close button.
- **One-step updates** — **Update & restart** downloads, verifies and reopens the app for you. While a world is running, the button becomes **Download only** so an active server is never interrupted.
- **Notifications beside the bell** — a compact panel anchored next to the sidebar button. Close it with the X, Escape or an outside click; the exit animation no longer flashes, and the close hint never sticks.
- **Backgrounds for every mood** — Moss, Slate, Ink and Sand change the whole app's surfaces independently of your accent colour, alongside six accent colours, light/dark/system themes, density, surface style and motion.
- **UI hints, your way** — one switch in Settings → Appearance or the Setup guide turns hover and keyboard tips off across the app. The choice is remembered on this PC.
- **A restyled join address** — Home shows each world's address on a clear ticket-style card with a copy button.
- **Minimize when I start a server** — optionally hide Seed Hosting after you press Start. Automatic and always-on starts never trigger it.
- **Storage controls** — a shorter **Review space** action, a **Clear cache** button that only clears old updates, mod download leftovers and Java startup caches, and a **Data location** section.
- **Move your data to another drive** — **Change location…** copies worlds, backups and settings to an empty folder, checks every file, updates the startup pointer, removes the old copy and reopens from the new drive. Stop running servers first; a failed copy leaves the old data untouched.
- **Clean Windows icon** — the window, taskbar and tray use the multi-size sprout ICO and a stable app identity. Packaged executables are checked for every embedded icon size.
- **Small, fast touches** — brief transitions on tabs, switches, swatches and dialogs that only animate opacity and transform, and switch off under reduced motion.

## Host worlds with friends

- **Local-first hosting** — each world lives in a managed folder on your PC with automatic snapshots every time you stop, pinning, restore into a separate folder, and safe deletion that never touches imported originals.
- **Shared hosting groups** — one group address works whoever is hosting. Ownership is fenced in a SQLite ledger with content-addressed snapshots, so two PCs cannot host the same world at once.
- **Keep this group online** — a spare or always-on PC can store the world and keep the group address reachable, with a choice between address plus hand-offs or address plus server.
- **Faster connections** — friends reach groups through the directory with fewer round trips, joining together no longer sees false "nobody is hosting" messages, and busy groups keep separate request limits.
- **Faster world copies** — transfers between updated PCs send binary data with parallel verification, cutting traffic and speeding up large modded worlds.

## Mods, plugins and performance

- Browse Modrinth with dependency resolution, SHA-512 verification, server and client sides, and search filters.
- Import `.mrpack` modpacks and export ready-to-share client packs.
- One-click **Optimize server** with hardware-aware JVM flags and a byte-exact Undo.
- Mod change safety, installed mod lists, live console, performance monitor and player management.
- Automatic SHA-1-verified Mojang Java runtimes, or pick a Java installation you already have.

## Public addresses and Bedrock

- Optional playit.gg public addresses with isolated per-world tunnels, checksum-verified agent setup, OS-encrypted credentials and live reachability checks.
- Optional **Let Bedrock players join** using Geyser and Floodgate on supported server types, with isolated UDP ports per world.

## Safety and privacy

- Core hosting logic runs without Electron; the renderer is sandboxed with a narrow IPC allow-list and no Node access.
- Direct peer listeners default to loopback only, and a direct hosting setup does not need a gateway.
- Accounts, friend requests, notification history and preferences stay on this PC unless you use the account directory or a shared group.
- Builds remain unsigned portable packages. Keep independent backups of worlds you care about, and only run server JARs and mods you trust.

## Downloads

| Platform | Package |
| --- | --- |
| Windows x64 | `SeedHost-1.0.0-win32-x64.zip` |
| Linux x64 | `SeedHost-1.0.0-linux-x64.tar.gz` |
| Checksums | `SHA256SUMS.txt` |

Extract the archive and run `SeedHost.exe` on Windows, or `./seedhost-launch.sh` on Linux. Also available through [seedhost.org/download](https://seedhost.org/download), Scoop, and package manifests in the repository.

## Upgrading to 1.0

- **Existing 0.9.x installs:** open **Settings → App → Check for updates**, then choose **Update & restart**. Updates are checked against SHA-256. Stop any running worlds first when prompted.
- **Manual installs:** replace the old Seed Hosting folder with the new download; your data stays in your Seed Hosting profile folder. Use **Settings → Storage → Change location…** if you want it on another drive.
- **Before updating:** keep a backup of any world you cannot afford to lose. The app refuses to move or replace data when it cannot verify the result.

## Thanks

Seed Hosting 1.0 is built for small groups of friends who want Minecraft servers without subscriptions or router headaches. Thank you to everyone testing the beta builds and sending feedback — here's to many worlds shared from here.

*Seed Hosting is an open-source project under the MIT license. Minecraft is a trademark of Mojang Studios; Seed Hosting is not affiliated with or endorsed by Mojang.*
