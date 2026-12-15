// Offline, self-contained voxel painter. Run with `node tools/render-world-scenes.mjs`.
import { writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

const W = 960, H = 312, focal = 434, sea = 18;
const { abs, sin, cos, floor, max, min, hypot } = Math;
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

// Eye height above water, horizon in pixels, upper sky, distance haze, water.
const scenes = {
  grove:     [4.62, 155, 0x72a6ff, 0xc6e3ff, 0x315dd3],
  alpine:    [5.62, 187, 0x6699ed, 0xc0dcff, 0x588bcc],
  mesa:      [7.62, 177, 0x71a8f8, 0xcce2ff, 0x3858ae],
  lagoon:    [2.62, 146, 0x62a3fb, 0xbbe6ff, 0x119da4],
  birch:     [3.62, 170, 0x75a9ff, 0xc4ddff, 0x335bd1],
  canyon:    [4.62, 196, 0x709bee, 0xd8e5ff, 0x2658a5],
  coast:     [4.62, 132, 0x76afff, 0xc4e5ff, 0x224cc1],
  orchard:   [5.62, 166, 0x89b5ff, 0xe0e8ff, 0x396ccf],
  fjord:     [3.62, 181, 0x7392cb, 0xc3dafa, 0x205782],
  marsh:     [2.62, 152, 0x333775, 0xb5a1c1, 0x2c5159],
  highlands: [9.62, 152, 0x6d9ffe, 0xb6d5ff, 0x2d5db2],
  sunset:    [3.62, 169, 0x7b70a6, 0xff9743, 0x414676],
};
const peaks = [[-75, 110, 33, 51], [-26, 116, 26, 40], [13, 96, 22, 32],
  [34, 112, 36, 45], [58, 118, 31, 41], [92, 111, 29, 39]];
const buttes = [[-42, 65, 26, 13], [-20, 92, 20, 9], [5, 116, 24, 16], [22, 69, 29, 10],
  [32, 73, 32, 5], [42, 78, 26, 5], [72, 98, 24, 21]];
const islands = [[-68, 95, 17, 17], [-35, 85, 11, 13], [-18, 121, 7, 12],
  [15, 113, 15, 9], [21, 117, 23, 11], [54, 110, 10, 14]];
const stacks = [[-74, 99, 14, 15], [-22, 61, 17, 4], [-13, 57, 12, 2],
  [-14, 78, 7, 3], [23, 126, 12, 17], [41, 99, 18, 16], [49, 73, 20, 16], [46, 57, 11, 8]];
const crags = [[-64, 91, 32, 37], [-38, 80, 24, 21], [-25, 119, 34, 19], [8, 147, 31, 20],
  [27, 109, 35, 18], [48, 81, 32, 23], [55, 61, 22, 14]];
const ridges = [[-64, 106, 26, 43], [-20, 142, 28, 48], [21, 96, 29, 28],
  [37, 103, 33, 22], [74, 111, 27, 33], [-26, 62, 16, 22], [34, 53, 13, 18]];
const sandstone = [0x995343, 0xc46843, 0xdd8844, 0xdeac76, 0xffdcab, 0x823e33];
const stone = [0x99573d, 0xae593a, 0xbd724e, 0xd89860, 0xe8c3ad, 0x73382d];
const strata = [0, 0, 1, 2, 2, 1, 3, 4, 3, 2, 1, 1, 0, 5, 0, 2, 3, 3, 2, 2];
const sand = 0xeaddab, snow = 0xf7fcff, bark = 0x755531, silver = 0xfffdeb;
const dirt = 0x916347, grass = 0x79b647, turf = 0x5c9d51, olive = 0xa9af4c;
const reed = 0x8fc851, cactus = 0x53882a, pineLog = 0x503b29, cherryLog = 0x57303c, redSand = 0xd68132;
const ground = new Set([grass, turf, olive]);
const oak = 0x508e2f, birch = 0x72a041, spruce = 0x305e48, cherry = 0xf8a9c4;
const leaves = new Set([oak, birch, spruce, cherry, 0x678137, 0x527126, 0x38962b]);
const stride = 512, layer = stride * stride;
const cover = new Uint8Array(layer);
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

// Sparse corner blocks and holes in the foliage break up the canopy silhouette.
function plant(kind, x, y, z, height) {
  const block = (i, j, k, color) => { volume[id(x + i, y + j, z + k)] = color; };
  const sign = rand(x, 3, z) > .5 ? 1 : -1;
  const log = kind === 'cactus' ? cactus : kind === 'birch' ? silver :
    kind === 'cherry' ? cherryLog : kind === 'pine' || kind === 'spruce' ? pineLog : bark;
  for (let j = 0; j < height; j++) block(0, j, 0, log);
  if (kind === 'cactus') return;
  function crown(dx, dz, level, radii, leaf) {
    radii.forEach((r, n) => {
      for (let i = -r; i <= r; i++) for (let k = -r; k <= r; k++) {
        const a = dx + i, b = dz + k, j = level + n;
        const corner = abs(i) + abs(k);
        if (corner > r * 1.65 && rand(x + a, y + j, z + b) < .78) continue;
        if (!volume[id(x + a, y + j, z + b)]) block(a, j, b, leaf);
      }
    });
  }
  if (kind === 'spruce' || kind === 'pine') {
    const radii = height < 7 ? [2, 1, 1, 0] : height < 10 ? [2, 2, 1, 2, 1, 0] : [3, 2, 2, 1, 2, 1, 1, 0];
    crown(0, 0, height + 1 - radii.length, radii, spruce);
  } else if (kind === 'acacia' || kind === 'cherry') {
    const pink = kind === 'cherry';
    for (let n = 1; n <= 3; n++) block(n * sign, height - 4 + n, 0, log);
    for (let n = 1; n <= 2; n++) block(-n * sign, height - 4 + n, 1, log);
    crown(3 * sign, 0, height - 1, pink ? [2, 3, 2] : [3, 1], pink ? cherry : 0x678137);
    crown(-2 * sign, 1, height - 2, pink ? [2, 2, 1] : [2, 1], pink ? cherry : 0x678137);
  } else {
    const leaf = kind === 'willow' ? 0x527126 : kind === 'jungle' ? 0x38962b : kind === 'birch' ? birch : oak;
    crown(0, 0, height - 2, kind === 'jungle' ? [3, 3, 2] : [2, 2, 1, 1], leaf);
    if (kind === 'willow' || kind === 'jungle') {
      for (let i = -2; i <= 2; i++) for (let k = -2; k <= 2; k++) {
        if (max(abs(i), abs(k)) !== 2) continue;
        const drop = floor(rand(x + i, 14, z + k) * 6) - 2;
        for (let j = 0; j < drop; j++) block(i, height - 3 - j, k, leaf);
      }
    }
  }
}

// Shape a walkable foreground separately from the distant ridgelines. The
// camera is 1.62 blocks above the near ledge. Negative heights are underwater.
function elevation(name, u, d) {
  const rough = noise((u + 4) / 6, (d - 4) / 7) * .85 + noise(u / 2, d / 2) * .31;
  const near = scenes[name][0] - 1.62;
  let h;
  switch (name) {
    case 'grove': h = max(2.65 - hypot(u - 5, d - 14) * .45, min(5, 1.6 + abs(u - 5 + d * .38) * .43 - d * .37)); break;
    case 'alpine': h = 4 - d * .14 + u * .19 + 2 * sin(d / 6); break;
    case 'mesa': h = min(8, 6 - .28 * d - .33 * u) + 1.4 * sin(u / 5); break;
    case 'lagoon': h = 1.5 - .29 * d - u * .52; break;
    case 'birch': h = 2 + abs(u + 3) * .26 + sin(d * .32) * .76; break;
    case 'canyon': h = min(6, 2.4 - d * .37 + abs(u + 2) * .64); break;
    case 'coast': h = min(6, 2.6 - d * .34 + u * .54); break;
    case 'orchard': h = 4 - d * .13 + abs(u - 2) * .18 + sin(u * .44); break;
    case 'fjord': h = 2.2 - d * .28 - u * .45; break;
    case 'marsh': h = 1.1 - d * .25 + abs(u - 1) * .4; break;
    case 'highlands': h = 8 + sin(d / 3 + u / 6) + u * .13; break;
    case 'sunset': h = min(5, 2.2 - .17 * d + .38 * u); break;
  }
  const t = clamp((d - 4) / 5), far = clamp((d - 17) / 17);
  const foreground = near + (h + rough - near) * t;
  return foreground * (1 - far) + terrain(name, u, d) * far;
}

function build(name) {
  volume.fill(0);
  cover.fill(0);
  const trees = [];
  for (let x = -103; x <= 221; x++) for (let z = -10; z < 225; z++) {
    const u = x * C - z * S, d = x * S + z * C;
    if (d < 1 || d > 167 || abs(u) > 1.12 * d + 6) continue;
    const h = Math.round(elevation(name, u, d));
    const y = sea + h;
    if (h <= 0) continue;
    for (let j = sea; j < y; j++) {
      let color;
      const top = j === y - 1;
      if (name === 'mesa' || name === 'canyon') {
        const palette = name === 'mesa' ? stone : sandstone;
        color = top && h < 8 ? redSand : palette[strata[(j - sea) % strata.length]];
      } else if (name === 'alpine') {
        const cliff = h > 9 && noise((u + d * .35) / 5, d / 14) > .21 && h < 31;
        color = !cliff && j >= y - 1 - rand(x, y, z) * 3 ? snow : 0x797f89;
      } else if (name === 'coast' && d >= 35) {
        color = top && h > 12 ? turf : h < 3 ? sand : 0xcacac3;
      } else if ((name === 'fjord' && h > 8) || (name === 'orchard' && h > 18)) {
        color = h > 23 + noise(u / 4, d / 11) * 6 && j >= y - 2 ? snow : 0x72737a;
      } else if ((name === 'lagoon' && h <= 2) || (h === 1 && name !== 'marsh' && name !== 'fjord')) {
        color = sand;
      } else {
        const green = name === 'sunset' ? olive : ['marsh', 'fjord', 'highlands'].includes(name) ? turf : grass;
        color = top ? green : h > 14 && j < y - 2 ? 0x848487 : dirt;
      }
      volume[id(x, j, z)] = color;
    }
    if (d < 25) continue;
    const p = rand(x, 4, z), a = rand(x, 17, z);
    const wood = noise(u / 11, d / 12) + .25;
    if (name === 'grove' && h > 1 && p < .034 * wood) trees.push([a < .18 ? 'birch' : 'oak', x, y, z, 4 + floor(a * 3)]);
    if (name === 'alpine' && h < 8 && p < .026) trees.push(['spruce', x, y, z, 5 + floor(a * 6)]);
    if (name === 'mesa' && h < 10 && p < .008) trees.push(['cactus', x, y, z, 1 + floor(a * 3)]);
    if (name === 'lagoon' && h > 2 && p < .041) trees.push(['jungle', x, y, z, 4 + floor(a * 10)]);
    if (name === 'birch' && h > 1 && p < .035) trees.push(['birch', x, y, z, 5 + floor(a * 4)]);
    if (name === 'canyon' && h < 7 && p < .003) trees.push(['cactus', x, y, z, 2]);
    if (name === 'coast' && h > 12 && u > 24 && p < .021) trees.push(['pine', x, y, z, 5 + floor(a * 4)]);
    if (name === 'orchard' && h > 2 && h < 15 && p < .014 * (wood + .54)) trees.push(['cherry', x, y, z, 5 + floor(a * 3)]);
    if (name === 'fjord' && h < 9 && p < .035) trees.push(['pine', x, y, z, 5 + floor(a * 6)]);
    if (name === 'marsh' && p < .016) trees.push(['willow', x, y, z, 5 + floor(a * 2)]);
    if (name === 'highlands' && h < 12 && p < .012 * wood) trees.push(['oak', x, y, z, 4 + floor(a * 3)]);
    if (name === 'sunset' && h > 1 && p < .008) trees.push(['acacia', x, y, z, 5 + floor(a * 3)]);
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
    grove: ['oak', [-9, 12, 5], [5, 14, 5], [15, 21, 4], [4, 30, 5]],
    alpine: ['spruce', [-11, 16, 8], [-12, 22, 6], [10, 11, 9], [8, 20, 7]],
    mesa: ['cactus', [-5, 9, 3], [7, 17, 2], [-9, 22, 1]],
    lagoon: ['jungle', [-9, 14, 5], [-10, 20, 10], [-19, 25, 6]],
    birch: ['birch', [-7, 11, 5], [-5, 16, 6], [-2, 23, 6], [6, 14, 5], [8, 9, 6], [13, 22, 6]],
    canyon: ['cactus', [7, 12, 2], [6, 17, 1], [-14, 20, 3]],
    coast: ['pine', [9, 14, 6], [11, 22, 6]],
    orchard: ['cherry', [-11, 18, 6], [-6, 24, 6], [8, 15, 5]],
    fjord: ['pine', [-9, 12, 8], [-8, 18, 7], [-15, 27, 7], [19, 27, 8]],
    marsh: ['willow', [-7, 10, 5], [-8, 20, 5], [11, 15, 6], [9, 22, 5]],
    highlands: ['oak', [9, 19, 4]],
    sunset: ['acacia', [8, 18, 6], [15, 21, 5], [-18, 30, 6]],
  };
  const [kind, ...positions] = landmarks[name];
  for (const [u, d, height] of positions) {
    const x = Math.round(u * C + d * S), z = Math.round(d * C - u * S);
    let y = sea;
    while (volume[id(x, y, z)] && !leaves.has(volume[id(x, y, z)])) y++;
    if (y > sea) plant(kind, x, y, z, height);
  }
  // Reed clusters along two beaches, each stalk rooted on the last sand step.
  if (name === 'lagoon' || name === 'coast') {
    for (let x = -6; x <= 24; x++) for (let z = 1; z < 25; z++) {
      const d = x * S + z * C, u = x * C - z * S;
      if (d < 8 || d > 16 || abs(u) < 2) continue;
      const root = id(x, sea, z);
      if (volume[root] !== sand || volume[root + layer] ||
        [1, -1, stride, -stride].every(step => volume[root + step])) continue;
      for (let j = 1; j <= 1 + floor(rand(x, 89, z) * 3); j++) volume[root + j * layer] = reed;
    }
  }
  for (let i = sea * layer; i < volume.length; i++) {
    if (volume[i]) cover[i % layer] = floor(i / layer);
  }
}

function render(name) {
  const [eye, horizon, sky, mist, water] = scenes[name];
  const haze = rgb(mist), zenith = rgb(sky), lake = rgb(water);
  const sunset = name === 'sunset', dusk = name === 'marsh';
  const light = sunset ? [1, .69, .57] : dusk ? [.61, .77, 1.07] : [1, 1, 1];
  const offset = Object.keys(scenes).indexOf(name) * 37;
  function skyColor(u, v) {
    const x = u * focal, y = v * focal;
    let color = mix(haze, zenith, clamp(v * 5));
    if (sunset) {
      if (max(abs(x + 86), abs(y - 75)) < 32) return [255, 255, 201];
      color = mix(color, [255, 169, 51], .89 * clamp(1 - hypot(x + 86, y - 65) / 340));
    }
    if (dusk && max(abs(x - 65), abs(y - 104)) < 24) return [238, 243, 255];
    if (dusk && v > .07 && rand(floor(x / 2), 52, floor(y / 2)) < .004) return [255, 241, 205];
    // A single flat layer of connected square cloud tiles, with a narrow lit rim.
    if (v > .048) {
      const cloud = h => {
        const i = floor((u * C + S) * h), k = floor((C - u * S) * h);
        return noise(i / 3 + offset, k / 3) + rand(i, 12, k) * .47 > .77;
      };
      const bottom = cloud(4.6 / v);
      if (bottom || cloud(4.81 / v)) {
        const base = sunset ? [252, 170, 115] : dusk ? [105, 103, 139] : [248, 251, 255];
        return mix(color, tint(base, bottom ? .85 : 1), .87);
      }
    }
    return color;
  }

  // Cutouts drawn on the camera-facing diagonal of each planted block. The
  // stepped petals and forked blades are defined directly on a 16 by 16 grid.
  function sprig(i, j, seed, soil) {
    const dry = soil === redSand;
    const bloom = name === 'highlands' ? .18 : name === 'grove' ? .09 : name === 'orchard' ? .085 : dusk || sunset ? 0 : .026;
    if (!dry && seed < bloom) {
      const center = 9 + floor(seed * 117) % 4;
      const row = abs(j - center), col = abs(i);
      if (row < 3 && row + col < 4 && !(j > center && !i && seed < bloom * .51)) {
        if (j === center && col <= 1) return [255, 182, 23];
        const petal = name === 'orchard' ? 0xffc6dc : seed < bloom * .51 ? 0xf23527 : seed < bloom * .82 ? 0xffd820 : 0xfffeef;
        return tint(rgb(petal), j < center ? .87 : 1);
      }
      if (j < center && (i === 0 || abs(i) === j - 2 && j < 6 || i === -1 && j < 4)) return [58, 116, 29];
      return;
    }
    const blade = i - Math.sign(i) * floor(j * (dry ? .43 : .12 + seed * .26));
    const length = floor(4 + rand(blade, 32, floor(seed * 41)) * 9) - abs(blade);
    if (abs(blade) > 5 || j >= length || (dry && blade % 3)) return;
    const tuft = dry ? 0xa4733b : soil === turf ? 0x498b43 : soil === olive ? 0x99953d : 0x71a638;
    return tint(rgb(tuft), .52 + rand(blade, 13, j) * .37 + j * .046);
  }

  function ray(dx, dy, dz) {
    const oy = sea + eye;
    const ix = Math.sign(dx), iz = Math.sign(dz), iy = dy < 0 ? -1 : 1;
    const tx = abs(1 / dx), ty = abs(1 / dy), tz = abs(1 / dz);
    let x = 0, y = floor(oy), z = 0;
    let a = ix > 0 ? tx : 0;
    let b = (iy > 0 ? y + 1 - oy : oy - y) * ty;
    let c = iz > 0 ? tz : 0;
    let t = 0, face = 1;
    while (y < 70 && y >= sea && t < 165) {
      const cell = volume[id(x, y, z)];
      if (t < 46 && !cell) {
        const soil = volume[id(x, y - 1, z)];
        if (ground.has(soil) || soil === redSand) {
          const seed = rand(x, 56 + offset, z);
          const plane = (x + .5) * S + (z + .5) * C;
          const density = soil === redSand ? .12 : name === 'highlands' ? .68 : .39;
          if (seed < density && plane >= t && plane < min(a, b, c)) {
            const localX = (dx * plane - x - .5) * C - (dz * plane - z - .5) * S;
            const plant = sprig(floor(localX * 16), floor((oy + dy * plane - y) * 16), seed, soil);
            if (plant) return plant.map((c, n) => c * light[n] * (cover[id(x, 0, z)] > y ? .65 : 1));
          }
        }
      }
      if (cell === reed) {
        const plane = (x + .5) * S + (z + .5) * C;
        if (plane >= t && plane < min(a, b, c)) {
          const col = floor(((dx * plane - x - .5) * C - (dz * plane - z - .5) * S) * 16);
          const row = floor((oy + plane * dy - y) * 16);
          if (abs(col) < 7 && col % 4 && (row < 13 || !(col % 2))) {
            return tint(rgb(cell), row % 7 ? .69 + .47 * rand(col, 31, x) : .54);
          }
        }
      } else if (cell) {
        const X = t * dx, Y = oy + t * dy, Z = t * dz;
        const nx = face === 0 ? -ix : 0, ny = face === 1 ? -iy : 0, nz = face === 2 ? -iz : 0;
        let color = cell;
        // Nearest-neighbour texels stay locked to the block, even on sloped sight lines.
        const scale = t > 53 ? 4 : t > 31 ? 8 : 16;
        const i = floor((nx ? Z : X) * scale), j = floor((ny ? Z : Y) * scale);
        const grain = rand(i, face, j);
        let texture = .79 + floor(grain * 6) * .08;
        if (ground.has(color) && !ny && Y - y < .73 + rand(i, y, z) * .14) color = dirt;
        if (color === silver && rand(floor(i / 4), 5, j) < .16) color = 0x39302a;
        if (leaves.has(color)) {
          texture = grain < .17 ? .35 : .69 + floor(grain * 6) * .105;
        }
        if (color === bark || color === pineLog || color === cherryLog) texture *= .72 + rand(i, 11, floor(j / 6)) * .55;
        if (color === cactus) texture *= i % 3 === 0 ? .65 : 1.14;
        if (t > 25) texture = .47 + .53 * texture;
        if (color === snow || color === sand || color === redSand) texture = .68 + texture * .32;
        const side = ny > 0 ? 1 : ny < 0 ? .49 : nx ? .68 : .86;
        const shadow = cover[id(x + nx, 0, z + nz)] > y ? .64 : 1;
        const contact = !ny && volume[id(x + nx, y - 1, z + nz)] && Y - y < .25 ? .78 : 1;
        const fog = floor(clamp((t - 27) / 125) ** 2.4 * 24) / 24;
        return mix(tint(rgb(color), side * texture * contact * shadow).map((c, n) => c * light[n]), haze, fog);
      }
      if (a < b && a < c) { t = a; a += tx; x += ix; face = 0; }
      else if (b < c) { t = b; b += ty; y += iy; face = 1; }
      else { t = c; c += tz; z += iz; face = 2; }
    }
    const u = dx * C - dz * S;
    if (y >= sea) return skyColor(u, dy);
    const X = t * dx, Z = t * dz;
    if (dusk && t < 48 && noise(X / 6, Z / 6) > .1 && rand(floor(X), 17, floor(Z)) < .39) {
      // Lily pads sit flush with the water, with a notch and a tiny blossom.
      const i = X - floor(X) - .5, k = Z - floor(Z) - .5;
      if (abs(i) + abs(k) < .23 && rand(floor(X), 47, floor(Z)) < .25) return [255, 193, 215];
      if (abs(i) + abs(k) < .72 && (i < .14 || k > -.08)) return [73, 167, 128];
    }
    const wave = noise(floor(X * 8) / 5, floor(Z * 8) / 2);
    const pool = noise(X / 5, Z / 6);
    const blue = tint(lake, .96 + floor(wave * 3) * .051 + pool * .16);
    return mix(blue, haze, .72 * clamp((t - 39) / 110));
  }
  const pixels = Buffer.alloc(W * H * 3);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const u = (i + .5 - W / 2) / focal, v = (horizon - j - .5) / focal;
    const color = ray(C * u + S, v, C - u * S);
    for (let n = 0; n < 3; n++) pixels[(j * W + i) * 3 + n] = min(255, Math.round(color[n] / 3) * 3);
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
