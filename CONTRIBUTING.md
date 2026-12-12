# Contributing to SeedHost

Thank you for your interest in contributing to **SeedHost** (presented in the desktop app as **Seed Hosting**)! Whether you are reporting a bug, improving documentation, writing tests, polishing the UI, or working on the core engine, your help is appreciated.

Please take a moment to read our [Code of Conduct](CODE_OF_CONDUCT.md) and the guidelines below so your contribution lands smoothly.

---

## Table of Contents

- [Ways to Contribute](#ways-to-contribute)
- [Engineering Principles](#engineering-principles)
- [Development Setup](#development-setup)
- [Running Tests & Verification](#running-tests--verification)
- [Making Changes & Pull Requests](#making-changes--pull-requests)
- [Packaging & Release Maintainers](#packaging--release-maintainers)

---

## Ways to Contribute

- **Report bugs:** Use the [Bug Report template](https://github.com/envosloth/seedhost/issues/new?template=bug_report.yml). Never paste passwords, session tokens, private keys, or bearer invite codes into public issues.
- **Suggest features or UX improvements:** Use the [Feature Request template](https://github.com/envosloth/seedhost/issues/new?template=feature_request.yml) or open a thread in [GitHub Discussions](https://github.com/envosloth/seedhost/discussions).
- **Tackle an issue:** Look for [`good first issue`](https://github.com/envosloth/seedhost/labels/good%20first%20issue) and [`help wanted`](https://github.com/envosloth/seedhost/labels/help%20wanted) labels.
- **Improve docs & tests:** Clarifying setup steps, improving architecture docs, or adding regression tests for edge cases are some of the highest-impact contributions you can make.
- **Report security vulnerabilities privately:** See [SECURITY.md](SECURITY.md) — **do not** open a public issue for security bugs.

---

## Engineering Principles

SeedHost manages people's Minecraft worlds and handles peer-to-peer cryptographic trust. Every change should uphold these non-negotiable invariants:

1. **Test-first (RED/GREEN TDD) & honest verification:** Write a failing test before fixing a bug or adding behavior, and report the actual commands you ran and what they proved. Process or socket fixtures are **not** Minecraft gameplay proof — always state the real verification boundary.
2. **Strict core / desktop separation:**
   - `src/core/` must stay **100% independent of Electron** (portable TypeScript + Node built-ins + `selfsigned`).
   - The Electron renderer (`apps/desktop/*.js`) has **zero Node.js access** and must only communicate through `window.seedhost.call(method, payload)`.
   - Every IPC method must be allowlisted in `apps/desktop/preload.cts` **and** strictly validated (sender URL, WebContents ID, main-frame check, exact payload schema) in `src/core/ipc-policy.ts`.
3. **Fail closed on uncertain ownership:** Never weaken ownership fencing, skip SQLite durability checks, or auto-recover uncertain states silently. Preserve world revisions and never overwrite or mutate a user's original imported folder.
4. **Loopback-only tests & isolated profiles:** Automated tests must bind loopback (`127.0.0.1`) only, write only to disposable scratch directories (`TMPDIR`), and **never** touch a real `%APPDATA%/SeedHost` or `~/.config/SeedHost` profile.
5. **No silent OS or network modifications:** Never alter a user's router, firewall, or OS startup settings. Optional features (playit.gg, Bedrock cross-play, Keep this group online, relays) must stay opt-in and off by default unless explicitly triggered by the user.

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before making structural changes, and [docs/UI-UX-HANDOFF.md](docs/UI-UX-HANDOFF.md) before making UI/UX or CSS changes.

---

## Development Setup

### Prerequisites

- **Node.js 22.5+** with built-in `node:sqlite` (Node 24 or 26 recommended).
- **Git**
- **Linux desktop contributors:** A running OS Secret Service (`gnome-libsecret`), because Electron `safeStorage` refuses to fall back to plaintext key storage.

### Clone and Install

```sh
git clone https://github.com/<your-username>/seedhost.git
cd seedhost

# Install packages without lifecycle scripts, then install Electron's binary explicitly
npm ci --ignore-scripts
node node_modules/electron/install.js
```

> [!TIP]
> On Windows Git Bash, if Node reports `stdin is not a tty`, invoke `command node` instead of `node`.

### Running the Desktop App Safely

Always isolate development runs from your personal worlds by passing `--profile-root`:

```sh
npm start -- --profile-root=/absolute/path/to/scratch-profile
```

On Linux, if Electron does not auto-detect your Secret Service (for example on Hyprland/Wayland), pass `--password-store=gnome-libsecret`:

```sh
npm run build
npx electron --password-store=gnome-libsecret dist/apps/desktop/main.js --profile-root=/tmp/seedhost-dev
```

---

## Running Tests & Verification

### Fast Day-to-Day Commands (Headless)

```sh
# Type-check without emitting files
npm run typecheck

# Compile TypeScript (src/, apps/, tests/, tools/) into dist/
npm run build

# Run the full headless core & integration test suite (same suite CI runs)
npm run test:core
```

### Running a Single Test File

After `npm run build`, run any individual test with Node's built-in test runner:

```sh
# Pure ESM test in tests/
node --test tests/bedrock.test.mjs

# Compiled TypeScript test in dist/tests/
node --test dist/tests/ownership.test.js
```

> [!NOTE]
> If a test requires a scratch root, `npm run test:core` and `npm test` automatically provision a disposable `TMPDIR` when unset. When running a single test directly with `node --test`, export `TMPDIR` to a temporary scratch folder if needed (e.g. `TMPDIR=/tmp/seedhost-scratch node --test tests/accounts.test.mjs`). Some port-preflight tests bind Minecraft's default port `25565`; stop any local server using `25565` if those tests report `EADDRINUSE`.

### Full & Headed Electron QA Suites

```sh
# Full test suite (core + headed Electron & Playwright renderer tests)
npm test

# Targeted visible desktop QA flows (open real Electron windows against scratch profiles)
npm run check:desktop
npm run check:handoff
npm run check:relay
npm run check:mods
npm run check:browser-friends
npm run check:mod-recovery
npm run check:onboarding
npm run check:playit
npm run check:library
```

> [!NOTE]
> `npm test` includes `tests/application-desktop.test.ts`, which launches a headed Electron window and holds it briefly for visual verification, as well as Playwright-driven renderer tests. For fast iteration on core logic, use `npm run test:core` or run targeted test files.

### Opt-In Live Tests (Real Java / Modrinth / Minecraft)

Live upstream tests are skipped by default so offline and CI runs remain fast and deterministic:

```sh
# Real disposable Vanilla/Fabric server checks (requires approved Java + explicit EULA env vars)
npm run check:server-create
npm run check:minecraft

# Opt-in live integration suites
SEEDHOST_SETUP_LIVE_JAVA=/path/to/java node --test tests/server-setup-live.test.mjs
SEEDHOST_LIVE_FABRIC_MODS=1 node --test tests/fabric-live-mods.test.mjs
SEEDHOST_LIVE_VERSION_SWITCH=1 node --test tests/version-switch-live.test.mjs
```

---

## Making Changes & Pull Requests

### Branching & Commit Style

- Branch from `main` using a descriptive prefix:
  - `feat/<short-name>`
  - `fix/<short-name>`
  - `docs/<short-name>`
  - `refactor/<short-name>`
  - `test/<short-name>`
- Follow [Conventional Commits](https://www.conventionalcommits.org/) matching repository history:
  - `feat(desktop): add keyboard shortcut for console clear`
  - `fix(keep-online): shorten Linux playit UNIX socket path`
  - `docs: clarify backup retention rules`

### Adding or Changing an IPC Method

When exposing a new backend capability to the renderer, update all five places together and add a policy test:

1. Core implementation in `src/core/` (Electron-free, with unit tests).
2. Strict payload & sender validation in `src/core/ipc-policy.ts` (and `src/core/server-dashboard-policy.ts` if dashboard-scoped).
3. Method allowlist in `apps/desktop/preload.cts`.
4. Handler wiring in `apps/desktop/main.ts` and a plain-English `busyLabels` entry (tested for every operation).
5. UI call via `window.seedhost.call(...)` in `apps/desktop/` (see [docs/UI-UX-HANDOFF.md](docs/UI-UX-HANDOFF.md) for visual QA & screenshot guidelines).

### Pull Request Checklist

Before opening your PR, please verify:

- [ ] `npm run typecheck` passes with zero errors.
- [ ] `npm run test:core` passes (and targeted UI/desktop checks pass if you touched `apps/desktop/`).
- [ ] New behavior or bug fixes include RED/GREEN regression tests.
- [ ] User-facing or architectural changes include corresponding doc updates in `docs/` or `README.md`.
- [ ] No hardcoded personal paths, secrets, `.test-data/`, or unrelated edits are included.
- [ ] Your PR description clearly explains **what changed**, **why**, and the **exact verification commands** you ran.

---

## Packaging & Release Maintainers

Unsigned local packages can be built and verified with:

```sh
# Windows portable build (outputs under release/alpha-*)
npm run package:windows

# Linux x64 portable build (outputs under release/alpha-linux-*)
npm run package:linux

# Produce release archives and SHA256SUMS.txt consumed by the in-app updater
node tools/package-release.mjs
```

To verify a packaged Windows executable end-to-end with two real app instances:

```sh
node tools/desktop-handoff-check.mjs --packaged="C:/absolute/path/to/SeedHost.exe"
```

Keep the Windows ZIP top-level directory named `SeedHost-win32-x64` (and Linux `.tar.gz` top-level directory `SeedHost-linux-x64`) so the in-app updater can locate and verify payloads.
