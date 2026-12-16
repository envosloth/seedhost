// Original Seed Hosting pixel art: heart-shaped soil block with two leaves, refined.
// Writes icon.png, icon-256.png, icon.ico (Windows, 16–256 px) and sprout.png (growth strip).
// Run: node tools/generate-icon.mjs
import { deflateSync } from 'node:zlib';
import { writeFile } from 'node:fs/promises';
const crc=b=>{let c=0xffffffff;for(const v of b){c^=v;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;};
const chunk=(name,data)=>{const type=Buffer.from(name);const size=Buffer.alloc(4);size.writeUInt32BE(data.length);const sum=Buffer.alloc(4);sum.writeUInt32BE(crc(Buffer.concat([type,data])));return Buffer.concat([size,type,data,sum]);};
const palette = {
  '.': 0, '#': 0x0b2932ff, j: 0x115448ff, s: 0x117962ff, t: 0x17ab78ff,
  m: 0x37da89ff, l: 0x8df68aff, y: 0xe0ffa3ff, w: 0xf6ffdaff,
  a: 0x4a8385ff, b: 0x31626fff, c: 0x23485eff, d: 0x19354aff, f: 0x65e9b5ff,
  g: 0xffcd70ff, h: 0xbe7341ff,
};
function sprout(frame = 11) {
  const grid = Array.from({ length: 32 }, () => Array(32).fill('.'));
  function stamp(x, y, rows) {
    rows.forEach((row, dy) => [...row].forEach((ink, dx) => {
      if (ink !== '.') grid[y + dy][x + dx] = ink;
    }));
  }
  for (let x = 3; x < 29; x++) {
    const left = x < 16;
    const column = left ? x - 3 : 28 - x;
    const step = Math.floor(column / 2);
    const lip = 14 + step;
    const fringe = [3, 3, 2, 2, 4, 4, 3, 3, 2, 2, 3, 3, 3][column];
    for (let y = 14 - step; y < lip; y++) grid[y][x] = y === 14 - step ? 'l' : 'm';
    for (let i = 0; i < 11; i++) {
      let ink = left ? 'a' : 'c';
      if (i >= 8) ink = left ? 'b' : 'd';
      if (i === fringe) ink = left ? 'c' : 'd';
      if (i < fringe) ink = left ? 't' : 's';
      if (i === 0) ink = left ? 'y' : 'l';
      // clean paired dirt flecks on the face, only inside dirt rows
      if (i > fringe && i < 8) {
        if (left && ((i === 4 && (column === 8 || column === 9)) || (i === 6 && (column === 4 || column === 5)))) ink = 'b';
        if (!left && ((i === 5 && (column === 3 || column === 4)) || (i === 6 && (column === 8 || column === 9)))) ink = 'd';
      }
      grid[lip + i][x] = ink;
    }
  }
  // keep the layered grass mantle under the leaves
  stamp(7, 14, ['ll...ttsssssss..ll', '...ttsssssssstt...', '......tttttt......']);
  const crown = [
    '..................yyyyyyy',
    '...............yyylllllll',
    '..............ylllllllllm',
    '.............ylllllllmmmt',
    'yyyyyy......yllllllmmmmmt',
    'yllllllll...llllllmmmmmmt',
    'mlllllllll..lllllmmmmmtt',
    'mmllllllll..mllmmmmmttt',
    '.tmmllllllm.mmmmmtttt',
    '.ttmmmllllmsltttttt',
    '...ttmmmlymyljjjjjj',
    '....jjtttttyl',
    '......jjjjjyl',
    '..........jyl',
    '..........jms',
  ];
  // verify dot masks and lengths remain identical to the old crown
  const oldCrown = [
    '..................yyyyyyy',
    '...............yyylllllly',
    '..............ylllllllllm',
    '.............ylllllllmmmt',
    'yyyyyy......ylllllymmmmmt',
    'yllllllyy...lllllymmmmmmt',
    'mlllllllly..lllyymmmmmtt',
    'mmllylllll..mlymmmmmttt',
    '.tmmllylllm.mymmmtttt',
    '.ttmmmlyllmsytttttt',
    '...ttmmmlymyljjjjjj',
    '....jjtttttyl',
    '......jjjjjyl',
    '..........jyl',
    '..........jms',
  ];
  for (let r = 0; r < crown.length; r++) {
    if (crown[r].length !== oldCrown[r].length || [...crown[r]].some((c, i) => (c === '.') !== (oldCrown[r][i] === '.'))) throw new Error('crown shape changed at row ' + r);
  }
  if (frame >= 2) stamp(14, 12, ['jyl', 'jyl', 'jyl', 'jms']);
  if (frame >= 1 && frame <= 4) {
    const top = [0, 12, 10, 8, 7][frame];
    if (frame >= 3) stamp(14, 10, ['jyl', 'jyl']);
    stamp(13, top, frame === 1 ? ['.#gg#', '#gwygh', '.#hh#'] :
      ['..#gg#', '.#gwgh#', '#gwygh#', '#gghh#', '.#h#']);
  }
  if (frame === 5) stamp(13, 7, ['.yy.l', '.yllm', '.mlmt', '.tyl', '.jyl']);
  if (frame === 6) stamp(10, 6, ['.yyy', '.ylll..y', '.mlylm.l', '..mlymlt', '...tlyl', '....jyl']);
  if (frame === 7) stamp(7, 5, ['yyyy', 'ylllly', 'mlylllm', '.mlylllm..yy', '..tmlylm.ylm', '...ttmllymt', '.....jtyl', '......jyl']);
  if (frame >= 8 && frame < 11) {
    stamp(4, 1, crown.map(row => row.slice(0, 11)));
    stamp(15, 10, ['sy', 'yl']);
    if (frame === 8) stamp(16, 6, ['...yy', '..ylm', '.ylmt', 'ylmt', 'ymt']);
    if (frame === 9) stamp(16, 4, ['....yyyy', '...ylllm', '..yllymm', '.ylymmmt', 'mlymmtt', 'mymttt', 'ytttt', '.jjj']);
    if (frame === 10) stamp(16, 2, ['.....yyyyyy', '....ylllllm', '...yllllmmm', '..ylllymmmt', '.ylllymmmmt', '.llyymmmtt', 'mlymmmmtt', 'mymmmttt', 'ytttttt', '.jjjjj']);
  }
  if (frame === 11) stamp(4, 1, crown);
  return grid.map((row, y) => row.map((ink, x) => {
    if (ink !== '.') return ink;
    return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) =>
      (grid[y + dy]?.[x + dx] ?? '.') !== '.') ? '#' : '.';
  }));
}
const tray = [
  '..........######', '........##yyyyy#', '######.#ylllllm#', '#yllly##llmmmt#.',
  '#mllml#lmmttt#..', '.#tmmlytttt###..', '..##ttyl###mm##.', '.#lmmjyljmmmml#.',
  '.#tyymmmmmmlss#.', '.#tttyymmlsssj#.', '.#aatttyssjccc#.', '.#baacttjccccc#.',
  '..##bbaaaccd##..', '....##bbcd##....', '......####......', '................',
];
const mark = sprout();
function png(width, height, inkAt) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.writeUInt32BE(palette[inkAt(x, y)], y * (width * 4 + 1) + 1 + x * 4);
  const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
function render(size){const sprite=size===16?tray:mark;const source=i=>Math.floor((i+.5)*sprite.length/size);return png(size,size,(x,y)=>sprite[source(y)][source(x)]);}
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
