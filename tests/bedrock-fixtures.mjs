import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { ModrinthClient } from '../dist/src/core/modrinth.js';
import { GeyserDownloads, GEYSER_MODRINTH_PROJECT, FLOODGATE_MODRINTH_PROJECT, FABRIC_API_PROJECT } from '../dist/src/core/bedrock.js';

// Fixture jars and fixture download/metadata servers on loopback only: nothing here downloads real Geyser,
// Floodgate or Fabric API, and the bytes below are synthetic zip-headed files, not the real plugins.
export const jar = (label) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('synthetic ' + label)]);
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const sha512 = (bytes) => createHash('sha512').update(bytes).digest('hex');

export const GEYSER = { version: '2.12.2', build: 1327 };
export const GEYSER_JARS = { spigot: ['Geyser-Spigot.jar', jar('geyser spigot')], fabric: ['Geyser-Fabric.jar', jar('geyser fabric')], neoforge: ['Geyser-NeoForge.jar', jar('geyser neoforge')] };
export const FLOODGATE_SPIGOT = ['floodgate-spigot.jar', jar('floodgate spigot')];

/** download.geysermc.org stand-in. `tamper` serves different bytes than the published SHA-256 for one platform. */
export async function geyserFixture(t, { tamper = null } = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push(url.pathname);
    const json = (value) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
    const base = `/v2/projects/geyser/versions/${GEYSER.version}/builds/${GEYSER.build}`;
    if (url.pathname === base) return json({ project_id: 'geyser', version: GEYSER.version, build: GEYSER.build,
      downloads: Object.fromEntries(Object.entries(GEYSER_JARS).map(([platform, [name, bytes]]) => [platform, { name, sha256: sha256(bytes) }])) });
    const download = new RegExp(`^${base}/downloads/(spigot|fabric|neoforge)$`).exec(url.pathname);
    if (download) { const [, bytes] = GEYSER_JARS[download[1]]; return res.end(download[1] === tamper ? jar('tampered') : bytes); }
    if (url.pathname === '/v2/projects/floodgate') return json({ project_id: 'floodgate', versions: ['2.2.4', '2.2.5'] });
    if (url.pathname === '/v2/projects/floodgate/versions/2.2.5/builds') return json({ project_id: 'floodgate', version: '2.2.5', builds: [
      { build: 140, downloads: { spigot: { name: 'floodgate-spigot.jar', sha256: 'f'.repeat(64) } } },
      { build: 141, downloads: { spigot: { name: FLOODGATE_SPIGOT[0], sha256: sha256(FLOODGATE_SPIGOT[1]) }, velocity: { name: 'floodgate-velocity.jar', sha256: 'e'.repeat(64) } } },
    ] });
    if (url.pathname === '/v2/projects/floodgate/versions/2.2.5/builds/141/downloads/spigot') return res.end(tamper === 'floodgate' ? jar('tampered') : FLOODGATE_SPIGOT[1]);
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  return { client: new GeyserDownloads({ testOnly: { origin: `http://127.0.0.1:${server.address().port}` } }), requests };
}

/** api.modrinth.com stand-in: Geyser's compatibility listing, Floodgate for Fabric/NeoForge and Fabric API. */
export async function modrinthFixture(t) {
  const requests = [];
  let base;
  const file = (name, bytes) => ({ url: `${base}/files/${name}`, filename: name, size: bytes.length, hashes: { sha512: sha512(bytes), sha1: '0'.repeat(40) }, primary: true });
  const files = new Map();
  const version = (id, project, number, loaders, gameVersions, name, bytes, dependencies = []) => {
    files.set(name, bytes);
    return { id, project_id: project, version_number: number, version_type: 'release', date_published: '2026-12-01T00:00:00Z', loaders, game_versions: gameVersions, files: [file(name, bytes)], dependencies };
  };
  const projects = {
    [FLOODGATE_MODRINTH_PROJECT]: { id: FLOODGATE_MODRINTH_PROJECT, slug: 'floodgate', title: 'Floodgate', project_type: 'mod', client_side: 'unsupported', server_side: 'required' },
    [FABRIC_API_PROJECT]: { id: FABRIC_API_PROJECT, slug: 'fabric-api', title: 'Fabric API', project_type: 'mod', client_side: 'required', server_side: 'required' },
  };
  const versions = () => ({
    [GEYSER_MODRINTH_PROJECT]: [
      { ...version('geyserPaper', GEYSER_MODRINTH_PROJECT, '2.12.2-b1327', ['paper', 'spigot'], ['1.21.1', '1.21.4'], 'Geyser-Spigot.jar', GEYSER_JARS.spigot[1]) },
      { ...version('geyserFabric', GEYSER_MODRINTH_PROJECT, '2.12.2-b1327', ['fabric'], ['1.21.4'], 'Geyser-Fabric-2.12.2-b1327.jar', GEYSER_JARS.fabric[1], [{ project_id: FABRIC_API_PROJECT, dependency_type: 'required' }]) },
      { ...version('geyserNeo', GEYSER_MODRINTH_PROJECT, '2.12.2-b1327', ['neoforge'], ['1.21.4'], 'Geyser-Neoforge-2.12.2-b1327.jar', GEYSER_JARS.neoforge[1]) },
    ],
    [FLOODGATE_MODRINTH_PROJECT]: [
      version('floodFabric', FLOODGATE_MODRINTH_PROJECT, '2.2.7-b69', ['fabric'], ['1.21.4'], 'Floodgate-Fabric-2.2.7-b69.jar', jar('floodgate fabric')),
      version('floodNeo', FLOODGATE_MODRINTH_PROJECT, '2.2.7-b69', ['neoforge'], ['1.21.4'], 'Floodgate-Neoforge-2.2.7-b69.jar', jar('floodgate neoforge')),
    ],
    [FABRIC_API_PROJECT]: [version('fabricApi', FABRIC_API_PROJECT, '0.110.0+1.21.4', ['fabric'], ['1.21.4'], 'fabric-api-0.110.0+1.21.4.jar', jar('fabric api'))],
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push(url.pathname);
    res.setHeader('content-type', 'application/json');
    const fileName = /^\/files\/(.+)$/.exec(url.pathname);
    if (fileName && files.has(decodeURIComponent(fileName[1]))) return res.end(files.get(decodeURIComponent(fileName[1])));
    const list = /^\/v2\/project\/([^/]+)\/version$/.exec(url.pathname);
    if (list) {
      const loaders = JSON.parse(url.searchParams.get('loaders') ?? '[]'), games = JSON.parse(url.searchParams.get('game_versions') ?? '[]');
      return res.end(JSON.stringify((versions()[list[1]] ?? []).filter((v) => v.loaders.some((l) => loaders.includes(l)) && v.game_versions.some((g) => games.includes(g)))));
    }
    const project = /^\/v2\/project\/([^/]+)$/.exec(url.pathname);
    if (project && projects[project[1]]) return res.end(JSON.stringify(projects[project[1]]));
    const single = /^\/v2\/version\/([^/]+)$/.exec(url.pathname);
    if (single) { const found = Object.values(versions()).flat().find((v) => v.id === single[1]); if (found) return res.end(JSON.stringify(found)); }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  return { client: new ModrinthClient({ apiBase: `${base}/v2`, downloadHosts: [new URL(base).host], userAgent: 'envosloth/seedhost/test' }), requests };
}

