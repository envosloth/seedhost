// Upgrade proof for "keep this group online": a profile made by v0.8.2-alpha, opened with the new build.
//
//   node tools/upgrade-always-on-check.mjs --phase seed    --tree <v0.8.2 built tree> --proof <dir>
//   node tools/upgrade-always-on-check.mjs --phase upgrade --tree <new built tree>    --proof <dir>
//
// The seed phase uses the OLD code to leave a profile exactly as v0.8.2 does: this PC created a hosting group (its
// group helper stores the world between hosts) and the world rests on the group. The upgrade phase opens that
// profile with the NEW code the way apps/desktop/main.ts does (group helpers, then the keep-online service) and checks:
// the group is "Address + hand-offs" kept online by this PC, its address is one tunnel on this PC's own agent (fake),
// and no world was moved, rebuilt or deleted (same folder, same files, same stored revision and custody). It then
// starts and stops the world once (a synthetic server, NOT Minecraft) to show hosting still works.
// Seed a fresh --proof folder for every run: the profile stores absolute paths.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const arg = (name) => { const index = process.argv.indexOf(name); return index > 0 ? process.argv[index + 1] : undefined; };
const phase = arg('--phase'), tree = arg('--tree'), proof = arg('--proof');
if (!['seed', 'upgrade'].includes(phase) || !tree || !proof || !path.isAbsolute(tree) || !path.isAbsolute(proof)) {
  console.error('usage: --phase seed|upgrade --tree <absolute built checkout> --proof <absolute scratch dir>'); process.exit(2);
}
const load = (file) => import(pathToFileURL(path.join(tree, 'dist', file)).href);
const { SeedHostApplication } = await load('src/core/application.js');
const { GroupHelpers } = await load('apps/desktop/group-helpers.js');
const { loadIdentity } = await load('src/core/identity-store.js');
const log = (...parts) => console.log(`[${phase}]`, ...parts);
const root = path.join(proof, 'profile');
const fakeServer = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'fake-java-server.mjs');

await mkdir(proof, { recursive: true });
const vaultFile = path.join(proof, 'vault.key');
if (!existsSync(vaultFile)) await writeFile(vaultFile, randomBytes(32).toString('hex'));
const vaultKey = Buffer.from(readFileSync(vaultFile, 'utf8'), 'hex');
const vault = {
  encrypt(text) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', vaultKey, iv); return Buffer.concat([iv, c.update(text), c.final(), c.getAuthTag()]); },
  decrypt(data) { const c = createDecipheriv('aes-256-gcm', vaultKey, data.subarray(0, 12)); c.setAuthTag(data.subarray(-16)); return c.update(data.subarray(12, -16), undefined, 'utf8') + c.final('utf8'); },
};
const identity = await loadIdentity(root, vault);
const app = new SeedHostApplication(root, identity, { groupHandbackCheckMs: 0, resolveGroupLaunchProfile: async () => ({ executable: process.execPath, args: [fakeServer, '--lifetime-ms=60000'] }) });
await app.open();
const helpers = new GroupHelpers(path.join(root, 'always-on'), { loadIdentity: (r) => loadIdentity(r, vault), vault, localDevice: () => identity.fingerprint,
  role: () => ({ host: '127.0.0.1', port: 0, gamePorts: [0], discoveryPort: 0 }) });

async function digestTree(dir) {
  const out = [];
  const walk = async (d, prefix) => { for (const e of (await readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) await walk(path.join(d, e.name), rel);
    else if (!/^logs\//.test(rel)) out.push(`${rel}:${createHash('sha256').update(await readFile(path.join(d, e.name))).digest('hex')}`);
  } };
  await walk(dir, ''); return createHash('sha256').update(out.join('\n')).digest('hex');
}
async function evidence(pin) {
  const state = await app.getState();
  const server = state.server;
  // v0.8.2's helper keeps its relay in a private field (no groupRelay getter yet).
  const host = helpers.forFingerprint(pin).host.forGroupFingerprint(pin), relay = host.groupRelay ?? host.relay;
  const custody = await relay.custody();
  return { serverId: server.id, serverDir: server.serverDir, snapshotId: server.snapshotId, folder: await digestTree(server.serverDir),
    custody: { state: custody.state, owner: custody.owner, generation: custody.generation, snapshotId: custody.snapshotId },
    stored: (await readdir(path.join(relay.root, 'store', 'snapshots'))).sort(), servers: state.servers.map(s => s.id) };
}

try {
  if (phase === 'seed') {
    await helpers.restoreAll(() => true);
    const helper = await helpers.create();
    await helper.host.startGroup('Angel’s group', true);
    const invite = await helper.host.ownerInvite('Angel', identity.fingerprint);
    const source = path.join(proof, 'source'); await mkdir(source, { recursive: true });
    await writeFile(path.join(source, 'eula.txt'), 'eula=true\n');
    await writeFile(path.join(source, 'server.properties'), 'server-port=0\nmotd=Mossy Hollow\n');
    await writeFile(path.join(source, 'world.bin'), randomBytes(1024 * 1024));
    await app.importExisting(source, true);
    await app.joinHostingGroup({ code: invite.code, name: 'Angel', serverId: (await app.getState()).server.id, parkOnStop: true, adoptable: true });
    await app.parkAtRelay();
    const seen = await evidence(helper.fingerprint);
    await writeFile(path.join(proof, 'seed.json'), JSON.stringify({ pin: helper.fingerprint, ...seen }, null, 2));
    log('v0.8.2 profile: group', helper.fingerprint.slice(0, 8), 'world at rest on the group, revision', seen.custody.snapshotId.slice(0, 12), 'generation', seen.custody.generation);
  } else {
    const seed = JSON.parse(await readFile(path.join(proof, 'seed.json'), 'utf8'));
    const state = await app.getState();
    await helpers.restoreAll(fingerprint => state.servers.some(entry => entry.group?.fingerprint === fingerprint));
    const { KeepOnlineService } = await load('src/core/keep-online-service.js');
    const gateways = [];
    const publicAddress = { agentApproved: async () => true, enableGroupGateway: async (fp, port) => { gateways.push({ fp, port }); return {}; },
      groupGatewayStatus: (fp) => gateways.some(g => g.fp === fp) ? { state: 'reserved', address: 'mossy-hollow.tun.ply.gg', detail: 'fake playit' } : { state: 'off', address: null, detail: 'off' } };
    const service = new KeepOnlineService({ app, helpers, publicAddress, vault, javaProblem: async () => null, log: line => log('keep-online:', line) });
    const before = await evidence(seed.pin);
    for (const key of ['serverId', 'serverDir', 'snapshotId', 'folder', 'custody', 'stored', 'servers']) assert.deepEqual(before[key], seed[key], `opening with the new build changed ${key}`);
    await service.restore();
    const status = await service.status(seed.pin);
    assert.equal(status.mode, 'address', 'the group is "Address + hand-offs"');
    assert.equal(status.keptByThisPc, true, 'kept online by this PC, the one that already stored the world');
    assert.equal(gateways.length, 1, 'one tunnel on this PC\'s own agent (no new agent)');
    assert.ok(gateways[0].port > 0);
    const after = await evidence(seed.pin);
    for (const key of ['serverId', 'serverDir', 'snapshotId', 'folder', 'custody', 'stored', 'servers']) assert.deepEqual(after[key], seed[key], `the upgrade changed ${key}`);
    log('upgrade: mode', status.mode, '| kept by this PC', status.keptByThisPc, '| address', status.address, '| player port', gateways[0].port);
    log('upgrade: same world folder, files, stored revisions, custody and library: no world moved, rebuilt or deleted');
    await app.startGroup(seed.pin, true);
    assert.equal((await app.getState()).server.state, 'running');
    await app.stopServer();
    log('upgrade: Start and Stop still work on the upgraded group (synthetic server)');
    service.stop();
    console.log('UPGRADE_ALWAYS_ON_OK');
  }
} finally {
  await helpers.closeAll();
  await app.close();
}
