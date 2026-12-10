import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {createIdentity} from '../dist/src/core/peer-transport.js';
import {SeedHostApplication} from '../dist/src/core/application.js';
import {AccountIntegration} from '../dist/src/core/account-integration.js';
import {AccountService} from '../dist/src/core/accounts.js';
const vault={encrypt:s=>Buffer.from(s),decrypt:b=>b.toString()};
// Online dots on the Friends page: a friend is online while their Seed Hosting is open and signed in (every open app
// checks in with the account directory at least once a minute). Only friends' presence is ever shared.
async function fixture(t,options){
 const root=await mkdtemp(path.join(process.env.TMPDIR,'friend-presence-'));
 const di=await createIdentity();
 const directory=new AccountService(path.join(root,'directory'),di,options);
 await directory.listen();
 const endpoint={...directory.endpoint,fingerprint:di.fingerprint};
 const people={};
 for(const name of ['alice','bob','carol']){
  const identity=await createIdentity(),app=new SeedHostApplication(path.join(root,name),identity);await app.open();
  const account=new AccountIntegration(path.join(root,name),identity,vault,app,endpoint);
  await account.authenticate('register',{username:name,password:'fixture-'+name+'-password'});
  people[name]={app,account};
 }
 t.after(async()=>{for(const p of Object.values(people))await p.app.close();await directory.close();await rm(root,{recursive:true,force:true});});
 await people.bob.account.socialAccept((await people.alice.account.socialSend('bob')).id);
 return {directory,...people};
}
test('friends who have Seed Hosting open show as online; people who are not your friends never do',async t=>{
 const {alice,bob,carol}=await fixture(t);
 assert.equal(typeof alice.account.socialPresence,'function');
 await bob.account.status();await carol.account.status();
 assert.deepEqual(await alice.account.socialPresence(),{supported:true,online:['bob']});
 // The friend list old apps read keeps its exact shape (0.8.x and 0.9 apps check its keys strictly).
 const raw=await alice.account.client.call('friend-list',{token:(await alice.account.load()).token});
 assert.deepEqual(Object.keys(raw.friends[0]).sort(),['since','username']);
});
test('a friend who closed Seed Hosting a while ago is shown offline',async t=>{
 const {alice,bob}=await fixture(t,{presenceMs:300});
 await bob.account.status();
 assert.deepEqual((await alice.account.socialPresence()).online,['bob']);
 await new Promise(resolve=>setTimeout(resolve,450));
 assert.deepEqual(await alice.account.socialPresence(),{supported:true,online:[]});
});
test('an older directory without online status is asked nothing and shows no online dots',async t=>{
 const {alice}=await fixture(t);
 const calls=[],call=alice.account.client.call.bind(alice.account.client);
 alice.account.client.call=async(op,p)=>{calls.push(op);if(op==='capabilities')return {protocol:2,features:['profiles']};return call(op,p);};
 alice.account.support=undefined;alice.account.features=undefined;
 assert.deepEqual(await alice.account.socialPresence(),{supported:false,online:[]});
 assert.equal(calls.includes('friend-presence'),false);
});
