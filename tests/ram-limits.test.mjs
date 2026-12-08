import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { totalmem } from 'node:os';
import path from 'node:path';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';

// A server can never be given more memory than the PC it runs on physically has.
const physicalMiB = Math.floor(totalmem() / 1048576);
async function app(t) {
  assert.ok(process.env.TMPDIR?.replaceAll('\\', '/').toLowerCase().includes('hermes/cache/scratch'), 'disposable scratch root required');
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'seed-ram-'));
  const application = new SeedHostApplication(path.join(root, 'profile'), await createIdentity());
  await application.open();
  t.after(async () => { await application.close(); await rm(root, { recursive: true, force: true }); });
  return { root, application };
}

test('state reports this PC\'s physical memory for the memory sliders', async t => {
  const { application } = await app(t);
  assert.deepEqual((await application.getState()).system, { totalMemoryMiB: physicalMiB });
});

test('saving or creating with more memory than this PC has is refused before anything changes', { skip: physicalMiB + 512 > 65536 && 'this PC has 64 GB or more' }, async t => {
  const { root, application } = await app(t);
  const source = path.join(root, 'source'); await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n'); await writeFile(path.join(source, 'world.bin'), 'w');
  await application.importExisting(source, true);
  const before = (await application.getState()).server.profile;
  const tooMuch = (Math.floor(physicalMiB / 512) + 1) * 512;
  await assert.rejects(application.configureSimpleProfile({ javaExecutable: process.execPath, memoryMiB: tooMuch }), /This PC has .* of memory/);
  assert.deepEqual((await application.getState()).server.profile, before, 'launch profile unchanged');
  await assert.rejects(application.createServer({ name: 'Too big', loader: 'vanilla', gameVersion: '1.21.1', javaExecutable: '', memoryMiB: tooMuch, eulaAccepted: true }), /This PC has .* of memory/);
  await assert.rejects(application.createServerFromMrpack({ name: 'Too big', javaExecutable: '', memoryMiB: tooMuch, eulaAccepted: true, source: 'modrinth', projectId: 'abcdefgh' }), /This PC has .* of memory/);
  assert.equal((await application.getState()).servers.length, 1, 'nothing was created');
});
