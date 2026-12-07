import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { javaProbeFixture } from './java-probe-fixture.mjs';
import {
  DEFAULT_BACKUP_RETENTION, RECOMMENDED_BACKUP_RETENTION, MIN_BACKUP_RETENTION, MAX_BACKUP_RETENTION,
  defaultHostingPrefs, defaultServerHostingPrefs, isValidMirrorPath, readHostingPrefs, writeHostingPrefs,
  validateServerHostingPrefs, validateServerHostingPrefsPatch,
} from '../dist/src/core/hosting-prefs.js';
import {
  isCrashReportFilename, diagnoseCrashText, diagnoseConsoleLines, listCrashReports, readCrashReport,
} from '../dist/src/core/crash-reports.js';
import { safeMirrorSlug, validateMirrorDir } from '../dist/src/core/backup-mirror.js';
import {
  ROUTINE_PLAYER_ACTIONS, OPERATOR_PLAYER_ACTIONS, buildRoutinePlayerCommand, buildOperatorPlayerCommand,
  isRoutinePlayerAction, isOperatorPlayerAction, readServerPlayerLists, requiresPlayerName,
} from '../dist/src/core/player-admin.js';
import { TickHealthTracker } from '../dist/src/core/tick-health.js';
import {
  computeNextScheduleRun, createSchedule, validDailyTime, validateScheduleInput,
} from '../dist/src/core/server-scheduler.js';
import { readZip, writeZip } from '../dist/src/core/zip.js';
import { exportClientMrpack, inspectMrpack, parseMrpackArchive, populateServerDirFromMrpack } from '../dist/src/core/mrpack.js';
import { applyPreparedServerUpgrade, previewServerUpgrade } from '../dist/src/core/server-upgrade.js';
import { validateLaunchProfile } from '../dist/src/core/saved-state.js';
import { modsDirectory, serverExtensionsDirName } from '../dist/src/core/mods.js';
import { compatibleModrinthLoaders, isPluginLoader } from '../dist/src/core/modrinth.js';
import { writeModIndex, readModIndex } from '../dist/src/core/mod-index.js';
import { ServerSetupClient } from '../dist/src/core/server-setup.js';

const scratch = process.env.TMPDIR;
assert.ok(scratch, 'Tests require TMPDIR');

async function makeTmp(t, prefix = 'seedhost-qol-core-') {
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(path.join(scratch, prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const digest = (buf, alg = 'sha256') => createHash(alg).update(buf).digest('hex');

test('hosting-prefs defaults, validation, atomic persistence, and symlink refusal', async (t) => {
  assert.equal(DEFAULT_BACKUP_RETENTION, 1);
  assert.equal(RECOMMENDED_BACKUP_RETENTION, 3);
  assert.equal(MAX_BACKUP_RETENTION, 3, 'hard 3-backup product cap');
  const def = defaultServerHostingPrefs();
  assert.equal(def.protectManualBackups, false);
  assert.equal(def.autoStart, false);
  assert.equal(def.autoRestartOnCrash, true, 'crash auto-restart is on by default');
  assert.deepEqual(def.releasedSnapshots, []);
  assert.equal(isValidMirrorPath('relative/path'), false);
  assert.equal(isValidMirrorPath(path.resolve(scratch, 'mirror')), true);

  assert.throws(() => validateServerHostingPrefs({ backupRetentionCount: MIN_BACKUP_RETENTION - 1 }));
  assert.throws(() => validateServerHostingPrefs({ backupRetentionCount: MAX_BACKUP_RETENTION + 1 }));
  assert.throws(() => validateServerHostingPrefs({ unknownKey: true }));
  assert.throws(() => validateServerHostingPrefsPatch({}));
  assert.throws(() => validateServerHostingPrefsPatch({ backupMirrorDir: 'not-abs' }));

  const dir = await makeTmp(t);
  const initial = await readHostingPrefs(dir);
  assert.deepEqual(initial, defaultHostingPrefs());

  const serverId = 'a'.repeat(32);
  const snapId = 'b'.repeat(64);
  const mirrorPath = path.join(dir, 'external-backups');
  await writeHostingPrefs(dir, {
    version: 1,
    startMinimizedToTray: true,
    servers: {
      [serverId]: {
        ...def,
        autoStart: true,
        autoRestartOnCrash: true,
        backupRetentionCount: 3,
        protectManualBackups: true,
        pinnedSnapshots: [snapId],
        manualSnapshots: [snapId],
        backupMirrorDir: mirrorPath,
      },
    },
  });
  const loaded = await readHostingPrefs(dir);
  assert.equal(loaded.startMinimizedToTray, true);
  assert.equal(loaded.servers[serverId].backupRetentionCount, 3);
  assert.throws(() => validateServerHostingPrefs({ pinnedSnapshots: ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64)] }), /snapshot/i, 'at most 2 pins');

  // A preferences file from an earlier preview build (10 backups, 3 pins) still loads, folded into the cap.
  const legacyDir = path.join(dir, 'legacy-root');
  await mkdir(legacyDir);
  const pins = ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64)];
  await writeFile(path.join(legacyDir, 'hosting-preferences.json'), JSON.stringify({ version: 1, startMinimizedToTray: false, servers: { [serverId]: { backupRetentionCount: 10, pinnedSnapshots: pins } } }));
  const legacy = (await readHostingPrefs(legacyDir)).servers[serverId];
  assert.equal(legacy.backupRetentionCount, 3);
  assert.deepEqual(legacy.pinnedSnapshots, pins.slice(-2));
  assert.deepEqual(legacy.releasedSnapshots, pins.slice(0, 1), 'the dropped pin becomes an ordinary cleanup candidate');
  assert.equal(legacy.autoRestartOnCrash, true);
  assert.deepEqual(loaded.servers[serverId].pinnedSnapshots, [snapId]);
  assert.equal(loaded.servers[serverId].backupMirrorDir, mirrorPath);

  // Refuse non-file / symlinked hosting-preferences.json
  const badDir = path.join(dir, 'dir-as-file-root');
  await mkdir(path.join(badDir, 'hosting-preferences.json'), { recursive: true });
  await assert.rejects(readHostingPrefs(badDir));
  const outside = path.join(dir, 'outside.json');
  await writeFile(outside, '{}');
  const linkDir = path.join(dir, 'linked-root');
  await mkdir(linkDir);
  try {
    await symlink(outside, path.join(linkDir, 'hosting-preferences.json'));
    await assert.rejects(readHostingPrefs(linkDir), /ordinary/i);
  } catch (err) {
    if (err?.code !== 'EPERM' && err?.code !== 'EACCES') throw err;
  }
});

test('crash-reports classifies all major Minecraft crash categories and reads crash-reports safely', async (t) => {
  assert.equal(isCrashReportFilename('crash-2026-12-07_12.00.00-server.txt'), true);
  assert.equal(isCrashReportFilename('../secret.txt'), false);
  assert.equal(isCrashReportFilename('sub/crash.txt'), false);
  assert.equal(isCrashReportFilename('crash.log'), false);

  assert.equal(diagnoseCrashText('java.lang.OutOfMemoryError: Java heap space').category, 'oom');
  assert.equal(diagnoseCrashText('UnsupportedClassVersionError: compiled by a more recent version of the Java Runtime (class file version 65.0)').category, 'java-version');
  assert.equal(diagnoseCrashText('**** FAILED TO BIND TO PORT! java.net.BindException: Address already in use').category, 'port-conflict');
  assert.equal(diagnoseCrashText('Description: Watching Server\nA single server tick took 60.00 seconds').category, 'watchdog');
  assert.equal(diagnoseCrashText('Corrupt chunk / RegionFile / level.dat failed to load').category, 'world-corrupt');
  const modCrash = diagnoseCrashText("Description: Exception in server tick loop\nMixin apply for mod sodium failed\nSuspected Mods: Sodium, Lithium");
  assert.equal(modCrash.category, 'mod-conflict');
  assert.ok(modCrash.suspectedMods.some((m) => /sodium/i.test(m)));
  assert.equal(diagnoseCrashText('Something completely generic without a signature').category, 'unknown');

  const fromConsole = diagnoseConsoleLines(['[Server thread/INFO]: Starting', 'java.lang.OutOfMemoryError: Metaspace']);
  assert.equal(fromConsole?.category, 'oom');

  const serverDir = await makeTmp(t);
  const crashDir = path.join(serverDir, 'crash-reports');
  await mkdir(crashDir);
  await writeFile(path.join(crashDir, 'crash-2026-12-07_10.00.00-server.txt'), '---- Minecraft Crash Report ----\nDescription: Watching Server\nA single server tick took 62.00 seconds\n');
  await writeFile(path.join(crashDir, 'ignore.log'), 'not a txt report');
  const list = await listCrashReports(serverDir);
  assert.equal(list.length, 1);
  assert.equal(list[0].category, 'watchdog');
  const detail = await readCrashReport(serverDir, list[0].filename);
  assert.match(detail.text, /Watching Server/);
  await assert.rejects(readCrashReport(serverDir, '../eula.txt'), /Invalid crash report/i);
});

test('backup-mirror validates slug and forbids profile/server nesting and symlinks', async (t) => {
  assert.equal(safeMirrorSlug('My Cool World!! 1.21'), 'My-Cool-World-1.21');
  assert.equal(safeMirrorSlug('   '), 'seedhost-world');
  const dir = await makeTmp(t);
  const profileRoot = path.join(dir, 'profile');
  const insideProfile = path.join(profileRoot, 'nested');
  const external = path.join(dir, 'onedrive-backups');
  const linked = path.join(dir, 'linked-mirror');
  await mkdir(insideProfile, { recursive: true });
  await mkdir(external, { recursive: true });
  await symlink(external, linked, process.platform === 'win32' ? 'junction' : 'dir');

  await assert.rejects(validateMirrorDir(insideProfile, [profileRoot]), /outside SeedHost/i);
  await assert.rejects(validateMirrorDir(dir, [profileRoot]), /outside SeedHost/i);
  await assert.rejects(validateMirrorDir(linked, [profileRoot]), /ordinary directory|symlink/i);
  const ok = await validateMirrorDir(external, [profileRoot]);
  assert.ok(ok.toLowerCase().endsWith('onedrive-backups'));
});

test('player-admin separates routine actions from privileged operator actions and reads JSON lists safely', async (t) => {
  assert.equal(ROUTINE_PLAYER_ACTIONS.length, 11);
  assert.deepEqual([...OPERATOR_PLAYER_ACTIONS], ['op', 'deop']);
  assert.equal(isRoutinePlayerAction('ban'), true);
  assert.equal(isRoutinePlayerAction('op'), false);
  assert.equal(isOperatorPlayerAction('op'), true);
  assert.equal(requiresPlayerName('whitelist-on'), false);
  assert.equal(requiresPlayerName('whitelist-off'), false);
  assert.equal(requiresPlayerName('ban'), true);

  assert.equal(buildRoutinePlayerCommand('ban', 'Alex_01'), 'ban Alex_01');
  assert.equal(buildRoutinePlayerCommand('pardon', 'Alex_01'), 'pardon Alex_01');
  assert.equal(buildRoutinePlayerCommand('whitelist-on', ''), 'whitelist on');
  assert.equal(buildRoutinePlayerCommand('whitelist-off', ''), 'whitelist off');
  assert.equal(buildRoutinePlayerCommand('gamemode-creative', 'Alex_01'), 'gamemode creative Alex_01');
  assert.throws(() => buildRoutinePlayerCommand('ban', 'bad name!'));
  assert.equal(buildOperatorPlayerCommand('op', 'Alex_01'), 'op Alex_01');
  assert.equal(buildOperatorPlayerCommand('deop', 'Alex_01'), 'deop Alex_01');
  assert.throws(() => buildOperatorPlayerCommand('kick', 'Alex_01'));

  const serverDir = await makeTmp(t);
  await writeFile(path.join(serverDir, 'whitelist.json'), JSON.stringify([{ uuid: 'u1', name: 'Alice' }]));
  await writeFile(path.join(serverDir, 'ops.json'), JSON.stringify([{ uuid: 'u2', name: 'AdminOne', level: 4, bypassesPlayerLimit: true }]));
  await writeFile(path.join(serverDir, 'banned-players.json'), JSON.stringify([{ uuid: 'u3', name: 'Griefer', reason: 'TNT' }]));
  const lists = await readServerPlayerLists(serverDir);
  assert.deepEqual(lists.whitelist, [{ name: 'Alice', uuid: 'u1' }]);
  assert.deepEqual(lists.ops, [{ name: 'AdminOne', uuid: 'u2', level: 4, bypassesPlayerLimit: true }]);
  assert.equal(lists.banned[0].name, 'Griefer');
  assert.equal(lists.banned[0].reason, 'TNT');
});

test('TickHealthTracker parses Paper /tps, Vanilla /tick query, Spark/Carpet, and overload warnings', () => {
  const tracker = new TickHealthTracker();
  const t0 = 1_700_000_000_000;
  assert.equal(tracker.snapshot(false, t0).status, 'offline');

  tracker.ingestLine('§aTPS from last 1m, 5m, 15m: *20.0, *19.9, *19.8', t0);
  let sample = tracker.snapshot(true, t0 + 1000);
  assert.equal(sample.status, 'healthy');
  assert.equal(sample.tps1m, 20);
  assert.equal(sample.tps15m, 19.8);

  tracker.ingestLine('Average time per tick: 62.5ms', t0 + 2000);
  sample = tracker.snapshot(true, t0 + 2500);
  assert.equal(sample.mspt, 62.5);
  assert.equal(sample.tps1m, 16);
  assert.equal(sample.status, 'lagging');

  tracker.ingestLine("[Server thread/WARN]: Can't keep up! Is the server overloaded? Running 6200ms or 124 ticks behind", t0 + 3000);
  sample = tracker.snapshot(true, t0 + 3500);
  assert.equal(sample.status, 'overloaded');
  assert.equal(sample.overloadCount5m, 1);
  assert.equal(sample.lastOverloadMs, 6200);

  tracker.reset();
  tracker.ingestLine('TPS: 19.5 MSPT: 18.4', t0 + 4000);
  sample = tracker.snapshot(true, t0 + 4500);
  assert.equal(sample.status, 'healthy');
  assert.equal(sample.tps1m, 19.5);
  assert.equal(sample.mspt, 18.4);
});

test('server-scheduler supports restart with warnSeconds and HH:MM dailyTime', () => {
  assert.equal(validDailyTime('04:00'), true);
  assert.equal(validDailyTime('23:59'), true);
  assert.equal(validDailyTime('24:00'), false);
  assert.equal(validDailyTime('4:00'), false);

  const valid = validateScheduleInput({
    name: 'Nightly restart',
    action: 'restart',
    intervalMinutes: 1440,
    dailyTime: '04:00',
    warnSeconds: 60,
    enabled: true,
  });
  assert.equal(valid.action, 'restart');
  assert.equal(valid.dailyTime, '04:00');
  assert.equal(valid.warnSeconds, 60);

  // warnSeconds rejected on backup/command; start still rejected
  assert.throws(() => validateScheduleInput({ name: 'Bad', action: 'backup', intervalMinutes: 30, warnSeconds: 60, enabled: true }));
  assert.throws(() => validateScheduleInput({ name: 'Bad', action: 'start', intervalMinutes: 30, enabled: true }));

  const morning = new Date(2026, 11, 7, 3, 30, 0, 0).getTime();
  const sameDay = computeNextScheduleRun({ intervalMinutes: 1440, dailyTime: '04:00' }, morning);
  assert.equal(new Date(sameDay).getDate(), 7);
  assert.equal(new Date(sameDay).getHours(), 4);

  const after = new Date(2026, 11, 7, 4, 5, 0, 0).getTime();
  const nextDay = computeNextScheduleRun({ intervalMinutes: 1440, dailyTime: '04:00' }, after);
  assert.equal(new Date(nextDay).getDate(), 8);
  assert.equal(new Date(nextDay).getHours(), 4);

  const sched = createSchedule('a'.repeat(32), valid, morning);
  assert.equal(sched.nextRunAt, sameDay);
});

test('zip readZip round-trips writeZip and rejects corrupted CRC', async (t) => {
  const dir = await makeTmp(t);
  const zipPath = path.join(dir, 'sample.zip');
  const payload = Buffer.from('hello seedhost zip roundtrip '.repeat(50));
  const jsonText = JSON.stringify({ ok: true });
  await writeZip(zipPath, [
    { name: 'hello.txt', data: payload },
    { name: 'nested/info.json', data: Buffer.from(jsonText) },
  ]);
  const entries = await readZip(zipPath);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, 'hello.txt');
  assert.deepEqual(entries[0].data, payload);
  assert.equal(entries[1].name, 'nested/info.json');
  assert.equal(entries[1].data.toString('utf8'), jsonText);

  // Corrupt one byte inside the stored/compressed stream to verify CRC check fails
  const raw = await readFile(zipPath);
  raw[40] ^= 0xff;
  const badPath = path.join(dir, 'corrupt.zip');
  await writeFile(badPath, raw);
  await assert.rejects(readZip(badPath));
});

test('mrpack inspect, populateServerDirFromMrpack, checksum validation, and exportClientMrpack', async (t) => {
  const dir = await makeTmp(t);
  const serverModBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('server-mod-jar')]);
  const clientModBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('client-mod-jar')]);
  const httpServer = createServer((req, res) => {
    if (req.url === '/server-mod.jar') return res.end(serverModBytes);
    if (req.url === '/client-mod.jar') return res.end(clientModBytes);
    if (req.url === '/tampered.jar') return res.end(Buffer.from('corrupted-bytes'));
    res.statusCode = 404;
    res.end('not found');
  });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${httpServer.address().port}`;
  t.after(() => { httpServer.closeAllConnections(); return new Promise((resolve) => httpServer.close(resolve)); });

  const mrpackPath = path.join(dir, 'sample.mrpack');
  const index = {
    formatVersion: 1,
    game: 'minecraft',
    versionId: '1.2.0',
    name: 'Cozy Pack',
    summary: 'A cozy Fabric pack',
    dependencies: { minecraft: '1.21.1', 'fabric-loader': '0.16.9' },
    files: [
      {
        path: 'mods/lithium.jar',
        hashes: { sha512: digest(serverModBytes, 'sha512') },
        env: { client: 'optional', server: 'required' },
        downloads: [`${origin}/server-mod.jar`],
        fileSize: serverModBytes.length,
      },
      {
        path: 'mods/iris.jar',
        hashes: { sha512: digest(clientModBytes, 'sha512') },
        env: { client: 'required', server: 'unsupported' },
        downloads: [`${origin}/client-mod.jar`],
        fileSize: clientModBytes.length,
      },
    ],
  };
  await writeZip(mrpackPath, [
    { name: 'modrinth.index.json', data: Buffer.from(JSON.stringify(index)) },
    { name: 'overrides/config/pack.toml', data: Buffer.from('enabled = true\n') },
    { name: 'overrides/eula.txt', data: Buffer.from('eula=true\n') },
  ]);

  const inspection = await inspectMrpack(mrpackPath);
  assert.equal(inspection.name, 'Cozy Pack');
  assert.equal(inspection.loader, 'fabric');
  assert.equal(inspection.gameVersion, '1.21.1');
  assert.equal(inspection.serverFileCount, 1);
  assert.equal(inspection.clientOnlyFileCount, 1);
  assert.equal(inspection.overrideCount, 1); // reserved eula.txt skipped

  const serverDir = path.join(dir, 'server');
  await mkdir(serverDir);
  const parsed = await parseMrpackArchive(mrpackPath);
  const populated = await populateServerDirFromMrpack(parsed, serverDir, { testOrigin: origin });
  assert.deepEqual(populated, { serverFiles: 1, clientMods: 1, overridesApplied: 1 });
  assert.deepEqual(await readFile(path.join(serverDir, 'mods', 'lithium.jar')), serverModBytes);
  assert.deepEqual(await readFile(path.join(serverDir, 'seedhost-client-mods', 'iris.jar')), clientModBytes);
  assert.equal(await readFile(path.join(serverDir, 'config', 'pack.toml'), 'utf8'), 'enabled = true\n');
  await assert.rejects(readFile(path.join(serverDir, 'eula.txt')));

  // Checksum tamper must fail
  const badPackPath = path.join(dir, 'tampered.mrpack');
  const badIndex = { ...index, files: [{ ...index.files[0], downloads: [`${origin}/tampered.jar`] }] };
  await writeZip(badPackPath, [{ name: 'modrinth.index.json', data: Buffer.from(JSON.stringify(badIndex)) }]);
  await assert.rejects(
    populateServerDirFromMrpack(await parseMrpackArchive(badPackPath), path.join(dir, 'bad-srv'), { testOrigin: origin }),
    /checksum|size|failed/i,
  );

  // Export client .mrpack
  await writeModIndex(serverDir, { version: 1, target: { loader: 'fabric', gameVersion: '1.21.1' }, mods: [] });
  const exportPath = path.join(dir, 'exported-client.mrpack');
  const exported = await exportClientMrpack(serverDir, exportPath, { serverName: 'Cozy World' });
  assert.equal(exported.mods, 2);
  assert.equal(exported.overrideMods, 2);
  const exportedEntries = await readZip(exportPath);
  assert.ok(exportedEntries.some((e) => e.name === 'modrinth.index.json'));
  assert.ok(exportedEntries.some((e) => e.name === 'overrides/mods/lithium.jar'));
  assert.ok(exportedEntries.some((e) => e.name === 'overrides/mods/iris.jar'));

  // Paper servers reject client .mrpack export
  const paperDir = path.join(dir, 'paper-srv');
  await mkdir(path.join(paperDir, 'plugins'), { recursive: true });
  await writeModIndex(paperDir, { version: 1, target: { loader: 'paper', gameVersion: '1.21.1' }, mods: [] });
  await assert.rejects(exportClientMrpack(paperDir, path.join(dir, 'paper.mrpack'), { serverName: 'Paper' }), /Paper\/Purpur/i);
});

test('Paper/Purpur plugins directory routing, Modrinth loader mapping, and NeoForge/Forge @libraries launch profile', () => {
  assert.equal(serverExtensionsDirName('paper'), 'plugins');
  assert.equal(serverExtensionsDirName('purpur'), 'plugins');
  assert.equal(serverExtensionsDirName('fabric'), 'mods');
  assert.equal(isPluginLoader('paper'), true);
  assert.equal(isPluginLoader('purpur'), true);
  assert.equal(isPluginLoader('neoforge'), false);
  assert.deepEqual(compatibleModrinthLoaders('paper'), ['paper', 'spigot', 'bukkit']);
  assert.deepEqual(compatibleModrinthLoaders('purpur'), ['purpur', 'paper', 'spigot', 'bukkit']);
  assert.ok(modsDirectory('C:/srv', 'server', 'paper').endsWith('plugins'));
  assert.ok(modsDirectory('C:/srv', 'server', 'fabric').endsWith('mods'));

  const nfProfile = validateLaunchProfile({
    executable: 'C:/Java/bin/java.exe',
    args: ['-Xms512M', '-Xmx4096M', '@libraries/net/neoforged/neoforge/21.1.99/win_args.txt', 'nogui'],
  });
  assert.equal(nfProfile.args[2], '@libraries/net/neoforged/neoforge/21.1.99/win_args.txt');
});

test('ServerSetupClient prepares Paper (Fill v3 SHA-256) and Purpur (v2 MD5) with integrity checks', async (t) => {
  const dir = await makeTmp(t);
  const paperJar = Buffer.from('PK fake paper server jar bytes');
  const purpurJar = Buffer.from('PK fake purpur server jar bytes');
  let tamperPurpur = false;
  const requests = [];
  let origin = '';
  const httpServer = createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/mc/game/version_manifest_v2.json') {
      const versionMeta = JSON.stringify({ id: '1.21.1', javaVersion: { majorVersion: 21 }, downloads: { server: { url: `${origin}/mojang-server.jar`, size: 4, sha1: digest('1234', 'sha1') } } });
      return res.end(JSON.stringify({ latest: { release: '1.21.1' }, versions: [{ id: '1.21.1', type: 'release', url: `${origin}/version.json`, sha1: digest(versionMeta, 'sha1') }] }));
    }
    if (req.url === '/version.json') {
      return res.end(JSON.stringify({ id: '1.21.1', javaVersion: { majorVersion: 21 }, downloads: { server: { url: `${origin}/mojang-server.jar`, size: 4, sha1: digest('1234', 'sha1') } } }));
    }
    if (req.url === '/v3/projects/paper/versions/1.21.1/builds') {
      return res.end(JSON.stringify([{
        id: 132,
        channel: 'STABLE',
        downloads: {
          'server:default': {
            url: `${origin}/paper-1.21.1-132.jar`,
            size: paperJar.length,
            checksums: { sha256: digest(paperJar, 'sha256') },
          },
        },
      }]));
    }
    if (req.url === '/paper-1.21.1-132.jar') return res.end(paperJar);
    if (req.url === '/v2/purpur/1.21.1/latest') {
      return res.end(JSON.stringify({ build: '2329', md5: digest(purpurJar, 'md5') }));
    }
    if (req.url === '/v2/purpur/1.21.1/2329/download') {
      return res.end(tamperPurpur ? Buffer.from('corrupt-purpur') : purpurJar);
    }
    res.statusCode = 404;
    res.end('not found');
  });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${httpServer.address().port}`;
  t.after(() => { httpServer.closeAllConnections(); return new Promise((resolve) => httpServer.close(resolve)); });

  const javaExe = await javaProbeFixture(dir, { executable: path.join(dir, 'java' + (process.platform === 'win32' ? '.exe' : '')), version: '21.0.4', server: false });
  const staging = path.join(dir, 'staging');
  await mkdir(staging);
  const client = new ServerSetupClient({ testOnly: { origin } });

  const paperPrepared = await client.prepare(staging, { name: 'Paper World', loader: 'paper', gameVersion: '1.21.1', javaExecutable: javaExe, memoryMiB: 2048, eulaAccepted: true });
  assert.equal(paperPrepared.loader, 'paper');
  assert.ok(paperPrepared.profile.args.includes('paper-server.jar'));
  assert.deepEqual(await readFile(path.join(paperPrepared.sourceDir, 'paper-server.jar')), paperJar);
  assert.ok(!requests.includes('/mojang-server.jar'), 'Paper must not download Mojang server.jar');

  const purpurPrepared = await client.prepare(staging, { name: 'Purpur World', loader: 'purpur', gameVersion: '1.21.1', javaExecutable: javaExe, memoryMiB: 2048, eulaAccepted: true });
  assert.equal(purpurPrepared.loader, 'purpur');
  assert.ok(purpurPrepared.profile.args.includes('purpur-server.jar'));
  assert.deepEqual(await readFile(path.join(purpurPrepared.sourceDir, 'purpur-server.jar')), purpurJar);

  tamperPurpur = true;
  await assert.rejects(
    client.prepare(staging, { name: 'Bad Purpur', loader: 'purpur', gameVersion: '1.21.1', javaExecutable: javaExe, memoryMiB: 2048, eulaAccepted: true }),
    /MD5 mismatch/i,
  );
});

test('server-upgrade previews mod compatibility and swaps binaries while preserving world & RAM', async (t) => {
  const dir = await makeTmp(t);
  const serverDir = path.join(dir, 'server');
  await mkdir(path.join(serverDir, 'mods'), { recursive: true });
  await mkdir(path.join(serverDir, 'world'), { recursive: true });
  const jarA = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('mod-a')]);
  const jarB = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('mod-b')]);
  const jarC = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('mod-c')]);
  const jarM = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('mod-manual')]);
  await writeFile(path.join(serverDir, 'mods', 'compat.jar'), jarA);
  await writeFile(path.join(serverDir, 'mods', 'upgradable.jar'), jarB);
  await writeFile(path.join(serverDir, 'mods', 'incompat.jar'), jarC);
  await writeFile(path.join(serverDir, 'mods', 'manual.jar'), jarM);
  await writeFile(path.join(serverDir, 'fabric-server-launch.jar'), 'old-launcher');
  await writeFile(path.join(serverDir, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(serverDir, 'server.properties'), 'motd=KeepMe\n');
  await writeFile(path.join(serverDir, 'world', 'level.dat'), 'precious-world');

  await writeModIndex(serverDir, {
    version: 1,
    target: { loader: 'fabric', gameVersion: '1.21.1' },
    mods: [
      { kind: 'server', name: 'compat.jar', source: { provider: 'modrinth', projectId: 'proj-a', versionId: 'ver-same', versionNumber: '1.0', title: 'Mod A', slug: 'mod-a', sha512: digest(jarA, 'sha512'), loader: 'fabric', gameVersion: '1.21.1' } },
      { kind: 'server', name: 'upgradable.jar', source: { provider: 'modrinth', projectId: 'proj-b', versionId: 'ver-old', versionNumber: '1.0', title: 'Mod B', slug: 'mod-b', sha512: digest(jarB, 'sha512'), loader: 'fabric', gameVersion: '1.21.1' } },
      { kind: 'server', name: 'incompat.jar', source: { provider: 'modrinth', projectId: 'proj-c', versionId: 'ver-c', versionNumber: '1.0', title: 'Mod C', slug: 'mod-c', sha512: digest(jarC, 'sha512'), loader: 'fabric', gameVersion: '1.21.1' } },
    ],
  });

  const stubClient = {
    async versionsFromHashes() { return {}; },
    async compatibleVersion(projectId) {
      if (projectId === 'proj-a') return { id: 'ver-same', versionNumber: '1.0' };
      if (projectId === 'proj-b') return { id: 'ver-new', versionNumber: '2.0' };
      throw new Error('No compatible version for 1.21.4');
    },
  };

  const preview = await previewServerUpgrade(serverDir, stubClient, { targetGameVersion: '1.21.4' });
  assert.equal(preview.compatibleCount, 1);
  assert.equal(preview.upgradableCount, 1);
  assert.equal(preview.incompatibleCount, 1);
  assert.equal(preview.manualCount, 1);

  const vanillaPreview = await previewServerUpgrade(serverDir, stubClient, { targetGameVersion: '1.21.4', targetLoader: 'vanilla' });
  assert.equal(vanillaPreview.incompatibleCount, 4);

  const preparedDir = path.join(dir, 'prepared');
  await mkdir(preparedDir);
  await writeFile(path.join(preparedDir, 'paper-server.jar'), 'new-paper-jar');
  await writeFile(path.join(preparedDir, 'eula.txt'), 'eula=false\n');
  const nextProfile = await applyPreparedServerUpgrade(
    serverDir,
    { executable: 'C:/Java/bin/java.exe', args: ['-Xms1024M', '-Xmx4096M', '-jar', 'fabric-server-launch.jar', 'nogui'], startTimeoutSeconds: 180, stopTimeoutSeconds: 90 },
    {
      sourceDir: preparedDir,
      loader: 'paper',
      gameVersion: '1.21.4',
      profile: { executable: 'C:/Java/bin/java.exe', args: ['-Xms512M', '-Xmx2048M', '-jar', 'paper-server.jar', 'nogui'], startTimeoutSeconds: 120, stopTimeoutSeconds: 60 },
    },
  );
  assert.ok(nextProfile.args.includes('-Xmx4096M'));
  assert.ok(nextProfile.args.includes('-Xms1024M'));
  assert.ok(nextProfile.args.includes('paper-server.jar'));
  assert.equal(nextProfile.startTimeoutSeconds, 180);
  assert.equal(nextProfile.stopTimeoutSeconds, 90);
  await assert.rejects(readFile(path.join(serverDir, 'fabric-server-launch.jar')));
  assert.equal(await readFile(path.join(serverDir, 'paper-server.jar'), 'utf8'), 'new-paper-jar');
  assert.equal(await readFile(path.join(serverDir, 'eula.txt'), 'utf8'), 'eula=true\n');
  assert.equal(await readFile(path.join(serverDir, 'server.properties'), 'utf8'), 'motd=KeepMe\n');
  assert.equal(await readFile(path.join(serverDir, 'world', 'level.dat'), 'utf8'), 'precious-world');
  const nextIndex = await readModIndex(serverDir);
  assert.deepEqual(nextIndex.target, { loader: 'paper', gameVersion: '1.21.4' });
});
