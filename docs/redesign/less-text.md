# Cleaner app, less text — hover descriptions instead of paragraphs

Replaces inline explanation paragraphs and native `title="..."` attributes across the desktop app with one shared hover/focus tooltip (`apps/desktop/tooltips.js` + `.seed-tooltip` in `apps/desktop/components.css`) and short, scannable labels.

## 1. Tooltip behaviour

- **Hover & keyboard focus:** hovering any `[data-hint]` element shows `#seed-tooltip` (`role="tooltip"`) after **400 ms**; focusing it via keyboard shows it immediately.
- **Accessible & contained:** links the active element via `aria-describedby="seed-tooltip"` while open (restoring any prior `aria-describedby` on close), mounts inside open `<dialog>` elements so it stays in the top layer, and clamps strictly inside the viewport. Wide setting labels (> 240 px) anchor on the label's left edge instead of floating mid-row.
- **Dismissal & motion:** hides on mouse leave, blur, `Escape`, pointer down, scroll, window blur, and page switches. Respects `prefers-reduced-motion` and `[data-motion="reduced"|"none"]` (`transition: none`).
- **No duplicate OS tooltips:** strips/upgrades legacy native `title` attributes cleanly.

## 2. Visible words before → after

Measured in the real Electron renderer (`1440×900`, dark theme, populated fixture) before and after trimming explanations into `data-hint` hover descriptions. Values, live statuses, addresses, errors, memory advice, and data-protection warnings remain visible without hovering.

| Screen | Visible words before | Visible words after | Change | Visible hover hints |
|---|---:|---:|---:|---:|
| Home | 74 | 52 | −22 (−30%) | 4 |
| Friends | 75 | 58 | −17 (−23%) | 4 |
| App settings | 136 | 43 | −93 (−68%) | 25 |
| Overview | 66 | 58 | −8 (−12%) | 1 |
| Console | 58 | 39 | −19 (−33%) | 3 |
| Players | 138 | 83 | −55 (−40%) | 3 |
| Mods | 193 | 116 | −77 (−40%) | 5 |
| Backups | 99 | 51 | −48 (−48%) | 6 |
| Sharing → Group | 285 | 157 | −128 (−45%) | 8 |
| Sharing → Addresses | 161 | 59 | −102 (−63%) | 3 |
| Settings → Server | 358 | 206 | −152 (−42%) | 31 |
| Settings → Automation | 79 | 60 | −19 (−24%) | 1 |
| Settings → Storage | 49 | 22 | −27 (−55%) | 3 |
| **Total (13 main screens)** | **1,771** | **1,004** | **−767 (−43%)** | **97** |

## 3. Screenshots & automated guard

- Before/after captures (1440×900 & 1000×700, dark & light, hover & focus, reduced motion):
  `C:\Users\angel\seedhost-wt\_redesign\less-text\before\` and `C:\Users\angel\seedhost-wt\_redesign\less-text\after\`.
- Word-count snapshots: `before\before-words.json` and `after\after-words.json`.
- Regression tests: `tests/less-text-tooltips.test.mjs` verifies the 400 ms hover delay, keyboard focus, `Escape` dismissal, `aria-describedby`, viewport clamping, wide-label alignment after scroll, reduced motion, and a per-screen word budget across all 13 screens (with a strict allow-list only for dynamic status, memory advice, errors, and data-protection warnings).
