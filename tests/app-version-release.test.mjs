import test from 'node:test';
import assert from 'node:assert/strict';
import { GROUP_MIN_LABEL, GROUP_MIN_VERSION, tooOldForGroups } from '../dist/src/core/app-version.js';

// Groups need 0.9.0 since "keep this group online": an 0.8.2 PC would host without opening its tunnels to the group's
// address (docs/always-on.md). 0.9.0 test builds count as 0.9.0; 0.8.x and older are "too old".
test('hosting groups need 0.9.0 or newer', () => {
  assert.equal(GROUP_MIN_VERSION, '0.9.0');
  assert.equal(GROUP_MIN_LABEL, '0.9.0');
  for (const version of ['0.9.0-test.3', '0.9.0-alpha', '0.9.1-alpha', '1.0.0'])
    assert.equal(tooOldForGroups(version), false, `${version} is new enough`);
  for (const version of [null, '0.8.2-alpha', '0.8.1-alpha', '0.8.0-alpha', '0.7.2-alpha'])
    assert.equal(tooOldForGroups(version), true, `${version} is too old`);
});
