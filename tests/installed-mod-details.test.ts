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
import { writeZip } from '../src/core/zip.js';

const renderer = 'file:///app/index.html';
const trusted = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
const sha512 = (data: Buffer) => createHash('sha512').update(data).digest('hex');

async function jarBytes(tag: string): Promise<Buffer> {
  await mkdir('.test-data', { recursive: true });
  const dir = await mkdtemp(path.resolve('.test-data/jar-'));
  try { await writeZip(path.join(dir, 'm.jar'), [{ name: 'fabric.mod.json', data: Buffer.from(`{"id":"lithium","v":"${tag}"}`) }]); return await readFile(path.join(dir, 'm.jar')); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

/** A local stand-in for api.modrinth.com: Lithium has 1.0.0 and 1.1.0; the hash, update and project endpoints use real shapes. */
async function fakeModrinth(t: TestContext) {
  const jars = new Map<string, Buffer>([['1.0.0', await jarBytes('1.0.0')], ['1.1.0', await jarBytes('1.1.0')], ['1.2.0', await jarBytes('1.2.0')]]);
  const published = ['1.1.0', '1.0.0'];
  const state = { tamper: false };
  let base = '';
  const version = (v: string) => ({
    id: `lith${v.replaceAll('.', '')}`, project_id: 'lith', name: `Lithium ${v}`, version_number: v, version_type: 'release', date_published: `2026-0${['1.0.0', '1.1.0', '1.2.0'].indexOf(v) + 1}-01T00:00:00Z`, loaders: ['fabric'], game_versions: ['1.21.1'], dependencies: [],
    files: [{ hashes: { sha512: state.tamper && v === published[0] ? 'f'.repeat(128) : sha512(jars.get(v)!), sha1: 'x' }, url: `${base}/cdn/${v}.jar`, filename: `lithium-${v}.jar`, primary: true, size: jars.get(v)!.length, file_type: null }],
  });
  const byHash = (hash: string) => published.find((v) => sha512(jars.get(v)!) === hash);
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url!, base);
    const json = (value: unknown, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      if (request.method === 'POST' && url.pathname === '/v2/version_files') {
        const { hashes, algorithm } = JSON.parse(body) as { hashes: string[]; algorithm: string };
        assert.equal(algorithm, 'sha512');
        return json(Object.fromEntries(hashes.flatMap((hash) => { const v = byHash(hash); return v ? [[hash, version(v)]] : []; })));
      }
      if (request.method === 'POST' && url.pathname === '/v2/version_files/update') {
        const { hashes, loaders, game_versions } = JSON.parse(body) as { hashes: string[]; loaders: string[]; game_versions: string[] };
        assert.deepEqual([loaders, game_versions], [['fabric'], ['1.21.1']], 'updates are filtered to the server loader and version');
        return json(Object.fromEntries(hashes.flatMap((hash) => byHash(hash) ? [[hash, version(published[0]!)]] : [])));
      }
      if (url.pathname === '/v2/projects') {
        const ids = JSON.parse(url.searchParams.get('ids')!) as string[];
        return json(ids.includes('lith') ? [{ id: 'lith', slug: 'lithium', title: 'Lithium', description: 'Game logic optimization.', downloads: 149000000,
          icon_url: 'https://cdn.modrinth.com/data/lith/icon.webp', client_side: 'optional', server_side: 'optional', project_type: 'mod' }] : []);
      }
      if (url.pathname === '/v2/project/lith/version') return json(published.map(version));
      const exact = /^\/v2\/version\/lith(\d+)$/.exec(url.pathname);
      if (exact) { const v = published.find((p) => p.replaceAll('.', '') === exact[1]); return v ? json(version(v)) : json({ error: 'not_found' }, 404); }
      if (url.pathname === '/v2/project/lith') return json({ id: 'lith', slug: 'lithium', title: 'Lithium', client_side: 'optional', server_side: 'optional', project_type: 'mod' });
      const match = /^\/cdn\/([\d.]+)\.jar$/.exec(url.pathname);
      if (match && jars.has(match[1]!)) { response.writeHead(200, { 'content-type': 'application/java-archive' }); return response.end(jars.get(match[1]!)); }
      json({ error: 'not_found' }, 404);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { client: new ModrinthClient({ apiBase: `${base}/v2`, downloadHosts: [new URL(base).host], userAgent: 'envosloth/seedhost/test' }), jars, published, state };
}

async function setup(t: TestContext, client: ModrinthClient, jars: Map<string, Buffer>) {
  await mkdir('.test-data', { recursive: true });
  const root = await mkdtemp(path.resolve('.test-data/mod-details-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  for (const file of ['.fabric/server/1.21.1/server.jar', 'versions/1.21.1/server-1.21.1.jar']) { await mkdir(path.dirname(path.join(source, file)), { recursive: true }); await writeFile(path.join(source, file), 'x'); }
  await mkdir(path.join(source, 'mods'), { recursive: true });
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  // Dropped in by hand, never installed through SeedHost: one Modrinth jar and one private jar.
  await writeFile(path.join(source, 'mods', 'lithium-fabric-old.jar'), jars.get('1.0.0')!);
  await writeFile(path.join(source, 'mods', 'custom-tweaks-2.0.jar'), Buffer.from('private jar'));
  const host = new SeedHostApplication(path.join(root, 'profile'), await createIdentity(), { modrinth: client });
  t.after(() => host.close().catch(() => {}));
  await host.open();
  await host.importExisting(source, true);
  return host;
}

test('installed mods are identified by hash and shown with Modrinth title, summary, icon and available update', async (t) => {
  const { client, jars } = await fakeModrinth(t);
  const host = await setup(t, client, jars);
  const details = await host.describeInstalledMods();
  assert.equal(details.error, null);
  const byName = Object.fromEntries(details.mods.map((mod) => [mod.name, mod]));
  assert.deepEqual(Object.keys(byName).sort(), ['custom-tweaks-2.0.jar', 'lithium-fabric-old.jar']);
  const lith = byName['lithium-fabric-old.jar']!;
  assert.deepEqual([lith.origin, lith.title, lith.slug, lith.description, lith.iconUrl, lith.versionNumber, lith.update],
    ['identified', 'Lithium', 'lithium', 'Game logic optimization.', 'https://cdn.modrinth.com/data/lith/icon.webp', '1.0.0', { versionNumber: '1.1.0' }]);
  const custom = byName['custom-tweaks-2.0.jar']!;
  assert.deepEqual([custom.origin, custom.title, custom.iconUrl, custom.update], ['manual', null, null, null], 'unknown jars keep only local facts');
});

test('updating a mod swaps in the newest compatible version and records it; failures put the old jar back', async (t) => {
  const { client, jars, published, state } = await fakeModrinth(t);
  const host = await setup(t, client, jars);
  const serverDir = (await host.getState()).server!.serverDir;
  const result = await host.updateMod({ kind: 'server', name: 'lithium-fabric-old.jar' });
  assert.deepEqual(result, { updated: true, from: '1.0.0', to: '1.1.0', title: 'Lithium' });
  assert.deepEqual((await readdir(path.join(serverDir, 'mods'))).filter((f) => f.endsWith('.jar')).sort(), ['custom-tweaks-2.0.jar', 'lithium-1.1.0.jar']);
  assert.deepEqual(await readFile(path.join(serverDir, 'mods', 'lithium-1.1.0.jar')), jars.get('1.1.0'));
  const after = (await host.describeInstalledMods()).mods.find((mod) => mod.name === 'lithium-1.1.0.jar')!;
  assert.deepEqual([after.origin, after.versionNumber, after.update], ['modrinth', '1.1.0', null], 'now tracked by the mod index and up to date');
  assert.deepEqual(await host.updateMod({ kind: 'server', name: 'lithium-1.1.0.jar' }), { updated: false, from: '1.1.0', to: '1.1.0', title: 'Lithium' });

  // A newer release whose download fails verification: nothing is lost.
  published.unshift('1.2.0'); state.tamper = true;
  await assert.rejects(host.updateMod({ kind: 'server', name: 'lithium-1.1.0.jar' }), /Kept the old version/);
  assert.deepEqual(await readFile(path.join(serverDir, 'mods', 'lithium-1.1.0.jar')), jars.get('1.1.0'));
  assert.equal((await host.getState()).server!.mods.server.find((mod) => mod.name === 'lithium-1.1.0.jar')?.source?.versionNumber, '1.1.0', 'index restored');
  assert.equal((await readdir(path.join(serverDir, 'mods'))).includes('lithium-1.2.0.jar'), false);

  await assert.rejects(host.updateMod({ kind: 'server', name: 'custom-tweaks-2.0.jar' }), /isn’t on Modrinth/);
  assert.deepEqual(await readFile(path.join(serverDir, 'mods', 'custom-tweaks-2.0.jar')), Buffer.from('private jar'));
});

test('a Modrinth outage still lists installed mods with their local facts', async (t) => {
  const { jars } = await fakeModrinth(t);
  const offline = new ModrinthClient({ apiBase: 'http://127.0.0.1:9/v2', userAgent: 'envosloth/seedhost/test', timeoutMs: 2000 });
  const host = await setup(t, offline, jars);
  const details = await host.describeInstalledMods();
  assert.ok(details.error, 'the outage is reported');
  assert.deepEqual(details.mods.map((mod) => [mod.name, mod.origin, mod.title]).sort(), [['custom-tweaks-2.0.jar', 'manual', null], ['lithium-fabric-old.jar', 'manual', null]]);
});

test('installed-mod IPC payloads are validated', () => {
  assert.deepEqual(validateCall('updateMod', { kind: 'server', name: 'lithium-1.1.0.jar' }, renderer, renderer, trusted), { kind: 'server', name: 'lithium-1.1.0.jar' });
  assert.deepEqual(validateCall('describeInstalledMods', undefined, renderer, renderer, trusted), {});
  for (const [method, payload] of [['updateMod', { kind: 'server', name: '../x.jar' }], ['updateMod', { kind: 'both', name: 'a.jar' }], ['updateMod', { kind: 'server', name: 'a.jar', extra: 1 }], ['describeInstalledMods', { id: 'x' }]] as const)
    assert.throws(() => validateCall(method, payload, renderer, renderer, trusted), Error, `${method} ${JSON.stringify(payload)}`);
});
