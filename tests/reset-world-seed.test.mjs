import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';

const scratch = process.env.TMPDIR;
assert.ok(scratch, 'TMPDIR required');

// Real files written by a vanilla Minecraft 26.3 server (world_version 5023) that generated a world with
// level-seed=-4172144997902289642. Since 26.x the seed lives in world/data/minecraft/world_gen_settings.dat and
// level.dat no longer carries WorldGenSettings or RandomSeed.
const REAL_26_3_SEED = '-4172144997902289642';
const REAL_26_3_LEVEL_DAT = 'H4sIAAAAAAAA/1WRwW7UMBCG/+Ckm2RBPSy8BgeQOHBCpagCClqpVTlG03iWterYkW12SV9mJd6DV6OMswKEL7Z+/5p/vpkWaFGeU6IWK202G9N/s2nqIqdk3NdYo/2nomSKU4F6S0H3PjAKnFjf37EGSpTXZmAcj2pwuuMQjXfd1sTkw6RELoDVQaG+oIGvp3F2N3h8xUHMZ4GclsRsW+zIGWtJyetYBvjws0R7STGtLU05svhhPp4dWlRxpL1bQo0+5uyHh19v5L6Qe12hGk3qtzmpRqOlRTeXWw3GcR9ok157idj7YHUFNdF+BmixuDkGC++VozFufZIKJ9Kr4YhyIOMUHr3XGalG+VmQUL549fxlzrnkHdtZqubKBZbGmWTImnvWRYHmC8VPXmvhUFjmBdz84VwdCjwha/3+rR+GPBPppsmWNfV3scHinaNby/r/UTWoz038+6HwbCakkDozjEEgBT1FPA2sZSGOO/4+CsxRPU2BNHeBb8mS6/NmfgMo4695HAIAAA==';
const REAL_26_3_WORLD_GEN_SETTINGS = 'H4sIAAAAAAAA/6VSQU7DQAyciAiFbRGgABJf6blv4BqliWlXaryV7aXqL3gAEt/gBbyLBYpCaSIOXPbgGc+MvXaAQ97WVmeYLAJHrZoVqSFHrkTt293T7PU53mYol8QktVGlJrGxKKSZg2t9R6w+sDqUnWdqpH6wWXgk2QZZtw5n+84gBQolM89LHeFOFz50ySJEaajA6Sa5kA2SC+S22xBueqyLa/MVB6+Eb/iihw+BIc20jOu+bCuqmNIrY0Nc/hDfE0cmOGL+N/5gzpT/6rBOPPoD5z3zk/Ur+ZfNsdzf0QZ6gBNM5unM7kk+jgUoX/AO8hutin0CAAA=';

/** 1.16–1.21 layout: Data.WorldGenSettings.seed inside level.dat. */
function makeLegacyLevelDat(seed) {
  const parts = [];
  const u8 = (v) => parts.push(Buffer.from([v]));
  const str = (s) => { const b = Buffer.from(s, 'utf8'); const l = Buffer.alloc(2); l.writeUInt16BE(b.length, 0); parts.push(l, b); };
  const i64 = (v) => { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(v), 0); parts.push(b); };
  u8(10); str('');
  u8(10); str('Data');
  u8(10); str('WorldGenSettings');
  u8(4); str('seed'); i64(seed);
  u8(0);
  u8(0);
  u8(0);
  return gzipSync(Buffer.concat(parts));
}

async function exists(p) { try { await stat(p); return true; } catch { return false; } }

async function soloServer(t, prefix, writeWorld) {
  const root = await mkdtemp(path.join(scratch, prefix));
  const app = new SeedHostApplication(path.join(root, 'app'), await createIdentity());
  t.after(async () => { await app.close().catch(() => undefined); await rm(root, { recursive: true, force: true }).catch(() => undefined); });
  await app.open();
  const src = path.join(root, 'src');
  await mkdir(path.join(src, 'world'), { recursive: true });
  await mkdir(path.join(src, 'mods'), { recursive: true });
  await writeFile(path.join(src, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(src, 'server.properties'), 'server-port=0\nmotd=Seed Keep\nlevel-name=world\nlevel-seed=\nlevel-type=minecraft\\:normal\n');
  await writeWorld(path.join(src, 'world'));
  await app.importExisting(src, true);
  return { app, server: (await app.getState()).server };
}

test('Reset world keeping the seed reads the seed of a real Minecraft 26.3 world and keeps it for later resets', async (t) => {
  const { app, server } = await soloServer(t, 'reset-seed-26-', async (world) => {
    await mkdir(path.join(world, 'data', 'minecraft'), { recursive: true });
    await writeFile(path.join(world, 'level.dat'), Buffer.from(REAL_26_3_LEVEL_DAT, 'base64'));
    await writeFile(path.join(world, 'data', 'minecraft', 'world_gen_settings.dat'), Buffer.from(REAL_26_3_WORLD_GEN_SETTINGS, 'base64'));
  });
  await app.resetWorld(server.id, { seedMode: 'same' });
  assert.equal(await exists(path.join(server.serverDir, 'world')), false, 'old world removed');
  const props = await readFile(path.join(server.serverDir, 'server.properties'), 'utf8');
  assert.match(props, new RegExp(`^level-seed=${REAL_26_3_SEED}\\r?$`, 'm'), 'same seed written to server.properties');
  assert.match(props, /motd=Seed Keep/);

  // A second "same seed" reset keeps it (now read from server.properties, the world folder is gone).
  await mkdir(path.join(server.serverDir, 'world'), { recursive: true });
  await writeFile(path.join(server.serverDir, 'world', 'level.dat'), Buffer.from(REAL_26_3_LEVEL_DAT, 'base64'));
  await app.resetWorld(server.id, { seedMode: 'same' });
  assert.match(await readFile(path.join(server.serverDir, 'server.properties'), 'utf8'), new RegExp(`^level-seed=${REAL_26_3_SEED}\\r?$`, 'm'));
});

test('Reset world keeping the seed still reads 1.16–1.21 worlds (WorldGenSettings in level.dat)', async (t) => {
  const { app, server } = await soloServer(t, 'reset-seed-legacy-', async (world) => {
    await writeFile(path.join(world, 'level.dat'), makeLegacyLevelDat(-1234567890123456789n));
  });
  await app.resetWorld(server.id, { seedMode: 'same' });
  assert.match(await readFile(path.join(server.serverDir, 'server.properties'), 'utf8'), /^level-seed=-1234567890123456789\r?$/m);
});

test('Reset world keeping the seed refuses plainly, and changes nothing, when the seed cannot be read', async (t) => {
  const { app, server } = await soloServer(t, 'reset-seed-unreadable-', async (world) => {
    await writeFile(path.join(world, 'level.dat'), Buffer.from('not nbt at all'));
    await mkdir(path.join(world, 'region'), { recursive: true });
    await writeFile(path.join(world, 'region', 'r.0.0.mca'), 'precious');
  });
  const before = (await app.listSnapshots()).length;
  await assert.rejects(() => app.resetWorld(server.id, { seedMode: 'same' }), (error) => {
    assert.match(error.message, /seed/i);
    assert.doesNotMatch(error.message, /nbt|level\.dat|world_gen/i, 'plain words only');
    return true;
  });
  assert.equal(await readFile(path.join(server.serverDir, 'world', 'region', 'r.0.0.mca'), 'utf8'), 'precious', 'world untouched');
  assert.match(await readFile(path.join(server.serverDir, 'server.properties'), 'utf8'), /^level-seed=\r?$/m, 'no random seed slipped in');
  assert.equal((await app.listSnapshots()).length, before, 'no reset backup made for a refused reset');
});
