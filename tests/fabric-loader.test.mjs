import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { clumps, fabricApi, fabricServerDir, modJar, jarBytes } from './fabric-fixtures.mjs';

const fabric = await import('../dist/src/core/fabric-loader.js').catch((error) => { if (error.code === 'ERR_MODULE_NOT_FOUND') return {}; throw error; });
const scratch = process.env.TMPDIR;
assert.ok(scratch, 'Tests require TMPDIR; never use application state');
async function root(t) {
  const dir = await mkdtemp(path.join(scratch, 'fabric-loader-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('Fabric version ranges follow Fabric Loader\'s own rules', () => {
  const { fabricVersionSatisfies: ok } = fabric;
  assert.equal(typeof ok, 'function', 'fabric-loader module exports fabricVersionSatisfies');
  assert.equal(ok('0.19.5', '>=0.20.1'), false);
  assert.equal(ok('0.20.1', '>=0.20.1'), true);
  assert.equal(ok('0.20.0', '>=0.20.1'), false);
  assert.equal(ok('0.21.0', '>=0.20.0'), true);
  assert.equal(ok('0.19.5', '*'), true);
  assert.equal(ok('0.19.5', ['>=0.20.0', '0.19.x']), true, 'an array means any of them');
  assert.equal(ok('0.16.4', '>=0.15 <0.16'), false, 'space means all of them');
  assert.equal(ok('0.15.11', '>=0.15 <0.16'), true);
  assert.equal(ok('0.20.3', '~0.20.1'), true);
  assert.equal(ok('0.21.0', '~0.20.1'), false);
  assert.equal(ok('0.99.0', '^0.20.1'), true, 'Fabric\'s ^ keeps the major version only');
  assert.equal(ok('1.0.0', '^0.20.1'), false);
  assert.equal(ok('26.4', '~26.4-'), true, 'a trailing dash only allows pre-releases');
  assert.equal(ok('26.4-1', '>=26.4-'), true, 'trailing dash sits below numeric pre-releases too');
  assert.equal(ok('26.5-1', '<26.5-'), false, '<X- excludes numeric pre-releases of X');
  assert.equal(ok('0.20.1', '>= 0.20.1 < 0.21.0'), true, 'spaces after comparison operators are handled');
  assert.equal(ok('0.20.2', '>= 0.20.1'), true, 'space after >= does not collapse to exact match');
  assert.equal(ok('0.20.1', '0.20.1'), true);
  assert.equal(ok('0.20.1-beta.2', '>=0.20.1'), false, 'a pre-release sorts before its release');
  assert.equal(ok('0.20.1', 'some ${version} placeholder'), null, 'unreadable ranges are unknown, never a refusal');
});

test('the requirements of every mod jar are read from fabric.mod.json, including Fabric API\'s nested modules', async (t) => {
  const dir = await root(t);
  const server = await fabricServerDir(dir, path.join(dir, 'server'), { mods: [clumps, fabricApi] });
  // Not a Fabric mod, not even a zip, and a plugin-style jar: none of them may block anything.
  await writeFile(path.join(server, 'mods', 'notes.jar'), 'not a zip');
  await writeFile(path.join(server, 'mods', 'readme.txt'), 'ignored');
  await writeFile(path.join(server, 'mods', 'plain.jar'), await jarBytes(dir, { 'plugin.yml': 'name: Plain' }));
  const mods = await fabric.readFabricModRequirements(server);
  const byId = Object.fromEntries(mods.map((mod) => [mod.modId, mod]));
  assert.deepEqual(Object.keys(byId).sort(), ['clumps', 'fabric-api']);
  assert.deepEqual(byId.clumps.loader, ['>=0.20.1']);
  assert.equal(byId.clumps.name, 'Clumps');
  assert.equal(byId.clumps.file, 'clumps-26.4.1.jar');
  assert.deepEqual(byId['fabric-api'].loader, ['>=0.20.0'], 'nested modules fold into the jar the player added');
  assert.equal(byId['fabric-api'].name, 'Fabric API');
});

test('a nested module can need more than its outer jar, and the need is still found', async (t) => {
  const dir = await root(t);
  const strictInner = { ...fabricApi, nested: [{ id: 'fabric-api-base', name: 'Fabric API Base', depends: { fabricloader: '>=0.21.0' } }] };
  const server = await fabricServerDir(dir, path.join(dir, 'server'), { mods: [strictInner] });
  const [api] = await fabric.readFabricModRequirements(server);
  assert.deepEqual([...api.loader].sort(), ['>=0.20.0', '>=0.21.0']);
});

test('the installed loader version is read from the server\'s own Fabric layout', async (t) => {
  const dir = await root(t);
  const server = await fabricServerDir(dir, path.join(dir, 'server'), { loader: '0.19.5' });
  assert.deepEqual(await fabric.readInstalledFabricLoader(server), { layout: 'seedhost', version: '0.19.5' });
  const vanilla = path.join(dir, 'vanilla'); await mkdir(vanilla);
  await writeFile(path.join(vanilla, 'server.jar'), 'x');
  assert.deepEqual(await fabric.readInstalledFabricLoader(vanilla), { layout: 'none', version: null });
  // The official Fabric installer's layout: the loader lives in a Maven folder. Recognised, not rewritten.
  const official = path.join(dir, 'official');
  await mkdir(path.join(official, 'libraries', 'net', 'fabricmc', 'fabric-loader', '0.16.10'), { recursive: true });
  await writeFile(path.join(official, 'fabric-server-launcher.properties'), 'serverJar=server.jar\n');
  await writeFile(path.join(official, 'libraries', 'net', 'fabricmc', 'fabric-loader', '0.16.10', 'fabric-loader-0.16.10.jar'), 'x');
  assert.deepEqual(await fabric.readInstalledFabricLoader(official), { layout: 'other', version: '0.16.10' });
});

test('the newest stable loader that suits every mod is chosen; none at all is reported', () => {
  const list = [{ version: '0.20.2', stable: false }, { version: '0.20.1', stable: true }, { version: '0.20.0', stable: false }, { version: '0.19.5', stable: false }];
  const need = (...ranges) => ranges.map((range, index) => ({ modId: `m${index}`, name: `Mod ${index}`, file: `m${index}.jar`, version: '1', loader: [range] }));
  assert.equal(fabric.chooseFabricLoader(list, need('>=0.20.1', '>=0.20.0')), '0.20.1');
  assert.equal(fabric.chooseFabricLoader(list, []), '0.20.1');
  assert.equal(fabric.chooseFabricLoader(list, need('>=0.20.2')), '0.20.2', 'a newer non-stable loader only when a mod needs it');
  assert.equal(fabric.chooseFabricLoader(list, need('<0.20')), '0.19.5');
  assert.equal(fabric.chooseFabricLoader(list, need('>=9.0.0')), null);
});

test('the plain sentence names the mods and the version they need', () => {
  const mods = [
    { modId: 'clumps', name: 'Clumps', file: 'a.jar', version: '26.4.1', loader: ['>=0.20.1'] },
    { modId: 'fabric-api', name: 'Fabric API', file: 'b.jar', version: '0.169.3+26.4', loader: ['>=0.20.0'] },
  ];
  assert.equal(fabric.describeFabricLoaderNeed(mods.slice(0, 1), '0.19.5'), 'Clumps needs a newer Fabric Loader (0.20.1 or later); this server has 0.19.5');
  assert.equal(fabric.describeFabricLoaderNeed(mods, '0.19.5'), 'Clumps and Fabric API need a newer Fabric Loader (0.20.1 or later); this server has 0.19.5');
});

test('reading requirements never reads a whole large mod into memory and survives a damaged jar', async (t) => {
  const dir = await root(t);
  const server = await fabricServerDir(dir, path.join(dir, 'server'), { mods: [clumps] });
  // A truncated copy of a real jar: unreadable, so it is skipped (Fabric reports it itself).
  const whole = await readFile(path.join(server, 'mods', 'clumps-26.4.1.jar'));
  await writeFile(path.join(server, 'mods', 'broken.jar'), whole.subarray(0, Math.floor(whole.length / 2)));
  const mods = await fabric.readFabricModRequirements(server);
  assert.deepEqual(mods.map((mod) => mod.modId), ['clumps']);
});

test('a jar with a mod made for an older format, or with comments, is ignored rather than refused', async (t) => {
  const dir = await root(t);
  const server = await fabricServerDir(dir, path.join(dir, 'server'));
  await writeFile(path.join(server, 'mods', 'old.jar'), await jarBytes(dir, { 'fabric.mod.json': '{ "schemaVersion": 0, "id": "old", "requires": { "fabricloader": ">=0.4" } }' }));
  await writeFile(path.join(server, 'mods', 'odd.jar'), await jarBytes(dir, { 'fabric.mod.json': '{ /* hi */ "schemaVersion": 1, "id": "odd", "depends": { "fabricloader": ">=0.20.1" } }' }));
  await writeFile(path.join(server, 'mods', 'bom.jar'), await modJar(dir, { id: 'bom', name: 'Bom', depends: { fabricloader: '>=0.15' } }));
  const mods = await fabric.readFabricModRequirements(server);
  assert.deepEqual(mods.map((mod) => mod.modId), ['bom']);
});

test('a client .mrpack names the Fabric Loader the server really runs, not a fixed old version', async (t) => {
  const { exportClientMrpack } = await import('../dist/src/core/mrpack.js');
  const { readZip } = await import('../dist/src/core/zip.js');
  const dir = await root(t);
  const index = async (server) => JSON.parse((await readZip(path.join(dir, `${path.basename(server)}.mrpack`))).find((entry) => entry.name === 'modrinth.index.json').data.toString('utf8'));
  const upgraded = await fabricServerDir(dir, path.join(dir, 'upgraded'), { loader: '0.20.1', mods: [clumps] });
  await exportClientMrpack(upgraded, path.join(dir, 'upgraded.mrpack'), { serverName: 'Clover Springs' });
  assert.equal((await index(upgraded)).dependencies['fabric-loader'], '0.20.1');
  // Without a readable loader, the pack asks for the newest version any of its mods needs.
  const unknown = await fabricServerDir(dir, path.join(dir, 'unknown'), { mods: [clumps, fabricApi] });
  await rm(path.join(unknown, 'libraries'), { recursive: true });
  await exportClientMrpack(unknown, path.join(dir, 'unknown.mrpack'), { serverName: 'Clover Springs' });
  assert.equal((await index(unknown)).dependencies['fabric-loader'], '0.20.1');
});
