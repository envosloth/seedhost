# Seed Hosting 1.0.1

Stable release for Windows and Linux x64. Both portable builds are unsigned.

Accounts, friends and group invitations are available again through `accounts.seedhost.org:443`. The dedicated server keeps the original directory identity and existing accounts. Local hosting still works offline. If you manually configured the old directory, that setting takes priority over the new default; update its host and port without changing the fingerprint.

- New passwords must be at least 12 characters. Existing passwords still work. Sign-in attempts are limited by both account and address.
- Moving app data now updates saved server paths. Failed restores wait for active copies before cleaning up temporary files, and off-PC backup retention respects the selected count.
- Stopping a server avoids re-reading unchanged files before pruning backups. Paper and Purpur servers can save their mod target again.
- Failed Linux updates are reported as failures. Player head downloads have a size limit and respect cache expiry.

Update every PC in a hosting group before playing together. Keep an independent backup of your worlds before updating.
