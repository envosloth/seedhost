import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { javaProbeFixture } from './java-probe-fixture.mjs';
import { ServerSetupClient, requiredJavaMajor } from '../dist/src/core/server-setup.js';

async function runtimeFixture(t) {
  const dir = await mkdtemp(path.join(process.env.TMPDIR, 'sh-zipjava-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const runtimeRoot = path.join(dir, 'runtimes');
  const exe = path.join(runtimeRoot, 'java-runtime-delta', 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  await javaProbeFixture(dir, { executable: exe, version: '21.0.4', server: false });
  await writeFile(path.join(runtimeRoot, 'java-runtime-delta', '.seedhost-runtime.json'), JSON.stringify({ version: 1, component: 'java-runtime-delta', java: process.platform === 'win32' ? 'bin/java.exe' : 'bin/java' }));
  return { dir, runtimeRoot, exe };
}

test('Java for an imported server follows Mojang’s requirement for its version', async t => {
  const f = await runtimeFixture(t);
  let origin;
  const meta = id => JSON.stringify({ id, javaVersion: { majorVersion: 21, component: 'java-runtime-delta' } });
  const http = createServer((req, res) => {
    if (req.url === '/mc/game/version_manifest_v2.json') res.end(JSON.stringify({ latest: { release: '1.21.1' }, versions: [{ id: '1.21.1', type: 'release', url: origin + '/v/1.21.1', sha1: createHash('sha1').update(meta('1.21.1')).digest('hex') }] }));
    else if (req.url === '/v/1.21.1') res.end(meta('1.21.1'));
    else { res.statusCode = 404; res.end(); }
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${http.address().port}`;
  t.after(() => new Promise(resolve => { http.closeAllConnections(); http.close(resolve); }));
  const java = await new ServerSetupClient({ testOnly: { origin } }).javaForRelease('1.21.1', f.runtimeRoot);
  assert.equal(java.major, 21); assert.equal(java.executable, f.exe);
});

test('offline, the built-in table picks Java and says plainly when the right one is missing', async t => {
  const f = await runtimeFixture(t);
  const offline = new ServerSetupClient({ testOnly: { origin: 'http://127.0.0.1:9', timeoutMs: 500 } });
  const java = await offline.javaForRelease('1.21.1', f.runtimeRoot);
  assert.equal(java.executable, f.exe);
  const saved = { PATH: process.env.PATH, JAVA_HOME: process.env.JAVA_HOME };
  process.env.PATH = ''; delete process.env.JAVA_HOME;
  t.after(() => { process.env.PATH = saved.PATH; if (saved.JAVA_HOME !== undefined) process.env.JAVA_HOME = saved.JAVA_HOME; });
  await assert.rejects(offline.javaForRelease('1.16.5', f.runtimeRoot), /Java 8/);
});

test('required Java by Minecraft version', () => {
  assert.equal(requiredJavaMajor('1.12.2'), 8);
  assert.equal(requiredJavaMajor('1.16.5'), 8);
  assert.equal(requiredJavaMajor('1.17.1'), 16);
  assert.equal(requiredJavaMajor('1.18.2'), 17);
  assert.equal(requiredJavaMajor('1.20.4'), 17);
  assert.equal(requiredJavaMajor('1.20.5'), 21);
  assert.equal(requiredJavaMajor('1.21.1'), 21);
  assert.equal(requiredJavaMajor('26.1'), 25);
});
