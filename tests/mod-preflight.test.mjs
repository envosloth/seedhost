import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { clumps, fabricApi, jarBytes, modJar } from './fabric-fixtures.mjs';

const pre = await import('../dist/src/core/mod-preflight.js').catch((error) => { if (error.code === 'ERR_MODULE_NOT_FOUND') return {}; throw error; });
const scratch = process.env.TMPDIR;
assert.ok(scratch, 'Tests require TMPDIR; never use application state');
async function modsDir(t, jars) {
  const dir = await mkdtemp(path.join(scratch, 'mod-preflight-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mods = path.join(dir, 'mods');
  await mkdir(mods);
  for (const [name, bytes] of Object.entries(jars)) await writeFile(path.join(mods, name), await bytes(dir));
  return mods;
}
const fabricMod = (spec) => (dir) => modJar(dir, spec);
const fabric264 = { platform: 'fabric', gameVersion: '26.4', loaderVersion: '0.20.1', javaMajor: 25 };
const kinds = (issues) => issues.map((issue) => `${issue.kind}:${issue.file}`).sort();
async function check(t, jars, context = fabric264) {
  assert.equal(typeof pre.readServerMods, 'function', 'mod-preflight module exports readServerMods');
  return pre.checkMods(context, await pre.readServerMods(await modsDir(t, jars)));
}

// Real-shaped metadata (copied from the published jars' fabric.mod.json / neoforge.mods.toml).
const sodium = { id: 'sodium', name: 'Sodium', version: '0.8.2+mc26.4', environment: 'client', depends: { minecraft: '~26.4', fabricloader: '>=0.18.0' } };
const lithium = { id: 'lithium', name: 'Lithium', version: '0.21.0+mc26.4', depends: { minecraft: '26.4', fabricloader: '>=0.18.0' } };
const modmenuNeedsCloth = { id: 'betterstats', name: 'Better Statistics Screen', version: '4.0.0', depends: { minecraft: '26.4', 'cloth-config': '>=20.0.0', fabricloader: '>=0.18' } };
const cloth = (version) => ({ id: 'cloth-config', name: 'Cloth Config v20', version, depends: { minecraft: '>=26.4', fabricloader: '*' } });
const forgeCreate = (dir) => jarBytes(dir, {
  'META-INF/mods.toml': 'modLoader="javafml"\nloaderVersion="[47,)"\nlicense="MIT"\n[[mods]]\nmodId="create"\nversion="0.5.1.j"\ndisplayName="Create"\ndescription=\'\'\'\nAesthetic technology\n\'\'\'\n[[dependencies.create]]\nmodId="forge"\nmandatory=true\nversionRange="[47.1.3,)"\nordering="NONE"\nside="BOTH"\n[[dependencies.create]]\nmodId="minecraft"\nmandatory=true\nversionRange="[1.20.1,1.20.2)"\nordering="NONE"\nside="BOTH"\n',
});

test('Fabric version predicates on real-world range strings', () => {
  const { rangeSatisfies: ok } = pre;
  assert.equal(typeof ok, 'function');
  const f = (ranges) => ({ id: 'x', ranges: [Array.isArray(ranges) ? ranges.join(' || ') : ranges], style: 'fabric' }); // a JSON array is read as "any of"
  assert.equal(ok('26.4', f('~26.4-')), true, 'Fabric API: ~26.4-');
  assert.equal(ok('26.4', f('26.4')), true, 'Clumps: 26.4');
  assert.equal(ok('26.4', f('>=1.21.2 <1.21.5')), false);
  assert.equal(ok('1.21.4', f('>=1.21.2 <1.21.5')), true);
  assert.equal(ok('1.21.1', f(['1.21', '1.21.1'])), true, 'arrays mean any of them');
  assert.equal(ok('1.21.11', f('1.21.x')), true);
  assert.equal(ok('1.20.6', f('1.21.x')), false);
  assert.equal(ok('0.20.1', f('>=0.18.0')), true);
  assert.equal(ok('20.0.149', f('^20.0.0')), true);
  assert.equal(ok('19.0.0', f('^20.0.0')), false);
  assert.equal(ok('25', f('>=21')), true, 'java: >=21');
  assert.equal(ok('1.21.2-rc.1', f('>=1.21.2-')), true, 'a trailing dash allows pre-releases');
  assert.equal(ok('anything', f('*')), true);
});

test('Maven version ranges from mods.toml', () => {
  const m = (range) => ({ id: 'x', ranges: [range], style: 'maven' });
  assert.equal(pre.rangeSatisfies('1.20.1', m('[1.20.1,1.20.2)')), true);
  assert.equal(pre.rangeSatisfies('1.20.2', m('[1.20.1,1.20.2)')), false);
  assert.equal(pre.rangeSatisfies('47.2.0', m('[47.1.3,)')), true);
  assert.equal(pre.rangeSatisfies('47.0.1', m('[47.1.3,)')), false);
  assert.equal(pre.rangeSatisfies('21.4.10', m('[21.4.0-beta,)')), true);
  assert.equal(pre.rangeSatisfies('1.0', m('1.0')), true, 'a bare version is only a recommendation');
  assert.equal(pre.describeRange(m('[1.20.1,1.20.2)')), '1.20.1 up to 1.20.2');
  assert.equal(pre.describeRange(m('[47.1.3,)')), '47.1.3 or later');
});

test('the user\'s mods on an up-to-date loader: nothing to report', async (t) => {
  assert.deepEqual(await check(t, { 'Clumps-fabric-26.4-26.4.1.jar': fabricMod(clumps), 'fabric-api-0.169.3+26.4.jar': fabricMod(fabricApi) }), []);
});

test('an old loader is reported as fixable, naming the mod and both versions', async (t) => {
  const issues = await check(t, { 'Clumps-fabric-26.4-26.4.1.jar': fabricMod(clumps) }, { ...fabric264, loaderVersion: '0.19.5' });
  assert.deepEqual(kinds(issues), ['loader:Clumps-fabric-26.4-26.4.1.jar']);
  assert.equal(issues[0].fixable, true);
  assert.equal(issues[0].message, 'Clumps 26.4.1 needs Fabric Loader 0.20.1 or later; this server has 0.19.5');
});

test('a mod for another Minecraft version is reported in plain words and cannot be fixed by itself', async (t) => {
  const issues = await check(t, { 'clumps.jar': fabricMod({ ...clumps, depends: { ...clumps.depends, minecraft: '26.5' } }) });
  assert.deepEqual(kinds(issues), ['minecraft:clumps.jar']);
  assert.equal(issues[0].message, 'Clumps 26.4.1 needs Minecraft 26.5; this server runs 26.4');
  assert.equal(issues[0].fixable, false);
  assert.equal(pre.describeBlockingIssues(issues), 'Clumps 26.4.1 needs Minecraft 26.5; this server runs 26.4. Pick another version of Clumps in the Mods tab, or remove it.');
});

test('Java: a mod needing a newer Java than the server uses', async (t) => {
  const issues = await check(t, { 'clumps.jar': fabricMod(clumps) }, { ...fabric264, javaMajor: 21 });
  assert.deepEqual(kinds(issues), ['java:clumps.jar']);
  assert.equal(issues[0].message, 'Clumps 26.4.1 needs Java 25 or later; this server uses Java 21');
});

test('a players\'-game-only mod (environment: client) is reported as fixable by moving it', async (t) => {
  const issues = await check(t, { 'sodium-fabric-0.8.2+mc26.4.jar': fabricMod(sodium), 'lithium.jar': fabricMod(lithium) });
  assert.deepEqual(kinds(issues), ['client-only:sodium-fabric-0.8.2+mc26.4.jar']);
  assert.equal(issues[0].fixable, true);
});

test('a Forge mod (and a Quilt-only mod) on a Fabric server: wrong loader, named', async (t) => {
  const issues = await check(t, {
    'create-1.20.1-0.5.1.j.jar': forgeCreate,
    'quilt-only.jar': (dir) => jarBytes(dir, { 'quilt.mod.json': JSON.stringify({ schema_version: 1, quilt_loader: { group: 'org.example', id: 'qonly', version: '1.0.0', metadata: { name: 'Quilt Only' } } }) }),
    'lithium.jar': fabricMod(lithium),
  });
  assert.deepEqual(kinds(issues), ['wrong-loader:create-1.20.1-0.5.1.j.jar', 'wrong-loader:quilt-only.jar']);
  assert.equal(issues.find((i) => i.file.startsWith('create')).message, 'Create 0.5.1.j is a Forge mod; this server runs Fabric');
});

test('two copies of one mod: the older copy is reported as the one to remove', async (t) => {
  const issues = await check(t, { 'Clumps-26.4.0.jar': fabricMod({ ...clumps, version: '26.4.0' }), 'Clumps-26.4.1.jar': fabricMod(clumps) });
  assert.deepEqual(kinds(issues), ['duplicate:Clumps-26.4.0.jar']);
  assert.equal(issues[0].fixable, true);
});

test('required mods: missing is fixable (install it); present but too old is not', async (t) => {
  const missing = await check(t, { 'betterstats.jar': fabricMod(modmenuNeedsCloth) });
  assert.deepEqual(kinds(missing), ['missing:betterstats.jar']);
  assert.equal(missing[0].dependency.id, 'cloth-config');
  assert.equal(missing[0].message, 'Better Statistics Screen 4.0.0 needs cloth-config 20.0.0 or later, which isn’t installed');
  const old = await check(t, { 'betterstats.jar': fabricMod(modmenuNeedsCloth), 'cloth.jar': fabricMod(cloth('19.0.147')) });
  assert.deepEqual(kinds(old), ['dependency-version:betterstats.jar']);
  assert.equal(old[0].message, 'Better Statistics Screen 4.0.0 needs Cloth Config v20 20.0.0 or later; this server has 19.0.147');
  assert.deepEqual(await check(t, { 'betterstats.jar': fabricMod(modmenuNeedsCloth), 'cloth.jar': fabricMod(cloth('20.0.149')) }), []);
});

test('nested modules count as installed: a mod needing fabric-api-base is satisfied by Fabric API', async (t) => {
  const needsBase = { id: 'needsbase', name: 'Needs Base', version: '1.0.0', depends: { 'fabric-api-base': '*', fabric: '*', mixinextras: '>=0.3' } };
  assert.deepEqual(await check(t, { 'needs.jar': fabricMod(needsBase), 'fabric-api.jar': fabricMod(fabricApi) }), []);
});

test('mods that break each other are reported', async (t) => {
  const optifabric = { id: 'optifabric', name: 'OptiFabric', version: '1.14.3', depends: {}, breaks: { sodium: '*' } };
  const sodiumServer = { ...sodium, environment: '*' };
  const json = (spec) => (dir) => jarBytes(dir, { 'fabric.mod.json': JSON.stringify({ schemaVersion: 1, ...spec }) });
  const issues = await check(t, { 'optifabric.jar': json(optifabric), 'sodium.jar': json(sodiumServer) });
  assert.deepEqual(kinds(issues), ['breaks:optifabric.jar']);
  assert.equal(issues[0].message, 'OptiFabric doesn’t work together with Sodium');
});

test('NeoForge: neoforge.mods.toml ranges for Minecraft and NeoForge are checked; the loader is not auto-fixable', async (t) => {
  const neo = (dir) => jarBytes(dir, { 'META-INF/neoforge.mods.toml': 'modLoader="javafml"\nloaderVersion="[4,)"\nlicense="MIT"\n[[mods]]\nmodId="ferritecore"\nversion="7.1.1"\ndisplayName="FerriteCore"\n[[dependencies.ferritecore]]\nmodId="neoforge"\ntype="required"\nversionRange="[21.4.10,)"\nside="BOTH"\n[[dependencies.ferritecore]]\nmodId="minecraft"\ntype="required"\nversionRange="[1.21.4,1.21.5)"\nside="BOTH"\n' });
  const ctx = { platform: 'neoforge', gameVersion: '1.21.4', loaderVersion: '21.4.5', javaMajor: 21 };
  const issues = await check(t, { 'ferritecore.jar': neo }, ctx);
  assert.deepEqual(kinds(issues), ['loader:ferritecore.jar']);
  assert.equal(issues[0].fixable, false);
  assert.equal(issues[0].message, 'FerriteCore 7.1.1 needs NeoForge 21.4.10 or later; this server has 21.4.5');
  assert.deepEqual(await check(t, { 'ferritecore.jar': neo }, { ...ctx, loaderVersion: '21.4.12' }), []);
  const wrongMc = await check(t, { 'ferritecore.jar': neo }, { ...ctx, gameVersion: '1.21.5', loaderVersion: '21.5.1' });
  assert.deepEqual(kinds(wrongMc), ['minecraft:ferritecore.jar']);
  assert.equal(wrongMc[0].message, 'FerriteCore 7.1.1 needs Minecraft 1.21.4 up to 1.21.5; this server runs 1.21.5');
});

test('unreadable jars, plain libraries and unknown ranges never produce a problem', async (t) => {
  const issues = await check(t, {
    'not-a-zip.jar': async () => Buffer.from('nope'),
    'library.jar': (dir) => jarBytes(dir, { 'com/example/Lib.class': 'x' }),
    'weird.jar': fabricMod({ id: 'weird', name: 'Weird', version: '${version}', depends: { minecraft: '${mc_version}', fabricloader: 'some text' } }),
  });
  assert.deepEqual(issues, []);
});

test('a universal multi-loader jar checks only the server platform metadata, never Forge/NeoForge deps on Fabric', async (t) => {
  const universal = (dir) => jarBytes(dir, {
    'fabric.mod.json': JSON.stringify({
      schemaVersion: 1, id: 'spark', name: 'spark', version: '1.10.120', environment: '*',
      depends: { fabricloader: '>=0.18.0', minecraft: '~26.4-' },
    }),
    'META-INF/neoforge.mods.toml': 'modLoader="javafml"\nloaderVersion="[4,)"\n[[mods]]\nmodId="spark"\nversion="1.10.120"\ndisplayName="spark"\n[[dependencies.spark]]\nmodId="neoforge"\ntype="required"\nversionRange="[21.4,)"\nside="BOTH"\n[[dependencies.spark]]\nmodId="minecraft"\ntype="required"\nversionRange="[1.21.4,1.21.5)"\nside="BOTH"\n',
    'META-INF/mods.toml': 'modLoader="javafml"\nloaderVersion="[47,)"\n[[mods]]\nmodId="spark"\nversion="1.10.120"\ndisplayName="spark"\n[[dependencies.spark]]\nmodId="forge"\nmandatory=true\nversionRange="[47,)"\nside="BOTH"\n',
  });
  assert.deepEqual(await check(t, { 'spark.jar': universal }, fabric264), []);
  assert.deepEqual(await check(t, { 'spark.jar': universal }, { platform: 'neoforge', gameVersion: '1.21.4', loaderVersion: '21.4.12', javaMajor: 21 }), []);
  const wrongNeoMc = await check(t, { 'spark.jar': universal }, { platform: 'neoforge', gameVersion: '1.21.5', loaderVersion: '21.5.1', javaMajor: 21 });
  assert.deepEqual(kinds(wrongNeoMc), ['minecraft:spark.jar']);
});

test('client-only nested jars inside a server mod are skipped on dedicated servers, and highest nested version wins', async (t) => {
  const withClientNested = {
    id: 'hybrid', name: 'Hybrid Mod', version: '1.0.0', environment: '*',
    depends: { fabricloader: '>=0.20.0', minecraft: '26.4' },
    nested: [
      { id: 'hybrid-client-ui', name: 'Hybrid Client UI', version: '1.0.0', environment: 'client', depends: { sodium: '*', fabricloader: '>=9.0.0' } },
      { id: 'shared-lib', name: 'Shared Lib', version: '1.0.0', depends: {} },
    ],
  };
  const newerBundler = {
    id: 'z-newer', name: 'Newer Bundler', version: '1.0.0', environment: '*',
    depends: { 'shared-lib': '>=2.0.0' },
    nested: [
      { id: 'shared-lib', name: 'Shared Lib', version: '2.1.0', depends: {} },
    ],
  };
  assert.deepEqual(await check(t, { 'a-hybrid.jar': fabricMod(withClientNested), 'z-newer.jar': fabricMod(newerBundler) }, fabric264), []);
});
