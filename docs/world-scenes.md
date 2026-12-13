# World card artwork

The twelve panoramas in `apps/desktop/` are original Seed Hosting artwork. The [offline renderer](../tools/render-world-scenes.mjs) builds terrain, trees and water from coordinates, fixed palettes and deterministic noise. It traces light, shadows and reflections and writes the PNGs directly. No image models, external artwork, Minecraft assets, screenshots, logos or text are used.

| Original four | New landscapes | New landscapes |
| --- | --- | --- |
| `grove.png` – oak-lined river | `birch.png` – autumn woodland | `fjord.png` – glacial inlet |
| `alpine.png` – snowy peaks | `canyon.png` – sandstone arch | `marsh.png` – moonlit willows |
| `mesa.png` – desert buttes | `coast.png` – chalk sea stacks | `highlands.png` – heather and ridges |
| `lagoon.png` – palm islands | `orchard.png` – cherry blossoms | `sunset.png` – acacias at sundown |

The renderer and images are covered by the repository’s [MIT license](../LICENSE). Commercial use and modification are permitted. Include the copyright and permission notices when distributing copies or substantial portions.

Run `node tools/render-world-scenes.mjs` from the repository root to regenerate all twelve 960 × 312 images. To check reproducibility without overwriting artwork, copy the script to a scratch `tools/` directory, create its sibling `apps/desktop/` directory, run the copy with the same Node version and compare the files byte for byte.

Run `node --test tests/world-scenes.test.mjs` to check dimensions, opaque RGB format, uniqueness and the 400 KiB per-file limit. Review the scenes at card size with a 1.6 px blur; keep the source images sharp. Only Node built-ins are needed for rendering and tests. The app loads the checked-in PNGs, not the renderer.
