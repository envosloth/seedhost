import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { inflateSync } from 'node:zlib';

const scenes = ['grove', 'alpine', 'mesa', 'lagoon', 'birch', 'canyon', 'coast', 'orchard',
  'fjord', 'marsh', 'highlands', 'sunset'];

test('world cards ship twelve distinct, compact, opaque panoramic PNGs', () => {
  const images = [];
  for (const name of scenes) {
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
    assert.ok(!images.some(other => other.equals(rows)), `${name}: duplicate scene`);
    images.push(rows);
  }
});
