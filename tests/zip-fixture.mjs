// TEST-ONLY raw ZIP builder: lets tests write archives that the app's own writer refuses (unsafe names, links,
// lying sizes, Zip64 records), so the importer's safety checks can be exercised. Not Minecraft.
import { crc32, deflateRawSync } from 'node:zlib';
import { writeFile } from 'node:fs/promises';

/**
 * entries: [{ name, data (Buffer|string), method?: 0|8, unixMode?: number, flags?: number, declaredSize?: number,
 *             declaredCompressed?: number, zip64?: boolean }]
 */
export function buildZip(entries) {
  const locals = [], central = [];
  let offset = 0;
  for (const raw of entries) {
    const data = Buffer.isBuffer(raw.data) ? raw.data : Buffer.from(raw.data ?? '', 'utf8');
    const method = raw.method ?? (data.length > 64 ? 8 : 0);
    const body = method === 8 ? deflateRawSync(data) : data;
    const name = Buffer.from(raw.name, 'utf8');
    const crc = crc32(data) >>> 0;
    const size = raw.declaredSize ?? data.length, compressed = raw.declaredCompressed ?? body.length;
    const zip64 = raw.zip64 === true;
    const extra = zip64 ? Buffer.alloc(4 + 24) : Buffer.alloc(0);
    if (zip64) { extra.writeUInt16LE(0x0001, 0); extra.writeUInt16LE(24, 2); extra.writeBigUInt64LE(BigInt(size), 4); extra.writeBigUInt64LE(BigInt(compressed), 12); extra.writeBigUInt64LE(BigInt(offset), 20); }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(zip64 ? 45 : 20, 4); local.writeUInt16LE(0x0800 | (raw.flags ?? 0), 6);
    local.writeUInt16LE(method, 8); local.writeUInt16LE(0, 10); local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(zip64 ? 0xffffffff : compressed, 18); local.writeUInt32LE(zip64 ? 0xffffffff : size, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(zip64 ? 20 : 0, 28);
    const localExtra = zip64 ? Buffer.concat([extra.subarray(0, 2), Buffer.from([16, 0]), extra.subarray(4, 20)]) : Buffer.alloc(0);
    locals.push(local, name, localExtra, body);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(((raw.unixMode !== undefined ? 3 : 0) << 8) | 45, 4); record.writeUInt16LE(zip64 ? 45 : 20, 6);
    record.writeUInt16LE(0x0800 | (raw.flags ?? 0), 8); record.writeUInt16LE(method, 10); record.writeUInt16LE(0, 12); record.writeUInt16LE(0x21, 14);
    record.writeUInt32LE(crc, 16); record.writeUInt32LE(zip64 ? 0xffffffff : compressed, 20); record.writeUInt32LE(zip64 ? 0xffffffff : size, 24);
    record.writeUInt16LE(name.length, 28); record.writeUInt16LE(extra.length, 30);
    record.writeUInt32LE(raw.unixMode !== undefined ? (raw.unixMode << 16) >>> 0 : 0, 38);
    record.writeUInt32LE(zip64 ? 0xffffffff : offset, 42);
    central.push(record, name, extra);
    offset += 30 + name.length + localExtra.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

export async function writeTestZip(file, entries) { await writeFile(file, buildZip(entries)); return file; }

/** A fake server jar: a zip holding Mojang's version.json, as real server jars from 1.14 on do. */
export function versionJar(id, extra = []) {
  return buildZip([{ name: 'version.json', data: JSON.stringify({ id, name: id, world_version: 3955, java_version: 21 }) }, ...extra]);
}

/** Server folder layouts by loader (names relative to the server root). */
export function serverLayout(loader, prefix = '') {
  const p = name => prefix + name;
  const common = [
    { name: p('server.properties'), data: 'motd=Imported world\nserver-port=25570\n' },
    { name: p('eula.txt'), data: 'eula=true\n' },
    { name: p('world/level.dat'), data: Buffer.alloc(200, 7) },
    { name: p('world/region/r.0.0.mca'), data: Buffer.alloc(4096, 1) },
  ];
  if (loader === 'vanilla') return [...common, { name: p('server.jar'), data: versionJar('1.21.1') }];
  if (loader === 'fabric') return [...common,
    { name: p('server.jar'), data: versionJar('1.21.1') },
    { name: p('fabric-server-launch.jar'), data: buildZip([{ name: 'META-INF/MANIFEST.MF', data: 'Manifest-Version: 1.0\r\n' }]) },
    { name: p('fabric-server-launcher.properties'), data: 'serverJar=server.jar\n' },
    { name: p('mods/lithium-0.13.jar'), data: buildZip([{ name: 'fabric.mod.json', data: '{"schemaVersion":1,"id":"lithium","version":"0.13"}' }]) },
    { name: p('mods/fabric-api-0.100.jar'), data: buildZip([{ name: 'fabric.mod.json', data: '{"schemaVersion":1,"id":"fabric-api","version":"0.100"}' }]) },
    { name: p('config/lithium.properties'), data: 'mixin.ai=true\n' }];
  if (loader === 'paper') return [...common,
    { name: p('paper-1.21.1-130.jar'), data: buildZip([{ name: 'META-INF/versions.list', data: 'abc\t1.21.1-R0.1-SNAPSHOT\t1.21.1/paper-1.21.1.jar\n' }]) },
    { name: p('bukkit.yml'), data: 'settings: {}\n' },
    { name: p('config/paper-global.yml'), data: '_version: 29\n' },
    { name: p('plugins/EssentialsX.jar'), data: buildZip([{ name: 'plugin.yml', data: 'name: Essentials\n' }]) }];
  if (loader === 'forge') return [...common,
    { name: p('run.bat'), data: '@echo off\r\njava @user_jvm_args.txt @libraries/net/minecraftforge/forge/1.20.1-47.3.0/win_args.txt %*\r\n' },
    { name: p('user_jvm_args.txt'), data: '# -Xmx4G\n' },
    { name: p('libraries/net/minecraftforge/forge/1.20.1-47.3.0/win_args.txt'), data: '-p libraries/a.jar --add-modules ALL-MODULE-PATH cpw.mods.bootstraplauncher.BootstrapLauncher\n' },
    { name: p('libraries/net/minecraftforge/forge/1.20.1-47.3.0/unix_args.txt'), data: '-p libraries/a.jar --add-modules ALL-MODULE-PATH cpw.mods.bootstraplauncher.BootstrapLauncher\n' },
    { name: p('mods/create-0.5.jar'), data: buildZip([{ name: 'META-INF/mods.toml', data: 'modLoader="javafml"\n' }]) }];
  if (loader === 'neoforge') return [...common,
    { name: p('run.sh'), data: '#!/bin/sh\njava @user_jvm_args.txt @libraries/net/neoforged/neoforge/21.1.77/unix_args.txt "$@"\n' },
    { name: p('libraries/net/neoforged/neoforge/21.1.77/win_args.txt'), data: '-p libraries/a.jar cpw.mods.bootstraplauncher.BootstrapLauncher\n' },
    { name: p('libraries/net/neoforged/neoforge/21.1.77/unix_args.txt'), data: '-p libraries/a.jar cpw.mods.bootstraplauncher.BootstrapLauncher\n' },
    { name: p('mods/sodium-neoforge.jar'), data: buildZip([{ name: 'META-INF/neoforge.mods.toml', data: 'modLoader="javafml"\n' }]) }];
  throw new Error('unknown layout ' + loader);
}
