import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { launch, context } from '../tools/desktop-feature-qa-check.mjs';

async function open(t, size = [1000, 700], theme = 'dark') {
  const root = await mkdtemp(path.join(process.env.TMPDIR, 'issue-report-'));
  const { app, page, errors } = await launch(root);
  t.after(async () => { await app.close(); assert.deepEqual(errors, []); });
  const qa = context({ app, page, root, size, theme });
  await qa.reset();
  return { page, qa };
}

async function openReport(page) {
  await page.locator('#settings-tab').click();
  await page.locator('#settings-cat-help').click();
  await page.locator('#open-issue-report').click();
  const dialog = page.locator('#issue-report-dialog');
  await dialog.waitFor({ state: 'visible' });
  return dialog;
}

test('Report an issue lives in Settings → Help and opens a clean form from the command palette too', async t => {
  const { page } = await open(t);
  await page.locator('#settings-tab').click();
  assert.equal(await page.locator('#settings-cat-help').isVisible(), true);
  await page.locator('#settings-cat-help').click();
  assert.equal(await page.locator('#settings-help').isVisible(), true);
  assert.equal(await page.locator('#settings-savebar').isHidden(), true, 'Help does not show the settings save bar');
  await page.locator('#open-issue-report').click();
  const dialog = page.locator('#issue-report-dialog');
  await dialog.waitFor({ state: 'visible' });
  assert.equal((await page.locator('#issue-report-dialog h2').innerText()).trim(), 'Report an issue');
  const values = await page.locator('#issue-report-form input[name="issue-type"]').evaluateAll(els => els.map(el => el.value));
  assert.deepEqual(values, ['bug', 'crash', 'setup', 'hosting', 'mods', 'address', 'idea', 'other'], 'issue types are checkboxes with stable values');
  assert.equal(await page.locator('#issue-report-form input[name="issue-type"]:checked').count(), 0, 'nothing is preselected');
  const first = await page.evaluate(() => document.activeElement?.id);
  assert.equal(first, 'issue-type-bug', 'focus starts on the first issue type');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });

  await page.locator('#command-open').click();
  await page.locator('#command-input').fill('report issue');
  await page.locator('.palette-item', { hasText: 'Report an issue' }).first().click();
  await dialog.waitFor({ state: 'visible' });
  await page.locator('#issue-report-cancel').click();
  await dialog.waitFor({ state: 'hidden' });
});

test('a report checks the issue type, validates the description, and sends exact fields to GitHub', async t => {
  const { page, qa } = await open(t);
  await page.evaluate(() => window.dashboardFixture.set({ responses: { openIssueReport: { value: { opened: true } } } }));
  await openReport(page);
  const dialog = page.locator('#issue-report-dialog');
  const feedback = page.locator('#issue-report-feedback');
  const submit = page.locator('#issue-report-submit');

  await submit.click();
  assert.match(await feedback.innerText(), /choose at least one issue type/i);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'issue-type-bug');

  await page.locator('#issue-type-bug').check();
  await page.locator('#issue-type-mods').check();
  assert.equal(await page.locator('#issue-types').getAttribute('data-invalid'), null, 'choosing a type clears the type error');
  await submit.click();
  assert.match(await feedback.innerText(), /short title/i);
  assert.equal(await page.locator('#issue-report-summary').getAttribute('aria-invalid'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'issue-report-summary');

  await page.locator('#issue-report-summary').fill('Crash when starting Fabric');
  await submit.click();
  assert.match(await feedback.innerText(), /describe what happened/i);
  assert.equal(await page.locator('#issue-report-description').getAttribute('aria-invalid'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'issue-report-description');

  await page.locator('#issue-report-description').fill('It stops at Loading libraries.');
  await page.locator('#issue-report-steps').fill('1. Open Mossy Hollow\n2. Press Start');
  await page.locator('#issue-report-expected').fill('The server stays running.');
  await page.locator('#issue-report-server').fill('Fabric 1.21.4');
  await page.locator('#issue-report-extra').fill('Started after updating.');
  await submit.click();
  await page.waitForFunction(() => document.querySelector('#issue-report-feedback').textContent.includes('GitHub opened'));

  const calls = await qa.calls('openIssueReport');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].payload, {
    types: ['bug', 'mods'],
    title: 'Crash when starting Fabric',
    description: 'It stops at Loading libraries.',
    steps: '1. Open Mossy Hollow\n2. Press Start',
    expected: 'The server stays running.',
    server: 'Fabric 1.21.4',
    extra: 'Started after updating.',
  });
  assert.match(await feedback.innerText(), /review/i);
  assert.equal(await dialog.isVisible(), true, 'the dialog stays open while the person reviews GitHub');
  assert.equal(await page.locator('#issue-report-submit').isEnabled(), true);
  assert.equal(await page.locator('#issue-report-form').getAttribute('aria-busy'), 'false');
  await page.locator('#issue-report-close').click();
  await dialog.waitFor({ state: 'hidden' });
});

test('a GitHub opening failure is shown inline and keeps the report for another try', async t => {
  const { page, qa } = await open(t);
  await page.evaluate(() => window.dashboardFixture.set({ responses: { openIssueReport: { error: 'This report is too long to open on GitHub. Shorten it and try again.' } } }));
  await openReport(page);
  await page.locator('#issue-type-bug').check();
  await page.locator('#issue-report-summary').fill('Crash on start');
  await page.locator('#issue-report-description').fill('It stops at Loading libraries.');
  await page.locator('#issue-report-submit').click();
  await page.waitForFunction(() => /too long/i.test(document.querySelector('#issue-report-feedback').textContent));
  const feedback = page.locator('#issue-report-feedback');
  assert.equal(await feedback.getAttribute('data-tone'), 'error');
  assert.equal(await page.locator('#issue-report-dialog').isVisible(), true);
  assert.equal(await page.locator('#issue-report-summary').inputValue(), 'Crash on start', 'answers are kept for another attempt');
  assert.equal((await qa.calls('openIssueReport')).length, 1);
  await page.locator('#issue-report-submit').click();
  await page.waitForFunction(() => document.querySelector('#issue-report-feedback').textContent.includes('too long'));
  assert.equal((await qa.calls('openIssueReport')).length, 2, 'retry works');
});
