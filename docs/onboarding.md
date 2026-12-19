# Beginner setup and saved worlds

Open **Setup guide** in the sidebar at any time. A fresh profile with no world opens it automatically. It has five stages: **Your server**, **Public address**, **Memory**, **Friends** and **Done**.

The first stage always opens with four ways to start — whether it is your first world or another server via **New server…** (`Ctrl+N`): **Create a new world**, **Install a modpack**, **Use a server I already have** or **Join a friend's world**. Any saved uncreated draft stays filled in when you choose **Create a new world**. **Public address** and **Friends** are optional, and each has **Skip** (with **Undo skip**). **Set up later**, the ✕ button or Escape closes the guide while keeping non-secret drafts and the current stage. The stage rail ticks off stages that are actually configured, from backend state rather than visits. Closing the guide never starts a server.

## Home and your worlds

**Home** is your world library. With no world yet it shows **Your world starts here**, a **Create a server** button, an import link and a four-step getting-started checklist. With worlds, each card shows its state (**Running on this PC**, **Hosted by a friend**, **Stopped** or **Failed**) and its join address. The **Worlds** list in the sidebar switches between them; only one server can run at a time. Opening a world shows its seven tabs: **Overview**, **Console**, **Players**, **Mods**, **Backups**, **Sharing** (**Group**, **Addresses**) and **Settings** (**Server**, **Automation**, **Storage**). The address bubble in the world header copies the join address. Paths, IDs and ownership details are folded under **Overview → Technical details**, and direct PC-to-PC pairing is under **App settings → Advanced**.

## Create, import or join

**Create a new world** supports Vanilla, Fabric, Paper, Purpur, NeoForge and Forge. **Install a modpack** browses Modrinth modpacks or takes a local `.mrpack` file. The latest Minecraft release is pre-selected; older releases sit behind **Show older versions**. Memory starts at 2 GB and is refined on the Memory stage. There is no Java step: Seed Hosting reuses its own installed runtime, else a compatible Java already on the PC, else downloads Mojang's official runtime for that release into `<profile>/runtimes/` (SHA-1-pinned manifest, every file checked, installed atomically). Pressing **Create my world** records your agreement to the [Minecraft EULA](https://www.minecraft.net/en-us/eula), stated beside the button. SeedHost checks official metadata and downloads before adopting a separate managed copy with its own ownership record and first snapshot. Unsupported server layouts are refused rather than silently running unchecked setup code. Java is never installed system-wide. Checksums verify download integrity, not that executable code is harmless.

**Import** supports existing stopped server folders and `.zip` files, including Forge/NeoForge/modpacks. Pick a `.zip` or any file inside a server folder (dragging one onto Home also works); SeedHost finds the server root itself. Confirm the original server is stopped. The original stays untouched, and setup never replaces an already configured world or changes its lineage: a new server is added as its own entry in Home and the Worlds list, where you can switch between servers or delete one.

**Join a friend's world** moves you to the Friends stage, where you sign in and accept the invitation your friend sent by username. Friendships and hosting invitations are separate: being friends shares nothing until someone invites you to a hosting group.

The **Memory** stage shows the memory already saved during creation. Java selection is tucked inside **Advanced: Java and custom arguments**; it can discover Java or open a native executable picker. Selecting a file asks permission to run its bounded `-version` probe without a shell. Simple setup updates Java and RAM while preserving existing command/argument files. Import only guesses the launch command for a plain, unambiguous server JAR layout; scripts, several candidate JARs and unknown modpack commands need **Advanced launch settings**. Preserve `@` argument files and the pack's documented Java requirements. Creation checks the selected release's minimum Java version; RAM must leave room for the OS and players' clients.

The memory slider ends at this PC's physical memory (`getState().system.totalMemoryMiB`, rounded down to 512 MiB), and presets above it are unavailable. Its track is coloured by zone: **too little** (amber) below 2 GB, **recommended** (green) up to about half of this PC's memory, and **too much** (red) above that, which would starve the PC and your own game. A label under the slider names the zone, and the help text gives the recommended range for this PC. The app independently refuses `createServer`, `createServerFromMrpack` and `configureSimpleProfile` with more memory than the PC has, before anything changes. A modpack world starts with 4 GB, or this PC's memory if that is less. **Settings → Server → Memory allocation** uses the same limit and zones. Without a reading (an older app version) the sliders keep their previous range and plain track.

Choose **Start server** only after reviewing/trusting the saved executable, server JARs and mods. **Stop server** waits for the server's clean save and captures a local backup. Public access, firewall/router changes and startup services are not automatic.

## Friends, addresses and keeping a group online

Friends are added by username on the **Friends** page, and requests are answered there (or inside the setup guide's Friends stage). A **hosting group** lets friends take turns hosting one world: make it from a world's **Sharing → Group** page or with **New group** on Friends, then invite people who are already your friends. Only invited members can host or read the world's files.

**Public address** (optional) uses [playit.gg](https://playit.gg) so friends can join from anywhere without a VPN or router changes. Set it up once on this PC from the setup guide or **Sharing → Addresses**, and every world gets its own address automatically. Bedrock players can join through Geyser and Floodgate with one switch; see [Bedrock players](bedrock.md).

**Keep this group online** (Sharing → Group) is for a PC that stays on, such as a mini PC. It keeps the group's one address up and stores the world between hosts. **Address + hand-offs** never runs Minecraft there; **Address + server** also runs the world when nobody else hosts. Moving the job to another member's PC needs the owner's approval (the owner's own move does not). See [Keeping a hosting group online](always-on.md).

Everything remains opt-in; direct local hosting requires neither friends nor a third PC. SeedHost does not modify routers, firewalls or startup services; the opt-in **Start at login** switch only adds its own login item.

## Backups

Open a world and choose **Backups** to see the current revision and retained ancestors with size and file count. Up to three backups are kept per world (pinned ones included), and you can pin a backup, delete a single one, or copy backups to another drive. These are local snapshots, not independent backups or proof of remote storage.

To restore, stop hosting and hold local, reconciled ownership with no pending transfer or interrupted mod-install fence. Choose a retained revision and approve the native confirmation. SeedHost records a safety revision, restores into a new managed folder, and commits a new current revision without rewinding ownership generation/lineage. The previous execution folder remains intact; nothing launches automatically.

**Free up space** (in Backups or App settings → Storage) explicitly deletes old managed copies and keeps only the current revision plus two parents. Keep independent backups before cleanup; setup/history do not change that retention policy.

## Progress and errors

Progress lives in a separate bounded `onboarding.json`, not authoritative server state. It retains stage, dismissal/completion, skipped optional stages and name/loader/version/RAM drafts, not invitation codes or secrets. Completion requires an actual server and saved launch command. Existing configured profiles are not forced through fresh onboarding.

Unreadable optional metadata produces a scoped warning and is not silently overwritten. Server state, console, Stop and safe quit remain independent of broken setup/catalog metadata. Recover conflicting ownership only through its explicit controls, never by deleting databases or copying profile files. Group and address settings likewise remain separate from core ownership; a failed optional address is not permission to run another host.

## Verification boundaries

Automated tests, real Electron checks and disposable real-server smoke results are recorded separately in the verification documents. Socket/process fixtures are not Minecraft proof; protocol status responses are not gameplay login tests. The current release is 0.9.4-beta; see [UI-UX-HANDOFF](UI-UX-HANDOFF.md) and the per-area verification docs for what has actually been checked.

## Mods and plugins while creating

Choosing a loader that supports Modrinth adds an optional **Mods** (or **Plugins**) section: a searchable Modrinth list for the selected Minecraft version. **Add** marks a mod; after **Create my world** finishes, each picked mod is installed with its required dependencies and verified against Modrinth's checksums. A mod without a compatible file is skipped and named. More can be added later under the world's **Mods** tab.
