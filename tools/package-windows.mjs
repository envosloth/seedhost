import {packager} from '@electron/packager';
import {access,mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {flipFuses,SEEDHOST_FUSES} from './electron-fuses.mjs';
import {PACKAGE_IGNORE,PACKAGE_MUST_NOT_CONTAIN} from './package-ignore.mjs';
const root=process.cwd();
const launcherIcon=path.join(root,'apps','desktop','icon.ico');
// The ICO contains PNGs. Check every size in the PE, not just the loose PNG.
async function verifyWindowsIcon(executable){
  const [ico,exe]=await Promise.all([readFile(launcherIcon),readFile(executable)]);
  const count=ico.readUInt16LE(4);
  assert.ok(count>0,'Launcher icon is empty');
  for(let i=0;i<count;i++){
    const entry=6+i*16, bytes=ico.readUInt32LE(entry+8), start=ico.readUInt32LE(entry+12);
    assert.ok(bytes>0 && start+bytes<=ico.length && exe.includes(ico.subarray(start,start+bytes)),
      `SeedHost.exe is missing the ${ico[entry]||256}px sprout icon`);
  }
}
const p=JSON.parse(await readFile(path.join(root,'package.json'),'utf8'));
await access(path.join(root,p.main));
await mkdir(path.join(root,'release'),{recursive:true});
const out=await mkdtemp(path.join(root,'release','alpha-'));
console.log('Packaging a local unsigned Windows alpha. This is not a release approval or Minecraft verification.');
const directories=await packager({dir:root,name:'SeedHost',platform:'win32',arch:'x64',out,
  asar:false,prune:true,overwrite:false,tmpdir:process.env.TMPDIR||out,
  ignore:PACKAGE_IGNORE,
  // The exe keeps its SeedHost.exe name; Windows shows the Seed Hosting product name and seed icon.
  icon:launcherIcon,
  win32metadata:{ProductName:'Seed Hosting',FileDescription:'Seed Hosting — Minecraft servers you share with friends (alpha)','requested-execution-level':'asInvoker'},
});
assert.equal(directories.length,1);
const directory=directories[0],executable=path.join(directory,'SeedHost.exe');
await access(executable);
// Code signing (SignPath, later) must run after this, since flipping fuses changes the exe.
const fuses=await flipFuses(executable,SEEDHOST_FUSES);
console.log('ELECTRON_FUSES='+JSON.stringify(fuses));
await verifyWindowsIcon(executable);
const bundled=path.join(directory,'resources','app');
await assert.rejects(access(path.join(bundled,'SeedHost-win32-x64')),{code:'ENOENT'});
for(const f of [p.main,'apps/desktop/index.html','apps/desktop/renderer.js','apps/desktop/icon.png','node_modules/selfsigned/index.js'])await access(path.join(bundled,f));
for(const f of PACKAGE_MUST_NOT_CONTAIN)await assert.rejects(access(path.join(bundled,f)),{code:'ENOENT'});
const manifest={version:p.version,directory,executable,unsigned:true,verification:'packaging/file checks only; run visible desktop-handoff-check against this exact executable'};
const manifestPath=path.join(out,'package-manifest.json');await writeFile(manifestPath,JSON.stringify(manifest,null,2));
console.log('PACKAGE_DIRECTORY='+directory);console.log('PACKAGE_EXECUTABLE='+executable);console.log('PACKAGE_MANIFEST='+manifestPath);
