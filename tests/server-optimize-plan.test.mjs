import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import {
  hardwareTier, describeHardware, planMemory, optimizedJvmFlags, applyJvmPlan, planProperties, planPerformanceMods,
  PERFORMANCE_MODS, patchYamlScalars, planPaperConfig, summarizeBenchmark, parseSprintReport, javaOptionsCollector,
} from '../dist/src/core/server-optimize.js';
import { patchOptimizationProperties, readPropertyValues } from '../dist/src/core/server-properties.js';
import { groupJavaLaunchArgs } from '../dist/src/core/application.js';
import { validateCustomJavaArgs } from '../dist/src/core/java-arguments.js';
import { fakeModrinth, modJar } from './fabric-fixtures.mjs';

// Optimize: a plan from THIS PC's hardware and the world, for any PC (old laptops to big desktops, unknown readings).
const scratch = process.env.TMPDIR;
assert.ok(scratch?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');

const GB = 1024;
const PCS = {
  laptop: { logicalCores: 2, totalMiB: 4 * GB, freeMiB: 1.5 * GB, disk: 'hdd', javaMajor: 21 },
  office: { logicalCores: 4, totalMiB: 8 * GB, freeMiB: 4 * GB, disk: 'ssd', javaMajor: 21 },
  gaming: { logicalCores: 12, totalMiB: 16 * GB, freeMiB: 9 * GB, disk: 'ssd', javaMajor: 25 },
  workstation: { logicalCores: 32, totalMiB: 64 * GB, freeMiB: 48 * GB, disk: 'ssd', javaMajor: 25 },
  unknown: { logicalCores: null, totalMiB: null, freeMiB: null, disk: 'unknown', javaMajor: null },
};
const DEFAULT_PROPS = { 'view-distance': '10', 'simulation-distance': '10', 'sync-chunk-writes': 'true', 'network-compression-threshold': '256', 'entity-broadcast-range-percentage': '100', 'max-players': '20' };

test('every kind of PC gets a tier from its own cores and memory', () => {
  assert.equal(hardwareTier(PCS.laptop), 'low');
  assert.equal(hardwareTier(PCS.office), 'medium');
  assert.equal(hardwareTier(PCS.gaming), 'high');
  assert.equal(hardwareTier(PCS.workstation), 'high');
  assert.equal(hardwareTier(PCS.unknown), 'medium', 'no reading: a careful middle plan');
  assert.equal(hardwareTier({ ...PCS.gaming, totalMiB: 6 * GB }), 'low', 'little memory makes even a fast CPU low');
  assert.equal(describeHardware(PCS.gaming), '12 threads · 16 GB · SSD · Java 25');
  assert.equal(describeHardware(PCS.laptop), '2 threads · 4 GB · hard drive · Java 21');
  assert.equal(describeHardware(PCS.unknown), 'Hardware not detected');
});

test('game settings: weaker PCs lower distances more; nothing is ever raised; players are told what they notice', () => {
  const byKey = changes => Object.fromEntries(changes.map(c => [c.key, c.to]));
  const laptop = planProperties(PCS.laptop, DEFAULT_PROPS, 'vanilla');
  assert.deepEqual(byKey(laptop), { 'view-distance': '6', 'simulation-distance': '5', 'sync-chunk-writes': 'false', 'network-compression-threshold': '512', 'entity-broadcast-range-percentage': '75' });
  assert.match(laptop.find(c => c.key === 'view-distance').notice, /see/i, 'players are told what changes for them');
  assert.equal(laptop.find(c => c.key === 'network-compression-threshold').notice, null, 'nothing players notice');
  const office = planProperties(PCS.office, DEFAULT_PROPS, 'vanilla');
  assert.deepEqual(byKey(office), { 'view-distance': '9', 'simulation-distance': '6', 'sync-chunk-writes': 'false', 'network-compression-threshold': '512' });
  const gaming = planProperties(PCS.gaming, DEFAULT_PROPS, 'vanilla');
  assert.deepEqual(byKey(gaming), { 'simulation-distance': '8', 'sync-chunk-writes': 'false', 'network-compression-threshold': '512' });
  const workstation = planProperties(PCS.workstation, DEFAULT_PROPS, 'vanilla');
  assert.deepEqual(byKey(workstation), { 'sync-chunk-writes': 'false', 'network-compression-threshold': '512' }, 'a big PC keeps the full distances');
  // Already small: never raised.
  const small = planProperties(PCS.workstation, { ...DEFAULT_PROPS, 'view-distance': '4', 'simulation-distance': '4' }, 'vanilla');
  assert.equal(small.some(c => c.key === 'view-distance' || c.key === 'simulation-distance'), false);
  // Missing keys use Minecraft's defaults.
  assert.deepEqual(byKey(planProperties(PCS.office, {}, 'fabric')), byKey(office));
  // Paper already saves chunks without waiting; the plan doesn't repeat it.
  assert.equal(planProperties(PCS.office, DEFAULT_PROPS, 'paper').some(c => c.key === 'sync-chunk-writes'), false);
  // An HDD keeps two fewer chunks in view than an SSD in the same tier.
  assert.equal(byKey(planProperties({ ...PCS.office, disk: 'hdd' }, DEFAULT_PROPS, 'vanilla'))['view-distance'], '7');
});

test('optimization properties are written in place and keep everything else byte for byte', () => {
  const text = '#Minecraft server properties\r\nmotd=Hi\r\nview-distance=10\r\nsync-chunk-writes=true\r\nlevel-seed=\r\n';
  const out = patchOptimizationProperties(text, { 'view-distance': '8', 'network-compression-threshold': '512' });
  assert.equal(out, '#Minecraft server properties\r\nmotd=Hi\r\nview-distance=8\r\nsync-chunk-writes=true\r\nlevel-seed=\r\nnetwork-compression-threshold=512\r\n');
  assert.deepEqual(readPropertyValues(out, ['view-distance', 'network-compression-threshold', 'motd']), { 'view-distance': '8', 'network-compression-threshold': '512', motd: 'Hi' });
  assert.throws(() => patchOptimizationProperties(text, { 'server-port': '1' }), /Unsupported/);
  assert.throws(() => patchOptimizationProperties(text, { 'view-distance': '99' }), /Invalid/);
});

test('memory: sized to this PC and this world; kept when already right; a weak PC is never given a big PC’s heap', () => {
  const world = { loader: 'fabric', modCount: 20, modBytes: 60 * 1048576, maxPlayers: 10, viewDistance: 10 };
  const laptop = planMemory(PCS.laptop, { ...world, currentHeapMiB: 6 * GB });
  assert.equal(laptop.toMiB, 2 * GB, 'a 4 GB laptop: at most what it can spare');
  const gaming = planMemory(PCS.gaming, { ...world, currentHeapMiB: 1 * GB });
  assert.equal(gaming.toMiB, 3 * GB, 'too little memory is raised to what the world needs');
  assert.equal(planMemory(PCS.gaming, { ...world, currentHeapMiB: 3 * GB }).toMiB, 3 * GB, 'a heap already in range is kept');
  const oversized = planMemory(PCS.workstation, { ...world, loader: 'vanilla', modCount: 0, modBytes: 0, currentHeapMiB: 16 * GB });
  assert.equal(oversized.toMiB, 3.5 * GB, 'far more than the world needs is lowered to the top of its range');
  assert.equal(planMemory(PCS.unknown, { ...world, currentHeapMiB: 4 * GB }), null, 'no reading: memory is left alone');
});

test('Java flags: G1 tuned to the heap size, compact headers on Java 25, and safe for group start', () => {
  const small = optimizedJvmFlags(4 * GB, 21);
  assert.ok(small.includes('-XX:+UseG1GC') && small.includes('-XX:G1HeapRegionSize=8M') && small.includes('-XX:G1NewSizePercent=30'));
  assert.ok(!small.includes('-XX:+UseCompactObjectHeaders'), 'not before Java 25');
  const big = optimizedJvmFlags(16 * GB, 25);
  assert.ok(big.includes('-XX:G1HeapRegionSize=16M') && big.includes('-XX:G1NewSizePercent=40') && big.includes('-XX:+UseCompactObjectHeaders'));
  assert.ok(!small.includes('-XX:+AlwaysPreTouch'), 'a home PC doesn’t reserve all of its heap up front');
  // Every flag passes the same check a group start applies to the launch command.
  assert.deepEqual(validateCustomJavaArgs(big), big);
  const args = applyJvmPlan(['-Xms512M', '-Xmx2G', '-XX:+UseZGC', '-Dlog4j2.formatMsgNoLookups=true', '-jar', 'server.jar', 'nogui'], 4 * GB, small);
  assert.deepEqual(args.slice(0, 2), ['-Xms4096M', '-Xmx4096M']);
  assert.ok(!args.includes('-XX:+UseZGC'), 'a conflicting collector is replaced');
  assert.ok(args.includes('-Dlog4j2.formatMsgNoLookups=true'), 'unrelated options are kept');
  assert.deepEqual(args.slice(-3), ['-jar', 'server.jar', 'nogui']);
  assert.deepEqual(applyJvmPlan(args, 4 * GB, small), args, 'applying twice changes nothing');
});

test('a collector already chosen for every Java on this PC (JAVA_TOOL_OPTIONS) is kept, never doubled', () => {
  // Found on a real PC: JAVA_TOOL_OPTIONS=-XX:+UseZGC … makes any -XX:+UseG1GC fail with "Multiple garbage collectors selected".
  assert.equal(javaOptionsCollector({ JAVA_TOOL_OPTIONS: '-XX:+UseZGC -XX:+DisableExplicitGC -XX:+PerfDisableSharedMem' }), 'ZGC');
  assert.equal(javaOptionsCollector({ _JAVA_OPTIONS: '-Xmx1G -XX:+UseG1GC' }), 'G1');
  assert.equal(javaOptionsCollector({ JDK_JAVA_OPTIONS: '-XX:+UseShenandoahGC' }), 'Shenandoah');
  assert.equal(javaOptionsCollector({ JAVA_TOOL_OPTIONS: '-Dfile.encoding=UTF-8' }), null);
  assert.equal(javaOptionsCollector({}), null);
  const z21 = optimizedJvmFlags(4 * GB, 21, 'ZGC');
  assert.ok(!z21.some(flag => /G1|UseG1GC|UseZGC/.test(flag)), 'no second collector and no G1-only tuning');
  assert.ok(z21.includes('-XX:+ZGenerational'), 'Java 21 gets generational ZGC');
  const z25 = optimizedJvmFlags(4 * GB, 25, 'ZGC');
  assert.ok(!z25.includes('-XX:+ZGenerational') && z25.includes('-XX:+UseCompactObjectHeaders'));
  assert.deepEqual(validateCustomJavaArgs(z21), z21);
  const fixed = applyJvmPlan(['-Xmx2G', '-XX:+UseG1GC', '-jar', 'server.jar', 'nogui'], 4 * GB, z21);
  assert.ok(!fixed.includes('-XX:+UseG1GC'), 'a collector that would clash with this PC’s Java options is removed');
  assert.ok(optimizedJvmFlags(4 * GB, 21, 'G1').includes('-XX:G1HeapRegionSize=8M'), 'G1 chosen for the PC: G1 tuning applies');
});

test('group worlds: each PC keeps its own memory and flags through a group start', async t => {
  const dir = await mkdtemp(path.join(scratch, 'optimize-group-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path.join(dir, 'server.jar'), 'jar');
  for (const pc of [PCS.laptop, PCS.gaming]) {
    const heap = planMemory(pc, { loader: 'vanilla', modCount: 0, modBytes: 0, maxPlayers: 10, viewDistance: 10, currentHeapMiB: null }).toMiB;
    const local = applyJvmPlan(['-Xms512M', '-Xmx2048M', '-jar', 'server.jar', 'nogui'], heap, optimizedJvmFlags(heap, pc.javaMajor));
    const started = await groupJavaLaunchArgs(dir, local);
    assert.ok(started.includes(`-Xmx${heap}M`), 'the group start keeps this PC’s heap');
    assert.ok(started.includes('-XX:+UseG1GC'));
  }
  assert.notEqual(planMemory(PCS.laptop, { loader: 'vanilla', modCount: 0, modBytes: 0, maxPlayers: 10, viewDistance: 10, currentHeapMiB: null }).toMiB,
    planMemory(PCS.workstation, { loader: 'vanilla', modCount: 200, modBytes: 600 * 1048576, maxPlayers: 10, viewDistance: 10, currentHeapMiB: null }).toMiB);
});

/** A fake Modrinth with the real project ids: Lithium/Krypton/C2ME/ScalableLux have 26.4 builds, FerriteCore doesn't. */
async function catalogModrinth(t, root, extra = {}) {
  const jar = id => modJar(root, { id, name: id, version: '1.0.0', depends: { minecraft: '26.4' } });
  const projects = [];
  for (const mod of PERFORMANCE_MODS) {
    const versions = [];
    const loaders = mod.loaders;
    if (mod.slug === 'ferrite-core') versions.push({ id: 'FERRv26', number: '9.0.0', game_versions: ['26.3'], loaders, bytes: await jar(mod.modId) });
    else versions.push({ id: (mod.slug.replace(/[^a-z]/g, '') + 'v1').slice(0, 12), number: '1.0.0', game_versions: ['26.4', '1.20.1'], loaders, bytes: await jar(mod.modId), ...(extra[mod.slug] ?? {}) });
    projects.push({ id: mod.projectId, slug: mod.slug, title: mod.title, client_side: 'optional', server_side: 'optional', versions });
  }
  return fakeModrinth(t, projects);
}

test('performance mods: only builds for this exact loader and version; conflicts and risky ones skipped, with reasons', async t => {
  const root = await mkdtemp(path.join(scratch, 'optimize-mods-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { client } = await catalogModrinth(t, root);
  const titles = list => list.map(m => m.title).sort();
  const fabric = await planPerformanceMods(client, { loader: 'fabric', gameVersion: '26.4' }, { projectIds: [], modIds: [], contentMods: 0 });
  assert.deepEqual(titles(fabric.add), ['C2ME', 'Krypton', 'Lithium', 'ModernFix', 'ScalableLux', 'Very Many Players']);
  assert.deepEqual(fabric.skipped.map(s => [s.title, s.reason]), [['FerriteCore', 'No build for Minecraft 26.4 yet']]);
  // A world with other content mods: C2ME (it rewrites world generation) is left out.
  const modded = await planPerformanceMods(client, { loader: 'fabric', gameVersion: '26.4' }, { projectIds: ['AAAAAAAA'], modIds: ['create'], contentMods: 3 });
  assert.ok(!titles(modded.add).includes('C2ME'));
  assert.match(modded.skipped.find(s => s.title === 'C2ME').reason, /other mods/);
  // Already installed (by project or by the mod id inside a jar someone added by hand): not added twice.
  const installed = await planPerformanceMods(client, { loader: 'fabric', gameVersion: '26.4' }, { projectIds: ['gvQqBUqZ'], modIds: ['krypton'], contentMods: 0 });
  assert.ok(!titles(installed.add).includes('Lithium') && !titles(installed.add).includes('Krypton'));
  assert.deepEqual(installed.present.sort(), ['Krypton', 'Lithium']);
  // A known clash: Canary/Radium do Lithium's job already.
  const clash = await planPerformanceMods(client, { loader: 'fabric', gameVersion: '26.4' }, { projectIds: [], modIds: ['radium'], contentMods: 1 });
  assert.match(clash.skipped.find(s => s.title === 'Lithium').reason, /Radium/);
  // NeoForge / Forge get their own lists; Paper/Purpur and Vanilla get none (Paper is tuned through its files).
  const neo = await planPerformanceMods(client, { loader: 'neoforge', gameVersion: '26.4' }, { projectIds: [], modIds: [], contentMods: 0 });
  assert.ok(titles(neo.add).includes('ModernFix') && titles(neo.add).includes('Lithium') && !titles(neo.add).includes('Krypton'));
  const forge = await planPerformanceMods(client, { loader: 'forge', gameVersion: '1.20.1' }, { projectIds: [], modIds: [], contentMods: 0 });
  assert.ok(titles(forge.add).includes('Canary') && !titles(forge.add).includes('Lithium'));
  for (const loader of ['paper', 'purpur', 'vanilla']) assert.deepEqual((await planPerformanceMods(client, { loader, gameVersion: '26.4' }, { projectIds: [], modIds: [], contentMods: 0 })).add, []);
});

test('performance mods: a build Modrinth marks incompatible with an installed mod is skipped', async t => {
  const root = await mkdtemp(path.join(scratch, 'optimize-incompat-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { client } = await catalogModrinth(t, root, { krypton: { incompatible: ['PROXYMOD'] } });
  const plan = await planPerformanceMods(client, { loader: 'fabric', gameVersion: '26.4' }, { projectIds: ['PROXYMOD'], modIds: [], contentMods: 1 });
  assert.ok(!plan.add.some(m => m.title === 'Krypton'));
  assert.match(plan.skipped.find(s => s.title === 'Krypton').reason, /Doesn’t work with a mod this world has/);
});

test('performance mods: Modrinth unreachable leaves mods out with one reason instead of failing the plan', async () => {
  const offline = { compatibleVersion: async () => { throw new Error('Modrinth is unreachable (fetch failed). Check your internet connection.'); } };
  const plan = await planPerformanceMods(offline, { loader: 'fabric', gameVersion: '26.4' }, { projectIds: [], modIds: [], contentMods: 0 });
  assert.deepEqual(plan.add, []);
  assert.ok(plan.skipped.every(s => /Couldn’t reach Modrinth/.test(s.reason)));
});

test('Paper/Purpur: only existing scalar settings are tuned, everything else kept byte for byte', () => {
  const yaml = 'chunks:\r\n  max-auto-save-chunks-per-tick: 24\r\n  prevent-moving-into-unloaded-chunks: false\r\ncollisions:\r\n  max-entity-collisions: 8 # comment kept\r\nenvironment:\r\n  optimize-explosions: false\r\n';
  const out = patchYamlScalars(yaml, { 'chunks.max-auto-save-chunks-per-tick': '8', 'collisions.max-entity-collisions': '2', 'missing.key': 'x' });
  assert.equal(out.text, 'chunks:\r\n  max-auto-save-chunks-per-tick: 8\r\n  prevent-moving-into-unloaded-chunks: false\r\ncollisions:\r\n  max-entity-collisions: 2 # comment kept\r\nenvironment:\r\n  optimize-explosions: false\r\n');
  assert.deepEqual(out.changed, [{ path: 'chunks.max-auto-save-chunks-per-tick', from: '24', to: '8' }, { path: 'collisions.max-entity-collisions', from: '8', to: '2' }]);
  const plan = planPaperConfig({ 'config/paper-world-defaults.yml': yaml });
  assert.deepEqual(plan.map(c => [c.file, c.path, c.from, c.to]), [
    ['config/paper-world-defaults.yml', 'chunks.max-auto-save-chunks-per-tick', '24', '8'],
    ['config/paper-world-defaults.yml', 'chunks.prevent-moving-into-unloaded-chunks', 'false', 'true'],
    ['config/paper-world-defaults.yml', 'collisions.max-entity-collisions', '8', '2'],
    ['config/paper-world-defaults.yml', 'environment.optimize-explosions', 'false', 'true'],
  ]);
  assert.deepEqual(planPaperConfig({}), [], 'not generated yet: nothing to tune');
});

test('benchmark: the sprint report is read and the result says what got better, in a few words', () => {
  assert.deepEqual(parseSprintReport('[12:00:00] [Server thread/INFO]: Sprint completed with 812.5 ticks per second, or 1.23 ms per tick'), { tps: 812.5, mspt: 1.23 });
  assert.equal(parseSprintReport('Done (3.2s)!'), null);
  const before = { startSeconds: 20, mspt: 10, memoryMiB: 3000 };
  assert.equal(summarizeBenchmark(before, { startSeconds: 14, mspt: 6.2, memoryMiB: 1900 }), 'Ticks 38% faster · uses 1.1 GB less memory · starts 6 s sooner');
  assert.equal(summarizeBenchmark(before, { startSeconds: 20, mspt: 9.9, memoryMiB: 3050 }), 'No big change measured');
  assert.equal(summarizeBenchmark(null, { startSeconds: 12, mspt: 5, memoryMiB: 1000 }), null, 'no before reading: no comparison');
});
