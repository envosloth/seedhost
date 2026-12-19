import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {chromium} from 'playwright';
// The Friends page redesign, in the real renderer (index.html + every renderer script) with a TEST-ONLY bridge.
// Three areas, top to bottom: Requests & invites (only when something waits), Your hosting groups (one card per real
// group; a closed group can only be removed), Friends (online dots, Invite to group / Remove in a "…" menu).
let browser,page;
const A='a'.repeat(64),CLOVER='c'.repeat(64),OLD='d'.repeat(64),MINE='e'.repeat(64);
before(async()=>{browser=await chromium.launch({headless:false});});
after(async()=>{await browser?.close();});
async function reset(setup={}){
 await page?.close();page=await browser.newPage({viewport:{width:1200,height:860}});page.setDefaultTimeout(6000);
 await page.addInitScript(setup=>{
  const server={id:'alpha',name:'Mossy Hollow',state:'offline',profile:{executable:'java',args:['server.jar']},ownership:{state:'owned',owner:'a'.repeat(64)},mods:{server:[],client:[]}};
  const f=window.fixture={calls:[],alerts:[],groups:[],checked:undefined,presence:{supported:true,online:[]},accountStatus:{configured:true,signedIn:true,online:true,username:'pugsy',detail:'Signed in'},
   accountRequests:[],accountFriendRequests:[],accountFriends:[],
   state:{deviceId:'a'.repeat(64),server,servers:[{id:server.id,name:server.name,active:true,state:'offline'}],peers:[],pendingGroups:[],settings:{},logs:[],relay:null,onboarding:{version:1,step:'ready',dismissed:true,completed:true,skipped:[],draft:{}},gateway:{enabled:false}},...setup};
  const clone=v=>v===undefined?undefined:JSON.parse(JSON.stringify(v));
  window.seedhost={onEvent:listener=>{f.listener=listener;return()=>{};},call:async(method,payload)=>{
   f.calls.push({method,payload:clone(payload)});
   switch(method){
    case 'getState':return clone(f.state);
    case 'listHostingGroups':return clone(f.groups);
    case 'checkHostingGroups':return clone(f.checked);
    case 'accountStatus':return clone(f.accountStatus);
    case 'accountRequests':return clone(f.accountRequests);
    case 'accountFriends':return clone(f.accountFriends);
    case 'accountFriendRequests':return clone(f.accountFriendRequests);
    case 'accountFriendPresence':return clone(f.presence);
    case 'notify':return {level:'important',duplicate:false,shown:false,sound:true};
    case 'friendAlerts':f.alerts.push(clone(payload));return {count:payload.count,notified:false};
    case 'accountFriendAccept':{const r=f.accountFriendRequests.find(q=>q.id===payload.id);f.accountFriendRequests=f.accountFriendRequests.filter(q=>q.id!==payload.id);f.accountFriends=[...f.accountFriends,{username:r.from,since:1720000000000}];return {added:true,username:r.from};}
    case 'accountFriendDecline':f.accountFriendRequests=f.accountFriendRequests.filter(q=>q.id!==payload.id);return {declined:true,id:payload.id};
    case 'accountFriendRemove':f.accountFriends=f.accountFriends.filter(q=>q.username!==payload.username);return {removed:true,username:payload.username};
    case 'accountDecline':f.accountRequests=f.accountRequests.filter(q=>q.id!==payload.id);return {declined:true,id:payload.id};
    case 'accountSend':return {username:payload.username,group:payload.fingerprint,friendVersion:'0.9.0',versionWarning:null};
    case 'leaveGroup':f.groups=f.groups.filter(g=>g.fingerprint!==payload.fingerprint);if(f.checked)f.checked=f.checked.filter(g=>g.fingerprint!==payload.fingerprint);return {left:true,serverId:payload.id,fingerprint:payload.fingerprint,deleted:false};
    case 'listSnapshots':return [];
    case 'listFriends':return {members:[],custody:'unknown',holder:null};
   }
   return undefined;
  }};
 },setup);
 await page.goto('file:///'+path.resolve('apps/desktop/index.html').replaceAll('\\','/'));
 await page.waitForFunction(()=>document.querySelector('#splash').hidden);
 await page.waitForFunction(()=>document.querySelector('#account-heading').textContent==='@pugsy');
}
const set=value=>page.evaluate(value=>{Object.assign(window.fixture,value);window.dispatchEvent(new Event('seedhost-account-changed'));},value);
const group=(fingerprint,name,extra={})=>({fingerprint,name,serverId:null,serverName:null,pending:true,localAuthority:false,closed:false,...extra});
const friendsPage=async()=>{await page.locator('#friends-tab').click();await page.waitForFunction(()=>!document.querySelector('#friends-panel').hidden);};

test('the same group listed twice by the app shows once (one card per real group)',async()=>{
 await reset({groups:[group(CLOVER,'envo_sloth’s group'),group(CLOVER,'envo_sloth’s group')]});
 await friendsPage();
 await page.locator(`[data-hosting-group="${CLOVER}"]`).first().waitFor();
 assert.equal(await page.locator('#hosting-group-list [data-hosting-group]').count(),1);
 assert.equal(await page.locator('#hosting-group-list').getByRole('button',{name:'Start server'}).count(),1);
});

test('a group its owner closed is shown as closed with Remove only, never Start server',async()=>{
 const open=group(CLOVER,'envo_sloth’s group'),old=group(OLD,'envo_sloth’s group');
 await reset({groups:[old,open],checked:[{...old,closed:true,reachable:true,members:[]},{...open,reachable:true,members:[{name:'envo_sloth',you:false,owner:true},{name:'pugsy',you:true,owner:false}]}],presence:{supported:true,online:['envo_sloth']}});
 await friendsPage();
 const closed=page.locator(`[data-hosting-group="${OLD}"]`);
 await closed.locator('.group-pill',{hasText:'Closed'}).waitFor();
 assert.equal(await closed.getAttribute('data-group-state'),'closed');
 assert.equal(await closed.getByRole('button',{name:/start/i}).count(),0,'a closed group can never be started');
 assert.match(await closed.textContent(),/closed this group/i);
 const live=page.locator(`[data-hosting-group="${CLOVER}"]`);
 assert.equal(await live.locator('.button').first().textContent(),'Start server','the real group keeps its one primary action');
 // Members with online dots: the owner is online, "you" are always online here.
 await live.locator('.group-member').first().waitFor();
 assert.deepEqual(await live.locator('.group-member').evaluateAll(nodes=>nodes.map(n=>[n.querySelector('.group-member-name').textContent,n.querySelector('.presence')?.dataset.online??null])),[['envo_sloth','true'],['pugsy (you)','true']]);
 // The closed one goes away with one click; the app finishes the leave with the group's own PC.
 await closed.getByRole('button',{name:'Remove from list'}).click();
 await page.waitForFunction(fp=>!document.querySelector(`[data-hosting-group="${fp}"]`),OLD);
 assert.deepEqual((await page.evaluate(()=>window.fixture.calls)).filter(c=>c.method==='leaveGroup').map(c=>c.payload),[{id:null,fingerprint:OLD}]);
 assert.equal(await page.locator('#hosting-group-list [data-hosting-group]').count(),1);
});

test('a group that can’t be reached offers Check again instead of a Start that would fail',async()=>{
 const open=group(CLOVER,'envo_sloth’s group'),away=group(OLD,'Old group');
 await reset({groups:[away,open],checked:[{...away,reachable:false,members:[]},{...open,reachable:true,members:[{name:'envo_sloth',you:false,owner:true},{name:'pugsy',you:true,owner:false}]}]});
 await friendsPage();
 const card=page.locator(`[data-hosting-group="${OLD}"]`);
 await card.locator('.group-note').waitFor();
 assert.equal(await card.getByRole('button',{name:/start/i}).count(),0,'only one group offers Start server');
 assert.equal(await page.locator('#hosting-group-list').getByRole('button',{name:'Start server'}).count(),1);
 const again=card.getByRole('button',{name:'Check again'});
 const checksBefore=(await page.evaluate(()=>window.fixture.calls)).filter(c=>c.method==='checkHostingGroups').length;
 await page.evaluate(([fp,open])=>{window.fixture.checked=[{...window.fixture.groups.find(g=>g.fingerprint===fp),reachable:true,members:[]},open];},[OLD,{...open,reachable:true,members:[]}]);
 await again.click();
 await card.getByRole('button',{name:'Start server'}).waitFor();
 assert.ok((await page.evaluate(()=>window.fixture.calls)).filter(c=>c.method==='checkHostingGroups').length>checksBefore);
});

test('three areas top to bottom; Requests & invites appears only when something waits',async()=>{
 await reset({accountFriends:[{username:'envo_sloth',since:1720000000000}]});
 await friendsPage();
 assert.equal(await page.locator('#friends-inbox').isVisible(),false,'nothing waiting: no empty inbox');
 const order=await page.evaluate(()=>['#account-card','#friends-inbox','#hosting-groups-card','#friends-list-card'].map(s=>document.querySelector(s)).map(n=>[...n.parentElement.children].indexOf(n)));
 assert.deepEqual(order,[...order].sort((a,b)=>a-b),'account, inbox, groups, friends in that order');
 assert.ok(await page.locator('#friend-add-form').isVisible(),'Add friend sits in the Friends area');
 assert.ok(await page.evaluate(()=>document.querySelector('#friends-list-card').contains(document.querySelector('#friend-add-form'))));
 await set({accountFriendRequests:[{id:'11111111-1111-4111-8111-111111111111',from:'dave_digs',expiresAt:Date.now()+3600000}]});
 await page.locator('#friends-inbox').waitFor({state:'visible'});
 assert.equal((await page.locator('#friend-request-list li[data-friend-request] .inbox-title').textContent()).trim(),'@dave_digs wants to be friends');
 const accept=page.locator('#friend-request-list [data-friend-accept]');
 assert.ok((await accept.boundingBox()).height>=34,'a big Accept button');
 assert.match(await accept.getAttribute('class'),/button-primary/);
 await accept.click();
 await page.locator('#account-friends-feedback').filter({hasText:'are now friends'}).waitFor();
 await page.locator('#friends-inbox').waitFor({state:'hidden'});
 await set({accountRequests:[{id:'invite-1',from:'envo_sloth',group:'Clover Springs',controlEndpoint:{host:'192.168.1.5',port:8443}}]});
 await page.locator('#friends-inbox').waitFor({state:'visible'});
 assert.equal((await page.locator('#hosting-request-list li[data-hosting-request] .inbox-title').textContent()).trim(),'@envo_sloth invited you to their hosting group “Clover Springs”');
 assert.doesNotMatch(await page.locator('#friends-panel').evaluate(n=>n.innerText),/relay|fingerprint|custody/i,'no jargon on the page');
});

test('the Friends sidebar badge counts what is waiting and clears only when it is handled',async()=>{
 await reset({accountFriendRequests:[{id:'11111111-1111-4111-8111-111111111111',from:'dave_digs',expiresAt:Date.now()+3600000}],accountRequests:[{id:'invite-1',from:'envo_sloth',group:'Clover Springs',controlEndpoint:{host:'192.168.1.5',port:8443}}]});
 const badge=page.locator('#nav-requests-count');
 await badge.waitFor({state:'visible'});
 assert.equal(await badge.textContent(),'2');
 assert.match(await page.locator('#friends-tab').getAttribute('aria-label'),/Friends, 2 waiting/);
 await page.screenshot({path:path.join(process.env.TMPDIR,'seedhost-friends-sidebar-badge.png'),clip:{x:0,y:0,width:300,height:260}});
 await friendsPage();await page.waitForTimeout(300);
 assert.equal(await badge.textContent(),'2','looking at the page does not clear it');
 await page.locator('#friend-request-list [data-friend-decline]').click();
 await page.waitForFunction(()=>document.querySelector('#nav-requests-count').textContent==='1');
 await page.locator('#hosting-request-list [data-account-decline]').click();
 await badge.waitFor({state:'hidden'});
 const alerts=await page.evaluate(()=>window.fixture.alerts);
 assert.deepEqual(alerts.at(-1),{count:0,alert:null},'the tray and taskbar are told everything was handled');
});

test('a new request plays the sound, shows a persistent banner and asks the app for a Windows notification',async()=>{
 await reset({accountFriends:[{username:'envo_sloth',since:1720000000000}]});
 await page.waitForFunction(()=>window.fixture.alerts.length>0);
 assert.deepEqual(await page.evaluate(()=>window.fixture.alerts[0]),{count:0,alert:null},'the first look is a quiet baseline');
 await page.evaluate(()=>{window.__cues=[];window.seedSounds={...window.seedSounds,notify:()=>{window.__cues.push('notify');return true;}};});
 await set({accountRequests:[{id:'invite-2',from:'envo_sloth',group:'Clover Springs',controlEndpoint:{host:'192.168.1.5',port:8443}}]});
 await page.locator('#notify-banner',{hasText:'@envo_sloth sent a hosting invitation to “Clover Springs”'}).waitFor();
 await page.waitForFunction(()=>window.__cues.length===1);
 assert.deepEqual(await page.evaluate(()=>window.fixture.calls.filter(c=>c.method==='notify').map(c=>[c.payload.key,c.payload.destination])),[['group-invite:invite-2','hosting']]);
 await page.waitForFunction(()=>window.fixture.alerts.some(a=>a.alert));
 assert.deepEqual(await page.evaluate(()=>window.fixture.alerts.find(a=>a.alert)),{count:1,alert:{kind:'hosting',from:'envo_sloth',group:'Clover Springs'}});
 assert.deepEqual(await page.evaluate(()=>window.__cues),['notify']);
 // The same invitation on the next poll is not announced again.
 const before=await page.evaluate(()=>window.fixture.alerts.filter(a=>a.alert).length);
 await set({});await page.waitForTimeout(300);
 assert.deepEqual(await page.evaluate(()=>window.__cues),['notify']);
 assert.equal(await page.evaluate(()=>window.fixture.alerts.filter(a=>a.alert).length),before);
 await set({accountFriendRequests:[{id:'22222222-2222-4222-8222-222222222222',from:'dave_digs',expiresAt:Date.now()+3600000}]});
 await page.waitForFunction(()=>window.fixture.alerts.some(a=>a.alert?.kind==='friend'));
 assert.deepEqual(await page.evaluate(()=>window.fixture.alerts.find(a=>a.alert?.kind==='friend')),{count:2,alert:{kind:'friend',from:'dave_digs'}});
});

test('clicking the Windows notification opens Friends at the invitation',async()=>{
 await reset({accountRequests:[{id:'invite-1',from:'envo_sloth',group:'Clover Springs',controlEndpoint:{host:'192.168.1.5',port:8443}}]});
 await page.locator('#home-tab').click();
 await page.evaluate(()=>window.fixture.listener({type:'open-friends',destination:'hosting'}));
 await page.waitForFunction(()=>!document.querySelector('#friends-panel').hidden);
 await page.waitForFunction(()=>document.activeElement?.matches('#hosting-request-list [data-account-accept]'));
});

test('friends show online status, and Invite to group / Remove live in a menu',async()=>{
 await reset({accountFriends:[{username:'envo_sloth',since:1720000000000},{username:'bob_builder',since:1720000000000}],presence:{supported:true,online:['envo_sloth']},
  groups:[group(CLOVER,'Clover Springs',{pending:false,serverId:'alpha',serverName:'Clover Springs'}),group(OLD,'Old group',{closed:true})]});
 await friendsPage();
 const env=page.locator('#account-friends-list [data-friend-username="envo_sloth"]'),bob=page.locator('#account-friends-list [data-friend-username="bob_builder"]');
 await env.locator('.presence[data-online="true"]').waitFor();
 assert.equal((await env.locator('.presence').textContent()).trim(),'Online');
 assert.equal((await bob.locator('.presence').textContent()).trim(),'Offline');
 assert.equal(await bob.locator('[data-friend-remove]').isVisible(),false,'remove is tucked into the menu');
 await bob.locator('.card-menu > summary').click();
 const invite=bob.locator('[data-friend-invite]');
 assert.equal(await invite.count(),1,'only open groups can be invited to');
 assert.equal((await invite.textContent()).trim(),'Invite to “Clover Springs”');
 await invite.click();
 await page.locator('#account-friends-feedback').filter({hasText:'Invitation sent to @bob_builder'}).waitFor();
 assert.deepEqual((await page.evaluate(()=>window.fixture.calls)).find(c=>c.method==='accountSend').payload,{username:'bob_builder',fingerprint:CLOVER,serverId:'alpha'});
 await bob.locator('.card-menu > summary').click();
 await bob.locator('[data-friend-remove]').click();
 await page.locator('#account-friends-feedback').filter({hasText:'@bob_builder was removed'}).waitFor();
});

test('without online status from the account service, no dots are invented',async()=>{
 await reset({accountFriends:[{username:'envo_sloth',since:1720000000000}],presence:{supported:false,online:[]}});
 await friendsPage();
 await page.locator('#account-friends-list [data-friend-username="envo_sloth"]').waitFor();
 await page.waitForTimeout(200);
 assert.equal(await page.locator('#account-friends-list .presence').count(),0);
});

test('open hosting groups put secondary actions in a menu with inline confirmation for Leave',async()=>{
 await reset({groups:[group(CLOVER,'Clover Springs',{pending:false,serverId:'alpha',serverName:'Clover Springs'}),group(MINE,'My group',{pending:false,serverId:'alpha',serverName:'Mossy Hollow',localAuthority:true})]});
 await friendsPage();
 const joined=page.locator(`[data-hosting-group="${CLOVER}"]`);
 await joined.locator('.card-menu > summary').click();
 assert.equal(await joined.locator('[data-group-leave]').isVisible(),true);
 await joined.locator('[data-group-leave]').click();
 await joined.locator('.group-confirm:not([hidden])').waitFor({state:'visible'});
 await joined.locator('.group-confirm').getByRole('button',{name:'Cancel'}).click();
 assert.equal(await joined.locator('.group-confirm').isHidden(),true,'Cancel keeps membership intact');
 assert.equal((await page.evaluate(()=>window.fixture.calls)).filter(c=>c.method==='leaveGroup').length,0);
 await joined.locator('.card-menu > summary').click();
 await joined.locator('[data-group-leave]').click();
 await joined.locator('.group-confirm').getByRole('button',{name:'Leave group'}).click();
 await page.waitForFunction(fp=>!document.querySelector(`[data-hosting-group="${fp}"]`),CLOVER);
 assert.deepEqual((await page.evaluate(()=>window.fixture.calls)).filter(c=>c.method==='leaveGroup').map(c=>c.payload),[{id:'alpha',fingerprint:CLOVER}]);
});

// A friend who is already in a hosting group is never offered an invite to it; once they leave, the invite returns.
test('Invite to group disappears for a friend already in that group and comes back after they leave',async()=>{
 const members=(...names)=>[{name:'pugsy',you:true,owner:true},...names.map(name=>({name,you:false,owner:false}))];
 await reset({accountFriends:[{username:'envo_sloth',since:1720000000000},{username:'bob_builder',since:1720000000000}],
  groups:[group(CLOVER,'Clover Springs',{pending:false,serverId:'alpha',serverName:'Clover Springs'}),group(MINE,'Mossy crew',{pending:false,serverId:'beta',serverName:'Mossy Hollow'})],
  checked:[{fingerprint:CLOVER,closed:false,reachable:true,members:members('envo_sloth')},{fingerprint:MINE,closed:false,reachable:true,members:members('@Envo_Sloth')}]});
 await friendsPage();
 const env=page.locator('#account-friends-list [data-friend-username="envo_sloth"]'),bob=page.locator('#account-friends-list [data-friend-username="bob_builder"]');
 await page.locator('#hosting-groups-card .group-member-name').filter({hasText:'envo_sloth'}).first().waitFor();
 await env.locator('.card-menu > summary').click();
 assert.equal(await env.locator('[data-friend-invite]').count(),0,'no invite to a group they are already in');
 assert.match(await env.locator('.card-menu').textContent(),/already in/i,'the menu says why');
 await env.locator('.card-menu > summary').click();
 await bob.locator('.card-menu > summary').click();
 assert.equal(await bob.locator('[data-friend-invite]').count(),2,'friends outside the groups can still be invited');
 await bob.locator('.card-menu > summary').click();
 // envo_sloth leaves Clover Springs: the next group check brings that invite back (and only that one).
 await page.evaluate(({CLOVER,MINE})=>{window.fixture.checked=[{fingerprint:CLOVER,closed:false,reachable:true,members:[{name:'pugsy',you:true,owner:true}]},{fingerprint:MINE,closed:false,reachable:true,members:[{name:'pugsy',you:true,owner:true},{name:'@Envo_Sloth',you:false,owner:false}]}];},{CLOVER,MINE});
 await page.locator('#hosting-requests-refresh').click();
 await page.waitForFunction(()=>![...document.querySelectorAll('#hosting-groups-card [data-hosting-group]')][0]?.textContent.includes('envo_sloth'));
 await env.locator('.card-menu > summary').click();
 const invites=env.locator('[data-friend-invite]');
 assert.equal(await invites.count(),1);
 assert.equal((await invites.textContent()).trim(),'Invite to “Clover Springs”');
});

test('the world\'s Sharing list shows a member as in the group instead of offering Invite',async()=>{
 await reset({accountFriends:[{username:'envo_sloth',since:1720000000000},{username:'bob_builder',since:1720000000000}],
  groups:[group(CLOVER,'Clover Springs',{pending:false,serverId:'alpha',serverName:'Mossy Hollow'})],
  checked:[{fingerprint:CLOVER,closed:false,reachable:true,members:[{name:'pugsy',you:true,owner:true},{name:'envo_sloth',you:false,owner:false}]}]});
 await page.evaluate(CLOVER=>{window.fixture.state.relay={fingerprint:CLOVER,host:'127.0.0.1',port:47625,name:'Clover Springs'};window.fixture.listener?.({type:'state'});window.dispatchEvent(new Event('seedhost-account-changed'));},CLOVER);
 await friendsPage();
 await page.locator('#hosting-groups-card .group-member-name').filter({hasText:'envo_sloth'}).first().waitFor();
 const env=page.locator('#hosting-friend-list [data-host-invite-username="envo_sloth"]'),bob=page.locator('#hosting-friend-list [data-host-invite-username="bob_builder"]');
 await page.waitForFunction(()=>document.querySelector('#hosting-friend-list [data-host-invite-username="envo_sloth"]')&&!document.querySelector('#hosting-friend-list [data-host-invite="envo_sloth"]'));
 assert.equal(await env.locator('[data-host-invite]').count(),0);
 assert.match(await env.textContent(),/in this group/i);
 assert.equal(await bob.locator('[data-host-invite]').count(),1);
});

