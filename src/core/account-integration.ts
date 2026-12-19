import { readFile, rm, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { AccountClient, AccountOperationError, accountUsername, accountPassword, accountSignInPassword, type AccountEndpoint } from './accounts.js';
import { decodeInvite, inviteRoutes, USERNAME_INVITE_HOURS } from './invites.js';
import { isPrivateEndpointHost } from './endpoints.js';
import { fingerprintOK } from './relay-friends-store.js';
import { durableWriteFile, durableWriteJson } from './atomic-fs.js';
import { isRetryablePeerError, type PeerIdentity } from './peer-transport.js';
import { relayFriends } from './relay-client.js';
import type { SeedHostApplication } from './application.js';
import { GROUP_MIN_LABEL, tooOldForGroups, validAppVersion } from './app-version.js';
import { acceptFailureError, type AcceptContext } from './accept-failure.js';
import { MAX_PROFILE_BATCH, profileBio, profileColor, validateProfilePhoto, type PublicProfile } from './account-profile.js';

interface Vault { encrypt(value:string):Buffer; decrypt(value:Buffer):string }
interface Session { username:string; token:string; expiresAt:number; service:AccountEndpoint }
interface InvitationPreview { id:string; from:string; expiresAt:number }
const HOUR=3600000;
/** A relay's clock may run a little ahead of this PC's; an expiry beyond this did not come from a username invitation. */
const SENT_SKEW=5*60*1000;
/** Closed groups withdrawn per sweep; the directory allows 30 withdrawals a minute per account. */
const MAX_RETRACT=20;
/** Withdrawn closed groups remembered across starts (newest kept). */
const MAX_REMEMBERED_WITHDRAWN=1000;
/** Profile reads are cached this long; a photo is cached by its content hash for as long as the app runs. */
const PROFILE_TTL=60000;
const MAX_PROFILE_CACHE=256;
const MAX_PHOTO_CACHE=300;
/** Directory/client clock skew tolerance for timestamps issued by the directory. */
const CLOCK_SKEW_MS=24*60*60*1000;
// Photos come from the shared directory, which admits only a limited number of new connections at once: download a
// few at a time so a long friends list never crowds out other people's sign-ins and invitations.
const MAX_PHOTO_FETCHES=4;
const OLD_DIRECTORY='Your account directory has not been updated for profiles yet, so photos and colours can’t be saved. Everything else works as before.';
const REFUSED_INVITATION='The always-on PC refused this invitation (it may have expired or been replaced). Ask your friend for a new one, then accept it.';
export class AccountIntegration {
  private client?:AccountClient;
  private busy=false;
  /** How long a disband waits for its best-effort invitation withdrawal before replying; the withdrawal carries on. */
  retractWaitMs=4000;
  /** Closed groups whose delivered invitations were withdrawn during this run (also remembered on disk, per account). */
  private readonly retracted=new Set<string>();
  /** The session token whose PC version the directory already has (reported once per sign-in and run). */
  private versionReported?:string;
  constructor(private root:string,private readonly identity:PeerIdentity,private vault:Vault,private app:SeedHostApplication,endpoint?:AccountEndpoint,
    private readonly options:{appVersion?:string;platform?:string}={}){if(endpoint)this.client=new AccountClient(identity,endpoint);}
  /** Best effort: tell the directory which Seed Hosting this PC runs. Directories before 0.9 answer "Unsupported account
   *  operation"; that, offline and every other failure is ignored (it is retried on the next sign-in or start). */
  private async reportVersion(s:Session):Promise<void>{
    if(!this.client||!validAppVersion(this.options.appVersion)||this.versionReported===s.token)return;
    try{await this.client.call('client-version',{token:s.token,version:this.options.appVersion});this.versionReported=s.token;}
    catch(e){if(e instanceof AccountOperationError&&e.message==='Unsupported account operation')this.versionReported=s.token;}
  }
  /** Whether the directory speaks protocol 2 (profiles); an older answer is re-checked after ten minutes. */
  private support?:{supported:boolean;features:string[];at:number};
  private sessionCache?:{key:string;session:Session};
  private profileOwner='';
  private readonly profileCache=new Map<string,{at:number;profile:PublicProfile|null}>();
  private readonly photoCache=new Map<string,string|null>();
  private readonly photoFetches=new Map<string,Promise<string|null>>();
  private photoSlots=0;
  private readonly photoQueue:(()=>void)[]=[];
  private get file(){return path.join(this.root,'account.enc');}
  private async load():Promise<Session|null>{
    if(!this.client)return null;
    let info;
    try{info=await stat(this.file,{bigint:true});}
    catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT'){this.sessionCache=undefined;return null;}throw e;}
    const key=`${info.ino}:${info.size}:${info.mtimeNs}`;
    if(this.sessionCache&&this.sessionCache.key===key)return {...this.sessionCache.session};
    let bytes:Buffer;
    try{bytes=await readFile(this.file);}
    catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT'){this.sessionCache=undefined;return null;}throw e;}
    try {
      const v=JSON.parse(this.vault.decrypt(bytes)) as Session;
      if(!fingerprintOK(v.token)||accountUsername(v.username)!==v.username||!Number.isSafeInteger(v.expiresAt)||v.service?.fingerprint!==this.client.endpoint.fingerprint)throw new Error();
      this.sessionCache={key,session:{...v}};
      return v;
    }catch{this.sessionCache=undefined;throw new Error('Saved account could not be read; it was left unchanged');}
  }
  private async store(s:Session){
    const encrypted=this.vault.encrypt(JSON.stringify(s));
    this.sessionCache=undefined;
    await durableWriteFile(this.file,encrypted,{ensureDir:true,mode:0o600});
  }
  async status(){
    if(!this.client)return {configured:false,signedIn:false,online:false,username:null,detail:'Online accounts are not connected in this build yet. Local hosting still works.'};
    const s=await this.load();if(!s||s.expiresAt<=Date.now())return {configured:true,directoryFingerprint:this.client.endpoint.fingerprint,signedIn:false,online:true,username:null,detail:'Create an account or sign in to this account directory.'};
    try {
      const me=await this.client.call('me',{token:s.token});
      if(!me||Object.keys(me).join(',')!=='username'||accountUsername(me.username)!==me.username)throw new Error('Invalid account service reply');
      // The authenticated token/device binding is authority; usernames may change on another PC.
      // Status stays read-only, so it cannot overwrite a concurrent encrypted login or logout.
      await this.reportVersion(s);
      return {configured:true,directoryFingerprint:this.client.endpoint.fingerprint,signedIn:true,online:true,username:me.username,detail:'Signed in · '+this.client.endpoint.host};
    }catch(e){
      if((e as Error).message==='Sign in again')return {configured:true,directoryFingerprint:this.client.endpoint.fingerprint,signedIn:false,online:true,username:null,detail:'Your session expired. Sign in again.'};
      return {configured:true,directoryFingerprint:this.client.endpoint.fingerprint,signedIn:true,online:false,username:s.username,detail:'Account service is unavailable. Your local world is unaffected.'};
    }
  }
  private async exclusive<T>(work:()=>Promise<T>):Promise<T>{if(this.busy)throw new Error('An account operation is already in progress');this.busy=true;try{return await work();}finally{this.busy=false;}}
  async authenticate(op:'register'|'login',input:{username:string;password:string}){
    return this.exclusive(async()=>{
      if(!this.client)throw new Error('Online accounts are not connected in this build yet');
      const reply=await this.client.call(op,input);
      if(reply.username!==accountUsername(input.username)||!fingerprintOK(reply.token)||!Number.isSafeInteger(reply.expiresAt)||reply.expiresAt<=Date.now())throw new Error('Invalid account service reply');
      const session={...reply,service:this.client.endpoint};
      await this.store(session);await this.reportVersion(session);return this.status();
    });
  }
  async updateProfile(input:{username:string;currentPassword:string;newPassword?:string}) {
    return this.exclusive(async()=>{
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['username','currentPassword','newPassword'].includes(k)))throw new Error('Invalid account profile');
      const username=accountUsername(input.username),currentPassword=accountSignInPassword(input.currentPassword);
      const newPassword=input.newPassword===undefined?undefined:accountPassword(input.newPassword);
      const s=await this.load();if(!s||!this.client)throw new Error('Sign in first');
      const payload={token:s.token,username,currentPassword,...(newPassword===undefined?{}:{newPassword})};
      let reply:any;
      try {reply=await this.client.call('update-profile',payload);}
      catch(e) {
        const rejected=new Set(['Unsupported account operation','Invalid account request','Sign in again','Current password is incorrect','That username is taken','Account changed; sign in again','Service is busy; try again shortly','Too many requests; try again in a minute']);
        if(e instanceof AccountOperationError&&rejected.has(e.message))throw e;
        // Transport/protocol failures and unexpected service errors do not prove no commit occurred.
        throw new Error('Your account may have changed, but the reply could not be verified. Do not save again; sign in with the requested username and password to check.');
      }
      try {
        if(Object.keys(reply).join(',')!=='username'||reply.username!==username)throw new Error('Invalid account service reply');
        const me=await this.client.call('me',{token:s.token});
        if(Object.keys(me).join(',')!=='username'||me.username!==username)throw new Error('Account profile could not be verified');
        await this.store({...s,username});
      } catch {
        throw new Error('Your account may have changed, but verification or saving the local session failed. Do not save again; sign in with the requested username and password to check.');
      }
      return {configured:true,directoryFingerprint:this.client.endpoint.fingerprint,signedIn:true,online:true,username,detail:'Signed in · '+this.client.endpoint.host};
    });
  }
  private async call(op:string,p:Record<string,unknown>={}){const s=await this.load();if(!s||!this.client)throw new Error('Sign in first');return this.client.call(op,{token:s.token,...p});}
  private socialObject(value:any,keys:string) {
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==keys)throw new Error('Invalid friendship reply');
  }
  private socialId(id:unknown):string {if(typeof id!=='string'||! /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id))throw new Error('Invalid friend request');return id;}
  private async socialInbox() {
    const reply=await this.call('friend-inbox');this.socialObject(reply,'requests,sent');
    const minExpiry=Date.now()-CLOCK_SKEW_MS;
    for(const [key,name,max] of [['requests','from',100],['sent','username',30]] as const){
      if(!Array.isArray(reply[key])||reply[key].length>max)throw new Error('Invalid friendship inbox');
      const ids=new Set();
      for(const r of reply[key]){this.socialObject(r,name==='from'?'expiresAt,from,id':'expiresAt,id,username');this.socialId(r.id);if(accountUsername(r[name])!==r[name]||!Number.isSafeInteger(r.expiresAt)||r.expiresAt<=0||r.expiresAt<=minExpiry||ids.has(r.id))throw new Error('Invalid friendship inbox');ids.add(r.id);}
    }
    return reply as {requests:{id:string;from:string;expiresAt:number}[];sent:{id:string;username:string;expiresAt:number}[]};
  }
  async socialFriends():Promise<{username:string;since:number}[]> {
    const reply=await this.call('friend-list');this.socialObject(reply,'friends');
    // The directory's clock is not this PC's clock: a friendship created a moment ago must not make the whole list
    // (and the acceptance readback that depends on it) unreadable because of a few seconds of skew.
    if(!Array.isArray(reply.friends)||reply.friends.length>1000)throw new Error('Invalid friendship list');
    const names=new Set();for(const r of reply.friends){this.socialObject(r,'since,username');if(accountUsername(r.username)!==r.username||!Number.isSafeInteger(r.since)||r.since<=0||r.since>Date.now()+CLOCK_SKEW_MS||names.has(r.username))throw new Error('Invalid friendship list');names.add(r.username);}
    return reply.friends;
  }
  async socialRequests():Promise<{id:string;from:string;expiresAt:number}[]> {return (await this.socialInbox()).requests;}
  private async socialMutation<T>(op:string,p:Record<string,unknown>,verify:(reply:any)=>Promise<T>):Promise<T> {
    const session=await this.load();if(!session||!this.client)throw new Error('Sign in first');
    let reply:any;
    try{reply=await this.client.call(op,{token:session.token,...p});}catch(e){
      const refusals=new Set(['Unsupported account operation','Invalid account request','Sign in again','You cannot add yourself','That username does not exist','Already friends','A friend request is already waiting','Too many pending friend requests','Too many friends','Friend request not found','Friend not found','Invalid friend request','Too many requests; try again in a minute','Service is busy; try again shortly']);
      if(e instanceof AccountOperationError&&refusals.has(e.message))throw e;
      throw new Error('Friendship may have changed, but the reply could not be verified. Refresh friends and requests before trying again.');
    }
    try{return await verify(reply);}catch{throw new Error('Friendship may have changed, but authoritative verification failed. Refresh friends and requests before trying again.');}
  }
  async socialSend(input:string):Promise<{sent:true;username:string;id:string}|{added:true;username:string}> {return this.exclusive(async()=>{
    const username=accountUsername(input);
    return this.socialMutation('friend-send',{username},async reply=>{
      // They had already asked: the directory treats sending back as acceptance and answers with the friendship.
      if(reply&&typeof reply==='object'&&reply.added===true){
        this.socialObject(reply,'added,username');if(reply.username!==username)throw new Error('Invalid friendship reply');
        if(!(await this.socialFriends()).some(r=>r.username===username)||(await this.socialRequests()).some(r=>r.from===username))throw new Error('Friend acceptance could not be verified');
        return {added:true as const,username};
      }
      this.socialObject(reply,'id,sent,username');this.socialId(reply.id);
      if(reply.sent!==true||reply.username!==username)throw new Error('Invalid friendship reply');
      if(!(await this.socialInbox()).sent.some(r=>r.id===reply.id&&r.username===username))throw new Error('Friend request delivery could not be verified');
      return {sent:true as const,username,id:reply.id};
    });
  });}
  async socialAccept(input:string):Promise<{added:true;username:string}> {return this.exclusive(async()=>{
    const id=this.socialId(input),request=(await this.socialRequests()).find(r=>r.id===id);if(!request)throw new Error('Friend request not found');
    return this.socialMutation('friend-accept',{id},async reply=>{
      this.socialObject(reply,'added,username');if(reply.added!==true||reply.username!==request.from)throw new Error('Invalid friendship reply');
      if(!(await this.socialFriends()).some(r=>r.username===request.from)||(await this.socialRequests()).some(r=>r.id===id))throw new Error('Friend acceptance could not be verified');
      return {added:true,username:request.from};
    });
  });}
  async socialDecline(input:string):Promise<{declined:true;id:string}> {return this.exclusive(async()=>{
    const id=this.socialId(input);if(!(await this.socialRequests()).some(r=>r.id===id))throw new Error('Friend request not found');
    return this.socialMutation('friend-decline',{id},async reply=>{
      this.socialObject(reply,'declined,id');if(reply.declined!==true||reply.id!==id||(await this.socialRequests()).some(r=>r.id===id))throw new Error('Friend decline could not be verified');
      return {declined:true,id};
    });
  });}
  async socialRemove(input:string):Promise<{removed:true;username:string}> {return this.exclusive(async()=>{
    const username=accountUsername(input);
    return this.socialMutation('friend-remove',{username},async reply=>{
      this.socialObject(reply,'removed,username');if(reply.removed!==true||reply.username!==username||(await this.socialFriends()).some(r=>r.username===username))throw new Error('Friend removal could not be verified');
      return {removed:true,username};
    });
  });}
  /** Asks the directory what it supports instead of guessing from errors: a 0.8.x directory has no `capabilities`
   *  and answers "Sign in again" (or refuses the request), which means protocol 1 without profiles. */
  async profileSupport():Promise<boolean>{return (await this.directoryFeatures()).includes('profiles');}
  private async directoryFeatures():Promise<string[]>{
    if(!this.client)return [];
    if(this.support&&(this.support.features.includes('presence')||Date.now()-this.support.at<10*60000))return this.support.features;
    let features:string[];
    try{
      const reply=await this.client.call('capabilities',{});
      const valid=Boolean(reply)&&Object.keys(reply).sort().join(',')==='features,protocol'&&Number.isSafeInteger(reply.protocol)&&reply.protocol>=2&&Array.isArray(reply.features);
      features=valid?reply.features.filter((f:unknown)=>typeof f==='string'&&f.length<=40).slice(0,32):[];
    }catch(e){
      if(!(e instanceof AccountOperationError)||!['Sign in again','Invalid account request','Unsupported account operation'].includes(e.message))throw e;
      features=[];
    }
    this.support={supported:features.includes('profiles'),features,at:Date.now()};
    return features;
  }
  /** Which friends have Seed Hosting open right now. A directory without online status is asked nothing. */
  async socialPresence():Promise<{supported:boolean;online:string[]}>{
    if(!(await this.directoryFeatures()).includes('presence'))return {supported:false,online:[]};
    const reply=await this.call('friend-presence');this.socialObject(reply,'online');
    if(!Array.isArray(reply.online)||reply.online.length>1000)throw new Error('Invalid online list');
    const names=new Set<string>();
    for(const name of reply.online){if(accountUsername(name)!==name||names.has(name))throw new Error('Invalid online list');names.add(name);}
    return {supported:true,online:[...names]};
  }
  private profileReply(value:any,allowed?:Set<string>):PublicProfile{
    this.socialObject(value,'bio,color,photo,username');
    if(accountUsername(value.username)!==value.username||(allowed&&!allowed.has(value.username))||profileColor(value.color)!==value.color||profileBio(value.bio)!==value.bio||!(value.photo===null||fingerprintOK(value.photo)))throw new Error('Invalid profile reply');
    return {username:value.username,color:value.color,bio:value.bio,photo:value.photo};
  }
  private rememberProfile(name:string,entry:{at:number;profile:PublicProfile|null}){
    this.profileCache.delete(name);this.profileCache.set(name,entry);
    while(this.profileCache.size>MAX_PROFILE_CACHE)this.profileCache.delete(this.profileCache.keys().next().value!);
  }
  private rememberPhoto(hash:string,url:string|null){
    this.photoCache.delete(hash);this.photoCache.set(hash,url);
    while(this.photoCache.size>MAX_PHOTO_CACHE)this.photoCache.delete(this.photoCache.keys().next().value!);
  }
  /** A photo is shown only from bytes this PC checked itself (type, size, dimensions and the directory's content hash),
   *  turned into a data URL; anything else shows the colour and initial instead. */
  private async photoUrl(username:string,hash:string|null):Promise<string|null>{
    if(!hash)return null;
    if(this.photoCache.has(hash))return this.photoCache.get(hash)!;
    // The same picture (same content hash) asked for twice at once is downloaded once.
    const pending=this.photoFetches.get(hash);if(pending)return pending;
    const fetch=this.photoSlot(()=>this.photoCache.has(hash)?Promise.resolve(this.photoCache.get(hash)!):this.fetchPhoto(username,hash))
      .finally(()=>this.photoFetches.delete(hash));
    this.photoFetches.set(hash,fetch);
    return fetch;
  }
  private async photoSlot<T>(work:()=>Promise<T>):Promise<T>{
    while(this.photoSlots>=MAX_PHOTO_FETCHES)await new Promise<void>(resolve=>this.photoQueue.push(resolve));
    this.photoSlots++;
    try{return await work();}finally{this.photoSlots--;this.photoQueue.shift()?.();}
  }
  private async fetchPhoto(username:string,hash:string):Promise<string|null>{
    let reply:any;
    try{reply=await this.call('profile-photo',{username});}
    catch(e){if(e instanceof AccountOperationError)this.rememberPhoto(hash,null);return null;}
    let url:string|null=null;
    try{
      this.socialObject(reply,'data,photo,username');
      if(reply.username!==username||reply.photo!==hash||typeof reply.data!=='string')throw new Error();
      const bytes=Buffer.from(reply.data,'base64');
      if(bytes.toString('base64')!==reply.data||createHash('sha256').update(bytes).digest('hex')!==hash)throw new Error();
      url=`data:image/${validateProfilePhoto(bytes).type};base64,${reply.data}`;
    }catch{url=null;}
    this.rememberPhoto(hash,url);
    return url;
  }
  private async shown(profile:PublicProfile){return {...profile,photo:await this.photoUrl(profile.username,profile.photo)};}
  /** The look of the named accounts this account may see (itself, friends, people asking to be friends, its hosting
   *  groups). Unknown, invalid or hidden names are simply left out. */
  async profiles(input:unknown[],options:{fresh?:boolean}={}):Promise<{supported:boolean;profiles:PublicProfile[]}>{
    const s=await this.load();if(!s||!this.client)throw new Error('Sign in first');
    if(!(await this.profileSupport()))return {supported:false,profiles:[]};
    if(this.profileOwner!==s.username){this.profileOwner=s.username;this.profileCache.clear();}
    const names=[...new Set((Array.isArray(input)?input:[]).flatMap(n=>{try{return [accountUsername(n)];}catch{return [];}}))].slice(0,MAX_PROFILE_BATCH);
    const now=Date.now(),wanted:string[]=[];
    for(const n of names){
      const cached=this.profileCache.get(n);
      if(!options.fresh&&cached&&now-cached.at<PROFILE_TTL){
        // Refresh LRU recency for warm cache hits.
        this.profileCache.delete(n);this.profileCache.set(n,cached);
      }else{
        wanted.push(n);
      }
    }
    if(wanted.length){
      const reply=await this.call('profile-get',{usernames:wanted});this.socialObject(reply,'profiles');
      const allowed=new Set(wanted);
      if(!Array.isArray(reply.profiles)||reply.profiles.length>wanted.length)throw new Error('Invalid profile reply');
      const found=new Map<string,PublicProfile>(reply.profiles.map((r:unknown)=>{const p=this.profileReply(r,allowed);return [p.username,p] as const;}));
      for(const name of wanted)this.rememberProfile(name,{at:now,profile:found.get(name)??null});
    }
    const visible=names.map(n=>this.profileCache.get(n)?.profile).filter((p):p is PublicProfile=>Boolean(p));
    return {supported:true,profiles:await Promise.all(visible.map(p=>this.shown(p)))};
  }
  async saveProfileLook(input:{color:unknown;bio:unknown}){return this.exclusive(async()=>{
    if(!input||typeof input!=='object'||Object.keys(input).sort().join(',')!=='bio,color')throw new Error('Invalid profile');
    const color=profileColor(input.color),bio=profileBio(input.bio);
    const s=await this.load();if(!s||!this.client)throw new Error('Sign in first');
    if(!(await this.profileSupport()))throw new Error(OLD_DIRECTORY);
    const profile=this.profileReply(await this.call('profile-set',{color,bio}));
    if(profile.username!==s.username||profile.color!==color||profile.bio!==bio)throw new Error('Your profile could not be confirmed. Open it again to check.');
    this.rememberProfile(profile.username,{at:Date.now(),profile});
    return {supported:true,profile:await this.shown(profile)};
  });}
  /** `data` is a base64 PNG or WebP already cropped and shrunk by the app; null removes the photo. */
  async setProfilePhoto(data:string|null){return this.exclusive(async()=>{
    let bytes:Buffer|null=null;
    let photoType:'png'|'webp'|null=null;
    if(data!==null){
      if(typeof data!=='string'||!data||(bytes=Buffer.from(data,'base64')).toString('base64')!==data)throw new Error('The photo must be a valid PNG or WebP image');
      photoType=validateProfilePhoto(bytes).type;
    }
    const s=await this.load();if(!s||!this.client)throw new Error('Sign in first');
    if(!(await this.profileSupport()))throw new Error(OLD_DIRECTORY);
    const reply=bytes?await this.client.call('profile-photo-set',{token:s.token,size:bytes.length},bytes):await this.call('profile-photo-remove');
    this.socialObject(reply,'photo');
    const hash=bytes?createHash('sha256').update(bytes).digest('hex'):null;
    if(reply.photo!==hash)throw new Error('Your photo could not be confirmed. Open your profile again to check.');
    if(bytes&&hash&&photoType)this.rememberPhoto(hash,`data:image/${photoType};base64,${data}`);
    const [profile]=(await this.profiles([s.username],{fresh:true})).profiles;
    if(!profile||(profile.photo===null)!==(hash===null))throw new Error('Your photo could not be confirmed. Open your profile again to check.');
    return {supported:true,profile};
  });}
  async logout(){return this.exclusive(async()=>{
    // Signing out must never be impossible: when the directory is unreachable (offline, tailnet down, service
    // moved) the saved credential is still removed from THIS PC. Only a complete, authenticated refusal other than
    // "already signed out" (for example a rate limit) stops it, so the user can simply retry.
    let unreachable=false;
    try{await this.call('logout');}
    catch(e){
      if(e instanceof AccountOperationError){if(e.message!=='Sign in again')throw e;}
      else if(/^Sign in first$/.test((e as Error)?.message))throw e;
      else unreachable=true;
    }
    this.sessionCache=undefined;
    await rm(this.file,{force:true});
    const status=await this.status();
    return unreachable?{...status,detail:'Signed out on this PC. The account service could not be reached, so this PC’s old session stays valid there until it expires.'}:status;
  });}
  async send(username:string,group:{fingerprint:string;serverId:string|null}){return this.exclusive(async()=>{
    if(!group||typeof group!=='object'||!fingerprintOK(group.fingerprint)||!(group.serverId===null||typeof group.serverId==='string'))throw new Error('Invalid hosting group');
    const found=await this.call('lookup',{username:accountUsername(username)});
    if(found.username!==accountUsername(username)||!Array.isArray(found.devices)||!found.devices.length||found.devices.length>8||!found.devices.every((v:unknown)=>fingerprintOK(v)))throw new Error('Invalid account lookup reply');
    // Directories from 0.9 say which version each PC reports (null: an app too old to report one). Older ones say nothing.
    const versionKnown=Array.isArray(found.versions)&&found.versions.length===found.devices.length;
    const friendVersion:string|null=versionKnown&&validAppVersion(found.versions[0])?found.versions[0]:null;
    // Invite the most recently signed-in PC; membership remains a device-specific authority.
    // The invitation is created against the group the user APPROVED (captured before the awaited directory lookup),
    // so a selection change while the lookup is in flight can never redirect it to a different world's group.
    const fingerprint=found.devices[0];const invite=await this.app.createInviteForGroup(group.fingerprint,fingerprint,group.serverId);
    const sent=await this.call('send',{username:found.username,fingerprint,code:invite.code});
    if(typeof sent.id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(sent.id))throw new Error('Invalid invitation reply');
    const inbox=await this.call('sent');
    if(!Array.isArray(inbox.ids)||!inbox.ids.includes(sent.id))throw new Error('Invitation delivery could not be verified');
    const name='@'+found.username;
    const versionWarning=!versionKnown||!tooOldForGroups(friendVersion)?null
      :(friendVersion?`${name} has Seed Hosting ${friendVersion}, which is older than ${GROUP_MIN_LABEL}.`:`${name}’s Seed Hosting is older than ${GROUP_MIN_LABEL}.`)
        +` Older versions may not be able to accept your invitation or host with your group. Ask them to update Seed Hosting (Settings → App → Updates), then accept.`;
    return {username:found.username,group:group.fingerprint,friendVersion,versionWarning};
  });}
  private validateRequest(r:any){
    if(!r||typeof r.id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(r.id)||accountUsername(r.from)!==r.from||typeof r.code!=='string'||r.code.length>1500||!Number.isSafeInteger(r.expiresAt))throw new Error('Invalid friend request reply');
    const invite=decodeInvite(r.code);if(invite.expiresAt*1000!==r.expiresAt)throw new Error('Invalid friend request expiry');
    // Username invitations have one fixed lifetime, so the expiry tells when each was sent; any other expiry is unknown.
    const sent=r.expiresAt-USERNAME_INVITE_HOURS*HOUR;
    return {id:r.id,from:r.from,group:invite.relayName,expiresAt:r.expiresAt,sentAt:sent<=Date.now()+SENT_SKEW?sent:null,
      controlEndpoint:{host:invite.host,port:invite.port,privateRoute:inviteRoutes(invite).every(h=>isPrivateEndpointHost(h)),reachability:'unverified' as const,...(invite.alternateHost?{alternateHost:invite.alternateHost}:{})},
      // The sender's Seed Hosting version, when the directory knows (null: too old to report one; absent: unknown).
      ...('fromVersion' in r?{fromVersion:validAppVersion(r.fromVersion)?r.fromVersion as string:null}:{})};
  }
  async requests(){
    const reply=await this.call('inbox');if(!Array.isArray(reply.requests)||reply.requests.length>100)throw new Error('Invalid invitation inbox');
    // Newest first, whatever order the directory used (directories before this version list the oldest first).
    return reply.requests.map((r:any)=>this.validateRequest(r)).sort((a:InvitationPreview,b:InvitationPreview)=>b.expiresAt-a.expiresAt);
  }
  /** Accept a hosting invitation. Any failure is thrown as an Error whose `acceptFailure` says why in plain words (and
   *  carries details the friend can copy for the owner); the invitation then stays in the inbox to retry. */
  async accept(id:string){
    const ctx:AcceptContext={appVersion:this.options.appVersion,platform:this.options.platform};
    return this.acceptInvitation(id,ctx).catch((error:unknown)=>{throw acceptFailureError(error,ctx);});
  }
  private async acceptInvitation(id:string,ctx:AcceptContext){return this.exclusive(async()=>{
    const r=await this.call('request',{id});const preview=this.validateRequest(r);if(r.id!==id)throw new Error('Invalid friend request');
    Object.assign(ctx,{from:preview.from,group:preview.group,endpoint:preview.controlEndpoint,...('fromVersion' in preview?{fromVersion:preview.fromVersion}:{})});
    const invitation=decodeInvite(r.code);
    const s=(await this.load())!;
    // Per-server hosting: without a serverId this records membership only — bound to the selected world when one
    // exists, otherwise as a separate pending group. No world is created, downloaded or started here.
    const joined=await this.app.joinHostingGroup({code:r.code,name:s.username}).catch(async(error:unknown)=>{
      if((error as {code?:unknown})?.code==='PEER_AUTHORIZATION_DENIED')throw await this.refusedInvitation({id:r.id,from:r.from,expiresAt:r.expiresAt});
      throw error;
    });
    if(joined.fingerprint!==invitation.relayFingerprint||joined.pending!==(joined.serverId===null))throw new Error('Group membership for the exact invitation could not be verified. Any durably saved membership was retained; refresh Friends before retrying.');
    // Authoritative readback before dismissing: membership must be durably recorded for this exact group…
    const state=await this.app.getState();
    const recorded=joined.serverId!==null
      ?state.servers.some((v)=>v.id===joined.serverId&&v.group?.fingerprint===joined.fingerprint)
      :state.pendingGroups.some((g)=>g.fingerprint===joined.fingerprint)||state.servers.some((v)=>v.group?.fingerprint===joined.fingerprint);
    if(!recorded)throw new Error('Group membership could not be verified');
    // …and the relay itself must independently confirm this device's membership before the invitation is dismissed.
    const relayPeer=state.peers.find((peer:any)=>peer.fingerprint===joined.fingerprint);
    if(!relayPeer||!inviteRoutes(invitation).includes(relayPeer.host)||relayPeer.port!==invitation.port||!(await relayFriends(this.identity,relayPeer)).members.some((m)=>m.you&&m.fingerprint===this.identity.fingerprint))throw new Error('Group membership could not be verified. Any durably saved membership was retained; refresh Friends before retrying.');
    await this.dismissRequest(id);return {joined:true,group:joined.relayName,fingerprint:joined.fingerprint,serverId:joined.serverId,requestId:id};
  });}
  /** The invitation's pinned relay refused admission outright. A relay does that only when its group was disbanded, or
   *  it holds no pending invitation or receipt for anyone, so this invitation can never be accepted: remove it from
   *  the directory and point at what is still waiting from the same friend. Unverified removal keeps it listed. */
  private async refusedInvitation(request:InvitationPreview):Promise<Error>{
    let remaining:InvitationPreview[];
    try{remaining=await this.dismissRequest(request.id);}
    catch(error){
      // Already withdrawn (its owner closed the group a moment ago): still confirm against the exact inbox.
      if(!(error instanceof AccountOperationError&&error.message==='Invitation not found'))return new Error(REFUSED_INVITATION);
      try{remaining=await this.requests();}catch{return new Error(REFUSED_INVITATION);}
      if(remaining.some(r=>r.id===request.id))return new Error(REFUSED_INVITATION);
    }
    const sender='@'+request.from,others=remaining.filter(r=>r.from===request.from);
    const next=!others.length?`Ask ${sender} to send a new invitation.`
      :others.some(r=>r.expiresAt>request.expiresAt)?`Accept the newer invitation from ${sender}.`:`Accept the other invitation from ${sender}.`;
    return new Error(`That invitation was for a group ${sender} has since closed, so it was removed. ${next}`);
  }
  private async dismissRequest(id:string):Promise<InvitationPreview[]>{
    let uncertain:unknown;
    try{await this.call('dismiss',{id});}
    catch(error){if(!isRetryablePeerError(error))throw error;uncertain=error;}
    // A lost reply does not mean the directory failed to commit. Read the exact recipient/device
    // inbox before reporting success; never replay authentication or discard an unverified request.
    const remaining=await this.requests();
    if(remaining.some((r:InvitationPreview)=>r.id===id))throw uncertain ?? new Error('Invitation dismissal could not be verified');
    return remaining;
  }
  async decline(id:string){return this.exclusive(async()=>{await this.dismissRequest(id);});}
  /**
   * Best effort and never throws: withdraw the invitations this account already delivered for hosting groups that
   * were disbanded or replaced, so friends never see them again. The first failure ends the sweep (a directory from
   * before `retract` answers "Unsupported account operation"; offline, signed out and rate limits fail alike); a
   * friend's app then removes such an invitation itself when its closed group refuses it.
   */
  async retractClosedGroups(fingerprints:Iterable<string>):Promise<{fingerprint:string;retracted:number|null}[]>{
    const candidates=[...new Set([...fingerprints].filter(fp=>fingerprintOK(fp)&&!this.retracted.has(fp)))];
    if(!candidates.length||!this.client)return [];
    let session:Session|null;
    try{session=await this.load();}catch{return [];}
    if(!session||session.expiresAt<=Date.now())return [];
    // Withdrawn groups are remembered per account and directory, so the next start carries on past the cap instead of
    // repeating the same groups forever. A closed group can never get new invitations, so once is enough.
    const owner=this.client.endpoint.fingerprint+':'+session.username;
    const done=await this.withdrawnGroups(owner);
    const wanted=candidates.filter(fp=>!done.has(fp)).slice(0,MAX_RETRACT);
    const results:{fingerprint:string;retracted:number|null}[]=[];
    for(const fingerprint of wanted){
      if(results.some(r=>r.retracted===null)){results.push({fingerprint,retracted:null});continue;}
      try{
        const reply=await this.client.call('retract',{token:session.token,relayFingerprint:fingerprint});
        if(!reply||Object.keys(reply).join(',')!=='retracted'||!Number.isSafeInteger(reply.retracted)||reply.retracted<0)throw new Error('Invalid account service reply');
        this.retracted.add(fingerprint);done.add(fingerprint);results.push({fingerprint,retracted:reply.retracted});
      }catch{results.push({fingerprint,retracted:null});}
    }
    if(results.some(r=>r.retracted!==null))await this.rememberWithdrawn(owner,done).catch(()=>undefined);
    return results;
  }
  private get withdrawnFile(){return path.join(this.root,'withdrawn-groups.json');}
  /** Closed groups this account already withdrew on this directory (not a secret: relay fingerprints only). */
  private async withdrawnGroups(owner:string):Promise<Set<string>>{
    try{
      const value=JSON.parse(await readFile(this.withdrawnFile,'utf8'));
      if(value?.version!==1||value.owner!==owner||!Array.isArray(value.groups))return new Set();
      return new Set(value.groups.slice(-MAX_REMEMBERED_WITHDRAWN).filter((fp:unknown)=>fingerprintOK(fp)));
    }catch{return new Set();}
  }
  private async rememberWithdrawn(owner:string,groups:Set<string>){
    await durableWriteJson(this.withdrawnFile,{version:1,owner,groups:[...groups].slice(-MAX_REMEMBERED_WITHDRAWN)},{ensureDir:true,mode:0o600});
  }
  /** Disband exactly as the application does, then withdraw the invitations already delivered for that group. The
   *  withdrawal is best effort and bounded: it never fails, undoes or holds up a verified disband. */
  async disbandGroup(id:string,fingerprint:string){
    const result=await this.app.disbandGroup(id,fingerprint);
    if(result.disbanded===false)return result;
    let timer:NodeJS.Timeout|undefined;
    await Promise.race([this.retractClosedGroups([fingerprint]),new Promise<void>(resolve=>{timer=setTimeout(resolve,this.retractWaitMs);timer.unref?.();})]);
    clearTimeout(timer);
    return result;
  }
  close(){this.sessionCache=undefined;this.client?.close();}
}
