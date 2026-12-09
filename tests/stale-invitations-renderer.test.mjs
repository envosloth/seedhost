// Renderer side of stale hosting invitations: two invitations from the same friend, both for "owner’s group", must be
// distinguishable, and when Accept is refused because the group was closed the stale card leaves without rebuilding
// (re-animating) the remaining invitation. Real renderer in Chromium with a TEST-ONLY window.seedhost bridge.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';

let browser, page;
before(async () => { browser = await chromium.launch({ headless: false }); });
after(async () => { await browser?.close(); });

const HOUR = 3600_000;
const STALE_MESSAGE = 'That invitation was for a group @owner has since closed, so it was removed. Accept the newer invitation from @owner.';

async function open(requests) {
  await page?.close();
  page = await browser.newPage(); page.setDefaultTimeout(6000);
  await page.addInitScript(requests => {
    const server = { id: 'alpha', name: 'Mossy Hollow', state: 'offline', profile: { executable: 'java', args: ['server.jar'] }, ownership: { state: 'owned', owner: 'a'.repeat(64) }, mods: { server: [], client: [] } };
    const f = window.fixture = { calls: [], accountStatus: { configured: true, signedIn: true, online: true, username: 'friend', detail: 'Signed in' }, accountRequests: requests,
      state: { deviceId: 'a'.repeat(64), server, servers: [{ id: server.id, name: server.name, active: true, state: 'offline' }], peers: [], pendingGroups: [], settings: {}, logs: [], relay: null, onboarding: { version: 1, step: 'ready', dismissed: true, completed: true, skipped: [], draft: {} }, gateway: { enabled: false } } };
    window.seedhost = { call: async (method, payload) => {
      f.calls.push({ method, payload });
      if (method === 'getState') return structuredClone(f.state);
      if (method === 'listHostingGroups') return [];
      if (method === 'accountStatus') return structuredClone(f.accountStatus);
      if (method === 'accountRequests') return structuredClone(f.accountRequests);
      if (method === 'accountFriends') return [{ username: 'owner', since: 1720000000000 }];
      if (method === 'accountFriendRequests') return [];
      if (method === 'accountAccept') {
        // The privileged side dismissed the refused invitation from the directory, then reported why.
        if (payload.id === 'stale') { f.accountRequests = f.accountRequests.filter(r => r.id !== 'stale'); throw new Error(f.staleMessage); }
        throw new Error('unexpected accept');
      }
      if (method === 'listSnapshots') return [];
      if (method === 'listFriends') return { members: [], custody: 'unknown', holder: null };
      return undefined;
    } };
  }, requests);
  await page.goto('file:///' + path.resolve('apps/desktop/index.html').replaceAll('\\', '/'));
  await page.waitForFunction(() => document.querySelector('#splash').hidden);
  await page.evaluate(message => { window.fixture.staleMessage = message; }, STALE_MESSAGE);
  await page.locator('#friends-tab').click();
}

function invitation(id, hoursAgo) {
  const sentAt = Date.now() - hoursAgo * HOUR;
  return { id, from: 'owner', group: 'owner’s group', expiresAt: sentAt + 24 * HOUR, sentAt,
    controlEndpoint: { host: '100.64.0.7', port: hoursAgo > 5 ? 47626 : 47627, privateRoute: true, reachability: 'unverified' } };
}

test('several invitations from one friend say which is newest and when each was sent', async () => {
  await open([invitation('fresh', 2), invitation('stale', 13)]);
  const card = id => page.locator(`#hosting-request-list li[data-hosting-request="${id}"]`);
  await card('stale').waitFor({ state: 'visible' });
  assert.deepEqual(await page.locator('#hosting-request-list li[data-hosting-request]').evaluateAll(cards => cards.map(c => c.dataset.hostingRequest)), ['fresh', 'stale']);
  assert.match(await card('fresh').textContent(), /Sent 2 h ago/);
  assert.match(await card('stale').textContent(), /Sent 13 h ago/);
  assert.match(await card('fresh').textContent(), /newest/i);
  assert.match(await card('stale').textContent(), /older/i);
});

test('a single invitation shows when it was sent and no older/newest label', async () => {
  await open([invitation('fresh', 0.5)]);
  const card = page.locator('#hosting-request-list li[data-hosting-request="fresh"]');
  await card.waitFor({ state: 'visible' });
  assert.match(await card.textContent(), /Sent 30 min ago/);
  assert.doesNotMatch(await card.textContent(), /newest|older/i);
});

test('accepting a stale invitation removes only that card, in place, and explains what to do next', async () => {
  await open([invitation('fresh', 2), invitation('stale', 13)]);
  const fresh = '#hosting-request-list li[data-hosting-request="fresh"]';
  await page.locator('#hosting-request-list li[data-hosting-request="stale"]').waitFor({ state: 'visible' });
  await page.evaluate(selector => {
    window.freshCard = document.querySelector(selector);
    window.freshButton = window.freshCard.querySelector('[data-account-accept]');
    window.added = [];
    window.listObserver = new MutationObserver(records => { for (const r of records) for (const n of r.addedNodes) window.added.push(n.nodeName + ':' + (n.dataset?.hostingRequest ?? n.textContent)); });
    window.listObserver.observe(document.querySelector('#hosting-request-list'), { childList: true });
  }, fresh);
  await page.locator('#hosting-request-list [data-account-accept="stale"]').click();
  await page.waitForFunction(message => document.querySelector('#hosting-request-feedback').textContent === message, STALE_MESSAGE);
  await page.waitForFunction(() => !document.querySelector('#hosting-request-list li[data-hosting-request="stale"]'));
  const observed = await page.evaluate(selector => ({ retained: document.querySelector(selector) === window.freshCard, button: window.freshCard.querySelector('[data-account-accept]') === window.freshButton, added: window.added }), fresh);
  assert.deepEqual(observed, { retained: true, button: true, added: [] }, 'the remaining invitation is neither rebuilt nor re-animated');
  assert.doesNotMatch(await page.locator(fresh).textContent(), /newest|older/i, 'the label follows the list in place');
  await page.waitForFunction(() => !document.querySelector('#hosting-request-list [data-account-accept="fresh"]').disabled);
  const calls = await page.evaluate(() => window.fixture.calls.map(c => c.method));
  assert.ok(calls.lastIndexOf('accountRequests') > calls.indexOf('accountAccept'), 'the inbox is read again right after the refusal');
});
