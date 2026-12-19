<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/seed-hosting-lockup-dark.png">
    <img src="docs/images/seed-hosting-lockup-light.png" alt="Seed Hosting" width="360">
  </picture>
</p>

<p align="center">
  <strong>Run a Minecraft server on your PC. Share it with friends.</strong><br>
  Same world, same address, no subscriptions. Free and open source.
</p>

<p align="center">
  <a href="https://seedhost.org">Website</a> ·
  <a href="https://seedhost.org/download">Download</a> ·
  <a href="https://seedhost.org/guides/">Guides</a> ·
  <a href="https://seedhost.org/tools/">Tools</a> ·
  <a href="https://seedhost.org/join">Join a group</a>
</p>

<p align="center">
  <a href="https://github.com/seedhost/seedhost/releases/latest"><img src="https://img.shields.io/github/v/release/seedhost/seedhost?label=release&color=2f9e66&style=flat-square" alt="Latest release"></a>
  <a href="https://github.com/seedhost/seedhost/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/seedhost/seedhost/ci.yml?branch=main&label=CI&style=flat-square" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2f9e66?style=flat-square" alt="License: MIT"></a>
  <a href="https://github.com/seedhost/seedhost/releases"><img src="https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20x64-57606a?style=flat-square" alt="Platforms"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/node-%3E%3D22.5-57606a?style=flat-square" alt="Node.js"></a>
</p>

> **Current release: 1.0.6** — unsigned portable builds for Windows x64 and Linux x64. Keep independent backups of worlds you care about.
>
> The app is called **Seed Hosting**. The repository, package, CLI, IPC channel and profile directory use the `seedhost` name.

---

## Highlights

### Host together

- **Take turns hosting one world.** Create a world on your PC, invite friends to a multi-host group, and hand off hosting with verified copies and fail-closed ownership. One PC hosts at a time — never two copies at once.
- **Keep the same address when you log off.** Put **Keep this group online** on an always-on device. It can store the world and forward one group address to whoever is hosting, or run the server itself when nobody else is.
- **Friends join from plain Minecraft.** No app is needed to play. Share the group address and players connect with their usual game version and client mods.

### Run and manage

- **Setup without guesswork.** Create checked Vanilla or Fabric servers with automatic SHA-1-verified Mojang Java downloads, or import stopped server folders, `.zip` archives and `.mrpack` modpacks. Original folders are never modified.
- **Snapshots that restore safely.** Automatic content-addressed SHA-256 snapshots when a world stops, with pinning, restore into a separate managed folder, and byte-exact rollback.
- **Mods and optimization.** Browse Modrinth with dependency resolution and SHA-512 checks, split server and client mods, export a client pack, and run hardware-aware **Optimize server** with a one-click Undo.
- **Public address and Bedrock players.** Optional playit.gg tunnels work without port forwarding. An optional **Let Bedrock players join** toggle installs checksum-verified Geyser and Floodgate with isolated per-world ports.

### A desktop app worth opening

- **Seed Hosting 1.0** brings twelve original pixel-art landscapes, the sprout icon and wordmark, a rebuilt Setup guide, light/dark/system themes, six accent colours and four backgrounds.
- **Storage on your terms.** A quick **Review space** action, Cache-only **Clear cache**, and **Change location…** to move worlds, backups and settings to another drive with every file verified before switching over.
- **Updates without fuss.** **Update & restart** downloads, verifies and reopens the app for you. While a world is running, it switches to **Download only**. Optional **Minimize when I start a server** and synced **UI hints** live in Settings.

## Download

Grab the latest portable build from **[seedhost.org/download](https://seedhost.org/download)** or **[GitHub Releases](https://github.com/seedhost/seedhost/releases/latest)**.

| Platform | Package | Get started |
| --- | --- | --- |
| **Windows x64** | `SeedHost-<version>-win32-x64.zip` | Extract and run `SeedHost.exe` |
| **Linux x64** | `SeedHost-<version>-linux-x64.tar.gz` | Extract and run `./seedhost-launch.sh` (or `./install-launcher.sh` for an app-menu entry) |
| **macOS** | Coming soon | [Follow releases](https://github.com/seedhost/seedhost/releases) |

**Windows with Scoop**

```powershell
scoop bucket add seedhost https://github.com/seedhost/scoop-bucket
scoop install seedhost
```

**Good to know**

- Builds are unsigned. If Windows shows a SmartScreen warning, choose **More info → Run anyway**.
- Linux builds need a desktop keyring such as GNOME Keyring and never fall back to plaintext key storage.
- Packaged builds update in-app from **Settings → App → Updates** after checking `SHA256SUMS.txt`.
- Other manifests (winget, Scoop, AUR), checksums and signing plans live in [`packaging/README.md`](packaging/README.md) and [`docs/code-signing.md`](docs/code-signing.md).

## Run from source

**Prerequisites:** Node.js 22.5+ with built-in `node:sqlite` (Node 24 or 26 recommended) and Git. Java is downloaded automatically when a world needs it; on Linux you also need a running Secret Service such as `gnome-libsecret`.

```sh
git clone https://github.com/seedhost/seedhost.git
cd seedhost

# Install dependencies without lifecycle scripts, then install Electron
npm ci --ignore-scripts
node node_modules/electron/install.js

# Type-check, build and run the headless core test suite
npm run test:core

# Launch the desktop app with a disposable profile
npm start -- --profile-root=/tmp/seedhost-dev
```

- Always pass `--profile-root=<absolute path>` while developing so a live profile is never touched. On Windows Git Bash, use `command node` if the `node` wrapper reports `stdin is not a tty`.
- `npm run typecheck`, `npm test`, `npm run package:windows`, `npm run package:linux` and the desktop QA scripts are listed in [`CONTRIBUTING.md`](CONTRIBUTING.md).
- On Linux, `npm run install:linux` adds Seed Hosting to your app menu and rebuilds automatically when sources change.

## Project layout

```text
seedhost/
├── apps/desktop/    Electron main process, preload bridge and sandboxed renderer
├── src/
│   ├── core/        Electron-free TypeScript core: ownership, snapshots, TLS, mods, relay, playit
│   ├── relay/       Headless seedhost-relay CLI for always-on devices
│   └── accounts/    Optional self-hosted account directory CLI
├── packaging/       winget, Scoop and AUR manifests, plus code-signing notes
├── tests/           Core, integration, security and Electron/Playwright UI suites
├── tools/           Test runner, packagers, desktop QA harnesses and release scripts
└── docs/            Architecture, feature guides, design system and release notes
```

New to the codebase? Start with **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — it maps the modules, the renderer/main/core boundary and every IPC step.

## Documentation

| | |
| --- | --- |
| **Using Seed Hosting** | [Setup guide](docs/onboarding.md) · [Always-on device](docs/always-on.md) · [Hosting groups & relay](docs/relay.md) · [Public addresses](docs/playit.md) · [Bedrock cross-play](docs/bedrock.md) · [Mods](docs/mod-browser.md) · [Accounts & friends](docs/accounts.md) |
| **Architecture & internals** | [Architecture](docs/ARCHITECTURE.md) · [Ownership durability](docs/ownership-durability.md) · [Snapshots](docs/snapshot-implementation.md) · [Transfers](docs/transfers.md) · [Pinned TLS](docs/transport-implementation.md) · [Game gateway](docs/game-gateway.md) · [Process launcher](docs/launcher-implementation.md) · [Renderer](docs/renderer.md) · [Application safety](docs/application-safety.md) |
| **Project** | [Contributing](CONTRIBUTING.md) · [UI/UX handoff](docs/UI-UX-HANDOFF.md) · [Security](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Changelog](CHANGELOG.md) · [1.0 release notes](docs/release-notes-1.0.md) |
| **Packaging** | [Manifests, checksums & signing](packaging/README.md) · [Code-signing policy](docs/code-signing.md) |

## Safety & limits

- **Fail closed on ownership.** Handing off a world fences the source device first. A network error or missing acknowledgment keeps it fenced until you retry the same offer — never copy, delete or reinitialize `ownership.sqlite` to unblock hosting.
- **Your originals stay untouched.** Importing copies a stopped server into a managed folder. Deleting a server never touches your imported folder, other worlds or external tunnels.
- **Local first and locked down.** The renderer has no Node access and talks only through sender-validated IPC. Private identities and service credentials are encrypted with the OS keystore. Direct listeners default to `127.0.0.1`, and Seed Hosting never edits your router, firewall or startup services; the opt-in **Start at login** switch only adds its own OS login item.
- **Verify with care.** Automated checks cover core logic, SQLite durability, pinned-TLS transfers, relay park/claim, Modrinth installs and disposable Vanilla/Fabric servers. They do not prove arbitrary modpack compatibility, authenticated gameplay, cross-household reachability or power-loss durability. Builds are unsigned; back up worlds you care about and only run server JARs and mods you trust.

## Contributing

Contributions are welcome — bug fixes, tests, docs, UX polish and platform fixes alike. Read [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), then pick an [open issue](https://github.com/seedhost/seedhost/issues) (try [`good first issue`](https://github.com/seedhost/seedhost/labels/good%20first%20issue)) or start a thread in [Discussions](https://github.com/seedhost/seedhost/discussions). Fork, branch, add tests, and open a pull request.

Report security vulnerabilities privately through [`SECURITY.md`](SECURITY.md).

## License

Source code is licensed under the **[MIT License](LICENSE)**. Bundled dependencies and downloaded Minecraft, mod and agent artifacts keep their own licenses.

Seed Hosting is not an official Minecraft product and is not approved by or associated with Mojang or Microsoft.
