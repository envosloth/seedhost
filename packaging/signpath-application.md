# SignPath Foundation Free Open Source Code Signing — Application Kit

Microsoft SmartScreen flags unsigned Windows `.exe` files ("Windows protected your PC"). **SignPath Foundation** provides **free** Authenticode code signing certificates (backed by an HSM and GitHub Actions integration) for qualifying OSI-licensed open-source projects — eliminating the single biggest Windows install drop-off for SeedHost.

## Prerequisites Checklist

- [x] OSI-approved open-source license (`MIT`) with no commercial dual-licensing
- [x] Public GitHub organization & repository (`https://github.com/seedhost/seedhost`)
- [x] Existing public Windows binary releases (`v0.9.5-beta`, `v0.9.6-beta`)
- [x] Public download page clearly describing functionality (`https://seedhost.org/download`)
- [x] Public Code Signing Policy page committed (`https://github.com/seedhost/seedhost/blob/main/docs/code-signing.md`)
- [x] GitHub Actions CI green on `ubuntu-latest` and `windows-latest`
- [ ] **Owner action:** Verify 2FA/MFA is enabled on both `@envosloth` and `@1738cordless` GitHub accounts
- [ ] **Owner action:** Add a dedicated GitHub Actions release workflow (`.github/workflows/release.yml`) that builds the Windows artifact on CI so SignPath signs CI-produced binaries (template below)
- [ ] **Owner action:** Submit the SignPath Foundation application at https://about.signpath.io/product/open-source (or https://signpath.org/projects/)

## Ready-to-Paste Application Answers

- **Project Name:** SeedHost
- **Project Website:** https://seedhost.org
- **Download Page:** https://seedhost.org/download
- **Source Code Repository:** https://github.com/seedhost/seedhost
- **License:** MIT License (https://github.com/seedhost/seedhost/blob/main/LICENSE)
- **Code Signing Policy URL:** https://github.com/seedhost/seedhost/blob/main/docs/code-signing.md
- **Short Description:**
  > SeedHost is a free, MIT-licensed desktop application (Electron + TypeScript) that lets friend groups take turns hosting a shared Minecraft Java Edition server on their own computers with verified world snapshots, single-active-host safety, mod management, and optional playit.gg public addresses.
- **Maintainers / Team:**
  - `@envosloth` (Project Owner / Maintainer / Approver)
  - `@1738cordless` (Maintainer / Reviewer / Approver)
- **Build System:** GitHub Actions (`windows-latest` runner building from tagged commits on `seedhost/seedhost`)
- **Artifacts to Sign:** `SeedHost.exe` inside the official Windows x64 release package (`SeedHost-<version>-win32-x64.zip`).
- **Privacy & Commercial Statement:**
  > SeedHost is 100% free and MIT-licensed with no proprietary components, no paid tiers, no dual licensing, no ads, and no telemetry. Users run Minecraft servers strictly on their own hardware.

## Post-Approval GitHub Actions Integration Notes

Once SignPath Foundation approves the project and provides your Organization ID, Project Slug, and Signing Policy Slug:

1. Store `SIGNPATH_API_TOKEN` as a GitHub Actions secret scoped to the `release` environment (with required reviewer approval).
2. Add the official `signpath/github-action-submit-signing-request` step to `.github/workflows/release.yml` right after `node tools/package-windows.mjs` creates `SeedHost.exe`, then zip the signed binary and generate `SHA256SUMS.txt`.
3. Update `seedhost.org/download` and `seedhost.org/join` to remove the unsigned SmartScreen disclaimer once signed releases ship!
