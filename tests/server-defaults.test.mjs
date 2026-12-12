// "White list should be turned off by default when a server is created so people can just join when the server goes
// up. And if the user switches on hardcore mode the difficulty should go to hard as well." New worlds start with the
// whitelist written OFF (white-list=false, enforce-whitelist=false); existing worlds keep exactly what they had.
// Hardcore always means Hard difficulty, whichever screen turned it on.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, mkdir, rm, readFile, writeFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { javaProbeFixture } from './java-probe-fixture.mjs';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { ServerSetupClient } from '../dist/src/core/server-setup.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { readSnapshot, materializeSnapshot } from '../dist/src/core/snapshots.js';
import * as properties from '../dist/src/core/server-properties.js';
const { readServerProperties, patchServerProperties, validateServerProperties } = properties;
const newServerProperties = (...args) => properties.newServerProperties(...args);
import { validateCall } from '../dist/src/core/ipc-policy.js';

async function setupFixture(t) {
  const dir = await mkdtemp(path.join(process.env.TMPDIR, 'seed-server-defaults-'));
  const java = await javaProbeFixture(dir, { server: false });
  const jar = Buffer.from('Verified fixture bytes, NOT Minecraft');
  const sha1 = bytes => createHash('sha1').update(bytes).digest('hex');
  let origin;
  const metadata = () => JSON.stringify({ id: '1.21.1', javaVersion: { majorVersion: 21 }, downloads: { server: { url: origin + '/server.jar', size: jar.length, sha1: sha1(jar) } } });
  const http = createServer((req, res) => {
    if (req.url === '/mc/game/version_manifest_v2.json') res.end(JSON.stringify({ latest: { release: '1.21.1' }, versions: [{ id: '1.21.1', type: 'release', url: origin + '/version', sha1: sha1(metadata()) }] }));
    else if (req.url === '/version') res.end(metadata());
    else if (req.url === '/server.jar') res.end(jar);
    else { res.statusCode = 404; res.end('missing'); }
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${http.address().port}`;
  const app = new SeedHostApplication(path.join(dir, 'app'), await createIdentity(), { serverSetup: new ServerSetupClient({ testOnly: { origin } }) });
  await app.open();
  t.after(async () => { await app.close(); http.closeAllConnections(); await new Promise(resolve => http.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  return { app, dir, input: { name: 'Friends world', loader: 'vanilla', gameVersion: '1.21.1', javaExecutable: java, memoryMiB: 1024, eulaAccepted: true } };
}
const propertiesOf = async server => readServerProperties(await readFile(path.join(server.serverDir, 'server.properties'), 'utf8'));
const rawProperties = async server => readFile(path.join(server.serverDir, 'server.properties'), 'utf8');

test('a newly created world starts with the whitelist off, written into its first revision', async t => {
  const f = await setupFixture(t);
  await f.app.createServer(f.input);
  const server = (await f.app.getState()).server;
  const text = await rawProperties(server);
  assert.match(text, /^white-list=false$/m);
  assert.match(text, /^enforce-whitelist=false$/m);
  const restored = path.join(f.dir, 'restored'); await materializeSnapshot(server.storeDir, server.snapshotId, restored);
  assert.match(await readFile(path.join(restored, 'server.properties'), 'utf8'), /^white-list=false$/m, 'the first backup has it too');
  assert.equal((await f.app.getServerDashboard(server.id)).settings['white-list'], 'false', 'the Players page can read it');
});

test('the setup guide’s Hardcore choice makes the new world Hard; its difficulty choice is kept otherwise', async t => {
  const f = await setupFixture(t);
  await f.app.createServer({ ...f.input, difficulty: 'easy', hardcore: true });
  const hardcore = await propertiesOf((await f.app.getState()).server);
  assert.equal(hardcore.hardcore, 'true');
  assert.equal(hardcore.difficulty, 'hard', 'Hardcore worlds always use Hard difficulty');
  assert.equal(hardcore['white-list'], 'false');
  await f.app.createServer({ ...f.input, name: 'Calm world', difficulty: 'peaceful', hardcore: false });
  const calm = await propertiesOf((await f.app.getState()).server);
  assert.equal(calm.hardcore, 'false');
  assert.equal(calm.difficulty, 'peaceful');
});

test('an imported folder without server.properties starts with the whitelist off; the original folder is untouched', async t => {
  const f = await setupFixture(t);
  const source = path.join(f.dir, 'bare-source'); await mkdir(source);
  await writeFile(path.join(source, 'eula.txt'), 'eula=true\n'); await writeFile(path.join(source, 'world.dat'), 'keep');
  await f.app.importExisting(source, true);
  const server = (await f.app.getState()).server;
  const text = await rawProperties(server);
  assert.match(text, /^white-list=false$/m); assert.match(text, /^enforce-whitelist=false$/m);
  assert.deepEqual((await readdir(source)).sort(), ['eula.txt', 'world.dat'], 'nothing is written into the folder the user picked');
});

test('an imported server keeps its own whitelist and difficulty settings exactly', async t => {
  const f = await setupFixture(t);
  const source = path.join(f.dir, 'own-source'); await mkdir(source);
  const original = '# mine\nwhite-list=true\nenforce-whitelist=true\ndifficulty=easy\nhardcore=false\n';
  await writeFile(path.join(source, 'server.properties'), original); await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await f.app.importExisting(source, true);
  assert.equal(await rawProperties((await f.app.getState()).server), original);
  // The same goes for a file that sets only some keys: nothing is added to an existing server's own file.
  const partial = path.join(f.dir, 'partial-source'); await mkdir(partial);
  await writeFile(path.join(partial, 'server.properties'), 'motd=Mine\n');
  await f.app.importExisting(partial, true);
  assert.equal(await rawProperties((await f.app.getState()).server), 'motd=Mine\n');
});

test('turning Hardcore on in Settings saves Hard difficulty with it, and Hard stays while Hardcore is on', { skip: process.platform !== 'win32' }, async t => {
  const f = await setupFixture(t);
  const source = path.join(f.dir, 'settings-source'); await mkdir(source);
  await writeFile(path.join(source, 'server.properties'), 'difficulty=easy\nhardcore=false\n'); await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
  await f.app.importExisting(source, true);
  const id = (await f.app.getState()).server.id;
  await f.app.saveServerSettings(id, { hardcore: true });
  let settings = (await f.app.getServerDashboard(id)).settings;
  assert.equal(settings.hardcore, 'true'); assert.equal(settings.difficulty, 'hard');
  await f.app.saveServerSettings(id, { difficulty: 'peaceful' });
  assert.equal((await f.app.getServerDashboard(id)).settings.difficulty, 'hard', 'a Hardcore world cannot be made easier');
  await f.app.saveServerSettings(id, { hardcore: false });
  settings = (await f.app.getServerDashboard(id)).settings;
  assert.equal(settings.hardcore, 'false'); assert.equal(settings.difficulty, 'hard', 'turning Hardcore off keeps Hard until the user changes it');
  await f.app.saveServerSettings(id, { difficulty: 'normal' });
  assert.equal((await f.app.getServerDashboard(id)).settings.difficulty, 'normal');
});

test('the new-world defaults never override what a file already says, and Hardcore wins over a lower difficulty', () => {
  assert.equal(newServerProperties(''), 'white-list=false\nenforce-whitelist=false\n');
  assert.equal(newServerProperties('server-port=25566\r\n'), 'server-port=25566\r\nwhite-list=false\r\nenforce-whitelist=false\r\n');
  assert.equal(newServerProperties('white-list=true\n'), 'white-list=true\nenforce-whitelist=false\n', 'a modpack’s own choice is kept');
  assert.equal(readServerProperties(newServerProperties('', { difficulty: 'easy', hardcore: 'true' })).difficulty, 'hard');
  assert.equal(readServerProperties(patchServerProperties('hardcore=true\ndifficulty=hard\n', { difficulty: 'easy' })).difficulty, 'hard');
  assert.deepEqual(validateServerProperties({ 'enforce-whitelist': true }), { 'enforce-whitelist': 'true' });
});

test('the New world IPC accepts the optional difficulty and Hardcore choices and nothing else', () => {
  const context = ['file:///app', 'file:///app', { senderId: 1, expectedSenderId: 1, isMainFrame: true }];
  const base = { name: 'World', loader: 'vanilla', gameVersion: '1.21.1', javaExecutable: '', memoryMiB: 2048, eulaAccepted: true };
  assert.deepEqual(validateCall('createServer', base, ...context), base);
  assert.deepEqual(validateCall('createServer', { ...base, difficulty: 'hard', hardcore: true }, ...context), { ...base, difficulty: 'hard', hardcore: true });
  for (const extra of [{ difficulty: 'impossible' }, { hardcore: 'yes' }, { 'white-list': true }]) assert.throws(() => validateCall('createServer', { ...base, ...extra }, ...context), /Invalid new server/);
});
