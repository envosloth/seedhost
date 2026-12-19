import { inflateSync, crc32 } from 'node:zlib';

/** Profile looks are stored by name only; each name has a dark- and light-theme paint in the app's CSS. */
export const PROFILE_COLORS = Object.freeze(['sprout', 'moss', 'teal', 'ocean', 'violet', 'berry', 'ember', 'gold', 'slate'] as const);
export type ProfileColor = typeof PROFILE_COLORS[number];
export const MAX_PROFILE_BIO = 80;
export const MAX_PROFILE_PHOTO_BYTES = 128 * 1024;
export const MAX_PROFILE_PHOTO_SIDE = 256;
export const MIN_PROFILE_PHOTO_SIDE = 16;
/** Usernames one profile read may name (a friends list page, a group's members, an inbox). */
export const MAX_PROFILE_BATCH = 100;
/** Protocol 2 = protocol 1 (every 0.8.x operation unchanged) plus the profile operations. */
export const ACCOUNT_CAPABILITIES = Object.freeze({ protocol: 2, features: Object.freeze(['profiles', 'presence']) });

export interface PublicProfile { username: string; color: ProfileColor | null; bio: string; photo: string | null }

export function profileColor(value: unknown): ProfileColor | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !(PROFILE_COLORS as readonly string[]).includes(value)) throw new Error('Choose a profile colour from the list');
  return value as ProfileColor;
}

/** One short line of plain text: no line breaks, control or invisible formatting characters (bidi overrides could
 *  disguise a name), except the zero-width joiner that emoji sequences need. */
export function profileBio(value: unknown): string {
  if (typeof value !== 'string' || /[\p{Cc}\u2028\u2029]|(?!\u200d)\p{Cf}/u.test(value)) throw new Error('Your bio must be plain text on one line');
  const bio = value.trim();
  if ([...bio].length > MAX_PROFILE_BIO) throw new Error(`Your bio can be up to ${MAX_PROFILE_BIO} characters`);
  return bio;
}

const INVALID = 'The photo must be a valid PNG or WebP image';
const fail = (message = INVALID): never => { throw new Error(message); };

/**
 * Checks a profile photo from its bytes alone (never a declared type or name): a complete, non-animated PNG or WebP
 * with no metadata chunks, square, 16–256 px a side and at most 128 KB. A PNG is fully decompressed (bounded) so a
 * damaged or padded file is refused rather than stored.
 */
export function validateProfilePhoto(bytes: Buffer): { type: 'png' | 'webp'; width: number; height: number } {
  if (!Buffer.isBuffer(bytes) || bytes.length < 16) fail();
  if (bytes.length > MAX_PROFILE_PHOTO_BYTES) fail('The photo must be 128 KB or smaller');
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    const chunks = pngChunks(bytes);
    const size = pngSize(chunks);
    checkDimensions(size);
    pngPixels(chunks, size.width, size.height);
    return { type: 'png', ...size };
  }
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    const size = webpSize(bytes);
    checkDimensions(size);
    return { type: 'webp', ...size };
  }
  return fail();
}

function checkDimensions(found: { width: number; height: number }) {
  if (found.width > MAX_PROFILE_PHOTO_SIDE || found.height > MAX_PROFILE_PHOTO_SIDE) fail('The photo must be at most 256 × 256 pixels');
  if (found.width !== found.height) fail('The photo must be square');
  if (found.width < MIN_PROFILE_PHOTO_SIDE) fail('The photo must be at least 16 × 16 pixels');
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_CHUNKS = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', 'sRGB', 'gAMA', 'cHRM', 'pHYs', 'sBIT', 'bKGD', 'iCCP']);
const PNG_CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const PNG_DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

function pngChunks(bytes: Buffer) {
  const chunks: { type: string; data: Buffer }[] = [];
  let at = 8;
  while (at < bytes.length) {
    if (at + 12 > bytes.length) fail();
    const length = bytes.readUInt32BE(at), end = at + 12 + length;
    if (length > bytes.length || end > bytes.length) fail();
    const type = bytes.toString('latin1', at + 4, at + 8);
    if (!PNG_CHUNKS.has(type)) fail();
    if ((crc32(bytes.subarray(at + 4, at + 8 + length)) >>> 0) !== bytes.readUInt32BE(at + 8 + length)) fail();
    chunks.push({ type, data: bytes.subarray(at + 8, at + 8 + length) });
    at = end;
    if (type === 'IEND') break;
  }
  // IHDR first, IEND last and exactly at the end of the file: nothing may be appended or hidden after it.
  if (at !== bytes.length || chunks[0]?.type !== 'IHDR' || chunks.at(-1)?.type !== 'IEND' || chunks.filter(c => c.type === 'IHDR' || c.type === 'IEND').length !== 2) fail();
  return chunks;
}
function pngSize(chunks: { type: string; data: Buffer }[]) {
  const ihdr = chunks[0]!.data;
  if (ihdr.length !== 13) fail();
  return { width: ihdr.readUInt32BE(0), height: ihdr.readUInt32BE(4) };
}
function pngPixels(chunks: { type: string; data: Buffer }[], width: number, height: number) {
  const ihdr = chunks[0]!.data;
  const depth = ihdr[8]!, colour = ihdr[9]!;
  if (!PNG_DEPTHS[colour]?.includes(depth) || ihdr[10] !== 0 || ihdr[11] !== 0 || ihdr[12] !== 0) fail();
  if (colour === 3 && !chunks.some(c => c.type === 'PLTE')) fail();
  const idat = Buffer.concat(chunks.filter(c => c.type === 'IDAT').map(c => c.data));
  const row = 1 + Math.ceil(width * PNG_CHANNELS[colour]! * depth / 8), expected = row * height;
  let raw: Buffer;
  try { raw = inflateSync(idat, { maxOutputLength: expected + 1 }); } catch { return fail(); }
  if (raw.length !== expected) fail();
  for (let y = 0; y < height; y++) if (raw[y * row]! > 4) fail();
}

function webpSize(bytes: Buffer) {
  if (bytes.readUInt32LE(4) + 8 !== bytes.length || bytes.length % 2) fail();
  const chunks: { type: string; data: Buffer }[] = [];
  for (let at = 12; at < bytes.length;) {
    if (at + 8 > bytes.length) fail();
    const length = bytes.readUInt32LE(at + 4), end = at + 8 + length + (length % 2);
    if (end > bytes.length) fail();
    chunks.push({ type: bytes.toString('latin1', at, at + 4), data: bytes.subarray(at + 8, at + 8 + length) });
    at = end;
  }
  const types = chunks.map(c => c.type).join(',');
  if (types === 'VP8 ' || types === 'VP8L') return imageSize(chunks[0]!);
  // Extended format: optional colour profile and alpha, then exactly one still image. No animation, EXIF or XMP.
  if (!/^VP8X(,ICCP)?(,ALPH,VP8 |,VP8 |,VP8L)$/.test(types)) fail();
  const x = chunks[0]!.data;
  if (x.length !== 10 || (x[0]! & ~0x30) !== 0 || ((x[0]! & 0x20) !== 0) !== types.includes('ICCP')) fail();
  const canvas = { width: 1 + x.readUIntLE(4, 3), height: 1 + x.readUIntLE(7, 3) };
  const image = imageSize(chunks.at(-1)!);
  if (image.width !== canvas.width || image.height !== canvas.height) fail();
  return canvas;
}
function imageSize({ type, data }: { type: string; data: Buffer }) {
  if (type === 'VP8L') {
    if (data.length < 5 || data[0] !== 0x2f) fail();
    const bits = data.readUInt32LE(1);
    if (bits >>> 29 !== 0) fail();
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (type === 'VP8 ') {
    if (data.length < 10) fail();
    const tag = data[0]! | (data[1]! << 8) | (data[2]! << 16);
    // A key frame, shown, whose first partition fits in the chunk, with the VP8 start code.
    if ((tag & 1) !== 0 || ((tag >> 4) & 1) !== 1 || (tag >>> 5) > data.length - 10 || data[3] !== 0x9d || data[4] !== 0x01 || data[5] !== 0x2a) fail();
    return { width: data.readUInt16LE(6) & 0x3fff, height: data.readUInt16LE(8) & 0x3fff };
  }
  return fail();
}
