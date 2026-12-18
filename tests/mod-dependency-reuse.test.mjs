import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { installMod } from '../dist/src/core/mod-install.js';
import { readModIndex, writeModIndex } from '../dist/src/core/mod-index.js';
import { writeZip } from '../dist/src/core/zip.js';

// Modrinth dependencies are usually unpinned ("needs Fabric API", any version). A dependency that is already
// installed and still fits this server must be reused, or every install/update breaks the week Fabric API updates.
const sha = (bytes) => createHash('sha512').update(bytes).digest('hex');
const FABRIC_API = 'P7dR8mSH', SODIUM = 'AANobbMI', LITHIUM = 'gvQqBUqZ';

async function fixture(t, { oldVersionGone = false, installedFor = '1.21.1' } = {}) {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'sh-mod-dep-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const jar = async (name, id, version) => {
    const file = path.join(root, name);
    await writeZip(file, [{ name: 'fabric.mod.json', data: Buffer.from(JSON.stringify({ schemaVersion: 1, id, version, depends: id === 'fabric-api' ? {} : { 'fabric-api': '*' } })) }]);
    return readFile(file);
  };
  const bytes = { fa1: await jar('fa1.jar', 'fabric-api', '0.100.0'), fa2: await jar('fa2.jar', 'fabric-api', '0.110.0'),
    sod1: await jar('sod1.jar', 'sodium', '0.5.11'), sod2: await jar('sod2.jar', 'sodium', '0.6.0'), lith: await jar('lith.jar', 'lithium', '0.14.0') };
  const version = (id, projectId, versionNumber, filename, required = [], gameVersions = ['1.21.1']) => ({ id, projectId, versionNumber,
    file: { url: `https://cdn.modrinth.com/data/${projectId}/${filename}`, filename, size: bytes[id].length, sha512: sha(bytes[id]) },
    loaders: ['fabric'], gameVersions, requiredProjects: required, incompatibleProjects: [] });
  const needsFabricApi = [{ projectId: FABRIC_API, versionId: null }];
  const versions = {
    fa1: version('fa1', FABRIC_API, '0.100.0', 'fabric-api-0.100.0.jar', [], [installedFor]),
    fa2: version('fa2', FABRIC_API, '0.110.0', 'fabric-api-0.110.0.jar'),
    sod1: version('sod1', SODIUM, '0.5.11', 'sodium-0.5.11.jar', needsFabricApi),
    sod2: version('sod2', SODIUM, '0.6.0', 'sodium-0.6.0.jar', needsFabricApi),
    lith: version('lith', LITHIUM, '0.14.0', 'lithium-0.14.0.jar', needsFabricApi),
  };
  const newest = { [FABRIC_API]: 'fa2', [SODIUM]: 'sod2', [LITHIUM]: 'lith' };
  const titles = { [FABRIC_API]: ['fabric-api', 'Fabric API'], [SODIUM]: ['sodium', 'Sodium'], [LITHIUM]: ['lithium', 'Lithium'] };
  const client = {
    async project(key) { const [slug, title] = titles[key]; return { id: key, slug, title, placement: ['server'], supportedSides: ['server', 'client'] }; },
    async version(id) { if (!versions[id] || (oldVersionGone && id === 'fa1')) throw new Error('Modrinth version not found'); return versions[id]; },
    async compatibleVersion(projectId) { return versions[newest[projectId]]; },
    async download(file, dir) {
      await mkdir(dir, { recursive: true });
      const id = Object.keys(versions).find((key) => versions[key].file.sha512 === file.sha512);
      const out = path.join(dir, file.filename); await writeFile(out, bytes[id]); return out;
    },
  };
  const serverDir = path.join(root, 'server');
  await mkdir(path.join(serverDir, 'mods'), { recursive: true });
  const source = (projectId, id) => ({ provider: 'modrinth', projectId, versionId: id, slug: titles[projectId][0], title: titles[projectId][1],
    versionNumber: versions[id].versionNumber, sha512: sha(bytes[id]), loader: 'fabric', gameVersion: '1.21.1' });
  await writeFile(path.join(serverDir, 'mods', 'fabric-api-0.100.0.jar'), bytes.fa1);
  await writeFile(path.join(serverDir, 'mods', 'sodium-0.5.11.jar'), bytes.sod1);
  await writeModIndex(serverDir, { version: 1, target: { loader: 'fabric', gameVersion: '1.21.1' }, mods: [
    { kind: 'server', name: 'fabric-api-0.100.0.jar', source: source(FABRIC_API, 'fa1') },
    { kind: 'server', name: 'sodium-0.5.11.jar', source: source(SODIUM, 'sod1') },
  ] });
  return { root, serverDir, client, staging: path.join(root, 'staging') };
}

test('adding a mod keeps an installed dependency that still fits, even when a newer one exists', async (t) => {
  const f = await fixture(t);
  const result = await installMod(f.serverDir, f.staging, f.client, { projectId: LITHIUM, targets: ['server'] });
  assert.deepEqual(result.installed.map((mod) => `${mod.title} ${mod.versionNumber}`), ['Lithium 0.14.0']);
  assert.deepEqual((await readdir(path.join(f.serverDir, 'mods'))).sort(), ['fabric-api-0.100.0.jar', 'lithium-0.14.0.jar', 'sodium-0.5.11.jar']);
  const index = await readModIndex(f.serverDir);
  assert.equal(index.mods.find((mod) => mod.source.projectId === FABRIC_API).source.versionId, 'fa1', 'Fabric API was not silently upgraded');
});

test('updating one mod does not trip over its unchanged dependency', async (t) => {
  const f = await fixture(t);
  // Update flow: the old Sodium jar and record are removed first, then the offered version is installed.
  await rm(path.join(f.serverDir, 'mods', 'sodium-0.5.11.jar'));
  const index = await readModIndex(f.serverDir);
  await writeModIndex(f.serverDir, { ...index, mods: index.mods.filter((mod) => mod.source.projectId !== SODIUM) });
  const result = await installMod(f.serverDir, f.staging, f.client, { projectId: SODIUM, versionId: 'sod2', targets: ['server'] });
  assert.deepEqual(result.installed.map((mod) => `${mod.title} ${mod.versionNumber}`), ['Sodium 0.6.0']);
});

test('when the installed dependency cannot be reused, the message says to update it, not remove it', async (t) => {
  for (const options of [{ oldVersionGone: true }, { installedFor: '1.20.1' }]) {
    const f = await fixture(t, options);
    await assert.rejects(installMod(f.serverDir, f.staging, f.client, { projectId: LITHIUM, targets: ['server'] }), (error) => {
      assert.match(error.message, /Update Fabric API/);
      assert.match(error.message, /Lithium/);
      assert.doesNotMatch(error.message, /remove it first/);
      return true;
    }, JSON.stringify(options));
    assert.deepEqual((await readdir(path.join(f.serverDir, 'mods'))).sort(), ['fabric-api-0.100.0.jar', 'sodium-0.5.11.jar'], 'nothing changed');
  }
});
