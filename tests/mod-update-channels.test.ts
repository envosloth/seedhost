import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../src/core/peer-transport.js';
import { SeedHostApplication } from '../src/core/application.js';
import { validateCall } from '../src/core/ipc-policy.js';
import { ModrinthClient } from '../src/core/modrinth.js';
import { MOD_INDEX_FILE, readModIndex } from '../src/core/mod-index.js';
import { writeZip } from '../src/core/zip.js';

// The Update banner and the Update button must agree: both offer the newest version on the installed one's channel
// or a more stable one (release < beta < alpha), never an older one, always for the world's loader and Minecraft version.

const renderer = 'file:///app/index.html';
const trusted = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
const sha512 = (data: Buffer) => createHash('sha512').update(data).digest('hex');
type Channel = 'release' | 'beta' | 'alpha';
interface FakeVersion { id: string; number: string; type: Channel; date: string; gameVersions?: string[] }
interface FakeProject { id: string; title: string; versions: FakeVersion[] }

async function jarBytes(projectId: string, version: string): Promise<Buffer> {
  await mkdir('.test-data', { recursive: true });
  const dir = await mkdtemp(path.resolve('.test-data/jar-'));
  try {
    await writeZip(path.join(dir, 'm.jar'), [{ name: 'fabric.mod.json', data: Buffer.from(JSON.stringify({ schemaVersion: 1, id: projectId.toLowerCase(), version })) }]);
    return await readFile(path.join(dir, 'm.jar'));
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** api.modrinth.com stand-in. /version_files/update answers like the real one: the newest compatible version of ANY type. */
async function fakeModrinth(t: TestContext, projects: FakeProject[]) {
  const jars = new Map<string, Buffer>();
  for (const project of projects) for (const v of project.versions) jars.set(v.id, await jarBytes(project.id, v.number));
  const state = { tamper: new Set<string>(), requests: [] as string[] };
  let base = '';
  const owner = (versionId: string) => projects.find((p) => p.versions.some((v) => v.id === versionId))!;
  const raw = (v: FakeVersion) => {
    const project = owner(v.id);
    return { id: v.id, project_id: project.id, name: `${project.title} ${v.number}`, version_number: v.number, version_type: v.type, date_published: v.date,
      loaders: ['fabric'], game_versions: v.gameVersions ?? ['1.21.1'], dependencies: [],
      files: [{ hashes: { sha512: state.tamper.has(v.id) ? 'f'.repeat(128) : sha512(jars.get(v.id)!), sha1: 'x' }, url: `${base}/cdn/${v.id}.jar`,
        filename: `${project.id.toLowerCase()}-${v.number}.jar`, primary: true, size: jars.get(v.id)!.length, file_type: null }] };
  };
  const all = () => projects.flatMap((p) => p.versions);
  const byHash = (hash: string) => all().find((v) => sha512(jars.get(v.id)!) === hash);
  const compatible = (v: FakeVersion) => (v.gameVersions ?? ['1.21.1']).includes('1.21.1');
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url!, base);
    state.requests.push(`${request.method} ${url.pathname}`);
    const json = (value: unknown, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      if (request.method === 'POST' && url.pathname === '/v2/version_files') {
        const { hashes } = JSON.parse(body) as { hashes: string[] };
        return json(Object.fromEntries(hashes.flatMap((hash) => { const v = byHash(hash); return v ? [[hash, raw(v)]] : []; })));
      }
      if (request.method === 'POST' && url.pathname === '/v2/version_files/update') {
        const { hashes } = JSON.parse(body) as { hashes: string[] };
        return json(Object.fromEntries(hashes.flatMap((hash) => {
          const v = byHash(hash); if (!v) return [];
          const newest = owner(v.id).versions.filter(compatible).sort((a, b) => b.date.localeCompare(a.date))[0]!;
          return [[hash, raw(newest)]];
        })));
      }
      if (url.pathname === '/v2/projects') {
        const ids = JSON.parse(url.searchParams.get('ids')!) as string[];
        return json(projects.filter((p) => ids.includes(p.id)).map((p) => ({ id: p.id, slug: p.id.toLowerCase(), title: p.title, description: `${p.title} mod.`, downloads: 1000,
          icon_url: null, client_side: 'optional', server_side: 'optional', project_type: 'mod' })));
      }
      if (url.pathname === '/v2/versions') {
        const ids = JSON.parse(url.searchParams.get('ids')!) as string[];
        return json(all().filter((v) => ids.includes(v.id)).map(raw));
      }
      let match = /^\/v2\/project\/([\w-]+)\/version$/.exec(url.pathname);
      if (match) {
        const project = projects.find((p) => p.id === match![1]);
        if (!project) return json({ error: 'not_found' }, 404);
        const games = JSON.parse(url.searchParams.get('game_versions') ?? '[]') as string[];
        return json(project.versions.filter((v) => !games.length || games.some((g) => (v.gameVersions ?? ['1.21.1']).includes(g)))
          .sort((a, b) => b.date.localeCompare(a.date)).map(raw));
      }
      match = /^\/v2\/project\/([\w-]+)$/.exec(url.pathname);
      if (match) {
        const project = projects.find((p) => p.id === match![1]);
        return project ? json({ id: project.id, slug: project.id.toLowerCase(), title: project.title, client_side: 'optional', server_side: 'optional', project_type: 'mod' }) : json({ error: 'not_found' }, 404);
      }
      match = /^\/v2\/version\/([\w-]+)$/.exec(url.pathname);
      if (match) { const v = all().find((x) => x.id === match![1]); return v ? json(raw(v)) : json({ error: 'not_found' }, 404); }
      match = /^\/cdn\/([\w-]+)\.jar$/.exec(url.pathname);
      if (match && jars.has(match[1]!)) { response.writeHead(200, { 'content-type': 'application/java-archive' }); return response.end(jars.get(match[1]!)); }
      json({ error: 'not_found' }, 404);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { client: new ModrinthClient({ apiBase: `${base}/v2`, downloadHosts: [new URL(base).host], userAgent: 'envosloth/seedhost/test' }), jars, state };
}

/** A Fabric 1.21.1 server whose mods/ holds the given versions, dropped in by hand (identified by hash). */
async function setup(t: TestContext, client: ModrinthClient, jars: Map<string, Buffer>, installed: string[]) {
  await mkdir('.test-data', { recursive: true });
  const root = await mkdtemp(path.resolve('.test-data/mod-channels-'));
  const source = path.join(root, 'source');
  for (const file of ['.fabric/server/1.21.1/server.jar', 'versions/1.21.1/server-1.21.1.jar']) { await mkdir(path.dirname(path.join(source, file)), { recursive: true }); await writeFile(path.join(source, file), 'x'); }
  await mkdir(path.join(source, 'mods'), { recursive: true });
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  for (const id of installed) await writeFile(path.join(source, 'mods', `${id}-by-hand.jar`), jars.get(id)!);
  const host = new SeedHostApplication(path.join(root, 'profile'), await createIdentity(), { modrinth: client });
  t.after(async () => { await host.close().catch(() => {}); await rm(root, { recursive: true, force: true }); });
  await host.open();
  await host.importExisting(source, true);
  return { host, serverDir: (await host.getState()).server!.serverDir };
}

const banner = async (host: SeedHostApplication) => Object.fromEntries((await host.describeInstalledMods()).mods.map((mod) => [mod.title ?? mod.name, mod.update?.versionNumber ?? null]));
const jarsIn = async (serverDir: string) => (await readdir(path.join(serverDir, 'mods'))).filter((f) => f.endsWith('.jar')).sort();

const RELEASES: FakeProject = { id: 'relA', title: 'Release Mod', versions: [
  { id: 'relA100', number: '1.0.0', type: 'release', date: '2026-01-01T00:00:00Z' },
  { id: 'relA110', number: '1.1.0', type: 'release', date: '2026-02-01T00:00:00Z' },
  { id: 'relA120', number: '1.2.0', type: 'release', date: '2026-03-01T00:00:00Z', gameVersions: ['1.21.4'] },
] };
const BETA_ONLY: FakeProject = { id: 'betaOnly', title: 'Careful Mod', versions: [
  { id: 'betaOnly100', number: '1.0.0', type: 'release', date: '2026-01-01T00:00:00Z' },
  { id: 'betaOnly110b', number: '1.1.0-beta.1', type: 'beta', date: '2026-02-01T00:00:00Z' },
] };
const ALPHAS: FakeProject = { id: 'alphaP', title: 'Alpha Mod', versions: [
  { id: 'alphaP090', number: '0.9.0', type: 'release', date: '2025-12-01T00:00:00Z' },
  { id: 'alphaP100a', number: '0.10.0-alpha.1', type: 'alpha', date: '2026-01-01T00:00:00Z' },
  { id: 'alphaP100b', number: '0.10.0-alpha.2', type: 'alpha', date: '2026-02-01T00:00:00Z' },
] };
const BETA_TO_RELEASE: FakeProject = { id: 'betaR', title: 'Beta Mod', versions: [
  { id: 'betaR100b', number: '1.0.0-beta.3', type: 'beta', date: '2026-01-01T00:00:00Z' },
  { id: 'betaR100', number: '1.0.0', type: 'release', date: '2026-02-01T00:00:00Z' },
  { id: 'betaR110a', number: '1.1.0-alpha.1', type: 'alpha', date: '2026-03-01T00:00:00Z' },
] };

test('release install: the banner and the button both pick the newer release for this Minecraft version, and the banner goes away', async (t) => {
  const { client, jars } = await fakeModrinth(t, [RELEASES]);
  const { host, serverDir } = await setup(t, client, jars, ['relA100']);
  assert.deepEqual(await banner(host), { 'Release Mod': '1.1.0' });
  assert.deepEqual(await host.updateMod({ kind: 'server', name: 'relA100-by-hand.jar' }), { updated: true, from: '1.0.0', to: '1.1.0', title: 'Release Mod' });
  assert.deepEqual(await jarsIn(serverDir), ['rela-1.1.0.jar']);
  assert.deepEqual(await banner(host), { 'Release Mod': null }, 'banner gone after the update');
});

test('release install with only a newer beta: no banner, and the button changes nothing', async (t) => {
  const { client, jars } = await fakeModrinth(t, [BETA_ONLY]);
  const { host, serverDir } = await setup(t, client, jars, ['betaOnly100']);
  assert.deepEqual(await banner(host), { 'Careful Mod': null }, 'a release install is never offered a beta');
  const result = await host.updateMod({ kind: 'server', name: 'betaOnly100-by-hand.jar' });
  assert.equal(result.updated, false);
  assert.deepEqual(await jarsIn(serverDir), ['betaOnly100-by-hand.jar']);
});

test('alpha install: offered the newer alpha, and the button installs exactly that one (never the older release)', async (t) => {
  const { client, jars } = await fakeModrinth(t, [ALPHAS]);
  const { host, serverDir } = await setup(t, client, jars, ['alphaP100a']);
  assert.deepEqual(await banner(host), { 'Alpha Mod': '0.10.0-alpha.2' });
  const result = await host.updateMod({ kind: 'server', name: 'alphaP100a-by-hand.jar' });
  assert.deepEqual(result, { updated: true, from: '0.10.0-alpha.1', to: '0.10.0-alpha.2', title: 'Alpha Mod' });
  assert.deepEqual(await jarsIn(serverDir), ['alphap-0.10.0-alpha.2.jar']);
  assert.deepEqual(await banner(host), { 'Alpha Mod': null });
});

test('beta install: offered the newer release, not a newer alpha; the button matches the banner', async (t) => {
  const { client, jars } = await fakeModrinth(t, [BETA_TO_RELEASE]);
  const { host, serverDir } = await setup(t, client, jars, ['betaR100b']);
  assert.deepEqual(await banner(host), { 'Beta Mod': '1.0.0' });
  assert.deepEqual(await host.updateMod({ kind: 'server', name: 'betaR100b-by-hand.jar' }), { updated: true, from: '1.0.0-beta.3', to: '1.0.0', title: 'Beta Mod' });
  assert.deepEqual(await jarsIn(serverDir), ['betar-1.0.0.jar']);
  assert.deepEqual(await banner(host), { 'Beta Mod': null }, 'a release install is not offered the alpha');
});

test('an update that cannot be installed says why and stops offering that version', async (t) => {
  const { client, jars, state } = await fakeModrinth(t, [RELEASES]);
  const { host, serverDir } = await setup(t, client, jars, ['relA100']);
  state.tamper.add('relA110');
  await assert.rejects(host.updateMod({ kind: 'server', name: 'relA100-by-hand.jar' }), /Kept the old version/);
  assert.deepEqual(await jarsIn(serverDir), ['relA100-by-hand.jar']);
  assert.deepEqual(await banner(host), { 'Release Mod': null }, 'the banner for the version that failed is hidden');
});

test('Update all: one backup first, every mod through the same rule, reports what updated and what could not', async (t) => {
  const broken: FakeProject = { id: 'brokenB', title: 'Broken Mod', versions: [
    { id: 'brokenB100', number: '2.0.0', type: 'release', date: '2026-01-01T00:00:00Z' },
    { id: 'brokenB110', number: '2.1.0', type: 'release', date: '2026-02-01T00:00:00Z' },
  ] };
  const { client, jars, state } = await fakeModrinth(t, [RELEASES, ALPHAS, BETA_ONLY, broken]);
  const { host, serverDir } = await setup(t, client, jars, ['relA100', 'alphaP100a', 'betaOnly100', 'brokenB100']);
  state.tamper.add('brokenB110');
  assert.deepEqual(await banner(host), { 'Release Mod': '1.1.0', 'Alpha Mod': '0.10.0-alpha.2', 'Careful Mod': null, 'Broken Mod': '2.1.0' });
  const before = (await host.listSnapshots()).length;
  const result = await host.updateAllMods();
  assert.deepEqual(result.updated.map((m) => [m.title, m.from, m.to]).sort(), [['Alpha Mod', '0.10.0-alpha.1', '0.10.0-alpha.2'], ['Release Mod', '1.0.0', '1.1.0']]);
  assert.deepEqual(result.failed.map((m) => m.title), ['Broken Mod']);
  assert.match(result.failed[0]!.reason, /\S/);
  const snapshots = await host.listSnapshots();
  assert.equal(snapshots.length, before + 1, 'exactly one backup');
  assert.equal(snapshots.filter((s) => s.note === 'Before updating mods').length, 1);
  assert.deepEqual(await jarsIn(serverDir), ['alphap-0.10.0-alpha.2.jar', 'betaOnly100-by-hand.jar', 'brokenB100-by-hand.jar', 'rela-1.1.0.jar']);
  assert.deepEqual(await banner(host), { 'Release Mod': null, 'Alpha Mod': null, 'Careful Mod': null, 'Broken Mod': null });
});

test('Update all IPC takes no payload', () => {
  assert.deepEqual(validateCall('updateAllMods', undefined, renderer, renderer, trusted), {});
  assert.throws(() => validateCall('updateAllMods', { kind: 'server' }, renderer, renderer, trusted));
});

test('a mod list with the same file recorded twice is read back once', async (t) => {
  await mkdir('.test-data', { recursive: true });
  const dir = await mkdtemp(path.resolve('.test-data/mod-index-dup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = { provider: 'modrinth', projectId: 'P7dR8mSH', versionId: 'nhe4QKNC', slug: 'fabric-api', title: 'Fabric API', versionNumber: '0.169.0+26.3', sha512: 'a'.repeat(128), loader: 'fabric', gameVersion: '26.3' };
  const mods = [{ kind: 'server', name: 'fabric-api-0.169.0+26.3.jar', source }, { kind: 'server', name: 'fabric-api-0.169.0+26.3.jar', source },
    { kind: 'client', name: 'fabric-api-0.169.0+26.3.jar', source }];
  await writeFile(path.join(dir, MOD_INDEX_FILE), JSON.stringify({ version: 1, target: { loader: 'fabric', gameVersion: '26.3' }, mods }));
  const index = await readModIndex(dir);
  assert.deepEqual(index.mods.map((m) => `${m.kind}/${m.name}`), ['server/fabric-api-0.169.0+26.3.jar', 'client/fabric-api-0.169.0+26.3.jar'], 'server and client copies are both kept; the repeat is dropped');
});
