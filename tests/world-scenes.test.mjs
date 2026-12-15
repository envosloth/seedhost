import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { inflateSync } from 'node:zlib';

const scenes = ['grove', 'alpine', 'mesa', 'lagoon', 'birch', 'canyon', 'coast', 'orchard',
  'fjord', 'marsh', 'highlands', 'sunset'];

test('world cards ship twelve distinct, compact, opaque panoramic PNGs', () => {
  const images = [];
  for (const name of scenes) {
    const pixels = readScene(name);
    assert.ok(!images.some(other => other.equals(pixels)), `${name}: duplicate scene`);
    images.push(pixels);
  }
});

// Count flat texels with a hard boundary, not just large uniform surfaces like sky.
// Downsampling and blur belong to the desktop, not the original artwork.
test('near terrain keeps crisp, multi-pixel texture in every panorama', () => {
  for (const name of scenes) {
    const pixels = readScene(name);
    const change = i => Math.max(...[0, 1, 2].map(c => Math.abs(pixels[i + c] - pixels[i + c - 3])));
    let edges = 0;
    for (let y = 212; y < 312; y++) {
      for (let x = 2; x < 959; x++) {
        const i = (y * 960 + x) * 3;
        if (change(i) >= 16 && !change(i - 3) && !change(i + 3)) edges++;
      }
    }
    assert.ok(edges >= 500, `${name}: only ${edges} crisp foreground edges`);
  }
});

test('sunset has a square sun with hard edges rather than a round glow', () => {
  const pixels = readScene('sunset');
  let left = 960, top = 312, right = 0, bottom = 0, count = 0;
  for (let y = 0; y < 156; y++) {
    for (let x = 0; x < 960; x++) {
      const i = (y * 960 + x) * 3;
      if (pixels[i] >= 250 && pixels[i + 1] >= 250 && pixels[i + 2] >= 175) {
        left = Math.min(x, left); top = Math.min(y, top);
        right = Math.max(x, right); bottom = Math.max(y, bottom);
        count++;
      }
    }
  }
  const width = right - left + 1;
  assert.ok(width >= 40 && width === bottom - top + 1, 'expected a visible square');
  assert.equal(count, width ** 2, 'all four corners should be solid');
});

test('wildflower meadows have bright foreground blossoms against green turf', () => {
  for (const name of ['grove', 'highlands']) {
    const pixels = readScene(name);
    let petals = 0;
    for (let i = 960 * 180 * 3; i < pixels.length; i += 3) {
      if (pixels[i] > 205 && pixels[i + 1] < 110 && pixels[i + 2] < 105) petals++;
    }
    assert.ok(petals > 100, `${name}: missing red wildflowers`);
  }
});

// The first-run mask exposes only part of grove. A treetop above the skyline
// should still be visible in that crop, not just sky or distant hills.
test('the welcome crop retains a foreground oak canopy', () => {
  const pixels = readScene('grove');
  let leaves = 0;
  for (let y = 32; y < 95; y++) for (let x = 540; x < 666; x++) {
    const i = (960 * y + x) * 3;
    if (pixels[i + 1] > pixels[i] * 1.25 && pixels[i + 1] > pixels[i + 2] * 1.5) leaves++;
  }
  assert.ok(leaves >= 1600, `only ${leaves} green pixels above the ridge`);
});

function readScene(name) {
  const png = readFileSync(new URL(`../apps/desktop/${name}.png`, import.meta.url));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', name);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [960, 312], name);
  assert.deepEqual([...png.subarray(24, 29)], [8, 2, 0, 0, 0], `${name}: non-interlaced RGB`);
  assert.ok(png.length < 400 * 1024, `${name}: exceeds 400 KiB`);

  const data = [];
  for (let i = 8; i < png.length;) {
    const size = png.readUInt32BE(i);
    if (png.toString('ascii', i + 4, i + 8) === 'IDAT') data.push(png.subarray(i + 8, i + 8 + size));
    i += size + 12;
  }
  const rows = inflateSync(Buffer.concat(data), { maxOutputLength: 312 * (1 + 960 * 3) });
  assert.equal(rows.length, 312 * (1 + 960 * 3), `${name}: incomplete image`);
  const pixels = Buffer.alloc(960 * 312 * 3);
  for (let y = 0; y < 312; y++) {
    const start = y * 960 * 3;
    assert.equal(rows[start + y], 1, 'expected PNG Sub filter');
    for (let i = start; i < start + 960 * 3; i++) {
      pixels[i] = rows[i + y + 1] + (i < start + 3 ? 0 : pixels[i - 3]);
    }
  }
  return pixels;
}
