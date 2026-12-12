# SeedHost Architecture

This document gives contributors a concise map of the SeedHost codebase, its security boundaries, and how data and authority flow across processes.

---

## High-Level Architecture

SeedHost enforces a strict separation between the **sandboxed UI renderer**, the **Electron main process**, and the **portable TypeScript core** (`src/core/`):

```mermaid
flowchart TB
    subgraph Renderer["Sandboxed Renderer (apps/desktop/*.html, *.css, *.js)"]
        UI["Operate UI, Setup Guide, Console, Mods, Friends, Settings\n(No Node.js access; communicates only via window.seedhost.call)"]
    end

    subgraph Preload["Preload Bridge (apps/desktop/preload.cts)"]
        Bridge["contextBridge allowlist (seedhost:call, seedhost:event, pathForFile)"]
    end

    subgraph Main["Electron Main Process (apps/desktop/main.ts)"]
        Policy["IPC Policy Gate (src/core/ipc-policy.ts)\nSender URL, WebContents ID, Main-Frame & Schema Validation"]
        Dialogs["Native Dialogs, Tray, Window Chrome, safeStorage Vault"]
    end

    subgraph Core["Portable TypeScript Core (src/core/ — Zero Electron Imports)"]
        App["SeedHostApplication (application.ts)"]
        Ledger["SQLite Ownership Ledger (ownership.ts)"]
        Snaps["Content-Addressed Snapshots (snapshots.ts, transfers.ts)"]
        Launcher["Server Setup, Java & Process Launcher (server-setup.ts, launcher.ts)"]
        Mods["Modrinth, Bedrock & Optimize (modrinth.ts, bedrock.ts, optimize-service.ts)"]
        Net["Mutual Pinned-TLS Transport, Relay & Keep-Online\n(peer-transport.ts, relay.ts, keep-online-service.ts, game-gateway.ts)"]
        Ext["Accounts, Playit.gg & Updater (accounts.ts, playit.ts, updater.ts)"]
    end

    subgraph Storage["Isolated Local Profile (%APPDATA%/SeedHost or --profile-root)"]
        DB["ownership.sqlite + state.json"]
        Store["SHA-256 Object Store & Managed Server Copies"]
        Secrets["OS-Encrypted Identity & Credentials"]
    end

    UI --> Bridge --> Policy --> Main
    Main --> App
    Main --> Dialogs
    App --> Ledger & Snaps & Launcher & Mods & Net & Ext
    Ledger --> DB
    Snaps --> Store
    Dialogs --> Secrets
```

---

## Directory & Module Map

### `src/core/` — Portable Core (Electron-Free)

Everything in `src/core/` runs on standard Node.js (22.5+ with built-in `node:sqlite`) and `selfsigned`, with **zero imports from `electron`**. This makes it fast to unit-test headlessly and reusable from the headless relay and account CLIs.

| Subsystem | Key Files | Responsibility |
| --- | --- | --- |
| **Application & State** | `application.ts`, `saved-state.ts`, `settings.ts`, `hosting-prefs.ts`, `onboarding.ts`, `paths.ts`, `app-version.ts` | Single-operation locking, multi-server library state validation (`state.json`), onboarding progress, and safe path containment. |
| **Ownership & Snapshots** | `ownership.ts`, `snapshots.ts`, `transfers.ts`, `storage-cleanup.ts`, `backup-mirror.ts`, `backup-notes.ts`, `recovery-journal.ts`, `server-location.ts` | SQLite ownership ledger (`PRAGMA journal_mode=DELETE`, `synchronous=EXTRA`, `BEGIN IMMEDIATE`), fail-closed fencing, SHA-256 content-addressed snapshots, delta transfers, and guided storage cleanup. |
| **Server Setup & Runtime** | `server-setup.ts`, `launcher.ts`, `java-arguments.ts`, `java-aot.ts`, `fabric-loader.ts`, `server-upgrade.ts`, `server-zip.ts`, `zip.ts`, `mrpack.ts`, `port-preflight.ts`, `process-image.ts` | Official Vanilla/Fabric creation, Mojang SHA-1-verified Java runtime management, folder/`.zip`/`.mrpack` import, version switching, and graceful process start/stop. |
| **Operations, Mods & Bedrock** | `modrinth.ts`, `mods.ts`, `mod-install.ts`, `mod-index.ts`, `mod-guard.ts`, `mod-preflight.ts`, `mod-safety.ts`, `mod-transaction.ts`, `bedrock.ts`, `bedrock-tunnel.ts`, `server-optimize.ts`, `optimize-service.ts`, `memory-advice.ts`, `server-properties.ts`, `server-files.ts`, `windows-server-writer.ts`, `server-scheduler.ts`, `server-metrics.ts`, `tick-health.ts`, `player-admin.ts`, `player-heads.ts`, `crash-reports.ts`, `server-icon.ts`, `windows-probe.ts` | Modrinth catalog/dependency resolution with SHA-512 verification and transactional rollback, Geyser + Floodgate Bedrock cross-play, hardware-aware server optimization with Undo, live performance/tick metrics, player admin, and safe config editing. |
| **Peer Transport, Relay & Keep-Online** | `peer-transport.ts`, `relay.ts`, `relay-client.ts`, `relay-friends-store.ts`, `invites.ts`, `always-on.ts`, `keep-online.ts`, `keep-online-service.ts`, `game-gateway.ts`, `game-gateway-config.ts`, `directory-relay.ts`, `endpoints.ts`, `network-info.ts`, `host-stats.ts`, `accept-failure.ts` | EC P-256 mutual certificate-pinned TLS transport (`SeedHost/1` preface, length-prefixed JSON frames), group relay authority, crash-safe group home migration (`moving` → `movedTo`), and player TCP forwarding. |
| **Accounts, Playit & Updater** | `accounts.ts`, `account-integration.ts`, `account-profile.ts`, `account-service-config.ts`, `playit.ts`, `playit-network.ts`, `playit-cleanup.ts`, `public-address.ts`, `group-address.ts`, `minecraft-status.ts`, `updater.ts`, `identity-store.ts` | Local username directory client/server, verified playit.gg agent lifecycle & tunnel management, Minecraft server list ping, and SHA-256-verified self-updater for Windows/Linux releases and Linux source checkouts. |
| **IPC Validation Policy** | `ipc-policy.ts`, `server-dashboard-policy.ts` | Pure, unit-testable validation of every renderer IPC call before Electron's main process executes it. |

### `apps/desktop/` — Electron Desktop App

- **`main.ts` & `menu.ts`**: Bootstraps the frameless `BrowserWindow`, tray icon, OS-encrypted `safeStorage` identity vault, native file/folder pickers (returning opaque one-time tokens so the renderer never sends raw arbitrary paths), and safe-quit guards.
- **`preload.cts`**: Minimal CommonJS preload exposing only `window.seedhost = Object.freeze({ call, pathForFile, onEvent })` with a strict method allowlist.
- **`group-helpers.ts`, `friend-alerts.ts`, `keep-online-alerts.ts`, `inline-consent.ts`**: Main-process desktop coordinators for per-world group helpers, notifications, and inline confirmations.
- **`index.html`, `renderer.js`, `dashboard.js`, `accounts.js`, `hosting.js`, `bedrock.js`, `mod-picker.js`, `optimize.js`, `performance.js`, `playit.js`, `profiles.js`, `storage.js`, `*.css`**: Zero-framework, zero-external-CDN vanilla HTML/CSS/JS renderer with a strict CSP, inline SVG icon sprite, and local-storage appearance preferences.

### `src/relay/` & `src/accounts/` — Headless CLIs

- `src/relay/cli.ts` (`seedhost-relay`): Runs a headless group relay / always-on storage node.
- `src/accounts/cli.ts`: Runs a self-hosted local account directory for username-based friend requests and invitation delivery.

### `tests/` & `tools/`

- **`tests/`**: ~298 test files using Node's native `node:test` runner — TypeScript tests (`*.test.ts`, compiled to `dist/tests/*.test.js`) and ESM tests (`*.test.mjs`) spanning core logic, security boundaries, SQLite durability, mutual TLS, and Electron/Playwright UI suites.
- **`tools/`**: `run-tests.mjs` (bounded-concurrency canonical test runner), visible Electron QA scripts (`desktop-*-check.mjs`), Windows/Linux packagers (`package-windows.mjs`, `package-linux.mjs`, `package-release.mjs`), and Linux desktop launcher installer (`install-linux-launcher.sh`).

---

## Key Safety Invariants

Contributors should keep these invariants front of mind:

1. **Single-owner fail-closed custody:** An `OwnershipLedger` transitions explicitly (`owned` → `hosting` / `offered` → `transferred`, or `uncertain` on unexpected exit). Network errors or lost acknowledgments **never** auto-rollback a pending handoff; retrying resends the exact same offer idempotently.
2. **Managed copies are isolated from user sources:** Importing a folder or `.zip` copies into `<profile>/managed/servers/<id>` and never modifies the original directory.
3. **Zero-trust renderer boundary:** The renderer is treated as untrusted input. `ipc-policy.ts` verifies `senderUrl`, `senderId`, `isMainFrame === true`, exact allowed object keys, and bounded types on every call. File/folder picks stay in main-process one-time token maps (`pickedServerFolders`, `pickedServerZips`, `pickedLocations`).
4. **Mutual certificate pinning:** Direct peers, relays, and account directories authenticate via 64-hex-character SHA-256 hashes of raw DER X.509 certificates over TLS 1.2+ — never by trusting unpinned hostnames or JSON tokens alone.
5. **Checksum-verified downloads before mutation:** Java runtimes (SHA-1), Modrinth mods (SHA-512), GeyserMC builds (SHA-256), playit.gg agents (SHA-256), and app updates (`SHA256SUMS.txt`) are downloaded to staging and verified before modifying managed directories.

---

## Walkthrough: Adding a New Feature

Suppose you want to add a new server operation exposed in the desktop UI:

1. **Implement & test in `src/core/`:** Add pure TypeScript logic (no Electron imports) and write failing tests first in `tests/`. Run `npm run build && node --test tests/<your-test>.test.mjs`.
2. **Validate the IPC contract in `src/core/ipc-policy.ts`:** Add the method name to `METHODS` (and `NO_PAYLOAD` if argument-free) and validate exact payload keys/types. Add policy tests in `tests/ipc-policy.test.ts` or a dedicated test file.
3. **Allowlist in `apps/desktop/preload.cts`:** Add the exact method name to the `methods` set.
4. **Wire in `apps/desktop/main.ts`:** Handle the method inside the `seedhost:call` switch (under `app`'s operation lock if mutating server state, and using native dialogs / opaque tokens for any OS paths).
5. **Build the UI in `apps/desktop/`:** Call `window.seedhost.call('yourMethod', payload)`, respect busy/loading indicators, and avoid adding external fonts/scripts that violate CSP.
6. **Verify:** Run `npm run typecheck`, `npm run test:core`, and relevant renderer/desktop checks.

---

## Deep-Dive Specifications

- [UI/UX & contributor handoff](UI-UX-HANDOFF.md)
- [Design system reference](redesign/design-system.md)
- [Ownership durability (SQLite)](ownership-durability.md)
- [Snapshot implementation](snapshot-implementation.md)
- [Transfer protocol & bounds](transfers.md)
- [Peer TLS transport](transport-implementation.md)
- [Process launcher implementation](launcher-implementation.md)
- [Application safety boundaries](application-safety.md)
- [Desktop renderer architecture](renderer.md)
- [Keeping a hosting group online](always-on.md)
- [Hosting relay & invitations](relay.md)
- [Game gateway forwarding](game-gateway.md)
- [Local accounts & directory](accounts.md)
- [Public addresses (playit.gg)](playit.md)
- [Bedrock players (Geyser + Floodgate)](bedrock.md)
- [Mod browser & transactional installs](mod-browser.md)
