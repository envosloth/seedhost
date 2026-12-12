import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { resolveJavaAotArgs } from '../dist/src/core/java-aot.js';

const run = promisify(execFile);
const scratch = process.env.TMPDIR;
assert.ok(scratch, 'Tests require TMPDIR; never use application state');
async function root(t) {
  const dir = await mkdtemp(path.join(scratch, 'fabric-aot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A native stand-in for a Java 25 runtime (NOT Java): `-version` answers 25, and a launch behaves like the user's
 * failed start: Fabric refuses the mods, the JVM's AOT training run then writes its cache and prints its lines.
 */
async function failingJava25(dir) {
  const executable = path.join(dir, 'jre', 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  await mkdir(path.dirname(executable), { recursive: true });
  const fabricLines = [
    '[21:01:20] [main/INFO]: Loading Minecraft 26.4 with Fabric Loader 0.19.5',
    '[21:01:21] [main/ERROR]: Incompatible mods found!',
    'net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!',
    "\t - Mod 'Clumps' (clumps) 26.4.1 requires version 0.20.1 or later of mod 'Fabric Loader' (fabricloader), but only the wrong version is present: 0.19.5!",
  ];
  if (process.platform !== 'win32') {
    await writeFile(executable, `#!${process.execPath}
const fs = require('node:fs'); const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '-version') { process.stderr.write('openjdk version "25.0.1" 2025-10-21\\n'); process.exit(0); }
for (const line of ${JSON.stringify(fabricLines)}) console.log(line);
const out = args.find((arg) => arg.startsWith('-XX:AOTCacheOutput='));
for (let i = 0; i < 40; i++) console.log('[1.566s][warning][aot] Skipping net/fabricmc/loader/impl/Fixture' + i + ': Signed JAR');
if (out) { const file = out.slice('-XX:AOTCacheOutput='.length); fs.writeFileSync(file, 'training run of a failed start');
  console.log('Reading AOTConfiguration ' + file + '.config and writing AOTCache ' + file); console.log('AOTCache creation is complete: ' + file + ' 25296896 bytes'); console.log('Removed temporary AOT configuration file ' + file + '.config'); }
process.exit(1);
`);
    await (await import('node:fs/promises')).chmod(executable, 0o700);
    return executable;
  }
  const literal = (value) => '@"' + value.replaceAll('"', '""') + '"';
  const source = path.join(dir, 'FailingJava25.cs');
  await writeFile(source, `using System; using System.IO;
class FailingJava25 {
  static int Main(string[] args) {
    if (args.Length == 1 && args[0] == "-version") { Console.Error.Write("openjdk version \\"25.0.1\\" 2025-10-21\\n"); return 0; }
    ${fabricLines.map((line) => `Console.WriteLine(${literal(line)});`).join('\n    ')}
    string output = null;
    foreach (var arg in args) if (arg.StartsWith("-XX:AOTCacheOutput=")) output = arg.Substring("-XX:AOTCacheOutput=".Length);
    for (int i = 0; i < 40; i++) Console.WriteLine("[1.566s][warning][aot] Skipping net/fabricmc/loader/impl/Fixture" + i + ": Signed JAR");
    if (output != null) {
      File.WriteAllText(output, "training run of a failed start");
      Console.WriteLine("Reading AOTConfiguration " + output + ".config and writing AOTCache " + output);
      Console.WriteLine("AOTCache creation is complete: " + output + " 25296896 bytes");
      Console.WriteLine("Removed temporary AOT configuration file " + output + ".config");
    }
    return 1;
  }
}`);
  await run('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe', ['/nologo', '/target:exe', '/out:' + executable, source], { windowsHide: true });
  return executable;
}

test('a Start never asks Java to record an AOT cache, and a failed start still shows the real reason', async (t) => {
  const dir = await root(t);
  const java = await failingJava25(dir);
  const source = path.join(dir, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'server.jar'), 'fixture');
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(source, 'server.properties'), 'server-port=0\n');
  const appRoot = path.join(dir, 'app');
  const app = new SeedHostApplication(appRoot, await createIdentity(), {});
  t.after(() => app.close().catch(() => {}));
  await app.open();
  await app.importExisting(source, true);
  await app.saveProfile({ executable: java, args: ['-Xmx1G', '-jar', 'server.jar', 'nogui'] });
  const failure = await app.startServer(true).then(() => null, (error) => error);
  assert.ok(failure, 'the start fails');
  // Java writes a recorded cache when it exits, which made that Stop 5-19 s slower: no launch records one.
  assert.ok(!(await app.getState()).logs.some((line) => line.includes('AOTCache creation is complete')), 'no training run was asked for');
  const cached = (await readdir(path.join(appRoot, 'aot-cache')).catch(() => [])).filter((name) => name.endsWith('.aot'));
  assert.deepEqual(cached, [], 'no AOT cache is written');
  assert.match(failure.message, /Clumps needs a newer Fabric Loader \(0\.20\.1 or later\); this server has 0\.19\.5/);
  assert.doesNotMatch(failure.message, /AOTCache|AOTConfiguration|\[warning\]\[aot\]/);
});

test('the AOT cache key covers the server libraries, so a loader update never reuses a stale cache', async (t) => {
  const java25 = process.env.SEEDHOST_JAVA25 || (process.env.APPDATA ? path.join(process.env.APPDATA, 'SeedHost', 'runtimes', 'java-runtime-epsilon', 'bin', 'java.exe') : '');
  if (!java25 || !await stat(java25).then(() => true, () => false)) return t.skip('no Java 25 runtime on this PC');
  const dir = await root(t);
  const serverDir = path.join(dir, 'server'), cacheRoot = path.join(dir, 'aot-cache');
  await mkdir(path.join(serverDir, 'libraries'), { recursive: true });
  await mkdir(path.join(serverDir, 'mods'));
  await writeFile(path.join(serverDir, 'fabric-server-launch.jar'), 'launcher');
  await writeFile(path.join(serverDir, 'libraries', 'lib-6.jar'), 'fabric-loader 0.19.5');
  const args = ['-Xmx1G', '-jar', 'fabric-server-launch.jar', 'nogui'];
  const first = await resolveJavaAotArgs({ cacheRoot, serverDir, executable: java25, args });
  // A cache an earlier version made for these exact files is used …
  await mkdir(cacheRoot, { recursive: true });
  await writeFile(first.aotPath, 'cache made by an earlier version');
  assert.equal((await resolveJavaAotArgs({ cacheRoot, serverDir, executable: java25, args })).mode, 'use');
  await writeFile(path.join(serverDir, 'libraries', 'lib-6.jar'), 'fabric-loader 0.20.1!');
  const second = await resolveJavaAotArgs({ cacheRoot, serverDir, executable: java25, args });
  assert.notEqual(second.aotPath, first.aotPath, 'a different loader library gives a different cache');
  assert.equal(second.mode, 'none', '… and never one made for a different loader');
});
