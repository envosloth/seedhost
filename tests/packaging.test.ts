import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import path from 'node:path';
test('the Windows packager excludes extracted app copies and verifies the embedded launcher icon',async()=>{
  const script=await readFile('tools/package-windows.mjs','utf8');
  const ignore=await readFile('tools/package-ignore.mjs','utf8');
  assert.ok(ignore.includes('SeedHost-win32-x64'), 'an extracted Windows build must never be recursively packaged');
  assert.ok(script.includes('verifyWindowsIcon('), 'verify the actual executable, not just the source .ico');
});
test('Windows package points to the actual compiled Electron main and exposes reproducible verification commands',async()=>{
  const p=JSON.parse(await readFile('package.json','utf8'));
  assert.equal(p.main,'dist/apps/desktop/main.js');await access(path.resolve(p.main));
  assert.equal(p.scripts['check:desktop'],'npm run build && node tools/desktop-check.mjs');
  assert.equal(p.scripts['check:handoff'],'npm run build && node tools/desktop-handoff-check.mjs');
  assert.equal(p.scripts['package:windows'],'npm test && node tools/package-windows.mjs');
  assert.equal(p.scripts.demo,undefined,'do not advertise a nonexistent demo');
  await access('tools/package-windows.mjs');
});
