# Security Policy

## Supported Versions

SeedHost is currently in active beta development. Security fixes are applied to `main` and shipped in the latest `0.9.x-beta` release.

| Version | Supported |
| --- | --- |
| `0.9.x-beta` (latest on `main`) | Yes |
| `< 0.9.0` | No — please upgrade to the latest release |

---

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues or discussions.**

Instead, report vulnerabilities privately through GitHub Security Advisories:

- **[Report a vulnerability privately](https://github.com/envosloth/seedhost/security/advisories/new)**

Please include:

- A clear description of the vulnerability and its potential impact.
- Step-by-step reproduction instructions or a minimal proof of concept (against disposable local scratch profiles — never test against other people's worlds or services).
- Affected version(s), OS, and any relevant logs (redacting personal secrets, tokens, or invite codes).

You can expect an initial acknowledgment within a few days, followed by a status update once the issue is reproduced and triaged.

---

## Security Model & Scope

SeedHost treats peer networks, downloaded archives, and the Electron renderer process as untrusted boundaries. Reports are especially valuable in these areas:

- **Renderer / IPC isolation:** Bypassing `src/core/ipc-policy.ts`, frame/sender validation, CSP, or `preload.cts` allowlists to reach Node.js APIs or arbitrary filesystem/process execution.
- **Cryptographic transport & authentication:** Bypassing mutual SHA-256 DER certificate pinning (`src/core/peer-transport.ts`), relay/group authorization, account directory session binding, or single-use invitation validation.
- **Ownership & state integrity:** Causing unauthorized ownership takeover, double-hosting, or bypassing fail-closed fencing in `src/core/ownership.ts` or group migration (`src/core/keep-online-service.ts`).
- **Filesystem & download containment:** Path traversal, symlink/junction escapes, or checksum bypasses in `.zip`/`.mrpack` imports, Modrinth/GeyserMC downloads, snapshot extraction, managed file edits, or the in-app updater (`src/core/updater.ts`).
- **Credential & identity storage:** Plaintext leakage of private TLS keys, account tokens, playit.gg agent secrets, or bearer invite codes into disk files, snapshots, logs, or renderer state.

---

## Known Beta Boundaries (Out of Scope)

The following are documented design or beta boundaries rather than vulnerabilities:

- **Unsigned portable binaries:** Beta builds are currently unsigned; users verify release integrity via `SHA256SUMS.txt` (which the in-app updater verifies automatically).
- **Malicious third-party Minecraft JARs or mods:** Checksums prove download integrity from upstream sources (Mojang, Fabric, Modrinth, GeyserMC), not that third-party code is benign. Only run server JARs and mods you trust.
- **External service availability & limits:** Third-party playit.gg tunnels, Mojang/Modrinth API availability, and free-tier rate limits.
- **Hardware power-loss durability:** Configured SQLite durability (`DELETE` + `EXTRA`) and directory flushes are not a guarantee against disk-controller lie-about-flush or hardware power loss. Keep independent world backups.
