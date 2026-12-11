// Fabric-shaped test fixtures: real fabric.mod.json shapes inside real ZIP jars, and a loopback stand-in for
// meta.fabricmc.net + maven.fabricmc.net. NOT Fabric, NOT Java, NOT Minecraft.
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { writeZip } from '../dist/src/core/zip.js';

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Bytes of a jar holding `files` ({ name: string|Buffer }), built with the app's own zip writer (deflate). */
export async function jarBytes(scratch, files) {
  const dir = await mkdtemp(path.join(scratch, 'fabric-jar-'));
  try {
    const target = path.join(dir, 'out.jar');
    await writeZip(target, Object.entries(files).map(([name, data]) => ({ name, data: Buffer.isBuffer(data) ? data : Buffer.from(data) })));
    return await readFile(target);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** A mod jar shaped like the real ones: Clumps (no nested jars) or Fabric API (nested `META-INF/jars/*.jar`). */
export async function modJar(scratch, { id, name, version = '1.0.0', depends = {}, nested = [], environment = '*', breaks, provides }) {
  const files = {};
  const jars = [];
  for (const inner of nested) {
    const file = `META-INF/jars/${inner.id}-${inner.version ?? '1.0.0'}.jar`;
    files[file] = await modJar(scratch, inner);
    jars.push({ file });
  }
  const json = { schemaVersion: 1, id, name, version, environment, depends, ...(breaks ? { breaks } : {}), ...(provides ? { provides } : {}), ...(jars.length ? { jars } : {}) };
  files['fabric.mod.json'] = JSON.stringify(json, null, 2).replaceAll('\n', '\r\n');
  files[`${id.replaceAll('-', '_')}/Marker.class`] = Buffer.from('not a class');
  return jarBytes(scratch, files);
}

/** The real Clumps 26.4.1 fabric.mod.json requirement, and Fabric API 0.169.3+26.4 with two of its real submodules. */
export const clumps = { id: 'clumps', name: 'Clumps', version: '26.4.1', depends: { fabricloader: '>=0.20.1', java: '>=25', minecraft: '26.4' } };
export const fabricApi = {
  id: 'fabric-api', name: 'Fabric API', version: '0.169.3+26.4', depends: { fabricloader: '>=0.20.0', java: '>=25', minecraft: '~26.4-' },
  nested: [
    { id: 'fabric-api-base', name: 'Fabric API Base', version: '2.1.2+59cb0b3b72', depends: { fabricloader: '>=0.20.0' } },
    { id: 'fabric-advancement-api-v1', name: 'Fabric Advancement API (v1)', version: '1.0.11+766e951b72', depends: { fabricloader: '>=0.20.0', 'fabric-api-base': '*' } },
  ],
};

export const loaderJar = (scratch, version) => jarBytes(scratch, {
  'fabric.mod.json': JSON.stringify({ schemaVersion: 1, id: 'fabricloader', name: 'Fabric Loader', version, environment: '*', jars: [{ file: 'META-INF/jars/mixinextras-fabric-0.5.5.jar' }] }, null, 2),
  'net/fabricmc/loader/impl/launch/knot/KnotServer.class': Buffer.from('not a class'),
});

/** A Fabric server folder laid out exactly as Seed Hosting's own Fabric setup writes it. */
export async function fabricServerDir(scratch, dir, { loader = '0.19.5', gameVersion = '26.4', mods = [] } = {}) {
  await mkdir(path.join(dir, 'libraries'), { recursive: true });
  await mkdir(path.join(dir, 'mods'), { recursive: true });
  await writeFile(path.join(dir, 'libraries', 'lib-0.jar'), await jarBytes(scratch, { 'org/objectweb/asm/Opcodes.class': 'asm' }));
  await writeFile(path.join(dir, 'libraries', 'lib-1.jar'), await loaderJar(scratch, loader));
  const manifest = 'Manifest-Version: 1.0\r\nMain-Class: net.fabricmc.loader.impl.launch.server.FabricServerLauncher\r\nClass-Path: libraries/lib-0.jar libraries/lib-1.jar\r\n\r\n';
  await writeZip(path.join(dir, 'fabric-server-launch.jar'), [
    { name: 'META-INF/MANIFEST.MF', data: Buffer.from(manifest) },
    { name: 'fabric-server-launch.properties', data: Buffer.from('launch.mainClass=net.fabricmc.loader.impl.launch.knot.KnotServer\n') },
  ]);
  await writeFile(path.join(dir, 'server.jar'), 'fixture vanilla server bytes');
  await writeFile(path.join(dir, 'fabric-server-launcher.properties'), 'serverJar=server.jar\n');
  await writeFile(path.join(dir, 'seedhost-mods.json'), JSON.stringify({ version: 1, target: { loader: 'fabric', gameVersion }, mods: [] }));
  for (const mod of mods) await writeFile(path.join(dir, 'mods', `${mod.id}-${mod.version ?? '1.0.0'}.jar`), await modJar(scratch, mod));
  return dir;
}

/**
 * Loopback meta.fabricmc.net + maven.fabricmc.net. `loaders` is newest first, like the real list:
 * [{ version, stable }]. Every loader's server profile has the real 26.x layout (asm + fabric-loader, no intermediary).
 */
export async function fakeFabricMeta(t, scratch, { gameVersion = '26.4', loaders = [{ version: '0.20.1', stable: true }, { version: '0.20.0', stable: false }, { version: '0.19.5', stable: false }], down = false } = {}) {
  const requests = [];
  const asm = await jarBytes(scratch, { 'org/objectweb/asm/Opcodes.class': 'asm 9.10.1' });
  const loaderJars = new Map();
  for (const { version } of loaders) loaderJars.set(version, await loaderJar(scratch, version));
  let origin;
  const server = createServer((req, res) => {
    requests.push(req.url);
    if (down) { res.statusCode = 503; return res.end('down'); }
    const send = (body) => res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    if (req.url === `/v2/versions/loader/${gameVersion}`) {
      return send(loaders.map(({ version, stable }) => ({ loader: { separator: '.', maven: `net.fabricmc:fabric-loader:${version}`, version, stable }, intermediary: { maven: 'net.fabricmc:intermediary:0.0.0', version: '0.0.0', stable: true }, launcherMeta: { version: 2, min_java_version: 8 } })));
    }
    const profile = new RegExp(`^/v2/versions/loader/${gameVersion.replaceAll('.', '\\.')}/([^/]+)/server/json$`).exec(req.url);
    if (profile && loaderJars.has(profile[1])) {
      return send({ id: `fabric-loader-${profile[1]}-${gameVersion}`, inheritsFrom: gameVersion, type: 'release', mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotServer', arguments: { game: [], jvm: ['-XX:+UnlockDiagnosticVMOptions', '-XX:-UseBASE64Intrinsics'] }, libraries: [
        { name: 'org.ow2.asm:asm:9.10.1', url: origin + '/', sha256: sha256(asm), size: asm.length },
        { name: `net.fabricmc:fabric-loader:${profile[1]}`, url: origin + '/' },
      ] });
    }
    if (req.url === '/org/ow2/asm/asm/9.10.1/asm-9.10.1.jar') return send(asm);
    const loaderFile = /^\/net\/fabricmc\/fabric-loader\/([^/]+)\/fabric-loader-\1\.jar(\.sha256)?$/.exec(req.url);
    if (loaderFile && loaderJars.has(loaderFile[1])) return send(loaderFile[2] ? sha256(loaderJars.get(loaderFile[1])) : loaderJars.get(loaderFile[1]));
    res.statusCode = 404; res.end('missing');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  return { origin, requests, setDown(value) { down = value; } };
}

/**
 * A stand-in for Java + Fabric Loader (a node script, NOT Java): it checks the installed loader against the mods'
 * requirements with the app's own reader, then fails exactly like Fabric does, or reports Done and waits for `stop`.
 */
export const FAKE_FABRIC_SERVER = `import { readInstalledFabricLoader, readFabricModRequirements, fabricVersionSatisfies } from ${JSON.stringify(new URL('../dist/src/core/fabric-loader.js', import.meta.url).href)};
import { createInterface } from 'node:readline';
const installed = await readInstalledFabricLoader(process.cwd());
console.log('[main/INFO]: Loading Minecraft 26.4 with Fabric Loader ' + installed.version);
// A mod the metadata check can't see a problem with, but that crashes the server while it starts (like a buggy mod).
const { readdirSync } = await import('node:fs');
if (readdirSync('mods').some((name) => /crashy/i.test(name))) {
  console.log('[main/ERROR]: Failed to start the minecraft server');
  console.log("java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'crashy' at 'net.example.Crashy'!");
  process.exit(1);
}
const unmet = (await readFabricModRequirements(process.cwd())).filter((mod) => mod.loader.some((range) => fabricVersionSatisfies(installed.version, range) === false));
if (unmet.length) {
  console.log('[main/ERROR]: Incompatible mods found!');
  console.log('net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!');
  for (const mod of unmet) console.log("\\t - Mod '" + mod.name + "' (" + mod.modId + ') ' + mod.version + ' requires version ' + mod.loader[0].replace('>=', '') + " or later of mod 'Fabric Loader' (fabricloader), but only the wrong version is present: " + installed.version + '!');
  process.exit(1);
}
console.log('[Server thread/INFO]: Done (0.5s)! For help, type "help"');
const input = createInterface({ input: process.stdin });
input.on('line', (line) => { if (line === 'stop') { console.log('Stopping server'); process.exit(0); } });
`;

/**
 * Loopback api.modrinth.com: `projects` = [{ id, slug, title, client_side, server_side, versions: [{ id, number, game_versions,
 * loaders, bytes, dependencies, date }] }]. Downloads come from the same loopback origin.
 */
export async function fakeModrinth(t, projects) {
  const { ModrinthClient } = await import('../dist/src/core/modrinth.js');
  const sha512 = (bytes) => createHash('sha512').update(bytes).digest('hex');
  const requests = [];
  let base;
  const files = new Map();
  const versionJson = (project, v) => {
    const filename = v.filename ?? `${project.slug}-${v.number}.jar`;
    files.set(filename, v.bytes);
    return { id: v.id, project_id: project.id, version_number: v.number, version_type: 'release', date_published: v.date ?? '2026-12-01T00:00:00Z', loaders: v.loaders ?? ['fabric'], game_versions: v.game_versions ?? ['26.4'],
      files: [{ url: `${base}/files/${encodeURIComponent(filename)}`, filename, size: v.bytes.length, hashes: { sha512: sha512(v.bytes), sha1: '0'.repeat(40) }, primary: true }],
      dependencies: [...(v.dependencies ?? []).map((project_id) => ({ project_id, dependency_type: 'required' })), ...(v.incompatible ?? []).map((project_id) => ({ project_id, dependency_type: 'incompatible' }))] };
  };
  const find = (key) => projects.find((p) => p.id === key || p.slug === key);
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push(url.pathname);
    res.setHeader('content-type', 'application/json');
    const file = /^\/files\/(.+)$/.exec(url.pathname);
    if (file && files.has(decodeURIComponent(file[1]))) return res.end(files.get(decodeURIComponent(file[1])));
    const list = /^\/v2\/project\/([^/]+)\/version$/.exec(url.pathname);
    if (list && find(list[1])) {
      const project = find(list[1]);
      const loaders = JSON.parse(url.searchParams.get('loaders') ?? '[]'), games = JSON.parse(url.searchParams.get('game_versions') ?? '[]');
      return res.end(JSON.stringify(project.versions.map((v) => versionJson(project, v)).filter((v) => v.loaders.some((l) => loaders.includes(l)) && v.game_versions.some((g) => games.includes(g)))));
    }
    const one = /^\/v2\/project\/([^/]+)$/.exec(url.pathname);
    if (one && find(one[1])) { const p = find(one[1]); return res.end(JSON.stringify({ id: p.id, slug: p.slug, title: p.title, project_type: 'mod', client_side: p.client_side ?? 'required', server_side: p.server_side ?? 'required' })); }
    const single = /^\/v2\/version\/([^/]+)$/.exec(url.pathname);
    if (single) for (const p of projects) for (const v of p.versions) if (v.id === single[1]) return res.end(JSON.stringify(versionJson(p, v)));
    if (url.pathname === '/v2/version_files' || url.pathname === '/v2/version_files/update') {
      let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
        const wanted = JSON.parse(body || '{}').hashes ?? [];
        const out = {};
        for (const p of projects) for (const v of p.versions) { const json = versionJson(p, v); const h = json.files[0].hashes.sha512; if (wanted.includes(h)) out[h] = url.pathname.endsWith('update') ? versionJson(p, p.versions.at(-1)) : json; }
        res.end(JSON.stringify(out));
      });
      return;
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  return { client: new ModrinthClient({ apiBase: `${base}/v2`, downloadHosts: [new URL(base).host], userAgent: 'envosloth/seedhost/test' }), requests };
}
