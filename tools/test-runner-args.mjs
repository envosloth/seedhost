/**
 * Arguments for node's test runner, shared by tools/run-tests.mjs and the test that checks them.
 *
 * Windows CI sometimes stalls a networked test. Without bounds that hangs the whole run silently until the job's
 * 45-minute limit cancels it, with no test named. These bounds only add limits; nothing that failed before passes:
 * - --test-force-exit ends a test file once all its tests have finished, so a socket left open by a test that
 *   already failed (for example by its own timeout) cannot keep the file, and the run, open forever.
 * - --test-timeout bounds each test file as a whole (that is how node's runner applies it to files). The default
 *   is longer than the entire Windows CI run (about 13 minutes), so it only ever ends a file that has stalled.
 */
export function testRunnerArgs({ fileTimeoutMs = 15 * 60 * 1000 } = {}) {
  return ['--test', '--test-concurrency=2', `--test-timeout=${fileTimeoutMs}`, '--test-force-exit'];
}
