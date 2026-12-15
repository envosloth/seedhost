// Runs the real Linux packaged-update apply script against throwaway folders. A failed apply must relaunch the app
// with --update-failed, never with --updated (which shows "Updated to vX").
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { APPLY_LINUX_UPDATE_SCRIPT } from '../dist/src/core/updater.js';

const scratch = process.env.TMPDIR || path.resolve('.test-data');
const linux = process.platform === 'linux';

async function runApply(t, { stageApp = true, rsync }) {
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(path.join(scratch, 'apply-linux-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'staged'), target = path.join(root, 'installed'), bin = path.join(root, 'bin');
  const argsFile = path.join(root, 'relaunch-args.txt');
  await mkdir(source); await mkdir(target); await mkdir(bin);
  if (stageApp) await writeFile(path.join(source, 'SeedHost'), '#!/bin/sh\nexit 0\n');
  // The relaunched "app" records its arguments and stays up long enough to count as started.
  const exe = path.join(root, 'fake-seedhost.sh');
  await writeFile(exe, `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > '${argsFile}'\nsleep 3\n`);
  await chmod(exe, 0o755);
  await writeFile(path.join(bin, 'rsync'), rsync);
  await chmod(path.join(bin, 'rsync'), 0o755);
  const script = path.join(root, 'apply.sh');
  await writeFile(script, APPLY_LINUX_UPDATE_SCRIPT, { mode: 0o755 });
  const code = await new Promise((resolve, reject) => {
    // A pid that has already exited, so the script does not wait for the app.
    const child = spawn('bash', [script, '999999', source, target, exe, '', '', exe], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: root }, stdio: 'ignore',
    });
    child.on('error', reject); child.on('exit', resolve);
  });
  let args = '';
  for (let i = 0; i < 40 && !args; i++) { args = await readFile(argsFile, 'utf8').catch(() => ''); if (!args) await new Promise(r => setTimeout(r, 100)); }
  return { code, args: args.split('\n').filter(Boolean) };
}

const okRsync = '#!/usr/bin/env bash\nsrc="${@: -2:1}"; dst="${@: -1}"; cp -a "$src." "$dst"\n';
const failingRsync = '#!/usr/bin/env bash\necho "rsync: write failed: No space left on device" >&2\nexit 23\n';

test('a Linux update whose copy fails relaunches with --update-failed, not --updated', { skip: !linux, timeout: 60000 }, async (t) => {
  const { code, args } = await runApply(t, { rsync: failingRsync });
  assert.notEqual(code, 0);
  assert.ok(args.includes('--update-failed'), `relaunch args: ${args.join(' ')}`);
  assert.ok(!args.includes('--updated'), 'a failed apply must not tell the user the update worked');
});

test('a Linux update missing its app file relaunches with --update-failed', { skip: !linux, timeout: 60000 }, async (t) => {
  const { code, args } = await runApply(t, { stageApp: false, rsync: okRsync });
  assert.notEqual(code, 0);
  assert.ok(args.includes('--update-failed'));
  assert.ok(!args.includes('--updated'));
});

test('a Linux update that applies cleanly still relaunches with --updated', { skip: !linux, timeout: 60000 }, async (t) => {
  const { code, args } = await runApply(t, { rsync: okRsync });
  assert.equal(code, 0);
  assert.ok(args.includes('--updated'));
  assert.ok(!args.includes('--update-failed'));
});
