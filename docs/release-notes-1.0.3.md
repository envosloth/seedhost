# Seed Hosting 1.0.3

Stable release for Windows and Linux x64. Both portable builds are unsigned.

- Each world now keeps its external ZIP backups in a separate `SeedHost <world ID>` folder. Renaming a world no longer changes which copies it keeps, and similar world names cannot cause one world to delete another's backups.
- Seed Hosting checks each file against the snapshot and reads the finished ZIP back from the destination before replacing older copies. If verification fails, previous copies stay in place.
- If an automatic external copy fails, Seed Hosting alerts you separately from the local save. Check the drive and retry from Backups.
- The setup guide keeps a new world's name, seed, world type, difficulty and Hardcore choice when you close it before pressing Create. Nothing is created until you press Create.

**Upgrading:** Older name-based backup folders are left untouched and do not count toward the new retention limit. Allow space for a new copy. This update cannot repair or recover previously damaged or deleted archives. Keep an independent backup and update every PC in your hosting group.
