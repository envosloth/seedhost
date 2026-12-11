import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { javaProbeFixture } from './java-probe-fixture.mjs';
import { writeTestZip, serverLayout } from './zip-fixture.mjs';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { ServerSetupClient } from '../dist/src/core/server-setup.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';

// The console starts empty on every Start (the view only: nothing on disk changes) and can be cleared by hand.
async function fixture(t) {
  const dir = await mkdtemp(path.join(process.env.TMPDIR, 'sh-console-'));
  const java = await javaProbeFixture(dir);
  const setup = new ServerSetupClient();
  setup.javaForRelease = async () => ({ executable: java, major: 21, version: '21.0.4' });
  const root = path.join(dir, 'app');
  const app = new SeedHostApplication(root, await createIdentity(), { serverSetup: setup });
  await app.open();
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const { serverId } = await app.importServerZip(await writeTestZip(path.join(dir, 's.zip'), serverLayout('vanilla')), { name: 'Console world', eulaAccepted: true });
  const events = [];
  app.onEvent(event => events.push(event));
  return { app, serverId, events };
}

test('Start clears the console from earlier runs and says so to the window', async t => {
  const f = await fixture(t);
  assert.ok((await f.app.getState()).logs.some(line => /Imported “Console world”/.test(line)), 'there is earlier output');
  await f.app.startServer(true);
  try {
    const logs = (await f.app.getState()).logs;
    assert.ok(!logs.some(line => /Imported “Console world”/.test(line)), 'earlier output is gone after Start: ' + logs.slice(0, 3).join(' | '));
    const clear = f.events.findIndex(e => e.type === 'log-clear' && e.serverId === f.serverId);
    assert.ok(clear >= 0, 'the window is told to clear');
    assert.ok(f.events.slice(clear + 1).some(e => e.type === 'log' && e.serverId === f.serverId), 'new output follows the clear');
  } finally { await f.app.stopServer(); }
});

test('a second Start clears the first run’s output too', async t => {
  const f = await fixture(t);
  await f.app.startServer(true);
  await f.app.stopServer();
  const afterStop = (await f.app.getState()).logs;
  assert.ok(afterStop.length > 0);
  f.events.length = 0;
  await f.app.startServer(true);
  try {
    assert.equal(f.events.filter(e => e.type === 'log-clear').length, 1);
    const logs = (await f.app.getState()).logs;
    assert.ok(!logs.includes(afterStop.at(-1)) || logs.length < afterStop.length, 'the first run’s stop lines are gone');
  } finally { await f.app.stopServer(); }
});

test('Clear empties one world’s console any time without touching others or stopping anything', async t => {
  const f = await fixture(t);
  await f.app.startServer(true);
  try {
    assert.ok((await f.app.getState()).logs.length > 0);
    f.events.length = 0;
    await f.app.clearConsole(f.serverId);
    const state = await f.app.getState();
    assert.deepEqual(state.logs, []);
    assert.equal(state.server.state, 'running', 'the server keeps running');
    assert.deepEqual(f.events.filter(e => e.type === 'log-clear').map(e => e.serverId), [f.serverId]);
  } finally { await f.app.stopServer(); }
  assert.ok((await f.app.getState()).logs.length > 0, 'output keeps arriving after a clear');
  await assert.rejects(f.app.clearConsole('not-a-world'), /server/i);
});

test('an automatic restart after a crash keeps the crash output', async t => {
  const f = await fixture(t);
  assert.ok((await f.app.getState()).logs.length > 0);
  await f.app.startServerWithApproval(async () => true, { keepConsole: true });
  try {
    assert.ok((await f.app.getState()).logs.some(line => /Imported “Console world”/.test(line)), 'earlier output is kept');
    assert.equal(f.events.filter(e => e.type === 'log-clear').length, 0);
  } finally { await f.app.stopServer(); }
});
