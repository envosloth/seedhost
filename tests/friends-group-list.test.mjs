import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {SeedHostApplication} from '../dist/src/core/application.js';
import {RelayNode} from '../dist/src/core/relay.js';
import {createIdentity} from '../dist/src/core/peer-transport.js';
import * as client from '../dist/src/core/relay-client.js';
import {validateCall} from '../dist/src/core/ipc-policy.js';

// The user's report: "My friend had a duplicate tab that said start server as if he had two hosting groups that he
// joins when he only joined mine". The friend's PC still listed a group its owner had closed (disbanded) next to the
// group he really is in, both as ordinary groups with "Start server". Two real in-process apps + group hosts.
async function groupHost(t,root,name,owner){
 const identity=await createIdentity();
 const relay=new RelayNode(path.join(root,name.replace(/\W+/g,'-')),identity,{log(){},name});
 await relay.open();await relay.trust('envo_sloth',owner.fingerprint);await relay.setOwner(owner.fingerprint);await relay.listen();
 t.after(()=>relay.close());
 return {relay,identity,peer:{fingerprint:identity.fingerprint,...relay.endpoint}};
}
async function fixture(t){
 const root=await mkdtemp(path.join(process.env.TMPDIR,'friends-groups-'));
 const owner=await createIdentity(),friendId=await createIdentity();
 const friend=new SeedHostApplication(path.join(root,'pugsy'),friendId);
 t.after(async()=>{await friend.close();await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 await friend.open();
 return {root,owner,friend,friendId};
}

test('a group its owner closed is listed as closed after a check, never as a second startable group',async t=>{
 const {root,owner,friend}=await fixture(t);
 const old=await groupHost(t,root,'envo_sloth’s group',owner),current=await groupHost(t,root,'envo_sloth’s group 2',owner);
 await friend.joinHostingGroup({code:(await old.relay.createInvite()).code,name:'pugsy'});
 await friend.joinHostingGroup({code:(await current.relay.createInvite()).code,name:'pugsy'});
 // The owner closes the old group from their own PC; the friend's PC is not told.
 await client.relayDisbandGroup(owner,old.peer);
 assert.equal(typeof friend.checkHostingGroups,'function','the Friends page can ask each group whether it is still open');
 const checked=await friend.checkHostingGroups();
 assert.equal(checked.length,2,'one entry per real group');
 const closed=checked.find(g=>g.fingerprint===old.identity.fingerprint),open=checked.find(g=>g.fingerprint===current.identity.fingerprint);
 assert.equal(closed.closed,true,'the disbanded group is known to be closed');
 assert.deepEqual(closed.members,[]);
 assert.equal(open.closed,false);assert.equal(open.reachable,true);
 assert.deepEqual(open.members.map(m=>[m.name,m.you,m.owner]).sort(),[['envo_sloth',false,true],['pugsy',true,false]]);
 // The local overview (read on every poll, never contacting anyone) remembers what the check learned.
 const listed=await friend.listHostingGroups();
 assert.deepEqual(listed.map(g=>[g.fingerprint,g.closed]).sort(),[[old.identity.fingerprint,true],[current.identity.fingerprint,false]].sort());
 // Removing the closed group from the list finishes at once (its membership already ended) and leaves the real one.
 const left=await friend.leaveGroup(null,old.identity.fingerprint);
 assert.equal(left.left,true);
 assert.deepEqual((await friend.listHostingGroups()).map(g=>g.fingerprint),[current.identity.fingerprint]);
 assert.equal((await friend.checkHostingGroups())[0].closed,false);
});

test('one entry per real group even when the same group was accepted twice',async t=>{
 const {root,owner,friend}=await fixture(t);
 const group=await groupHost(t,root,'envo_sloth’s group',owner);
 await friend.joinHostingGroup({code:(await group.relay.createInvite()).code,name:'pugsy'});
 await friend.joinHostingGroup({code:(await group.relay.createInvite()).code,name:'pugsy'});
 assert.equal((await friend.listHostingGroups()).length,1);
 const checked=await friend.checkHostingGroups();
 assert.equal(checked.length,1);assert.equal(checked[0].closed,false);
 assert.equal(checked[0].members.filter(m=>m.you).length,1,'this PC is one member, not one per accepted invitation');
});

test('a group that cannot be reached right now is not called closed',async t=>{
 const {root,owner,friend}=await fixture(t);
 const group=await groupHost(t,root,'envo_sloth’s group',owner);
 await friend.joinHostingGroup({code:(await group.relay.createInvite()).code,name:'pugsy'});
 await group.relay.close();
 const started=Date.now();
 const [entry]=await friend.checkHostingGroups();
 assert.equal(entry.closed,false);assert.equal(entry.reachable,false);
 assert.ok(Date.now()-started<15000,'an unreachable group never holds the Friends page for long');
 assert.equal((await friend.listHostingGroups())[0].closed,false);
});

test('two in-process apps: owner disbands an old group while keeping a live one; friend sees one closed, one live, and no duplicates when bound + pending',async t=>{
 const root=await mkdtemp(path.join(process.env.TMPDIR,'friends-two-apps-'));
 const ownerId=await createIdentity(),friendId=await createIdentity();
 const owner=new SeedHostApplication(path.join(root,'owner'),ownerId);
 const friend=new SeedHostApplication(path.join(root,'friend'),friendId);
 t.after(async()=>{await friend.close();await owner.close();await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 await owner.open();await friend.open();
 const oldGroup=await groupHost(t,root,'Old Clover',ownerId),liveGroup=await groupHost(t,root,'Clover Springs',ownerId);
 await owner.joinHostingGroup({code:(await oldGroup.relay.createInvite()).code,name:'envo_sloth'});
 await owner.joinHostingGroup({code:(await liveGroup.relay.createInvite()).code,name:'envo_sloth'});
 await friend.joinHostingGroup({code:(await oldGroup.relay.createInvite()).code,name:'pugsy'});
 await friend.joinHostingGroup({code:(await liveGroup.relay.createInvite()).code,name:'pugsy'});
 // Simulate a leftover duplicate where the live group is also referenced by a bound server entry alongside pendingGroups.
 friend.saved.servers.push({id:'a'.repeat(32),name:'Clover Springs',serverDir:path.join(root,'world'),storeDir:path.join(root,'store'),ledgerFile:path.join(root,'ledger.json'),profile:{executable:'java',args:[]},group:{fingerprint:liveGroup.identity.fingerprint,parkOnStop:true}});
 assert.equal((await friend.listHostingGroups()).length,2,'bound server + pending entry for the same group deduplicate to one entry');
 assert.equal((await friend.listHostingGroups()).find(g=>g.fingerprint===liveGroup.identity.fingerprint).pending,false,'bound server wins over pending stub');
 // Owner disbands the old group via relay; friend checks groups and sees exactly one closed + one open.
 await client.relayDisbandGroup(ownerId,oldGroup.peer);
 const checked=await friend.checkHostingGroups();
 assert.equal(checked.length,2);
 assert.equal(checked.find(g=>g.fingerprint===oldGroup.identity.fingerprint).closed,true);
 assert.equal(checked.find(g=>g.fingerprint===liveGroup.identity.fingerprint).closed,false);
 assert.equal(checked.find(g=>g.fingerprint===liveGroup.identity.fingerprint).members.length,2);
});

// The likeliest real case: an owner's always-on PC serves one group at a time. After they closed an old group and
// made a new one, the old group's address now answers as the new group, so the old one can never answer again.
async function replacementOnSamePort(t,root,owner,old,name){
 const identity=await createIdentity();
 const relay=new RelayNode(path.join(root,name.replace(/\W+/g,'-')),identity,{log(){},name});
 await relay.open();await relay.trust('envo_sloth',owner.fingerprint);await relay.setOwner(owner.fingerprint);
 await relay.listen({port:old.peer.port});
 t.after(()=>relay.close());
 return {relay,identity,peer:{fingerprint:identity.fingerprint,...relay.endpoint}};
}
test('a group replaced by a newer group on the owner’s always-on PC is closed, and Remove finishes on this PC',async t=>{
 const {root,owner,friend}=await fixture(t);
 const old=await groupHost(t,root,'envo_sloth’s group',owner);
 await friend.joinHostingGroup({code:(await old.relay.createInvite()).code,name:'pugsy'});
 await client.relayDisbandGroup(owner,old.peer);await old.relay.close();
 const current=await replacementOnSamePort(t,root,owner,old,'Clover Springs');
 assert.equal(current.peer.port,old.peer.port);
 await friend.joinHostingGroup({code:(await current.relay.createInvite()).code,name:'pugsy'});
 const checked=await friend.checkHostingGroups();
 assert.equal(checked.length,2);
 const stale=checked.find(g=>g.fingerprint===old.identity.fingerprint),live=checked.find(g=>g.fingerprint===current.identity.fingerprint);
 assert.equal(stale.closed,true,'the old group was replaced: it is closed, not a second group to start');
 assert.equal(live.closed,false);assert.equal(live.reachable,true);
 // Its always-on PC can never answer for it again, and it has no world on this PC: removing it finishes here.
 assert.equal((await friend.leaveGroup(null,old.identity.fingerprint)).left,true);
 assert.deepEqual((await friend.listHostingGroups()).map(g=>g.fingerprint),[current.identity.fingerprint]);
});
test('a different PC answering at a group’s old address does not close the group on its own',async t=>{
 const {root,owner,friend}=await fixture(t);
 const old=await groupHost(t,root,'envo_sloth’s group',owner);
 await friend.joinHostingGroup({code:(await old.relay.createInvite()).code,name:'pugsy'});
 await old.relay.close();
 // Someone else's group now listens at that address; this PC is not in it.
 await replacementOnSamePort(t,root,await createIdentity(),old,'Stranger group');
 const [entry]=await friend.checkHostingGroups();
 assert.equal(entry.closed,false,'not proven closed: it may just have moved');
 assert.equal(entry.reachable,false);
 await assert.rejects(friend.leaveGroup(null,old.identity.fingerprint));
 assert.equal((await friend.listHostingGroups()).length,1,'an unproven group is never dropped');
});

test('Friends IPC allows the read-only group check, presence and request alerts with strict payloads',()=>{
 const url='file:///seedhost/index.html',context={senderId:1,expectedSenderId:1,isMainFrame:true};
 const call=(method,payload)=>validateCall(method,payload,url,url,context);
 assert.deepEqual(call('checkHostingGroups'),{});
 assert.throws(()=>call('checkHostingGroups',{}),/no arguments/);
 assert.deepEqual(call('accountFriendPresence'),{});
 assert.deepEqual(call('friendAlerts',{count:2,alert:{kind:'friend',from:'pugsy'}}),{count:2,alert:{kind:'friend',from:'pugsy'}});
 assert.deepEqual(call('friendAlerts',{count:1,alert:{kind:'hosting',from:'envo_sloth',group:'Clover Springs'}}),{count:1,alert:{kind:'hosting',from:'envo_sloth',group:'Clover Springs'}});
 assert.deepEqual(call('friendAlerts',{count:0,alert:null}),{count:0,alert:null});
 for(const bad of [{count:-1,alert:null},{count:1.5,alert:null},{count:1000,alert:null},{count:1},{count:1,alert:{kind:'friend',from:'Bad Name'}},{count:1,alert:{kind:'other',from:'pugsy'}},{count:1,alert:{kind:'hosting',from:'pugsy',group:'x'.repeat(101)}},{count:1,alert:{kind:'friend',from:'pugsy',extra:1}}])
  assert.throws(()=>call('friendAlerts',bad),/Invalid/,JSON.stringify(bad));
});
