// Deterministic POSIX USTAR/PAX .tar.gz archive creator with explicit Unix permissions.
// Necessary when cross-packaging Linux releases on Windows, where NTFS has no Unix execute bit
// and Windows bsdtar would otherwise mark SeedHost and helper binaries 0666 instead of 0755.
import { createReadStream, createWriteStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { createGzip } from 'node:zlib';

const BLOCK = 512;
const ZERO_BLOCK = Buffer.alloc(BLOCK);
const EXECUTABLE_NAMES = new Set(['SeedHost', 'seedhost-launch.sh', 'install-launcher.sh', 'chrome-sandbox', 'chrome_crashpad_handler']);

export function posixModeFor(relativePath, isDirectory) {
  if (isDirectory) return 0o755;
  const base = path.posix.basename(relativePath);
  if (EXECUTABLE_NAMES.has(base)) return 0o755;
  if (base.endsWith('.sh') || base.endsWith('.so') || /\.so\.\d+/.test(base)) return 0o755;
  return 0o644;
}

function writeOctal(buffer, offset, length, value) {
  const text = Math.floor(value).toString(8).padStart(length - 1, '0');
  if (text.length > length - 1) throw new Error(`Octal overflow for value ${value} in ${length} bytes`);
  buffer.write(text, offset, length - 1, 'ascii');
  buffer[offset + length - 1] = 0;
}

function buildHeader({ name, prefix = '', mode, size, mtime, typeflag }) {
  const header = Buffer.alloc(BLOCK);
  header.write(name, 0, Math.min(100, Buffer.byteLength(name)), 'utf8');
  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, mtime);
  header.fill(0x20, 148, 156);
  header.write(typeflag, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  if (prefix) header.write(prefix, 345, Math.min(155, Buffer.byteLength(prefix)), 'utf8');
  let checksum = 0;
  for (let i = 0; i < BLOCK; i++) checksum += header[i];
  const checkText = checksum.toString(8).padStart(6, '0');
  header.write(checkText, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function splitUstarName(fullPath) {
  if (Buffer.byteLength(fullPath) <= 100) return { name: fullPath, prefix: '', needsPax: false };
  const slash = fullPath.lastIndexOf('/');
  if (slash > 0) {
    const prefix = fullPath.slice(0, slash);
    const name = fullPath.slice(slash + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) {
      return { name, prefix, needsPax: false };
    }
  }
  const base = path.posix.basename(fullPath).slice(0, 90);
  return { name: base || 'file', prefix: '', needsPax: true };
}

function buildPaxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body) + 1;
  while (String(len).length + Buffer.byteLength(body) !== len) {
    len = String(len).length + Buffer.byteLength(body);
  }
  return Buffer.from(`${len}${body}`, 'utf8');
}

function writeChunk(stream, chunk) {
  if (stream.write(chunk)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onDrain = () => { stream.off('error', onError); resolve(); };
    const onError = (err) => { stream.off('drain', onDrain); reject(err); };
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}

async function writePaxIfNeeded(gzip, fullPath, size, mtime) {
  const split = splitUstarName(fullPath);
  const needsSizePax = size > 0o77777777777;
  if (!split.needsPax && !needsSizePax) return split;
  const records = [];
  if (split.needsPax) records.push(buildPaxRecord('path', fullPath));
  if (needsSizePax) records.push(buildPaxRecord('size', String(size)));
  const payload = Buffer.concat(records);
  const paxName = `PaxHeaders.0/${path.posix.basename(fullPath).slice(0, 80)}`;
  const paxHeader = buildHeader({ name: paxName, mode: 0o644, size: payload.length, mtime, typeflag: 'x' });
  await writeChunk(gzip, paxHeader);
  await writeChunk(gzip, payload);
  const rem = payload.length % BLOCK;
  if (rem !== 0) await writeChunk(gzip, ZERO_BLOCK.subarray(0, BLOCK - rem));
  return { name: split.name, prefix: '', needsPax: true };
}

async function collectEntries(directory, tarPrefix, list) {
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = path.join(directory, entry.name);
    const rel = `${tarPrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      const info = await stat(abs);
      list.push({ abs, rel: `${rel}/`, isDirectory: true, size: 0, mtime: Math.floor(info.mtimeMs / 1000) });
      await collectEntries(abs, rel, list);
    } else if (entry.isFile()) {
      const info = await stat(abs);
      list.push({ abs, rel, isDirectory: false, size: info.size, mtime: Math.floor(info.mtimeMs / 1000) });
    } else {
      throw new Error(`Unsupported entry in Linux release archive: ${rel}`);
    }
  }
}

export async function createPosixTarGz(sourceDir, topFolderName, outputPath) {
  const rootStat = await stat(sourceDir);
  const entries = [{ abs: sourceDir, rel: `${topFolderName}/`, isDirectory: true, size: 0, mtime: Math.floor(rootStat.mtimeMs / 1000) }];
  await collectEntries(sourceDir, topFolderName, entries);

  const gzip = createGzip({ level: 6 });
  const output = createWriteStream(outputPath);
  const done = new Promise((resolve, reject) => {
    output.once('finish', resolve);
    output.once('error', reject);
    gzip.once('error', reject);
  });
  gzip.pipe(output);

  for (const entry of entries) {
    const mode = posixModeFor(entry.rel.replace(/\/$/, ''), entry.isDirectory);
    const split = await writePaxIfNeeded(gzip, entry.rel, entry.size, entry.mtime);
    const header = buildHeader({
      name: split.name,
      prefix: split.prefix,
      mode,
      size: entry.size > 0o77777777777 ? 0 : entry.size,
      mtime: entry.mtime,
      typeflag: entry.isDirectory ? '5' : '0',
    });
    await writeChunk(gzip, header);
    if (!entry.isDirectory && entry.size > 0) {
      let written = 0;
      for await (const chunk of createReadStream(entry.abs)) {
        written += chunk.length;
        await writeChunk(gzip, chunk);
      }
      if (written !== entry.size) throw new Error(`File size changed while archiving ${entry.rel}`);
      const rem = written % BLOCK;
      if (rem !== 0) await writeChunk(gzip, ZERO_BLOCK.subarray(0, BLOCK - rem));
    }
  }

  await writeChunk(gzip, ZERO_BLOCK);
  await writeChunk(gzip, ZERO_BLOCK);
  gzip.end();
  await done;
}
