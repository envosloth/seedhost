import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createSocket } from 'node:dgram';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const scratch = process.env.TMPDIR;
assert.ok(scratch, 'Tests require TMPDIR');
const src = rel => readFile(path.join(root, rel), 'utf8');

test('corrupt always-on settings never abort app startup', async (t) => {
  const { AlwaysOnHost } = await import('../dist/src/core/always-on.js');
  const { createIdentity } = await import('../dist/src/core/peer-transport.js');
  const sock = createSocket('udp4');
  await new Promise(r => sock.bind(0, '127.0.0.1', r));
  const discoveryPort = sock.address().port;
  await new Promise(r => sock.close(r));
  const tmp = await mkdtemp(path.join(scratch, 'reg-always-on-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  await mkdir(tmp, { recursive: true });
  await writeFile(path.join(tmp, 'always-on.json'), '{"version":1,"enabled":true,');
  const host = new AlwaysOnHost(tmp, await createIdentity(), { host: '127.0.0.1', port: 0, gamePorts: [0], discoveryPort });
  t.after(() => host.close());
  await host.restore();
  const status = await host.status();
  assert.equal(status.enabled, false);
  assert.equal(status.running, false);
  assert.match(status.error ?? '', /settings could not be read/i);
  await writeFile(path.join(tmp, 'always-on.json'), 'null');
  await host.restore();
  assert.equal((await host.status()).enabled, false);
});

test('backup mirror slugs never escape the chosen mirror folder', async (t) => {
  const { safeMirrorSlug, mirrorSnapshotToFolder } = await import('../dist/src/core/backup-mirror.js');
  const { createSnapshot } = await import('../dist/src/core/snapshots.js');
  assert.equal(safeMirrorSlug('..'), 'seedhost-world');
  assert.equal(safeMirrorSlug('.'), 'seedhost-world');
  assert.equal(safeMirrorSlug('...'), 'seedhost-world');
  assert.equal(safeMirrorSlug('My. '), 'My');
  assert.equal(safeMirrorSlug('CON'), 'seedhost-CON');
  const tmp = await mkdtemp(path.join(scratch, 'reg-mirror-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const source = path.join(tmp, 'source'), store = path.join(tmp, 'store'), mirror = path.join(tmp, 'usb', 'Mirror');
  await mkdir(path.join(source, 'world'), { recursive: true });
  await mkdir(mirror, { recursive: true });
  await writeFile(path.join(source, 'world', 'level.dat'), 'world-bytes');
  const snapshot = await createSnapshot(source, store);
  const result = await mirrorSnapshotToFolder({ serverId: 'a'.repeat(32), storeDir: store, snapshotId: snapshot.id, serverName: '..', mirrorDir: mirror, forbiddenRoots: [source, store], retentionCount: 2 });
  const rel = path.relative(mirror, result.archivePath);
  assert.ok(rel && !rel.startsWith('..') && !path.isAbsolute(rel), 'archive stays inside the mirror folder');
  assert.equal(path.dirname(path.dirname(result.archivePath)), mirror);
});

test('updater fallback selects only the matching version and prefers the first match', async () => {
  const { selectUpdate } = await import('../dist/src/core/updater.js');
  const asset = (name) => ({ name, browser_download_url: `https://github.com/seedhost/seedhost/releases/download/v1.0.2/${name}`, size: 1000 });
  const release = (assets) => [{ tag_name: 'v1.0.2', draft: false, published_at: '2026-12-16T00:00:00Z', body: 'notes', assets }];
  const selected = selectUpdate(release([asset('SeedHost-1.0.2-renamed-win32-x64.zip'), asset('SeedHost-1.0.1-win32-x64.zip')]), '1.0.1', 'win32', 'x64');
  assert.equal(selected?.asset?.name, 'SeedHost-1.0.2-renamed-win32-x64.zip');
  assert.equal(selectUpdate(release([asset('SeedHost-1.0.1-win32-x64.zip')]), '1.0.1', 'win32', 'x64'), null, 'an older-version zip is never offered as 1.0.2');
  const two = selectUpdate(release([asset('SeedHost-1.0.2-a-win32-x64.zip'), asset('SeedHost-1.0.2-b-win32-x64.zip')]), '1.0.1', 'win32', 'x64');
  assert.equal(two?.asset?.name, 'SeedHost-1.0.2-a-win32-x64.zip');
});

test('IPC account/friend ids require canonical UUIDs', async () => {
  const ipc = await import('../dist/src/core/ipc-policy.js');
  const renderer = 'file:///C:/seedhost/index.html';
  const trusted = { senderId: 7, expectedSenderId: 7, isMainFrame: true };
  const id = '3f66d8cb-99ce-4b40-9ca8-1e6f1a80a45a';
  for (const method of ['accountAccept', 'accountDecline', 'accountFriendAccept', 'accountFriendDecline']) {
    assert.deepEqual(ipc.validateCall(method, { id }, renderer, renderer, trusted), { id });
    for (const bad of ['-'.repeat(36), 'a'.repeat(32), '3f66d8cb99ce4b409ca81e6f1a80a45a', '3f66d8cb-99ce-4b40-9ca8-1e6f1a80a45']) {
      assert.throws(() => ipc.validateCall(method, { id: bad }, renderer, renderer, trusted), /friend request/i, `${method} rejects ${bad}`);
    }
  }
});

test('always-on runner does not start the world when a member yields during the settle delay', async () => {
  const { AlwaysOnRunner } = await import('../dist/src/core/keep-online.js');
  const fingerprint = 'a'.repeat(64);
  let starts = 0;
  const relay = {
    identity: { fingerprint }, alwaysOn: { mode: 'server', device: fingerprint }, movedAway: false, onYield: undefined,
    reload: async () => {}, custody: async () => ({ state: 'owned' }),
  };
  const app = {
    identity: { fingerprint }, getState: async () => ({ busy: false, servers: [], server: null }),
    startGroup: async () => { starts++; }, stopServer: async () => {},
  };
  const runner = new AlwaysOnRunner(app, relay, { settleMs: 80 });
  try {
    const tick = runner.tick();
    await new Promise(r => setTimeout(r, 20));
    await relay.onYield();
    const result = await tick;
    assert.notEqual(result, 'started');
    assert.equal(starts, 0, 'a yielded runner must not call startGroup');
  } finally { runner.stop(); }
});

test('UI, accessibility and lifecycle regressions stay fixed', async () => {
  const index = await src('apps/desktop/index.html');
  const symbols = new Set([...index.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
  const used = new Set([...index.matchAll(/<use href="#([^"]+)"/g)].map(m => m[1]));
  for (const name of used) assert.ok(symbols.has(name), `sprite target ${name} exists`);
  assert.doesNotMatch(index, /href="#i-out"/);
  assert.match(index, /data-background="moss"/);

  const social = await src('apps/desktop/social.css');
  assert.match(social, /#notifications-list > li \.text-button \{[^}]*white-space: normal; overflow-wrap: anywhere;/);
  assert.doesNotMatch(social, /var\(--surface-2\)/);
  assert.match(social, /background:var\(--c-surface-2\)/);
  const polish = await src('apps/desktop/polish.css');
  assert.match(polish, /width: min\(380px, calc\(100vw - var\(--sidebar-rail-w\)/);
  assert.match(polish, /#notifications-list > li \.text-button \{[^}]*white-space: normal;/);
  const components = await src('apps/desktop/components.css');
  assert.match(components, /:focus-visible \{ outline: 2px solid var\(--accent-text\)/);
  for (const file of ['apps/desktop/shell.css', 'apps/desktop/storage.css', 'apps/desktop/profiles.css']) {
    assert.doesNotMatch(await src(file), /:focus-visible \{ outline: 2px solid var\(--a1\)/);
  }
  const worlds = await src('apps/desktop/worlds.css');
  assert.match(worlds, /@media \(max-width: 560px\)/);
  assert.match(await src('apps/desktop/theme-init.js'), /saved\.background/);

  const renderer = await src('apps/desktop/renderer.js');
  // A fresh guide clears Hardcore/difficulty: they come only from the saved draft (defaults when it has none).
  assert.match(renderer, /\$\('setup-hardcore'\)\.checked = hardcore; \$\('setup-difficulty'\)\.value = hardcore \? 'hard' : choices\.difficulty \?\? 'easy'/);
  assert.match(renderer, /setupModpackRequest\+\+; setupModpackHits = \[\]/);
  const dashboard = await src('apps/desktop/dashboard.js');
  assert.doesNotMatch(dashboard, /pendingDelete === entry\.id, entry\.icon/);
  assert.match(dashboard, /hadDeleteFocus/);
  const nav = await src('apps/desktop/nav.js');
  assert.match(nav, /header-address-bubble/);
  assert.match(nav, /indicator\.style\.top = \(box\.bottom - base\.top - 2\)/);
  const main = await src('apps/desktop/main.ts');
  assert.match(main, /dialog\.showErrorBox\('Seed Hosting could not start'/);
  assert.match(main, /render-process-gone/);
  assert.match(main, /if\(movingData\)throw new Error/);
  assert.match(main, /return await moveDataLocation\(\)/);
  const mrpack = await src('src/core/mrpack.ts');
  assert.match(mrpack, /redirect: 'manual'/);
  assert.doesNotMatch(mrpack, /redirect: 'follow'/);
  const readme = await src('README.md');
  assert.match(readme, /opt-in \*\*Start at login\*\* switch only adds its own OS login item/);
});
