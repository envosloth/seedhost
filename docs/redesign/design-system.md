# Seed Hosting design system (redesign 2/7)

The single reference for how the desktop app looks and moves. Direction and reasons: `plan.md` §1–3, §6–7.
Every rule here is implemented; file names say where.

## 1. Files and load order

| file | holds |
|---|---|
| `apps/desktop/tokens.css` | **all design tokens** (colour per theme, accents, type, spacing, layout, radius, elevation, motion), density, the ONE reduced-motion rule set, Windows high-contrast rules. Loaded first. |
| `apps/desktop/style.css` | base element styles and the older feature styles. Its top block now only defines **legacy aliases** (`--bg`, `--muted`, `--line`, `--radius`…) that point at tokens; card 7 deletes each alias once nothing uses it. |
| `playit.css`, `dashboard.css`, `mod-picker.css`, `accounts.css`, `shell.css`, `hosting.css`, `profiles.css`, `friends.css` | screen styles (restyled per screen in cards 3–6). All literal font sizes, radii, transition durations and heavy weights were converted to tokens in card 2. |
| `apps/desktop/components.css` | **shared components** and the **app shell** (sidebar, world header tabs, sub-tabs, palette, sheet, toasts). Loaded last, so it is the source of truth for these patterns. |
| `apps/desktop/worlds.css` | (card 3) **screen layer** for Home and the world pages: world cards, first-run welcome, in-card delete confirmation, world header status pill, hosted-elsewhere strip, Overview facts, copy field, crash card. Loaded after `components.css`; holds no shared component definitions. |
| `apps/desktop/tools.css` | (card 4) **screen layer** for a world's tools: Console (jump to latest, copy tick), Mods list density, Performance "Measuring…", grouped server properties rows, Storage copy fields, Backups mirror row. Loaded after `worlds.css`. |
| `apps/desktop/social.css` | (card 5) **screen layer** for Friends (account line, requests & invites panel, hosting groups and friends lists, New group menu, how-groups-work steps), Sharing → Group (create-a-group explainer, members, invite list, danger zone with in-place Disband/Leave confirmation), the Group settings and Profile **sheets** (`.sheet-head`, `.sheet-section`), the notifications popover and feedback tones (`.field-help[data-tone=warning|error]`). Loaded last. |
| `apps/desktop/nav.js` | command palette, keyboard shortcuts, back/forward history, sidebar collapse, sliding tab indicator. |

All stylesheets now load in one batch in `<head>` (before, two batches were split by scripts). New screen CSS must use
token names only: no hex colours, no px font sizes, radii or durations.

## 2. Tokens

### Colour (dark default, `[data-theme="light"]` overrides)

| token | dark | light | use |
|---|---|---|---|
| `--c-canvas` | `#0B0D0C` | `#F6F7F6` | window, workspace |
| `--c-sidebar` | `#0E1110` | `#EEF1EF` | sidebar |
| `--c-surface-1` / `-2` / `-3` | `#121615` / `#181D1C` / `#1F2524` | `#FFF` / `#F2F4F3` / `#E8ECEA` | panels → hovered/raised controls → pressed, selected, menus |
| `--c-inset` | `#080A0A` | `#F0F3F1` | inputs, wells |
| `--c-border-subtle` / `--c-border` / `--c-border-strong` | 6 / 10 / 16 % mint-white | 7 / 12 / 20 % ink | dividers / inputs, panels / hover |
| `--c-text` / `-2` / `-3` | `#ECF1EF` / `#A4AEAB` / `#808A87` | `#111816` / `#4A5451` / `#636D6A` | primary / secondary / meta. **Missing values ("Unavailable", "Not set", "—") always `--c-text-3`.** |
| `--c-text-disabled` | `#4F5755` | `#A3ABA8` | disabled labels only (never information) |
| `--c-running` (+`-soft`) | `#3DD68C` | `#0E7F49` | running, success |
| `--c-attention` (+`-soft`) | `#F2B84B` | `#966000` | starting, warnings |
| `--c-danger` / `--c-danger-text` (+`-soft`) | `#F0616A` / `#FF8F95` | `#D13B45` / `#B42833` | failed, destructive (fills / text) |
| `--c-info` (+`-soft`) | `#62A8FF` | `#2366C9` | neutral info, "hosted by a friend" |
| `--c-overlay` | 72 % | 36 % | dialog backdrop |
| `--c-console`, `--c-console-text` | dark in both themes | | console |

**Status colours never follow the accent.** Running is always green, failed red, starting amber, whichever accent
the user picked (test: `tests/redesign-shell.test.mjs` "tokens").

### Accent (Appearance → Accent: Sprout, Lagoon, Ocean, Ink, Ember, Coral = `data-accent` sprout, teal, ocean, violet, amber, rose)

Each palette sets `--a1 --a2 --a-ink --a-light`; the roles derived from it are what rules use:
`--accent` (fill: `--a1` dark, `--a2` light), `--accent-hover`, `--accent-press`, `--accent-fg` (text on the fill;
white for light Ocean/Ink), `--accent-text` (accent as text on canvas), `--accent-soft` (12 % selection tint),
`--accent-ring` (focus, 40 %). The accent fills **one primary button per view**; selection uses
`--accent-soft` + `--c-text`; links use `--accent-text`.

### Type

Fonts: `--font-ui` (Segoe UI Variable Text → Inter → Cantarell → system), `--font-display`, `--font-mono`
(Cascadia Mono…). No bundled fonts. Sizes (`--fs-*`) and full shorthands (`--t-*`, use as `font: var(--t-body)`):

| token | size/line | weight | use |
|---|---|---|---|
| `display` | 28/34 | 650 | Home greeting, empty-state titles, top-level page `h1` |
| `title` | 20/26 | 600 | page title inside a world, world name |
| `heading` | 15/22 | 600 | section heading (`h2`) |
| `body-lg` | 14/21 | 400 | lead text, palette input |
| `body` | 13/20 | 400 | default |
| `label` | 13/18 | 500 | buttons, nav items, field labels |
| `small` | 12/17 | 400 | help text, meta |
| `micro` | 11/14 | 500 | badges, keycaps, counts, column labels |
| `mono` | 12.5/19 | 400 | addresses, paths, console |

Weights 400/500/600 only (650 for display). Sentence case. Numbers that change use `font-variant-numeric:
tabular-nums` (`.tabular`).

### Space, layout, size, radius, elevation

- Spacing `--s-1…--s-12` = 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64 px. Compact density sets `--density: .75` and
  smaller control heights.
- Layout: `--sidebar-w 232px`, `--sidebar-rail-w 60px` (collapsed), `--content-max 1120px`, `--content-pad 32px`
  (24 px under 1200 px), `--form-max 720px`, `--topbar-h 46px`. **Every page and the world header share one centred
  column**: `max(var(--content-pad), (100% - var(--content-max)) / 2)`.
- Controls: `--h-sm 28px`, `--h-md 32px` (default), `--h-lg 40px`.
- Radius: `--r-xs 4` badges/keycaps · `--r-sm 6` buttons/inputs · `--r-md 8` menus/rows/toasts · `--r-lg 12`
  panels · `--r-xl 16` dialogs/sheets · `--r-full` dots/avatars/switches. (Circles drawn with `50%` stay `50%`.)
- Elevation: `--e-0` none · `--e-1` raised buttons · `--e-2` menus, popovers, toasts · `--e-3` dialogs, sheets,
  palette · `--e-press`, `--e-inset`. Light theme uses the same geometry at about a third of the alpha. Dark theme
  separates with surfaces and borders first; no glows, no large backdrop blur.

### Motion

| token | value | use |
|---|---|---|
| `--d-instant` | 80 ms | press feedback |
| `--d-fast` | 140 ms | hover, menus, tooltips, exits |
| `--d-base` | 200 ms | page/tab change, toasts, expand |
| `--d-slow` | 280 ms | dialogs, sheets, status morphs |
| `--d-ambient` | 1600 ms | live-dot ring (only loop besides spinners) |
| `--ease-out` / `--ease-in` / `--ease-standard` / `--ease-spring` | | enter / leave / move / small pops |

Animate `transform` and `opacity` (plus colours and `grid-template-rows` for expanders). Exits are faster than
entries. Nothing delays input.

**Reduced motion** (`tokens.css`, one place): applies for the OS setting *and* Appearance → Motion = Reduced
(`data-motion="reduced"`, old value `none` too). Durations become 0 and every animation runs one 0 s iteration (entry
animations land on their final frame); page fades, the live ring, spinners, skeleton shimmer and the splash orbit are
switched off by name. Progress bars still move (width, not animation). The 9 scattered per-file blocks were removed;
`hosting.css` keeps its block because it sets the still-ring end state, and `shell.css` keeps the mod-card hover
`transform: none`.

## 3. Components (class → states)

| component | markup / class | notes |
|---|---|---|
| Button | `.button` (secondary) · `.button-primary` · `.button-quiet`/`.button-ghost` · `.button-danger`/`.button-stop` · `.button-danger-ghost` · sizes `.button-small` / default / `.button-large` | hover (surface-3), active `scale(.98)`, focus ring, disabled (muted text, no opacity fade), **busy** `.is-busy` (spinner, width kept) |
| Text button | `.text-button` | accent text, underline on hover |
| Icon button | `.icon-button` (+`.icon-button-small`) | must have `aria-label` and `title` |
| Input, textarea, select | native elements | inset fill, hover border, focus = accent border + 3 px ring |
| Switch | `input.switch` (`role=switch` semantics via checkbox) | spring thumb |
| Segmented control | `.segmented > .segment` (radio inside) | selected = surface-3 |
| Checkbox / radio | native, `.check-row` | |
| Menu | `.menu`, `.card-menu > summary + .card-menu-list` | surface-3, `--e-2`, pop-in from the trigger corner |
| Tooltip | `[data-tooltip="…"]` | 500 ms delay, CSS only; icon buttons also keep `title` |
| Dialog | `<dialog class="account-dialog">` | `--r-xl`, `--e-3`, scale .97→1 |
| Sheet | `<dialog class="sheet">` + `.sheet-head` (sticky title + close) + `.sheet-section` | right side, slides 24 px; Group settings (`#hosting-route-dialog`) and Profile (`#profile-dialog`) since card 5 |
| Toast | `window.seedToast(text, 'success'|'error'|'warn'|'info', ms, sound, action)` | bottom-right stack, slide-up; optional `action = { label, title, run }` (e.g. Undo) adds a `.toast-action` button, stays ≥ 6 s and pauses on hover/focus |
| App banner slot | `#error-banner`, `#incoming-handoff`, `#update-banner` | one at a time: an error or an incoming hand-off hides the update banner |
| Badge / status pill | `.badge` (+`.is-running` `.is-working` `.is-failed`), `.pill` | soft status background, dot |
| Status dot | `<span class="status-dot" data-state="seed|sprout|leaf|failed|info">` | sprout and leaf pulse a ring every `--d-ambient` |
| Progress | `<div class="progress" style="--value: 40%"><span></span></div>`, `.is-indeterminate` | |
| Skeleton | `<span class="skeleton"></span>` | shimmer, off under reduced motion |
| Empty state | `.empty-state > svg.icon + .empty-state-title + p + .empty-state-actions` | |
| Copy field | `.copy-field > code + .icon-button` | value wraps, never cut by an ellipsis |
| Keycap | `<kbd>` / `.kbd` | |
| Tabs | `#server-tabs > .nav-tab[role=tab]` + `.tab-indicator` | underline slides (transform + width) |
| Sub-tabs | `.subtabs[role=tablist] > .subtab[role=tab]` | segmented look under the tab row |
| Command palette | `#command-palette` | see §5 |

**Focus ring:** every focusable element shows `outline: 2px solid var(--accent); outline-offset: 2px` on
`:focus-visible` (tabs use a -6 px inset; inputs use the accent border + ring). Windows high contrast uses
`Highlight`.

## 4. App shell and navigation

```
Sidebar                                         World workspace (a world selected)
 [Search or jump…        Ctrl K]                 header: tile · name · status · Rename…      [Start / Stop]
  Home                                           tabs:   Overview Console Players Mods Backups Sharing Settings
  Friends                     (alerts badge)              Sharing  → Group (#peers-tab) · Addresses (#tunnels-tab)
  Worlds ───────────────── [+]                           Settings → Server (#server-settings-tab) ·
    • Mossy Hollow   Running                                        Automation (#scheduler-tab) · Storage (#server-files-tab)
    • Sky Islands
 ─────────────
  Setup guide
  App settings            (update badge)
  [Profile]  [bell]  [quit]
  version · update pill          [collapse]
```

- Ids kept: `home-tab`, `friends-tab`, `settings-tab` (now labelled **App settings**, in the footer but still in the
  same keyboard row via `aria-owns`), every world tab and panel id. New: `command-open`, `sidebar-collapse`,
  `sharing-tab`, `world-settings-tab`, `sharing-subtabs`, `world-settings-subtabs`, `command-palette`,
  `command-input`, `command-list`, `command-empty`, `shortcuts-dialog`.
- Sub-tab buttons keep their old ids, panels and click behaviour (since card 4, Storage no longer opens the folder
  on click; its **Open folder** button does). A group remembers its last sub-tab. Sub-tabs are only on screen while their group is open,
  so scripts and tests open the group first (`tools/desktop-feature-qa-check.mjs` `openTab()`).
- `window.seedNav` (read-only): `select(name)`, `current()`, `group(name)`, `worldOpen()`, `worldTabs()`,
  `groups()`.
- Roving focus: one Tab stop per tab row; arrows move within a row (app places / world tabs / one group's
  sub-tabs), Home/End jump. Inside a world, Home is the sidebar's Tab stop.
- The sidebar collapses to a 60 px icon rail with the footer button or `Ctrl+\`; remembered in localStorage
  `seedhost.sidebar`. It does not collapse on its own: at 1000 px the full sidebar still leaves 768 px for content,
  and world names in the rail matter more than the width (deviation from plan §2.5, which suggested auto-collapse
  below 1100 px).
- Page change: the incoming page fades in and rises 4 px (`seed-page-enter`, `--d-base`); the tab underline slides.

## 5. Keyboard

Shortcuts never fire while typing in a text field or while another dialog is open, except `Ctrl+K` and `Esc`.
`?` lists them in the app (`#shortcuts-dialog`).

| keys | action |
|---|---|
| `Ctrl+K` | command palette: pages, App settings sections, worlds, the open world's tabs and sub-tabs, actions (start/stop, new, import, copy address, setup guide, updates, theme, notifications, profile, shortcuts, sidebar, quit). ↑/↓, Enter, Esc; focus returns where it was. |
| `Ctrl+1` / `Ctrl+2` / `Ctrl+,` | Home / Friends / App settings |
| `Ctrl+N` / `Ctrl+Shift+O` | New server / Import a server folder |
| `Alt+↑` / `Alt+↓` | previous / next world (skips worlds you can't switch to while one runs) |
| `Alt+1…7` | world tabs Overview … Settings |
| `Ctrl+Enter` | Start the open world (Stop stays a deliberate click) |
| `Ctrl+Shift+C` | copy the open world's join address |
| `Ctrl+F` | focus the page filter (console, installed mods, add friend) |
| `/` | Modrinth search on Mods |
| `Alt+←` / `Alt+→`, mouse back/forward | page history |
| `Ctrl+\` | collapse / expand the sidebar |
| `Esc`, `F11` | close; fullscreen (existing) |

Every command clicks the same control a person would, so busy labels, confirmations, sounds and IPC validation are
unchanged.

## 6. Rules for cards 3–7

1. Use tokens and the components above; no new colours, sizes, radii or durations in screen CSS.
2. One filled accent button per view; missing values muted; status colours from `--c-running/attention/danger/info`.
3. New controls need hover, focus-visible, active, disabled and (for actions) busy states, and a screenshot.
4. New animation: transform/opacity, ≤ 280 ms, and covered by the reduced-motion rule (add looping ones to the
   name list in `tokens.css`).
5. Keep ids; when a control moves between tabs, open its group first in tests.

## 7. Social screens (card 5)

- Lists of people and groups are ONE panel (`--c-surface-1`, `--c-border`, `--r-lg`) with hairline rows; sections are a heading row (`.social-section-head`) plus that panel, never a box around a box.
- Profile is a sheet with a **Profile · Account jump switch** (`#profile-nav [data-profile-jump]`) instead of two hidden tabs: both sections stay in the DOM and visible, so every account control is reachable directly (deviation from plan §4.1, which said two tabs; hidden tabs would hide the account fields that tests, tools and keyboard users reach straight after opening Profile).
- Notifications stay a modal `<dialog>` (same ids) styled as a popover anchored beside the sidebar footer, with a transparent backdrop.
- Feedback lines that report a warning or failure get `data-tone="warning"` / `"error"` (amber / red soft callout); success stays plain text, never green.
- Destructive group actions confirm in place (`#disband-confirm`, `#leave-confirm`, Friends `.group-confirm`), Cancel first and focused.

## 8. System states (card 6)

- `apps/desktop/system.css` is the card-6 screen layer (loaded last): the public address card, the Bedrock row on Sharing → Addresses, setup step 2's error state, App settings → Advanced, the update cues and toast icons.
- **Address card states** colour only the icon tile: green (`--c-running`) when the address is ready or live, amber (`--c-attention`) when it needs the user; the panel itself stays `--c-surface-1`. Buttons in one row share one height.
- **Status details** from the main process are shown only when they are a sentence (`plainDetail`); internal codes fall back to a plain sentence. playit's "too many agents" switch-off (`agentLimitHit`) gets its own title, help and a **Manage agents on playit.gg** link (`openSetupLink` page `playit-agents`).
- **Updates**: the banner plus ONE sidebar cue (the pill). `#nav-update-badge` is shown only in the collapsed sidebar, where the pill is hidden. No toast for an available update. Downloads show `.progress` bars (`#update-banner-progress`, `#update-progress`).
- **Toasts** carry a tone icon (`.toast-icon`: check / alert / info) before `.toast-text`; colour is never the only signal.
- **App settings** categories: Appearance, App, Advanced (`#settings-cat-advanced` → `#settings-advanced`, holds `#advanced-peers`). Scripts that open `#advanced-peers` select the Advanced category first (`revealElement` does it).
- Labels beside copyable values are sentence case (`.subtle-label` there drops the uppercase transform).
