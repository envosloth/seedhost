import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const workflowsDir = '.github/workflows';
const pinned = /^[^@\s]+@[0-9a-f]{40}$/;

test('every third-party action in GitHub workflows is pinned to a full commit SHA', async () => {
  const files = (await readdir(workflowsDir)).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));
  assert.ok(files.length > 0, 'expected workflow files');
  for (const file of files) {
    const source = await readFile(path.join(workflowsDir, file), 'utf8');
    const lines = source.split('\n');
    let usesCount = 0;
    lines.forEach((raw, index) => {
      const line = raw.replace(/#.*$/, '');
      const match = line.match(/^\s*(?:-\s+)?uses:\s*['"]?([^'"\s]+)['"]?\s*$/);
      if (!match) return;
      const ref = match[1];
      if (ref.startsWith('./')) return;
      usesCount += 1;
      assert.match(ref, pinned, `${file}:${index + 1} action ${ref} is not pinned to a 40-hex commit SHA`);
    });
    assert.ok(usesCount > 0, `expected action references in ${file}`);
  }
});

test('the release workflow marks only -beta style tags as pre-releases, so v1.0.0 and later publish as full releases', async () => {
  const yml = await readFile(path.join(workflowsDir, 'release.yml'), 'utf8');
  const create = yml.split('\n').find(line => line.includes('gh release create')) ?? '';
  assert.ok(create, 'the workflow creates the release');
  assert.doesNotMatch(create, /--prerelease/, 'a plain --prerelease marks every tag, v1.0.0 included, as a pre-release');
  assert.match(yml, /case "\$TAG" in\s*\*-\*\)\s*flags\+=\(--prerelease\)/);
});
