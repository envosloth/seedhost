import test from 'node:test';
import assert from 'node:assert/strict';
import { GROUP_MIN_LABEL, GROUP_MIN_VERSION, tooOldForGroups } from '../dist/src/core/app-version.js';

// The first public release with version reporting and cross-network joins is 0.8.2-alpha (the 0.9.0-test builds
// were its previews). Its own version, and every later one, must count as new enough for hosting groups;
// 0.8.1 and older never report a version and stay "too old".
test('the 0.8.2-alpha release counts as new enough for hosting groups', () => {
  assert.equal(GROUP_MIN_VERSION, '0.8.2');
  assert.equal(GROUP_MIN_LABEL, '0.8.2');
  for (const version of ['0.8.2-alpha', '0.8.2', '0.8.3-alpha', '0.9.0-test.3', '0.9.0-alpha', '1.0.0'])
    assert.equal(tooOldForGroups(version), false, `${version} is new enough`);
  for (const version of [null, '0.8.1-alpha', '0.8.0-alpha', '0.7.2-alpha'])
    assert.equal(tooOldForGroups(version), true, `${version} is too old`);
});
