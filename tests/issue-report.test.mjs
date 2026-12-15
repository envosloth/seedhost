import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const report = await import('../dist/src/core/issue-report.js').catch(() => null);
const policy = await import('../dist/src/core/ipc-policy.js').catch(() => null);
const renderer = 'file:///C:/seedhost/index.html';
const trusted = { senderId: 7, expectedSenderId: 7, isMainFrame: true };

const sample = {
  types: ['bug', 'mods'],
  title: 'Crash when starting Fabric',
  description: 'It stops at Loading libraries.',
  steps: '1. Open Mossy Hollow\n2. Press Start',
  expected: 'The server stays running.',
  server: 'Fabric 1.21.4',
  extra: 'Started after updating.',
};

test('an issue report opens the GitHub form with every answer prefilled', () => {
  assert.ok(report, 'issue-report core module exists');
  const url = new URL(report.buildIssueReportUrl(sample, { version: '1.0.1', platform: 'win32', arch: 'x64' }));
  assert.equal(url.origin + url.pathname, 'https://github.com/seedhost/seedhost/issues/new');
  assert.equal(url.searchParams.get('template'), 'app_report.yml');
  assert.equal(url.searchParams.get('title'), '[Report]: Crash when starting Fabric');
  assert.equal(url.searchParams.get('types'), 'Bug, Mods & performance');
  assert.equal(url.searchParams.get('version'), '1.0.1');
  assert.equal(url.searchParams.get('os'), 'Windows x64');
  assert.equal(url.searchParams.get('description'), sample.description);
  assert.equal(url.searchParams.get('steps'), sample.steps);
  assert.equal(url.searchParams.get('expected'), sample.expected);
  assert.equal(url.searchParams.get('server'), sample.server);
  assert.equal(url.searchParams.get('extra'), sample.extra);
  assert.equal(url.searchParams.get('labels'), null, 'reports are not pre-labelled for the reporter');
});

test('optional answers are omitted and platform names stay readable', () => {
  assert.ok(report, 'issue-report core module exists');
  const url = new URL(report.buildIssueReportUrl({ ...sample, steps: '', expected: '', server: '', extra: '', types: ['idea'] }, { version: '1.0.2', platform: 'linux', arch: 'x64' }));
  assert.equal(url.searchParams.get('types'), 'Idea or improvement');
  assert.equal(url.searchParams.get('os'), 'Linux x64');
  for (const key of ['steps', 'expected', 'server', 'extra']) assert.equal(url.searchParams.get(key), null, key + ' omitted when empty');
  assert.equal(new URL(report.buildIssueReportUrl({ ...sample, steps: '', expected: '', server: '', extra: '' }, { version: '1.0.1', platform: 'freebsd', arch: 'arm64' })).searchParams.get('os'), 'freebsd arm64');
});

test('a report that would overflow the GitHub URL is refused with a clear message', () => {
  assert.ok(report, 'issue-report core module exists');
  assert.throws(() => report.buildIssueReportUrl({ ...sample, description: 'x'.repeat(6000) }, { version: '1.0.1', platform: 'win32', arch: 'x64' }), /too long/i);
});

test('the repository issue form has fields matching every prefill parameter', async () => {
  const form = await readFile(new URL('../.github/ISSUE_TEMPLATE/app_report.yml', import.meta.url), 'utf8');
  for (const id of ['types', 'version', 'os', 'description', 'steps', 'expected', 'server', 'extra']) {
    assert.match(form, new RegExp(`^\\s*id: ${id}\\s*$`, 'm'), 'app_report.yml contains field id ' + id);
  }
  assert.match(form, /^name: .+/m);
  assert.match(form, /security\/advisories\/new/, 'form points security reports to private reporting');
});

test('openIssueReport IPC accepts only exact, bounded report fields from the trusted renderer', () => {
  assert.ok(policy, 'ipc-policy module exists');
  assert.deepEqual(
    policy.validateCall('openIssueReport', { ...sample, title: '  Crash when starting Fabric  ', description: '  It stops at Loading libraries.  ', steps: '  1. Open Mossy Hollow\n2. Press Start  ', expected: '  The server stays running.  ', server: '  Fabric 1.21.4  ', extra: '  Started after updating.  ' }, renderer, renderer, trusted),
    sample,
  );
  const base = { types: ['bug'], title: 'Crash', description: 'Details', steps: '', expected: '', server: '', extra: '' };
  for (const [label, bad] of [
    ['no types', { ...base, types: [] }],
    ['unknown type', { ...base, types: ['security'] }],
    ['duplicate types', { ...base, types: ['bug', 'bug'] }],
    ['types not array', { ...base, types: 'bug' }],
    ['blank title', { ...base, title: '   ' }],
    ['multiline title', { ...base, title: 'Crash\nmore' }],
    ['title too long', { ...base, title: 'x'.repeat(121) }],
    ['blank description', { ...base, description: '  ' }],
    ['description too long', { ...base, description: 'x'.repeat(4001) }],
    ['steps too long', { ...base, steps: 'x'.repeat(2001) }],
    ['expected too long', { ...base, expected: 'x'.repeat(1001) }],
    ['server too long', { ...base, server: 'x'.repeat(121) }],
    ['server newline', { ...base, server: 'Fabric\n1.21' }],
    ['extra too long', { ...base, extra: 'x'.repeat(2001) }],
    ['control character', { ...base, description: 'bad\u0007text' }],
    ['extra key', { ...base, url: 'https://evil.example' }],
    ['missing key', (() => { const { extra, ...rest } = base; return rest; })()],
  ]) {
    assert.throws(() => policy.validateCall('openIssueReport', bad, renderer, renderer, trusted), /issue report/i, label);
  }
  assert.throws(() => policy.validateCall('openIssueReport', base, renderer, renderer, { ...trusted, isMainFrame: false }), /sender/i);
});

test('main opens the built GitHub URL and preload exposes the method', async () => {
  const main = await readFile(new URL('../apps/desktop/main.ts', import.meta.url), 'utf8');
  const preload = await readFile(new URL('../apps/desktop/preload.cts', import.meta.url), 'utf8');
  assert.match(main, /case 'openIssueReport':[\s\S]{0,500}buildIssueReportUrl\([\s\S]{0,300}shell\.openExternal\(url\)/, 'main builds the URL and opens it externally');
  assert.match(preload, /'openIssueReport'/);
});
