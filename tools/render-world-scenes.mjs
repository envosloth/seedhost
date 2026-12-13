// Offline, self-contained voxel painter. Run with `node tools/render-world-scenes.mjs`.
import { writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

const W = 960, H = 312, focal = 540, sea = 18;
const { abs, sin, cos, exp, floor, max, min, hypot } = Math;
const clamp = x => min(1, max(0, x));
const mix = (a, b, t) => a.map((c, i) => c + (b[i] - c) * t);
const tint = (a, k) => a.map(c => c * k);
const rgb = n => [n >> 16, n >> 8 & 255, n & 255];
function rand(x, y, z) {
  let n = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
  n = Math.imul(n ^ n >>> 16, 0x45d9f3b);
  return ((n ^ n >>> 16) >>> 0) / 4294967296;
}
function noise(x, z) {
  const a = floor(x), b = floor(z), u = x - a, v = z - b;
  const row = j => rand(a, 73, j) * (1 - u) + rand(a + 1, 73, j) * u;
  return (row(b) * (1 - v) + row(b + 1) * v) * 2 - 1;
}

// Camera-space landmarks: lateral offset, depth, elevation and radius, in blocks.
const scenes = {
  grove: { eye: 12, horizon: 122, sun: [413, 64], sky: 0x278ed2, mist: 0xffe7ac, water: 0x148898 },
  alpine: { eye: 9, horizon: 177, sun: [298, 52], sky: 0x2956a1, mist: 0xffe1d7, water: 0x2366a0 },
  mesa: { eye: 16, horizon: 137, sun: [382, 76], sky: 0xa65171, mist: 0xffbd6a, water: 0x217a88 },
  lagoon: { eye: 7, horizon: 151, sun: [565, -59], sky: 0x0676cd, mist: 0xc3f6ff, water: 0x00b8b3 },
  birch: { eye: 9, horizon: 148, sun: [505, 46], sky: 0x1785bb, mist: 0xffefc2, water: 0x13799d },
  canyon: { eye: 10, horizon: 154, sun: [479, 122], sky: 0x246abb, mist: 0xffdda4, water: 0x0bb6ad },
  coast: { eye: 10, horizon: 141, sun: [294, -44], sky: 0x0d63bb, mist: 0xc6f6ff, water: 0x046aa3 },
  orchard: { eye: 11, horizon: 147, sun: [348, 44], sky: 0x6789d8, mist: 0xffdbde, water: 0x398db5 },
  fjord: { eye: 7, horizon: 164, sun: [425, 39], sky: 0x156591, mist: 0xbffbf7, water: 0x058f9b },
  marsh: { eye: 5, horizon: 145, sun: [550, 56], sky: 0x282469, mist: 0xf092ab, water: 0x35579d },
  highlands: { eye: 14, horizon: 120, sun: [302, 27], sky: 0x2a77b7, mist: 0xffefd4, water: 0x176591 },
  sunset: { eye: 6, horizon: 153, sun: [405, 117], sky: 0x532364, mist: 0xff923e, water: 0x5e3975 },
};
const peaks = [[-75, 110, 33, 51], [-26, 116, 26, 40], [13, 96, 22, 32],
  [34, 112, 36, 45], [58, 118, 31, 41], [92, 111, 29, 39]];
const buttes = [[-42, 65, 26, 13], [-20, 92, 20, 9], [5, 116, 24, 16], [22, 69, 29, 10],
  [32, 73, 32, 5], [42, 78, 26, 5], [72, 98, 24, 21]];
const islands = [[-68, 95, 17, 17], [-35, 85, 11, 13], [-18, 121, 7, 12],
  [15, 113, 15, 9], [21, 117, 23, 11], [54, 110, 10, 14]];
const stacks = [[-71, 99, 17, 22], [-34, 77, 22, 6], [-24, 72, 15, 3],
  [-14, 78, 7, 3], [23, 126, 12, 17], [41, 99, 18, 16], [49, 73, 20, 16], [46, 57, 11, 8]];
const crags = [[-64, 91, 32, 37], [-38, 80, 24, 21], [-25, 119, 34, 19], [8, 147, 31, 20],
  [27, 109, 35, 18], [48, 81, 32, 23], [55, 61, 22, 14]];
const ridges = [[-64, 106, 26, 43], [-20, 142, 28, 48], [21, 96, 29, 28],
  [37, 103, 33, 22], [74, 111, 27, 33], [-26, 62, 16, 22], [34, 53, 13, 18]];
const sandstone = [0x91423c, 0xcc5134, 0xef7941, 0xffb367, 0xffda99, 0x833947];
const silver = 0xfff7d9;
const stone = [0x95443a, 0xbf5133, 0xd66736, 0xf2994c, 0xffba67, 0x823b37];
const strata = [0, 0, 1, 2, 2, 1, 3, 4, 3, 2, 1, 1, 0, 5, 0, 2, 3, 3, 2, 2];
const sand = 0xffdd9a, snow = 0xfffafa, bark = 0x854b2b, grass = 0x9ccd42;
const stride = 512, layer = stride * stride;
const volume = new Uint32Array(layer * 72);
const id = (x, y, z) => x + 240 + (z + 32) * stride + y * layer;
const C = 0.894427191, S = 0.4472135955;

function terrain(name, u, d) {
  const detail = noise(u / 5, d / 5) + noise(u / 2, d / 2) * .45;
  const hills = noise(u / 16, d / 16) * 3 + detail;
  const bend = abs(u - 8 * sin(d * .102 + .8) - 3);
  if (name === 'grove') {
    const bank = (bend - 5) * .38 + hills * .58;
    return min(bank, 6 + hills * .9) + max(0, d - 65) * .075 + 2 * sin(d / 12) - 2 * clamp((d - 37) / 15);
  }
  if (name === 'alpine') {
    let h = min(7 + hills, (abs(u) - 13) * .44 + hills + sin(d * .19) * 2) - 3 * clamp((d - 42) / 18);
    for (const [x, z, y, r] of peaks) {
      const slope = abs(u - x) + abs(d - z) * .72;
      h = max(h, y * (1 - slope / r) + hills + noise((u + d * .36) / 6, d / 18) * 4);
    }
    return h;
  }
  if (name === 'mesa') {
    let h = min((bend - 4) * .93, 7 + hills) + detail * .5;
    for (const [x, z, y, r] of buttes) {
      const edge = max(abs(u - x + (d - z) * .31), abs(d - z) * .8) + detail;
      h = max(h, y - max(0, edge - r * .55) * 6, 17 - edge * .72);
    }
    return h;
  }
  if (name === 'birch') {
    const shore = abs(u + 4 - sin(d / 10) * 6) - 10 + (d - 52) * .12;
    return min(4 + hills, shore * .45 + detail) + max(0, d - 60) * .13 + 1.4 * cos(d / 6);
  }
  if (name === 'canyon') {
    const edge = abs(u - 5 * cos(d / 6)) - 8 + hills;
    const shelf = min(edge * .73, 6 + hills * .6);
    const wall = abs(u) - 27 + 4 * sin(d / 8 + u / 7) + hills;
    return max(shelf, min(18 + 4 * sin(d / 9) + hills, 6 + wall * 4));
  }
  if (name === 'coast') {
    let h = max(6 - hypot(u + 20, d - 26) * .49, 4 - hypot(u - 24, d - 29) * .38);
    for (const [x, z, y, r] of stacks) {
      const edge = hypot(u - x, (d - z) * .84) + detail - r;
      h = max(h, y + hills * .72 - max(0, edge) * 5, 3 - max(0, edge) * .58);
    }
    return h + detail * .45;
  }
  if (name === 'orchard') {
    const stream = abs(u - 10 * sin(d / 15 + .6)) - 4;
    const cone = hypot(u - 10, d - 133);
    return max(min(stream * .64 + detail, 5 + hills * .75) + max(0, d - 53) * .11,
      38 - max(0, cone - 4) * .81 + hills * .8);
  }
  if (name === 'fjord') {
    let h = max(4 - hypot(u + 20, d - 32) * .39, 3 - hypot(u - 21, d - 23) * .39,
      3 - hypot(u + 8, d - 57) * .4) + detail;
    for (const [x, z, y, r] of crags) {
      const flank = hypot(u - x, (d - z) * .68) + noise(u / 5, d / 15) * 2;
      h = max(h, y + hills - flank * .66 - max(0, flank - r * .54) * 1.65);
    }
    return h;
  }
  if (name === 'marsh') {
    const pools = noise(u / 10, d / 14) + .24 * detail;
    const hummock = max(2 - hypot(u - 14, d - 29) * .28, 2 - hypot(u + 19, d - 30) * .23);
    return max(hummock + detail * .35, pools * 2.3 - .5 - 2 * clamp(1 - abs(u) / 18)) + max(0, d - 81) * .07;
  }
  if (name === 'highlands') {
    const loch = hypot((u + 5) * .7, d - 55) - 13;
    let h = min(9 + hills, loch * .74 + detail) + 2 * sin(u / 8 + d / 11);
    for (const [x, z, y, r] of ridges) {
      const flank = hypot(u - x, (d - z) * .82) + detail;
      h = max(h, y + hills * .8 - .37 * flank - max(0, flank - r * .43) * 1.08);
    }
    return h;
  }
  if (name === 'sunset') {
    const shore = max(4 - hypot(u - 17, d - 31) * .27, 3 - hypot(u + 25, d - 33) * .3);
    const headland = min(10 + hills, (abs(u + 12) - 25) * .34 - abs(d - 94) * .4);
    return max(shore + detail * .47, headland, 6 - hypot(u - 4, d - 124) * .44 + detail);
  }
  let h = max(4 - hypot(u - 20, d - 27) * .37, 3 - hypot(u + 22, d - 21) * .33) + detail * .5;
  for (const [x, z, y, r] of islands) {
    h = max(h, y * (1 - (hypot(u - x, d - z) / r) ** 2) + hills);
  }
  return h;
}

function plant(kind, x, y, z, height) {
  const block = (i, j, k, color) => { volume[id(x + i, y + j, z + k)] = color; };
  for (let j = 0; j < height; j++) {
    const tilt = kind === 'palm' ? -floor(j / 4) : 0;
    block(tilt, j, 0, kind === 'cactus' ? 0x609251 : kind === 'birch' ? silver : bark);
  }
  if (kind === 'cactus') {
    for (const sign of [-1, 1]) {
      const j = sign === 1 ? 2 : 1;
      block(sign, j, 0, 0x578346);
      block(sign * 2, j, 0, 0x578346);
      block(sign * 2, j + 1, 0, 0x65994a);
      block(sign * 2, j + 2, 0, 0x65994a);
    }
  } else if (kind === 'palm') {
    for (let n = 0; n < 9; n++) {
      const a = n * 2.4, length = n % 2 ? 5 : 4;
      for (let r = 0; r <= length; r += .25) {
        const j = height + (n % 2) - floor((r - 1) ** 2 / 5);
        block(Math.round(r * cos(a)) - floor((height - 1) / 4), j, Math.round(r * sin(a)),
          [0x22864c, 0x8ccb2c, 0x46ac41][n % 3]);
      }
    }
  } else if (kind === 'spruce' || kind === 'pine') {
    for (let j = height; j >= 2; j--) {
      const tier = height - j;
      const radius = tier === 0 ? 0 : max(1, floor(tier * .24 + (tier % 3) * .66));
      for (let i = -radius; i <= radius; i++) for (let k = -radius; k <= radius; k++) {
        if (abs(i) + abs(k) > radius) continue;
        block(i, j, k, rand(i, j, k) < .42 ? 0x165368 : 0x1b4353);
        if (kind === 'spruce' && rand(x + i, j, z + k) > .54 && !volume[id(x + i, y + j + 1, z + k)]) block(i, j + 1, k, snow);
      }
    }
  } else if (kind === 'birch' || kind === 'cherry') {
    const amber = rand(x, 37, z) < .5;
    const leaves = kind === 'cherry' ? [0xd94a79, 0xff79a2, 0xffacc0, 0xffd5d8] :
      amber ? [0xb62915, 0xf74b18, 0xff7a22, 0xffa834] : [0xc1830a, 0xf6b800, 0xffd539, 0xffed76];
    for (let i = -5; i <= 5; i++) for (let k = -5; k <= 5; k++) for (let j = -2; j <= 3; j++) {
      const r = rand(x + i, j, z + k);
      const radius = kind === 'birch' ? 8 - (j + .5) ** 2 * .66 : 20 - 3.6 * j * j;
      if (i * i + k * k < radius + (r - .5) * 7) block(i, height + j, k, leaves[floor(r * 4)]);
    }
    if (kind === 'cherry') for (const sign of [-1, 1]) {
      block(sign, height - 3, 0, bark);
      block(sign * 2, height - 2, 0, bark);
    }
  } else if (kind === 'willow' || kind === 'acacia') {
    const willow = kind === 'willow';
    for (let j = 1; j <= 3; j++) block(-j, height - 4 + j, 0, bark);
    for (let i = -7; i <= 6; i++) for (let k = -5; k <= 5; k++) {
      const r = rand(x + i, height, z + k);
      const radius = min(hypot(i - 1, k), hypot(i + 3, k) + 1) + r;
      if (radius > (willow ? 4.5 : 5.3)) continue;
      const base = height - (i < -1 ? 1 : 0);
      const drop = willow && radius > 3 && r > .46 ? floor(r * height * .77) : 0;
      for (let j = -drop; j <= (radius < 3.8 ? 1 : 0); j++) {
        block(i, base + j, k, willow ? (r < .66 ? 0x187076 : 0x50ac63) : 0x3e5045);
      }
    }
  } else {
    for (let j = -2; j <= 2; j++) for (let i = -5; i <= 5; i++) for (let k = -5; k <= 5; k++) {
      const r = rand(x + i, j, z + k);
      const crown = i * i + k * k + 2 * j * j;
      const branch = (i + 3) ** 2 + k * k + 2 * (j + 1) ** 2;
      if (min(crown, branch + 9) < height * 2.2 + (r - .5) * 11) {
        block(i, height + j, k, [0x318033, 0x55992b, 0x84b62b, 0xa3c72d][floor(r * 4)]);
      }
    }
    if (height >= 6) {
      block(-1, height - 3, 0, bark);
      block(-2, height - 2, 0, bark);
    }
  }
}

function build(name) {
  volume.fill(0);
  const trees = [];
  for (let x = -103; x <= 221; x++) for (let z = -10; z < 225; z++) {
    const u = x * C - z * S, d = x * S + z * C;
    if (d < 5 || d > 167 || abs(u) > d + 12) continue;
    const h = Math.round(terrain(name, u, d));
    const y = sea + h;
    if (h <= 0) continue;
    for (let j = sea; j < y; j++) {
      let color;
      if (name === 'mesa') color = stone[strata[(j - sea) % strata.length]];
      else if (name === 'alpine') {
        const cliff = h > 9 && noise((u + d * .35) / 5, d / 14) > .21 && h < 31;
        color = !cliff && j >= y - 1 - rand(x, y, z) * 3 ? snow : 0x526485;
      }
      else if (name === 'lagoon') color = h <= 3 ? sand : j === y - 1 ? 0x56bc41 : 0x477075;
      else if (name === 'canyon') color = sandstone[strata[(j - sea) % strata.length]];
      else if (name === 'coast') color = h <= 2 ? sand : j === y - 1 && (d < 42 || h > 16) ? 0x89c741 : 0xfff6d8;
      else if (name === 'orchard' && h > 16) color = h > 29 + 3 * noise(u / 4, d / 10) ? snow : 0x555487;
      else if (name === 'fjord') {
        const seam = noise(u / 4, d / 11);
        color = h > 23 + seam * 6 && j >= y - 2 ? snow : j === y - 1 && h < 10 ? 0x479760 : seam > 0 ? 0x36495d : 0x526881;
      }
      else if (name === 'marsh') color = j === y - 1 ? 0x629f75 : 0x453348;
      else if (name === 'highlands') {
        const heather = noise(u / 5, d / 4) > .34 && d < 64;
        color = j === y - 1 ? (heather ? 0xc062b2 : 0x89b83e) : h > 14 ? 0x52607a : 0x75522e;
      }
      else if (name === 'sunset') color = j === y - 1 ? 0x91652e : 0x582938;
      else color = h === 1 ? sand : j === y - 1 ? grass : 0x976233;
      volume[id(x, j, z)] = color;
    }
    if (d < 43) continue;
    const p = rand(x, 4, z), a = rand(x, 17, z);
    if (name === 'grove' && h > 1 && p < .011) trees.push(['oak', x, y, z, 3 + floor(a * 3)]);
    if (name === 'alpine' && h < 8 && p < .032) trees.push(['spruce', x, y, z, 5 + floor(a * 4)]);
    if (name === 'mesa' && h < 10 && p < .0014) trees.push(['cactus', x, y, z, 5 + floor(a * 2)]);
    if (name === 'lagoon' && h > 3 && p < .046) trees.push(['oak', x, y, z, 3]);
    if (name === 'birch' && h > 1 && p < .029) trees.push(['birch', x, y, z, 5 + floor(a * 5)]);
    if (name === 'canyon' && h < 7 && p < .003) trees.push(['oak', x, y, z, 3]);
    if (name === 'coast' && h > 8 && u > 24 && p < .021) trees.push(['pine', x, y, z, 4 + floor(a * 4)]);
    if (name === 'orchard' && h > 2 && h < 15 && x % 10 === 0 && z % 10 === 0) trees.push(['cherry', x, y, z, 5]);
    if (name === 'fjord' && h < 9 && p < .045) trees.push(['pine', x, y, z, 4 + floor(a * 6)]);
    if (name === 'marsh' && p < .016) trees.push(['willow', x, y, z, 5 + floor(a * 3)]);
    if (name === 'highlands' && h < 10 && p < .008) trees.push(['pine', x, y, z, 4 + floor(a * 4)]);
    if (name === 'sunset' && h > 1 && p < .004) trees.push(['acacia', x, y, z, 4 + floor(a * 3)]);
  }
  if (name === 'canyon') {
    // Span the river with a wind-cut arch. Its feet widen into the rock shelves.
    for (let x = -20; x < 57; x++) for (let z = 26; z < 82; z++) {
      const u = x * C - z * S, d = x * S + z * C - 59;
      const edge = abs(u) + noise(x / 4, z / 4) * 1.4;
      if (edge > 21 || abs(d + u * .25) > 3 + edge * .16 + noise(x / 3, z / 3)) continue;
      const top = 20 + 1.3 * sin(u / 4) + noise(x / 6, z / 6);
      for (let j = 0; j < top; j++) {
        if (j > 16 - .058 * edge ** 2) volume[id(x, sea + j, z)] = sandstone[strata[j % strata.length]];
      }
    }
  }
  for (const tree of trees) plant(...tree);
  const landmarks = {
    grove: ['oak', [-17, 27, 6], [-12, 38, 5], [11, 32, 8], [23, 36, 5], [19, 22, 6]],
    alpine: ['spruce', [-18, 24, 10], [-14, 30, 9], [-22, 34, 8], [20, 31, 11], [17, 36, 6], [21, 27, 8]],
    mesa: ['cactus', [-22, 31, 6], [21, 30, 6]],
    lagoon: ['palm', [-18, 27, 7], [-22, 32, 10], [14, 31, 9], [23, 35, 7], [22, 27, 6]],
    birch: ['birch', [-19, 27, 10], [-14, 31, 8], [-12, 41, 7], [10, 34, 9], [17, 31, 7], [19, 25, 10]],
    canyon: ['oak', [20, 32, 5], [-21, 29, 4]],
    coast: ['pine', [-20, 27, 9], [-17, 31, 7], [23, 30, 10], [21, 34, 7]],
    orchard: ['cherry', [-18, 28, 7], [-12, 39, 6], [12, 30, 7], [21, 34, 6], [24, 28, 8]],
    fjord: ['pine', [-20, 28, 8], [-17, 32, 8], [-14, 33, 6], [-8, 57, 9], [-11, 56, 6], [19, 26, 9]],
    marsh: ['willow', [-19, 30, 8], [-13, 34, 6], [14, 29, 7], [21, 35, 9]],
    highlands: ['pine', [-19, 27, 10], [-16, 31, 8], [20, 32, 10], [23, 32, 8]],
    sunset: ['acacia', [-21, 33, 6], [13, 30, 8], [24, 34, 6]],
  };
  const [kind, ...positions] = landmarks[name];
  for (const [u, d, height] of positions) {
    const x = Math.round(u * C + d * S), z = Math.round(d * C - u * S);
    let y = sea;
    while (volume[id(x, y, z)]) y++;
    if (y > sea) plant(kind, x, y, z, height);
  }
}

function render(name) {
  const { eye, horizon, sun, sky, mist, water } = scenes[name];
  const haze = rgb(mist), zenith = rgb(sky), lake = rgb(water);
  const sunset = name === 'sunset', dusk = name === 'marsh';
  const warm = ['grove', 'mesa', 'birch', 'canyon', 'sunset'].includes(name);
  const light = sunset ? [1.34, .69, .59] : warm ? [1.18, 1.04, .78] : [1.01, 1.02, 1.03];
  const shadow = sunset ? [.27, .19, .55] : warm ? [.43, .49, .62] : [.39, .56, .8];
  const elevation = sunset ? .21 : name === 'lagoon' || name === 'coast' ? .96 : .52;
  const cloudOffset = { birch: 71, canyon: 37, coast: 56, orchard: 15, fjord: 39, marsh: 19, highlands: 92, sunset: 49 }[name] ?? 0;
  const sunX = (sun[0] - W / 2) / focal;
  // Key light from camera left; the bright sky behind the subject adds rim light.
  const sx = -.92, sz = .24;
  function skyColor(u, v) {
    const distance = hypot((u - sunX) * focal, v * focal + sun[1] - horizon);
    let color = mix(haze, zenith, clamp(v * 4.7) ** .82);
    if (sunset) color = mix(color, [244, 63, 96], .68 * exp(-(((v - .127) * 15) ** 2)));
    if (dusk && v > .09 && rand(floor(u * 270), 52, floor(v * 270)) < .004) return [255, 241, 205];
    if (v > .018) {
      const x = floor((u * 54 + 20) / v / 6) + cloudOffset, z = floor(10 / v);
      const cloud = noise(x / 10, z / 14) + .48 * noise(x / 4, z / 3);
      const cloudLight = sunset ? [255, 161, 86] : dusk ? [167, 129, 202] : [255, 254, 242];
      color = mix(color, cloud > .58 ? cloudLight : haze, clamp((cloud - .22) * 3) * .8);
    }
    if (sunset) return distance < 33 ? [255, 255, 192] : mix(color, [255, 191, 61], exp(-(distance - 33) / 85));
    if (dusk) return distance < 21 ? [255, 254, 245] : mix(color, [234, 226, 255], exp(-distance / 51));
    const glow = exp(-distance / 108) * (warm ? 1.35 : .46);
    return distance < 19 ? [255, 255, 241] : mix(color, [255, 226, 135], clamp(glow * .7)).map(c => c + 64 * glow);
  }

  // Traverse only crossed cells. A bounce at the water plane samples the same world.
  function ray(ox, oy, oz, dx, dy, dz, start, reflected) {
    const ix = Math.sign(dx), iz = Math.sign(dz), iy = dy < 0 ? -1 : 1;
    const tx = abs(1 / dx), ty = abs(1 / dy), tz = abs(1 / dz);
    let x = floor(ox), y = floor(oy), z = floor(oz);
    let a = (ix > 0 ? x + 1 - ox : ox - x) * tx;
    let b = (iy > 0 ? y + 1 - oy : oy - y) * ty;
    let c = (iz > 0 ? z + 1 - oz : oz - z) * tz;
    let t = 0, face = 1;
    while (y < 70 && y >= sea && start + t < 165) {
      // Cross-sections of tiny wildflowers on the sunlit river banks.
      if ((name === 'grove' || name === 'orchard') && t < 48 && !volume[id(x, y, z)] && volume[id(x, y - 1, z)] === grass) {
        const seed = rand(x, 56, z);
        const plane = (x + .5 - ox) * S + (z + .5 - oz) * C;
        if (seed < .18 && plane >= t && plane < min(a, b, c)) {
          const w = abs(ox + plane * dx - x - .5), h = oy + plane * dy - y;
          if (w < .17 && h > .38 && h < .68) return seed < .06 ? [255, 94, 50] : [255, 244, 164];
          if (w < .045 && h < .38) return [67, 116, 28];
        }
      }
      if (volume[id(x, y, z)]) {
        const X = ox + t * dx, Y = oy + t * dy, Z = oz + t * dz;
        const nx = face === 0 ? -ix : 0, ny = face === 1 ? -iy : 0, nz = face === 2 ? -iz : 0;
        let color = volume[id(x, y, z)];
        const grain = rand(floor(X * 6), floor(Y * 6), floor(Z * 6));
        if (color === grass && !ny && Y - y < .62 + grain * .18) color = 0x996435;
        if (color === silver && rand(floor(X * 2), floor(Y * 5), floor(Z * 2)) < .15) color = 0x363340;
        const base = rgb(color);
        // Contact shade around blocks and a directional shadow towards the sun.
        let shade = .12 * (Number(!!volume[id(x + nx, y + ny + 1, z + nz)]) +
          Number(!!volume[id(x + nx, y + ny - 1, z + nz)]) - abs(ny));
        for (let s = .5; s < 34; s += .54) {
          if (volume[id(floor(X + nx * .02 + sx * s), floor(Y + ny * .02 + elevation * s), floor(Z + nz * .02 + sz * s))]) {
            shade += color === grass || color === snow ? .87 : .69;
            break;
          }
        }
        const direct = clamp(.47 + .76 * (nx * sx + ny * elevation + nz * sz)) * (1 - clamp(shade));
        const texture = .87 + .17 * rand(x, y, z) + .14 * grain;
        const lit = base.map((q, i) => q * texture * (shadow[i] + direct * (light[i] - shadow[i])));
        const fog = clamp((t + start - 17) / 155) ** 1.3;
        const glow = exp(-hypot((dx * C - dz * S - sunX) * focal, dy * focal + sun[1] - horizon) / 96);
        return mix(lit, haze, fog * .89).map((q, i) => q + glow * (warm ? 80 : 20) * [1, .7, .28][i]);
      }
      if (a < b && a < c) { t = a; a += tx; x += ix; face = 0; }
      else if (b < c) { t = b; b += ty; y += iy; face = 1; }
      else { t = c; c += tz; z += iz; face = 2; }
    }
    const u = dx * C - dz * S;
    if (y >= sea || reflected) return skyColor(u, dy);
    const X = ox + t * dx, Z = oz + t * dz;
    if (dusk && t < 48 && noise(X / 6, Z / 6) > .1 && rand(floor(X), 17, floor(Z)) < .39) {
      // Lily pads sit flush with the water, with a notch and a tiny blossom.
      const i = X - floor(X) - .5, k = Z - floor(Z) - .5;
      if (abs(i) + abs(k) < .23 && rand(floor(X), 47, floor(Z)) < .25) return [255, 193, 215];
      if (abs(i) + abs(k) < .72 && (i < .14 || k > -.08)) return [73, 167, 128];
    }
    const ripple = rand(floor(u * t * 1.5), 0, floor(t * 7));
    const mirror = ray(X, sea + .001, Z, dx, -dy * (.89 + ripple * .22), dz, t, true);
    const shallow = name === 'lagoon' || name === 'coast' ? clamp(.7 - (t - 23) / 42 + .45 * noise(X / 6, Z / 6)) : 0;
    const pool = mix(lake, [58, 255, 222], shallow);
    const color = mix(pool, mirror, .18 + clamp(1 + dy * 2.9) * .47);
    if (sunset) return mix(color, [255, 216, 100], clamp(exp(-abs(u - sunX) * 10) * (.55 + ripple ** 3 * 2)));
    const glint = exp(-abs(u - sunX) * 13) * (warm ? 150 : 76);
    return color.map((q, i) => q + glint * ripple ** 3 * [1, .86, .6][i] + (ripple > .966 ? 26 : 0));
  }
  const pixels = Buffer.alloc(W * H * 3);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const sum = [0, 0, 0];
    for (const h of [.25, .75]) for (const k of [.25, .75]) {
      const u = (i + h - W / 2) / focal, v = (horizon - j - k) / focal;
      const color = ray(0, sea + eye, 0, C * u + S, v, C - u * S, 0, false);
      for (let n = 0; n < 3; n++) sum[n] += color[n];
    }
    const vignette = 1 - .16 * ((i / W - .5) ** 2 + (j / H - .5) ** 2);
    for (let n = 0; n < 3; n++) pixels[(j * W + i) * 3 + n] = min(255, Math.round(sum[n] * vignette / 8) * 2);
  }
  return pixels;
}

function png(pixels) {
  const uint = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  function chunk(type, data) {
    const body = Buffer.concat([Buffer.from(type), data]);
    return Buffer.concat([uint(data.length), body, uint(crc32(body))]);
  }
  const header = Buffer.concat([uint(W), uint(H), Buffer.from([8, 2, 0, 0, 0])]);
  const rows = Buffer.alloc(H * (1 + W * 3));
  for (let y = 0; y < H; y++) {
    const offset = y * (1 + W * 3);
    rows[offset] = 1; // PNG Sub filter
    for (let x = 0; x < W * 3; x++) {
      const i = y * W * 3 + x;
      rows[offset + x + 1] = pixels[i] - (x < 3 ? 0 : pixels[i - 3]);
    }
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

for (const name of Object.keys(scenes)) {
  build(name);
  const data = png(render(name));
  writeFileSync(new URL(`../apps/desktop/${name}.png`, import.meta.url), data);
  console.log(`${name}.png: ${data.length} bytes`);
}
