import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {launch,context} from '../tools/desktop-feature-qa-check.mjs';

test('Guide asks before grouping and invites both existing and newly accepted friends',async t=>{
  const root=await mkdtemp(path.join(process.env.TMPDIR,'guide095-'));
  const {app,page,errors}=await launch(root);
  t.after(async()=>{app.process().kill();await app.close().catch(()=>{});});
  const qa=context({app,page,root,size:[1000,700],theme:'dark'});
  page.setDefaultTimeout(5500);
  await qa.reset(f=>{f.state.relay=null;f.state.server.group=null;f.accountStatus={configured:true,signedIn:true,online:true,username:'angel',detail:'Signed in'};f.accountFriends=[{username:'alice',since:1720000000000}];});
  await page.click('#nav-setup');await page.click('[data-setup-step="friends"]');
  assert.ok(await page.isVisible('#setup-create-group'));
  assert.equal(await page.isVisible('#setup-friend-username'),false);
  await page.evaluate(()=>{window.guideCues=[];const sounds=window.seedSounds;window.seedSounds={...sounds,action:name=>{window.guideCues.push(name);return sounds.action(name);}};});
  await page.click('#setup-create-group');
  await page.click('#setup-invites button');
  await page.waitForFunction(()=>window.dashboardFixture.read().hostInvites?.includes('alice'));
  await page.fill('#setup-friend-username','bobby');await page.click('#setup-friend-send');
  await page.waitForFunction(()=>document.querySelector('#setup-friend-feedback').textContent.includes('accept'));
  await page.evaluate(()=>{const f=window.dashboardFixture.read();f.accountFriends.push({username:'bobby',since:1720000000001});window.dashboardFixture.set(f);window.dispatchEvent(new Event('seedhost-account-changed'));});
  await page.waitForFunction(()=>window.dashboardFixture.read().hostInvites?.includes('bobby'));
  assert.deepEqual(await page.evaluate(()=>window.dashboardFixture.read().hostInvites),['alice','bobby']);
  assert.deepEqual(await page.evaluate(()=>window.guideCues.filter(name=>['accountStartGroup','accountSend'].includes(name))),['accountStartGroup','accountSend'],'only confirmed, user-initiated actions play a cue, not the queued invite');
  await page.screenshot({path:path.join(process.env.TMPDIR,'guide095.png')});
  assert.deepEqual(errors,[]);
});

test('Automation presets expose only relevant controls and save a welcome rule',async t=>{
 const root=await mkdtemp(path.join(process.env.TMPDIR,'auto-ui-'));
 const {app,page,errors}=await launch(root); t.after(async()=>{app.process().kill();await app.close().catch(()=>{});});
 page.setDefaultTimeout(5500);
 const qa=context({app,page,root,size:[1440,900],theme:'light'});await qa.reset();await qa.open();await qa.tab('scheduler-tab');
 assert.ok(await page.isVisible('#auto-presets'));
 await page.click('[data-preset="welcome"]');
 assert.equal(await page.isVisible('#schedule-interval'),false);
 await page.fill('#schedule-command','Welcome {player}!');await page.check('#schedule-first');await page.click('#schedule-save');
 await page.waitForFunction(()=>window.dashboardFixture.read().dashboard.alpha.schedules.some(s=>s.action==='welcome'&&s.firstOnly));
 await page.click('[data-preset="restart"]');assert.equal(await page.inputValue('#schedule-daily-time'),'04:00');
 await page.screenshot({path:path.join(process.env.TMPDIR,'automation095.png')});assert.deepEqual(errors,[]);
});
