// REAL end-to-end for importing a server .zip: official downloads build a small Fabric 1.21.1 server with Fabric API
// in scratch, Windows' own Compress-Archive zips it (one wrapping folder, like a person would), a fresh scratch
// profile imports the .zip, then the real server is started on a free scratch port until "Done", and stopped.
// Usage (Windows): TMPDIR=<scratch> node tools/zip-import-real-check.mjs   (needs internet; never touches 25565)
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, writeFile, readFile, rename, readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { ServerSetupClient } from '../dist/src/core/server-setup.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';

const run = promisify(execFile);
assert.ok(process.env.TMPDIR && path.isAbsolute(process.env.TMPDIR), 'TMPDIR must be the scratch folder');
const root = await mkdtemp(path.join(process.env.TMPDIR, 'zip-import-real-'));
console.log('ARTIFACT_DIR=' + root);
const freePort = () => new Promise((resolve, reject) => { const s = createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
let port = await freePort();
while ([25565, 25566, 47625, 47626, 47627, 47640].includes(port)) port = await freePort();
const profile = path.join(root, 'profile');
await mkdir(profile);

// 1. A real Fabric server folder (official Mojang + Fabric downloads), with Fabric API in mods/.
const staging = path.join(root, 'build'); await mkdir(staging);
const setup = new ServerSetupClient();
const prepared = await setup.prepare(staging, { name: 'Zip Real', loader: 'fabric', gameVersion: '1.21.1', javaExecutable: '', memoryMiB: 1536, eulaAccepted: true }, { runtimeRoot: path.join(profile, 'runtimes') });
const serverFolder = path.join(root, 'My Fabric Server');
await rename(prepared.sourceDir, serverFolder);
await writeFile(path.join(serverFolder, 'server.properties'), `motd=Zip import real check\nserver-port=${port}\nonline-mode=false\nlevel-type=minecraft\\:flat\nspawn-protection=0\n`);
const versions = await (await fetch('https://api.modrinth.com/v2/project/fabric-api/version?loaders=%5B%22fabric%22%5D&game_versions=%5B%221.21.1%22%5D', { headers: { 'user-agent': 'SeedHost zip-import check (github.com/envosloth/seedhost)' } })).json();
const file = versions[0].files.find(f => f.primary) ?? versions[0].files[0];
await mkdir(path.join(serverFolder, 'mods'));
await writeFile(path.join(serverFolder, 'mods', file.filename), Buffer.from(await (await fetch(file.url)).arrayBuffer()));
console.log('Built', serverFolder, 'with', file.filename);

// 2. Zip it the way a Windows user would.
const archive = path.join(root, 'My Fabric Server.zip');
await run('powershell.exe', ['-NoProfile', '-Command', `Compress-Archive -LiteralPath '${serverFolder}' -DestinationPath '${archive}'`], { windowsHide: true, maxBuffer: 1 << 20 });
console.log('Zipped', archive);

// 3. Import into a fresh profile and start the real server.
const app = new SeedHostApplication(profile, await createIdentity(), { serverSetup: setup });
await app.open();
try {
  const started = Date.now();
  const result = await app.importServerZip(archive, { name: 'My Fabric Server', eulaAccepted: false });
  console.log('Imported in', Date.now() - started, 'ms:', JSON.stringify(result));
  const state = await app.getState();
  assert.equal(result.loader, 'fabric'); assert.equal(result.gameVersion, '1.21.1');
  assert.deepEqual(state.server.mods.server.map(m => m.name), [file.filename]);
  assert.equal(state.server.playerPort, port);
  console.log('Launch:', state.server.profile.executable, state.server.profile.args.join(' '));
  assert.deepEqual((await readdir(profile)).filter(n => n.startsWith('zip-import-')), []);
  await app.startServer(true);
  let done = null;
  for (let i = 0; i < 240 && !done; i++) {
    await delay(1000);
    const logs = (await app.getState()).logs ?? [];
    done = logs.map(l => typeof l === 'string' ? l : l.line ?? l.text ?? JSON.stringify(l)).find(l => /Done \(\d/.test(l)) ?? null;
  }
  console.log('DONE LINE:', done);
  assert.ok(done, 'the imported server reached Done');
  const latest = await readFile(path.join(state.server.serverDir, 'logs', 'latest.log'), 'utf8').catch(() => '');
  console.log('latest.log lines:', latest.split('\n').filter(l => /Loading Minecraft|Done \(|fabric-api|Loading \d+ mods/i.test(l)).slice(0, 6).join('\n'));
  await app.stopServer();
  console.log('Stopped:', (await app.getState()).server.state);
} finally { await app.close(); }
console.log('ZIP IMPORT REAL CHECK PASSED');
