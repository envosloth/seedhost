# Card 2: where every inventory item is reached after the new shell

Plan §4.2 lists where each item ENDS UP after cards 3–6. This is where each one is reached **today**, after card 2
(shell + navigation only; screen contents are unchanged). Keyboard route in brackets. "Palette" = Ctrl+K.

| I-# | feature | how to reach it now |
|---|---|---|
| I-01 | App navigation | Sidebar: Home, Friends at the top; **App settings** in the footer (`#settings-tab`, same keyboard row via arrows) [Ctrl+1 / Ctrl+2 / Ctrl+,; palette] |
| I-02 | Server rail | Sidebar "Worlds" list + [+] (`#rail-servers`, `#rail-add-server`) [Alt+↑/↓; palette → world name] |
| I-03 | Setup guide | Sidebar footer "Setup guide" (`#nav-setup`) [palette "Open the setup guide"] |
| I-04 | Profile chip | Sidebar footer (`#profile-open`) [palette "Profile and account"] |
| I-05 | Notifications | Sidebar footer bell (`#notifications-open`) [palette "Notifications"] |
| I-06 | Quit safely | Sidebar footer power button (`#quit-app`), tray [palette "Quit safely"] |
| I-07 | Update pill, version | Sidebar footer bottom line (`#sidebar-update-pill`, `#app-version`) |
| I-08 | Window controls | Top row, unchanged [F11, Esc] |
| I-09 | Activity + busy line | Top row, unchanged |
| I-10 | Update banner | Above pages; hidden while an error or incoming hand-off banner shows (one banner slot) |
| I-11 | Error banner + undo mods | Above pages, unchanged ids |
| I-12 | App notice, incoming hand-off | Above pages, unchanged ids |
| I-13 | Splash, group sync | Unchanged |
| I-14 | Toasts | Bottom-right stack, restyled |
| I-15 | Tray / View menu | Unchanged (`menu.ts` untouched) |
| I-20…I-23 | Home: world cards, New / Import, running strip, empty state | Home (`#home-tab`) [Ctrl+1; Ctrl+N new server; Ctrl+Shift+O import; palette] |
| I-30…I-36 | World header, rename, Start/Stop, trust notice, recovery, hosted elsewhere, hints | World header, unchanged ids [Ctrl+Enter start; palette Start/Stop world] |
| I-37 | Server tabs, Refresh data | 7 tabs: Overview, Console, Players, Mods, Backups, **Sharing**, **Settings** (`#server-tabs`); Refresh data unchanged at the right [Alt+1…7] |
| I-38…I-41 | Overview contents | Overview tab (`#operate-tab`) [Alt+1] |
| I-42, I-43 | Console, crash reports | Console tab [Alt+2; Ctrl+F filters output] |
| I-44, I-45 | Players, operators, lists | Players tab [Alt+3] |
| I-46, I-47 | Mods, Modrinth browser | Mods tab [Alt+4; `/` focuses Modrinth search; Ctrl+F installed-mod filter] |
| I-48 | Backups | Backups tab [Alt+5] |
| I-49…I-54 | Multi-host: always-on card, hosting with friends, invite to host, leave/disband, this PC's role, hidden pairing | **Sharing → Group** (`#sharing-tab` → `#peers-tab`, panel `#peers-panel` unchanged) [Alt+6; palette "Group"] |
| I-55…I-58 | Tunnels: public address, group address, always-on address, own playit agent | **Sharing → Addresses** (`#tunnels-tab`, panel `#tunnels-panel`) [Alt+6 then →; palette "Addresses"] |
| I-59 | Scheduler | **Settings → Automation** (`#scheduler-tab`) [Alt+7 then →; palette "Automation"] |
| I-60…I-65 | server.properties, Bedrock, memory, hosting prefs, upgrade, launch | **Settings → Server** (`#world-settings-tab` → `#server-settings-tab`) [Alt+7; palette "Server settings"] |
| I-66 | Files: paths, open folder, change location | **Settings → Storage** (`#server-files-tab`; clicking it still opens the folder, card 4 changes that) [palette "Storage"] |
| I-67 | File IPC (no UI) | unchanged |
| I-70…I-74 | Friends page, inbox, groups, friends, Group settings dialog | Friends (`#friends-tab`) [Ctrl+2] |
| I-80, I-81 | Appearance, sound | App settings → Appearance [Ctrl+,; palette "Appearance"; palette "Switch to light/dark theme"] |
| I-82, I-83 | Network (legacy) | App settings → Network [palette "Network"] |
| I-84, I-85, I-86 | Window & startup, updates, save bar | App settings → App [palette "App and updates", "Check for updates"] |
| I-87 | Direct PC-to-PC transfers | App settings, bottom of the page (unchanged; card 6 moves it to Advanced) |
| I-90…I-97 | Setup guide steps | Setup guide dialog, unchanged |
| I-98 | Sign-in dialog | unchanged (opens from Friends / Profile) |
| I-99 | Profile dialog | Sidebar footer Profile (unchanged dialog; sheet in card 5) |
| I-100 | Notifications dialog | Sidebar footer bell |
| I-101 | Storage location dialog | Settings → Storage → Change location…, and shared-world prompts (unchanged) |
| I-102 | Legacy invite-code IPC | unchanged (busy labels kept) |

New in card 2: `#command-open` / Ctrl+K palette, `#shortcuts-dialog` (`?`), `#sidebar-collapse` (Ctrl+\),
Alt+←/→ history.
