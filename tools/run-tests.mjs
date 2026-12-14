import { mkdir, readdir, readFile, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testRunnerArgs } from './test-runner-args.mjs';

const coreOnly = process.argv.includes('--core');
const GUI_TEST_PATTERN = /\bplaywright\b|from\s+['"]electron['"]|require\(\s*['"]electron['"]\s*\)|dashboard-fixture|ui-renderer-fixture|desktop-test-setup|tools\/desktop-[a-z-]+-check\.mjs/;

async function selectFiles(dirUrl, suffix) {
  const entries = (await readdir(dirUrl)).filter((f) => f.endsWith(suffix)).sort();
  const paths = entries.map((f) => fileURLToPath(new URL(f, dirUrl)));
  if (!coreOnly) return paths;
  const headless = [];
  for (const filePath of paths) {
    const source = await readFile(filePath, 'utf8');
    if (!GUI_TEST_PATTERN.test(source)) headless.push(filePath);
  }
  return headless;
}

const files = await selectFiles(new URL('../dist/tests/', import.meta.url), '.test.js');
if (!files.length) throw new Error('No test files found');
const extraFiles = await selectFiles(new URL('../tests/', import.meta.url), '.test.mjs');

// Ensure tests always have an isolated disposable scratch directory even when TMPDIR is unset (e.g. Windows/CI).
// Canonicalize via realpath so Windows 8.3 short paths (such as C:\Users\RUNNER~1\... on GitHub Actions) match realpath() checks.
const env = { ...process.env };
if (!env.TMPDIR) {
  const fallbackScratch = path.join(os.tmpdir(), 'seedhost-test-scratch');
  await mkdir(fallbackScratch, { recursive: true });
  env.TMPDIR = await realpath(fallbackScratch);
} else if (process.platform === 'win32' && /~\d+(?:[\\/]|$)/.test(env.TMPDIR)) {
  env.TMPDIR = await realpath(env.TMPDIR).catch(() => env.TMPDIR);
}

// Headed Electron and real TLS/process fixtures share one host; leave CPU/I/O headroom.
// Bound worker count rather than relaxing product deadlines or skipping expensive suites.
const child = spawn(
  process.execPath,
  [...testRunnerArgs(), ...files, ...extraFiles],
  { stdio: 'inherit', env },
);
child.on('error', (e) => {
  console.error(e);
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
