# SeedHost Code Signing Policy

Free code signing is requested / provided by [SignPath.io](https://signpath.io), with a certificate by [SignPath Foundation](https://signpath.org).

This document publishes the SeedHost project's code-signing, build provenance, team roles, and privacy guarantees required for open-source code signing.

## 1. Software & Open Source Scope

- **Project:** SeedHost ([https://seedhost.org](https://seedhost.org))
- **Source repository:** [https://github.com/seedhost/seedhost](https://github.com/seedhost/seedhost)
- **License:** MIT License (OSI-approved; see [`LICENSE`](../LICENSE)). All SeedHost source code is open source with no proprietary components and no commercial dual-licensing.
- **No malware or monetization bundles:** SeedHost contains no ads, cryptominers, affiliate installers, third-party offers, or telemetry trackers.
- **What gets signed:** Only official Windows desktop release binaries (`SeedHost.exe` and Windows release archives) built directly from tagged commits on the public `seedhost/seedhost` GitHub repository.

## 2. Build Provenance & Signing Controls

- **CI-only signed builds:** Signed release binaries are built exclusively on public GitHub Actions runners directly from the `seedhost/seedhost` repository — never uploaded from a developer's personal workstation.
- **Manual maintainer approval:** Every signing request requires explicit manual approval from a designated Approver before a signature is issued.
- **Published checksums:** Every GitHub Release publishes `SHA256SUMS.txt` alongside release archives so users can independently verify downloaded artifacts.
- **Branch & account security:** All project maintainers with commit, review, or signing approval privileges enforce Multi-Factor Authentication (MFA) on GitHub and SignPath.

## 3. Team Roles

| Role | Members (GitHub handles) | Responsibility |
| --- | --- | --- |
| **Committers** | `@envosloth`, `@1738cordless` | Author and commit code changes to `seedhost/seedhost` |
| **Reviewers** | `@envosloth`, `@1738cordless` | Review pull requests, verify test results, and inspect release tags |
| **Approvers** | `@envosloth`, `@1738cordless` | Verify GitHub Actions build artifacts and manually approve release signing requests |

All team members follow the SignPath Foundation Code of Conduct and project security standards.

## 4. Privacy Policy

SeedHost is designed to keep your Minecraft worlds and data on your own machines:

- **No analytics or telemetry:** SeedHost does not collect usage analytics, crash telemetry, hardware fingerprints for tracking, or advertising identifiers.
- **Local-first worlds:** World saves, mods, server configs, and backups stay on the computers in your hosting group.
- **Optional account directory:** If you choose to create an optional SeedHost account to use friend requests and hosting groups, the account directory stores the data needed for those features: your chosen username, a scrypt password hash, the profile look you choose, your friend list, and pending friend/group invitations. Group members' PCs share the group's join address with each other. You can use SeedHost locally without creating an account.
- **Optional third-party services:** When you explicitly enable public join addresses or download server software/mods, SeedHost communicates directly with the official upstream services you chose (such as `playit.gg`, Mojang/PaperMC/Purpur/Fabric/Forge/NeoForge, Modrinth, or Adoptium) using their respective privacy policies.

## 5. Security & Issue Reporting

If you discover a security vulnerability or suspect an unauthorized binary claiming to be SeedHost, please report it via GitHub Issues or GitHub Security Advisories at [https://github.com/seedhost/seedhost/security](https://github.com/seedhost/seedhost/security).
