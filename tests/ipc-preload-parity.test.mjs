import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// The renderer can only reach main through preload's method allow-list. A method the IPC policy validates and main
// handles but preload omits is a dead button: window.seedhost.call rejects it with "Unknown method" before main sees
// it. Every policy method must be in preload, and preload must expose nothing the policy does not validate.
const source = file => readFile(new URL(`../${file}`, import.meta.url), 'utf8');
const names = text => new Set([...text.matchAll(/'([A-Za-z]+)'/g)].map(match => match[1]));
const setLiteral = (text, prefix) => {
  const at = text.indexOf(prefix);
  assert.ok(at >= 0, `${prefix} not found`);
  return text.slice(at, text.indexOf(']);', at));
};

test('every method the IPC policy validates is exposed by preload, and nothing else is', async () => {
  const [policy, dashboard, preload, main] = await Promise.all(['src/core/ipc-policy.ts', 'src/core/server-dashboard-policy.ts', 'apps/desktop/preload.cts', 'apps/desktop/main.ts'].map(source));
  const allowed = new Set([...names(setLiteral(policy, 'const NO_PAYLOAD=')), ...names(setLiteral(policy, 'const METHODS=')), ...names(setLiteral(dashboard, 'DASHBOARD_METHODS'))]);
  const exposed = names(setLiteral(preload, 'const methods='));
  const missing = [...allowed].filter(method => !exposed.has(method));
  assert.deepEqual(missing, [], 'validated methods the renderer cannot call through preload');
  assert.deepEqual([...exposed].filter(method => !allowed.has(method)), [], 'preload exposes methods the policy never validates');
  for (const method of ['recoverStuckHosting', 'withdrawDirectHandoff']) assert.ok(main.includes(`case '${method}':`), `${method} is handled in main`);
});
