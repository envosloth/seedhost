# Seed Hosting 0.9.6-beta

**Website and setup guides:** https://seedhost.org · **Download page:** https://seedhost.org/download

Unsigned portable builds for Windows and Linux x64. Refreshes the desktop app across Home world cards, the Setup guide, mod browsing, Profile sign-in, and borderless window controls, while carrying forward everything from `0.9.5-beta` (multi-host setup, automation/scheduled restarts, address health monitoring, and mod updates). **Update every PC in the hosting group, including the always-on PC.** Keep an independent backup before resetting a world or disbanding a group.

### Home & desktop look

- **Twelve original local landscapes:** World cards without a custom photo now display one of twelve locally bundled landscapes with a soft blur behind the controls; your own world photos stay sharp, and hovering or focusing a world gently zooms the scenery (respecting reduced motion).
- **New sprout brand mark:** The pixel-art icon grows from a seed on a block at startup and when opening the Setup guide, or appears complete immediately with reduced motion enabled.
- **Clearer themes & accessibility:** Both light and dark themes have sharper controls and more readable text. Home switches to the compact sidebar at high zoom, and screen readers announce your worlds as a list with separate controls to open a world, copy its address, or delete it.

### Setup guide, mod browsing & sign-in

- **Cleaner Setup guide:** All four starting options fit in a smaller window with illustrated choices and a step indicator. Changing game types keeps the form and scroll position steady as mod/plugin results load.
- **Grid & list mod browsing:** Setup starts mods and plugins in a grid and lets you switch to a list beside Search without losing selections, scroll position, or triggering another search.
- **Themed controls & sign-in:** Difficulty and other menus follow your theme, and Hardcore keeps a clear keyboard focus ring without a mouse-click outline. When signed out, Profile opens a centred Log in / Sign up window that preserves your username and clears your password when switching modes.

### Window controls

- **Fullscreen and borderless window:** The middle window button switches between fullscreen and a resizable borderless window (`F11` and `Esc` still work). On Windows, the extra borderless window outline is gone, and the Setup guide's **X** button no longer shows a hover tooltip.

### Installation

Extract the archive for your platform into a new folder. On Windows, run `SeedHost.exe`. On Linux, use the included launcher (`seedhost-launch.sh` or `install-launcher.sh`). Existing `0.9.5-beta` installs can also update directly in-app once published.
