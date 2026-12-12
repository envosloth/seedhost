import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {SeedHostApplication} from '../dist/src/core/application.js';
import {createIdentity} from '../dist/src/core/peer-transport.js';
import * as schedules from '../dist/src/core/server-scheduler.js';
const job={name:'Messages',intervalMinutes:2,enabled:true};
test('announcements rotate, welcome is targeted and unknown occupancy resets the idle clock',()=>{
 const a=schedules.validateScheduleInput({...job,action:'announce',command:'A | B'});
 assert.equal(schedules.announcement(a.command,1),'say B');
 assert.equal(schedules.announcement(a.command,2),'say A');
 assert.equal(schedules.welcome('Hi {player}!','Alex'),'tell Alex Hi Alex!');
 assert.throws(()=>schedules.welcome('Hi','@a'));
 assert.throws(()=>schedules.validateScheduleInput({...job,action:'welcome',command:'hey\nstop'}));
 assert.equal(schedules.idleSince(1000,null,2_000),null);
 assert.equal(schedules.idleSince(1000,1,2_000),null);
 assert.equal(schedules.idleSince(1000,0,2_000),1000);
 assert.deepEqual(schedules.countdown(5),[5,4,3,2,1]);
});
test('a running host welcomes once, rotates announcements and stops only after confirmed idle',async t=>{
 const root=await mkdtemp(path.join(process.env.TMPDIR,'auto095-')),src=path.join(root,'source');await mkdir(src);
 await writeFile(path.join(src,'eula.txt'),'eula=true\n');await writeFile(path.join(src,'server.properties'),'server-port=48975\n');
 const a=new SeedHostApplication(path.join(root,'data'),await createIdentity());await a.open();
 t.after(async()=>{await a.close();await rm(root,{recursive:true,force:true});});
 await a.importExisting(src,true);const {id}=(await a.getState()).server;
 await a.saveProfile({executable:process.execPath,args:[path.resolve('tools/fake-java-server.mjs'),'--lifetime-ms=60000']});
 await a.saveServerSchedule(id,{...job,action:'welcome',command:'Hi {player}',firstOnly:true});
 await a.saveServerSchedule(id,{...job,action:'announce',command:'A | B'});
 const jobs=await a.saveServerSchedule(id,{...job,action:'idle'});
 await a.startServer(true);
 try {
 const line='[12:34:56] [Server thread/INFO]: Alex joined the game';
 a.ingestPlayerLog(id,line);a.ingestPlayerLog(id,line);
 await a.runServerSchedule(id,jobs[1].id);await a.runServerSchedule(id,jobs[1].id);
 await new Promise(r=>setTimeout(r,300));const logs=(await a.getState()).logs;
 assert.equal(logs.filter(l=>l.includes('console:tell Alex Hi Alex')).length,1);
 assert.ok(logs.some(l=>l.includes('console:say A'))&&logs.some(l=>l.includes('console:say B')));
 a.ingestPlayerLog(id,'[12:35:01] [Server thread/INFO]: Alex left the game');
 a.samplePlayers=async()=>({online:0,max:20,sample:[],error:null});
 const now=Date.now();a.nextIdleProbe=0;await a.tickServerSchedules(now);assert.equal(a.emptySince,now);await a.tickServerSchedules(now+61000);
 assert.equal((await a.getState()).server.state,'running');
 await a.tickServerSchedules(now+121000);assert.equal((await a.getState()).server.state,'offline');
 }finally{if((await a.getState()).server.state==='running')await a.stopServer();}
});
