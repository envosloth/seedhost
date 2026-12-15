import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';

// The icon generator writes unfiltered RGBA rows in a single IDAT chunk.
function pixels(png) {
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  const idat = png.indexOf('IDAT');
  const raw = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)));
  return { width, height, pixel: (x, y) => raw.readUInt32BE(y * (width * 4 + 1) + 1 + x * 4) };
}

test('a seed rises and leaves open in order on a fixed block, ending pixel-for-pixel on the launcher mark', async () => {
  const strip = await readFile(new URL('../apps/desktop/sprout.png', import.meta.url)).catch(() => null);
  assert.ok(strip, 'the growth strip is bundled');
  const { width, height, pixel } = pixels(strip);
  const icon = pixels(await readFile(new URL('../apps/desktop/icon.png', import.meta.url)));
  assert.deepEqual([width, height], [12 * 32, 32]);
  const frame = (n, x, y) => pixel(32 * n + x, y);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const destination = icon.pixel(8 * x, 8 * y);
    assert.equal(frame(11, x, y), destination, `final pixel ${x},${y}`);
    if (y < 7) assert.equal(frame(0, x, y), 0, 'the block starts bare');
    if (y >= 16) for (let n = 0; n < 11; n++) assert.equal(frame(n, x, y), destination, 'fixed block');
  }
  const seedTop = n => Array.from({ length: 16 }, (_, y) => y).find(y => frame(n, 15, y) === 0xffcd70ff);
  assert.ok(seedTop(1) > seedTop(2) && seedTop(2) > seedTop(3), 'the amber seed lifts');
  assert.equal(frame(5, 15, 12), frame(11, 15, 12), 'the stem grows from the soil');
  assert.equal(frame(5, 5, 6), 0);
  assert.notEqual(frame(8, 5, 6), 0, 'left leaf opens first');
  assert.equal(frame(8, 26, 2), 0);
  assert.notEqual(frame(11, 26, 2), 0, 'right leaf opens last');
});

// The Windows shortcut / taskbar icon must be a real multi-size .ico built from the same mark as icon.png.
test('the block is a clean rounded cube with a flat base and even margins', async () => {
  const icon = pixels(await readFile(new URL('../apps/desktop/icon.png', import.meta.url)));
  const span = y => { const xs = []; for (let x = 0; x < 32; x++) if (icon.pixel(8 * x, 8 * y) !== 0) xs.push(x); return xs; };
  const bottom = span(29);
  assert.ok(bottom.length >= 20, `the base should be a broad flat edge, got ${bottom.length} pixels`);
  assert.equal(new Set(bottom.map((x, i) => x - i)).size, 1, 'the base is one solid run');
  assert.equal(span(30).length, 0, 'the icon leaves a bottom margin');
  assert.equal(span(0).length, 0, 'the icon leaves a top margin');
  assert.equal(span(1).length > 0, true, 'the sprout starts below the top margin');
  assert.ok(span(24).length >= 26, 'the block sides stay straight and wide');
});

test('icon.ico holds PNG images at the sizes Windows uses', async () => {
  const ico = await readFile(new URL('../apps/desktop/icon.ico', import.meta.url)).catch(() => Buffer.alloc(0));
  assert.ok(ico.length > 6, 'apps/desktop/icon.ico exists');
  assert.equal(ico.readUInt16LE(0), 0, 'reserved');
  assert.equal(ico.readUInt16LE(2), 1, 'type 1 = icon');
  const count = ico.readUInt16LE(4);
  const sizes = [];
  for (let i = 0; i < count; i++) {
    const entry = 6 + i * 16;
    const size = ico[entry] || 256;
    const length = ico.readUInt32LE(entry + 8), offset = ico.readUInt32LE(entry + 12);
    assert.ok(offset + length <= ico.length, `entry ${size} lies inside the file`);
    assert.deepEqual([...ico.subarray(offset, offset + 8)], [137, 80, 78, 71, 13, 10, 26, 10], `entry ${size} is PNG data`);
    assert.equal(ico.readUInt32BE(offset + 16), size, `entry ${size} PNG width matches its directory entry`);
    sizes.push(size);
  }
  assert.deepEqual(sizes, [16, 24, 32, 48, 64, 256]);
});
test('the Windows mark uses a crisp 32-pixel grid, also used by the sidebar and splash', async () => {
  const html = await readFile(new URL('../apps/desktop/index.html', import.meta.url), 'utf8');
  const png = await readFile(new URL('../apps/desktop/icon.png', import.meta.url));
  const ico = await readFile(new URL('../apps/desktop/icon.ico', import.meta.url));
  assert.deepEqual(png, ico.subarray(-png.length));
  assert.deepEqual(png, await readFile(new URL('../apps/desktop/icon-256.png', import.meta.url)));
  const { pixel } = pixels(png);
  const palette = new Set();
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    assert.equal(pixel(x, y), pixel(x & ~7, y & ~7), 'no smoothing within a pixel');
    palette.add(pixel(x, y));
  }
  assert.ok(palette.size >= 6 && palette.size <= 32);
  assert.match(html, /class="logo brand-logo" src="icon.png"/);
  assert.match(html, /class="logo splash-logo" src="sprout.png"/);
});
