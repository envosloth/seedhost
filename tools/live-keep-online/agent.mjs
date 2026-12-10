// Live "keep this group online" check. One JSON command per stdin line; replies {id, ok, value|error} on stdout.
// Runs on both PCs from the SAME build. Each "pc" is a full Seed Hosting core (app + group helpers + keep-online
// service) in a throwaway scratch profile. Synthetic server processes only (NOT Minecraft); playit is faked (no agent
// is created on anyone's account). Helpers listen on 127.0.0.1:0 so the other machine can ONLY reach them through
// the live account directory's encrypted rendezvous.
import dns from 'node:dns';
import net from 'node:net';
import { mkdir, mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const base = process.env.SEEDHOST_BASE;
const machine = process.argv[2];
const directory = JSON.parse(process.env.AO_DIRECTORY);
if (process.env.AO_FORCE_PUBLIC) {
  // Reach the directory through its public internet address (Funnel), never the tailnet.
  const original = dns.lookup;
  dns.lookup = function (host, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    if (host !== directory.host) return original.call(this, host, options, callback);
    if (options && options.all) return process.nextTick(callback, null, [{ address: process.env.AO_FORCE_PUBLIC, family: 4 }]);
    return process.nextTick(callback, null, process.env.AO_FORCE_PUBLIC, 4);
  };
}
const load = (file) => import(pathToFileURL(path.join(base, 'dist', file)).href);
const { SeedHostApplication } = await load('src/core/application.js');
const { GroupHelpers } = await load('apps/desktop/group-helpers.js');
const { loadIdentity } = await load('src/core/identity-store.js');
const { KeepOnlineService } = await load('src/core/keep-online-service.js');
const { directoryRouteFallback } = await load('src/core/directory-relay.js');
const { setPeerRouteFallback } = await load('src/core/peer-transport.js');
setPeerRouteFallback(directoryRouteFallback(directory));

const scratchBase = process.env.AO_SCRATCH || os.tmpdir();
await mkdir(scratchBase, { recursive: true });
const root = await mkdtemp(path.join(scratchBase, `ao-live-${machine}-`));
const fake = path.join(base, 'tools/fake-java-server.mjs');
const vault = { encrypt: (v) => Buffer.from(v, 'utf8').reverse(), decrypt: (b) => Buffer.from(b).reverse().toString('utf8') };
const pcs = new Map();
const echoes = [];
const logLines = [];

async function digestDir(dir) {
  const out = [];
  for (const name of ['world.bin', 'level.dat', 'edits.txt']) out.push(`${name}:${createHash('sha256').update(await readFile(path.join(dir, name)).catch(() => Buffer.from('-'))).digest('hex').slice(0, 16)}`);
  return createHash('sha256').update(out.join('|')).digest('hex').slice(0, 16);
}
const pc = (name) => { const entry = pcs.get(name); if (!entry) throw new Error('no pc ' + name); return entry; };
const server = async (name) => (await pc(name).app.getState()).server;

async function ping(port) {
  // Minecraft status request (handshake + status); returns the JSON text the server-list shows.
  const varint = (n) => { const b = []; do { let x = n & 0x7f; n >>>= 7; if (n) x |= 0x80; b.push(x); } while (n); return Buffer.from(b); };
  const str = (s) => Buffer.concat([varint(Buffer.byteLength(s)), Buffer.from(s)]);
  const packet = (body) => Buffer.concat([varint(body.length), body]);
  const hs = packet(Buffer.concat([varint(0), varint(767), str('mossy.example'), Buffer.from([port >> 8, port & 255]), varint(1)]));
  return await new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1'); let got = Buffer.alloc(0);
    const done = (v) => { socket.destroy(); resolve(v); };
    socket.on('connect', () => socket.write(Buffer.concat([hs, packet(Buffer.from([0]))])));
    socket.on('data', (d) => { got = Buffer.concat([got, d]); const text = got.toString('utf8'); const i = text.indexOf('{'); if (i >= 0 && text.trim().endsWith('}')) done(text.slice(i)); });
    socket.on('error', (e) => done('error:' + e.code)); socket.on('close', () => done(got.length ? got.toString('utf8') : 'closed'));
    setTimeout(() => done(got.length ? got.toString('utf8') : 'timeout'), 8000);
  });
}
async function play(port, text) {
  return await new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1'); let got = '';
    const done = () => { socket.destroy(); resolve(got); };
    socket.on('connect', () => socket.write(text)); socket.on('data', (d) => { got += d; if (got.includes(text)) done(); });
    socket.on('error', done); socket.on('close', done); setTimeout(done, 8000);
  });
}

const handlers = {
  async open({ name, java = true }) {
    const dir = path.join(root, name);
    const identity = await loadIdentity(dir, vault);
    const app = new SeedHostApplication(dir, identity, { groupHandbackCheckMs: 0, resolveGroupLaunchProfile: async () => ({ executable: process.execPath, args: [fake, '--lifetime-ms=3600000'] }) });
    await app.open();
    const helpers = new GroupHelpers(path.join(dir, 'always-on'), { loadIdentity: (r) => loadIdentity(r, vault), vault, directory, localDevice: () => app.identity.fingerprint,
      role: () => ({ host: '127.0.0.1', port: 0, gamePorts: [0], discoveryPort: 0 }) });
    await helpers.restoreAll(() => true);
    const enabled = new Map();
    const publicAddress = { agentApproved: async () => true, enableGroupGateway: async (fp, port) => { enabled.set(fp, port); return {}; },
      groupGatewayStatus: (fp) => enabled.has(fp) ? { state: 'reserved', address: 'fake-group-address.example (fake playit, no agent)', detail: 'ready' } : { state: 'off', address: null, detail: 'off' } };
    const service = new KeepOnlineService({ app, helpers, publicAddress, vault, javaProblem: async () => java ? null : 'Seed Hosting found no Java runtime here.', log: (line) => logLines.push(`${name}: ${line}`) });
    pcs.set(name, { app, helpers, service, enabled, dir, name });
    await service.restore(); service.start(3000);
    return { fingerprint: app.identity.fingerprint };
  },
  async createGroup({ name, groupName, port }) {
    const { app, helpers, service, dir } = pc(name);
    const helper = await helpers.create();
    await helper.host.startGroup(groupName, true);
    // Advertise an unroutable address (TEST-NET-1): nobody can connect directly, so every connection to the group (from
    // either machine) goes through the live directory's rendezvous, as for friends on other home networks.
    const route = await helper.host.controlRoute();
    await helper.host.setControlRoute({ host: '192.0.2.10', port: route.listener.port });
    const invite = await helper.host.ownerInvite(name, app.identity.fingerprint);
    const source = path.join(dir, 'source'); await mkdir(source, { recursive: true });
    await writeFile(path.join(source, 'world.bin'), randomBytes(16 * 1024 * 1024));
    await writeFile(path.join(source, 'level.dat'), randomBytes(4096));
    await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
    await writeFile(path.join(source, 'server.properties'), `server-port=${port}\nmotd=Mossy Hollow\n`);
    await app.importExisting(source, true);
    await app.joinHostingGroup({ code: invite.code, name, serverId: (await app.getState()).server.id, parkOnStop: true, adoptable: true });
    await app.parkAtRelay();
    await service.restore();
    return { pin: helper.fingerprint, digest: await digestDir((await server(name)).serverDir) };
  },
  async invite({ name }) { return (await pc(name).app.createInvite()).code; },
  async join({ name, code, display }) { const result = await pc(name).app.joinHostingGroup({ code, name: display }); return { joined: Boolean(result) }; },
  async status({ name, pin }) { return await pc(name).service.status(pin); },
  async set({ name, pin, mode }) { try { return { ok: true, status: await pc(name).service.set(pin, mode) }; } catch (e) { return { ok: false, error: String(e?.message ?? e) }; } },
  async approve({ name, pin, device }) { return await pc(name).service.approve(pin, device, true); },
  async tick({ name }) { return await pc(name).service.tick(); },
  async start({ name, pin }) {
    const t0 = Date.now();
    try { await pc(name).app.startGroup(pin, true); }
    catch (e) { return { started: false, ms: Date.now() - t0, error: String(e?.message ?? e).replace(/[a-f0-9]{32,}/g, '[fp]') }; }
    const s = await server(name);
    return { started: true, ms: Date.now() - t0, state: s.state, digest: await digestDir(s.serverDir), ownership: s.ownership?.state };
  },
  async edit({ name, text }) { const s = await server(name); await writeFile(path.join(s.serverDir, 'edits.txt'), (await readFile(path.join(s.serverDir, 'edits.txt'), 'utf8').catch(() => '')) + text + '\n'); return await digestDir(s.serverDir); },
  async stop({ name }) { const t0 = Date.now(); await pc(name).app.stopServer(); const s = await server(name); return { ms: Date.now() - t0, state: s.state, ownership: s.ownership?.state }; },
  async state({ name }) { const s = await server(name); return { state: s?.state ?? null, ownership: s?.ownership?.state ?? null, owner: s?.ownership?.owner?.slice(0, 8) ?? null, digest: s ? await digestDir(s.serverDir) : null }; },
  async waitState({ name, want, ms = 90000 }) {
    const end = Date.now() + ms;
    for (;;) { const s = await server(name).catch(() => null); if (s?.state === want) return { state: s.state, digest: await digestDir(s.serverDir), waitedMs: ms - (end - Date.now()) }; if (Date.now() > end) return { state: s?.state ?? null, timeout: true }; await new Promise(r => setTimeout(r, 1000)); }
  },
  async probe({ name, pin }) {
    const port = pc(name).enabled.get(pin);
    if (!port) return { port: null };
    return { port, ping: await ping(port), play: await play(port, 'hello-from-player') };
  },
  async echo({ port, label }) {
    const srv = net.createServer(s => s.on('data', d => s.write(`${label}:${d}`)));
    await new Promise((res, rej) => { srv.once('error', rej); srv.listen(port, '127.0.0.1', res); });
    echoes.push(srv); return true;
  },
  async closeEcho() { for (const s of echoes.splice(0)) await new Promise(r => s.close(r)); return true; },
  async freePort() { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const { port } = s.address(); await new Promise(r => s.close(r)); return port; },
  async helpersOff({ name }) { const p = pc(name); p.service.stop(); await p.helpers.closeAll(); return true; },
  async helpersOn({ name }) { const p = pc(name); await p.helpers.restoreAll(() => true); await p.service.restore(); p.service.start(3000); return true; },
  async closePc({ name }) { const p = pc(name); p.service.stop(); try { await p.app.stopServer(); } catch {} await p.helpers.closeAll(); await p.app.close(); pcs.delete(name); return true; },
  async reopenPc({ name }) { return await handlers.open({ name }); },
  async movedAway({ name, pin }) {
    // Read the group's saved settings from disk (the authority's durable record), wherever the helper keeps them.
    const out = [];
    const walk = async (dir, depth) => { if (depth > 4) return; for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory()) await walk(path.join(dir, e.name), depth + 1);
      else if (e.name === 'relay.json') { const c = JSON.parse(await readFile(path.join(dir, e.name), 'utf8')); out.push({ dir: path.relative(pc(name).dir, dir), movedTo: c.movedTo ? { done: c.movedTo.done === true } : null, keepOnline: c.alwaysOn?.mode ?? null }); }
    } };
    await walk(path.join(pc(name).dir, 'always-on'), 0);
    return out;
  },
  async logs() { return logLines.splice(0); },
};
async function shutdown() {
  for (const name of [...pcs.keys()]) { try { await handlers.closePc({ name }); } catch {} }
  await handlers.closeEcho().catch(() => {});
  await rm(root, { recursive: true, force: true }).catch(() => {});
}
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const reply = (value) => process.stdout.write(JSON.stringify(value) + '\n');
reply({ id: 0, ok: true, value: { machine, root, node: process.version } });
// Commands for different pcs may run concurrently (a Start waits on the other machine).
input.on('line', (line) => {
  let request; try { request = JSON.parse(line); } catch { return; }
  void (async () => {
    try { reply({ id: request.id, ok: true, value: await handlers[request.op](request.args ?? {}) }); }
    catch (error) { reply({ id: request.id, ok: false, error: String(error?.stack ?? error).replace(/[a-f0-9]{32,}/g, '[fp]') }); }
  })();
});
input.on('close', () => { void shutdown().then(() => process.exit(0)); });
