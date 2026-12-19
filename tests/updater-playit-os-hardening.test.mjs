import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

import {
  APPLY_LINUX_SOURCE_UPDATE_SCRIPT,
  APPLY_LINUX_UPDATE_SCRIPT,
  APPLY_UPDATE_SCRIPT,
  Updater,
  selectUpdate,
} from '../dist/src/core/updater.js';
import { checkInstallFolder } from '../dist/src/core/install-folder-guard.js';
import {
  AGENT_OVER_LIMIT_HELP,
  PerServerPublicAddresses,
  PublicAddress,
  agentLogRefusal,
  playitSocketPath,
} from '../dist/src/core/public-address.js';
import { PlayitApiRefusal } from '../dist/src/core/playit-network.js';
import { PlayitCleanupJobs } from '../dist/src/core/playit-cleanup.js';
import { AddressHealthMonitor, checkPlayitAddress, groupHealthTargets } from '../dist/src/core/address-health.js';
import { ensureBedrockTunnel } from '../dist/src/core/bedrock-tunnel.js';
import {
  GEYSER_MODRINTH_PROJECT,
  GeyserDownloads,
  disableBedrock,
  enableBedrock,
  readBedrock,
  withBedrockPort,
} from '../dist/src/core/bedrock.js';
import { MOD_INSTALL_FENCE_FILE } from '../dist/src/core/mod-transaction.js';
import { writeModIndex } from '../dist/src/core/mod-index.js';
import { createPosixTarGz } from '../tools/posix-targz.mjs';
import { assertServerFileTransactionsComplete, recoverManagedServerFiles } from '../dist/src/core/server-file-recovery.js';
import { readManagedText, writeManagedText } from '../dist/src/core/server-files.js';
import * as posixWriter from '../dist/src/core/posix-server-writer.js';
import { windowsServerWrite } from '../dist/src/core/windows-server-writer.js';
import { ServerMetrics } from '../dist/src/core/server-metrics.js';
import * as hostStats from '../dist/src/core/host-stats.js';
import { jar, sha512, geyserFixture, modrinthFixture } from './bedrock-fixtures.mjs';

const scratch = process.env.TMPDIR || process.env.TEMP || process.env.TMP || path.resolve('.test-data');
const makeTmp = async (t, prefix) => {
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(path.join(scratch, prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => undefined));
  return dir;
};

const fakeVault = {
  encrypt: (v) => Buffer.from('enc:' + v, 'utf8'),
  decrypt: (v) => v.toString('utf8').slice(4),
};

function tarHeader(name, typeflag, linkname = '', size = 0) {
  const b = Buffer.alloc(512);
  b.write(name, 0, 'utf8');
  b.write('0000644\0', 100, 'ascii');
  b.write('0000000\0', 108, 'ascii');
  b.write('0000000\0', 116, 'ascii');
  b.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
  b.write('00000000000\0', 136, 'ascii');
  b.fill(0x20, 148, 156);
  b.write(typeflag, 156, 'ascii');
  if (linkname) b.write(linkname, 157, 'utf8');
  b.write('ustar\x0000', 257, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += b[i];
  b.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return b;
}

function makeSignedReleaseServer({ name, bytes, sha, sigBytes, tag = 'v1.0.5', includeSig = true }) {
  const server = createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    const checksumText = Buffer.from(`${sha}  ${name}\n`, 'utf8');
    if (req.url === '/repos/seedhost/seedhost/releases') {
      const assets = [
        { name, browser_download_url: `${base}/dl/${name}`, size: bytes.length },
        { name: 'SHA256SUMS.txt', browser_download_url: `${base}/dl/SHA256SUMS.txt`, size: checksumText.length },
      ];
      if (includeSig && sigBytes) {
        assets.push({ name: 'SHA256SUMS.txt.sig', browser_download_url: `${base}/dl/SHA256SUMS.txt.sig`, size: sigBytes.length });
      }
      const body = Buffer.from(JSON.stringify([{ tag_name: tag, draft: false, prerelease: false, published_at: '2026-12-18T00:00:00Z', body: 'signed', assets }]));
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length });
      return res.end(body);
    }
    if (req.url === `/dl/${name}`) {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length });
      return res.end(bytes);
    }
    if (req.url === '/dl/SHA256SUMS.txt') {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': checksumText.length });
      return res.end(checksumText);
    }
    if (req.url === '/dl/SHA256SUMS.txt.sig' && sigBytes) {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': sigBytes.length });
      return res.end(sigBytes);
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

// =========================================================================
// 1. Updater & install-folder-guard hardening
// =========================================================================

test('updater refuses non-loopback apiOrigin (even localhost and https remote hosts)', async (t) => {
  const root = await makeTmp(t, 'upd-origin-');
  for (const badOrigin of [
    'https://evil.example.com',
    'http://evil.example.com:8080',
    'http://localhost:8080',
    'http://127.0.0.2:8080',
    'http://user:pass@127.0.0.1:8080',
    'http://127.0.0.1:8080/?q=1',
  ]) {
    assert.throws(
      () => new Updater({ root, currentVersion: '1.0.4', packaged: false, platform: 'linux', arch: 'x64', apiOrigin: badOrigin }),
      /loopback/i,
      `must reject ${badOrigin}`,
    );
  }
  assert.doesNotThrow(() => new Updater({ root, currentVersion: '1.0.4', packaged: true, platform: 'linux', arch: 'x64', apiOrigin: 'http://127.0.0.1:12345' }));
  assert.doesNotThrow(() => new Updater({ root, currentVersion: '1.0.4', packaged: true, platform: 'linux', arch: 'x64', apiOrigin: 'http://[::1]:12345' }));
});

test('updater Ed25519 signature verification: valid passes, tampered and missing fail closed', async (t) => {
  const root = await makeTmp(t, 'upd-ed25519-');
  const payload = path.join(root, 'src', 'SeedHost-linux-x64');
  await mkdir(payload, { recursive: true });
  await writeFile(path.join(payload, 'SeedHost'), 'elf-binary');
  const tarGzPath = path.join(root, 'SeedHost-1.0.5-linux-x64.tar.gz');
  await createPosixTarGz(payload, 'SeedHost-linux-x64', tarGzPath);
  const bytes = await readFile(tarGzPath);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const checksumBytes = Buffer.from(`${sha}  SeedHost-1.0.5-linux-x64.tar.gz\n`, 'utf8');

  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const validSig = cryptoSign(null, checksumBytes, privateKey);

  // 1) Valid signature stages cleanly (and wipes stale files in staged/ before extracting).
  const okSrv = await makeSignedReleaseServer({ name: 'SeedHost-1.0.5-linux-x64.tar.gz', bytes, sha, sigBytes: validSig });
  t.after(() => new Promise((r) => okSrv.server.close(r)));
  const updatesDir = path.join(root, 'updates-ok');
  await mkdir(path.join(updatesDir, 'v1.0.5', 'staged'), { recursive: true });
  await writeFile(path.join(updatesDir, 'v1.0.5', 'staged', 'stale-leftover.txt'), 'old');

  const okUpdater = new Updater({
    root: updatesDir, currentVersion: '1.0.4', packaged: true, platform: 'linux', arch: 'x64',
    apiOrigin: okSrv.base, releasePublicKeyPem: publicKeyPem,
  });
  const checked = await okUpdater.check();
  assert.equal(checked.latest?.version, '1.0.5');
  const staged = await okUpdater.download();
  assert.equal(staged.staged?.version, '1.0.5');
  await assert.rejects(stat(path.join(updatesDir, 'v1.0.5', 'staged', 'stale-leftover.txt')), { code: 'ENOENT' });

  // 2) Tampered signature fails closed.
  const tamperedSig = Buffer.from(validSig);
  tamperedSig[0] ^= 0xff;
  const badSrv = await makeSignedReleaseServer({ name: 'SeedHost-1.0.5-linux-x64.tar.gz', bytes, sha, sigBytes: tamperedSig });
  t.after(() => new Promise((r) => badSrv.server.close(r)));
  const badUpdater = new Updater({
    root: path.join(root, 'updates-bad'), currentVersion: '1.0.4', packaged: true, platform: 'linux', arch: 'x64',
    apiOrigin: badSrv.base, releasePublicKeyPem: publicKeyPem,
  });
  await badUpdater.check();
  await assert.rejects(badUpdater.download(), /signature/i);
  assert.equal(badUpdater.status().staged, null);

  // 3) Missing signature asset fails closed when key is pinned.
  const noSigSrv = await makeSignedReleaseServer({ name: 'SeedHost-1.0.5-linux-x64.tar.gz', bytes, sha, includeSig: false });
  t.after(() => new Promise((r) => noSigSrv.server.close(r)));
  const noSigUpdater = new Updater({
    root: path.join(root, 'updates-nosig'), currentVersion: '1.0.4', packaged: true, platform: 'linux', arch: 'x64',
    apiOrigin: noSigSrv.base, releasePublicKeyPem: publicKeyPem,
  });
  await noSigUpdater.check();
  await assert.rejects(noSigUpdater.download(), /signature/i);
  assert.equal(noSigUpdater.status().staged, null);
});

test('updater prerelease channel discipline skips prereleases on stable >=1.0.0 builds unless allowPrerelease is true', () => {
  const asset = (v) => ({ name: `SeedHost-${v}-linux-x64.tar.gz`, browser_download_url: `https://github.com/seedhost/seedhost/releases/download/v${v}/SeedHost-${v}-linux-x64.tar.gz`, size: 100 });
  const releases = [
    { tag_name: 'v1.1.0-rc.1', draft: false, prerelease: true, assets: [asset('1.1.0-rc.1')] },
    { tag_name: 'v1.0.6-beta', draft: false, prerelease: false, assets: [asset('1.0.6-beta')] },
    { tag_name: 'v1.0.5', draft: false, prerelease: true, assets: [asset('1.0.5')] },
    { tag_name: 'v1.0.4', draft: false, prerelease: false, assets: [asset('1.0.4')] },
  ];
  // Stable 1.0.3 skips prerelease:true (1.0.5, 1.1.0-rc.1) and hyphenated prerelease (1.0.6-beta) -> picks 1.0.4.
  assert.equal(selectUpdate(releases, '1.0.3', 'linux', 'x64')?.version, '1.0.4');
  // Stable 1.0.4 sees nothing newer on stable channel.
  assert.equal(selectUpdate(releases, '1.0.4', 'linux', 'x64'), null);
  // Explicit allowPrerelease: true unlocks 1.1.0-rc.1.
  assert.equal(selectUpdate(releases, '1.0.4', 'linux', 'x64', { allowPrerelease: true })?.version, '1.1.0-rc.1');
  // Prerelease build 1.0.4-rc.1 still updates to 1.1.0-rc.1 by default, but allowPrerelease: false pins it to stable 1.0.4.
  assert.equal(selectUpdate(releases, '1.0.4-rc.1', 'linux', 'x64')?.version, '1.1.0-rc.1');
  assert.equal(selectUpdate(releases, '1.0.4-rc.1', 'linux', 'x64', { allowPrerelease: false })?.version, '1.0.4');
});

test('updater tar extraction rejects symlinks, hardlinks, and fifos before extracting', async (t) => {
  const root = await makeTmp(t, 'upd-symlink-');
  for (const [label, header] of [
    ['symlink', tarHeader('SeedHost-linux-x64/evil-link', '2', '/etc/passwd')],
    ['hardlink', tarHeader('SeedHost-linux-x64/evil-hard', '1', 'SeedHost-linux-x64/SeedHost')],
    ['fifo', tarHeader('SeedHost-linux-x64/evil-fifo', '6')],
  ]) {
    const fileData = Buffer.alloc(512);
    fileData.write('elf', 0, 'utf8');
    const badTarGz = gzipSync(Buffer.concat([
      tarHeader('SeedHost-linux-x64/SeedHost', '0', '', 3),
      fileData,
      header,
      Buffer.alloc(1024),
    ]));
    const sha = createHash('sha256').update(badTarGz).digest('hex');
    const srv = await makeSignedReleaseServer({ name: 'SeedHost-1.0.5-linux-x64.tar.gz', bytes: badTarGz, sha, includeSig: false });
    t.after(() => new Promise((r) => srv.server.close(r)));
    const updater = new Updater({ root: path.join(root, `upd-${label}`), currentVersion: '1.0.4', packaged: true, platform: 'linux', arch: 'x64', apiOrigin: srv.base });
    await updater.check();
    await assert.rejects(updater.download(), /link|special file|unsupported/i, `must reject ${label}`);
    assert.equal(updater.status().staged, null);
  }
});

test('updater apply scripts include atomic backup/rollback and private log support', () => {
  assert.match(APPLY_LINUX_UPDATE_SCRIPT, /staging=/, 'Linux apply always stages before swapping');
  assert.match(APPLY_LINUX_UPDATE_SCRIPT, /mv "\$target_real" "\$backup"/, 'Linux apply swaps atomically with backup');
  assert.match(APPLY_LINUX_SOURCE_UPDATE_SCRIPT, /DIST_BACKUP/, 'Linux source apply backs up dist');
  assert.match(APPLY_LINUX_SOURCE_UPDATE_SCRIPT, /NM_BACKUP/, 'Linux source apply backs up node_modules');
  assert.match(APPLY_UPDATE_SCRIPT, /\$backup\s*=/, 'Windows apply backs up target before robocopy mirror');
  assert.match(APPLY_UPDATE_SCRIPT, /\$LogFile/, 'Windows apply accepts private log path');
  assert.match(APPLY_UPDATE_SCRIPT, /System32\\robocopy\.exe/, 'Windows apply resolves robocopy via SystemRoot');
});

test('install-folder-guard rejects generic .dat/.bin user files and protects OneDrive and /opt shared folders', async (t) => {
  const root = await makeTmp(t, 'guard-hard-');
  const payload = path.join(root, 'payload');
  const install = path.join(root, 'install');
  await mkdir(payload, { recursive: true });
  await mkdir(install, { recursive: true });
  await writeFile(path.join(payload, 'SeedHost.exe'), 'x');
  await writeFile(path.join(install, 'SeedHost.exe'), 'x');
  await writeFile(path.join(install, 'icudtl.dat'), 'icu');
  await writeFile(path.join(install, 'v8_context_snapshot.bin'), 'v8');
  await writeFile(path.join(install, 'snapshot_blob.bin'), 'snap');
  assert.deepEqual(await checkInstallFolder(install, payload, { platform: 'win32', homeDirectory: path.join(root, 'home') }), { ok: true });

  await writeFile(path.join(install, 'wallet.dat'), 'secret');
  await writeFile(path.join(install, 'firmware.bin'), 'rom');
  const verdict = await checkInstallFolder(install, payload, { platform: 'win32', homeDirectory: path.join(root, 'home') });
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.unexpected, ['firmware.bin', 'wallet.dat']);

  const home = path.join(root, 'home');
  for (const rel of [path.join('OneDrive', 'Desktop'), path.join('OneDrive', 'Documents')]) {
    const dir = path.join(home, rel);
    await mkdir(dir, { recursive: true });
    const res = await checkInstallFolder(dir, payload, { platform: 'win32', homeDirectory: home });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'shared-folder');
  }
  for (const sysDir of ['/opt', '/usr/local/bin']) {
    const res = await checkInstallFolder(sysDir, payload, { platform: 'linux', homeDirectory: '/home/user' });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'shared-folder');
  }
});

// =========================================================================
// 2. PublicAddress, Playit, AddressHealth, Bedrock hardening
// =========================================================================

test('agentLogRefusal strips ANSI sequences and skips unparseable lines to detect over-limit refusal', async (t) => {
  const root = await makeTmp(t, 'pa-ansi-');
  const log = path.join(root, 'agent.log');
  const now = Date.now();
  const stamp = new Date(now - 5000).toISOString();
  await writeFile(log, [
    `\x1b[32m${stamp}\x1b[0m  INFO playitd::daemon: Starting playitd`,
    `\x1b[31m${stamp}\x1b[0m  WARN playitd::daemon: agent disabled because the account is over the agent limit`,
    `continuation line without timestamp mentioning AgentDisabledOverLimit`,
  ].join('\n'));
  const refusal = await agentLogRefusal(log, AGENT_OVER_LIMIT_HELP, now);
  assert.ok(refusal instanceof PlayitApiRefusal);
  assert.equal(refusal.code, 'AgentDisabledOverLimit');
});

test('PerServerPublicAddresses reads owner agent.log for per-server over-limit refusal detection', async (t) => {
  const root = await makeTmp(t, 'pa-owner-log-');
  const KEY = 'c'.repeat(64);
  const AGENT = '239a25b9-9377-4d34-be26-94f11ec1813e';
  const now = Date.now();
  const ownerLogDir = path.join(root, 'public-address');
  await mkdir(ownerLogDir, { recursive: true });
  await writeFile(
    path.join(ownerLogDir, 'agent.log'),
    `${new Date(now - 2000).toISOString()}  INFO playitd::daemon: Starting playitd\n${new Date(now - 1000).toISOString()}  ERROR playit: AgentDisabledOverLimit\n`,
  );
  const manager = new PerServerPublicAddresses(root, {
    vault: fakeVault,
    externalAgent: true,
    adoptKey: async () => KEY,
    claim: async () => { throw new Error('unexpected claim'); },
    probe: async () => true,
    pollMs: 5,
    agentReadyMs: 30_000,
    api: async (_key, route) => {
      if (route === '/v1/agents/rundata') return { agent_id: AGENT };
      if (route === '/v1/tunnels/list') return { tunnels: [] };
      if (route === '/tunnels/create') throw new PlayitApiRefusal('waiting', 'AgentVersionTooOld');
      throw new Error(route);
    },
  });
  t.after(() => manager.close());
  const srv = { id: 'world-limit', playerPort: 25570, state: 'running' };
  const started = Date.now();
  await manager.enable(srv, [srv]);
  for (let i = 0; i < 400 && manager.status(srv).state !== 'error'; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(Date.now() - started < 5000, 'must abort fast using owner agent.log instead of waiting 30s');
  assert.equal(manager.status(srv).state, 'error');
  assert.match(manager.status(srv).detail, /more agents than/i);
});

test('PublicAddress.refresh() preserves verifiedAt while in-flight (no Online -> Reserved flap)', async (t) => {
  const root = await makeTmp(t, 'pa-flap-');
  const KEY = 'c'.repeat(64);
  const AGENT = '239a25b9-9377-4d34-be26-94f11ec1813e';
  const TUNNEL = '493875ca-042a-49ea-87ce-0734209d40f8';
  const tunnels = [];
  let probeRelease;
  let probeStarted;
  let holdNextProbe = false;
  const pa = new PublicAddress(root, {
    vault: fakeVault,
    externalAgent: true,
    adoptKey: async () => KEY,
    claim: async () => { throw new Error('claim'); },
    target: () => ({ host: '127.0.0.1', port: 25565 }),
    pollMs: 5,
    createVisibleMs: 100,
    probe: async () => {
      if (holdNextProbe) {
        probeStarted?.();
        await new Promise((r) => { probeRelease = r; });
      }
      return true;
    },
    api: async (_key, route, payload) => {
      if (route === '/v1/agents/rundata') return { agent_id: AGENT };
      if (route === '/v1/tunnels/list') return { tunnels };
      if (route === '/tunnels/create') {
        tunnels.push({
          id: TUNNEL, name: payload.name, tunnel_type: 'minecraft-java', user_enabled: true, offline_reasons: null,
          origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: '25565' }] } } },
          connect_addresses: [{ value: { address: 'steady-world.tun.ply.gg' } }],
        });
        return { id: TUNNEL };
      }
      throw new Error(route);
    },
  });
  t.after(() => pa.close());
  await pa.enable();
  await pa.settled();
  assert.equal(pa.status().state, 'reachable');
  const beforeVerifiedAt = pa.status().verifiedAt;
  assert.ok(beforeVerifiedAt > 0);

  holdNextProbe = true;
  const entered = new Promise((r) => { probeStarted = r; });
  const refreshing = pa.refresh(true);
  await entered;
  // While refresh() is mid-probe, status() must remain reachable with verifiedAt preserved!
  const midStatus = pa.status();
  assert.equal(midStatus.state, 'reachable', 'must not flap to reserved while refresh is in-flight');
  assert.equal(midStatus.verifiedAt, beforeVerifiedAt);
  probeRelease();
  await refreshing;
  assert.equal(pa.status().state, 'reachable');
});

test('PublicAddress.restore() clears this.running on failure so later enable() recovers', async (t) => {
  const root = await makeTmp(t, 'pa-restore-clear-');
  const KEY = 'c'.repeat(64);
  const AGENT = '239a25b9-9377-4d34-be26-94f11ec1813e';
  const TUNNEL = '493875ca-042a-49ea-87ce-0734209d40f8';
  await mkdir(path.join(root, 'public-address'), { recursive: true });
  await writeFile(path.join(root, 'public-address', 'playit.json'), JSON.stringify({
    version: 1, enabled: true, agentId: AGENT, encryptedKey: fakeVault.encrypt(KEY).toString('base64'),
    tunnelId: TUNNEL, tunnelName: 'Seed Hosting 01234567-0123-4123-8123-0123456789ab',
    target: { host: '127.0.0.1', port: 25565 },
  }));
  let failApi = true;
  const pa = new PublicAddress(root, {
    vault: fakeVault,
    externalAgent: true,
    claim: async () => { throw new Error('claim'); },
    target: () => ({ host: '127.0.0.1', port: 25565 }),
    probe: async () => true,
    api: async (_key, route) => {
      if (failApi) throw new Error('network down at boot');
      if (route === '/v1/tunnels/list') {
        return {
          tunnels: [{
            id: TUNNEL, name: 'Seed Hosting 01234567-0123-4123-8123-0123456789ab', tunnel_type: 'minecraft-java', user_enabled: true,
            origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: '25565' }] } } },
            connect_addresses: [{ value: { address: 'recovered.tun.ply.gg' } }],
          }],
        };
      }
      throw new Error(route);
    },
  });
  t.after(() => pa.close());
  await pa.restore();
  await pa.settled();
  assert.equal(pa.status().state, 'error');

  // Network returns: enable() must NOT be wedged by stale this.running!
  failApi = false;
  await pa.enable();
  await pa.settled();
  assert.equal(pa.status().state, 'reachable');
  assert.equal(pa.status().address, 'recovered.tun.ply.gg');
});

test('PerServerPublicAddresses.assertCanStart ignores OS junk files and playitSocketPath uses per-user subdir under /tmp', async (t) => {
  const root = await makeTmp(t, 'pa-junk-');
  const psDir = path.join(root, 'public-servers');
  await mkdir(psDir, { recursive: true });
  await writeFile(path.join(psDir, '.DS_Store'), 'junk');
  await writeFile(path.join(psDir, 'Thumbs.db'), 'junk');
  await writeFile(path.join(psDir, 'desktop.ini'), 'junk');
  const manager = new PerServerPublicAddresses(root, {
    vault: fakeVault,
    externalAgent: true,
    claim: async () => { throw new Error('x'); },
    api: async () => ({}),
    probe: async () => true,
  });
  t.after(() => manager.close());
  await assert.doesNotReject(manager.assertCanStart({ id: 'srv-1', playerPort: 25565 }));

  // Non-junk stray file still fails closed.
  await writeFile(path.join(psDir, 'corrupt.txt'), 'bad');
  await assert.rejects(manager.assertCanStart({ id: 'srv-1', playerPort: 25565 }), /Damaged public port reservation/);

  // playitSocketPath places fallback sockets inside a per-user subdir under /tmp (<= 100 bytes).
  const sock = playitSocketPath('/home/alice/.config/SeedHost/keep-online/' + 'a'.repeat(64), { platform: 'linux', xdgRuntimeDir: '', tmpDir: '/tmp', uid: 1000 });
  assert.match(sock, /^\/tmp\/seedhost-playit-1000-[^/]+\/[a-f0-9]{12}\.sock$/);
  assert.ok(Buffer.byteLength(sock) <= 100);
});

test('ensureBedrockTunnel retries AgentVersionTooOld via createOnceAgentCheckedIn and enableBedrock serializes concurrent calls', async (t) => {
  const root = await makeTmp(t, 'pa-bedrock-lock-');
  const KEY = 'c'.repeat(64);
  const AGENT = '239a25b9-9377-4d34-be26-94f11ec1813e';
  const TID = 'a0000001-042a-49ea-87ce-0734209d40f8';
  let attempts = 0;
  const tunnels = [];
  const api = async (_key, route, payload) => {
    if (route === '/v1/agents/rundata') return { agent_id: AGENT };
    if (route === '/v1/tunnels/list') return { tunnels };
    if (route === '/tunnels/create') {
      attempts++;
      if (attempts < 3) throw new PlayitApiRefusal('not checked in yet', 'AgentVersionTooOld');
      tunnels.push({
        id: TID, name: payload.name, tunnel_type: 'minecraft-bedrock',
        origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: String(payload.origin.data.local_port) }] } } },
        connect_addresses: [{ type: 'auto', value: { address: 'b1.gl.at.ply.gg', default_port: 41001 } }],
      });
      return { id: TID };
    }
    throw new Error(route);
  };
  const created = await ensureBedrockTunnel(api, KEY, { agentId: AGENT, name: 'Seed Hosting Bedrock w1', localPort: 19132, pollMs: 5, createVisibleMs: 200, agentReadyMs: 2000 });
  assert.equal(attempts, 3);
  assert.deepEqual(created.endpoint, { address: 'b1.gl.at.ply.gg', port: 41001 });

  // Concurrent enableBedrock calls share one in-flight call (only 1 /tunnels/create).
  tunnels.length = 0;
  let createCalls = 0;
  const slowApi = async (_key, route, payload) => {
    if (route === '/v1/agents/rundata') return { agent_id: AGENT };
    if (route === '/v1/tunnels/list') return { tunnels };
    if (route === '/tunnels/create') {
      createCalls++;
      await new Promise((r) => setTimeout(r, 40));
      tunnels.push({
        id: TID, name: payload.name, tunnel_type: 'minecraft-bedrock',
        origin: { type: 'agent', details: { agent_id: AGENT, config_data: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: String(payload.origin.data.local_port) }] } } },
        connect_addresses: [{ type: 'auto', value: { address: 'b2.gl.at.ply.gg', default_port: 41002 } }],
      });
      return { id: TID };
    }
    throw new Error(route);
  };
  const manager = new PerServerPublicAddresses(root, {
    vault: fakeVault, externalAgent: true, adoptKey: async () => KEY,
    claim: async () => { throw new Error('x'); }, probe: async () => true, pollMs: 5, createVisibleMs: 200, api: slowApi,
  });
  t.after(() => manager.close());
  await manager.connectAgent();
  await manager.connected();
  const srv = { id: 'w-concurrent', playerPort: 25565, state: 'running' };
  const [r1, r2] = await Promise.all([manager.enableBedrock(srv, 19132), manager.enableBedrock(srv, 19132)]);
  assert.equal(createCalls, 1);
  assert.equal(r1.address, 'b2.gl.at.ply.gg');
  assert.equal(r2.address, 'b2.gl.at.ply.gg');
});

test('PlayitCleanupJobs drops zombie jobs after 10 permanent failures and preserves >100 jobs on read', async (t) => {
  const root = await makeTmp(t, 'cleanup-retry-');
  const AGENT = '11111111-1111-4111-8111-111111111111';
  const TUNNEL = '22222222-2222-4222-8222-222222222222';
  const jobs = new PlayitCleanupJobs(root, {
    vault: {
      encrypt: (v) => Buffer.from('enc:' + v),
      decrypt: () => { throw new Error('vault key rotated'); },
    },
    api: async () => ({ tunnels: [] }),
    pollMs: 1,
  });
  await jobs.add({ agentId: AGENT, tunnelId: TUNNEL }, 'a'.repeat(64));
  for (let i = 0; i < 9; i++) {
    const res = await jobs.run();
    assert.equal(res.waiting, 1, `attempt ${i + 1} should still be waiting`);
  }
  const final = await jobs.run();
  assert.equal(final.waiting, 0, 'zombie job must be dropped after 10 permanent vault failures');
  assert.equal(await jobs.pending(), 0);

  // >100 jobs are not silently truncated on read().
  const bulk = Array.from({ length: 120 }, (_, i) => ({
    id: `job-${i}`, kind: 'group-address', agentId: AGENT,
    tunnelId: `${String(i).padStart(8, '0')}-2222-4222-8222-222222222222`,
    encryptedKey: Buffer.from('enc:' + 'a'.repeat(64)).toString('base64'), since: 1000 + i,
  }));
  await writeFile(path.join(root, 'playit-cleanup.json'), JSON.stringify({ version: 1, jobs: bulk }));
  assert.equal(await jobs.pending(), 120);
});

test('checkPlayitAddress verifies agent_id when origin is present and AddressHealthMonitor deduplicates /v1/tunnels/list per key', async () => {
  const AGENT_A = '11111111-1111-4111-8111-111111111111';
  const AGENT_B = '22222222-2222-4222-8222-222222222222';
  const TUNNEL_1 = '33333333-3333-4333-8333-333333333333';
  const TUNNEL_2 = '44444444-4444-4444-8444-444444444444';

  const wrongAgent = await checkPlayitAddress(
    async () => ({ tunnels: [{ id: TUNNEL_1, origin: { details: { agent_id: AGENT_B } } }] }),
    'k'.repeat(64),
    { agentId: AGENT_A, tunnelId: TUNNEL_1 },
  );
  assert.deepEqual(wrongAgent, { state: 'missing', what: 'tunnel' });

  let listCalls = 0;
  const api = async () => {
    listCalls++;
    return {
      tunnels: [
        { id: TUNNEL_1, origin: { details: { agent_id: AGENT_A } } },
        { id: TUNNEL_2, origin: { details: { agent_id: AGENT_A } } },
      ],
    };
  };
  const sharedKey = 'k'.repeat(64);
  const targets = groupHealthTargets([
    { fingerprint: 'a'.repeat(64), holder: { sharedAddressCredential: () => ({ record: { agentId: AGENT_A, tunnelId: TUNNEL_1 }, key: sharedKey }), markSharedAddressGone() {} } },
    { fingerprint: 'b'.repeat(64), holder: { sharedAddressCredential: () => ({ record: { agentId: AGENT_A, tunnelId: TUNNEL_2 }, key: sharedKey }), markSharedAddressGone() {} } },
  ], api);
  const monitor = new AddressHealthMonitor({ targets: async () => targets, timers: false, now: () => 1000 });
  await monitor.tick();
  assert.equal(listCalls, 1, 'two targets sharing the same key must make only one /v1/tunnels/list call per round');
});

test('withBedrockPort skips value-taking JVM flags without splitting flag/value pairs', () => {
  const input = [
    '-Xmx4G',
    '--add-opens', 'java.base/java.lang=ALL-UNNAMED',
    '--add-exports', 'java.base/sun.nio.ch=ALL-UNNAMED',
    '--add-modules', 'jdk.incubator.vector',
    '-cp', 'libraries/server.jar',
    '-DgeyserUdpPort=9999',
    'net.fabricmc.loader.impl.launch.server.FabricServerLauncher',
    'nogui',
  ];
  assert.deepEqual(withBedrockPort(input, 19132), [
    '-Xmx4G',
    '--add-opens', 'java.base/java.lang=ALL-UNNAMED',
    '--add-exports', 'java.base/sun.nio.ch=ALL-UNNAMED',
    '--add-modules', 'jdk.incubator.vector',
    '-cp', 'libraries/server.jar',
    '-DgeyserUdpPort=19132',
    'net.fabricmc.loader.impl.launch.server.FabricServerLauncher',
    'nogui',
  ]);
  // Value-taking flag before -jar:
  assert.deepEqual(
    withBedrockPort(['-Xmx2G', '--add-opens', 'java.base/java.util=ALL-UNNAMED', '-jar', 'paper.jar', 'nogui'], 19135),
    ['-Xmx2G', '--add-opens', 'java.base/java.util=ALL-UNNAMED', '-DgeyserUdpPort=19135', '-jar', 'paper.jar', 'nogui'],
  );
});

test('bedrock: disableBedrock uses install-time platform and enableBedrock supports Modrinth fallback + fence guard', async (t) => {
  const root = await makeTmp(t, 'bedrock-hard-');
  const serverDir = path.join(root, 'server');
  const staging = path.join(root, 'staging');
  await mkdir(serverDir, { recursive: true });
  await writeFile(path.join(serverDir, 'server.properties'), 'online-mode=true\nserver-port=25600\n');
  await writeModIndex(serverDir, { version: 1, target: { loader: 'fabric', gameVersion: '1.21.4' }, mods: [] });

  const geyser = await geyserFixture(t);
  const modrinth = await modrinthFixture(t);
  await enableBedrock(serverDir, staging, { geyser: geyser.client, modrinth: modrinth.client });
  // Simulate server later changing loader in mod-index to paper before disabling Bedrock:
  await writeModIndex(serverDir, { version: 1, target: { loader: 'paper', gameVersion: '1.21.4' }, mods: [] });
  await disableBedrock(serverDir);
  const modsLeft = await readdir(path.join(serverDir, 'mods')).catch(() => []);
  assert.ok(!modsLeft.some((n) => /Geyser|Floodgate/i.test(n)), `install-time fabric jars must be removed even after loader change: ${modsLeft}`);
  assert.equal((await readBedrock(serverDir)).enabled, false);

  // Modrinth fallback when Geyser versionNumber is a non-bNNN SNAPSHOT string:
  const snapDir = path.join(root, 'server-snap');
  await mkdir(snapDir, { recursive: true });
  await writeFile(path.join(snapDir, 'server.properties'), 'online-mode=true\nserver-port=25601\n');
  await writeModIndex(snapDir, { version: 1, target: { loader: 'paper', gameVersion: '1.21.4' }, mods: [] });
  const snapJar = jar('geyser snapshot modrinth');
  const fakeModrinth = {
    compatibleVersion: async (project) => {
      assert.equal(project, GEYSER_MODRINTH_PROJECT);
      return {
        id: 'snap1', projectId: GEYSER_MODRINTH_PROJECT, versionNumber: '2.13.0-SNAPSHOT',
        loaders: ['paper'], gameVersions: ['1.21.4'],
        file: { url: 'http://127.0.0.1/files/Geyser-Spigot.jar', filename: 'Geyser-Spigot.jar', size: snapJar.length, sha512: sha512(snapJar) },
        requiredProjects: [], incompatibleProjects: [],
      };
    },
    download: async (file, dir) => {
      await mkdir(dir, { recursive: true });
      const dest = path.join(dir, file.filename);
      await writeFile(dest, snapJar);
      return dest;
    },
  };
  const snapResult = await enableBedrock(snapDir, staging, { geyser: geyser.client, modrinth: fakeModrinth });
  assert.equal(snapResult.enabled, true);
  assert.equal(snapResult.files.find((f) => f.project === 'geyser')?.source, 'modrinth');
  assert.deepEqual(await readFile(path.join(snapDir, 'plugins', 'Geyser-Spigot.jar')), snapJar);

  // Mod transaction fence prevents rollback from mutating mods/ if fence is present.
  const fenceDir = path.join(root, 'server-fence');
  await mkdir(fenceDir, { recursive: true });
  await writeModIndex(fenceDir, { version: 1, target: { loader: 'fabric', gameVersion: '1.21.4' }, mods: [] });
  await writeFile(path.join(fenceDir, MOD_INSTALL_FENCE_FILE), JSON.stringify({ version: 1 }));
  await assert.rejects(enableBedrock(fenceDir, staging, { geyser: geyser.client, modrinth: modrinth.client }), /incomplete|repair/i);
});

// =========================================================================
// 3. Server file recovery, writers, pruning, metrics & host-stats
// =========================================================================

test('server-file-recovery skips deep world/ trees, supports POSIX journal recovery, and writeManagedText prunes old .bak files', async (t) => {
  const root = await makeTmp(t, 'srv-rec-');
  const profile = path.join(root, 'profile');
  const serverDir = path.join(profile, 'managed', 'servers', 's1');
  await mkdir(path.join(serverDir, 'world', 'region'), { recursive: true });
  await mkdir(path.join(serverDir, 'config', 'deep'), { recursive: true });
  await writeFile(path.join(serverDir, 'server.properties'), 'motd=v0\n');
  await writeFile(path.join(serverDir, 'config', 'deep', 'mod.toml'), 'k=0\n');
  // Create a stray journal-named file inside world/region/ that must NOT be walked.
  await writeFile(path.join(serverDir, 'world', 'region', '.seedhost-transaction-ignored.journal'), 'inside world');
  await assert.doesNotReject(assertServerFileTransactionsComplete(serverDir));

  // Real journal in serverDir root or config/ IS caught immediately.
  const rootJournal = path.join(serverDir, '.seedhost-transaction-00000000-0000-4000-8000-000000000001.journal');
  await writeFile(rootJournal, 'malformed');
  await assert.rejects(assertServerFileTransactionsComplete(serverDir), /Unresolved server file recovery/);
  await rm(rootJournal, { force: true });

  // Pruning .seedhost-backup-*.bak: 5 sequential edits leave at most 3 recent backups.
  let current = await readManagedText(profile, serverDir, 'server.properties');
  for (let i = 1; i <= 5; i++) {
    const saved = await writeManagedText(profile, serverDir, 'server.properties', `motd=v${i}\n`, current.hash);
    current = await readManagedText(profile, serverDir, 'server.properties');
    assert.equal(current.hash, saved.hash);
  }
  const baks = (await readdir(serverDir)).filter((n) => n.startsWith('.seedhost-backup-') && n.endsWith('.bak'));
  assert.ok(baks.length <= 3 && baks.length >= 1, `expected at most 3 backups kept, got ${baks.length}`);
  assert.ok(!(await readdir(serverDir)).includes('.seedhost-journals'), 'empty .seedhost-journals dir is cleaned up');

  // POSIX recovery function exists and recovers a verified missing-target journal cleanly.
  assert.equal(typeof posixWriter.posixServerRecover, 'function', 'posixServerRecover must be exported');
  const recDir = path.join(root, 'posix-rec');
  await mkdir(recDir, { recursive: true });
  const nonce = '11111111-2222-4333-8444-555555555555';
  const target = path.join(recDir, 'settings.properties');
  const backup = path.join(recDir, `.seedhost-backup-${nonce}.bak`);
  const stage = path.join(recDir, `.seedhost-edit-${nonce}.tmp`);
  const journal = path.join(recDir, `.seedhost-transaction-${nonce}.journal`);
  const origBytes = Buffer.from('motd=Before\n');
  const nextBytes = Buffer.from('motd=After\n');
  await writeFile(backup, origBytes);
  await writeFile(stage, nextBytes);
  const bStat = await stat(backup, { bigint: true });
  const sStat = await stat(stage, { bigint: true });
  const enc = (s) => Buffer.from(s, 'utf8').toString('base64');
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  await writeFile(journal, [
    'seedhost-save-v1',
    enc(target),
    enc(backup),
    enc(stage),
    `${bStat.dev}:${bStat.ino}`,
    sha(origBytes),
    `${sStat.dev}:${sStat.ino}`,
    sha(nextBytes),
    'posix',
  ].join('\n'));
  await posixWriter.posixServerRecover(journal);
  assert.equal(await readFile(target, 'utf8'), 'motd=Before\n');
  assert.deepEqual(await readdir(recDir), ['settings.properties']);
});

test('windows-server-writer rejects non-local UNC SystemRoot', { skip: process.platform !== 'win32' }, async (t) => {
  const root = await makeTmp(t, 'win-writer-root-');
  const file = path.join(root, 'a.txt');
  await writeFile(file, 'hi');
  const orig = process.env.SystemRoot;
  process.env.SystemRoot = '\\\\evil-host\\share';
  t.after(() => { process.env.SystemRoot = orig; });
  await assert.rejects(
    windowsServerWrite(file, 'next', createHash('sha256').update('hi').digest('hex'), path.join(root, '.seedhost-backup-11111111-2222-4333-8444-555555555555.bak'), path.join(root, '.seedhost-edit-11111111-2222-4333-8444-555555555555.tmp')),
    /local drive|SystemRoot/i,
  );
});

test('server-metrics clamps negative Linux uptime to 0 on freshly spawned servers', async () => {
  const pid = 999;
  const fields = Array(49).fill('0');
  fields[0] = 'R'; fields[11] = '1'; fields[12] = '0'; fields[19] = '4050'; // startTicks = 40.50s
  const statLine = `${pid} (java) ${fields.join(' ')}\n`;
  const metrics = new ServerMetrics({
    testOnly: {
      platform: 'linux',
      readText: async (file) => {
        if (file === `/proc/${pid}/stat`) return statLine;
        if (file === `/proc/${pid}/status`) return 'Name:\tjava\nVmRSS:\t32768 kB\n';
        if (file === '/proc/uptime') return '40.00 100.00\n'; // uptime 40.00s < startTicks/100 (40.50s)
        throw new Error('unexpected ' + file);
      },
      runFile: async () => ({ stdout: '100\n' }),
    },
  });
  const sample = await metrics.sample(pid);
  assert.equal(sample.error, null, `negative clock skew must be clamped, got error: ${sample.error}`);
  assert.equal(sample.uptimeSeconds, 0);
  assert.equal(sample.memoryMiB, 32);
});

test('host-stats parses Linux /proc/meminfo MemAvailable and falls back cleanly', () => {
  assert.equal(typeof hostStats.parseLinuxMemAvailableBytes, 'function', 'parseLinuxMemAvailableBytes must be exported');
  const meminfo = [
    'MemTotal:       16384000 kB',
    'MemFree:          512000 kB',
    'MemAvailable:   10240000 kB',
    'Buffers:          256000 kB',
  ].join('\n') + '\n';
  assert.equal(hostStats.parseLinuxMemAvailableBytes(meminfo), 10240000 * 1024);
  assert.equal(hostStats.parseLinuxMemAvailableBytes('MemTotal: 1000 kB\n'), null);

  const totalBytes = 16 * 1024 * 1024 * 1024;
  const mem = hostStats.machineMemory({ platform: 'linux', meminfo, totalBytes, freeBytes: 512 * 1024 * 1024 });
  assert.equal(mem.memoryTotalMiB, 16384);
  // Used = 16384 MiB - (10240000 KiB / 1024 = 10000 MiB) = 6384 MiB (NOT 15872 MiB from MemFree!).
  assert.equal(mem.memoryUsedMiB, 6384);

  // Fallback when MemAvailable is absent.
  const fallback = hostStats.machineMemory({ platform: 'linux', meminfo: 'MemTotal: 16384000 kB\n', totalBytes, freeBytes: 4 * 1024 * 1024 * 1024 });
  assert.equal(fallback.memoryUsedMiB, 12288);
});
