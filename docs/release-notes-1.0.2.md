# Seed Hosting 1.0.2

Stable release for Windows and Linux x64. Both portable builds are unsigned.

This update brings back the original heart-shaped soil block and two-leaf sprout — cleaned up and refined — and adds an in-app way to report problems.

## Highlights

- **Refined icon everywhere.** The heart-shaped block and sprout return with cleaner dirt texture and smoother leaf shading. Updated across the window, tray, launcher, splash animation, README and website.
- **Report an issue from the app.** Open **Settings → Help → Report an issue** (or use the command palette). Tick any issue types, add a title and description, then optional steps, expected behaviour, server version and extra context. Seed Hosting adds its version and OS and opens a prefilled GitHub issue for you to review and submit. No GitHub token is stored in the app.
- **More reliable hosting.** Moving data back to the default folder keeps its location pointer if a step fails; corrupt always-on settings no longer block startup; backup mirror folders stay contained; moving a world keeps its released backups; punctuation in world names no longer blocks upgrades or Fabric switching; Keep this group online respects a member pressing Start during its settle delay; expired or revoked invitations say what really happened and stay in the inbox; and on Windows, brief relay-lock contention during a friend removal retries instead of failing.
- **Safer updates and mods.** Update checks pick only the asset that matches the release version and report disk write problems clearly; modpack downloads check every redirect; mod-update rollback failures are reported honestly instead of claiming the old version is still installed; Java preflight checks follow runtime changes.
- **UI and accessibility polish.** Notification titles wrap and the popover fits narrow windows; the first-run Home panel stacks on narrow widths; light-theme focus outlines are clearer; the world-tab underline follows wrapped tabs; the report-issue button has its icon; saved background colours apply before first paint; a fresh Setup guide clears old Hardcore, difficulty and modpack choices; delete confirmation keeps Escape working through refreshes; Ctrl+Shift+C copies the join address on any world page; startup errors and renderer crashes show a clear message or recover; data moves cannot overlap; update restarts recover if quitting is refused.

Update every PC in a hosting group before playing together. Keep an independent backup of your worlds before updating.
