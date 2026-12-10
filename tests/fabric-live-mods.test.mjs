// Opt-in LIVE end-to-end test: creates a real Fabric 26.4 server in scratch on a free ephemeral port (never
// 25565/25566/19132), adds 12 real popular Modrinth Fabric 26.4 mods one by one (including dependency chains,
// a missing-dependency manual jar auto-install, and a client-only mod auto-move), and proves real Java reaches
// "Done (" after EVERY SINGLE add. Skipped when offline unless SEEDHOST_LIVE_FABRIC_MODS=1.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { ModrinthClient } from '../dist/src/core/modrinth.js';
import { compareFabricVersions, readInstalledFabricLoader } from '../dist/src/core/fabric-loader.js';
import { exportClientMrpack } from '../dist/src/core/mrpack.js';
import { readZip } from '../dist/src/core/zip.js';

const live = process.env.SEEDHOST_LIVE_FABRIC_MODS === '1';
const defaultJava = process.env.APPDATA
  ? path.join(process.env.APPDATA, 'SeedHost', 'runtimes', 'java-runtime-epsilon', 'bin', 'java.exe')
  : '';
const javaExecutable = process.env.SEEDHOST_SETUP_LIVE_JAVA || defaultJava;
const RESERVED_PORTS = new Set([25565, 25566, 19132, 47625, 47626, 47627, 47640]);

async function allocateFreePort() {
  for (let attempt = 0; attempt < 20; attempt++) {
    const port = await new Promise((resolve, reject) => {
      const server = net.createServer();
      server.unref();
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        server.close(() => resolve(addr.port));
      });
    });
    if (!RESERVED_PORTS.has(port)) return port;
  }
  throw new Error('Could not allocate a non-reserved ephemeral port');
}

const MODS = [
  { slug: 'fabric-api', label: 'Fabric API', mode: 'install', targets: ['server'] },
  { slug: 'lithium', label: 'Lithium', mode: 'install', targets: ['server'] },
  { slug: 'clumps', label: 'Clumps', mode: 'install', targets: ['server'] },
  { slug: 'spark', label: 'spark', mode: 'install', targets: ['server'] },
  { slug: 'servercore', label: 'ServerCore', mode: 'install', targets: ['server'] },
  { slug: 'fallingtree', label: 'FallingTree', mode: 'install', targets: ['server'] },
  { slug: 'alternate-current', label: 'Alternate Current', mode: 'install', targets: ['server'] },
  { slug: 'carpet', label: 'Carpet Mod', mode: 'install', targets: ['server'] },
  { slug: 'servux', label: 'Servux', mode: 'install', targets: ['server'] },
  { slug: 'jade', label: 'Jade', mode: 'install', targets: ['server'] },
  // Manual jar drop of a mod whose required dependency (JamLib) is NOT yet installed: preflight must auto-install JamLib!
  { slug: 'rightclickharvest', label: 'RightClickHarvest (auto-dep)', mode: 'jar-drop-auto-dep', expectFix: /Added .*JamLib/i },
  // Popular mod pulling Fabric Language Kotlin via Modrinth dependency resolution + Cloth Config API:
  { slug: 'cloth-config', label: 'Cloth Config API', mode: 'install', targets: ['server'] },
  // Manual jar drop of a client-only mod (Sodium) into server mods: preflight must auto-move to players' mods!
  { slug: 'sodium', label: 'Sodium (client-only auto-move)', mode: 'jar-drop-client-only', expectFix: /Moved Sodium to the players' mods/i },
];

test('LIVE Fabric 26.4 server reaches Done after adding 13 popular Modrinth mods one by one', { skip: !live, timeout: 900_000 }, async (t) => {
  const scratch = process.env.TMPDIR;
  assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'Live artifacts must stay in Hermes scratch TMPDIR');
  assert.ok(javaExecutable && await stat(javaExecutable).then(() => true, () => false), `Java 25 executable not found: ${javaExecutable}`);

  const root = await mkdtemp(path.join(scratch, 'fabric-live-mods-'));
  const port = await allocateFreePort();
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity(), {
    chooseServerPort: async () => port,
  });
  t.after(async () => {
    await app.close().catch(() => {});
    await rm(root, { recursive: true, force: true }).catch(() => {});
  });

  await app.open();
  await app.createServer({
    name: 'Live Fabric 26.4 QA',
    loader: 'fabric',
    gameVersion: '26.4',
    javaExecutable,
    memoryMiB: 2048,
    eulaAccepted: true,
  });

  const created = (await app.getState()).server;
  assert.ok(created, 'Fabric 26.4 server created');
  const installedLoader = await readInstalledFabricLoader(created.serverDir);
  assert.equal(installedLoader.layout, 'seedhost');
  assert.ok(installedLoader.version && compareFabricVersions(installedLoader.version, '0.20.1') >= 0, `expected Fabric Loader >= 0.20.1, got ${installedLoader.version}`);
  console.log(`[LIVE] Created Fabric 26.4 server on port ${port} with Fabric Loader ${installedLoader.version}`);

  // Bump startTimeoutSeconds slightly for first worldgen / heavy mod load.
  await app.saveProfile({ ...created.profile, startTimeoutSeconds: 180, stopTimeoutSeconds: 60 });

  const startAndVerifyDone = async (stepLabel) => {
    const t0 = Date.now();
    await app.startServer(true);
    const st = (await app.getState()).server;
    assert.equal(st.state, 'running', `${stepLabel}: server must reach running ("Done")`);
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    await app.stopServer();
    assert.equal((await app.getState()).server.state, 'offline', `${stepLabel}: server stopped cleanly`);
    return `${elapsed}s`;
  };

  const baselineTime = await startAndVerifyDone('Baseline (0 mods)');
  console.log(`[LIVE] Baseline (0 mods): Done in ${baselineTime}`);

  const modrinth = new ModrinthClient();
  const target = { loader: 'fabric', gameVersion: '26.4' };
  const results = [];

  for (const mod of MODS) {
    let version = '';
    let note = '';
    if (mod.mode === 'install') {
      const res = await app.installMod({ projectId: mod.slug, targets: mod.targets });
      const primary = res.installed.find((item) => item.title) ?? res.installed[0];
      version = primary?.versionNumber ?? '';
      note = res.installed.length > 1
        ? `Installed + ${res.installed.length - 1} dep(s): ${res.installed.map((i) => i.title).join(', ')}`
        : 'Installed via Modrinth';
    } else {
      const project = await modrinth.project(mod.slug, 'mod');
      const v = await modrinth.compatibleVersion(project.id, target, project.title);
      version = v.versionNumber;
      const dlDir = await mkdtemp(path.join(root, `dl-${mod.slug}-`));
      const jarPath = await modrinth.download(v.file, dlDir);
      await app.addMods('server', [jarPath]);
      const st = (await app.getState()).server;
      const fixes = st.modSafety?.notice?.fixes ?? [];
      assert.ok(fixes.some((line) => mod.expectFix.test(line)), `${mod.label}: expected fix matching ${mod.expectFix}, got: ${JSON.stringify(fixes)}`);
      note = fixes.join('; ');
      if (mod.mode === 'jar-drop-client-only') {
        const serverJars = await readdir(path.join(st.serverDir, 'mods'));
        assert.equal(serverJars.some((f) => /sodium/i.test(f)), false, 'Sodium removed from server mods/');
        assert.ok(st.mods.client.some((m) => /sodium/i.test(m.name)), 'Sodium moved into players client mods');
      }
    }
    const elapsed = await startAndVerifyDone(mod.label);
    const row = { mod: mod.label, slug: mod.slug, version, outcome: note, done: `Yes (${elapsed})` };
    results.push(row);
    console.log(`[LIVE] #${results.length} ${row.mod} (${row.version}): ${row.outcome} -> Done (${elapsed})`);
  }

  // Verify .mrpack export records the real installed Fabric Loader version.
  const mrpackPath = path.join(root, 'live-export.mrpack');
  await exportClientMrpack(created.serverDir, mrpackPath, { serverName: 'Live Fabric 26.4 QA' });
  const mrpackIndex = JSON.parse((await readZip(mrpackPath)).find((e) => e.name === 'modrinth.index.json').data.toString('utf8'));
  assert.equal(mrpackIndex.dependencies['fabric-loader'], installedLoader.version);
  console.log(`[LIVE] .mrpack export fabric-loader=${mrpackIndex.dependencies['fabric-loader']} (matches installed)`);
  t.diagnostic(JSON.stringify({ loader: installedLoader.version, port, modCount: results.length, results }, null, 2));
});
