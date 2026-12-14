import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { testRunnerArgs } from '../tools/test-runner-args.mjs';

// Windows CI sometimes stalls a networked test. The run must then fail promptly and name the test, instead of
// sitting silent until the job's 45-minute limit cancels it with no result.
const FIXTURES = {
  'leaks-after-timeout.test.mjs': `import test from 'node:test'; import { createServer } from 'node:net';
test('times out and leaves a listening socket behind', { timeout: 300 }, async () => {
  const server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await new Promise(() => {});
});`,
  'stalls-without-timeout.test.mjs': `import test from 'node:test';
test('never finishes and sets no timeout of its own', async () => { setInterval(() => {}, 1000); await new Promise(() => {}); });`,
  'passes.test.mjs': `import test from 'node:test'; test('passes', () => {});`,
};

async function run(t, names, fileTimeoutMs) {
  const dir = await mkdtemp(path.join(process.env.TMPDIR ?? '/tmp', 'runner-bounds-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const name of names) await writeFile(path.join(dir, name), FIXTURES[name]);
  const child = spawn(process.execPath, [...testRunnerArgs({ fileTimeoutMs }), '--test-reporter=tap', ...names.map(name => path.join(dir, name))], { cwd: dir, env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const code = await new Promise(resolve => {
    const watchdog = setTimeout(() => { child.kill('SIGKILL'); resolve('still running after 30 s'); }, 30000);
    child.on('exit', status => { clearTimeout(watchdog); resolve(status); });
  });
  return { code, output };
}

test('a stalled test fails the run by name instead of holding it open', { timeout: 60000 }, async t => {
  const { code, output } = await run(t, ['leaks-after-timeout.test.mjs', 'stalls-without-timeout.test.mjs', 'passes.test.mjs'], 2000);
  assert.equal(code, 1, output);
  assert.match(output, /not ok \d+ - times out and leaves a listening socket behind/);
  // Node 22 names the stalled file here, Node 24 the stalled test itself; either one says where the run stopped.
  assert.match(output, /not ok \d+ - (never finishes and sets no timeout of its own|\S*stalls-without-timeout\.test\.mjs)/, 'a file whose test never ends is named once the file bound passes');
  assert.match(output, /ok \d+ - passes/);
});

test('a clean run still passes with the same bounds', { timeout: 60000 }, async t => {
  const { code, output } = await run(t, ['passes.test.mjs'], 2000);
  assert.equal(code, 0, output);
});
