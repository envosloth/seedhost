// Desktop wiring for "deleting a world removes its playit tunnel and agent": the deleteServer and disbandGroup cases in
// main.ts, run from the built main.js with stub services (no Electron, network or playit).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { playitCleanupNotice } from '../dist/src/core/playit-cleanup.js';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
async function slice(from, to) {
  const source = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  const begin = source.indexOf(from), end = source.indexOf(to, begin);
  assert.ok(begin > 0 && end > begin, `${from} is in main.js`);
  return source.slice(begin, end);
}
async function deleteCase({ servers = [], deleted = { deleted: true, serverId: 'a', playit: { groupAddress: 'none' } }, release = async () => ({ released: true, detail: '' }), retired = true, keeps = false } = {}) {
  const body = await slice("case 'deleteServer':", "case 'getServerDashboard':");
  const run = new AsyncFunction('p', 'backend', 'publicAddress', 'keepOnline', 'confirm', 'playitCleanupNotice',
    `let appNotice=null,appNoticeAction=null;const method='deleteServer';const result=await (async()=>{switch(method){${body}}})();return {result,appNotice,appNoticeAction};`);
  const target = { id: 'a', name: 'Sky Islands' }, seen = { retire: [], deletes: 0 };
  let after = false;
  const backend = { getState: async () => ({ servers: after ? servers : [target, ...servers] }), deleteServer: async () => { after = true; seen.deletes++; return deleted; } };
  const publicAddress = { release, retireAgentIfUnused: async (ids) => { seen.retire.push([...ids]); return { retired, agentId: retired ? 'x' : null, detail: '' }; } };
  const out = await run({ id: 'a' }, backend, publicAddress, { keepsAGroupOnline: () => keeps }, async () => true, playitCleanupNotice);
  return { ...out, seen };
}

test('deleting the last world removes its address, then stops this PC’s agent and offers Manage agents on playit.gg', async () => {
  const { appNotice, appNoticeAction, seen } = await deleteCase();
  assert.deepEqual(seen.retire, [[]], 'asked with the worlds left on this PC (none)');
  assert.equal(appNotice, '“Sky Islands” was deleted. This PC’s playit agent is no longer used: remove it on playit.gg.');
  assert.deepEqual(appNoticeAction, { notice: appNotice, page: 'playit-agents' });
});

test('deleting one of several worlds keeps this PC’s agent and says nothing more', async () => {
  const { appNotice, seen } = await deleteCase({ servers: [{ id: 'b', name: 'Other' }], retired: false });
  assert.deepEqual(seen.retire, [['b']]);
  assert.equal(appNotice, null);
});

test('playit unreachable during a delete: the world is deleted and the user is told the address goes later', async () => {
  const { result, appNotice, seen } = await deleteCase({ release: async () => { throw new Error('getaddrinfo ENOTFOUND api.playit.gg'); } });
  assert.equal(seen.deletes, 1);
  assert.equal(result.deleted, true);
  assert.deepEqual(seen.retire, [], 'the agent is kept: its key is needed to retry');
  assert.equal(appNotice, '“Sky Islands” was deleted. Its playit.gg address is removed once playit can be reached.');
});

test('a PC that keeps a group online keeps its agent', async () => {
  const { appNotice, seen } = await deleteCase({ keeps: true });
  assert.deepEqual(seen.retire, []);
  assert.equal(appNotice, null);
});

test('the owner deleting a group world is told about the group’s address too', async () => {
  const { appNotice, appNoticeAction } = await deleteCase({ servers: [{ id: 'b' }], retired: false, deleted: { deleted: true, serverId: 'a', playit: { groupAddress: 'removed' } } });
  assert.equal(appNotice, '“Sky Islands” was deleted. The group’s playit.gg address was removed; remove the group’s agent on playit.gg.');
  assert.equal(appNoticeAction?.page, 'playit-agents');
});

test('closing a group says what happened to its playit.gg address', async () => {
  const body = await slice("case 'disbandGroup':", "case 'removeFriend':");
  const run = new AsyncFunction('p', 'backend', 'accounts', 'playitCleanupNotice',
    `let appNotice=null,appNoticeAction=null,publicSelectionEpoch=0;const method='disbandGroup';const result=await (async()=>{switch(method){${body}}})();return {result,appNotice,appNoticeAction};`);
  const backend = { getState: async () => ({ server: { id: 's' }, relay: { fingerprint: 'f' } }), checkGroupDisband: async () => ({ disbanded: false }) };
  const pending = await run({ id: 's', fingerprint: 'f' }, backend, { disbandGroup: async () => ({ disbanded: true, serverId: 's', fingerprint: 'f', playit: { groupAddress: 'pending' } }) }, playitCleanupNotice);
  assert.equal(pending.appNotice, 'The group was closed. Its playit.gg address is removed once playit can be reached; remove the group’s agent on playit.gg.');
  assert.equal(pending.appNoticeAction?.page, 'playit-agents');
  const plain = await run({ id: 's', fingerprint: 'f' }, backend, { disbandGroup: async () => ({ disbanded: true, serverId: 's', fingerprint: 'f' }) }, playitCleanupNotice);
  assert.equal(plain.appNotice, null, 'a group without an address adds nothing');
});

test('the state sent to the window carries the notice’s button only with that same notice', async () => {
  const source = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  assert.match(source, /appNoticeAction: appNotice && appNoticeAction\?\.notice === appNotice \? appNoticeAction\.page : null/);
});
