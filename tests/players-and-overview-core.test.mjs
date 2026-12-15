import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, utimes } from 'node:fs/promises';
import path from 'node:path';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { createIdentity } from '../dist/src/core/peer-transport.js';
import { readServerPlayerLists, editOfflinePlayerList, editOfflineOperatorList } from '../dist/src/core/player-admin.js';
import { RelayNode } from '../dist/src/core/relay.js';
import { PlayerHeadCache } from '../dist/src/core/player-heads.js';
import { validateCall } from '../dist/src/core/ipc-policy.js';

const scratch = process.env.TMPDIR;
const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

function chunkedBody(parts) {
  const state = { pulls: 0, cancelled: false };
  let index = 0;
  return {
    state,
    body: {
      getReader: () => ({
        read: async () => {
          state.pulls++;
          if (index >= parts.length) return { done: true };
          return { done: false, value: parts[index++] };
        },
        cancel: async () => { state.cancelled = true; },
      }),
    },
  };
}

async function makeAppWithServer(t, { onlineMode = true } = {}) {
  if (!scratch) throw new Error('Disposable scratch TMPDIR required');
  const dir = await mkdtemp(path.join(scratch, 'seed-ovp-core-'));
  const src = path.join(dir, 'src-server');
  await mkdir(path.join(src, 'world', 'region'), { recursive: true });
  await writeFile(path.join(src, 'server.jar'), 'fake-jar');
  await writeFile(path.join(src, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(src, 'server.properties'), `server-port=0\nonline-mode=${onlineMode}\nwhite-list=false\n`);
  await writeFile(path.join(src, 'world', 'level.dat'), Buffer.alloc(4096, 1));
  await writeFile(path.join(src, 'world', 'region', 'r.0.0.mca'), Buffer.alloc(16384, 2));
  await writeFile(path.join(src, 'usercache.json'), JSON.stringify([
    { name: 'Alex', uuid: '00000000-0000-0000-0000-000000000001', expiresOn: '2026-12-30 10:00:00 +0000' },
    { name: 'Steve', uuid: '00000000-0000-0000-0000-000000000002', expiresOn: '2026-12-28 10:00:00 +0000' },
    { name: 'Griefer99', uuid: '00000000-0000-0000-0000-000000000099', expiresOn: '2026-12-20 10:00:00 +0000' },
  ]));
  await writeFile(path.join(src, 'ops.json'), JSON.stringify([
    { uuid: '00000000-0000-0000-0000-000000000001', name: 'Alex', level: 4, bypassesPlayerLimit: false },
  ]));
  await writeFile(path.join(src, 'banned-players.json'), JSON.stringify([
    { uuid: '00000000-0000-0000-0000-000000000099', name: 'Griefer99', created: '2026-12-01 00:00:00 +0000', source: 'Server', expires: 'forever', reason: 'TNT at spawn' },
  ]));
  await writeFile(path.join(src, 'whitelist.json'), '[]');

  const app = new SeedHostApplication(path.join(dir, 'profile'), await createIdentity(), {
    chooseServerPort: async () => 0,
  });
  await app.open();
  t.after(async () => { await app.close().catch(() => {}); });
  await app.importExisting(src, true);
  const state = await app.getState();
  return { app, dir, server: state.server };
}

test('readServerPlayerLists reads usercache.json into known players alongside ops, banned, and whitelist', async t => {
  const { server } = await makeAppWithServer(t);
  const lists = await readServerPlayerLists(server.serverDir);
  assert.ok(Array.isArray(lists.known), 'lists.known must be an array');
  assert.deepEqual(lists.known.map(p => p.name), ['Alex', 'Steve', 'Griefer99']);
  assert.equal(lists.known[0].uuid, '00000000-0000-0000-0000-000000000001');
});

test('getServerDashboard reports overview metadata (world size, last backup timestamp, loader/version)', async t => {
  const { app, server } = await makeAppWithServer(t);
  const dash = await app.getServerDashboard(server.id);
  assert.ok(dash.overview, 'dashboard.overview must exist');
  assert.ok(typeof dash.overview.worldBytes === 'number' && dash.overview.worldBytes >= 20480, `expected worldBytes >= 20480, got ${dash.overview.worldBytes}`);
  assert.ok(typeof dash.overview.lastBackupAt === 'number' && dash.overview.lastBackupAt > 0, `expected lastBackupAt timestamp, got ${dash.overview.lastBackupAt}`);
});

test('offline player management edits ops.json, banned-players.json (with reason), and whitelist.json safely while stopped; kick fails cleanly', async t => {
  const { app, server } = await makeAppWithServer(t);
  // Ban Steve while stopped with a reason
  await app.managePlayer(server.id, 'ban', 'Steve', 'Griefing');
  let lists = await readServerPlayerLists(server.serverDir);
  const steveBan = lists.banned.find(b => b.name === 'Steve');
  assert.ok(steveBan, 'Steve added to banned-players.json while stopped');
  assert.equal(steveBan.reason, 'Griefing');
  assert.equal(steveBan.uuid, '00000000-0000-0000-0000-000000000002', 'reuses UUID from usercache.json');

  // Unban Griefer99 while stopped
  await app.managePlayer(server.id, 'pardon', 'Griefer99');
  lists = await readServerPlayerLists(server.serverDir);
  assert.equal(lists.banned.some(b => b.name === 'Griefer99'), false, 'Griefer99 removed from banned-players.json');

  // Whitelist add/remove while stopped
  await app.managePlayer(server.id, 'whitelist-add', 'Steve');
  lists = await readServerPlayerLists(server.serverDir);
  assert.equal(lists.whitelist.some(w => w.name === 'Steve'), true);
  await app.managePlayer(server.id, 'whitelist-remove', 'Steve');
  lists = await readServerPlayerLists(server.serverDir);
  assert.equal(lists.whitelist.some(w => w.name === 'Steve'), false);

  // OP / De-op while stopped
  await app.manageOperator(server.id, 'op', 'Steve');
  lists = await readServerPlayerLists(server.serverDir);
  assert.equal(lists.ops.some(o => o.name === 'Steve'), true);
  await app.manageOperator(server.id, 'deop', 'Alex');
  lists = await readServerPlayerLists(server.serverDir);
  assert.equal(lists.ops.some(o => o.name === 'Alex'), false);

  // Kick while stopped must refuse plainly
  await assert.rejects(() => app.managePlayer(server.id, 'kick', 'Alex'), /running/i);
});

test('IPC policy validates optional reason on managePlayer and getPlayerHead payload', () => {
  const ctx = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
  const call = (m, p) => validateCall(m, p, 'file:///app/index.html', 'file:///app/index.html', ctx);
  const ban = call('managePlayer', { id: 'a'.repeat(32), action: 'ban', name: 'Steve', reason: 'Spamming TNT' });
  assert.equal(ban.reason, 'Spamming TNT');
  const kick = call('managePlayer', { id: 'a'.repeat(32), action: 'kick', name: 'Steve' });
  assert.equal(kick.name, 'Steve');
  const head = call('getPlayerHead', { id: 'a'.repeat(32), name: 'Alex', uuid: '00000000-0000-0000-0000-000000000001' });
  assert.equal(head.name, 'Alex');
  assert.throws(() => call('getPlayerHead', { id: 'a'.repeat(32), name: '../bad' }));
});

test('PlayerHeadCache caches PNG on disk, falls back offline, and skips fetch for offline-mode servers', async () => {
  const cacheDir = await mkdtemp(path.join(scratch, 'seed-heads-'));
  let fetches = 0;
  const cache = new PlayerHeadCache(cacheDir, {
    fetchImpl: async () => {
      fetches++;
      return { ok: true, body: chunkedBody([new Uint8Array(PNG_1X1)]).body };
    },
  });
  // Offline-mode server never fetches
  const off = await cache.getHead({ name: 'Alex', uuid: '00000000-0000-0000-0000-000000000001', onlineMode: false });
  assert.equal(off.dataUrl, null);
  assert.equal(fetches, 0);

  // Online-mode server fetches once and caches on disk
  const first = await cache.getHead({ name: 'Alex', uuid: '00000000-0000-0000-0000-000000000001', onlineMode: true });
  assert.ok(first.dataUrl?.startsWith('data:image/png;base64,'));
  assert.equal(fetches, 1);

  const second = await cache.getHead({ name: 'Alex', uuid: '00000000-0000-0000-0000-000000000001', onlineMode: true });
  assert.equal(second.dataUrl, first.dataUrl);
  assert.equal(fetches, 1, 'second call must hit disk cache');

  // Offline / network failure returns clean null fallback
  const failCache = new PlayerHeadCache(await mkdtemp(path.join(scratch, 'seed-heads-fail-')), {
    fetchImpl: async () => { throw new Error('offline'); },
  });
  const fallback = await failCache.getHead({ name: 'Alex', onlineMode: true });
  assert.equal(fallback.dataUrl, null);
});

test('PlayerHeadCache accepts a valid PNG split across stream chunks', async () => {
  const cacheDir = await mkdtemp(path.join(scratch, 'seed-heads-chunks-'));
  const parts = [PNG_1X1.subarray(0, 8), PNG_1X1.subarray(8, 25), PNG_1X1.subarray(25)].map(p => new Uint8Array(p));
  const stream = chunkedBody(parts);
  const cache = new PlayerHeadCache(cacheDir, {
    fetchImpl: async () => ({ ok: true, body: stream.body }),
  });
  const result = await cache.getHead({ name: 'Alex', onlineMode: true });
  assert.equal(result.source, 'remote');
  assert.equal(result.dataUrl, `data:image/png;base64,${PNG_1X1.toString('base64')}`);
  assert.equal(stream.state.cancelled, true);
});

test('PlayerHeadCache stops reading an oversized remote body once it passes 64 KB', async () => {
  const cacheDir = await mkdtemp(path.join(scratch, 'seed-heads-oversize-'));
  const chunk = new Uint8Array(8 * 1024);
  chunk.set(PNG_1X1);
  const stream = chunkedBody([]);
  stream.body = {
    getReader: () => ({
      read: async () => { stream.state.pulls++; return { done: false, value: chunk }; },
      cancel: async () => { stream.state.cancelled = true; },
    }),
  };
  let aborted = false;
  const cache = new PlayerHeadCache(cacheDir, {
    fetchImpl: async (_url, init) => {
      init?.signal?.addEventListener('abort', () => { aborted = true; });
      return { ok: true, body: stream.body };
    },
  });
  const result = await cache.getHead({ name: 'Alex', onlineMode: true });
  assert.deepEqual(result, { dataUrl: null, source: 'fallback' });
  assert.equal(stream.state.pulls, 9, 'must stop pulling as soon as the 64 KB limit is crossed');
  assert.equal(stream.state.cancelled, true);
  assert.equal(aborted, true);
});

test('PlayerHeadCache rejects an oversized body and keeps returning a stale cached PNG', async () => {
  const cacheDir = await mkdtemp(path.join(scratch, 'seed-heads-oversize-stale-'));
  const valid = chunkedBody([new Uint8Array(PNG_1X1)]);
  const oversizedChunk = new Uint8Array(64 * 1024 + 1);
  oversizedChunk.set(PNG_1X1);
  const oversized = chunkedBody([oversizedChunk]);
  let calls = 0;
  const cache = new PlayerHeadCache(cacheDir, {
    ttlMs: 0,
    fetchImpl: async () => {
      calls++;
      return { ok: true, body: calls === 1 ? valid.body : oversized.body };
    },
  });
  const first = await cache.getHead({ name: 'Alex', onlineMode: true });
  assert.equal(first.source, 'remote');
  const second = await cache.getHead({ name: 'Alex', onlineMode: true });
  assert.equal(second.source, 'cache');
  assert.equal(second.dataUrl, first.dataUrl);
  assert.equal(oversized.state.pulls, 1, 'one oversized chunk is enough to stop reading');
  assert.equal(oversized.state.cancelled, true);
});

test('PlayerHeadCache treats a cached head as stale with a zero TTL even when its mtime is ahead of the clock', async () => {
  const cacheDir = await mkdtemp(path.join(scratch, 'seed-heads-zero-ttl-'));
  let calls = 0;
  const cache = new PlayerHeadCache(cacheDir, {
    ttlMs: 0,
    fetchImpl: async () => {
      calls++;
      return { ok: true, body: chunkedBody([new Uint8Array(PNG_1X1)]).body };
    },
  });
  await cache.getHead({ name: 'Alex', onlineMode: true });
  assert.equal(calls, 1);
  const [cachedFile] = await readdir(cacheDir);
  const future = new Date(Date.now() + 60_000);
  await utimes(path.join(cacheDir, cachedFile), future, future);
  await cache.getHead({ name: 'Alex', onlineMode: true });
  assert.equal(calls, 2, 'zero TTL must never serve a cached head as fresh');
});

test('real scratch server process: log-driven join/leave updates live online players and accepts OP/Kick/Ban with reason', async t => {
  const { app, dir, server } = await makeAppWithServer(t, { onlineMode: false });
  const script = path.join(dir, 'fake-mc.mjs');
  const receivedPath = path.join(dir, 'commands.txt');
  await writeFile(script, `
    import { createInterface } from 'node:readline';
    import { appendFileSync } from 'node:fs';
    console.log('[12:00:00] [Server thread/INFO]: Done (0.2s)! For help, type "help"');
    setTimeout(() => {
      console.log('[12:00:01] [User Authenticator #1/INFO]: UUID of player Notch is 069a79f4-44e9-4726-a5be-fca90e38aaf5');
      console.log('[12:00:01] [Server thread/INFO]: Notch[/127.0.0.1:50000] logged in with entity id 1');
      console.log('[12:00:01] [Server thread/INFO]: Notch joined the game');
    }, 150);
    const rl = createInterface({ input: process.stdin });
    rl.on('line', line => {
      appendFileSync(${JSON.stringify(receivedPath)}, line + '\\n');
      if (line.trim() === 'stop') { console.log('[12:00:05] [Server thread/INFO]: Stopping server'); process.exit(0); }
      if (line.startsWith('kick Notch')) console.log('[12:00:02] [Server thread/INFO]: Notch left the game');
    });
  `);
  await app.saveProfile({ executable: process.execPath, args: [script], startTimeoutSeconds: 15, stopTimeoutSeconds: 15 });
  const events = [];
  app.onEvent(ev => { if (ev.type === 'players') events.push(ev); });

  await app.startServer(true);
  // Wait for Notch to join
  for (let i = 0; i < 40; i++) {
    const dash = await app.getServerDashboard(server.id);
    if (dash.players.sample.some(p => p.name === 'Notch')) break;
    await new Promise(r => setTimeout(r, 80));
  }
  let dash = await app.getServerDashboard(server.id);
  const notch = dash.players.sample.find(p => p.name === 'Notch');
  assert.ok(notch, 'Notch must appear in live online players from join log');
  assert.equal(notch.id, '069a79f4-44e9-4726-a5be-fca90e38aaf5');
  assert.ok(events.some(e => e.online.some(p => p.name === 'Notch')), 'live players event emitted on join');

  await app.manageOperator(server.id, 'op', 'Notch');
  await app.managePlayer(server.id, 'ban', 'Notch', 'Test ban reason');
  await app.managePlayer(server.id, 'kick', 'Notch');

  for (let i = 0; i < 30; i++) {
    dash = await app.getServerDashboard(server.id);
    if (!dash.players.sample.some(p => p.name === 'Notch')) break;
    await new Promise(r => setTimeout(r, 80));
  }
  dash = await app.getServerDashboard(server.id);
  assert.equal(dash.players.sample.some(p => p.name === 'Notch'), false, 'Notch removed from live online players on leave');

  await app.stopServer();
  const cmds = (await readFile(receivedPath, 'utf8')).trim().split(/\r?\n/);
  assert.ok(cmds.includes('op Notch'));
  assert.ok(cmds.includes('ban Notch Test ban reason'));
  assert.ok(cmds.includes('kick Notch'));
});

test('stopped parked group world allows offline OP, De-op, Ban, Unban, and Whitelist (synced back to group) while Kick still requires running', async t => {
  const { app, dir, server } = await makeAppWithServer(t, { onlineMode: false });
  const relayId = await createIdentity();
  const relay = new RelayNode(path.join(dir, 'relay'), relayId);
  await relay.open();
  await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(async () => { await relay.close().catch(() => {}); });
  await relay.trust('Owner', app.identity.fingerprint);
  await relay.setOwner(app.identity.fingerprint);
  const invite = await relay.createInvite({ minutes: 5, recipient: app.identity.fingerprint, advertise: { host: '127.0.0.1', port: relay.endpoint.port } });
  await app.joinHostingGroup({ code: invite.code, name: 'Owner', serverId: server.id, parkOnStop: true });
  await app.parkAtRelay();

  const parked = await app.getState();
  assert.equal(parked.server.ownership.state, 'transferred', 'world is parked at the group relay');

  // Offline OP, Ban, Unban, De-op must work on a stopped parked group world and park the new revision back
  await app.manageOperator(server.id, 'op', 'Steve');
  let lists = await readServerPlayerLists(server.serverDir);
  assert.equal(lists.ops.some(o => o.name === 'Steve'), true, 'Steve added to ops.json on parked group world');

  await app.managePlayer(server.id, 'ban', 'Steve', 'Griefing');
  lists = await readServerPlayerLists(server.serverDir);
  assert.equal(lists.banned.some(b => b.name === 'Steve' && b.reason === 'Griefing'), true, 'Steve banned on parked group world');

  await app.managePlayer(server.id, 'pardon', 'Steve');
  lists = await readServerPlayerLists(server.serverDir);
  assert.equal(lists.banned.some(b => b.name === 'Steve'), false, 'Steve unbanned on parked group world');

  await app.manageOperator(server.id, 'deop', 'Steve');
  lists = await readServerPlayerLists(server.serverDir);
  assert.equal(lists.ops.some(o => o.name === 'Steve'), false, 'Steve de-opped on parked group world');

  // Ownership returned to relay after each edit
  const after = await app.getState();
  assert.equal(after.server.ownership.state, 'transferred', 'world stays parked with the group after offline player edits');

  // Kick while stopped must still refuse
  await assert.rejects(() => app.managePlayer(server.id, 'kick', 'Steve'), /running/i);
});

test('offline OP and Ban resolve online-mode Mojang UUID when player is not in usercache yet and fall back cleanly', async t => {
  const { server } = await makeAppWithServer(t, { onlineMode: true });
  let requestedUrl = null;
  const fakeFetch = async (url) => {
    requestedUrl = url;
    return { ok: true, json: async () => ({ id: '069a79f444e94726a5befca90e38aaf5', name: 'Notch' }) };
  };
  await editOfflineOperatorList(server.serverDir, 'op', 'Notch', { onlineMode: true, fetchImpl: fakeFetch });
  assert.match(String(requestedUrl), /api\.mojang\.com\/users\/profiles\/minecraft\/Notch$/);
  let lists = await readServerPlayerLists(server.serverDir);
  assert.equal(lists.ops.find(o => o.name === 'Notch')?.uuid, '069a79f4-44e9-4726-a5be-fca90e38aaf5');

  await editOfflinePlayerList(server.serverDir, 'ban', 'BrandNewPlayer', 'No griefing', { onlineMode: true, fetchImpl: async () => { throw new Error('offline'); } });
  lists = await readServerPlayerLists(server.serverDir);
  const banned = lists.banned.find(b => b.name === 'BrandNewPlayer');
  assert.ok(banned && /^[0-9a-f-]{36}$/.test(banned.uuid), 'falls back to offline UUID when Mojang lookup fails');
});
