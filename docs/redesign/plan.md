# Seed Hosting redesign — Phase 2 plan (design direction, IA, card split)

Card "Redesign 1/7". Read `audit.md` first: problem numbers (P-xx) and inventory numbers (I-xx) come from there.
Decisions here are final for the chain unless a later card finds a concrete problem; if so, it says why in its
handoff and updates this file in the same commit.

## 1. Identity: "a calm greenhouse for your worlds"

Seed Hosting is the friendly host in a group of friends: it keeps the world safe, tells you plainly who is playing
and lets you pass the world around. The look is **quiet graphite surfaces, one living colour, and growth as the
metaphor for state** — a seed is a stopped world, a sprout is a world starting, a leaf is a world that is live.

- **Inspired by Linear/Raycast, not copied:** dense-but-calm desktop layout, keyboard first, command palette,
  hairline structure instead of boxed cards, crisp type. What makes it Seed Hosting: the leaf logo and phyllotaxis
  (seed spiral) motif used *only* in empty states, onboarding and success moments; status rendered as a living dot
  (seed → sprout → leaf) instead of generic pills; warm graphite neutrals with a faint green cast rather than
  Linear's blue-grey.
- **Principles:** (1) status first — what is running, who is hosting, how friends join is always one glance away;
  (2) one primary action per view; (3) plain words, no architecture nouns; (4) structure through spacing and type,
  borders only where they separate interactive regions; (5) motion explains a change of state, never decorates;
  (6) everything reachable by keyboard.
- **Colour roles are separate from the accent choice.** The user's accent (Sprout default, Lagoon, Ocean, Ink, Ember,
  Coral — the existing `data-accent` values) colours primary buttons, selection, focus and links. **Status colours
  never follow the accent**: running is always green, failed always red, starting/attention always amber.

## 2. Design tokens (card 2 implements these as CSS custom properties)

All tokens live in ONE new file `apps/desktop/tokens.css`, loaded first. Existing variables (`--bg`, `--muted`,
`--a1`…) become aliases of the new tokens during the migration so nothing breaks, and are deleted once no rule uses
them (card 7 checks). Units: px at 100 % zoom; Electron handles DPI scaling.

### 2.1 Colour — dark (default)

| token | value | use |
|---|---|---|
| `--c-canvas` | `#0B0D0C` | window background, workspace |
| `--c-sidebar` | `#0E1110` | sidebar |
| `--c-surface-1` | `#121615` | panels, list containers, dialogs |
| `--c-surface-2` | `#181D1C` | raised controls, hovered rows, inputs on surface-1 |
| `--c-surface-3` | `#1F2524` | pressed / selected rows, menus |
| `--c-inset` | `#080A0A` | console, code, wells |
| `--c-border-subtle` | `rgba(220,255,240,.06)` | dividers between rows |
| `--c-border` | `rgba(220,255,240,.10)` | inputs, panels |
| `--c-border-strong` | `rgba(220,255,240,.16)` | hover border, focus-adjacent |
| `--c-text` | `#ECF1EF` | primary text (17.1:1 on canvas) |
| `--c-text-2` | `#A4AEAB` | secondary text (8.6:1) |
| `--c-text-3` | `#808A87` | tertiary / meta (5.5:1 on canvas, 5.1:1 on surface-1, 4.8:1 on surface-2) |
| `--c-text-disabled` | `#4F5755` | disabled labels (not for information) |
| `--c-overlay` | `rgba(3,5,4,.72)` | dialog backdrop |
| `--c-running` | `#3DD68C` | running/live status, success |
| `--c-running-soft` | `rgba(61,214,140,.14)` | live status backgrounds |
| `--c-attention` | `#F2B84B` | starting, warnings |
| `--c-attention-soft` | `rgba(242,184,75,.14)` | |
| `--c-danger` | `#F0616A` | failed, destructive |
| `--c-danger-text` | `#FF8F95` | danger text on dark (≥ 4.5:1) |
| `--c-danger-soft` | `rgba(240,97,106,.14)` | |
| `--c-info` | `#62A8FF` | neutral info (hosted by a friend) |
| `--c-info-soft` | `rgba(98,168,255,.14)` | |

### 2.2 Colour — light

Ratios were computed with the WCAG formula for these exact hex values (card 2 re-checks them in the QA contrast audit).

| token | value |
|---|---|
| `--c-canvas` | `#F6F7F6` |
| `--c-sidebar` | `#EEF1EF` |
| `--c-surface-1` | `#FFFFFF` |
| `--c-surface-2` | `#F2F4F3` |
| `--c-surface-3` | `#E8ECEA` |
| `--c-inset` | `#F0F3F1` (console stays dark: `#0E1110` with `--c-text` from dark) |
| `--c-border-subtle` | `rgba(16,32,24,.07)` |
| `--c-border` | `rgba(16,32,24,.12)` |
| `--c-border-strong` | `rgba(16,32,24,.20)` |
| `--c-text` | `#111816` |
| `--c-text-2` | `#4A5451` |
| `--c-text-3` | `#636D6A` (5.4:1 on white, 4.8:1 on surface-2) |
| `--c-text-disabled` | `#A3ABA8` |
| `--c-overlay` | `rgba(20,28,24,.36)` |
| `--c-running` | `#0E7F49` (5.1:1 on white) |
| `--c-attention` | `#966000` (5.3:1 on white) |
| `--c-danger` | `#D13B45` |
| `--c-danger-text` | `#B42833` (6.4:1 on white) |
| `--c-info` | `#2366C9` (5.5:1 on white) |
| soft variants | same hue at 10 % alpha |

### 2.3 Accent (per `data-accent`, both themes)

Each accent defines `--accent` (fill), `--accent-hover`, `--accent-press`, `--accent-fg` (text on the fill, ≥ 4.5:1),
`--accent-text` (accent used as text on canvas, ≥ 4.5:1), `--accent-soft` (12 % tint for selection), `--accent-ring`
(focus ring, 40 % alpha). Start from the existing `--a1/--a2/--a-ink/--a-light` values (`style.css` line 79–84):
dark uses `--a1` as fill and text, `--a-ink` as `--accent-fg`; light uses `--a2` as fill and `--a-light` as text.
Card 2 verifies every accent × theme pair against the ratios above with the QA contrast audit.

Rules: the accent appears at most **once per view as a filled button** (the primary action). Selection uses
`--accent-soft` + `--accent-text`. Links use `--accent-text` without underline, underline on hover. Missing values,
"Unavailable" and "Not set" are **always `--c-text-3`**, never accent or running green (P-41).

### 2.4 Typography

Fonts (no bundled font; no new dependency): `--font-ui: "Segoe UI Variable Text", "Segoe UI", "Inter", "Cantarell",
system-ui, sans-serif; --font-display: "Segoe UI Variable Display", "Segoe UI", "Inter", system-ui, sans-serif;
--font-mono: "Cascadia Mono", "Cascadia Code", "JetBrains Mono", Consolas, ui-monospace, monospace`.
Use `font-variant-numeric: tabular-nums` on every changing number (stats, counts, timers, sizes).

| token | size / line-height | weight | use |
|---|---|---|---|
| `--t-display` | 28 / 34 | 650 (display font) | Home greeting, empty-state titles |
| `--t-title` | 20 / 26 | 600 (display) | page title (one per page) |
| `--t-heading` | 15 / 22 | 600 | section heading |
| `--t-body-lg` | 14 / 21 | 400 | lead text, dialog body |
| `--t-body` | 13 / 20 | 400 | default UI text |
| `--t-label` | 13 / 18 | 500 | buttons, field labels, nav items |
| `--t-small` | 12 / 17 | 400 | help text, meta |
| `--t-micro` | 11 / 14 | 500, +0.02em | badges, keycaps, counts |
| `--t-mono` | 12.5 / 19 | 400 (mono) | addresses, console, paths |

Only weights 400, 500, 600 (650 for display). **No uppercase eyebrows** except `--t-micro` table column labels
(P-34). Sentence case everywhere ("New world", not "New World…").

### 2.5 Spacing, layout, radius, elevation

- Spacing scale (4-pt): `--s-1 2px, --s-2 4px, --s-3 6px, --s-4 8px, --s-5 12px, --s-6 16px, --s-7 20px,
  --s-8 24px, --s-9 32px, --s-10 40px, --s-11 48px, --s-12 64px`. Density "compact" multiplies vertical paddings
  by 0.75 through `--density` (existing setting kept).
- Layout: sidebar `--sidebar-w: 232px` (collapses to a 60 px icon rail when the user toggles it with `Ctrl+\` or the
  footer button; **card 2 change:** no automatic collapse below 1100 px, because at the 1000 px design minimum the full
  sidebar still leaves 768 px and world names in the rail matter more than the width); content column `--content-max: 1120px`, centred with `--s-9` side padding (`--s-8` below 1200 px);
  reading width for forms `--form-max: 720px`. **Every page uses the same column** (P-31). Page header: title row
  56 px high, then 24 px to content. Server header is part of the page header (no separate banner block).
- Control heights: `--h-sm 28px`, `--h-md 32px` (default), `--h-lg 40px` (primary CTAs in empty states/dialogs).
- Radius: `--r-xs 4px` (badges, keycaps), `--r-sm 6px` (buttons, inputs, chips), `--r-md 8px` (menus, list rows,
  toasts), `--r-lg 12px` (panels, dialogs' inner cards), `--r-xl 16px` (dialogs, sheets), `--r-full 999px` (dots,
  avatars, switches).
- Elevation (dark uses borders + lighter surface; shadows mostly for floating layers):
  `--e-0` none; `--e-1` `0 1px 0 rgba(255,255,255,.03) inset, 0 1px 2px rgba(0,0,0,.35)` (raised buttons);
  `--e-2` `0 8px 24px -8px rgba(0,0,0,.55), 0 0 0 1px var(--c-border)` (menus, popovers, toasts);
  `--e-3` `0 24px 64px -16px rgba(0,0,0,.7), 0 0 0 1px var(--c-border)` (dialogs). Light theme: same geometry at
  35 % of the alpha. No glows, no backdrop blur on large areas (blur only on the 48 px sticky header, ≤ 12 px).
- "Surface style: Tactile" (existing setting) keeps working as a variant: it adds `--e-1` bevels to buttons/cards and
  the CRT console; Soft is the reference design.

### 2.6 Iconography

Keep the inline SVG sprite (crisp at any DPI, CSP-safe). Standardise: 24-unit viewBox, 1.6 px stroke, round caps
and joins, drawn at 16 px (inline) or 18 px (nav). Missing icons to add to the sprite: `i-share` (sharing), `i-users`
(group), `i-clock` (schedule), `i-sliders` (server settings), `i-terminal` (reuse `i-console`), `i-check`,
`i-alert`, `i-info`, `i-more` (horizontal dots), `i-arrow-left`, `i-command`, `i-key`, `i-link`, `i-leaf`,
`i-sprout`, `i-seed`. Every icon-only button has `aria-label` and a tooltip.

### 2.7 Motion tokens and policy

| token | value | use |
|---|---|---|
| `--d-instant` | 80ms | press feedback, checkbox ticks |
| `--d-fast` | 140ms | hover, menus open, tooltips |
| `--d-base` | 200ms | page/tab transitions, toasts, expand/collapse |
| `--d-slow` | 280ms | dialogs, state morphs, success moments |
| `--d-ambient` | 1600ms | live-dot pulse period (the only looping animation besides spinners) |
| `--ease-out` | `cubic-bezier(.16,1,.3,1)` | entering |
| `--ease-in` | `cubic-bezier(.4,0,1,1)` | leaving (use `--d-fast`) |
| `--ease-standard` | `cubic-bezier(.2,0,0,1)` | moving / morphing |
| `--ease-spring` | `cubic-bezier(.34,1.56,.64,1)` | switch thumb, copy-check pop (small elements only) |

- Animate **transform and opacity only** (exceptions: `grid-template-rows` 0fr→1fr for expand/collapse, colour
  transitions). Exits are faster than entries. Nothing blocks input: no animation delays a click target.
- Looping animations (live dot, spinners, skeleton shimmer) pause when `document.hidden` and are never on more than
  a handful of elements at once.
- **Reduced motion:** applies when the OS asks (`prefers-reduced-motion: reduce`) **or** the existing app setting
  Motion = Reduced (`data-motion="reduced"`). One rule set in `tokens.css` handles both:
  durations become `0.01ms` for transforms, fades stay at ≤ `--d-instant`, loops stop (the live dot becomes a
  static dot with a ring), progress bars still move (they carry information). Remove the 12 scattered
  reduced-motion blocks in favour of the shared one.

## 3. Components (card 2 builds them; screens use only these)

Button (primary, secondary, ghost, danger, danger-ghost, icon; sizes sm/md/lg; states hover, active with
`scale(.98)`, focus-visible ring `0 0 0 2px var(--c-canvas), 0 0 0 4px var(--accent-ring)`, disabled, **busy**
with inline spinner keeping the width) · Input, textarea, select (custom chevron), search field with `Ctrl+F` hint
· Switch (`role=switch`) · Segmented control · Checkbox/radio · Slider (with zones, used by RAM) · Menu / dropdown
(`.card-menu` successor: keyboard roving focus, Esc, typeahead) · Popover · Tooltip (500 ms delay, instant when
moving between tooltips) · Dialog (centred, `--r-xl`) and **Sheet** (right-side panel, for Group settings and Profile)
· Toast (stack bottom-right, success/error/info, optional action button "Undo"/"Retry", auto-dismiss with pause on
hover) · Inline confirm (replaces ad hoc confirms: the button row morphs into "Are you sure? [Cancel] [Delete]")
· Banner (app-level: update, error, incoming hand-off — one at a time, priority order) · Badge / count · **Status
dot** (seed/sprout/leaf/failed/info states) · Status pill (dot + label) · Progress bar (determinate, indeterminate)
· Skeleton rows · Empty state (icon or phyllotaxis art, title, one sentence, primary action, secondary link)
· Key-value list (replaces boxed facts) · List row (avatar/icon, title, meta, trailing actions on hover/focus)
· Copy field (mono value, copy button that morphs to a check, full value never cut — wraps or scrolls, P-10)
· Tabs (underline indicator that slides) and sub-tabs (segmented) · Section nav (sticky in-page nav for long pages)
· Command palette · Keyboard hint (`kbd`).

## 4. New navigation and information architecture

### 4.1 Structure

```
Sidebar
 ├─ [Search / jump…  Ctrl K]                    command palette
 ├─ Home                                         what needs you + all worlds
 ├─ Friends                       (badge: requests + invitations)
 ├─ WORLDS ─────────────────── [+]               the server rail = world switcher
 │    • Mossy Hollow   ● live                    status dot, "Hosted by Bob" as meta
 │    • Sky Islands
 └─ footer: Setup guide · App settings · Notifications (count) · Profile chip · Quit safely
             app version / update pill under the footer

World workspace (a world selected in the rail or on Home)
 header:  [tile] Mossy Hollow  ● Running · 3 players · mossy-hollow.joinmc.link [Copy]   [Stop]  [⋯]
          ⋯ menu: Rename…, Open server folder, Refresh data, Delete world…
 tabs:    Overview · Console · Players · Mods · Backups · Sharing · Settings
          Sharing  → sub-tabs: Group (old Multi-host) · Addresses (old Tunnels)
          Settings → sub-tabs: Server (properties, Bedrock, memory, upgrade, launch) · Automation (start with app,
                     restart after crash, Scheduler) · Storage (old Files)
```

- **Sidebar order** puts the two global places first, then worlds, then utilities at the bottom (P-04/P-05). The
  selected world is highlighted in the rail *and* the header shows it; the tab row shows where you are inside it.
  App-level settings are labelled **"App settings"** everywhere (nav, page title) so "Settings" alone always means
  the world's settings (P-03).
- **Home** changes purpose (P-04): a dashboard, not a second server list — (1) "Running now" hero for the live world
  (status, players, address, Stop/Open) or "Nothing is running" with a Start button for the last world; (2) "Needs
  you" list (friend requests, hosting invitations, incoming hand-off, crash, update) with inline actions; (3) "Your
  worlds" grid of world cards (existing `#server-list` rows, restyled), New world / Import. The rail is the fast
  switcher; Home is the overview.
- **World tabs go from 10 to 7** (P-01). The four tools that moved keep their old tab button ids as sub-tab ids, so
  existing clicks (`#peers-tab`, `#tunnels-tab`, `#scheduler-tab`, `#server-files-tab`, `#server-settings-tab`) still
  select the same panels. New top-level tab ids: `sharing-tab` and `world-settings-tab` (they select their first
  sub-tab). Sub-tabs are a `role=tablist` inside the panel area.
- **Sharing** brings together everything about playing together for this world (P-02): *Group* — hosting group
  members, who is hosting, invite a friend to host, Group settings…, Leave/Disband; *Addresses* — "How friends join"
  (the world's public address card, the group's shared address, advanced own-playit-agent), and Bedrock join
  address (read-only, with a link to the Bedrock switch in Settings).
- **Group settings** becomes a right-side **sheet** opened from Sharing → Group and from Friends → group row menu.
  Sections: *Members* (members can invite switch), **Keep this group online** (the always-on switch + mode segmented
  control "Address + hand-offs" / "Address + server", with one sentence explaining each and which PC is currently
  the online one) — **this is the slot "Always-on 2/2" fills**, *Invitation address* (advanced, collapsed), *Danger
  zone* (Leave / Disband).
- **Friends** (global): Inbox (only when non-empty, top), Hosting groups, Friends (with presence), Add friend. Group
  rows open the group's world (Sharing tab) or the Group settings sheet.
- **App settings** categories: Appearance (theme, accent, surface, density, motion, sound), App (window & startup,
  updates), Network (legacy displayed address + relay select — left as is until Always-on 2/2 removes it), Advanced
  (direct PC-to-PC transfers moved out of the page bottom into its own category, P-06).
- **Profile** becomes a sheet with two tabs: *Profile* (look) and *Account* (sign in/out, username, password) (P-19). **Card 5 change:** one sheet with a *Profile · Account* jump switch at the top instead of hidden tabs, so
  the account fields stay directly reachable (design-system.md §7).
- **Setup guide** keeps its 5-step dialog; launched from Home empty state, the sidebar footer, and the palette.

### 4.2 Mapping: every inventory item → new location

| I-# | feature | 0.8.2 location | new location |
|---|---|---|---|
| I-01 | App navigation | sidebar tabs Home/Friends/Settings | sidebar: Home, Friends; App settings in sidebar footer |
| I-02 | Server rail | sidebar "Servers" | sidebar "Worlds" rail (unchanged ids) |
| I-03 | Setup guide entry | sidebar | sidebar footer + Home empty state + palette |
| I-04 | Profile chip | sidebar footer | sidebar footer → Profile sheet |
| I-05 | Notifications | sidebar footer bell | sidebar footer bell → Notifications popover/dialog |
| I-06 | Quit safely | sidebar footer | sidebar footer (power icon) + tray + palette |
| I-07 | Update pill, version | sidebar footer | sidebar footer (single update indicator, P-14) |
| I-08 | Window controls | top drag row | top drag row (unchanged) |
| I-09 | Activity + busy line | top drag row | top drag row (left), plus busy state on the pressed button |
| I-10 | Update banner | above pages | app banner slot (priority after errors); badge only in sidebar footer |
| I-11 | Error banner + undo mods | above pages | app banner slot, with "Retry"/"Open …" actions where known |
| I-12 | App notice, incoming hand-off | above pages | app banner slot + Home "Needs you" |
| I-13 | Splash, group sync | overlay | overlay (restyled, shorter) |
| I-14 | Toasts | bottom | toast stack (bottom-right) |
| I-15 | Tray / View menu | OS | unchanged |
| I-20 | World cards (state, host, address copy, delete) | Home | Home → Your worlds |
| I-21 | New server / Import | Home header | Home header, rail [+], palette (`Ctrl+N`) |
| I-22 | Running strip | Home | Home → Running now hero |
| I-23 | Empty state + checklist | Home | Home empty state (checklist updated: no "always-on PC" step) |
| I-30 | World header + status | workspace header | world header (status pill + players + address inline) |
| I-31 | Rename | header button | header ⋯ menu → inline rename (same form ids) |
| I-32 | Start/Stop/Force stop/stepper | header right | header right (primary), Force stop in ⋯ while stopping |
| I-33 | Start trust notice | under header | shown once in the first-start confirmation, then in Settings → Server → Launch (P-13) |
| I-34 | Recovery actions | under header | header attention row (only when needed) |
| I-35 | Hosted elsewhere banner + stats | above tabs | header status ("Hosted by Bob") + Overview "Live on Bob's PC" panel (stats deduplicated, P-10) |
| I-36 | Action hint, publish pending | under header | header attention row |
| I-37 | Server tabs, Refresh data | tab row | 7 tabs; Refresh data in ⋯ menu |
| I-38 | Crash diagnosis | Overview | Overview top (primary: Start again / Open crash report, P-11) |
| I-39 | Overview facts | Overview | Overview "At a glance" key-values; join address as copy field |
| I-40 | Performance + tick health | Overview | Overview |
| I-41 | Console peek, technical details | Overview | Overview (peek) ; technical details → Settings → Storage |
| I-42 | Console | Console tab | Console tab |
| I-43 | Crash reports | Console tab | Console tab (side panel "Crash reports") |
| I-44 | Players online / whitelist / actions | Players tab | Players tab |
| I-45 | Operators, saved lists | Players tab | Players tab |
| I-46 | Installed mods, client pack, safety, undo | Mods tab | Mods tab → Installed |
| I-47 | Modrinth browser | Mods tab | Mods tab → Browse (search field focus with `/`) |
| I-48 | Backups | Backups tab | Backups tab |
| I-49 | Always-on PC card (hand off, check, recover stuck) | Multi-host | Sharing → Group (legacy block until Always-on 2/2) |
| I-50 | Hosting with friends, members | Multi-host | Sharing → Group |
| I-51 | Invite a friend to host | Multi-host | Sharing → Group ("Invite to host") |
| I-52 | Leave / Disband | Multi-host | Sharing → Group danger zone + Group settings sheet |
| I-53 | This PC's always-on role | Multi-host | Group settings sheet → Keep this group online (Always-on 2/2) |
| I-54 | Legacy pairing screen (hidden) | Multi-host (hidden) | stays hidden; removed by Always-on 2/2 |
| I-55 | Own public address card | Tunnels | Sharing → Addresses → "How friends join" (+ header copy field + Overview) |
| I-56 | Group address | Tunnels | Sharing → Addresses |
| I-57 | Always-on PC address | Tunnels | Sharing → Addresses (legacy, until Always-on 2/2) |
| I-58 | Own playit agent (advanced) | Tunnels | Sharing → Addresses → Advanced (collapsed) |
| I-59 | Scheduler | Scheduler tab | Settings → Automation |
| I-60 | server.properties | Settings tab | Settings → Server |
| I-61 | Bedrock switch | Settings tab | Settings → Server (address shown in Sharing → Addresses) |
| I-62 | Memory | Settings tab | Settings → Server → Memory |
| I-63 | Start with app / restart after crash | Settings tab | Settings → Automation |
| I-64 | Upgrade version/loader | Settings tab | Settings → Server → Version |
| I-65 | Advanced launch settings | Settings tab | Settings → Server → Launch (collapsed) |
| I-66 | Files: paths, open folder, change location | Files tab | Settings → Storage (open folder is a button, not a tab side effect, P-08) |
| I-67 | File list/read/write IPC (no UI) | — | unchanged (no UI); future editor would live in Settings → Storage |
| I-70 | Account strip | Friends | Friends header (signed-in line) + Profile sheet → Account |
| I-71 | Requests & invites | Friends | Friends → Inbox; also Home → Needs you |
| I-72 | Hosting groups list + row menu | Friends | Friends → Hosting groups |
| I-73 | Friends list, add friend | Friends | Friends → Friends |
| I-74 | Group settings dialog | Friends row menu | Group settings sheet (Friends row menu + Sharing → Group) |
| I-80 | Appearance | Settings → Appearance | App settings → Appearance |
| I-81 | Sound | Settings → Appearance | App settings → Appearance → Sound |
| I-82 | Displayed player address | Settings → Network | App settings → Network (legacy, until Always-on 2/2) |
| I-83 | Relay select | Settings → Network | App settings → Network (legacy, until Always-on 2/2) |
| I-84 | Window & startup | Settings → App | App settings → App |
| I-85 | Updates | Settings → App | App settings → App → Updates |
| I-86 | Save bar | Settings | App settings (sticky save bar for Network/App) |
| I-87 | Direct PC-to-PC transfers | bottom of Settings page | App settings → Advanced |
| I-90 | Setup guide shell | dialog | dialog (restyled) |
| I-91 | Setup choices | setup step 1 | setup step 1 (choices shown first for a new user, P-20) |
| I-92 | Create form | setup step 1 | setup step 1 |
| I-93 | Modpack form | setup step 1 | setup step 1 |
| I-94 | Public address step | setup step 2 | setup step 2 |
| I-95 | Memory step | setup step 3 | setup step 3 |
| I-96 | Friends step | setup step 4 | setup step 4 |
| I-97 | Done step | setup step 5 | setup step 5 |
| I-98 | Sign-in dialog | dialog | dialog (restyled) |
| I-99 | Profile dialog | dialog | Profile sheet: Profile tab + Account tab |
| I-100 | Notifications dialog | dialog | popover anchored to the bell (same ids) |
| I-101 | Storage location dialog | dialog | dialog (restyled) |
| I-102 | Legacy invite-code IPC (no UI) | — | unchanged (labels kept) |

### 4.3 Header status model (fixes P-10, P-11)

One status per world, computed once and used by the rail dot, the header pill, Home cards and Overview:
`Stopped` (seed, grey) · `Starting…` (sprout, amber, stepper progress) · `Running` (leaf, green, live pulse) ·
`Stopping…` (amber) · `Failed` (red) · `Hosted by <name>` (info blue, friend's avatar) · `Resting with the group`
(grey, group icon) · `Needs attention` (amber, recovery). The primary header button follows the status:
Start / Stop / **Start again** (failed — Stop moves to ⋯ when a process is still alive) / disabled "Bob is hosting"
with the reason as the button's description, never a floating disabled button.

## 5. Interaction patterns

- **Feedback within 100 ms:** pressed state on mousedown, the button turns busy (spinner, label "Starting…") for
  actions; the global busy line remains for screen readers and as a secondary signal.
- **Errors:** inline next to the control that failed when there is one, else the app banner; every error carries a
  next step ("Try again", "Open Console", "Choose another folder"). Strip Electron's "Error invoking remote method"
  prefix (already done for some paths; make it universal in `runAction`).
- **Destructive actions:** inline confirm pattern (same place as the button, explicit verb, Cancel first in tab
  order); Delete world requires typing nothing but shows what is kept (backups stay) — existing in-app confirms keep
  their ids.
- **Undo:** toasts with "Undo" for reversible actions that have an inverse today: mod add/remove (`undoModChange`),
  friend removal (re-send request), schedule delete (re-save the copy), backup pin. Never fake undo for irreversible
  ones.
- **Live data, no refresh buttons:** keep "Refresh data"/"Check groups" only in ⋯ menus or palette (P-18); show
  "Updated 2 s ago" meta instead.
- **Copy:** every address/path is a copy field; copying shows the check morph and a toast "Copied".
- **Empty states:** every list has one (title + one sentence + one action).
- **Loading:** skeleton rows for lists/panels while the first read is in flight; numbers fade in; never show
  "Unavailable" before the first read finished (show skeleton), and once read, show it muted (P-40/P-41).

## 6. Keyboard shortcuts

Windows/Linux (`Ctrl`); shown in tooltips, menus and a `?` shortcuts sheet. Shortcuts never fire while typing in an
input, except `Esc` and `Ctrl+K`.

| keys | action |
|---|---|
| `Ctrl+K` | command palette: jump to any world/page/setting, run actions (start/stop, new world, copy address, invite, check updates, toggle theme, open setup guide) |
| `Ctrl+1` / `Ctrl+2` | Home / Friends |
| `Ctrl+,` | App settings |
| `Ctrl+N` | New world (setup guide → create) |
| `Ctrl+Shift+O` | Import a server folder |
| `Alt+↑` / `Alt+↓` | previous / next world in the rail |
| `Alt+1…7` | world tabs Overview…Settings (when a world is open; not `Ctrl+Alt`, which is AltGr on many keyboard layouts) |
| `Ctrl+Enter` | Start the open world (**card 2 change:** Stop is not on a shortcut; it stays a deliberate click or a palette command, so a stray key can never stop a world with players on it) |
| `Ctrl+Shift+C` | Copy the open world's join address |
| `Ctrl+F` | focus the page's filter (Console output, installed mods, friends) |
| `/` | focus Modrinth search on Mods |
| `Alt+←` / `Alt+→`, mouse back/forward | navigation history (page + world + tab) |
| `Ctrl+\` | collapse / expand the sidebar |
| `?` | keyboard shortcuts sheet |
| `Esc` | close menu / popover / sheet / dialog; leave fullscreen |
| `F11` | fullscreen (existing) |
| `↑/↓` in Console input | command history (existing) |

Electron's default `Ctrl+R` reload and `Ctrl+Shift+I` devtools must stay off in packaged builds (check `menu.ts`).

## 7. Motion specification (what moves, and why)

| moment | motion | tokens |
|---|---|---|
| page / world / tab change | outgoing content fades out `--d-fast`; incoming fades in and rises 4 px; tab underline slides to the new tab | `--d-base` `--ease-out` |
| sub-tab / segmented control | thumb slides | `--d-fast` `--ease-standard` |
| status change | dot morphs colour; starting = ring expands from dot every `--d-ambient`; running = one soft pulse on arrival then steady; failed = single 2-px shake | `--d-slow` |
| Start pressed | button label crossfades to "Starting…", lifecycle stepper fills step by step | `--d-base` |
| menus / popovers / tooltips | scale .96→1 + fade from the trigger's edge; exit fade `--d-fast` | `--d-fast` `--ease-out` |
| dialogs / sheets | dialog: scale .97→1 + fade; sheet: slides 24 px from the right + fade; backdrop fades | `--d-slow` |
| expand / collapse (`details`, advanced sections) | `grid-template-rows` 0fr→1fr + chevron rotates 90° | `--d-base` |
| list insert / remove (requests, invitations, mods, schedules) | insert: fade + 8 px rise; remove: fade + collapse | `--d-base` |
| copy | icon morphs to check (spring), reverts after 1.2 s | `--d-fast` `--ease-spring` |
| toasts | slide up 8 px + fade; stack shifts; progress line for auto-dismiss | `--d-base` |
| loading | skeleton shimmer (1.4 s, pauses when hidden), spinner in busy buttons | — |
| success moments (first start live, address ready, world created) | a leaf flourish on the status dot (two leaves scale in), once per event, never on refresh | `--d-slow` |

Re-renders must not replay entry animations: animate only when a row's key is new (signature check, as
`players-list` already does).

## 8. Platform notes

- Frameless window on both OSes with our own controls (existing). Keep the drag region on the top row; buttons and
  inputs in it are `no-drag`. On Hyprland the compositor may ignore maximize/fullscreen requests — buttons must
  reflect the real `getWindowState`, not assume success.
- Respect Windows high contrast (`forced-colors: active`): borders stay visible, focus rings use `Highlight`.
- Test at 100 % and 150 % Windows scaling (card 7); the minimum window (960×660) must not overflow horizontally.
- No new runtime dependencies. No web build (desktop only, by user decision).

## 9. Card split (adjusted)

The audit supports the planned split with **one change: run "Always-on 2/2" after card 5, not after card 4**,
because card 5 builds the Group settings sheet and the Sharing → Group page where the "Keep this group online"
switch lives (§4.1). Building the switch into the old Group settings dialog first would make card 5 move it again.
If the orchestrator keeps the original order, card 2 must ship the empty Group settings sheet with the "Keep this
group online" section placeholder so Always-on 2/2 has its final home.

| card | scope | key inventory items |
|---|---|---|
| **2 — Design system + shell** | `tokens.css`, migrate existing CSS onto tokens (aliases), shared components (§3), sidebar restructure, world header layout, **7 tabs with Sharing/Settings sub-tabs (moving existing panels, keeping ids)**, page transitions, focus rings, command palette + shortcuts (§6), sheet component, reduced-motion consolidation, banner slot priority | I-01…I-15, I-37, tab structure for I-49…I-66 |
| **3 — Home and world pages** | Home dashboard (running hero, Needs you, worlds grid, empty state), world header + status model (§4.3), start/stop/starting/stopping/failed states, crash card, Overview (at a glance, performance, console peek), create/import entry points, hosted-elsewhere dedupe | I-20…I-23, I-30…I-41 |
| **4 — World tools** | Console (+ crash reports), Players, Mods (installed + browse), Backups, Settings sub-tabs (Server, Automation incl. Scheduler, Storage incl. Files — **stop opening Explorer on tab click**, update `dashboard-renderer`/`server-location-renderer`/`ux-ui-renderer` tests deliberately) | I-42…I-48, I-59…I-67 |
| **5 — Social** | Friends page (inbox, groups, friends), Sharing → Group page, Group settings sheet (with the "Keep this group online" section placeholder), invitations, Profile sheet (Profile/Account tabs), sign-in dialog, notifications popover | I-49…I-53, I-70…I-74, I-98…I-100 |
| **Always-on 2/2** | fills "Keep this group online" (switch + two modes) in the Group settings sheet; removes legacy always-on UI (I-53, I-54, I-57, I-82, I-83, I-49's always-on block) once its replacement works | — |
| **6 — Setup, addresses, app settings, system states** | Setup guide (choices first), public address everywhere (Sharing → Addresses, header copy field, setup step 2, approval states), App settings (Appearance, App, Network, Advanced), updates (single indicator), notifications/toasts, empty/error/loading states across the app, splash | I-55…I-58, I-80…I-97, I-101 |
| **7 — Final audit and polish** | rerun `tools/redesign-baseline.mjs` into `_redesign/final`, compare with baseline state by state, reduced motion, 150 % scaling, Linux check, remove dead CSS aliases, fix leftovers | all |

## 10. Acceptance checklist each card copies into its handoff

1. Every inventory item it touched is reachable in its new location (list I-xx → how).
2. `tools/redesign-baseline.mjs --out=C:\Users\angel\seedhost-wt\_redesign\<card>\after` for the states it changed,
   at 1000×700 and 1440×900, dark and light, plus one reduced-motion pass; screenshots looked at.
3. No values cut by an ellipsis where people copy them; missing values muted; no jargon from the list in P-12.
4. Keyboard: Tab order, visible focus, Esc closes, shortcuts work.
5. Renderer tests touched were updated in the same commit, with the reason; focused test files pass.
