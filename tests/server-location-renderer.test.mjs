import test from 'node:test';
import assert from 'node:assert/strict';
import { renderer, appState, server, settled } from '../tools/ui-renderer-fixture.mjs';

const PIN = 'c'.repeat(64);
const TOKEN_REMEMBERED = '11111111-2222-4333-8444-555555555555';
const TOKEN_PICKED = '22222222-3333-4444-8555-666666666666';
const signedIn = { configured: true, signedIn: true, online: true, username: 'alex', detail: 'Fixture directory' };

test('Files tab shows current server and backup folders, opens Change location dialog, displays move progress, and reports result', async t => {
  const s = {
    ...server(),
    serverDir: 'C:\\Users\\Alex\\AppData\\Roaming\\SeedHost\\managed\\servers\\aaaa',
    storeDir: 'C:\\Users\\Alex\\AppData\\Roaming\\SeedHost\\managed\\store',
    location: {
      folder: 'C:\\Users\\Alex\\AppData\\Roaming\\SeedHost\\managed\\servers\\aaaa',
      storeFolder: 'C:\\Users\\Alex\\AppData\\Roaming\\SeedHost\\managed\\store',
      chosenFolder: null,
      isDefault: true,
    },
  };
  const page = await renderer(t, appState(s));
  await page.evaluate(({ TOKEN_PICKED }) => {
    const old = window.seedhost.call;
    window.seedhost.call = async (method, payload) => {
      if (method === 'serverMoveInfo') {
        window.fixture.calls.push({ method, payload });
        return {
          serverId: payload.id,
          serverName: 'Existing world',
          serverDir: window.fixture.state.server.serverDir,
          storeDir: window.fixture.state.server.storeDir,
          chosenFolder: null,
          isDefault: true,
          defaultFolder: 'C:\\Users\\Alex\\AppData\\Roaming\\SeedHost\\managed\\servers',
          defaultFreeBytes: 40 * 1024 ** 3,
          last: null,
          worldBytes: 600 * 1024 ** 2,
          reserveBytes: 1024 ** 3,
          blocker: null,
        };
      }
      if (method === 'pickServerLocation') {
        window.fixture.calls.push({ method, payload });
        return {
          folder: 'D:\\Games',
          serverFolder: 'D:\\Games\\Seed Hosting servers',
          freeBytes: 120 * 1024 ** 3,
          problem: null,
          token: TOKEN_PICKED,
        };
      }
      if (method === 'moveServerFiles') {
        window.fixture.calls.push({ method, payload });
        window.fixture.state.busy = 'moveServerFiles';
        window.fixture.state.serverMove = {
          serverId: payload.id,
          phase: 'copying',
          doneBytes: 300 * 1024 ** 2,
          totalBytes: 600 * 1024 ** 2,
          doneFiles: 12,
          totalFiles: 24,
        };
        document.dispatchEvent(new Event('visibilitychange'));
        await new Promise(resolve => { window.finishMove = resolve; });
        const nextDir = 'D:\\Games\\Seed Hosting servers\\bbbb';
        const nextStore = 'D:\\Games\\Seed Hosting servers\\backups\\1234567890abcdef';
        window.fixture.state.busy = null;
        window.fixture.state.serverMove = null;
        window.fixture.state.server.serverDir = nextDir;
        window.fixture.state.server.storeDir = nextStore;
        window.fixture.state.server.location = { folder: nextDir, storeFolder: nextStore, chosenFolder: 'D:\\Games', isDefault: false };
        return { serverId: payload.id, serverDir: nextDir, storeDir: nextStore, chosenFolder: 'D:\\Games', files: 24, snapshots: 2, bytes: 600 * 1024 ** 2, oldFolderRemoved: true, oldStoreRemoved: true, leftover: null };
      }
      return old(method, payload);
    };
  }, { TOKEN_PICKED });

  await page.locator('.server-row-name').click();
  await page.locator('#world-settings-tab').click(); await page.locator('#server-files-tab').click();
  assert.match(await page.locator('#file-current-path').textContent(), /managed\\servers\\aaaa/);
  assert.match(await page.locator('#file-store-path').textContent(), /managed\\store/);
  assert.equal(await page.locator('#file-location-badge').textContent(), 'Default folder');
  assert.equal(await page.locator('#file-change-location').isEnabled(), true);

  // Open Change location dialog, pick D:\Games, and confirm.
  await page.locator('#file-change-location').click();
  await page.locator('#server-location-dialog[open]').waitFor({ state: 'visible' });
  assert.match(await page.locator('#location-dialog-size').textContent(), /600\.0 MB/);
  await page.locator('#location-browse').click();
  await page.waitForFunction(() => document.querySelector('#location-choice-path').textContent.includes('D:\\Games'));
  assert.match(await page.locator('#location-choice-free').textContent(), /120\.0 GB free/);
  assert.equal(await page.locator('#location-confirm').isEnabled(), true);
  await page.locator('#location-confirm').click();

  // Live progress bar stays visible and updates across state reads while move is running.
  await page.waitForFunction(() => !document.querySelector('#file-move-progress').hidden && document.querySelector('#file-move-phase').textContent.includes('Copying'));
  assert.match(await page.locator('#file-move-phase').textContent(), /Copying and verifying/i);
  assert.equal(await page.locator('#file-move-percent').textContent(), '50%');
  assert.equal(await page.locator('#file-change-location').isDisabled(), true);

  await page.evaluate(() => window.finishMove());
  await settled(page);
  await page.waitForFunction(() => document.querySelector('#file-move-progress').hidden);
  assert.match(await page.locator('#file-current-path').textContent(), /D:\\Games\\Seed Hosting servers\\bbbb/);
  assert.match(await page.locator('#file-store-path').textContent(), /D:\\Games\\Seed Hosting servers\\backups/);
  assert.equal(await page.locator('#file-location-badge').textContent(), 'Custom folder');
  assert.match(await page.locator('#file-move-feedback').textContent(), /Moved.*24 files.*2 backup/i);
  assert.equal(await page.locator('#file-move-default').isVisible(), true);

  const moveCall = (await page.evaluate(() => window.fixture.calls)).find(c => c.method === 'moveServerFiles');
  assert.deepEqual(moveCall.payload, { id: s.id, locationToken: TOKEN_PICKED });
});

test('Files tab disables moving while running with a plain reason, and allows moving a parked group copy', async t => {
  const running = {
    ...server(),
    state: 'running',
    processAlive: true,
    ownership: { state: 'hosting', owner: 'a'.repeat(64) },
  };
  const page = await renderer(t, appState(running));
  await page.locator('.server-row-name').click();
  await page.locator('#world-settings-tab').click(); await page.locator('#server-files-tab').click();
  assert.equal(await page.locator('#file-change-location').isDisabled(), true);
  assert.match(await page.locator('#file-move-hint').textContent(), /Stop the server/i);

  // Switch state to a stopped group world parked at its always-on PC: move is allowed!
  await page.evaluate(PIN => {
    window.fixture.state.server.state = 'offline';
    window.fixture.state.server.processAlive = false;
    window.fixture.state.server.group = { fingerprint: PIN, parkOnStop: true };
    window.fixture.state.server.ownership = { state: 'transferred', owner: PIN };
    document.dispatchEvent(new Event('visibilitychange'));
  }, PIN);
  await page.waitForFunction(() => !document.querySelector('#file-change-location').disabled);
  assert.match(await page.locator('#file-move-hint').textContent(), /this PC’s copy/i);
});

test('Move back to default asks first in the app’s own dialog, with Seed Hosting’s folder already chosen, before anything moves', async t => {
  const custom = 'D:\\Games\\Seed Hosting servers\\bbbb';
  const store = 'D:\\Games\\Seed Hosting servers\\backups\\1234567890abcdef';
  const s = { ...server(), serverDir: custom, storeDir: store, location: { folder: custom, storeFolder: store, chosenFolder: 'D:\\Games', isDefault: false } };
  const page = await renderer(t, appState(s));
  await page.evaluate(() => {
    const old = window.seedhost.call;
    window.seedhost.call = async (method, payload) => {
      if (method === 'serverMoveInfo') {
        window.fixture.calls.push({ method, payload });
        return { serverId: payload.id, serverName: 'Existing world', serverDir: window.fixture.state.server.serverDir, storeDir: window.fixture.state.server.storeDir,
          chosenFolder: 'D:\\Games', isDefault: false, defaultFolder: 'C:\\Users\\Alex\\AppData\\Roaming\\SeedHost\\managed\\servers', defaultFreeBytes: 40 * 1024 ** 3,
          last: null, worldBytes: 10 * 1024 ** 2, reserveBytes: 1024 ** 3, blocker: null };
      }
      if (method === 'moveServerFiles') { window.fixture.calls.push({ method, payload }); return { serverId: payload.id, serverDir: 'x', storeDir: 'y', chosenFolder: null, files: 3, snapshots: 1, bytes: 1, oldFolderRemoved: true, oldStoreRemoved: true, leftover: null }; }
      return old(method, payload);
    };
  });
  await page.locator('.server-row-name').click();
  await page.locator('#world-settings-tab').click(); await page.locator('#server-files-tab').click();
  await page.locator('#file-move-default').click();
  await page.locator('#server-location-dialog[open]').waitFor({ state: 'visible' });
  assert.match(await page.locator('#location-choice-path').textContent(), /managed\\servers/);
  assert.equal(await page.locator('#location-choice-badge').textContent(), 'Default folder');
  const words = await page.locator('#server-location-dialog').textContent();
  for (const jargon of [/AOT/, /atomic/i, /per-server/i]) assert.doesNotMatch(words, jargon, String(jargon));
  assert.equal((await page.evaluate(() => window.fixture.calls)).some(c => c.method === 'moveServerFiles'), false, 'nothing moves before the user confirms');
  await page.locator('#location-cancel').click();
  await page.waitForFunction(() => !document.querySelector('#server-location-dialog').open);
  assert.equal((await page.evaluate(() => window.fixture.calls)).some(c => c.method === 'moveServerFiles'), false, 'Cancel moves nothing');
  await page.locator('#file-move-default').click();
  await page.locator('#server-location-dialog[open]').waitFor({ state: 'visible' });
  await page.locator('#location-confirm').click();
  await page.waitForFunction(() => window.fixture.calls.some(c => c.method === 'moveServerFiles'));
  const moveCall = (await page.evaluate(() => window.fixture.calls)).find(c => c.method === 'moveServerFiles');
  assert.deepEqual(moveCall.payload, { id: s.id, locationToken: null });
});

test('Files tab and location dialog words are plain English for players', async t => {
  const page = await renderer(t, appState(server()));
  await page.locator('.server-row-name').click();
  await page.locator('#world-settings-tab').click(); await page.locator('#server-files-tab').click();
  const text = await page.locator('#server-files-panel').textContent();
  for (const jargon of [/AOT/, /atomic/i, /per-server/i, /managed/i]) assert.doesNotMatch(text, jargon, String(jargon));
});

test('Friends Start server on a pending shared world shows location dialog with remembered folder, Use default, and free-space blocking', async t => {
  const page = await renderer(t, { ...appState(server()), account: { status: signedIn } });
  await page.evaluate(({ PIN, TOKEN_REMEMBERED, TOKEN_PICKED }) => {
    const old = window.seedhost.call;
    window.seedhost.call = async (method, payload) => {
      if (method === 'listHostingGroups') {
        return [{ fingerprint: PIN, name: 'Weekend SMP', serverId: null, serverName: null, pending: true, localAuthority: false }];
      }
      if (method === 'sharedInstallLocation') {
        window.fixture.calls.push({ method, payload });
        return {
          defaultFolder: 'C:\\Users\\Alex\\AppData\\Roaming\\SeedHost\\managed\\servers',
          defaultFreeBytes: 50 * 1024 ** 3,
          last: {
            folder: 'E:\\SmallDrive',
            serverFolder: 'E:\\SmallDrive\\Seed Hosting servers',
            freeBytes: 500 * 1024 ** 2,
            problem: null,
            token: TOKEN_REMEMBERED,
          },
          worldBytes: 1.5 * 1024 ** 3,
          requiredBytes: 3 * 1024 ** 3,
          reserveBytes: 1024 ** 3,
          groupName: 'Weekend SMP',
        };
      }
      if (method === 'pickServerLocation') {
        window.fixture.calls.push({ method, payload });
        return {
          folder: 'D:\\BigDrive',
          serverFolder: 'D:\\BigDrive\\Seed Hosting servers',
          freeBytes: 200 * 1024 ** 3,
          problem: null,
          token: TOKEN_PICKED,
        };
      }
      if (method === 'startGroup') {
        window.fixture.calls.push({ method, payload });
        window.fixture.state.servers.push({ id: 'd'.repeat(32), name: 'Weekend SMP', active: true, state: 'running', group: { fingerprint: PIN, parkOnStop: true } });
        window.fixture.state.pendingGroups = [];
        return undefined;
      }
      return old(method, payload);
    };
    window.dispatchEvent(new Event('seedhost-account-changed'));
  }, { PIN, TOKEN_REMEMBERED, TOKEN_PICKED });

  await page.locator('#friends-tab').click();
  await page.locator(`[data-hosting-group="${PIN}"] .button`).waitFor({ state: 'visible' });
  await page.locator(`[data-hosting-group="${PIN}"] .button`).click();

  // Dialog opens pre-filled with the remembered folder, which has insufficient space -> blocked with clear notice!
  await page.locator('#server-location-dialog[open]').waitFor({ state: 'visible' });
  assert.match(await page.locator('#location-dialog-title').textContent(), /Weekend SMP/);
  assert.match(await page.locator('#location-dialog-size').textContent(), /1\.5 GB/);
  assert.match(await page.locator('#location-choice-path').textContent(), /E:\\SmallDrive/);
  assert.equal(await page.locator('#location-dialog-problem').isVisible(), true);
  assert.match(await page.locator('#location-dialog-problem').textContent(), /Not enough free space/i);
  assert.equal(await page.locator('#location-confirm').isDisabled(), true);

  // One click on "Use default" switches to default drive (50 GB free) and unblocks Download & start!
  await page.locator('#location-use-default').click();
  assert.match(await page.locator('#location-choice-path').textContent(), /managed\\servers/);
  assert.equal(await page.locator('#location-dialog-problem').isVisible(), false);
  assert.equal(await page.locator('#location-confirm').isEnabled(), true);

  // Choosing another folder with plenty of space selects it and sends its token to startGroup.
  await page.locator('#location-browse').click();
  await page.waitForFunction(() => document.querySelector('#location-choice-path').textContent.includes('D:\\BigDrive'));
  await page.locator('#location-confirm').click();
  await page.waitForFunction(() => !document.querySelector('#server-location-dialog').open);
  await page.waitForFunction(() => document.querySelector('#hosting-group-feedback').textContent.includes('Group Start completed'));

  const startCall = (await page.evaluate(() => window.fixture.calls)).find(c => c.method === 'startGroup');
  assert.deepEqual(startCall.payload, { fingerprint: PIN, locationToken: TOKEN_PICKED });
});

test('a shared world on Seed Hosting’s own folder is never blocked by the prompt: a tight drive only warns, and the download checks again', async t => {
  const page = await renderer(t, { ...appState(server()), account: { status: signedIn } });
  await page.evaluate(({ PIN }) => {
    const old = window.seedhost.call;
    window.seedhost.call = async (method, payload) => {
      if (method === 'listHostingGroups') return [{ fingerprint: PIN, name: 'Weekend SMP', serverId: null, serverName: null, pending: true, localAuthority: false }];
      if (method === 'sharedInstallLocation') {
        return { defaultFolder: 'C:\\Users\\Alex\\AppData\\Roaming\\SeedHost\\managed\\servers', defaultFreeBytes: 2 * 1024 ** 3, last: null,
          worldBytes: 1.5 * 1024 ** 3, requiredBytes: 3 * 1024 ** 3, reserveBytes: 1024 ** 3, groupName: 'Weekend SMP' };
      }
      if (method === 'startGroup') {
        window.fixture.calls.push({ method, payload });
        window.fixture.state.pendingGroups = [];
        return undefined;
      }
      return old(method, payload);
    };
    window.dispatchEvent(new Event('seedhost-account-changed'));
  }, { PIN });
  await page.locator('#friends-tab').click();
  await page.locator(`[data-hosting-group="${PIN}"] .button`).waitFor({ state: 'visible' });
  await page.locator(`[data-hosting-group="${PIN}"] .button`).click();
  await page.locator('#server-location-dialog[open]').waitFor({ state: 'visible' });
  assert.match(await page.locator('#location-choice-path').textContent(), /managed\\servers/);
  assert.equal(await page.locator('#location-dialog-problem').isVisible(), true);
  assert.match(await page.locator('#location-dialog-problem').textContent(), /may not have enough free space/i);
  assert.equal(await page.locator('#location-confirm').isEnabled(), true, 'accepting the default is never blocked');
  await page.locator('#location-confirm').click();
  await page.waitForFunction(() => !document.querySelector('#server-location-dialog').open);
  await page.waitForFunction(() => window.fixture.calls.some(c => c.method === 'startGroup'));
  const startCall = (await page.evaluate(() => window.fixture.calls)).find(c => c.method === 'startGroup');
  assert.deepEqual(startCall.payload, { fingerprint: PIN, locationToken: null });
});

test('while a move is in progress, an older “Opened this server’s folder” line under the bar is cleared', async t => {
  const page = await renderer(t, appState(server()));
  await page.evaluate(() => {
    const old = window.seedhost.call;
    window.seedhost.call = async (method, payload) => method === 'openServerFolder' ? undefined : old(method, payload);
  });
  await page.locator('.server-row-name').click();
  await page.locator('#world-settings-tab').click(); await page.locator('#server-files-tab').click();
  await page.locator('#file-open-folder').click();
  await page.waitForFunction(() => /Opened this server/.test(document.querySelector('#file-feedback').textContent));
  await page.evaluate(() => {
    const s = window.fixture.state.server;
    window.fixture.state.busy = 'moveServerFiles';
    window.fixture.state.serverMove = { serverId: s.id, phase: 'copying', doneBytes: 1, totalBytes: 2, doneFiles: 1, totalFiles: 2 };
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.locator('#file-move-progress:not([hidden])').waitFor();
  assert.equal(await page.locator('#file-feedback').textContent(), '');
});
