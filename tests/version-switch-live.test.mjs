// Opt-in LIVE version switch (SEEDHOST_LIVE_VERSION_SWITCH=1): a real modded Fabric 26.3 server in scratch, on a free
// ephemeral port (never 25565/25566/19132/47625-47627/47640), started once so it has a real world, then switched to
// 26.4 through the app: named backup, real Modrinth mod updates, and the app's own test start on real Java. Afterwards
// the switched world is started again and must reach "Done". Uses the Java 25 runtime read-only; writes only scratch.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';

const live = process.env.SEEDHOST_LIVE_VERSION_SWITCH === '1';
const javaExecutable = process.env.SEEDHOST_SETUP_LIVE_JAVA || (process.env.APPDATA ? path.join(process.env.APPDATA, 'SeedHost', 'runtimes', 'java-runtime-epsilon', 'bin', 'java.exe') : '');
const RESERVED_PORTS = new Set([25565, 25566, 19132, 47625, 47626, 47627, 47640]);
async function freePort() {
  for (let attempt = 0; attempt < 20; attempt++) {
    const port = await new Promise((resolve, reject) => { const s = net.createServer(); s.unref(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
    if (!RESERVED_PORTS.has(port)) return port;
  }
  throw new Error('Could not allocate a non-reserved ephemeral port');
}

test('LIVE: a modded Fabric 26.3 world switches to 26.4, passes the test start and then starts', { skip: !live, timeout: 900_000 }, async t => {
  const scratch = process.env.TMPDIR;
  assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'Live artifacts must stay in Hermes scratch TMPDIR');
  assert.ok(javaExecutable && await stat(javaExecutable).then(() => true, () => false), `Java 25 executable not found: ${javaExecutable}`);
  const root = await mkdtemp(path.join(scratch, 'version-switch-live-'));
  const port = await freePort();
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity(), { chooseServerPort: async () => port });
  t.after(async () => { await app.close().catch(() => {}); if (process.env.SEEDHOST_LIVE_KEEP !== '1') await rm(root, { recursive: true, force: true }).catch(() => {}); });
  await app.open();
  await app.createServer({ name: 'Live switch QA', loader: 'fabric', gameVersion: '26.3', javaExecutable, memoryMiB: 2048, eulaAccepted: true });
  const created = (await app.getState()).server;
  assert.match(await readFile(path.join(created.serverDir, 'server.properties'), 'utf8'), new RegExp(`server-port=${port}`), 'scratch port only');
  await app.saveProfile({ ...created.profile, startTimeoutSeconds: 240, stopTimeoutSeconds: 90 });
  for (const slug of ['fabric-api', 'lithium', 'ferrite-core']) {
    const res = await app.installMod({ projectId: slug, targets: ['server'] });
    console.log(`[LIVE] 26.3: installed ${res.installed.map(m => `${m.title} ${m.versionNumber}`).join(', ')}`);
  }
  let t0 = Date.now();
  await app.startServer(true);
  assert.equal((await app.getState()).server.state, 'running', '26.3 world starts before the switch');
  await app.stopServer();
  console.log(`[LIVE] 26.3 world generated and stopped (${((Date.now() - t0) / 1000).toFixed(1)} s) on port ${port}`);
  const id = created.id;

  const list = await app.listUpgradeVersions(id, {});
  assert.equal(list.current, '26.3');
  assert.equal(list.versions.find(v => v.id === '26.4')?.relation, 'newer');
  const preview = await app.previewServerUpgrade(id, { targetGameVersion: '26.4' });
  console.log(`[LIVE] plan: backup "${preview.backupName}", update [${preview.update.join(', ')}], turn off [${preview.turnOff.join(', ')}], unchecked [${preview.unchecked.join(', ')}]`);
  assert.equal(preview.downgrade, false);

  t0 = Date.now();
  const result = await app.upgradeServer(id, { targetGameVersion: '26.4', updateMods: true });
  console.log(`[LIVE] switched in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${JSON.stringify({ modsUpdated: result.modsUpdated, modsTurnedOff: result.modsTurnedOff, modsFailed: result.modsFailed, testStart: result.testStart, backupName: result.backupName })}`);
  assert.equal(result.testStart.ok, true, 'the app’s own test start passed on 26.4');
  const serverDir = (await app.getState()).server.serverDir;
  const latest = await readFile(path.join(serverDir, 'logs', 'latest.log'), 'utf8');
  assert.match(latest, /Fabric Loader [\d.]+.*26\.4|Minecraft 26\.4|26\.4/, 'the test start ran Minecraft 26.4');
  const backup = (await app.listSnapshots()).find(row => row.id === result.backupSnapshotId);
  assert.equal(backup?.note, 'Before switching to Fabric 26.4');
  console.log(`[LIVE] mods now: ${(await readdir(path.join(serverDir, 'mods'))).filter(n => n.endsWith('.jar')).join(', ')}`);

  t0 = Date.now();
  await app.startServer(true);
  assert.equal((await app.getState()).server.state, 'running', 'the switched world starts');
  await app.stopServer();
  console.log(`[LIVE] 26.4 world started and stopped again (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
});
