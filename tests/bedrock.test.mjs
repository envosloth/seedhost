import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readModIndex, writeModIndex } from '../dist/src/core/mod-index.js';
import {
  bedrockSupport, GeyserDownloads, enableBedrock, disableBedrock, readBedrock, withBedrockPort, chooseBedrockPort, isUdpPortFree,
  FLOODGATE_MODRINTH_PROJECT, FABRIC_API_PROJECT,
} from '../dist/src/core/bedrock.js';

import { jar, GEYSER_JARS, FLOODGATE_SPIGOT, geyserFixture, modrinthFixture } from './bedrock-fixtures.mjs';

async function world(t, loader, gameVersion) {
  const scratch = process.env.TMPDIR;
  assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
  const root = await mkdtemp(path.join(scratch, 'seedhost-bedrock-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const serverDir = path.join(root, 'server');
  await mkdir(serverDir);
  await writeFile(path.join(serverDir, 'server.properties'), 'online-mode=true\nserver-port=25600\n');
  await writeModIndex(serverDir, { version: 1, target: { loader, gameVersion }, mods: [] });
  return { root, serverDir, staging: path.join(root, 'downloads') };
}
const names = async (dir) => existsSync(dir) ? (await readdir(dir)).sort() : [];

test('Bedrock support follows the server type: Paper, Purpur, Fabric and NeoForge can, the rest say why not', () => {
  assert.deepEqual(bedrockSupport('paper'), { supported: true, platform: 'spigot', reason: null });
  assert.deepEqual(bedrockSupport('purpur'), { supported: true, platform: 'spigot', reason: null });
  assert.deepEqual(bedrockSupport('fabric'), { supported: true, platform: 'fabric', reason: null });
  assert.deepEqual(bedrockSupport('neoforge'), { supported: true, platform: 'neoforge', reason: null });
  for (const loader of ['vanilla', 'forge', 'quilt', null, undefined, 'bukkit']) {
    const support = bedrockSupport(loader);
    assert.equal(support.supported, false, String(loader));
    assert.equal(support.platform, null);
    assert.equal(support.reason, 'Bedrock players need a Paper, Purpur, Fabric or NeoForge server.');
  }
});

test('Paper: turning it on installs verified Geyser-Spigot and Floodgate from GeyserMC; turning it off removes both cleanly', async (t) => {
  const { serverDir, staging } = await world(t, 'paper', '1.21.1');
  const geyser = await geyserFixture(t), modrinth = await modrinthFixture(t);
  await mkdir(path.join(serverDir, 'plugins'));
  await writeFile(path.join(serverDir, 'plugins', 'Unrelated.jar'), jar('someone else'));
  assert.deepEqual(await readBedrock(serverDir), { enabled: false, platform: null, files: [] });

  const result = await enableBedrock(serverDir, staging, { geyser: geyser.client, modrinth: modrinth.client });
  assert.deepEqual(await names(path.join(serverDir, 'plugins')), ['Geyser-Spigot.jar', 'Unrelated.jar', 'floodgate-spigot.jar']);
  assert.deepEqual(await readFile(path.join(serverDir, 'plugins', 'Geyser-Spigot.jar')), GEYSER_JARS.spigot[1]);
  assert.deepEqual(await readFile(path.join(serverDir, 'plugins', 'floodgate-spigot.jar')), FLOODGATE_SPIGOT[1]);
  assert.equal(result.platform, 'spigot');
  const saved = await readBedrock(serverDir);
  assert.equal(saved.enabled, true);
  assert.deepEqual(saved.files.map((f) => f.name).sort(), ['Geyser-Spigot.jar', 'floodgate-spigot.jar']);
  // Both jars came from GeyserMC's download API, at the build Modrinth's GeyserMC listing names for this version.
  assert.ok(geyser.requests.includes('/v2/projects/geyser/versions/2.12.2/builds/1327/downloads/spigot'));
  assert.ok(geyser.requests.includes('/v2/projects/floodgate/versions/2.2.5/builds/141/downloads/spigot'));
  assert.ok(!modrinth.requests.some((p) => p.startsWith('/files/')), 'no plugin bytes come from Modrinth on Paper');
  assert.match(await readFile(path.join(serverDir, 'server.properties'), 'utf8'), /^online-mode=true$/m, 'online-mode stays on');

  // Geyser and Floodgate write their own config folders on first start; off removes those too.
  await mkdir(path.join(serverDir, 'plugins', 'Geyser-Spigot'));
  await writeFile(path.join(serverDir, 'plugins', 'Geyser-Spigot', 'config.yml'), 'bedrock:\n');
  await mkdir(path.join(serverDir, 'plugins', 'floodgate'));
  await writeFile(path.join(serverDir, 'plugins', 'floodgate', 'key.pem'), 'synthetic');
  await disableBedrock(serverDir);
  assert.deepEqual(await names(path.join(serverDir, 'plugins')), ['Unrelated.jar']);
  assert.deepEqual(await readBedrock(serverDir), { enabled: false, platform: null, files: [] });
});

test('Fabric: Geyser-Fabric from GeyserMC, Floodgate and Fabric API from Modrinth (verified); off removes Geyser and Floodgate', async (t) => {
  const { serverDir, staging } = await world(t, 'fabric', '1.21.4');
  const geyser = await geyserFixture(t), modrinth = await modrinthFixture(t);
  await enableBedrock(serverDir, staging, { geyser: geyser.client, modrinth: modrinth.client });
  assert.deepEqual(await names(path.join(serverDir, 'mods')), ['Floodgate-Fabric-2.2.7-b69.jar', 'Geyser-Fabric.jar', 'fabric-api-0.110.0+1.21.4.jar']);
  assert.deepEqual(await readFile(path.join(serverDir, 'mods', 'Geyser-Fabric.jar')), GEYSER_JARS.fabric[1]);
  assert.ok(geyser.requests.includes('/v2/projects/geyser/versions/2.12.2/builds/1327/downloads/fabric'));
  const index = await readModIndex(serverDir);
  assert.deepEqual(index.mods.map((m) => m.source.projectId).sort(), [FABRIC_API_PROJECT, FLOODGATE_MODRINTH_PROJECT].sort());

  await disableBedrock(serverDir);
  // Fabric API is a shared library other mods may need; it stays, as the docs say.
  assert.deepEqual(await names(path.join(serverDir, 'mods')), ['fabric-api-0.110.0+1.21.4.jar']);
  assert.deepEqual((await readModIndex(serverDir)).mods.map((m) => m.source.projectId), [FABRIC_API_PROJECT]);
  assert.equal((await readBedrock(serverDir)).enabled, false);
});

test('Fabric: an already installed Fabric API is kept as it is', async (t) => {
  const { serverDir, staging } = await world(t, 'fabric', '1.21.4');
  const geyser = await geyserFixture(t), modrinth = await modrinthFixture(t);
  await mkdir(path.join(serverDir, 'mods'));
  await writeFile(path.join(serverDir, 'mods', 'fabric-api-0.100.0+1.21.4.jar'), jar('older fabric api, added by hand'));
  await enableBedrock(serverDir, staging, { geyser: geyser.client, modrinth: modrinth.client });
  assert.deepEqual(await names(path.join(serverDir, 'mods')), ['Floodgate-Fabric-2.2.7-b69.jar', 'Geyser-Fabric.jar', 'fabric-api-0.100.0+1.21.4.jar']);
});

test('NeoForge: Geyser-NeoForge from GeyserMC and Floodgate from Modrinth; off removes both', async (t) => {
  const { serverDir, staging } = await world(t, 'neoforge', '1.21.4');
  const geyser = await geyserFixture(t), modrinth = await modrinthFixture(t);
  await enableBedrock(serverDir, staging, { geyser: geyser.client, modrinth: modrinth.client });
  assert.deepEqual(await names(path.join(serverDir, 'mods')), ['Floodgate-Neoforge-2.2.7-b69.jar', 'Geyser-NeoForge.jar']);
  await mkdir(path.join(serverDir, 'config', 'Geyser-NeoForge'), { recursive: true });
  await mkdir(path.join(serverDir, 'config', 'floodgate'), { recursive: true });
  await writeFile(path.join(serverDir, 'config', 'other.toml'), 'kept');
  await disableBedrock(serverDir);
  assert.deepEqual(await names(path.join(serverDir, 'mods')), []);
  assert.deepEqual(await names(path.join(serverDir, 'config')), ['other.toml']);
});

test('a Geyser download whose SHA-256 does not match GeyserMC\'s is refused and nothing is installed', async (t) => {
  for (const [loader, version, tamper, dir] of [['paper', '1.21.1', 'spigot', 'plugins'], ['paper', '1.21.1', 'floodgate', 'plugins'], ['fabric', '1.21.4', 'fabric', 'mods']]) {
    const { serverDir, staging } = await world(t, loader, version);
    const geyser = await geyserFixture(t, { tamper }), modrinth = await modrinthFixture(t);
    await assert.rejects(enableBedrock(serverDir, staging, { geyser: geyser.client, modrinth: modrinth.client }), /checksum/i, `${loader}/${tamper}`);
    assert.deepEqual(await names(path.join(serverDir, dir)), [], `${loader}/${tamper}: nothing installed`);
    assert.equal((await readBedrock(serverDir)).enabled, false);
    assert.deepEqual((await readModIndex(serverDir)).mods, [], 'no Floodgate or Fabric API left behind');
  }
});

test('unsupported server types and versions are refused before anything is downloaded', async (t) => {
  for (const loader of ['forge', 'quilt']) {
    const { serverDir, staging } = await world(t, loader, '1.21.4');
    const geyser = await geyserFixture(t), modrinth = await modrinthFixture(t);
    await assert.rejects(enableBedrock(serverDir, staging, { geyser: geyser.client, modrinth: modrinth.client }), { message: 'Bedrock players need a Paper, Purpur, Fabric or NeoForge server.' });
    assert.deepEqual([...geyser.requests, ...modrinth.requests], []);
  }
  const { serverDir, staging } = await world(t, 'fabric', '1.20.1');
  const geyser = await geyserFixture(t), modrinth = await modrinthFixture(t);
  await assert.rejects(enableBedrock(serverDir, staging, { geyser: geyser.client, modrinth: modrinth.client }), { message: 'Geyser doesn’t support Minecraft 1.20.1 on Fabric yet. Bedrock players can join once Geyser does, or on a newer Minecraft version.' });
  assert.deepEqual(geyser.requests, []);
  assert.deepEqual(await names(path.join(serverDir, 'mods')), []);
});

test('the GeyserMC client only talks to download.geysermc.org (or an explicit loopback fixture)', () => {
  assert.throws(() => new GeyserDownloads({ testOnly: { origin: 'http://example.com' } }), /loopback/);
  assert.throws(() => new GeyserDownloads({ testOnly: { origin: 'https://download.geysermc.org.evil.test' } }), /loopback/);
  assert.doesNotThrow(() => new GeyserDownloads());
});

test('the Bedrock UDP port reaches Geyser as -DgeyserUdpPort before the launcher; 19132 when free, the next free one otherwise', async () => {
  assert.deepEqual(withBedrockPort(['-Xms512M', '-Xmx2G', '-jar', 'paper-server.jar', 'nogui'], 19132), ['-Xms512M', '-Xmx2G', '-DgeyserUdpPort=19132', '-jar', 'paper-server.jar', 'nogui']);
  assert.deepEqual(withBedrockPort(['-DgeyserUdpPort=1', '-jar', 'a.jar', '-DgeyserUdpPort=2'], 19133), ['-DgeyserUdpPort=19133', '-jar', 'a.jar', '-DgeyserUdpPort=2'], 'program arguments are never touched');
  assert.deepEqual(withBedrockPort(['-jar', 'a.jar'], null), ['-jar', 'a.jar']);
  assert.deepEqual(withBedrockPort(['-Xmx4G', '@libraries/net/neoforged/neoforge/21.4.1/win_args.txt', 'nogui'], 19132, 'C:/Java/bin/java.exe'), ['-Xmx4G', '-DgeyserUdpPort=19132', '@libraries/net/neoforged/neoforge/21.4.1/win_args.txt', 'nogui'], 'NeoForge argument files');
  assert.deepEqual(withBedrockPort(['-jar', 'a.jar'], 19132, '/usr/lib/jvm/bin/javaw'), ['-DgeyserUdpPort=19132', '-jar', 'a.jar']);
  // Launch profiles start Java; a non-Java test fixture (Node) never gets a JVM property it would reject.
  assert.deepEqual(withBedrockPort(['fake-java-server.mjs'], 19132, process.execPath), ['fake-java-server.mjs']);
  assert.equal(await chooseBedrockPort(async () => true), 19132);
  const busy = new Set([19132, 19133]);
  assert.equal(await chooseBedrockPort(async (port) => !busy.has(port)), 19134);
  await assert.rejects(chooseBedrockPort(async () => false), /UDP port/);
  // The real probe: an ephemeral UDP port this test holds is busy, and free again once released.
  const socket = createSocket('udp4');
  await new Promise((resolve) => socket.bind(0, '0.0.0.0', resolve));
  const port = socket.address().port;
  assert.equal(await isUdpPortFree(port), false);
  await new Promise((resolve) => socket.close(resolve));
  assert.equal(await isUdpPortFree(port), true);
});
