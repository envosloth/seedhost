// Upgrade proof for public playit addresses: a v0.7.2 profile keeps its addresses after an upgrade.
//
//   node tools/upgrade-address-check.mjs --phase seed    --tree <v0.7.2 tree> --proof <dir>
//   node tools/upgrade-address-check.mjs --phase upgrade --tree <new tree>    --proof <dir>
//
// `--tree` is a built checkout (its dist/ is used); `--proof` is a scratch folder holding the app profile, the
// group's relay and a fake playit account (tunnels survive between phases like a real account does).
// The seed phase uses the OLD code to make a profile exactly as v0.7.2 leaves it: one approved playit agent and two
// worlds with their own address, a solo world and a world bound to a hosting group (this PC owns the group).
// The upgrade phase runs the NEW code on that profile the way apps/desktop/main.ts does: restore the saved
// addresses at launch, then Start each world and set its address up. It checks that each world still answers on
// its v0.7.2 address with no extra steps. Nothing here touches a real playit account: the agent is the native
// fake from tests/windows-agent-fixture.mjs and the API is an in-process fake backed by a JSON file.
// --then-share (new code only): afterwards the group owner sets up the group's one shared address; the group world
// then answers on that address and this PC's own address for it is retired, so the group never shows two.
// Seed a fresh --proof folder for every upgrade run: the profile stores absolute paths, so a copied profile would
// still point at (and change) the original folder's worlds.
import path from 'node:path';
import net from 'node:net';
import { pathToFileURL } from 'node:url';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { windowsAgentFixture } from '../tests/windows-agent-fixture.mjs';

const arg = (name) => { const index = process.argv.indexOf(name); return index > 0 ? process.argv[index + 1] : undefined; };
const phase = arg('--phase'), tree = arg('--tree'), proof = arg('--proof');
// --only-group: the profile has just the group world (the user's own case: no solo world kept the agent running).
const onlyGroup = process.argv.includes('--only-group');
const thenShare = process.argv.includes('--then-share');
if (!['seed', 'upgrade'].includes(phase) || !tree || !proof || !path.isAbsolute(tree) || !path.isAbsolute(proof)) {
  console.error('usage: --phase seed|upgrade --tree <absolute built checkout> --proof <absolute scratch dir>'); process.exit(2);
}
if (!process.env.TMPDIR) { console.error('TMPDIR must point to a scratch folder'); process.exit(2); }
const load = (file) => import(pathToFileURL(path.join(tree, 'dist', 'src', 'core', file)).href);
const { SeedHostApplication } = await load('application.js');
const { PerServerPublicAddresses } = await load('public-address.js');
const { RelayNode } = await load('relay.js');
const { loadIdentity } = await load('identity-store.js');
const root = path.join(proof, 'profile'), relayRoot = path.join(proof, 'relay'), account = path.join(proof, 'playit-account.json');
const KEY = 'c'.repeat(64), AGENT = '239a25b9-9377-4d34-be26-94f11ec1813e';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (...parts) => console.log(`[${phase}]`, ...parts);

// Stand-in for Electron safeStorage: one AES key for the whole proof (the same "OS user" in both phases).
await mkdir(proof, { recursive: true });
const vaultFile = path.join(proof, 'vault.key');
if (!existsSync(vaultFile)) await writeFile(vaultFile, randomBytes(32).toString('hex'));
const vaultKey = Buffer.from(readFileSync(vaultFile, 'utf8'), 'hex');
const vault = {
  encrypt(text) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', vaultKey, iv); return Buffer.concat([iv, c.update(text), c.final(), c.getAuthTag()]); },
  decrypt(data) { const c = createDecipheriv('aes-256-gcm', vaultKey, data.subarray(0, 12)); c.setAuthTag(data.subarray(-16)); return c.update(data.subarray(12, -16), undefined, 'utf8') + c.final('utf8'); },
};

// The fake playit account: tunnels persist in a JSON file between phases.
const playit = existsSync(account) ? JSON.parse(await readFile(account, 'utf8')) : { tunnels: [], creates: 0, approvals: 0 };
const saveAccount = () => writeFile(account, JSON.stringify(playit, null, 2));
const api = async (key, route, payload) => {
  if (key !== KEY) throw new Error('fake playit: wrong agent key');
  if (route === '/v1/agents/rundata') return { agent_id: AGENT };
  if (route === '/v1/tunnels/list') return { tunnels: playit.tunnels };
  if (route === '/tunnels/create') {
    const n = ++playit.creates, id = `${String(n).padStart(8, '0')}-042a-49ea-87ce-0734209d40f8`;
    const kind = payload.tunnel_type === 'minecraft-bedrock' ? 'bedrock' : 'java';
    playit.tunnels.push({ id, name: payload.name, tunnel_type: payload.tunnel_type, user_enabled: true, offline_reasons: null,
      origin: { type: 'agent', details: { agent_id: payload.origin.data.agent_id, config_data: { fields: [{ name: 'local_ip', value: payload.origin.data.local_ip }, { name: 'local_port', value: String(payload.origin.data.local_port) }] } } },
      connect_addresses: [{ value: kind === 'java' ? { address: `world-${n}.tun.ply.gg` } : { address: `bedrock-${n}.ply.gg:${20000 + n}` } }] });
    await saveAccount();
    return { id };
  }
  if (route === '/tunnels/update') {
    const tunnel = playit.tunnels.find((entry) => entry.id === payload.tunnel_id);
    if (!tunnel) throw new Error('fake playit: no such tunnel');
    tunnel.origin.details.config_data.fields = [{ name: 'local_ip', value: payload.local_ip }, { name: 'local_port', value: String(payload.local_port) }];
    await saveAccount(); return {};
  }
  if (route === '/tunnels/delete') { playit.tunnels = playit.tunnels.filter((entry) => entry.id !== payload.tunnel_id); await saveAccount(); return {}; }
  throw new Error('fake playit: unexpected route ' + route);
};

// The fake agent binary (accepts only the synthetic key and records its pid next to its key file).
const agentBytes = await windowsAgentFixture();
const binary = { url: 'https://github.com/playit-cloud/playit-agent/releases/download/v1.0.10/playit-fixture.exe', sha256: createHash('sha256').update(agentBytes).digest('hex'), file: 'playit-fixture.exe' };
const ownAgentDir = path.join(root, 'public-address');
function alive(pid) { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } }
function ownAgentRunning() {
  try { const pid = Number(readFileSync(path.join(ownAgentDir, 'agent-pid'), 'utf8')); return Number.isInteger(pid) && pid > 0 && alive(pid); } catch { return false; }
}
function agentsRunningUnder(dir) {
  const found = [];
  const walk = (folder) => {
    let names = [];
    try { names = readdirSync(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of names) if (entry.isDirectory()) walk(path.join(folder, entry.name)); else if (entry.name === 'agent-pid') found.push(path.join(folder, entry.name));
  };
  walk(dir);
  return found.filter((file) => { try { return alive(Number(readFileSync(file, 'utf8'))); } catch { return false; } });
}

/**
 * What a Minecraft player would get on a playit address: playit must list the tunnel, a playit agent that carries
 * the tunnel's agent must be running on this PC, and the tunnel must forward to the port of a world that is
 * running here right now. Anything else is "does not answer".
 */
let backend;
const probe = async ({ host }) => {
  const tunnel = playit.tunnels.find((entry) => entry.connect_addresses?.some((a) => a?.value?.address === host));
  if (!tunnel) return { ok: false, failure: 'dns-failure' };
  const agentUp = ownAgentRunning() || agentsRunningUnder(path.join(root, 'group-address')).length > 0;
  const port = Number(tunnel.origin.details.config_data.fields.find((f) => f.name === 'local_port')?.value);
  const state = await backend.getState();
  const world = state.servers.find((entry) => entry.playerPort === port && entry.state === 'running');
  return { ok: Boolean(agentUp && world), failure: 'game-failure', nameReady: true };
};

const deps = { vault, api, binary, fetchBinary: async () => agentBytes, probe, pollMs: 20, createVisibleMs: 3000,
  claim: async () => { throw new Error('fake playit: no browser approval in this proof'); } };
const fakeJava = { executable: process.execPath, args: [path.resolve(tree, 'tools', 'fake-java-server.mjs'), '--lifetime-ms=600000'] };
const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

const relayIdentity = await loadIdentity(relayRoot, vault);
const relay = new RelayNode(relayRoot, relayIdentity, { name: 'Owner group', log: () => {}, vault });
await relay.open(); await relay.listen({ host: '127.0.0.1', port: 0 });
const identity = await loadIdentity(root, vault);
backend = new SeedHostApplication(root, identity, {
  groupAddress: { ...deps, adoptKey: async () => KEY },
  resolveGroupLaunchProfile: async () => fakeJava,
});
await backend.open();
const results = { phase, tree, checks: [] };
const check = (name, ok, detail) => { results.checks.push({ name, ok: Boolean(ok), detail }); log(ok ? 'PASS' : 'FAIL', name, detail === undefined ? '' : JSON.stringify(detail)); };
let publicAddress;
const settle = async (entry) => {
  for (let i = 0; i < 300; i++) {
    await publicAddress.refresh(entry, true).catch(() => undefined);
    const status = publicAddress.status(entry);
    if (status.state === 'reachable' || status.state === 'error') return status;
    await sleep(50);
  }
  return publicAddress.status(entry);
};
/** The same order of calls as main.ts's startServer handler: Start, then the world's address if this PC is approved. */
async function startLikeTheApp(id) {
  await backend.selectServer(id);
  await backend.startServerWithApproval(async () => true);
  let notice = null;
  const latest = await backend.getState();
  const entry = latest.servers.find((server) => server.id === id);
  try { if (await publicAddress.agentApproved()) await publicAddress.enable(entry, latest.servers); }
  catch (error) { notice = 'Server started, but its public address could not be set up: ' + String(error?.message ?? error); }
  return { entry, notice };
}

try {
  if (phase === 'seed') {
    const peer = { fingerprint: relay.identity.fingerprint, ...relay.endpoint };
    await relay.trust('Owner', identity.fingerprint); await relay.setOwner(identity.fingerprint);
    await backend.addPeer({ name: 'group relay', ...peer });
    const worlds = {};
    for (const name of onlyGroup ? ['Sigma Nation'] : ['Sigma Nation', 'Solo World']) {
      const source = path.join(proof, 'sources', name);
      await mkdir(source, { recursive: true });
      await writeFile(path.join(source, 'server.properties'), `server-port=${await freePort()}\nmotd=${name}\nonline-mode=true\n`);
      await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
      await writeFile(path.join(source, 'server.jar'), 'fake jar');
      await backend.importExisting(source, true);
      const state = await backend.getState();
      worlds[name] = state.server.id;
      await backend.saveProfile(fakeJava);
      if (name === 'Sigma Nation') await backend.saveRelay({ fingerprint: peer.fingerprint, parkOnStop: false });
    }
    // One playit approval for this PC, exactly as v0.7.2's "Get my address" does it.
    publicAddress = new PerServerPublicAddresses(root, { ...deps, adoptKey: async () => { playit.approvals++; return KEY; },
      servers: async () => (await backend.getState()).servers });
    await publicAddress.connectAgent(); await publicAddress.connected();
    const addresses = {};
    for (const [name, id] of Object.entries(worlds)) {
      const { entry, notice } = await startLikeTheApp(id);
      const status = await settle(entry);
      addresses[name] = status.address;
      check(`v0.7.2: ${name} answers on its own address`, status.state === 'reachable' && status.address, { state: status.state, address: status.address, notice, group: Boolean(entry.group) });
      await backend.stopServer();
    }
    await writeFile(path.join(proof, 'seeded.json'), JSON.stringify({ worlds, addresses }, null, 2));
  } else {
    const seeded = JSON.parse(await readFile(path.join(proof, 'seeded.json'), 'utf8'));
    const approvalsBefore = playit.approvals, javaBefore = playit.tunnels.filter((t) => t.tunnel_type === 'minecraft-java').length;
    // The group's host PC listens on a new port this run; point the saved peer at it (as a reconnect would).
    const peer = backend.saved.peers.find((entry) => entry.fingerprint === relay.identity.fingerprint);
    peer.host = '127.0.0.1'; peer.port = relay.endpoint.port;
    // main.ts at launch: build the manager, then restore every saved address.
    publicAddress = new PerServerPublicAddresses(root, { ...deps, adoptKey: async () => { playit.approvals++; return KEY; },
      servers: async () => (await backend.getState()).servers });
    const initial = await backend.getState();
    await publicAddress.restore(initial.servers);
    for (let i = 0; i < 100 && !ownAgentRunning(); i++) await sleep(50);
    check('after the upgrade, the playit agent runs again at launch (v0.7.2 behaviour)', ownAgentRunning());
    for (const name of ['Solo World', 'Sigma Nation'].filter((name) => seeded.worlds[name])) {
      const id = seeded.worlds[name];
      const { entry, notice } = await startLikeTheApp(id);
      const status = await settle(entry);
      const shared = typeof backend.groupAddressStatus === 'function' && entry.group ? await backend.groupAddressStatus(id).catch((error) => ({ error: String(error.message) })) : null;
      check(`${name}: still answers on its v0.7.2 address after Start, with no extra steps`,
        status.state === 'reachable' && status.address === seeded.addresses[name] && !notice,
        { expected: seeded.addresses[name], state: status.state, address: status.address, detail: status.detail, notice, group: Boolean(entry.group), shared });
      await backend.stopServer();
    }
    if (thenShare) {
      const id = seeded.worlds['Sigma Nation'];
      await backend.selectServer(id);
      const set = await backend.setUpGroupAddress(id);
      check('the owner sets up the group’s one address', set.configured && set.address && set.address !== seeded.addresses['Sigma Nation'], set);
      const { entry, notice } = await startLikeTheApp(id);
      let view = null;
      for (let i = 0; i < 100 && !view?.verifiedAt; i++) { view = await backend.groupAddressStatus(id); if (!view.verifiedAt) await sleep(50); }
      const own = publicAddress.status(entry);
      check('the group world now answers on the group’s address, verified by a real answer', view?.hosting && view.verifiedAt && view.address === set.address && !notice, { view, notice });
      check('this PC’s own address for the group world is retired (no second address)', entry.sharedGroupAddress === true && own.state === 'off' && own.address === null, { sharedGroupAddress: entry.sharedGroupAddress, own });
      await backend.stopServer();
      const after = await backend.groupAddressStatus(id);
      check('after Stop the group agent is gone from this PC', agentsRunningUnder(path.join(root, 'group-address')).length === 0 && after.verifiedAt === null, { after });
    }
    const javaAfter = playit.tunnels.filter((t) => t.tunnel_type === 'minecraft-java').length - (thenShare ? 1 : 0);
    check('no second playit approval and no new Java tunnel', playit.approvals === approvalsBefore && javaAfter === javaBefore,
      { approvals: playit.approvals - approvalsBefore, javaTunnelsBefore: javaBefore, javaTunnelsAfter: javaAfter });
  }
} finally {
  await publicAddress?.close().catch(() => undefined);
  await backend.close().catch(() => undefined);
  await relay.close().catch(() => undefined);
  await saveAccount();
}
await writeFile(path.join(proof, `result-${phase}.json`), JSON.stringify(results, null, 2));
const failed = results.checks.filter((entry) => !entry.ok);
log(failed.length ? `${failed.length} check(s) FAILED` : 'all checks passed');
process.exit(failed.length ? 1 : 0);
