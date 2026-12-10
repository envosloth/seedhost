import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateCall } from '../dist/src/core/ipc-policy.js';

// Wiring for the two owner-confirmed recovery actions: one IPC validator, one privileged main case each, and in-app
// two-step confirmation (never a native dialog) in the renderer.

const rendererUrl = 'file:///trusted/seedhost/index.html';
const trusted = { senderId: 9, expectedSenderId: 9, isMainFrame: true };
const call = (method, payload) => validateCall(method, payload, rendererUrl, rendererUrl, trusted);

test('both recovery actions require an explicit confirmed:true payload from the privileged frame', () => {
  for (const method of ['recoverStuckHosting', 'withdrawDirectHandoff']) {
    assert.deepEqual(call(method, { confirmed: true }), { confirmed: true });
    for (const payload of [undefined, null, {}, { confirmed: false }, { confirmed: 'true' }, { confirmed: 1 },
      { confirmed: true, fingerprint: 'a'.repeat(64) }]) {
      assert.throws(() => call(method, payload), /Invalid/i, `${method} must refuse ${JSON.stringify(payload)}`);
    }
    assert.throws(() => validateCall(method, { confirmed: true }, 'https://attacker.invalid', rendererUrl, trusted), /Untrusted IPC sender/);
  }
});

test('the privileged main process forwards both actions to the backend', async () => {
  const main = await readFile(new URL('../dist/apps/desktop/main.js', import.meta.url), 'utf8');
  for (const method of ['recoverStuckHosting', 'withdrawDirectHandoff']) {
    const at = main.indexOf(`case '${method}':`);
    assert.ok(at > 0, `${method} must be wired in main`);
    const body = main.slice(at, at + 240).split(/\n\s*(?:case |default:)/)[0];
    assert.ok(body.includes(`backend.${method}(`), `${method} must forward to the backend`);
  }
});

test('the renderer offers both actions with in-app confirmation and no native dialog', async () => {
  const html = await readFile(new URL('../apps/desktop/index.html', import.meta.url), 'utf8');
  for (const id of ['recover-stuck', 'recover-stuck-confirm', 'recover-stuck-go', 'recover-stuck-cancel', 'relay-stuck-note', 'peer-offer-note']) {
    assert.match(html, new RegExp(`id="${id}"`), `#${id} must exist for the two-step confirmation`);
  }
  const renderer = await readFile(new URL('../apps/desktop/renderer.js', import.meta.url), 'utf8');
  // The stuck-host control is driven by the relay's own verdict (owner + silence + no live session).
  assert.match(renderer, /relayStatus\.stuckHosting/);
  assert.match(renderer, /stuck\.recoverable/);
  assert.match(renderer, /runAction\('recoverStuckHosting', \{ confirmed: true \}\)/);
  assert.match(renderer, /runAction\('withdrawDirectHandoff', \{ confirmed: true \}\)/);
  // The always-on PC is optional now, so the help names the group rather than a PC that may not exist.
  assert.match(html, /This gives the world back to the group from its last save/);
  assert.match(renderer, /Taking the world back releases this PC’s pending offer/);
  assert.doesNotMatch(renderer, /window\.confirm\(|confirm\(`/, 'recovery consent is in-app, never a native popup');
});
