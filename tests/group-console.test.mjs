import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import { SeedHostApplication } from '../dist/src/core/application.js';
import { RelayNode } from '../dist/src/core/relay.js';
import * as relayClient from '../dist/src/core/relay-client.js';
import { createIdentity, listenPeer, writeFrame, readFrame } from '../dist/src/core/peer-transport.js';
import { validateCall } from '../dist/src/core/ipc-policy.js';

const scratch = process.env.TMPDIR || (process.platform === 'win32' && path.join(process.env.LOCALAPPDATA, 'hermes/cache/scratch'));
if (!scratch) throw new Error('Hermes scratch TMPDIR required');

async function seedServerDir(dir) {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'server.jar'), 'fake-jar\n');
  await writeFile(path.join(dir, 'server.properties'), 'motd=Group Console Test\nserver-port=0\n');
  await writeFile(path.join(dir, 'eula.txt'), 'eula=true\n');
}

const fakeProfile = () => ({
  executable: process.execPath,
  args: [path.resolve('tools/fake-java-server.mjs'), '--lifetime-ms=30000'],
  startTimeoutSeconds: 15,
  stopTimeoutSeconds: 10,
});

async function groupFixture(t, { hostOptions = {}, memberOptions = {}, relayOptions = {} } = {}) {
  const root = await mkdtemp(path.join(scratch, 'seed-group-console-'));
  const relay = new RelayNode(path.join(root, 'relay'), await createIdentity(), { name: 'Friends SMP', log() {}, ...relayOptions });
  const owner = new SeedHostApplication(path.join(root, 'owner'), await createIdentity(), { resolveGroupLaunchProfile: async () => fakeProfile(), ...hostOptions });
  const member = new SeedHostApplication(path.join(root, 'member'), await createIdentity(), { resolveGroupLaunchProfile: async () => fakeProfile(), ...memberOptions });
  t.after(async () => {
    await member.close().catch(() => {});
    await owner.close().catch(() => {});
    await relay.close().catch(() => {});
    await rm(root, { recursive: true, force: true }).catch(() => {});
  });
  await relay.open();
  await relay.listen({ host: '127.0.0.1', port: 0 });
  await owner.open();
  await member.open();
  const src = path.join(root, 'Console World');
  await seedServerDir(src);
  const peer = { fingerprint: relay.identity.fingerprint, ...relay.endpoint };
  await relay.trust('Owner', owner.identity.fingerprint);
  await relay.setOwner(owner.identity.fingerprint);
  await owner.addPeer({ name: 'Friends SMP', ...peer });
  await owner.importExisting(src, true);
  await owner.saveProfile(fakeProfile());
  await owner.saveRelay({ fingerprint: peer.fingerprint, parkOnStop: true });
  await owner.parkAtRelay();
  await relay.settled();
  const invite = await owner.createInvite();
  await member.joinHostingGroup({ code: invite.code, name: 'Member', serverId: null, parkOnStop: true });
  await member.claimPendingGroup(peer.fingerprint);
  await relay.settled();
  // Return to relay so either side can startGroup cleanly.
  await member.parkAtRelay();
  await relay.settled();
  return { root, relay, owner, member, peer };
}

test('backlog + live streaming to member within ~1 s, bounded memory, and directory-relay route', async (t) => {
  const { relay, owner, member, peer } = await groupFixture(t);
  const memberServerId = (await member.getState()).server.id;

  // Before anyone hosts, groupHostConsole reports hosting=false cleanly.
  const idle = await member.groupHostConsole(memberServerId);
  assert.equal(idle.supported, true);
  assert.equal(idle.hosting, false);
  assert.deepEqual(idle.lines, []);

  // Owner starts hosting — fake-java-server prints startup lines ("Done (...)") before member ever opens Console.
  await owner.startGroup(peer.fingerprint, true);

  // Member opens Console -> receives backlog including "Done (" within ~1 s.
  const t0 = Date.now();
  let first = await member.groupHostConsole(memberServerId);
  for (let i = 0; i < 10 && !first.lines.some((l) => l.text.includes('Done (')); i++) {
    await new Promise((r) => setTimeout(r, 100));
    const next = await member.groupHostConsole(memberServerId, first.cursor);
    first = { ...next, lines: [...first.lines, ...next.lines] };
  }
  assert.equal(first.supported, true);
  assert.equal(first.hosting, true);
  assert.equal(first.holderName, 'Owner');
  assert.equal(first.holderIsThisPc, false);
  assert.ok(first.lines.some((l) => l.text.includes('Done (')), 'backlog must include startup lines');
  assert.ok(Date.now() - t0 < 2000, 'backlog should arrive quickly');

  // Host emits a new live line -> member receives incremental update within ~1 s!
  const streamStart = Date.now();
  owner.sendCommand('say live-stream-ping-42');
  let streamed = [];
  let cursor = first.cursor;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 80));
    const delta = await member.groupHostConsole(memberServerId, cursor);
    cursor = delta.cursor;
    streamed.push(...delta.lines);
    if (streamed.some((l) => l.text.includes('live-stream-ping-42'))) break;
  }
  assert.ok(streamed.some((l) => l.text.includes('live-stream-ping-42')), 'member must see new live lines');
  assert.ok(Date.now() - streamStart < 1500, 'live line should reach member within ~1 s');

  // Verify bounded backlog ring (emit 450 lines; relay retains at most 400 lines).
  for (let i = 0; i < 450; i++) owner.sendCommand(`say burst-line-${i}`);
  await new Promise((r) => setTimeout(r, 400));
  const full = await member.groupHostConsole(memberServerId, 0);
  assert.ok(full.lines.length <= 400, `backlog must be bounded <= 400, got ${full.lines.length}`);
  assert.ok(full.lines.some((l) => l.text.includes('burst-line-449')), 'newest line must be retained');

  // Verify works transparently over injected/directory-relayed connection too (same TLS + relay.injectConnection).
  const bridge = net.createServer((clientSocket) => {
    const [a, b] = [clientSocket, null];
    void b;
    relay.injectConnection(a);
  });
  await new Promise((resolve) => bridge.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => bridge.close(resolve)));
  const bridgePort = bridge.address().port;
  await new Promise((r) => setTimeout(r, 80));
  const relayed = await relayClient.relayHostConsole(member.identity, { fingerprint: peer.fingerprint, host: '127.0.0.1', port: bridgePort }, 0);
  assert.equal(relayed.hosting, true);
  assert.ok(relayed.lines.length > 0, 'directory-relayed connection must read console backlog');

  await owner.stopServer();
  await relay.settled();
});

test('authenticated member commands execute and attribute on host + members; non-members and idle state refused; host enforces membership itself', async (t) => {
  const { relay, owner, member, peer } = await groupFixture(t);
  const memberServerId = (await member.getState()).server.id;

  // Refused when nobody is hosting.
  await assert.rejects(() => member.groupConsoleCommand(memberServerId, 'say nobody'), /not hosting|nobody|running/i);

  await owner.startGroup(peer.fingerprint, true);
  // Prime shared console
  await member.groupHostConsole(memberServerId, 0);

  // Member runs a command -> executes on host Minecraft and appears attributed as "@Member: say hello group" on BOTH host and member!
  const res = await member.groupConsoleCommand(memberServerId, 'say hello group');
  assert.equal(res.sent, true);
  assert.equal(res.attributed, '@Member: say hello group');

  let memberLines = [];
  let cursor = 0;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 80));
    const page = await member.groupHostConsole(memberServerId, cursor);
    cursor = page.cursor;
    memberLines.push(...page.lines.map((l) => l.text));
    if (memberLines.some((l) => l.includes('@Member: say hello group')) && memberLines.some((l) => l.includes('hello group') && !l.startsWith('@Member:'))) break;
  }
  assert.ok(memberLines.some((l) => l.includes('@Member: say hello group')), 'attributed command must appear in member console');
  assert.ok(memberLines.some((l) => l.includes('hello group') && !l.startsWith('@Member:')), 'Minecraft command output must stream back');
  const hostLogs = (await owner.getState()).logs;
  assert.ok(hostLogs.some((l) => l.includes('@Member: say hello group')), 'attributed command must appear in host console too');

  // Non-member (outsider) is refused for both reading console and sending commands.
  const outsider = await createIdentity();
  await assert.rejects(() => relayClient.relayHostConsole(outsider, peer, 0), /untrusted|invite|refused/i);
  await assert.rejects(() => relayClient.relayHostConsoleCommand(outsider, peer, 'say intruder'), /untrusted|invite|refused/i);

  // Host-side enforcement: even if a forged host-console-command frame arrives over the host session naming an untrusted/removed fingerprint, the host PC itself refuses it!
  const fakeMemberFp = (await createIdentity()).fingerprint;
  const hostVerdict = await owner.handleRemoteConsoleCommandForTest?.(fakeMemberFp, 'Spoofed', 'say spoofed-hack');
  assert.ok(hostVerdict, 'host must expose remote command verifier');
  assert.equal(hostVerdict.ok, false, 'host app itself must refuse a non-member fingerprint');
  assert.match(hostVerdict.error || '', /member|not in|refused/i);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal((await owner.getState()).logs.some((l) => l.includes('spoofed-hack')), false, 'refused command must never run on Minecraft');

  await owner.stopServer();
  await relay.settled();
});

test('rate limit blocks command bursts and dropped host session reconnects quietly without stopping Minecraft', async (t) => {
  const { relay, owner, member, peer } = await groupFixture(t, {
    hostOptions: { groupConsoleRateLimit: { max: 3, windowMs: 2000 }, groupHostReconnectMs: 120 },
    relayOptions: { consoleCommandRateLimit: { max: 3, windowMs: 2000 } },
  });
  const memberServerId = (await member.getState()).server.id;
  await owner.startGroup(peer.fingerprint, true);
  await member.groupHostConsole(memberServerId, 0);

  // First 3 commands succeed; 4th is rate-limited.
  for (let i = 1; i <= 3; i++) {
    const r = await member.groupConsoleCommand(memberServerId, `say burst-${i}`);
    assert.equal(r.sent, true);
  }
  await assert.rejects(() => member.groupConsoleCommand(memberServerId, 'say burst-4'), /too many|wait|rate/i);

  // Drop the host session socket on the relay -> Minecraft stays running, host quietly reconnects, and live console resumes!
  relay.dropHostSessionsForTest?.();
  let reconnected = false;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const snap = await member.groupHostConsole(memberServerId, 0);
    if (snap.hosting) { reconnected = true; break; }
  }
  assert.equal(reconnected, true, 'host session must reconnect quietly after a drop');
  assert.equal((await owner.getState()).server.state, 'running', 'Minecraft must keep running across session drop');

  // New line after reconnect streams to member.
  owner.sendCommand('say after-reconnect-99');
  let sawAfter = false;
  let cursor = 0;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 80));
    const snap = await member.groupHostConsole(memberServerId, cursor);
    cursor = snap.cursor;
    if (snap.lines.some((l) => l.text.includes('after-reconnect-99'))) { sawAfter = true; break; }
  }
  assert.equal(sawAfter, true, 'live lines must resume after quiet host session reconnect');

  await owner.stopServer();
  await relay.settled();
});

test('mixed versions: older relay and older host degrade quietly without errors or broken sockets', async (t) => {
  const root = await mkdtemp(path.join(scratch, 'seed-gc-mixed-'));
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => {}));

  // 1. Older relay (returns Unsupported relay request for host-console / host-console-command).
  const oldRelayId = await createIdentity();
  const memberId = await createIdentity();
  const oldServer = await listenPeer(oldRelayId, [memberId.fingerprint], async (socket) => {
    try {
      const req = await readFrame(socket);
      if (req?.op === 'host-console' || req?.op === 'host-console-command') {
        await writeFrame(socket, { type: 'error', message: 'Unsupported relay request; both ends must run the same SeedHost alpha' });
      }
    } finally { socket.destroy(); }
  }, { host: '127.0.0.1', port: 0 });
  t.after(() => oldServer.close().catch(() => {}));
  const oldPeer = { fingerprint: oldRelayId.fingerprint, host: oldServer.host, port: oldServer.port };
  const olderReply = await relayClient.relayHostConsole(memberId, oldPeer, 0);
  assert.equal(olderReply.supported, false);
  assert.equal(olderReply.hosting, false);
  assert.deepEqual(olderReply.lines, []);
  await assert.rejects(() => relayClient.relayHostConsoleCommand(memberId, oldPeer, 'list'), /older|update|doesn.?t support/i);

  // 2. New relay + older host (opens host-running session, ignores console-wanted, never sends host-console-ready).
  const { relay, owner, member, peer } = await groupFixture(t);
  await owner.claimFromRelay();
  await relay.settled();
  const custody = await relay.custody();
  const reservation = '11111111-2222-4333-8444-555555555555';
  await relayClient.relayHostState(owner.identity, peer, 'host-start', { generation: custody.generation, snapshotId: custody.snapshotId, lineage: (await owner.getState()).server.ownership.lineage, reservation });
  // Open raw host-running socket like an older 0.9.3 host (never replies to console-wanted, enforces 256-byte inbound limit).
  const { connectPeer } = await import('../dist/src/core/peer-transport.js');
  const legacySock = await connectPeer(owner.identity, peer.fingerprint, peer.host, peer.port);
  t.after(() => legacySock.destroy());
  let oversizedFrame = false;
  let closed = false;
  legacySock.on('close', () => { closed = true; });
  await writeFrame(legacySock, { ...relayClient.relayRequest('host-running'), generation: custody.generation, snapshotId: custody.snapshotId, lineage: (await owner.getState()).server.ownership.lineage, reservation });
  const accepted = await readFrame(legacySock);
  assert.equal(accepted.type, 'relay-host-accepted');
  legacySock.on('data', (chunk) => {
    if (chunk.length >= 4 && chunk.readUInt32BE(0) > 256) oversizedFrame = true;
  });

  const view = await relayClient.relayHostConsole(member.identity, peer, 0);
  assert.equal(view.hosting, true);
  assert.equal(view.supported, false, 'older host that never sends console-ready reports supported=false');
  assert.deepEqual(view.lines, []);
  await assert.rejects(() => relayClient.relayHostConsoleCommand(member.identity, peer, 'say ' + 'a'.repeat(400)), /older|doesn.?t support/i);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(oversizedFrame, false, 'relay must NEVER send oversized frames (>256B) to an older host');
  assert.equal(closed, false, 'older host socket must stay open cleanly');
});

test('IPC policy validates groupHostConsole and groupConsoleCommand strictly', () => {
  const url = 'file:///seedhost/index.html';
  const ctx = { senderId: 1, expectedSenderId: 1, isMainFrame: true };
  const id = 'a'.repeat(32);
  assert.deepEqual(validateCall('groupHostConsole', { id }, url, url, ctx), { id, after: 0 });
  assert.deepEqual(validateCall('groupHostConsole', { id, after: 42 }, url, url, ctx), { id, after: 42 });
  assert.deepEqual(validateCall('groupConsoleCommand', { id, command: 'time set day' }, url, url, ctx), { id, command: 'time set day' });
  for (const [m, p] of [
    ['groupHostConsole', { id: 'bad' }],
    ['groupHostConsole', { id, after: -1 }],
    ['groupHostConsole', { id, after: '5' }],
    ['groupHostConsole', { id, extra: 1 }],
    ['groupConsoleCommand', { id, command: '   ' }],
    ['groupConsoleCommand', { id, command: 'say hi\nstop' }],
    ['groupConsoleCommand', { id, command: 'x'.repeat(1025) }],
    ['groupConsoleCommand', { id: 'bad', command: 'list' }],
  ]) {
    assert.throws(() => validateCall(m, p, url, url, ctx));
  }
});

// ---- Renderer UI test ----
let app, page;
const errors = [];
const PIN = 'c'.repeat(64), HOST = 'e'.repeat(64);

before(async () => {
  const root = await mkdtemp(path.join(scratch, 'seed-gc-ui-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.resolve('tools/dashboard-fixture-main.cjs'), '--profile-root=' + root], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(7000);
  page.on('pageerror', (e) => errors.push(e.message));
});
after(async () => {
  if (app) { app.process().kill(); await app.close().catch(() => {}); }
  assert.deepEqual(errors, []);
});

test('UI: member sees Hosted by banner, live backlog/stream, can send attributed commands, Clear works locally, and idle says nobody is hosting', async () => {
  await page.evaluate(() => window.dashboardFixture.reset());
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#splash').hidden);

  await page.evaluate(({ pin, host }) => {
    const f = window.dashboardFixture.read();
    f.state.relay = { name: 'Friends SMP', fingerprint: pin, parkOnStop: true };
    f.state.server.group = { name: 'Friends SMP', fingerprint: pin, parkOnStop: true };
    f.state.servers[0].group = { fingerprint: pin, parkOnStop: true };
    f.state.server.ownership = { state: 'transferred', owner: host };
    f.state.logs = [];
    f.dashboard.alpha.logs = [];
    window.dashboardFixture.set({
      state: f.state,
      dashboard: f.dashboard,
      responses: {
        groupHostStats: { value: { serverId: 'alpha', hosting: true, holder: host, holderName: 'pugsy', holderIsThisPc: false, hostingForMs: 65000, endpoint: { address: 'friends.playit.gg', verifiedAt: Date.now() }, stats: null, statsAgeMs: null } },
        groupHostConsole: {
          value: {
            serverId: 'alpha', supported: true, hosting: true, holder: host, holderName: 'pugsy', holderIsThisPc: false,
            sessionId: 'sess-1', cursor: 3, reset: true,
            lines: [
              { seq: 1, text: '[12:00:01] [Server thread/INFO]: Starting minecraft server version 1.21.1' },
              { seq: 2, text: '[12:00:08] [Server thread/INFO]: Done (6.4s)! For help, type "help"' },
              { seq: 3, text: '@alex: /time set day' },
            ],
          },
        },
        groupConsoleCommand: { value: { serverId: 'alpha', sent: true, attributed: '@you: say hello team' } },
      },
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, { pin: PIN, host: HOST });

  await page.locator('#server-list [data-action="open"][data-id="alpha"]').click();
  await page.waitForFunction(() => document.body.classList.contains('in-workspace'));
  await page.locator('#console-tab').click();

  await page.waitForFunction(() => (document.querySelector('#console-lines')?.textContent || '').includes('Done (6.4s)!'));
  assert.match(await page.locator('#console-state').textContent(), /Hosted by .*pugsy/i);
  assert.equal(await page.locator('#console-lines .log-cmd-user').count(), 1, 'attributed command username should be styled');
  assert.equal(await page.locator('#server-command').isEnabled(), true, 'member must be able to type commands while another member hosts');

  // Member submits a command -> calls groupConsoleCommand with server id and clears input.
  await page.locator('#server-command').fill('say hello team');
  await page.locator('#send-command').click();
  await page.waitForFunction(() => window.dashboardFixture.read().calls.some((c) => c.method === 'groupConsoleCommand'));
  const cmdCall = await page.evaluate(() => window.dashboardFixture.read().calls.find((c) => c.method === 'groupConsoleCommand').payload);
  assert.deepEqual(cmdCall, { id: 'alpha', command: 'say hello team' });
  assert.equal(await page.locator('#server-command').inputValue(), '');

  // Clear button clears the member's view locally without calling clearConsole on remote host, and new lines after Clear still appear.
  await page.locator('#console-clear').click();
  await page.waitForFunction(() => (document.querySelector('#console-lines')?.textContent || '').trim() === '');
  await page.evaluate(({ host }) => {
    const f = window.dashboardFixture.read();
    window.dashboardFixture.set({
      responses: {
        ...f.responses,
        groupHostConsole: {
          value: {
            serverId: 'alpha', supported: true, hosting: true, holder: host, holderName: 'pugsy', holderIsThisPc: false,
            sessionId: 'sess-1', cursor: 4, reset: false,
            lines: [{ seq: 4, text: '[12:01:00] [Server thread/INFO]: [Server] hello team' }],
          },
        },
      },
    });
  }, { host: HOST });
  await page.waitForFunction(() => (document.querySelector('#console-lines')?.textContent || '').includes('hello team'));
  assert.equal((await page.locator('#console-lines').textContent()).includes('Done (6.4s)!'), false, 'cleared earlier lines stay cleared');

  // When nobody is hosting on a group world, Console says so and disables command input.
  await page.evaluate(() => {
    const f = window.dashboardFixture.read();
    window.dashboardFixture.set({
      responses: {
        ...f.responses,
        groupHostStats: { value: { serverId: 'alpha', hosting: null, holder: null, holderName: null, holderIsThisPc: false, hostingForMs: null, endpoint: null, stats: null, statsAgeMs: null } },
        groupHostConsole: { value: { serverId: 'alpha', supported: true, hosting: false, holder: null, holderName: null, holderIsThisPc: false, sessionId: null, cursor: 0, reset: false, lines: [] } },
      },
    });
  });
  await page.waitForFunction(() => document.querySelector('#server-command').disabled === true);
  assert.match(await page.locator('#console-empty').textContent(), /nobody is hosting/i);
});
