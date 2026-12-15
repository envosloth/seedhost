# World card artwork

The twelve panoramas in `apps/desktop/` are original Seed Hosting artwork. The [offline renderer](../tools/render-world-scenes.mjs) places the eye 1.62 blocks above a foreground ledge, then traces a ray per pixel through stepped terrain and trees. It draws grass fringes, bark, leaves and plant cutouts on a 16 × 16 grid near the camera. Flat face shading, canopy shadows and a layer of square cloud tiles replace cinematic lighting and reflections.

| 1–4 | 5–8 | 9–12 |
| --- | --- | --- |
| `grove.png` – oak-lined river | `birch.png` – birch clearing | `fjord.png` – glacial inlet |
| `alpine.png` – snowy peaks | `canyon.png` – sandstone arch | `marsh.png` – moonlit willows |
| `mesa.png` – desert buttes | `coast.png` – chalk sea stacks | `highlands.png` – wildflower meadow |
| `lagoon.png` – jungle islands | `orchard.png` – cherry blossoms | `sunset.png` – acacias at sundown |

## Provenance and license

Official Minecraft screenshots in [Forest](https://www.minecraft.net/en-us/article/forest), [Meadow](https://www.minecraft.net/en-us/article/around-block--meadow), [Badlands](https://www.minecraft.net/en-us/article/around-block--badlands) and [Plains](https://www.minecraft.net/en-us/article/around-block--plains) were visual references for scale, terrain and cloud shapes. The renderer uses only coordinates, hand-chosen colors and deterministic noise. No screenshot pixels, game textures, models or other third-party assets are included or read by the renderer.

The renderer and generated images are covered by the repository’s [MIT license](../LICENSE). Commercial use and modification are permitted. Include the copyright and permission notices when distributing copies or substantial portions. This license does not cover the linked references.

## Regeneration and review

Run `node tools/render-world-scenes.mjs` from the repository root to regenerate all twelve 960 × 312 images. To check reproducibility without overwriting artwork, copy the script to a scratch `tools/` directory, create its sibling `apps/desktop/` directory, run the copy with the same Node version and compare the files byte for byte. Only Node built-ins are needed. The app loads the checked-in PNGs, not the renderer.

Run `node --test tests/world-scenes.test.mjs` to check dimensions, opaque RGB format, uniqueness, the 400 KiB per-file limit and visual details including the square sun and the welcome crop’s oak. Review all twelve sharp originals and simulate a 2.35 px blur **after** scaling to card size (350 × 120 and 318 × 88). Keep the blur out of the PNGs.
