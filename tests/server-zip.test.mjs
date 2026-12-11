import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { buildZip, writeTestZip, serverLayout, versionJar } from './zip-fixture.mjs';
import { extractZip, findServerRoot, detectServer } from '../dist/src/core/server-zip.js';

async function scratch(t) {
  const dir = await mkdtemp(path.join(process.env.TMPDIR, 'sh-zip-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function unpack(t, entries, options) {
  const dir = await scratch(t);
  const archive = await writeTestZip(path.join(dir, 'server.zip'), entries);
  const out = path.join(dir, 'out'); await mkdir(out);
  const result = await extractZip(archive, out, options);
  return { dir, out, result };
}

test('extracts files and folders, verifying every file, and reports progress', async t => {
  const seen = [];
  const { out, result } = await unpack(t, serverLayout('vanilla'), { onProgress: p => seen.push(p) });
  assert.equal(result.files, 5);
  assert.equal(await readFile(path.join(out, 'server.properties'), 'utf8'), 'motd=Imported world\nserver-port=25570\n');
  assert.deepEqual(await readFile(path.join(out, 'world', 'region', 'r.0.0.mca')), Buffer.alloc(4096, 1));
  assert.ok(seen.length >= 1);
  const last = seen.at(-1);
  assert.equal(last.doneFiles, 5); assert.equal(last.totalFiles, 5); assert.equal(last.doneBytes, last.totalBytes);
});

test('refuses zip-slip names, drive letters and Windows device names before writing anything', async t => {
  for (const name of ['../evil.txt', 'world/../../evil.txt', '/abs.txt', 'C:/Windows/evil.txt', 'a\\..\\evil.txt', 'world/CON', 'world/aux.txt', 'file.txt:stream', 'trailing./x']) {
    const dir = await scratch(t);
    const archive = await writeTestZip(path.join(dir, 'bad.zip'), [{ name: 'server.properties', data: 'x' }, { name, data: 'evil' }]);
    const out = path.join(dir, 'out'); await mkdir(out);
    await assert.rejects(extractZip(archive, out), /isn’t allowed/i, name);
    assert.deepEqual(await readdir(out), [], `nothing may be extracted from ${name}`);
    assert.deepEqual((await readdir(dir)).sort(), ['bad.zip', 'out'], 'nothing written beside the target');
  }
});

test('extracts zips created on Windows with backslash separators while still refusing backslash traversal and UNC paths', async t => {
  const { out, result } = await unpack(t, [
    { name: 'My Server\\', data: '' },
    { name: 'My Server\\server.properties', data: 'motd=WinZip\n' },
    { name: 'My Server\\world\\region\\r.0.0.mca', data: Buffer.from([1, 2, 3]) },
  ]);
  assert.equal(result.files, 2);
  assert.equal(await readFile(path.join(out, 'My Server', 'server.properties'), 'utf8'), 'motd=WinZip\n');
  for (const bad of ['\\abs.txt', '\\\\host\\share\\x', 'a\\\\b', 'C:\\Windows\\evil.txt', 'a\\..\\evil.txt']) {
    const dir = await scratch(t);
    const archive = await writeTestZip(path.join(dir, 'bad.zip'), [{ name: bad, data: 'evil' }]);
    const target = path.join(dir, 'out'); await mkdir(target);
    await assert.rejects(extractZip(archive, target), /isn’t allowed/i, bad);
  }
});

test('refuses links and duplicate names', async t => {
  const dir = await scratch(t);
  const link = await writeTestZip(path.join(dir, 'link.zip'), [{ name: 'server.properties', data: 'x' }, { name: 'world', data: '/etc', unixMode: 0o120777 }]);
  await mkdir(path.join(dir, 'a'));
  await assert.rejects(extractZip(link, path.join(dir, 'a')), /link/i);
  const dupe = await writeTestZip(path.join(dir, 'dupe.zip'), [{ name: 'Mods/a.jar', data: 'x' }, { name: 'mods/A.jar', data: 'y' }]);
  await mkdir(path.join(dir, 'b'));
  await assert.rejects(extractZip(dupe, path.join(dir, 'b')), /twice|duplicate/i);
  assert.deepEqual(await readdir(path.join(dir, 'b')), []);
});

test('refuses encrypted entries and compression it cannot read, in plain words', async t => {
  const dir = await scratch(t);
  const enc = await writeTestZip(path.join(dir, 'enc.zip'), [{ name: 'a.txt', data: 'x', flags: 1 }]);
  await mkdir(path.join(dir, 'a'));
  await assert.rejects(extractZip(enc, path.join(dir, 'a')), /password/i);
  const d64 = await writeTestZip(path.join(dir, 'd64.zip'), [{ name: 'a.txt', data: 'x', method: 9 }]);
  await mkdir(path.join(dir, 'b'));
  await assert.rejects(extractZip(d64, path.join(dir, 'b')), /compression/i);
});

test('size, file-count and compression-ratio limits stop oversized and bomb archives', async t => {
  const zeros = Buffer.alloc(8 * 1024 * 1024); // deflates ~1000:1
  await assert.rejects(unpack(t, [{ name: 'bomb.bin', data: zeros, method: 8 }]), /compress|bomb|unusually/i);
  await assert.rejects(unpack(t, [{ name: 'a.bin', data: Buffer.alloc(3000, 5), method: 0 }, { name: 'b.bin', data: Buffer.alloc(3000, 5), method: 0 }], { limits: { maxTotalBytes: 5000 } }), /too big|larger/i);
  await assert.rejects(unpack(t, [{ name: 'a', data: '1' }, { name: 'b', data: '2' }, { name: 'c', data: '3' }], { limits: { maxEntries: 2 } }), /too many files/i);
});

test('an entry that inflates past its declared size is stopped and nothing is left behind', async t => {
  const data = Buffer.alloc(200_000, 3);
  const dir = await scratch(t);
  const archive = await writeTestZip(path.join(dir, 'liar.zip'), [{ name: 'liar.bin', data, method: 8, declaredSize: 1000 }]);
  const out = path.join(dir, 'out'); await mkdir(out);
  await assert.rejects(extractZip(archive, out, { limits: { maxRatio: 100000 } }), /damaged|size/i);
  assert.deepEqual(await readdir(out), [], 'a partial file is removed');
});

test('a damaged file (checksum mismatch) is refused', async t => {
  const zip = buildZip([{ name: 'server.properties', data: 'motd=hello world, a long enough line to deflate properly '.repeat(4), method: 0 }]);
  zip[60] ^= 0xff; // flip a byte inside the stored data (header 30 + name 17 = 47)
  const dir = await scratch(t);
  const archive = path.join(dir, 'crc.zip'); await writeFile(archive, zip);
  const out = path.join(dir, 'out'); await mkdir(out);
  await assert.rejects(extractZip(archive, out), /damaged/i);
});

test('reads Zip64 records (used by big server zips)', async t => {
  const { out } = await unpack(t, [{ name: 'server.properties', data: 'motd=z64\n', zip64: true }]);
  assert.equal(await readFile(path.join(out, 'server.properties'), 'utf8'), 'motd=z64\n');
});

test('not a zip at all gets a plain message', async t => {
  const dir = await scratch(t);
  await writeFile(path.join(dir, 'x.zip'), 'hello, I am a text file and not a zip archive at all');
  await mkdir(path.join(dir, 'out'));
  await assert.rejects(extractZip(path.join(dir, 'x.zip'), path.join(dir, 'out')), /isn’t a zip|not a zip|damaged/i);
});

async function detectFrom(t, entries) {
  const { out } = await unpack(t, entries);
  const root = await findServerRoot(out);
  return { out, root, detected: await detectServer(root) };
}

test('finds the server inside one wrapping top folder (and ignores macOS clutter)', async t => {
  const entries = [...serverLayout('vanilla', 'My Server/'), { name: '__MACOSX/My Server/._server.jar', data: 'x' }, { name: '.DS_Store', data: 'x' }];
  const { out, root } = await detectFrom(t, entries);
  assert.equal(root, path.join(out, 'My Server'));
  const twice = await detectFrom(t, serverLayout('vanilla', 'outer/inner/'));
  assert.equal(twice.root, path.join(twice.out, 'outer', 'inner'));
});

test('detects Vanilla from the server jar version', async t => {
  const { detected } = await detectFrom(t, serverLayout('vanilla'));
  assert.deepEqual({ loader: detected.loader, gameVersion: detected.gameVersion, args: detected.args }, { loader: 'vanilla', gameVersion: '1.21.1', args: ['-jar', 'server.jar', 'nogui'] });
  const named = await detectFrom(t, [{ name: 'server.properties', data: '' }, { name: 'minecraft_server.1.20.4.jar', data: buildZip([{ name: 'a', data: 'b' }]) }]);
  assert.equal(named.detected.gameVersion, '1.20.4'); assert.deepEqual(named.detected.args, ['-jar', 'minecraft_server.1.20.4.jar', 'nogui']);
});

test('detects Fabric with its mods and launcher', async t => {
  const { detected } = await detectFrom(t, serverLayout('fabric'));
  assert.equal(detected.loader, 'fabric'); assert.equal(detected.gameVersion, '1.21.1');
  assert.deepEqual(detected.args, ['-jar', 'fabric-server-launch.jar', 'nogui']);
  assert.equal(detected.mods, 2);
  const single = await detectFrom(t, [{ name: 'server.properties', data: '' }, { name: 'fabric-server-mc.1.21.4-loader.0.16.10-launcher.1.0.1.jar', data: buildZip([{ name: 'a', data: 'b' }]) }]);
  assert.equal(single.detected.loader, 'fabric'); assert.equal(single.detected.gameVersion, '1.21.4');
  assert.deepEqual(single.detected.args, ['-jar', 'fabric-server-mc.1.21.4-loader.0.16.10-launcher.1.0.1.jar', 'nogui']);
});

test('detects Quilt', async t => {
  const { detected } = await detectFrom(t, [{ name: 'server.properties', data: '' }, { name: 'quilt-server-launch.jar', data: buildZip([{ name: 'a', data: 'b' }]) }, { name: 'server.jar', data: versionJar('1.20.1') }]);
  assert.equal(detected.loader, 'quilt'); assert.equal(detected.gameVersion, '1.20.1'); assert.deepEqual(detected.args, ['-jar', 'quilt-server-launch.jar', 'nogui']);
});

test('detects Paper and Purpur', async t => {
  const paper = await detectFrom(t, serverLayout('paper'));
  assert.equal(paper.detected.loader, 'paper'); assert.equal(paper.detected.gameVersion, '1.21.1');
  assert.deepEqual(paper.detected.args, ['-jar', 'paper-1.21.1-130.jar', 'nogui']); assert.equal(paper.detected.mods, 1);
  const purpur = await detectFrom(t, [{ name: 'server.properties', data: '' }, { name: 'purpur.yml', data: '' }, { name: 'purpur-1.20.4-2176.jar', data: buildZip([{ name: 'a', data: 'b' }]) }]);
  assert.equal(purpur.detected.loader, 'purpur'); assert.equal(purpur.detected.gameVersion, '1.20.4');
});

test('detects Forge and NeoForge and launches through their argument files', async t => {
  const args = process.platform === 'win32' ? 'win_args.txt' : 'unix_args.txt';
  const forge = await detectFrom(t, serverLayout('forge'));
  assert.equal(forge.detected.loader, 'forge'); assert.equal(forge.detected.gameVersion, '1.20.1');
  assert.deepEqual(forge.detected.args, [`@libraries/net/minecraftforge/forge/1.20.1-47.3.0/${args}`, 'nogui']);
  const neo = await detectFrom(t, serverLayout('neoforge'));
  assert.equal(neo.detected.loader, 'neoforge'); assert.equal(neo.detected.gameVersion, '1.21.1');
  assert.deepEqual(neo.detected.args, [`@libraries/net/neoforged/neoforge/21.1.77/${args}`, 'nogui']);
  const legacy = await detectFrom(t, [{ name: 'server.properties', data: '' }, { name: 'forge-1.12.2-14.23.5.2859.jar', data: buildZip([{ name: 'a', data: 'b' }]) }, { name: 'minecraft_server.1.12.2.jar', data: buildZip([{ name: 'a', data: 'b' }]) }]);
  assert.equal(legacy.detected.loader, 'forge'); assert.equal(legacy.detected.gameVersion, '1.12.2');
  assert.deepEqual(legacy.detected.args, ['-jar', 'forge-1.12.2-14.23.5.2859.jar', 'nogui']);
});

test('a zip that is not a whole server says what is missing', async t => {
  const world = await unpack(t, [{ name: 'MyWorld/level.dat', data: 'x' }, { name: 'MyWorld/region/r.0.0.mca', data: 'x' }]);
  await assert.rejects(async () => detectServer(await findServerRoot(world.out)), /world save.*not a whole server|only a world/i);
  const mods = await unpack(t, [{ name: 'mods/a.jar', data: buildZip([{ name: 'fabric.mod.json', data: '{}' }]) }, { name: 'mods/b.jar', data: buildZip([{ name: 'fabric.mod.json', data: '{}' }]) }]);
  await assert.rejects(async () => detectServer(await findServerRoot(mods.out)), /only mods|mods only/i);
  const random = await unpack(t, [{ name: 'notes.txt', data: 'x' }, { name: 'photo.png', data: 'x' }]);
  await assert.rejects(async () => detectServer(await findServerRoot(random.out)), /doesn’t look like a Minecraft server/i);
  const noJar = await unpack(t, [{ name: 'server.properties', data: '' }, { name: 'world/level.dat', data: 'x' }]);
  await assert.rejects(async () => detectServer(await findServerRoot(noJar.out)), /server program|server \.jar/i);
});
