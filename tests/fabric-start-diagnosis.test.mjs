import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { diagnoseConsoleLines, diagnoseCrashText, isJvmHousekeepingLine } from '../dist/src/core/crash-reports.js';

// Real output from the user's "Clover Springs" world (Minecraft 26.4, Fabric Loader 0.19.5, Clumps 26.4.1 and
// Fabric API 0.169.3+26.4), captured by running a copy of that server in a scratch folder with the app's AOT flags.
const fixture = (name) => readFile(path.resolve('tests/fixtures', name), 'utf8');
const lines = (text) => text.split(/\r?\n/).filter(Boolean);

test('JVM AOT/CDS housekeeping lines are recognised as noise, Minecraft lines are not', async () => {
  assert.equal(typeof isJvmHousekeepingLine, 'function');
  const console = lines(await fixture('fabric-incompatible-console.txt'));
  const noise = console.filter(isJvmHousekeepingLine);
  assert.ok(noise.length >= 450, `the training run printed ${noise.length} AOT lines`);
  for (const line of console.slice(-5)) assert.equal(isJvmHousekeepingLine(line), true, line);
  assert.equal(isJvmHousekeepingLine('[warning][cds] Archived non-system classes are disabled'), true);
  assert.equal(isJvmHousekeepingLine('Picked up JAVA_TOOL_OPTIONS: -XX:+UseZGC'), true);
  assert.equal(isJvmHousekeepingLine('[21:01:21] [main/ERROR]: Incompatible mods found!'), false);
  assert.equal(isJvmHousekeepingLine("\t - Mod 'Clumps' (clumps) 26.4.1 requires version 0.20.1 or later of mod 'Fabric Loader' (fabricloader), but only the wrong version is present: 0.19.5!"), false);
});

test('the real latest.log gives the plain reason: the mods need a newer Fabric Loader', async () => {
  const diagnosis = diagnoseCrashText(await fixture('fabric-incompatible-latest-log.txt'));
  assert.equal(diagnosis.headline, 'Clumps and Fabric API need a newer Fabric Loader (0.20.1 or later); this server has 0.19.5');
  assert.equal(diagnosis.category, 'mod-conflict');
  assert.match(diagnosis.suggestion, /Start again|update/i);
  assert.match(diagnosis.suggestion, /Mods tab/);
  assert.deepEqual(diagnosis.suspectedMods, ['Clumps', 'Fabric API']);
});

test('the real console output (AOT lines last) gives the same reason, never the AOT lines', async () => {
  const diagnosis = diagnoseConsoleLines(lines(await fixture('fabric-incompatible-console.txt')));
  assert.ok(diagnosis, 'the console output is diagnosed');
  assert.equal(diagnosis.headline, 'Clumps and Fabric API need a newer Fabric Loader (0.20.1 or later); this server has 0.19.5');
  assert.doesNotMatch(JSON.stringify(diagnosis), /AOT/);
});

test('only the tail of the console (what a start failure keeps) still names Fabric API, not its 40 parts', async () => {
  const tail = lines(await fixture('fabric-incompatible-console.txt')).filter((line) => !isJvmHousekeepingLine(line)).slice(-16);
  const diagnosis = diagnoseConsoleLines(tail);
  assert.ok(diagnosis);
  assert.equal(diagnosis.headline, 'Fabric API needs a newer Fabric Loader (0.20.0 or later); this server has 0.19.5');
});

test('Fabric\'s other resolution messages get plain headlines too', () => {
  const missing = diagnoseCrashText([
    '[main/ERROR]: Incompatible mods found!',
    'net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!',
    "\t - Mod 'Mod Menu' (modmenu) 9.0.0 requires any version of mod 'Fabric API' (fabric-api), which is missing!",
  ].join('\n'));
  assert.equal(missing.headline, 'Mod Menu needs Fabric API, which isn’t installed');
  assert.match(missing.suggestion, /Add Fabric API/);
  const missingId = diagnoseCrashText("\t - Mod 'Sodium' (sodium) 0.6.0 requires version 1.2.0 or later of fabric-renderer-api-v1, which is missing!");
  assert.equal(missingId.headline, 'Sodium needs fabric-renderer-api-v1 (1.2.0 or later), which isn’t installed');
  const minecraft = diagnoseCrashText("\t - Mod 'Lithium' (lithium) 0.14.0 requires version 1.21.1 of mod 'Minecraft' (minecraft), but only the wrong version is present: 26.4!");
  assert.equal(minecraft.headline, 'Lithium was made for a different Minecraft version (1.21.1); this server runs 26.4');
  assert.match(minecraft.suggestion, /Minecraft 26\.4/);
  const java = diagnoseCrashText("\t - Mod 'Clumps' (clumps) 26.4.1 requires version 25 or later of mod 'Java HotSpot(TM) 64-Bit Server VM' (java), but only the wrong version is present: 21!");
  assert.equal(java.category, 'java-version');
  assert.equal(java.headline, 'Clumps needs a newer Java (25 or later); this server uses Java 21');
  const breaks = diagnoseCrashText("\t - Mod 'OptiFabric' (optifabric) 1.14.3 is incompatible with any version of mod 'Sodium' (sodium), but a matching version is present: 0.6.0!");
  assert.equal(breaks.headline, 'OptiFabric doesn’t work together with Sodium');
});

test('a failed start keeps the server\'s own last lines, not the JVM\'s AOT lines printed after them', async (t) => {
  const { ServerProcess } = await import('../dist/src/core/launcher.js');
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const dir = await mkdtemp(path.join(process.env.TMPDIR, 'fabric-launcher-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'crash.mjs');
  await writeFile(script, `console.log('[main/ERROR]: Incompatible mods found!');
console.log("\t - Mod 'Clumps' (clumps) 26.4.1 requires version 0.20.1 or later of mod 'Fabric Loader' (fabricloader), but only the wrong version is present: 0.19.5!");
for (let i = 0; i < 40; i++) console.log('[1.566s][warning][aot] Skipping org/objectweb/asm/Label' + i + ': Old class has been linked');
console.log('AOTCache creation is complete: C:\\aot\\mc.aot 25296896 bytes');
process.exit(1);`);
  const server = new ServerProcess({ executable: process.execPath, args: [script], cwd: dir, startTimeoutMs: 10000, stopTimeoutMs: 5000 });
  const error = await server.start().then(() => null, (failure) => failure);
  assert.ok(error);
  assert.match(error.message, /Incompatible mods found!/);
  assert.match(error.message, /Mod 'Clumps'/);
  assert.doesNotMatch(error.message, /\[aot\]|AOTCache/);
});
