// Start/Stop timing on a REAL Minecraft server (Fabric + mods, a generated world) on a scratch loopback port.
// Never touches the user's SeedHost profile or its ports: everything lives under --work (inside TMPDIR).
//
//   node tools/start-stop-benchmark.mjs --work=<dir> --prepare --java=<java.exe> --mods=<dir with mod jars> [--game=26.3]
//   node tools/start-stop-benchmark.mjs --work=<dir> --run --java=<java.exe> --label=before [--cycles=3] [--kinds=plain,group]
//
// --prepare downloads the server (official sources), adds the mods and generates a real-size world once.
// --run copies that prepared server into a fresh SeedHost profile per kind (plain world, group world with a local
// always-on PC), then runs Start → play → Stop cycles and records the app's own "Started in … / Stopped in …" lines.
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { cp, mkdir, readdir, readFile, rm, stat, writeFile, appendFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { ServerSetupClient } from '../dist/src/core/server-setup.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { RelayNode } from '../dist/src/core/relay.js';

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const flag = (name) => process.argv.includes(`--${name}`);
const scratch = process.env.TMPDIR;
assert.ok(scratch, 'Set TMPDIR to the scratch folder');
const work = path.resolve(arg('work', ''));
assert.ok(work.toLowerCase().startsWith(path.resolve(scratch).toLowerCase()), '--work must be inside TMPDIR');
const java = arg('java');
assert.ok(java && path.isAbsolute(java), '--java=<absolute java.exe>');
const FORBIDDEN = new Set([25565, 25566, 47625, 47626, 47627, 47640]);

async function freePort() {
  for (;;) {
    const s = createServer();
    await new Promise((r, j) => { s.once('error', j); s.listen(0, '127.0.0.1', r); });
    const n = s.address().port;
    await new Promise((r) => s.close(r));
    if (!FORBIDDEN.has(n)) return n;
  }
}

async function sizeOf(dir) {
  let bytes = 0, files = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { const s = await sizeOf(full); bytes += s.bytes; files += s.files; }
    else { bytes += (await stat(full)).size; files++; }
  }
  return { bytes, files };
}

async function setProperties(dir, port) {
  const file = path.join(dir, 'server.properties');
  let text = await readFile(file, 'utf8').catch(() => '');
  const want = { 'server-ip': '127.0.0.1', 'server-port': String(port), 'online-mode': 'true', 'view-distance': '10', 'simulation-distance': '6', 'level-seed': '424242', 'enable-query': 'false', 'enable-rcon': 'false', 'max-tick-time': '120000', motd: 'SeedHost start-stop benchmark' };
  for (const [key, value] of Object.entries(want)) {
    const line = `${key}=${value}`;
    text = new RegExp(`^${key}=.*$`, 'm').test(text) ? text.replace(new RegExp(`^${key}=.*$`, 'm'), line) : `${text}${text.endsWith('\n') || !text ? '' : '\n'}${line}\n`;
  }
  await writeFile(file, text);
}

/** Generate the world once with plain Java (not timed): spawn area plus a forced square of chunks. */
async function generateWorld(dir, args) {
  const child = spawn(java, args, { cwd: dir, stdio: 'pipe', windowsHide: true });
  const lines = createInterface({ input: child.stdout });
  const log = path.join(work, 'prepare-java.log');
  let ready, saved;
  const isReady = new Promise((r) => { ready = r; });
  const isSaved = new Promise((r) => { saved = r; });
  lines.on('line', (line) => {
    void appendFile(log, line + '\n');
    if (line.includes('Done (')) ready();
    if (/Saved the game/.test(line)) saved();
  });
  child.stderr.on('data', (d) => { void appendFile(log, d); });
  const closed = new Promise((r) => child.once('close', r));
  await Promise.race([isReady, closed.then(() => { throw new Error('Java exited while generating the world; see ' + log); })]);
  // /forceload takes at most 256 chunks at a time: force a grid of 16x16-chunk tiles around spawn.
  const tiles = Number(arg('tiles', '3'));
  for (let x = 0; x < tiles; x++) for (let z = 0; z < tiles; z++) {
    const bx = (x - Math.floor(tiles / 2)) * 256, bz = (z - Math.floor(tiles / 2)) * 256;
    child.stdin.write(`forceload add ${bx} ${bz} ${bx + 255} ${bz + 255}\n`);
  }
  // Forced chunks generate in the background: wait until the region files stop growing.
  let last = -1;
  for (let i = 0; i < 120; i++) {
    await delay(5000);
    child.stdin.write('save-all\n');
    const now = (await sizeOf(path.join(dir, 'world')).catch(() => ({ bytes: 0 }))).bytes;
    console.log(`  world ${(now / 2 ** 20).toFixed(1)} MiB`);
    if (now === last && now > 0) break;
    last = now;
  }
  child.stdin.write('forceload remove all\n');
  child.stdin.write('save-all flush\n');
  await Promise.race([isSaved, delay(30000)]);
  child.stdin.write('stop\n');
  await closed;
}

async function prepare() {
  const mods = arg('mods');
  const game = arg('game', '26.3');
  await mkdir(path.join(work, 'download'), { recursive: true });
  const prepared = await new ServerSetupClient().prepare(path.join(work, 'download'), { name: 'Benchmark', loader: 'fabric', gameVersion: game, javaExecutable: java, memoryMiB: 4096, eulaAccepted: true });
  const source = path.join(work, 'source');
  await rm(source, { recursive: true, force: true });
  await cp(prepared.sourceDir, source, { recursive: true });
  await writeFile(path.join(work, 'profile.json'), JSON.stringify(prepared.profile, null, 2));
  if (mods) {
    await mkdir(path.join(source, 'mods'), { recursive: true });
    for (const name of await readdir(mods)) if (name.endsWith('.jar')) await cp(path.join(mods, name), path.join(source, 'mods', name));
  }
  await setProperties(source, await freePort());
  console.log('Generating the world (not timed)…');
  await generateWorld(source, prepared.profile.args);
  // The game wrote logs while generating; the benchmark starts from a clean console log like a fresh install.
  const size = await sizeOf(source);
  const world = await sizeOf(path.join(source, 'world'));
  console.log(`Prepared ${source}: ${size.files} files, ${(size.bytes / 2 ** 20).toFixed(1)} MiB (world ${(world.bytes / 2 ** 20).toFixed(1)} MiB)`);
}

async function runKind(kind, label, cycles) {
  const base = path.join(work, 'runs', `${label}-${kind}-${Date.now()}`);
  await mkdir(base, { recursive: true });
  const copy = path.join(base, 'imported-from');
  await cp(path.join(work, 'source'), copy, { recursive: true });
  const profileArgs = JSON.parse(await readFile(path.join(work, 'profile.json'), 'utf8'));
  const port = await freePort();
  await setProperties(copy, port);
  const lines = [];
  const appLog = path.join(base, 'app.log');
  let relay;
  const app = new SeedHostApplication(path.join(base, 'profile'), await createIdentity(), { confirmIncomingHandoff: async () => true,
    resolveGroupLaunchProfile: async (_dir, local) => ({ ...local, executable: java, args: profileArgs.args }) });
  app.onEvent((event) => {
    if (event.type !== 'log') return;
    void appendFile(appLog, event.line + '\n');
    if (/^(Started|Stopped|Start failed|Stop failed) in /.test(event.line)) lines.push(event.line);
  });
  await app.open();
  const results = [];
  try {
    await app.importExisting(copy, true);
    await app.saveProfile({ executable: java, args: profileArgs.args, startTimeoutSeconds: 600, stopTimeoutSeconds: 300 });
    let group;
    if (kind === 'group') {
      relay = new RelayNode(path.join(base, 'always-on'), await createIdentity(), { log: (line) => { void appendFile(path.join(base, 'always-on.log'), line + '\n'); } });
      await relay.open(); await relay.listen();
      await relay.trust('Bench', app.identity.fingerprint);
      await relay.setOwner(app.identity.fingerprint);
      await app.addPeer({ name: 'Always-on', fingerprint: relay.identity.fingerprint, ...relay.endpoint });
      await app.saveRelay({ fingerprint: relay.identity.fingerprint, parkOnStop: true });
      const invite = await relay.createInvite({ minutes: 5, recipient: app.identity.fingerprint, persistAdvertise: false, advertise: { host: '127.0.0.1', port: relay.endpoint.port } });
      await app.joinHostingGroup({ code: invite.code, name: 'Bench', serverId: (await app.getState()).server.id });
      group = (await app.getState()).server.group.fingerprint;
    }
    for (let cycle = 1; cycle <= cycles; cycle++) {
      lines.length = 0;
      let t = performance.now();
      if (group) await app.startGroup(group, true); else await app.startServer(true);
      const startMs = performance.now() - t;
      // Play: walk the loaded area around spawn so chunks change, as a player would.
      app.sendCommand(`forceload add -96 -96 95 95`);
      await delay(Number(arg('play-ms', '15000')));
      app.sendCommand('forceload remove all');
      t = performance.now();
      await app.stopServer();
      const stopMs = performance.now() - t;
      const record = { kind, cycle, startMs: Math.round(startMs), stopMs: Math.round(stopMs), started: lines.find((l) => l.startsWith('Start')), stopped: lines.find((l) => l.startsWith('Stop')) };
      console.log(JSON.stringify(record));
      results.push(record);
    }
  } finally {
    await app.close().catch(() => undefined);
    await relay?.close().catch(() => undefined);
  }
  return results;
}

if (flag('prepare')) await prepare();
if (flag('run')) {
  const label = arg('label', 'run');
  const cycles = Number(arg('cycles', '3'));
  const all = [];
  for (const kind of arg('kinds', 'plain,group').split(',')) all.push(...await runKind(kind, label, cycles));
  const out = path.join(work, `results-${label}.json`);
  await writeFile(out, JSON.stringify(all, null, 2));
  console.log('RESULTS=' + out);
}
