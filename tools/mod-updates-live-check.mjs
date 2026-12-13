// Scratch-only real-Modrinth check of the Update banner and buttons (never the live world). Builds a throwaway
// Fabric 1.21.1 server folder in the given scratch dir, drops in older real jars from Modrinth, then runs
// describeInstalledMods → updateMod → updateAllMods → describeInstalledMods through the real application code.
// Usage: node tools/mod-updates-live-check.mjs --scratch=<absolute scratch dir>
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';

const scratch = process.argv.find(a => a.startsWith('--scratch='))?.slice(10);
if (!scratch || !path.isAbsolute(scratch)) throw new Error('An explicit absolute --scratch dir is required');
const GAME = '1.21.1';
const UA = { 'User-Agent': 'envosloth/seedhost/dev-check (github.com/envosloth/seedhost)' };
const api = async (p) => { const r = await fetch('https://api.modrinth.com/v2' + p, { headers: UA }); if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`); return r.json(); };
const rank = t => t === 'release' ? 0 : t === 'beta' ? 1 : 2;

/** An older version of the project on the given channel that has a newer one on the same channel or better. */
async function olderVersion(project, channel) {
  const versions = (await api(`/project/${project}/version?loaders=${encodeURIComponent('["fabric"]')}&game_versions=${encodeURIComponent(JSON.stringify([GAME]))}`))
    .sort((a, b) => Date.parse(b.date_published) - Date.parse(a.date_published));
  for (const [i, v] of versions.entries()) {
    if (v.version_type !== channel || i === 0) continue;
    if (versions.slice(0, i).some(n => rank(n.version_type) <= rank(channel))) return { v, newest: versions[0] };
  }
  return null;
}

await mkdir(scratch, { recursive: true });
const root = await mkdtemp(path.join(scratch, 'mod-updates-live-'));
const source = path.join(root, 'source');
for (const file of [`.fabric/server/${GAME}/server.jar`, `versions/${GAME}/server-${GAME}.jar`]) { await mkdir(path.dirname(path.join(source, file)), { recursive: true }); await writeFile(path.join(source, file), 'x'); }
await mkdir(path.join(source, 'mods'), { recursive: true });
await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
const picks = [['lithium', 'release'], ['ferrite-core', 'release'], ['modmenu', 'beta'], ['scalablelux', 'alpha'], ['vmp-fabric', 'alpha'], ['krypton', 'alpha']];
for (const [project, channel] of picks) {
  const found = await olderVersion(project, channel).catch(e => { console.log(`skip ${project}: ${e.message}`); return null; });
  if (!found) { console.log(`skip ${project}: no older ${channel} with a newer one for ${GAME}`); continue; }
  const file = found.v.files.find(f => f.primary) ?? found.v.files[0];
  const bytes = Buffer.from(await (await fetch(file.url, { headers: UA })).arrayBuffer());
  await writeFile(path.join(source, 'mods', file.filename), bytes);
  console.log(`installed ${project} ${found.v.version_number} (${channel}); newest of any type: ${found.newest.version_number} (${found.newest.version_type})`);
}
const host = new SeedHostApplication(path.join(root, 'profile'), await createIdentity(), {});
await host.open();
await host.importExisting(source, true);
const show = async (label) => {
  const d = await host.describeInstalledMods();
  console.log(`\n${label}${d.error ? ` (error: ${d.error})` : ''}`);
  for (const m of d.mods) console.log(`  ${m.title ?? m.name} ${m.versionNumber} → ${m.update ? m.update.versionNumber : 'up to date'}`);
  return d;
};
const first = await show('Banner before');
const one = first.mods.find(m => m.update);
if (one) console.log('\nupdateMod', one.title, JSON.stringify(await host.updateMod({ kind: one.kind, name: one.name })));
await show('Banner after one Update');
console.log('\nupdateAllMods', JSON.stringify(await host.updateAllMods(), null, 1));
const last = await show('Banner after Update all');
console.log('\nsnapshots', (await host.listSnapshots()).map(s => `${s.id.slice(0, 8)} ${s.note ?? ''}`).join(', '));
console.log('mods/', (await readdir(path.join((await host.getState()).server.serverDir, 'mods'))).join(', '));
console.log(last.mods.some(m => m.update) ? 'RESULT: banners left' : 'RESULT: no banners left');
await host.close();
