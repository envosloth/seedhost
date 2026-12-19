# SeedHost 1.0.6

Stable release for Windows and Linux x64. Both portable builds are unsigned.

- **Public address (first-time setup):** Significantly faster initial `playit.gg` setup with background binary prefetching into a shared verified cache, progressive fast polling, live `knownAgentId` reuse, immediate `reserved` address display for stopped worlds, and push updates straight into the Setup Guide.
- **New server chooser:** Opening setup via **New server…**, the sidebar **+** button, `Ctrl+N`, **Create a server**, or reopening with an uncreated draft now always shows all four choices (**Create a new world**, **Install a modpack**, **Use a server I already have**, **Join a friend’s world**) while keeping saved draft values when you pick **Create a new world**. Replaces the inline **Install a modpack instead** banner.
- **Hosting groups (Keep this group online):** Added a live 3-step setup progress indicator, **Open playit.gg again** and **Manage agents on playit.gg** buttons, bounded retry backoff that stops on permanent errors, deleted-agent/tunnel recovery, and fallback join addresses (direct IP, Tailscale, LAN, and per-host mode).
- **Group hosting deep links:** Sharing a group now copies a `https://seedhost.org/join#code=…` link (keeping the bearer token strictly in the URL fragment). Friends with Seed Hosting open it straight to a **Join hosting group?** confirmation prompt via `seedhost://`; friends without it are routed to download and prompted to join automatically after opening Seed Hosting. Also adds **Join with link…** on the Friends tab.
- **Friends:** Server-side refusal for duplicate recipient-pinned invitations plus live membership syncing and stale guide-invite pruning so the invite option always disappears on join and returns on leave across Friends, Sharing → Group, and the Setup Guide.
- **Reliability & hardening:** Hardened transport timeouts/RST handling, safe server upgrades with rollback, async ZIP handling and zip-bomb checks, POSIX/Windows server-file recovery and backup pruning, bounded launcher line capture and grandchild cleanup, per-server `AdmissionWriteQueue`, and `deleteServer` cleanup for schedules and backup notes.

**Upgrading:** Update every PC in your hosting group. Nothing in your worlds, backups or settings needs converting.
