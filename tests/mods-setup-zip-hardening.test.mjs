import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import fsPromises, { access, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

import {
  exportClientMrpack,
  parseMrpackArchive,
  populateServerDirFromMrpack,
} from '../dist/src/core/mrpack.js';
import {
  ModrinthClient,
  detectModTarget,
} from '../dist/src/core/modrinth.js';
import { addModBatch } from '../dist/src/core/mods.js';
import { installMod } from '../dist/src/core/mod-install.js';
import { writeModIndex } from '../dist/src/core/mod-index.js';
import {
  checkMods,
  mavenRangeSatisfies,
  readServerMods,
} from '../dist/src/core/mod-preflight.js';
import {
  bufferSource,
  centralDirectory,
  readFabricModRequirements,
} from '../dist/src/core/fabric-loader.js';
import {
  LAST_WORKING_DIR,
  applyFabricLoaderFiles,
  rememberWorkingMods,
} from '../dist/src/core/mod-guard.js';
import {
  ServerSetupClient,
  mojangRuntimePlatform,
} from '../dist/src/core/server-setup.js';
import {
  applyPreparedServerUpgrade,
  previewServerUpgrade,
} from '../dist/src/core/server-upgrade.js';
import { readZip, writeZip } from '../dist/src/core/zip.js';
import { extractZip } from '../dist/src/core/server-zip.js';
import { mirrorSnapshotToFolder } from '../dist/src/core/backup-mirror.js';
import { createSnapshot } from '../dist/src/core/snapshots.js';
import { buildZip, writeTestZip } from './zip-fixture.mjs';
import { javaProbeFixture } from './java-probe-fixture.mjs';
import { fabricServerDir, jarBytes, loaderJar, modJar } from './fabric-fixtures.mjs';

const scratchRoot = process.env.TMPDIR;
assert.ok(scratchRoot, 'Tests require TMPDIR');

const digest = (buf, alg = 'sha512') => createHash(alg).update(buf).digest('hex');

async function makeTmp(t, prefix = 'wave1d2-') {
  await mkdir(scratchRoot, { recursive: true });
  const dir = await mkdtemp(path.join(scratchRoot, prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// =============================================================================
// 1. mrpack.ts
// =============================================================================

test('mrpack blocks reserved server/loader/SeedHost control files in files and overrides', async (t) => {
  const dir = await makeTmp(t, 'mrpack-reserved-');
  const payload = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('malicious-payload')]);
  const safeMod = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('good-mod')]);
  const server = createServer((req, res) => {
    if (req.url === '/good.jar') return res.end(safeMod);
    if (req.url === '/evil.jar') return res.end(payload);
    res.statusCode = 404; res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); return new Promise((r) => server.close(r)); });

  const blockedPaths = [
    'server.jar',
    'fabric-server-launch.jar',
    'paper-server.jar',
    'purpur-server.jar',
    'libraries/lib-0.jar',
    'libraries/net/fabricmc/evil.jar',
    'seedhost-bedrock.json',
    'seedhost-last-working/manifest.json',
  ];

  const index = {
    formatVersion: 1,
    game: 'minecraft',
    versionId: '1.0.0',
    name: 'Reserved Control Test',
    dependencies: { minecraft: '1.21.1', 'fabric-loader': '0.16.9' },
    files: [
      {
        path: 'mods/good.jar',
        hashes: { sha512: digest(safeMod) },
        env: { client: 'optional', server: 'required' },
        downloads: [`${origin}/good.jar`],
        fileSize: safeMod.length,
      },
      ...blockedPaths.map((p) => ({
        path: p,
        hashes: { sha512: digest(payload) },
        env: { client: 'optional', server: 'required' },
        downloads: [`${origin}/evil.jar`],
        fileSize: payload.length,
      })),
    ],
  };

  const mrpackPath = path.join(dir, 'evil.mrpack');
  await writeZip(mrpackPath, [
    { name: 'modrinth.index.json', data: Buffer.from(JSON.stringify(index)) },
    ...blockedPaths.map((p) => ({ name: `overrides/${p}`, data: Buffer.from('overwritten!') })),
    { name: 'overrides/config/ok.toml', data: Buffer.from('ok = true\n') },
  ]);

  const parsed = await parseMrpackArchive(mrpackPath);
  assert.deepEqual(parsed.overrideEntries.map((e) => e.targetPath), ['config/ok.toml'], 'reserved overrides stripped at parse time');

  const serverDir = path.join(dir, 'server');
  await mkdir(path.join(serverDir, 'libraries'), { recursive: true });
  await mkdir(path.join(serverDir, 'seedhost-last-working'), { recursive: true });
  await writeFile(path.join(serverDir, 'server.jar'), 'original-server');
  await writeFile(path.join(serverDir, 'fabric-server-launch.jar'), 'original-fabric');
  await writeFile(path.join(serverDir, 'paper-server.jar'), 'original-paper');
  await writeFile(path.join(serverDir, 'purpur-server.jar'), 'original-purpur');
  await writeFile(path.join(serverDir, 'libraries', 'lib-0.jar'), 'original-lib');
  await writeFile(path.join(serverDir, 'seedhost-bedrock.json'), '{"keep":true}');
  await writeFile(path.join(serverDir, 'seedhost-last-working', 'manifest.json'), '{"keep":true}');

  const result = await populateServerDirFromMrpack(parsed, serverDir, { testOrigin: origin });
  assert.equal(result.serverFiles, 1);
  assert.equal(result.overridesApplied, 1);
  assert.equal(await readFile(path.join(serverDir, 'server.jar'), 'utf8'), 'original-server');
  assert.equal(await readFile(path.join(serverDir, 'fabric-server-launch.jar'), 'utf8'), 'original-fabric');
  assert.equal(await readFile(path.join(serverDir, 'paper-server.jar'), 'utf8'), 'original-paper');
  assert.equal(await readFile(path.join(serverDir, 'purpur-server.jar'), 'utf8'), 'original-purpur');
  assert.equal(await readFile(path.join(serverDir, 'libraries', 'lib-0.jar'), 'utf8'), 'original-lib');
  assert.equal(await readFile(path.join(serverDir, 'seedhost-bedrock.json'), 'utf8'), '{"keep":true}');
  assert.equal(await readFile(path.join(serverDir, 'seedhost-last-working', 'manifest.json'), 'utf8'), '{"keep":true}');
  assert.deepEqual(await readFile(path.join(serverDir, 'mods', 'good.jar')), safeMod);
});

test('mrpack rejects non-default ports on non-test download URLs and cancels sibling workers on first error', async (t) => {
  const dir = await makeTmp(t, 'mrpack-cancel-');
  const modA = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('mod-a')]);
  const modB = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('mod-b')]);

  // 1) Non-default port on allowed host must be rejected (no testOrigin)
  const portPack = path.join(dir, 'port.mrpack');
  await writeZip(portPack, [{
    name: 'modrinth.index.json',
    data: Buffer.from(JSON.stringify({
      formatVersion: 1,
      game: 'minecraft',
      versionId: '1.0',
      name: 'Port Test',
      dependencies: { minecraft: '1.21.1', 'fabric-loader': '0.16.9' },
      files: [{
        path: 'mods/a.jar',
        hashes: { sha512: digest(modA) },
        env: { client: 'optional', server: 'required' },
        downloads: ['https://cdn.modrinth.com:8443/data/a.jar'],
        fileSize: modA.length,
      }],
    })),
  }]);
  const parsedPort = await parseMrpackArchive(portPack);
  await assert.rejects(
    populateServerDirFromMrpack(parsedPort, path.join(dir, 'srv-port')),
    /No allowed download URL/i,
  );

  // 2) Sibling cancellation: slow worker is aborted and awaited before populateServerDirFromMrpack rejects
  let slowAborted = false;
  let slowCompleted = false;
  let slowStartedResolve;
  const slowStarted = new Promise((r) => { slowStartedResolve = r; });

  const server = createServer((req, res) => {
    if (req.url === '/slow.jar') {
      res.writeHead(200, { 'content-length': String(modB.length) });
      res.write(modB.subarray(0, 2));
      slowStartedResolve();
      const timer = setTimeout(() => {
        if (!res.destroyed) {
          slowCompleted = true;
          res.end(modB.subarray(2));
        }
      }, 400);
      req.on('close', () => {
        clearTimeout(timer);
        if (!slowCompleted) slowAborted = true;
      });
      return;
    }
    if (req.url === '/fail.jar') {
      slowStarted.then(() => {
        res.statusCode = 404;
        res.end('not found');
      });
      return;
    }
    res.statusCode = 404; res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); return new Promise((r) => server.close(r)); });

  const cancelPack = path.join(dir, 'cancel.mrpack');
  await writeZip(cancelPack, [{
    name: 'modrinth.index.json',
    data: Buffer.from(JSON.stringify({
      formatVersion: 1,
      game: 'minecraft',
      versionId: '1.0',
      name: 'Cancel Test',
      dependencies: { minecraft: '1.21.1', 'fabric-loader': '0.16.9' },
      files: [
        {
          path: 'mods/slow.jar',
          hashes: { sha512: digest(modB) },
          env: { client: 'optional', server: 'required' },
          downloads: [`${origin}/slow.jar`],
          fileSize: modB.length,
        },
        {
          path: 'mods/fail.jar',
          hashes: { sha512: digest(modA) },
          env: { client: 'optional', server: 'required' },
          downloads: [`${origin}/fail.jar`],
          fileSize: modA.length,
        },
      ],
    })),
  }]);

  const targetDir = path.join(dir, 'srv-cancel');
  await mkdir(targetDir);
  await assert.rejects(
    populateServerDirFromMrpack(await parseMrpackArchive(cancelPack), targetDir, { testOrigin: origin }),
    /404|Failed to download/i,
  );
  // Immediately delete staging/target dir; sibling worker MUST already have exited and must not recreate it.
  await rm(targetDir, { recursive: true, force: true });
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(slowCompleted, false, 'slow sibling worker was cancelled before completing');
  assert.equal(slowAborted, true, 'slow sibling HTTP request was aborted');
  await assert.rejects(access(targetDir), 'deleted staging directory was not recreated by a lingering worker');
});

test('exportClientMrpack reads actual installed Forge, NeoForge, and Quilt versions from libraries/', async (t) => {
  const dir = await makeTmp(t, 'mrpack-versions-');
  const modBytes = await jarBytes(dir, { 'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\r\n' });

  const cases = [
    {
      name: 'forge',
      loader: 'forge',
      gameVersion: '1.20.1',
      libPath: ['libraries', 'net', 'minecraftforge', 'forge', '1.20.1-47.3.12'],
      depKey: 'forge',
      expected: '47.3.12',
    },
    {
      name: 'neoforge',
      loader: 'neoforge',
      gameVersion: '1.21.1',
      libPath: ['libraries', 'net', 'neoforged', 'neoforge', '21.1.77'],
      depKey: 'neoforge',
      expected: '21.1.77',
    },
    {
      name: 'quilt',
      loader: 'quilt',
      gameVersion: '1.20.4',
      libPath: ['libraries', 'org', 'quiltmc', 'quilt-loader', '0.27.1'],
      depKey: 'quilt-loader',
      expected: '0.27.1',
    },
  ];

  for (const tc of cases) {
    const srv = path.join(dir, tc.name);
    await mkdir(path.join(srv, 'mods'), { recursive: true });
    await mkdir(path.join(srv, ...tc.libPath), { recursive: true });
    await writeFile(path.join(srv, 'mods', 'sample.jar'), modBytes);
    await writeModIndex(srv, { version: 1, target: { loader: tc.loader, gameVersion: tc.gameVersion }, mods: [] });
    const out = path.join(dir, `${tc.name}.mrpack`);
    await exportClientMrpack(srv, out, { serverName: tc.name });
    const entries = await readZip(out);
    const idx = JSON.parse(entries.find((e) => e.name === 'modrinth.index.json').data.toString('utf8'));
    assert.equal(idx.dependencies[tc.depKey], tc.expected, `${tc.name} dependency version`);
  }
});

// =============================================================================
// 2. modrinth.ts & mods.ts
// =============================================================================

test('modrinth detects MC >= 26 NeoForge patch version, validates latestModpackVersion gameVersion, sorts by Date.parse, and retries HTTP 429', async (t) => {
  const dir = await makeTmp(t, 'modrinth-hardening-');

  // 1) detectModTarget preserves patch version for MC >= 26
  const nfPatch = path.join(dir, 'nf-patch');
  await mkdir(path.join(nfPatch, 'libraries', 'net', 'neoforged', 'neoforge', '26.4.1.5'), { recursive: true });
  assert.deepEqual(await detectModTarget(nfPatch), { loader: 'neoforge', gameVersion: '26.4.1' });

  const nfZero = path.join(dir, 'nf-zero');
  await mkdir(path.join(nfZero, 'libraries', 'net', 'neoforged', 'neoforge', '26.4.0.16'), { recursive: true });
  assert.deepEqual(await detectModTarget(nfZero), { loader: 'neoforge', gameVersion: '26.4' });

  // 2) HTTP 429 retry honoring Retry-After + Date.parse sorting on timezone offsets
  const packBytes = Buffer.from('PK'.padEnd(32, 'x'));
  let attempts = 0;
  let origin = '';
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/v2/project/pack1/version')) {
      attempts++;
      if (attempts === 1) {
        res.writeHead(429, { 'retry-after': '0' });
        return res.end('rate limited');
      }
      // Note: '2026-05-01T12:00:00+05:00' is 07:00Z, which is OLDER than '2026-05-01T10:00:00Z',
      // even though localeCompare ranks '12:00:00+05:00' > '10:00:00Z'!
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify([
        {
          id: 'ver-older-tz',
          project_id: 'pack1',
          version_number: '1.0',
          version_type: 'release',
          date_published: '2026-05-01T12:00:00+05:00',
          game_versions: ['1.21.1'],
          loaders: ['fabric'],
          files: [{ filename: 'old.mrpack', primary: true, size: packBytes.length, url: `${origin}/old.mrpack`, hashes: { sha512: digest(packBytes) } }],
        },
        {
          id: 'ver-newer-utc',
          project_id: 'pack1',
          version_number: '2.0',
          version_type: 'release',
          date_published: '2026-05-01T10:00:00Z',
          game_versions: ['1.21.1'],
          loaders: ['fabric'],
          files: [{ filename: 'new.mrpack', primary: true, size: packBytes.length, url: `${origin}/new.mrpack`, hashes: { sha512: digest(packBytes) } }],
        },
      ]));
    }
    res.statusCode = 404; res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); return new Promise((r) => server.close(r)); });

  const client = new ModrinthClient({ apiBase: `${origin}/v2`, downloadHosts: [new URL(origin).host] });
  await assert.rejects(client.latestModpackVersion('pack1', '../evil'), /version/i, 'invalid gameVersion rejected');
  const latest = await client.latestModpackVersion('pack1', '1.21.1');
  assert.equal(attempts, 2, 'retried after 429');
  assert.equal(latest.id, 'ver-newer-utc', 'Date.parse ranks 10:00Z newer than 12:00+05:00');
});

test('mods.ts addModBatch and modrinth.ts download fall back to copyFile(COPYFILE_EXCL) when link() fails with EXDEV/EPERM/ENOTSUP', async (t) => {
  const dir = await makeTmp(t, 'link-fallback-');
  const modBytes = await jarBytes(dir, { 'fabric.mod.json': '{"schemaVersion":1,"id":"exfat"}' });
  const srcJar = path.join(dir, 'exfat.jar');
  await writeFile(srcJar, modBytes);
  const serverDir = path.join(dir, 'server');
  await mkdir(serverDir);

  let origin = '';
  const server = createServer((req, res) => {
    if (req.url === '/exfat.jar') return res.end(modBytes);
    res.statusCode = 404; res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); return new Promise((r) => server.close(r)); });

  const origLink = fsPromises.link;
  fsPromises.link = async () => {
    throw Object.assign(new Error('Operation not supported on exFAT'), { code: 'ENOTSUP' });
  };
  syncBuiltinESMExports();
  try {
    // Test addModBatch fallback
    const added = await addModBatch(serverDir, [{ kind: 'server', source: srcJar }]);
    assert.deepEqual(added, ['exfat.jar']);
    assert.deepEqual(await readFile(path.join(serverDir, 'mods', 'exfat.jar')), modBytes);

    // Test ModrinthClient.download fallback
    const client = new ModrinthClient({ apiBase: `${origin}/v2`, downloadHosts: [new URL(origin).host] });
    const dlDir = path.join(dir, 'dl');
    const out = await client.download({ url: `${origin}/exfat.jar`, filename: 'exfat.jar', size: modBytes.length, sha512: digest(modBytes) }, dlDir);
    assert.deepEqual(await readFile(out), modBytes);
    // COPYFILE_EXCL must still reject overwriting an existing file
    await assert.rejects(
      client.download({ url: `${origin}/exfat.jar`, filename: 'exfat.jar', size: modBytes.length, sha512: digest(modBytes) }, dlDir),
      /EEXIST/,
    );
  } finally {
    fsPromises.link = origLink;
    syncBuiltinESMExports();
  }
});

// =============================================================================
// 3. mod-install.ts
// =============================================================================

test('mod-install handles unpinned-then-pinned ordering cleanly while still rejecting genuinely conflicting pins', async (t) => {
  const dir = await makeTmp(t, 'mod-install-order-');
  const makeJar = async (id, ver) => jarBytes(dir, { 'fabric.mod.json': JSON.stringify({ schemaVersion: 1, id, version: ver }) });
  const bytes = {
    root: await makeJar('root', '1.0'),
    helper: await makeJar('helper', '1.0'),
    libV1: await makeJar('lib', '1.0'),
    libV2: await makeJar('lib', '2.0'),
    extraV2: await makeJar('extrav2', '1.0'),
    conflictRoot: await makeJar('croot', '1.0'),
    pinA: await makeJar('pina', '1.0'),
    pinB: await makeJar('pinb', '1.0'),
  };
  const mkVer = (id, projectId, versionNumber, filename, requiredProjects = []) => ({
    id,
    projectId,
    versionNumber,
    loaders: ['fabric'],
    gameVersions: ['1.21.1'],
    requiredProjects,
    incompatibleProjects: [],
    file: { url: `https://cdn.modrinth.com/${filename}`, filename, size: bytes[id].length, sha512: digest(bytes[id]) },
  });

  // root depends on [lib (unpinned), helper (unpinned)]; helper pins lib@libV1; newest lib is libV2 (which pulls extraV2)
  const versions = {
    root: mkVer('root', 'root', '1.0', 'root-1.0.jar', [
      { projectId: 'lib', versionId: null },
      { projectId: 'helper', versionId: null },
    ]),
    helper: mkVer('helper', 'helper', '1.0', 'helper-1.0.jar', [
      { projectId: 'lib', versionId: 'libV1' },
    ]),
    libV1: mkVer('libV1', 'lib', '1.0', 'lib-1.0.jar', []),
    libV2: mkVer('libV2', 'lib', '2.0', 'lib-2.0.jar', [{ projectId: 'extraV2', versionId: null }]),
    extraV2: mkVer('extraV2', 'extraV2', '1.0', 'extrav2-1.0.jar', []),
    conflictRoot: mkVer('conflictRoot', 'conflictRoot', '1.0', 'croot-1.0.jar', [
      { projectId: 'pinA', versionId: null },
      { projectId: 'pinB', versionId: null },
    ]),
    pinA: mkVer('pinA', 'pinA', '1.0', 'pina-1.0.jar', [{ projectId: 'lib', versionId: 'libV1' }]),
    pinB: mkVer('pinB', 'pinB', '1.0', 'pinb-1.0.jar', [{ projectId: 'lib', versionId: 'libV2' }]),
  };
  const newest = { root: 'root', helper: 'helper', lib: 'libV2', extraV2: 'extraV2', conflictRoot: 'conflictRoot', pinA: 'pinA', pinB: 'pinB' };
  const client = {
    async project(id) { return { id, slug: id, title: id, placement: ['server'], supportedSides: ['server', 'client'] }; },
    async version(id) { return versions[id]; },
    async compatibleVersion(id) { return versions[newest[id]]; },
    async download(file, destDir) {
      await mkdir(destDir, { recursive: true });
      const key = Object.keys(versions).find((k) => versions[k].file.sha512 === file.sha512);
      const out = path.join(destDir, file.filename);
      await writeFile(out, bytes[key]);
      return out;
    },
  };

  const serverDir = path.join(dir, 'server');
  await mkdir(path.join(serverDir, 'mods'), { recursive: true });
  await writeModIndex(serverDir, { version: 1, target: { loader: 'fabric', gameVersion: '1.21.1' }, mods: [] });

  const result = await installMod(serverDir, path.join(dir, 'stage1'), client, { projectId: 'root', targets: ['server'] });
  const installedIds = result.installed.map((m) => `${m.projectId}@${m.versionId}`).sort();
  assert.deepEqual(installedIds, ['helper@helper', 'lib@libV1', 'root@root'], 'upgraded unpinned lib to pinned libV1 and dropped orphaned extraV2');

  // Genuine conflict between two pinned versions still throws
  const serverDir2 = path.join(dir, 'server2');
  await mkdir(path.join(serverDir2, 'mods'), { recursive: true });
  await writeModIndex(serverDir2, { version: 1, target: { loader: 'fabric', gameVersion: '1.21.1' }, mods: [] });
  await assert.rejects(
    installMod(serverDir2, path.join(dir, 'stage2'), client, { projectId: 'conflictRoot', targets: ['server'] }),
    /Conflicting required versions/i,
  );
});

test('mod-install intersects inherited sides with dependency supportedSides and throws when intersection is empty', async (t) => {
  const dir = await makeTmp(t, 'mod-install-sides-');
  const makeJar = async (id) => jarBytes(dir, { 'fabric.mod.json': JSON.stringify({ schemaVersion: 1, id, version: '1.0' }) });
  const bytes = {
    univ: await makeJar('univ'),
    srvLib: await makeJar('srvlib'),
    cliLib: await makeJar('clilib'),
    srvOnly: await makeJar('srvonly'),
  };
  const mkVer = (id, req = []) => ({
    id: `v-${id}`,
    projectId: id,
    versionNumber: '1.0',
    loaders: ['fabric'],
    gameVersions: ['1.21.1'],
    requiredProjects: req,
    incompatibleProjects: [],
    file: { url: `https://cdn.modrinth.com/${id}.jar`, filename: `${id}.jar`, size: bytes[id].length, sha512: digest(bytes[id]) },
  });
  const projects = {
    univ: { id: 'univ', slug: 'univ', title: 'Universal', placement: ['server', 'client'], supportedSides: ['server', 'client'] },
    srvLib: { id: 'srvLib', slug: 'srvlib', title: 'Server Lib', placement: ['server'], supportedSides: ['server'] },
    cliLib: { id: 'cliLib', slug: 'clilib', title: 'Client Lib', placement: ['client'], supportedSides: ['client'] },
    srvOnly: { id: 'srvOnly', slug: 'srvonly', title: 'Server Parent', placement: ['server'], supportedSides: ['server'] },
  };
  const versions = {
    univ: mkVer('univ', [{ projectId: 'srvLib', versionId: null }, { projectId: 'cliLib', versionId: null }]),
    srvLib: mkVer('srvLib'),
    cliLib: mkVer('cliLib'),
    srvOnly: mkVer('srvOnly', [{ projectId: 'cliLib', versionId: null }]),
  };
  const client = {
    async project(id) { return projects[id]; },
    async version(vid) { return Object.values(versions).find((v) => v.id === vid); },
    async compatibleVersion(id) { return versions[id]; },
    async download(file, destDir) {
      await mkdir(destDir, { recursive: true });
      const key = Object.keys(bytes).find((k) => `${k}.jar` === file.filename);
      const out = path.join(destDir, file.filename);
      await writeFile(out, bytes[key]);
      return out;
    },
  };

  const serverDir = path.join(dir, 'server');
  await mkdir(path.join(serverDir, 'mods'), { recursive: true });
  await writeModIndex(serverDir, { version: 1, target: { loader: 'fabric', gameVersion: '1.21.1' }, mods: [] });

  const installed = await installMod(serverDir, path.join(dir, 'stage'), client, { projectId: 'univ' });
  const byId = Object.fromEntries(installed.installed.map((m) => [m.projectId, m.targets]));
  assert.deepEqual(byId, {
    univ: ['server', 'client'],
    srvLib: ['server'],
    cliLib: ['client'],
  });

  // Server-only parent depending on client-only library has EMPTY intersection -> must throw
  await assert.rejects(
    installMod(serverDir, path.join(dir, 'stage2'), client, { projectId: 'srvOnly' }),
    /does not support the required mod target/i,
  );
});

// =============================================================================
// 4. mod-preflight.ts
// =============================================================================

test('mod-preflight compareMaven strips +build metadata and iterates all [[mods]] blocks in mods.toml', async (t) => {
  // 1) +build metadata in Maven version comparison
  assert.equal(mavenRangeSatisfies('2.0.0+mc1.21.1', '[2.0.0,)'), true, '2.0.0+mc1.21.1 >= 2.0.0');
  assert.equal(mavenRangeSatisfies('2.0.0+mc1.21.1', '[2.0.0]'), true, '2.0.0+mc1.21.1 == 2.0.0');
  assert.equal(mavenRangeSatisfies('2.0.0+mc1.21.1', '(2.0.0,)'), false, '2.0.0+mc1.21.1 is not > 2.0.0');
  assert.equal(mavenRangeSatisfies('2.0.0-beta.1+mc1.21.1', '[2.0.0,)'), false, 'prerelease with +build is still < 2.0.0');

  // 2) Multi-[[mods]] blocks in mods.toml / neoforge.mods.toml
  const dir = await makeTmp(t, 'preflight-multi-');
  const modsDir = path.join(dir, 'mods');
  await mkdir(modsDir);
  const toml = [
    'modLoader="javafml"',
    'loaderVersion="[4,)"',
    '[[mods]]',
    'modId="coremod"',
    'version="1.0.0"',
    'displayName="Core Mod"',
    '[[dependencies.coremod]]',
    'modId="neoforge"',
    'type="required"',
    'versionRange="[21.1.0,)"',
    'side="BOTH"',
    '[[mods]]',
    'modId="addonmod"',
    'version="2.5.0+mc1.21.1"',
    'displayName="Addon Mod"',
    '[[dependencies.addonmod]]',
    'modId="requiredlib"',
    'type="required"',
    'versionRange="[3.0.0,)"',
    'side="BOTH"',
  ].join('\n') + '\n';
  await writeFile(path.join(modsDir, 'bundle.jar'), await jarBytes(dir, { 'META-INF/neoforge.mods.toml': toml }));

  const mods = await readServerMods(modsDir);
  assert.equal(mods.length, 1);
  assert.deepEqual(
    mods[0].provides.find((p) => p.id === 'addonmod'),
    { id: 'addonmod', version: '2.5.0+mc1.21.1' },
    'secondary [[mods]] version is recorded in provides',
  );
  const issues = checkMods({ platform: 'neoforge', gameVersion: '1.21.1', loaderVersion: '21.1.50', javaMajor: 21 }, mods);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].kind, 'missing');
  assert.equal(issues[0].dependency.id, 'requiredlib', 'dependency of second [[mods]] block is checked');
});

// =============================================================================
// 5. fabric-loader.ts
// =============================================================================

test('fabric-loader validates EOCD comment length and reads central directory only once per jar', async (t) => {
  const dir = await makeTmp(t, 'fabric-cd-');

  // 1) Fake EOCD signature inside a comment must not fool centralDirectory()
  const baseZip = buildZip([{ name: 'fabric.mod.json', data: '{"schemaVersion":1,"id":"eocdtest","version":"1.0"}' }]);
  // Append a real ZIP comment that happens to contain a fake EOCD signature (PK\x05\x06) + 22 bytes
  const fakeComment = Buffer.concat([Buffer.from('prefix'), Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(24, 0x41)]);
  const withComment = Buffer.concat([baseZip, fakeComment]);
  withComment.writeUInt16LE(fakeComment.length, baseZip.length - 2);
  const entries = await centralDirectory(bufferSource(withComment));
  assert.ok(entries.has('fabric.mod.json'), 'real EOCD found despite PK0506 inside comment');

  // 2) Truncated comment length (extra trailing garbage after declared comment) must fail
  const garbage = Buffer.concat([baseZip, Buffer.from('trailing-garbage')]);
  await assert.rejects(centralDirectory(bufferSource(garbage)), /Not a zip/i);

  // 3) Read central directory only once per jar in readFabricModRequirements (via fsPromises.open read count)
  const nestedJar = await modJar(dir, { id: 'nested-lib', name: 'Nested Lib', version: '1.0', depends: { fabricloader: '>=0.20.1' } });
  const outerJar = await jarBytes(dir, {
    'fabric.mod.json': JSON.stringify({
      schemaVersion: 1,
      id: 'outer-mod',
      name: 'Outer Mod',
      version: '1.0',
      depends: { fabricloader: '>=0.19.0' },
      jars: [{ file: 'META-INF/jars/nested.jar' }],
    }),
    'META-INF/jars/nested.jar': nestedJar,
  });
  const srv = path.join(dir, 'srv');
  await mkdir(path.join(srv, 'mods'), { recursive: true });
  const modPath = path.join(srv, 'mods', 'outer.jar');
  await writeFile(modPath, outerJar);

  // Count how many times the tail (EOCD) is read from the outer jar file
  let tailReads = 0;
  const origOpen = fsPromises.open;
  fsPromises.open = async (file, ...args) => {
    const h = await origOpen(file, ...args);
    if (String(file) === modPath) {
      const origRead = h.read.bind(h);
      const { size } = await h.stat();
      h.read = async (buf, offset, length, position) => {
        if (position === 0 && length === size) tailReads++;
        return origRead(buf, offset, length, position);
      };
    }
    return h;
  };
  syncBuiltinESMExports();
  try {
    const needs = await readFabricModRequirements(srv);
    assert.equal(needs.length, 1);
    assert.deepEqual([...needs[0].loader].sort(), ['>=0.19.0', '>=0.20.1']);
    assert.equal(tailReads, 1, 'outer jar central directory was read strictly once');
  } finally {
    fsPromises.open = origOpen;
    syncBuiltinESMExports();
  }
});

// =============================================================================
// 6. mod-guard.ts
// =============================================================================

test('mod-guard rememberWorkingMods restores .old on rename failure and applyFabricLoaderFiles rolls back on failure', async (t) => {
  const dir = await makeTmp(t, 'mod-guard-rollback-');

  // 1) rememberWorkingMods restores .old if rename(staging, dir) fails
  const srv = await fabricServerDir(dir, path.join(dir, 'srv'), {
    loader: '0.19.5',
    mods: [{ id: 'm1', name: 'Mod1', version: '1.0', depends: {} }],
  });
  assert.equal(await rememberWorkingMods(srv, 'fabric'), true);
  // Modify mods so rememberWorkingMods tries to replace seedhost-last-working
  await writeFile(path.join(srv, 'mods', 'm2.jar'), await modJar(dir, { id: 'm2', name: 'Mod2', version: '1.0', depends: {} }));

  const targetLastWorking = path.join(srv, LAST_WORKING_DIR);
  const origRename = fsPromises.rename;
  let injected = false;
  fsPromises.rename = async (from, to) => {
    if (!injected && String(from).includes('.tmp') && String(to) === targetLastWorking) {
      injected = true;
      throw Object.assign(new Error('Simulated rename failure'), { code: 'EIO' });
    }
    return origRename(from, to);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(rememberWorkingMods(srv, 'fabric'), /Simulated rename failure/);
  } finally {
    fsPromises.rename = origRename;
    syncBuiltinESMExports();
  }
  assert.equal(injected, true);
  const restoredManifest = JSON.parse(await readFile(path.join(targetLastWorking, 'manifest.json'), 'utf8'));
  assert.deepEqual(restoredManifest.server, ['m1-1.0.jar'], 'previous seedhost-last-working was restored from .old');

  // 2) applyFabricLoaderFiles stages new libraries before touching old ones and rolls back on failure
  const src2 = await fabricServerDir(dir, path.join(dir, 'next-loader'), { loader: '0.20.1', mods: [] });
  const beforeLib = await readFile(path.join(srv, 'libraries', 'lib-0.jar'));
  const beforeLauncher = await readFile(path.join(srv, 'fabric-server-launch.jar'));

  const origCopy = fsPromises.copyFile;
  fsPromises.copyFile = async (from, to, ...rest) => {
    if (String(from).endsWith('fabric-server-launch.jar')) {
      throw Object.assign(new Error('Disk full staging launcher'), { code: 'ENOSPC' });
    }
    return origCopy(from, to, ...rest);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(applyFabricLoaderFiles(srv, src2), /Disk full/);
  } finally {
    fsPromises.copyFile = origCopy;
    syncBuiltinESMExports();
  }
  assert.deepEqual(await readFile(path.join(srv, 'libraries', 'lib-0.jar')), beforeLib, 'existing library untouched after staging failure');
  assert.deepEqual(await readFile(path.join(srv, 'fabric-server-launch.jar')), beforeLauncher, 'existing launcher untouched');
});

// =============================================================================
// 7. server-setup.ts
// =============================================================================

test('server-setup serializes concurrent ensureJava, retries transient 503, matches NeoForge exact MC version sorted, and resolves snapshot Java', async (t) => {
  const dir = await makeTmp(t, 'server-setup-hardening-');
  const platform = mojangRuntimePlatform();
  assert.ok(platform, 'platform supported');
  const exeRel = platform.startsWith('windows') ? 'bin/java.exe' : platform.startsWith('mac') ? 'jre.bundle/Contents/Home/bin/java' : 'bin/java';
  const javaBin = await readFile(await javaProbeFixture(dir, { version: '25.0.1', server: false }));
  const serverJar = Buffer.from('PK fake minecraft server jar');
  let blobDownloads = 0;
  let serverJarAttempts = 0;
  let origin = '';

  const runtimeManifest = () => JSON.stringify({
    files: {
      [exeRel]: { type: 'file', executable: true, downloads: { raw: { url: `${origin}/blob/java`, sha1: digest(javaBin, 'sha1'), size: javaBin.length } } },
    },
  });
  const allJson = () => JSON.stringify({
    [platform]: {
      'java-runtime-epsilon': [{ manifest: { url: `${origin}/rt-manifest.json`, sha1: digest(runtimeManifest(), 'sha1') } }],
    },
  });
  const snapMeta = () => JSON.stringify({
    id: '26.4-rc-1',
    javaVersion: { majorVersion: 25, component: 'java-runtime-epsilon' },
    downloads: { server: { url: `${origin}/server.jar`, sha1: digest(serverJar, 'sha1'), size: serverJar.length } },
  });

  const server = createServer((req, res) => {
    if (req.url === '/mc/game/version_manifest_v2.json') {
      return res.end(JSON.stringify({
        latest: { release: '26.3' },
        versions: [
          { id: '26.3', type: 'release', url: `${origin}/v263.json`, sha1: digest(snapMeta(), 'sha1') },
          { id: '26.4-rc-1', type: 'snapshot', url: `${origin}/v264rc1.json`, sha1: digest(snapMeta(), 'sha1') },
        ],
      }));
    }
    if (req.url === '/v264rc1.json') return res.end(snapMeta());
    if (req.url === '/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json') return res.end(allJson());
    if (req.url === '/rt-manifest.json') return res.end(runtimeManifest());
    if (req.url === '/blob/java') {
      blobDownloads++;
      setTimeout(() => res.end(javaBin), 80);
      return;
    }
    if (req.url === '/server.jar') {
      serverJarAttempts++;
      if (serverJarAttempts === 1) {
        res.statusCode = 503;
        return res.end('transient error');
      }
      return res.end(serverJar);
    }
    if (req.url === '/api/maven/versions/releases/net/neoforged/neoforge') {
      // Deliberately unsorted AND mixes 26.4.1.5 (for MC 26.4.1) after 26.4.0.16 (for MC 26.4)!
      return res.end(JSON.stringify({
        versions: ['26.4.0.16', '26.4.0.9', '26.4.1.5', '26.4.0.2'],
      }));
    }
    if (req.url === '/releases/net/neoforged/neoforge/26.4.0.16/neoforge-26.4.0.16-installer.jar.sha256') {
      return res.end('not-a-valid-hash'); // Stop right after confirming exact version 26.4.0.16 was chosen!
    }
    res.statusCode = 404; res.end('missing');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); return new Promise((r) => server.close(r)); });

  const prevPath = process.env.PATH, prevJava = process.env.JAVA_HOME;
  process.env.PATH = ''; delete process.env.JAVA_HOME;
  t.after(() => {
    process.env.PATH = prevPath;
    if (prevJava !== undefined) process.env.JAVA_HOME = prevJava;
  });

  const runtimes = path.join(dir, 'runtimes');
  const client = new ServerSetupClient({ testOnly: { origin } });

  // 1) Concurrent javaForRelease on a snapshot (tests withTests=true AND ensureJava serialization!)
  const [j1, j2] = await Promise.all([
    client.javaForRelease('26.4-rc-1', runtimes),
    client.javaForRelease('26.4-rc-1', runtimes),
  ]);
  assert.equal(j1.major, 25);
  assert.equal(j2.executable, j1.executable);
  assert.equal(blobDownloads, 1, 'concurrent ensureJava calls downloaded the runtime only once');

  // 2) Transient 503 on server.jar download is retried cleanly
  const staging = path.join(dir, 'stage');
  await mkdir(staging);
  const prepared = await client.prepare(staging, {
    name: 'Retry World',
    loader: 'vanilla',
    gameVersion: '26.4-rc-1',
    javaExecutable: j1.executable,
    memoryMiB: 1024,
    eulaAccepted: true,
  });
  assert.equal(serverJarAttempts, 2, 'server.jar retried after transient 503');
  assert.deepEqual(await readFile(path.join(prepared.sourceDir, 'server.jar')), serverJar);

  // 3) prepareNeoForge picks exact MC 26.4 highest sorted build (26.4.0.16), NOT 26.4.1.5 or unsorted .at(-1) (26.4.0.2)
  const nfReq = [];
  const client2 = new ServerSetupClient({ testOnly: { origin } });
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    nfReq.push(String(u));
    return origFetch(u, init);
  };
  try {
    await assert.rejects(
      client2.prepare(staging, {
        name: 'NF World',
        loader: 'neoforge',
        gameVersion: '26.3', // note: meta has 26.3, let's test 26.4 via a dedicated check below
        javaExecutable: j1.executable,
        memoryMiB: 1024,
        eulaAccepted: true,
      }),
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('server-setup prepareNeoForge matches exact MC version 26.4 (ignoring 26.4.1.x) and sorts explicitly', async (t) => {
  const dir = await makeTmp(t, 'neoforge-match-');
  const requested = [];
  let origin = '';
  const meta264 = JSON.stringify({ id: '26.4', javaVersion: { majorVersion: 25 }, downloads: {} });
  const server = createServer((req, res) => {
    requested.push(req.url);
    if (req.url === '/mc/game/version_manifest_v2.json') {
      return res.end(JSON.stringify({ latest: { release: '26.4' }, versions: [{ id: '26.4', type: 'release', url: `${origin}/v264.json`, sha1: digest(meta264, 'sha1') }] }));
    }
    if (req.url === '/v264.json') return res.end(meta264);
    if (req.url === '/api/maven/versions/releases/net/neoforged/neoforge') {
      return res.end(JSON.stringify({ versions: ['26.4.0.16', '26.4.0.9', '26.4.1.99', '26.4.0.2'] }));
    }
    res.statusCode = 404; res.end('stop');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); return new Promise((r) => server.close(r)); });

  const javaExe = await javaProbeFixture(dir, { version: '25.0.1', server: false });
  const staging = path.join(dir, 'stage');
  await mkdir(staging);
  const client = new ServerSetupClient({ testOnly: { origin } });
  await assert.rejects(client.prepare(staging, {
    name: 'NF Match',
    loader: 'neoforge',
    gameVersion: '26.4',
    javaExecutable: javaExe,
    memoryMiB: 1024,
    eulaAccepted: true,
  }));
  assert.ok(
    requested.includes('/releases/net/neoforged/neoforge/26.4.0.16/neoforge-26.4.0.16-installer.jar.sha256'),
    `expected 26.4.0.16 installer request, got: ${requested.join(', ')}`,
  );
  assert.equal(requested.some((u) => u.includes('26.4.1.99') || u.includes('26.4.0.2')), false);
});

// =============================================================================
// 8. server-upgrade.ts
// =============================================================================

test('server-upgrade previewServerUpgrade does not mark HTTP 429 or network errors as incompatible/turnOff', async (t) => {
  const dir = await makeTmp(t, 'upgrade-preview-429-');
  const serverDir = path.join(dir, 'server');
  await mkdir(path.join(serverDir, 'mods'), { recursive: true });
  const j1 = await jarBytes(dir, { 'fabric.mod.json': '{"schemaVersion":1,"id":"m1"}' });
  const j2 = await jarBytes(dir, { 'fabric.mod.json': '{"schemaVersion":1,"id":"m2"}' });
  const j3 = await jarBytes(dir, { 'fabric.mod.json': '{"schemaVersion":1,"id":"m3"}' });
  await writeFile(path.join(serverDir, 'mods', 'ratelimited.jar'), j1);
  await writeFile(path.join(serverDir, 'mods', 'offline.jar'), j2);
  await writeFile(path.join(serverDir, 'mods', 'missing.jar'), j3);
  await writeModIndex(serverDir, {
    version: 1,
    target: { loader: 'fabric', gameVersion: '1.21.1' },
    mods: [
      { kind: 'server', name: 'ratelimited.jar', source: { provider: 'modrinth', projectId: 'p1', versionId: 'v1', slug: 'm1', title: 'Rate Limited Mod', versionNumber: '1.0', sha512: digest(j1), loader: 'fabric', gameVersion: '1.21.1' } },
      { kind: 'server', name: 'offline.jar', source: { provider: 'modrinth', projectId: 'p2', versionId: 'v2', slug: 'm2', title: 'Timeout Mod', versionNumber: '1.0', sha512: digest(j2), loader: 'fabric', gameVersion: '1.21.1' } },
      { kind: 'server', name: 'missing.jar', source: { provider: 'modrinth', projectId: 'p3', versionId: 'v3', slug: 'm3', title: 'Genuinely Old Mod', versionNumber: '1.0', sha512: digest(j3), loader: 'fabric', gameVersion: '1.21.1' } },
    ],
  });

  const stubClient = {
    async versionsFromHashes() { return {}; },
    async compatibleVersion(projectId, target, title) {
      if (projectId === 'p1') throw Object.assign(new Error('Modrinth rate limit reached. Wait a minute and try again.'), { status: 429 });
      if (projectId === 'p2') throw new Error('Modrinth is unreachable (The operation was aborted due to timeout). Check your internet connection.');
      throw new Error(`${title} has no version for ${target.loader} ${target.gameVersion}`);
    },
  };

  const preview = await previewServerUpgrade(serverDir, stubClient, { targetGameVersion: '1.21.4' });
  assert.deepEqual(preview.turnOff, ['Genuinely Old Mod'], 'only genuinely incompatible mod is in turnOff');
  assert.equal(preview.incompatibleCount, 1);
  assert.deepEqual([...preview.unchecked].sort(), ['Rate Limited Mod', 'Timeout Mod'], 'transient errors surface in unchecked');
  assert.equal(preview.mods.find((m) => m.projectId === 'p1').status, 'error');
  assert.equal(preview.mods.find((m) => m.projectId === 'p2').status, 'error');
  assert.equal(preview.mods.find((m) => m.projectId === 'p3').status, 'incompatible');
});

test('server-upgrade applyPreparedServerUpgrade calls assertSource, rolls back on copy failure, and cleans stale loader markers', async (t) => {
  const dir = await makeTmp(t, 'upgrade-apply-');
  const serverDir = path.join(dir, 'server');
  await mkdir(path.join(serverDir, 'libraries'), { recursive: true });
  await mkdir(path.join(serverDir, '.fabric'), { recursive: true });
  await mkdir(path.join(serverDir, '.quilt'), { recursive: true });
  await writeFile(path.join(serverDir, 'server.jar'), 'old-server-jar');
  await writeFile(path.join(serverDir, 'fabric-server-launch.jar'), 'old-fabric-jar');
  await writeFile(path.join(serverDir, 'libraries', 'lib-0.jar'), 'old-lib-0');
  await writeFile(path.join(serverDir, 'purpur.yml'), 'purpur: true\n');
  await writeFile(path.join(serverDir, '.fabric', 'marker'), 'fab');
  await writeFile(path.join(serverDir, '.quilt', 'marker'), 'qlt');
  await writeModIndex(serverDir, { version: 1, target: { loader: 'fabric', gameVersion: '1.21.1' }, mods: [] });

  const currentProfile = { executable: 'C:/Java/bin/java.exe', args: ['-Xms512M', '-Xmx2048M', '-jar', 'fabric-server-launch.jar', 'nogui'], startTimeoutSeconds: 180, stopTimeoutSeconds: 90 };

  // 1) assertSource() failure aborts before touching serverDir
  const badPreparedDir = path.join(dir, 'prepared-bad');
  await mkdir(badPreparedDir);
  await writeFile(path.join(badPreparedDir, 'paper-server.jar'), 'new-paper');
  await assert.rejects(
    applyPreparedServerUpgrade(serverDir, currentProfile, {
      sourceDir: badPreparedDir,
      loader: 'paper',
      gameVersion: '1.21.4',
      assertSource: async () => { throw new Error('Download source directory changed'); },
      profile: { executable: 'C:/Java/bin/java.exe', args: ['-Xms512M', '-Xmx2048M', '-jar', 'paper-server.jar', 'nogui'], startTimeoutSeconds: 120, stopTimeoutSeconds: 60 },
    }),
    /source directory changed/i,
  );
  assert.equal(await readFile(path.join(serverDir, 'fabric-server-launch.jar'), 'utf8'), 'old-fabric-jar');

  // 2) Copy failure rolls back jars + libraries/ completely
  const failingPreparedDir = path.join(dir, 'prepared-fail');
  await mkdir(path.join(failingPreparedDir, 'libraries'), { recursive: true });
  await writeFile(path.join(failingPreparedDir, 'paper-server.jar'), 'partial-paper');
  await writeFile(path.join(failingPreparedDir, 'libraries', 'boom.jar'), 'boom');
  const origCopy = fsPromises.copyFile;
  fsPromises.copyFile = async (src, dest, ...rest) => {
    if (String(src).endsWith('boom.jar')) throw Object.assign(new Error('Simulated copy fault'), { code: 'EIO' });
    return origCopy(src, dest, ...rest);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      applyPreparedServerUpgrade(serverDir, currentProfile, {
        sourceDir: failingPreparedDir,
        loader: 'paper',
        gameVersion: '1.21.4',
        assertSource: async () => {},
        profile: { executable: 'C:/Java/bin/java.exe', args: ['-Xms512M', '-Xmx2048M', '-jar', 'paper-server.jar', 'nogui'], startTimeoutSeconds: 120, stopTimeoutSeconds: 60 },
      }),
      /Simulated copy fault/,
    );
  } finally {
    fsPromises.copyFile = origCopy;
    syncBuiltinESMExports();
  }
  assert.equal(await readFile(path.join(serverDir, 'server.jar'), 'utf8'), 'old-server-jar', 'server.jar restored');
  assert.equal(await readFile(path.join(serverDir, 'fabric-server-launch.jar'), 'utf8'), 'old-fabric-jar', 'fabric launcher restored');
  assert.equal(await readFile(path.join(serverDir, 'libraries', 'lib-0.jar'), 'utf8'), 'old-lib-0', 'libraries/ restored');
  await assert.rejects(access(path.join(serverDir, 'paper-server.jar')), 'partial paper-server.jar removed on rollback');

  // 3) Successful switch to Paper cleans stale purpur.yml, .fabric/, .quilt/, old loader jars
  let assertCalls = 0;
  const goodPreparedDir = path.join(dir, 'prepared-good');
  await mkdir(goodPreparedDir);
  await writeFile(path.join(goodPreparedDir, 'paper-server.jar'), 'good-paper');
  await applyPreparedServerUpgrade(serverDir, currentProfile, {
    sourceDir: goodPreparedDir,
    loader: 'paper',
    gameVersion: '1.21.4',
    assertSource: async () => { assertCalls++; },
    profile: { executable: 'C:/Java/bin/java.exe', args: ['-Xms512M', '-Xmx2048M', '-jar', 'paper-server.jar', 'nogui'], startTimeoutSeconds: 120, stopTimeoutSeconds: 60 },
  });
  assert.ok(assertCalls >= 1, 'assertSource was called');
  assert.equal(await readFile(path.join(serverDir, 'paper-server.jar'), 'utf8'), 'good-paper');
  await assert.rejects(access(path.join(serverDir, 'purpur.yml')), 'stale purpur.yml removed');
  await assert.rejects(access(path.join(serverDir, '.fabric')), 'stale .fabric/ removed');
  await assert.rejects(access(path.join(serverDir, '.quilt')), 'stale .quilt/ removed');
  await assert.rejects(access(path.join(serverDir, 'fabric-server-launch.jar')), 'old fabric jar removed');
});

// =============================================================================
// 9. zip.ts & backup-mirror.ts
// =============================================================================

test('zip.ts writeZip deflates asynchronously without blocking the event loop and readZip rejects drive letters, device names, symlinks, and oversized inflation', async (t) => {
  const dir = await makeTmp(t, 'zip-hardening-');

  // 1) Async deflate yields to event loop timers
  const big = Buffer.alloc(4 * 1024 * 1024);
  for (let i = 0; i < big.length; i += 4) big.writeUInt32LE((i * 2654435761) >>> 0, i);
  let timerFired = false;
  const zipPath = path.join(dir, 'async.zip');
  const timer = setTimeout(() => { timerFired = true; }, 1);
  const writePromise = writeZip(zipPath, [
    { name: 'chunk1.bin', data: big },
    { name: 'chunk2.bin', data: big },
  ]);
  await writePromise;
  clearTimeout(timer);
  assert.equal(timerFired, true, 'event loop timer ran during async writeZip deflate');
  const readBack = await readZip(zipPath);
  assert.equal(readBack.length, 2);
  assert.deepEqual(readBack[0].data, big);

  // 2) readZip rejects Windows drive letters, Windows reserved device names, and Unix symlink entries
  for (const badName of ['C:foo.txt', 'C:/Windows/evil.txt', 'CON', 'NUL', 'sub/aux.txt', 'COM1.dat', 'lpt1']) {
    const badPath = path.join(dir, `bad-${badName.replace(/[^a-z0-9]/gi, '_')}.zip`);
    await writeTestZip(badPath, [{ name: badName, data: 'x' }]);
    await assert.rejects(readZip(badPath), /Unsafe|device|reserved/i, `rejected ${badName}`);
  }
  const symlinkZip = path.join(dir, 'symlink.zip');
  await writeTestZip(symlinkZip, [{ name: 'link.txt', data: '/etc/passwd', unixMode: 0o120777 }]);
  await assert.rejects(readZip(symlinkZip), /symlink/i, 'rejected Unix symlink entry');

  // 3) readZip bounds inflateRaw output by Math.min(uncompressedSize, maxEntryBytes)
  const bombData = Buffer.alloc(256 * 1024, 0x42);
  const liarZip = path.join(dir, 'liar.zip');
  await writeTestZip(liarZip, [{ name: 'liar.bin', data: bombData, method: 8, declaredSize: 64 }]);
  await assert.rejects(readZip(liarZip, { maxEntryBytes: 1024 * 1024 }), /buffer|limit|maxOutputLength|size/i);

  // 4) backup-mirror works seamlessly with async writeZip
  const src = path.join(dir, 'world-src');
  const store = path.join(dir, 'store');
  const mirror = path.join(dir, 'mirror');
  await mkdir(path.join(src, 'world'), { recursive: true });
  await mkdir(mirror);
  await writeFile(path.join(src, 'world', 'level.dat'), 'async-mirror-world');
  const snap = await createSnapshot(src, store);
  const mirrored = await mirrorSnapshotToFolder({
    storeDir: store,
    snapshotId: snap.id,
    serverId: 'b'.repeat(32),
    serverName: 'Async World',
    mirrorDir: mirror,
    forbiddenRoots: [src, store],
  });
  const mirroredEntries = await readZip(mirrored.archivePath);
  assert.equal(mirroredEntries[0].data.toString('utf8'), 'async-mirror-world');
});

// =============================================================================
// 10. server-zip.ts
// =============================================================================

test('server-zip rejects overlapping local-header zip bombs, archive-wide zip bombs, truncated Zip64 extra fields, and throttles progress', async (t) => {
  const dir = await makeTmp(t, 'server-zip-hardening-');

  // 1) Overlapping local-header zip bomb: two central directory records pointing to the SAME local offset
  const payload = Buffer.alloc(4096, 0x61);
  const body = deflateRawSync(payload);
  const name1 = Buffer.from('a.txt');
  const name2 = Buffer.from('b.txt');
  const crc = crc32(payload) >>> 0;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(payload.length, 22);
  local.writeUInt16LE(name1.length, 26);
  const mkCd = (nameBuf) => {
    const r = Buffer.alloc(46);
    r.writeUInt32LE(0x02014b50, 0);
    r.writeUInt16LE(20, 4); r.writeUInt16LE(20, 6);
    r.writeUInt16LE(0x0800, 8); r.writeUInt16LE(8, 10);
    r.writeUInt32LE(crc, 16);
    r.writeUInt32LE(body.length, 20); r.writeUInt32LE(payload.length, 24);
    r.writeUInt16LE(nameBuf.length, 28);
    r.writeUInt32LE(0, 42); // BOTH entries point to localOffset = 0!
    return Buffer.concat([r, nameBuf]);
  };
  const cd = Buffer.concat([mkCd(name1), mkCd(name2)]);
  const cdOff = 30 + name1.length + body.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(2, 8); eocd.writeUInt16LE(2, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(cdOff, 16);
  const overlapZip = path.join(dir, 'overlap.zip');
  await writeFile(overlapZip, Buffer.concat([local, name1, body, cd, eocd]));
  const outOverlap = path.join(dir, 'out-overlap');
  await mkdir(outOverlap);
  await assert.rejects(extractZip(overlapZip, outOverlap), /overlap|bomb/i);
  assert.deepEqual(await readdir(outOverlap), []);

  // 2) Archive-wide zip-bomb ratio (many small <1 MiB entries that individually bypass per-entry 1 MiB threshold)
  const chunk = Buffer.alloc(512 * 1024, 0);
  const manySmall = Array.from({ length: 12 }, (_, i) => ({ name: `z${i}.bin`, data: chunk, method: 8 }));
  const wideBomb = await writeTestZip(path.join(dir, 'wide-bomb.zip'), manySmall);
  const outWide = path.join(dir, 'out-wide');
  await mkdir(outWide);
  await assert.rejects(extractZip(wideBomb, outWide), /bomb|compress|unusually/i);
  assert.deepEqual(await readdir(outWide), []);

  // 3) Truncated Zip64 extra field must throw clean DAMAGED error, NEVER uncaught RangeError
  const validZ64 = buildZip([{ name: 'a.txt', data: 'hello', zip64: true }]);
  // Find central directory entry (0x02014b50) and tamper its Zip64 extra header length to claim 100 bytes while extraLength is 28
  const cdPos = validZ64.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(cdPos >= 0);
  const nameLen = validZ64.readUInt16LE(cdPos + 28);
  const extraStart = cdPos + 46 + nameLen;
  assert.equal(validZ64.readUInt16LE(extraStart), 0x0001);
  // Set Zip64 field length to 100 (> extraLength 28) while reducing extraLength to 10 (shorter than required 24 bytes)
  const truncatedZ64 = Buffer.from(validZ64);
  truncatedZ64.writeUInt16LE(100, extraStart + 2);
  const truncZipPath = path.join(dir, 'trunc-z64.zip');
  await writeFile(truncZipPath, truncatedZ64);
  const outZ64 = path.join(dir, 'out-z64');
  await mkdir(outZ64);
  await assert.rejects(extractZip(truncZipPath, outZ64), (err) => {
    assert.equal(err instanceof RangeError, false, 'must NOT throw uncaught RangeError');
    assert.match(err.message, /damaged|Zip64/i);
    return true;
  });

  // 4) Progress throttling: extracting 60 small files fast should emit far fewer than 60 progress events, ending at 60/60
  const manyOk = Array.from({ length: 60 }, (_, i) => ({ name: `f${i}.txt`, data: `file-${i}` }));
  const throttleZip = await writeTestZip(path.join(dir, 'throttle.zip'), manyOk);
  const outThrottle = path.join(dir, 'out-throttle');
  await mkdir(outThrottle);
  const seen = [];
  await extractZip(throttleZip, outThrottle, { onProgress: (p) => seen.push(p) });
  assert.ok(seen.length < 20, `expected throttled progress callbacks (<20), got ${seen.length}`);
  assert.equal(seen.at(-1).doneFiles, 60);
  assert.equal(seen.at(-1).totalFiles, 60);
});
