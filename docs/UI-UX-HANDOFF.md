# SeedHost: UI/UX & Contributor Handoff

*Written 11 Dec 2026 by [@envosloth](https://github.com/envosloth) (project maintainer). Repo: [github.com/envosloth/seedhost](https://github.com/envosloth/seedhost).*

This document covers what has been built so far, how the app is meant to look, feel and behave, which UI/UX rules the maintainer cares about most, and where UI/UX work can go next. For setup, tests and architecture, also read [`CONTRIBUTING.md`](../CONTRIBUTING.md) and [`docs/ARCHITECTURE.md`](ARCHITECTURE.md). This document doesn't repeat those files.

---

## 1. What SeedHost is

- An **Electron and TypeScript desktop app** for hosting Minecraft Java servers on your own PC. The name users see is **Seed Hosting**. Code, the exe and the profile folder use `seedhost`.
- **Desktop only.** There is no web version. Windows is the main target. Linux x64 (tested on Omarchy/Hyprland) is supported and gets in-app updates since 0.9.3.
- Core ideas:
  - **Worlds.** Create (Vanilla, Fabric, Quilt, Paper, Purpur, Forge, NeoForge, Modrinth modpacks), import (a folder or a `.zip`), start and stop, back up, add mods, and manage players.
  - **Hosting groups.** Friends share one world and take turns hosting it on their own PCs. The world is handed from PC to PC with fail-closed ownership.
  - **Public address** through [playit.gg](https://playit.gg), so friends can join from anywhere. Bedrock players can join through Geyser and Floodgate with one switch.
  - **Keep this group online.** An optional PC that stays on (for example a mini PC) keeps the group's address up and can also run the world while nobody else hosts.
- **The audience is friend groups, not sysadmins.** The app should feel like a premium consumer app (inspired by Linear and Raycast) and never like a server control panel.

## 2. Where things stand

| Version | State |
|---|---|
| **0.9.3-beta** | Latest published release, and the base of `main` on GitHub. `main` also includes the contributor docs overhaul (`README.md`, `CONTRIBUTING.md`, `docs/ARCHITECTURE.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`), issue/PR templates, cross-platform GitHub Actions CI (Windows and Ubuntu, `typecheck` + `test:core`), and portable test paths. |
| **0.9.4 round** | 5 feature branches are **merged on a local test branch only (not yet pushed)**. Full testing, packaging and hands-on QA are still in progress. See §4. It touches `renderer.js`, `index.html`, `dashboard.js`, `preload.cts` and `ipc-policy.ts` heavily. |
| playit "partner" setup flow | Waiting on playit.gg to approve a partner application. Nothing changes in the app until then. |

> [!IMPORTANT]
> **Coordinate before large renderer edits.** Until the 0.9.4 round lands on `main`, big changes to `renderer.js`, `index.html` or the Sharing/Settings markup will conflict. Small CSS or token work, docs, and new files are safe. Check with `@envosloth` before starting a screen-wide change.

Release history in one line each (full detail in [`CHANGELOG.md`](../CHANGELOG.md)):

| Version | Highlights |
|---|---|
| 0.2–0.5 alpha | Started as **PeerHost** (renamed SeedHost in 0.4.0). Local hosting, content-addressed snapshots, explicit PC-to-PC hand-off. |
| 0.6.x alpha | Multi-PC hosting groups, roles, a relay that stores the world between hosts, and reliability audits. |
| 0.7.x alpha | Server types, modpacks, crash recovery, player admin, capped backups, upgrades. Invitations across networks through the account directory, and playit fixes. |
| 0.8.0 alpha | One shared identity per group (name, settings, one address), Bedrock with one switch, members manage mods, a "someone else is hosting" indicator with live stats, and **synthesized UI sounds**. |
| 0.8.1–0.8.2 alpha | Mods that can't break the server (auto loader update, dependency install, client-only mods moved to the client pack, one-click Undo). **Friends tab redesign**, **Profiles with photos**, accurate Performance tab, choice of where files are kept, whitelist off by default, Hardcore sets Hard, and the server vs client choice when adding mods. |
| **0.9.0 beta** | **The full app redesign** (§3), plus the one-switch "Keep this group online". |
| 0.9.1 beta | **Less text** (hover descriptions, 43% fewer words), **no flicker** (in-place updates), new **world header** (click to rename, Start next to the name, address bubble, server photo), `.zip` import, safe version switch with a dropdown, narrow RAM recommendation, playit clean-up on delete, and a much faster Stop. |
| 0.9.2 beta | **Optimize server** (one button, preview, test start, Undo, measured gains), deleting single backups and a real Free up space, Keep-online requests the owner can't miss, **Players tab redesign**, better Overview tiles, Console resets on Start plus a Clear button, one Import button, playful random names, and one Maximize/Restore button. |
| 0.9.3 beta | Linux packages and in-app updates on Linux, and Keep-online fixes on Linux. |

## 3. The redesign (0.9.0): design direction and system

The redesign ran as 7 cards: audit, design system and shell, Home and world pages, world tools, social, system states, and final polish. Read these reference docs in the repo before UI work:

| File | What it is |
|---|---|
| [`docs/redesign/audit.md`](redesign/audit.md) | Baseline audit of 0.8.2: architecture, the preservation inventory (every feature, I-xx), ranked problems (P-xx) |
| [`docs/redesign/plan.md`](redesign/plan.md) | Identity, tokens, IA and the new navigation, interaction patterns, shortcuts, motion spec, card split |
| [`docs/redesign/design-system.md`](redesign/design-system.md) | **The reference.** Tokens, components and their classes, shell, keyboard, per-screen rules |
| [`docs/redesign/before-after.md`](redesign/before-after.md) | Before/after for every screen state, the preservation check, and what was **not** verified |
| [`docs/redesign/less-text.md`](redesign/less-text.md) | The tooltip system and per-screen word counts |
| [`docs/redesign/inventory-ids.md`](redesign/inventory-ids.md) | Every element id (tests and QA tools depend on ids) |

### 3.1 Identity: "a calm greenhouse for your worlds"

- **Quiet graphite surfaces, one living colour, growth as the state metaphor:** a seed is stopped, a sprout is starting, a leaf is running. Status is shown as a living dot, not as generic pills.
- Inspired by **Linear and Raycast**: dense but calm, keyboard first, a command palette, hairline structure instead of boxed cards, crisp type. The leaf logo and the seed-spiral (phyllotaxis) motif appear only in empty states, onboarding and success moments.
- Principles:
  1. Status first.
  2. **One primary (filled accent) action per view.**
  3. Plain words.
  4. Structure through spacing and type; borders only around interactive regions.
  5. Motion explains a change of state and never decorates.
  6. Everything reachable by keyboard.

### 3.2 Tokens (all in `apps/desktop/tokens.css`)

- **Colour.** Dark is the default, and light is a full theme. Surfaces: canvas → surface-1/2/3 → inset. Text: text, text-2, text-3.
  - **Status colours never follow the accent.** Running is always green (`--c-running`), starting and warnings amber, failed red, "hosted by a friend" blue. A test enforces this.
  - **Missing values** ("Unavailable", "Not set", "—") are always muted `--c-text-3`, never accent or green.
- **Accent.** The user picks Sprout (default), Lagoon, Ocean, Ink, Ember or Coral. It colours primary buttons, selection, focus rings and links. Every accent passes contrast in both themes (`node tools/redesign-contrast-check.mjs`).
- **Type.** Segoe UI Variable, then Inter, Cantarell, system. Cascadia Mono for addresses and the console. No bundled fonts.
  - Scale: display 28, title 20, heading 15, body 13, label 13/500, small 12, micro 11, mono 12.5.
  - Weights 400/500/600 only. **Sentence case, and no uppercase eyebrow labels.** Changing numbers use `tabular-nums`.
- **Spacing.** A 4-pt scale `--s-1…--s-12`. One centred content column (`--content-max 1120px`) on every page. Controls are 28, 32 or 40 px tall.
- **Radius:** 4 (badges), 6 (buttons, inputs), 8 (menus, rows), 12 (panels), 16 (dialogs, sheets).
- **Elevation.** Dark theme separates layers with surfaces and borders first. Shadows are mostly for floating layers. No glows, no big blur.
- **Motion.** 80 / 140 / 200 / 280 ms, plus a 1600 ms ambient live-dot ring. Animate transform and opacity only. Exits are faster than entries, and nothing delays input.
  - **One reduced-motion rule set** in `tokens.css`. It covers both the OS setting and App settings → Motion.

### 3.3 Components (shared, in `components.css`)

- Buttons: primary, secondary, quiet/ghost, danger, danger-ghost, icon, and sm/md/lg sizes. Each has hover, pressed (`scale(.98)`), focus ring, disabled and a **busy** state (a spinner that keeps the button's width).
- Switch, segmented control, menu, dialog, and **sheet** (a right-side panel, used for Group settings and Profile).
- Toast (`window.seedToast(text, tone, ms, sound, action)`, with an optional **Undo** action).
- One app banner slot: error, then incoming hand-off, then update.
- Status dot (`data-state=seed|sprout|leaf|failed|info`), progress bar, skeleton, empty state, **copy field** (the value is never cut by an ellipsis), `kbd` and tabs with a sliding underline.
- **Shared tooltip:** `data-hint="…"` plus `tooltips.js`. It shows after 400 ms on hover, at once on keyboard focus, and closes on Esc.
- Screen CSS layers load after `components.css`: `worlds.css` (Home and world pages), `tools.css`, `social.css`, `system.css`, `optimize.css`, `keep-online.css` and others. **Screen CSS uses token names only.**

### 3.4 Navigation and IA

```text
Sidebar                                   World workspace
 [Search or jump…  Ctrl K]                 header: photo · name (click to rename) · [Start]     [address bubble]
  Home                                     tabs:   Overview Console Players Mods Backups Sharing Settings
  Friends            (badge)                       Sharing  → Group · Addresses
  Worlds ─────────── [+]                           Settings → Server · Automation · Storage
    • world (status dot)
  Setup guide · App settings · Profile · bell · Quit safely
```

- There were 10 world tabs and now there are 7. "Multi-host" became **Sharing → Group**, "Tunnels" became **Sharing → Addresses**, and app settings are called **App settings** so that "Settings" always means the world's settings.
- The sidebar collapses to a 60 px icon rail (`Ctrl+\`).
- Shortcuts:

  | Keys | Action |
  |---|---|
  | `Ctrl+K` | Command palette |
  | `Ctrl+1` / `Ctrl+2` / `Ctrl+,` | Home / Friends / App settings |
  | `Alt+1…7` | World tabs |
  | `Alt+↑` / `Alt+↓` | Previous / next world |
  | `Ctrl+N` | New server |
  | `Ctrl+Shift+O` | Import |
  | `Ctrl+Enter` | Start (Stop is never on a shortcut) |
  | `Ctrl+Shift+C` | Copy address |
  | `?` | List all shortcuts |

## 4. Features since the redesign that shaped the UI

### 0.9.1
- **Less text:** 1,771 words were cut to 1,004 across 13 main screens, and 97 explanations moved into hover descriptions.
- **No flicker:** lists update only the item that changed. Spinners wait 300 ms before showing. Space is reserved for live values. There is no theme flash at startup.
- **World header:** click the name to rename. The status pill is gone. Start sits beside the name. A top-right bubble shows the address and its status, and a click copies it. The server photo is cropped to a square and saved as a 64×64 `server-icon.png`, so it also shows in Minecraft's server list.
- Keep-online mode choices stay hidden while the switch is off.

### 0.9.2
- **Overview tiles:** Players online, Version (loader + MC), Last backup with world size, Port, Server mods. The Join address tile was removed because the header bubble has it.
- **Players tab:**
  - Online players are on top, with skin heads and OP / Kick / Ban buttons.
  - "Played before" is listed below (OP, Ban, Unban and whitelist work offline).
  - Adding a player by username is a small one-line bar.
- **Optimize server**, **Backups delete / Free up space** (scan, tick categories, "Freed X"), **Console** clear on Start plus a Clear button, and **Keep-online requests** (OS notification, top banner with Allow/Decline, red badges).

### 0.9.4 round (in progress locally, not yet released)
1. **One-step Import.** Import opens one file picker. Choose a `.zip` or **any file inside a server folder**, and the app finds the server root by itself. Drag and drop still works.
2. **Optimize stands out** on Overview as the primary button with an icon. It hides everywhere once the world is optimized and leaves a quiet "Optimized" label with Undo. It comes back only after Undo or a version/loader change.
3. **Group section flicker fixed.** The Disband, Group settings and member list no longer jump up and down during background polls, and presence dots update in place.
4. **Faster public address.** playit starts at the same time as Minecraft, not after it.
5. **Keep this group online, member view.** Members who aren't the keeping PC see information only: who keeps it online, the address, the mode, and whether that PC is online (with a last-seen time). The owner also gets **Turn off** and **Move to another PC**. Short network blips no longer show a "disconnected" error: it needs about 35 s of real outage.
6. **Group edits.** Any member can rename the world or change its photo.
   - **Reset world** (Settings → Server danger zone): backup first, then a seed choice (new random / same / my own). Owner-only unless the owner allows it in Group settings.
   - **Server properties autosave** (no Save button; a "Saved" pill and inline validation).
7. **Shared live console.** Every group member sees the host's console live and can type commands. Each command is shown with who sent it (for example `@alex: /time set day`).

## 5. Standing UI/UX rules

Every new screen or user-facing string is reviewed against these rules:

1. **Less text.** No explanation paragraphs. A feature's description goes in a `data-hint` tooltip. Where nothing can be hovered, use one line of about 8 words.
   - Values, statuses, addresses, errors and data-safety warnings stay visible but short. Long error detail goes behind "Details" or "Copy details".
2. **No flicker, ever.** The renderer re-reads state about once a second and re-renders. Patch in place by key or signature, never rebuild a list, and never flash placeholders ("Checking members…") during background polls. Reserve space for values that arrive later.
3. **Plain words, no internal jargon** in the UI: avoid *relay, lease, peer, fingerprint, ledger, park, custody, multi-host, tunnel, route, provider,* and raw status codes. Name places by their real UI labels (e.g. **Sharing → Group**).
4. **One button that does the right thing.** Avoid extra chooser steps when the app can infer intent (for example, Import accepts either a folder or a `.zip`; Delete on a friend's copy of a group world leaves the group; Optimize is one button with no levels).
5. **Hide what doesn't apply.** Optimize hides once it has been done. Keep-online modes hide while the switch is off. Members see information only when another PC keeps the group online.
6. **Confirm destructive actions in the app itself:** in place, Cancel first and focused, with a clear verb. Don't add new native `confirm()` calls — `main.ts` keeps a fixed number of native `confirm(` call sites and a test counts them.
7. **Undo where it is real:** mod changes, schedule delete and Optimize. Never fake an undo.
8. **Long actions always end visibly.** The button goes busy ("Waiting for…"), then shows a result (Done + value + toast, or the error + toast). A module-level "working" flag keeps re-renders from wiping the progress text.
9. **Status agrees everywhere.** The header, Home card, sidebar dot, Overview and Sharing must never contradict each other. Don't show a "Stopped" pill next to a "hosting" banner, or "No address" next to an address.
10. **Group members are treated as equals where it is safe** (rename, photo, mods, settings, console commands). Owner-only actions are destructive or structural (disband, reset world unless allowed, turning Keep-online off).
11. Random server names are a playful "brain-rot" mix. The word lists live in one data file (`apps/desktop/server-names.js`) with content guardrails: nothing hateful, sexual, violent, about tragedies, or degrading to a real person.

## 6. How the UI is built (what to know before you touch it)

- **No framework, no bundler, no external assets.** Vanilla HTML, CSS and JS in `apps/desktop/` under a strict CSP. Icons are an inline SVG sprite. The renderer has **no Node access**, and everything goes through `window.seedhost.call(method, payload)`.
- Main files:

  | File | Size / role |
  |---|---|
  | `index.html` | ~1,000 lines |
  | `renderer.js` | ~4,200 lines (state loop, most screens) |
  | `dashboard.js` | ~2,700 lines (Overview, Players, Mods, Backups, Settings) |
  | `nav.js` | Palette, shortcuts, history, tab indicator |
  | `tooltips.js` | Shared tooltip |
  | Feature files | `server-header.js`, `optimize.js`, `performance.js`, `hosting.js`, `accounts.js`, `profiles.js`, `mod-picker.js`, `storage.js`, `sounds.js`, `server-names.js` |

- **Tests depend on the DOM.** Keep element ids (see [`docs/redesign/inventory-ids.md`](redesign/inventory-ids.md)).
  - Some renderer tests **slice `renderer.js` by regex or anchor** and evaluate the slice. Add new conditions as separate statements, and guard any helper used across blocks with `typeof fn === 'function'`.
  - Renderer tests **assert exact strings.** Before changing any user-facing text, grep `tests/` for the old literal and for loose regexes that match it.
- **New IPC method checklist:** `METHODS` plus a validation `case` in `src/core/ipc-policy.ts`, the list in `apps/desktop/preload.cts`, the `case` in `apps/desktop/main.ts`, and a plain-English `busyLabels` entry (a test requires one for every operation).
- **Sub-tabs** (Group, Addresses, Server, Automation, Storage) are only visible while their parent tab is open, so tests and QA must click the parent tab first.
- **Line endings:** `.gitattributes` normalizes source, tests, docs, scripts, and `CHANGELOG.md` to **LF** (`*.sh` must stay strictly LF). Avoid tools that introduce mixed line endings.
- Inline controls inside `.server-title` fall into its 44 px avatar column unless they set `grid-column: 1 / -1`.
- Always pass `--profile-root=<scratch dir>` during development so you never run against a real `%APPDATA%\SeedHost` or `~/.config/SeedHost` profile.

## 7. Visual QA: how UI changes have been verified

Always **look at real screenshots, not only code or geometry checks.** Past reviews caught a rename box with no CSS (invisible typed text), "Unavailable" shown in success green, a copyable address cut off by "…", and contradictory status pills. Every UI change should be checked like this:

- **Sizes:** `1000×700` (the minimum window) and `1440×900`. **Themes:** dark and light. **Plus:** one reduced-motion pass, and hover/focus states for new controls.
- Tools (all use a test-only fixture bridge, so no real backend, playit or Minecraft):
  - `node tools/redesign-baseline.mjs --profile-root=<scratch> --out=<dir> [--only=<state>] [--sizes=..] [--themes=..] [--reduced-motion] [--scale=1.5]` captures 57+ app states with scroll parts.
  - `node tools/redesign-walkthrough.mjs --profile-root=<scratch>` runs keyboard journeys, a focus-ring walk and a console-error check.
  - `tools/desktop-feature-qa-check.mjs` sends canned IPC replies (`responses: { method: { value } | { error } }`) for any state.
  - `node tools/redesign-contrast-check.mjs <root>` checks every accent × theme pair.
- The QA `audit({clip})` skips elements with `text-overflow: ellipsis`. **Assert copyable values with an explicit `scrollWidth <= clientWidth`.**
- Playwright tests need the pinned Chromium. If they fail instantly in `before` with "Executable doesn't exist", run `npx playwright install chromium` or set `PLAYWRIGHT_BROWSERS_PATH` to your `ms-playwright` folder.
- `@envosloth` keeps the historical before/after screenshot sets (the 0.8.2 baseline, 127 final redesign states × 2 sizes × 2 themes, and per-feature sets) — ask in Discussions/Issues or regenerate them locally with the tools above.

**Please include before/after screenshots (both sizes, both themes) in any UI PR.**

## 8. Open UI/UX work and ideas (good places to start)

Items marked *(gap)* were planned in `docs/redesign/plan.md` but not built or not finished. Items marked *(idea)* are suggestions to discuss with `@envosloth` first.

**Look and feel**
- *(gap)* **Home "Running now" hero + "Needs you" list** (`plan.md` §4.1). Home has a running strip and world cards, but no single place gathering friend requests, invites, incoming hand-offs, crashes and updates.
- *(gap)* **Success moments** (`plan.md` §7): a small leaf flourish on the status dot the first time a world goes live, an address becomes ready, or a world is created. None exist yet.
- *(gap)* **Skeleton loading states.** The `.skeleton` component exists in `components.css` but no screen uses it yet. Many panels still go from blank or "Measuring…" straight to values.
- *(gap)* **Refresh buttons.** Manual refresh buttons are still visible: Backups "Refresh" and Sharing → Group "Refresh members" (P-18). The plan wanted data that feels live, with an "Updated 2 s ago" line and refresh only in a `⋯` menu or the command palette.
- *(gap)* **Header `⋯` menu** (`plan.md` §4.1: Open server folder, Refresh data, Delete…) was never built.
- *(idea)* More motion polish: list insert and remove animations (requests, mods, schedules) and the Start → running state morph, within the motion tokens and reduced-motion rules.
- *(idea)* Errors with a next step everywhere (P-17): Retry, "Open Console", "Choose another folder".

**Design-system debt**
- About **310 uses of legacy CSS aliases** (`--line`, `--muted`, `--bg`, `--dim`, `--raised`) defined at the top of `apps/desktop/style.css`. Migrate them to real tokens from `tokens.css` and delete the aliases.
- **52 `!important`** in the CSS and **10 hard-coded hex colours in `apps/desktop/keep-online.css`**, which break the tokens-only rule.
- `renderer.js` (~4.2k lines) and `dashboard.js` (~2.7k lines) are large. Splitting them into per-screen modules would help — do it in small, test-guarded steps, because tests slice these files (see §6).

**Not verified yet**
- **Linux (Hyprland/Wayland) visuals:** frameless window, fonts and scaling have not been screenshot-checked yet.
- **Real Windows 150% display scaling:** only Chromium's device-scale emulation was tested.
- No recorded **screen-reader** pass yet (keyboard navigation and focus rings were checked).

**Stale docs (an easy first PR)**
- [`docs/renderer.md`](renderer.md) still describes the pre-redesign UI ("My server" page, Network settings, five accents).
- [`docs/onboarding.md`](onboarding.md) still references the pre-redesign "My server" page and old Always-on PC guide steps.

**Decisions pending with the maintainer**
- The old "stable address" setting (`persistentAddress`) lost its switch when App settings → Network was removed. It needs a product decision, not a renderer fix.
- Once playit approves the partner application, address setup can become "paste a setup code" instead of the approval window — a UX simplification for setup step 2 and Sharing → Addresses.

## 9. Ground rules for contributing

- **RED/GREEN TDD**, and report the commands you actually ran. Run the test files you touch plus their neighbours. `npm run test:core` matches CI.
- Keep `src/core/` free of Electron. The renderer stays without Node.
- Never point dev runs at a real profile (`--profile-root`). Tests bind loopback, port 0. Never bind `25565` in tests while a real server might run.
- Add every user-facing change to [`CHANGELOG.md`](../CHANGELOG.md) under `## Unreleased`, **in plain words**, like the existing entries.
- **Hosting-group features must be proven between two real PCs**, not only with in-process tests. Say plainly what you couldn't run live.
- Conventional Commits and `feat/…` / `fix/…` branches from `main` (see [`CONTRIBUTING.md`](../CONTRIBUTING.md)). Releases (`vX.Y.Z-beta`) are cut by `@envosloth`; please don't tag or publish.
- When in doubt about a product behaviour, check §5 and the "Product decisions" notes in `CHANGELOG.md` first, then ask `@envosloth` in Issues or [Discussions](https://github.com/envosloth/seedhost/discussions).
