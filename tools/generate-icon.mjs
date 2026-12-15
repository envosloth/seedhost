// Original Seed Hosting pixel art. The desktop and launcher use the same PNG.
// Writes icon.png, icon-256.png, icon.ico (Windows, 16–256 px) and sprout.png (growth strip).
// Run: node tools/generate-icon.mjs
import { deflateSync } from 'node:zlib';
import { writeFile } from 'node:fs/promises';
const crc=b=>{let c=0xffffffff;for(const v of b){c^=v;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;};
const chunk=(name,data)=>{const type=Buffer.from(name);const size=Buffer.alloc(4);size.writeUInt32BE(data.length);const sum=Buffer.alloc(4);sum.writeUInt32BE(crc(Buffer.concat([type,data])));return Buffer.concat([size,type,data,sum]);};

const palette = {
  '.': 0, '#': 0x0b2932ff, s: 0x117962ff, t: 0x17ab78ff,
  m: 0x37da89ff, l: 0x8df68aff, y: 0xe0ffa3ff, w: 0xf6ffdaff,
  a: 0x4a8385ff, b: 0x31626fff, c: 0x23485eff, d: 0x19354aff,
  g: 0xffcd70ff, h: 0xbe7341ff,
};

// A clean rounded dirt block: bright grass cap, a calm left-lit face, a shaded
// right face and a dark 1px contour so it stays legible on the taskbar.
function baseGrid() {
  const grid = Array.from({ length: 32 }, () => Array(32).fill('.'));
  const put = (y, x0, colors) => {
    [...colors].forEach((ink, i) => {
      if (ink !== '.') grid[y][x0 + i] = ink;
    });
  };
  // The two green roots at the top edge stay fixed so the stem always meets the grass.
  grid[16][15] = 'm'; grid[16][16] = 't';
  put(17, 5, 'yyyyylllllllllllllmmmmmm');
  put(18, 4, 'yyyllllllllllllmmmmmmtttt');
  put(19, 4, 'llllllmmmmmmmmmtttttttsss');
  const dirt = (x, y) => {
    if (x <= 15) {
      let col = 'a';
      if (y === 21 || y >= 26 || y === 28) col = 'b';
      if ((y === 23 && (x === 7 || x === 8)) || (y === 25 && (x === 11 || x === 12)) || (y === 24 && (x === 5 || x === 6))) col = 'b';
      return col;
    }
    let col = 'c';
    if (y === 21 || y >= 26 || x >= 27 || y === 28) col = 'd';
    if ((y === 23 && (x === 20 || x === 21)) || (y === 25 && (x === 18 || x === 19)) || (y === 24 && (x === 24 || x === 25)) || (y === 22 && (x === 24 || x === 25))) col = 'd';
    return col;
  };
  for (let x = 4; x < 28; x++) grid[20][x] = dirt(x, 20);
  for (const x of [5, 6, 10, 11, 15, 16, 20, 21, 25, 26]) grid[20][x] = 't';
  grid[21][10] = 's'; grid[21][20] = 's';
  for (let y = 21; y < 28; y++) for (let x = 4; x < 28; x++) grid[y][x] = dirt(x, y);
  for (let x = 5; x < 27; x++) grid[28][x] = dirt(x, 28);
  return grid;
}

// Leaves are painted in two clean strokes: a smaller left leaf and a taller right leaf.
const LEFT_LEAF = [
  [4, 8, 'ylll'], [5, 6, 'yyyllllm'], [6, 5, 'yllllllmm'], [7, 4, 'yllllllmmm'],
  [8, 4, 'llllllmmmmt'], [9, 5, 'lllllmmmmt'], [10, 7, 'llllmmmt'], [11, 10, 'llmmt'],
];
const RIGHT_LEAF = [
  [2, 21, 'yyllmm'], [3, 19, 'ylllllmm'], [4, 17, 'yyyllllmmm'], [5, 16, 'yllllllmmm'],
  [6, 16, 'yllllmmmmt'], [7, 15, 'ylllmmmmmt'], [8, 15, 'yllmmmmmt'], [9, 14, 'ylmmmmmtt'],
  [10, 14, 'lmmmmmtt'], [11, 14, 'mmmmtt'],
];

function paint(grid, y, x0, colors, clip) {
  [...colors].forEach((ink, i) => {
    if (ink === '.') return;
    const x = x0 + i;
    if (x < 0 || x > 31 || y < 0 || y > 31) return;
    if (clip && !clip(x, y)) return;
    grid[y][x] = ink;
  });
}

function stem(grid, top = 10) {
  for (let y = top; y < 16; y++) {
    grid[y][15] = y <= 12 ? 'l' : 'm';
    grid[y][16] = y <= 12 ? 'm' : 't';
  }
}

function seed(grid, x0, y0) {
  ['.gg.', 'gwwg', 'gyyg', '.hh.'].forEach((row, dy) => paint(grid, y0 + dy, x0, row));
}

function silhouette(grid) {
  const ink = grid.map(row => row.slice());
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    if (grid[y][x] !== '.') continue;
    if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => (grid[y + dy]?.[x + dx] ?? '.') !== '.')) ink[y][x] = '#';
  }
  return ink;
}

function sprout(frame = 11) {
  const grid = baseGrid();
  if (frame === 1) seed(grid, 14, 11);
  else if (frame === 2) seed(grid, 14, 9);
  else if (frame === 3) seed(grid, 14, 7);
  else if (frame === 4) {
    seed(grid, 14, 5);
    for (const [x, y, ink] of [[15, 9, 'm'], [16, 9, 't'], [15, 10, 'l'], [16, 10, 'm']]) grid[y][x] = ink;
  } else if (frame === 5) {
    stem(grid, 10);
    for (const [x, y, ink] of [[14, 9, 'm'], [15, 9, 'l'], [16, 9, 'm'], [15, 10, 'l'], [16, 10, 'm'], [17, 10, 't']]) grid[y][x] = ink;
  } else if (frame === 6) {
    stem(grid, 8);
    for (const [y, x0, row] of [[7, 12, 'mll'], [8, 11, 'lmml'], [9, 10, 'lmmmt'], [10, 10, 'mmmt'], [11, 11, 'mtt']]) paint(grid, y, x0, row);
    for (const [y, x0, row] of [[7, 17, 'ml'], [8, 16, 'tlm'], [9, 17, 'mmt'], [10, 17, 'tt']]) paint(grid, y, x0, row);
  } else if (frame === 7) {
    stem(grid, 8);
    paint(grid, 5, 9, 'yl'); paint(grid, 6, 8, 'ylllm'); paint(grid, 7, 7, 'yllmmm'); paint(grid, 8, 6, 'lmmmmt');
    paint(grid, 9, 7, 'lmmmt'); paint(grid, 10, 8, 'mmmt'); paint(grid, 11, 11, 'mt');
    for (const [y, x0, row] of [[4, 17, 'yl'], [5, 16, 'ylmm'], [6, 16, 'lmmmt'], [7, 16, 'mmmmt'], [8, 16, 'mmmtt'], [9, 17, 'mmtt']]) paint(grid, y, x0, row);
  } else if (frame === 8) {
    stem(grid, 10);
    for (const [y, x0, row] of LEFT_LEAF) paint(grid, y, x0, row);
    for (const [y, x0, row] of RIGHT_LEAF) if (y >= 6) paint(grid, y, x0, row, x => x <= 22);
  } else if (frame === 9) {
    stem(grid, 10);
    for (const [y, x0, row] of LEFT_LEAF) paint(grid, y, x0, row);
    for (const [y, x0, row] of RIGHT_LEAF) if (y >= 4) paint(grid, y, x0, row, x => x <= 24);
  } else if (frame === 10) {
    stem(grid, 10);
    for (const [y, x0, row] of LEFT_LEAF) paint(grid, y, x0, row);
    for (const [y, x0, row] of RIGHT_LEAF) paint(grid, y, x0, row, x => x <= 25);
  } else if (frame === 11) {
    stem(grid, 10);
    for (const [y, x0, row] of LEFT_LEAF) paint(grid, y, x0, row);
    for (const [y, x0, row] of RIGHT_LEAF) paint(grid, y, x0, row);
  }
  return silhouette(grid);
}

// The tray has its own hinted 16px silhouette instead of shrinking fine details.
const tray = [
  '........##yll#..',
  '....####yyyllm#.',
  '..##yllyylllmm#.',
  '.#yllllylllllm#.',
  '.#llllmlmllmmm#.',
  '..#lllllmmmmt#..',
  '...##mmmtmt##...',
  '...####mt####...',
  '..#yyylllmmmm#..',
  '.#yylllllmmmmm#.',
  '.#attaattccttd#.',
  '.#aabbaaccddcd#.',
  '.#bbbbbbcdcccd#.',
  '..#bbbbbddddd#..',
  '...##########...',
  '................',
];
const mark = sprout();

function png(width, height, inkAt) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    raw.writeUInt32BE(palette[inkAt(x, y)], y * (width * 4 + 1) + 1 + x * 4);
  }
  const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
function render(size){
  const sprite=size===16?tray:mark;
  const source=i=>Math.floor((i+.5)*sprite.length/size);
  return png(size, size, (x, y) => sprite[source(y)][source(x)]);
}
// Windows .ico: a directory of PNG-encoded images (supported since Vista), one per size the shell asks for.
function ico(images){
  const head=Buffer.alloc(6);head.writeUInt16LE(0,0);head.writeUInt16LE(1,2);head.writeUInt16LE(images.length,4);
  let offset=6+16*images.length;
  const entries=images.map(([size,png])=>{const e=Buffer.alloc(16);e[0]=size%256;e[1]=size%256;e.writeUInt16LE(1,4);e.writeUInt16LE(32,6);e.writeUInt32LE(png.length,8);e.writeUInt32LE(offset,12);offset+=png.length;return e;});
  return Buffer.concat([head,...entries,...images.map(([,png])=>png)]);
}
const frames = Array.from({ length: 12 }, (_, n) => sprout(n));
const strip = png(frames.length * 32, 32, (x, y) => frames[Math.floor(x / 32)][y][x % 32]);
await writeFile(new URL('../apps/desktop/sprout.png', import.meta.url), strip);
const large=render(256);
for(const file of ['../apps/desktop/icon.png','../apps/desktop/icon-256.png'])await writeFile(new URL(file,import.meta.url),large);
await writeFile(new URL('../apps/desktop/icon.ico', import.meta.url),ico([16,24,32,48,64].map(size=>[size,render(size)]).concat([[256,large]])));
console.log('Generated Seed Hosting PNG app/tray/launcher icons and a 16–256 px Windows icon.');
