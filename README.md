# SeedHost

> **Local-first Minecraft server manager & shared group hosting — run servers on your own PC, take turns hosting with friends, and keep worlds safe with verified snapshots and fail-closed ownership.**

**Website: [seedhost.org](https://seedhost.org)** · [Download](https://seedhost.org/download) · [Join a Group](https://seedhost.org/join) · [Free Server Calculators](https://seedhost.org/tools/) · [Guides](https://seedhost.org/guides/)

[![Website](https://img.shields.io/badge/website-seedhost.org-4de094.svg)](https://seedhost.org)
[![CI](https://github.com/seedhost/seedhost/actions/workflows/ci.yml/badge.svg)](https://github.com/seedhost/seedhost/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/seedhost/seedhost?include_prereleases&label=release)](https://github.com/seedhost/seedhost/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.5-339933.svg)](package.json)
[![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20x64-informational.svg)](https://github.com/seedhost/seedhost/releases)

The desktop app is presented as **Seed Hosting**; the repository, package, executables, relay CLI, IPC channel, and profile directory use the `seedhost` name.

> [!NOTE]
> **Beta status (`0.9.7-beta`):** SeedHost ships unsigned portable builds for Windows and Linux x64 and is under active development. Always keep independent backups of important worlds. See [Safety boundaries & current limits](#safety-boundaries--current-limits) for what is and is not verified.

---

## Why SeedHost?

Running a private Minecraft server with friends usually forces a trade-off: pay monthly for a 24/7 host, or tie the world to one person's computer. SeedHost gives your friend group a local-first alternative:

- **No mandatory cloud storage or subscription** — worlds live on your own PCs.
- **No accidental split-brain worlds** — a SQLite ownership ledger and content-addressed SHA-256 snapshots ensure only one PC holds hosting authority at a time.
- **Zero router or firewall fiddling** — optional [playit.gg](https://playit.gg) integration provides a stable public join address, and optional **Keep this group online** lets any spare or mini PC store the world and route players even when everyone else is offline.

---

## Key Features

| Area | What SeedHost provides |
| --- | --- |
| **Server Setup & Multi-World Library** | Create checked official **Vanilla** or **Fabric** servers with automatic SHA-1-verified Mojang Java runtime downloads, or import existing stopped server folders, `.zip` archives, and `.mrpack` modpacks without modifying the original files. Manage multiple independent worlds on one PC. |
| **Verified Snapshots & Explicit Handoff** | Content-addressed SHA-256 world backups with incremental reuse, confirmed restore into a separate managed folder, per-backup pinning/deletion, and guided **Free up space** storage cleanup. Replicate snapshots or hand off hosting explicitly over mutual certificate-pinned TLS. |
| **Hosting Groups & Keep Online** | Invite friends by username (via an account directory) or single-use invite codes to share a world. Flip **Keep this group online** on a spare PC in either **Address + hand-offs** mode (stores the world and keeps one group address active) or **Address + server** mode (also runs the server whenever nobody else is hosting), with crash-safe group migration. |
| **Public Addresses & Bedrock Cross-Play** | Optional one-click **playit.gg** tunnel management (official agent, SHA-256 checked, OS-encrypted credentials) with Minecraft status ping verification. Optional **Let Bedrock players join** toggle installs checksum-verified **Geyser + Floodgate** on Paper, Purpur, Fabric, or NeoForge with isolated per-world UDP ports. |
| **Mods, Optimization & Operations** | Built-in **Modrinth** browser with dependency resolution, SHA-512 verification, server vs. client pack split, and client pack export. One-click hardware-aware **Optimize server** (JVM flags, `server.properties`, performance mods, optional Vanilla → Fabric switch, and byte-exact **Undo**). Live Console, Performance monitor, and Players tab (online + offline OP, Ban, Whitelist). |
| **Cross-Platform & Self-Updating** | Unsigned portable builds for **Windows x64** (`.zip`) and **Linux x64** (`.tar.gz` + desktop launcher), with SHA-256-verified in-app updates from [GitHub Releases](https://github.com/seedhost/seedhost/releases). |

---

## Download & Install (Users)

Download the latest portable release from [seedhost.org/download](https://seedhost.org/download) or the [GitHub Releases](https://github.com/seedhost/seedhost/releases) page:

- **Windows x64:** Extract `SeedHost-<version>-win32-x64.zip` and run `SeedHost.exe` — or install via [Scoop](https://github.com/seedhost/scoop-bucket):
  ```powershell
  scoop bucket add seedhost https://github.com/seedhost/scoop-bucket
  scoop install seedhost
  ```
- **Linux x64:** Extract `SeedHost-<version>-linux-x64.tar.gz` and run `./seedhost-launch.sh` (or `./install-launcher.sh` to add SeedHost to your app menu). Linux builds require a desktop Secret Service (e.g. `gnome-keyring` / `libsecret`); SeedHost refuses plaintext key storage.
- **Package manifests (`winget`, Scoop, AUR) & code-signing policy:** See [`packaging/README.md`](packaging/README.md) and [`docs/code-signing.md`](docs/code-signing.md).

Packaged builds can update themselves in-app under **Settings → App → Updates** after verifying `SHA256SUMS.txt`.

---

## Quick Start (Run from Source)

### Prerequisites

- **Node.js 22.5+** with built-in `node:sqlite` (Node 24 or 26 recommended; Electron embeds Node 24).
- **Java is not required up front** — when creating a world, SeedHost reuses a compatible Java installation or automatically downloads Mojang's official SHA-1-verified runtime into its profile folder.
- **Linux:** A running OS Secret Service (`gnome-libsecret`), since private identity storage refuses to fall back to plaintext.

### Install, Build, Test & Run

```sh
git clone https://github.com/seedhost/seedhost.git
cd seedhost

# Install dependencies without auto-running postinstall scripts, then install Electron
npm ci --ignore-scripts
node node_modules/electron/install.js

# Type-check, build, and run the headless core test suite
npm run test:core

# Launch the desktop app with an isolated development profile (recommended)
npm start -- --profile-root=/path/to/scratch-profile
```

> [!TIP]
> Always pass `--profile-root=<absolute path>` during development so you never touch a live `%APPDATA%/SeedHost` (Windows) or `~/.config/SeedHost` (Linux) profile. On Windows Git Bash, use `command node` if its wrapper reports `stdin is not a tty`.

**Linux source launcher:** `npm run install:linux` adds SeedHost to your app menu (and `~/Desktop` if present) and rebuilds automatically when sources change.

---

## Project Layout

```text
seedhost/
├── apps/desktop/     # Electron main process, narrow preload bridge, sandboxed renderer UI
├── src/
│   ├── core/         # Portable TypeScript core (Electron-free): ownership, snapshots, TLS, mods, relay, playit
│   ├── relay/        # Headless `seedhost-relay` CLI for always-on storage & group authority
│   └── accounts/     # Optional self-hosted account directory CLI
├── tests/            # Unit, integration, security, and Electron/Playwright UI test suites (~298 files)
├── tools/            # Test runner, desktop QA harnesses, Windows/Linux packagers & release scripts
└── docs/             # Architecture guide, protocol specs, feature docs, and release notes
```

For a detailed map of modules, IPC boundaries, and how to add a feature, read **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

---

## Documentation

### Contributors & Architecture
- **[Contributing Guide](CONTRIBUTING.md)** — dev setup, test commands, PR workflow, and engineering principles
- **[UI/UX & Contributor Handoff](docs/UI-UX-HANDOFF.md)** — design system ("calm greenhouse"), standing UI/UX rules, visual QA workflow, and open UI/UX roadmap
- **[Architecture Guide](docs/ARCHITECTURE.md)** — module map, renderer/main/core boundary, and IPC walkthrough
- **[Security Policy](SECURITY.md)** — threat model, security boundaries, and private vulnerability reporting
- **[Code of Conduct](CODE_OF_CONDUCT.md)** — community standards
- **[Changelog](CHANGELOG.md)** — full version history

### Features & Technical Specifications
- **User guides:** [Beginner setup & onboarding](docs/onboarding.md) · [Keeping a group online](docs/always-on.md) · [Hosting groups & relay](docs/relay.md) · [Public addresses (playit.gg)](docs/playit.md) · [Bedrock players (Geyser + Floodgate)](docs/bedrock.md) · [Mod browser](docs/mod-browser.md) · [Accounts & friends](docs/accounts.md)
- **Core internals:** [Ownership durability (SQLite)](docs/ownership-durability.md) · [Snapshots](docs/snapshot-implementation.md) · [Transfers](docs/transfers.md) · [Mutual pinned-TLS transport](docs/transport-implementation.md) · [Game gateway](docs/game-gateway.md) · [Process launcher](docs/launcher-implementation.md) · [Desktop renderer](docs/renderer.md) · [Application safety](docs/application-safety.md)

---

## Safety Boundaries & Current Limits

SeedHost is designed to fail closed rather than silently corrupt a world or allow double-hosting:

- **Explicit ownership fencing:** Handing off a world fences the source device before transfer. An explicit decline cancels the offer; a network error or missing acknowledgment keeps the source fenced until you retry the same offer. Never copy, delete, or reinitialize `ownership.sqlite` to unblock hosting.
- **Original folders stay untouched:** Importing a server copies a stopped server into a separate managed directory. Deleting a server from SeedHost never touches your original imported folder, other servers, or external tunnels.
- **Sandboxed renderer & encrypted identity:** The Electron renderer has no Node access and communicates only through sender/frame-validated IPC (`src/core/ipc-policy.ts`). Private TLS identities and playit/account credentials are encrypted with Electron `safeStorage`.
- **No silent OS changes:** SeedHost never modifies your router, firewall, or system startup entries. Direct peer listeners default to `127.0.0.1` only.
- **Beta verification scope:** Automated checks cover core logic, SQLite durability, mutual pinned-TLS transfers, relay park/claim, Modrinth installation, and disposable real Vanilla/Fabric JVM servers. They do **not** prove arbitrary modpack compatibility, authenticated player gameplay, cross-household network reachability, or hardware power-loss durability. Keep independent backups and only run server JARs and mods you trust.

---

## Contributing

Contributions are warmly welcomed — whether you are fixing a bug, improving documentation, adding tests, polishing UX, or helping with Linux/Windows compatibility!

1. Read **[CONTRIBUTING.md](CONTRIBUTING.md)** and **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.
2. Browse [open issues](https://github.com/seedhost/seedhost/issues) (look for [`good first issue`](https://github.com/seedhost/seedhost/labels/good%20first%20issue) or [`help wanted`](https://github.com/seedhost/seedhost/labels/help%20wanted)) or start a conversation in [Discussions](https://github.com/seedhost/seedhost/discussions).
3. Fork the repo, create a branch, write tests for your change, and open a pull request!

---

## License

Source code is licensed under the **[MIT License](LICENSE)**. Bundled dependencies and downloaded Minecraft/mod/agent artifacts retain their respective licenses.
