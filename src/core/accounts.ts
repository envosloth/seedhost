import { randomUUID, createHash, randomBytes, scrypt as derive, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, chmod } from 'node:fs/promises';
import path from 'node:path';
import type { TLSSocket } from 'node:tls';
import { RelayRendezvous } from './directory-relay.js';
import { connectPeer, listenPeer, peerClientAddress, readFrame, writeFrame, type PeerIdentity } from './peer-transport.js';
import { decodeInvite } from './invites.js';
import { fingerprintOK, validAdvertise } from './relay-friends-store.js';
import { validAppVersion } from './app-version.js';
import { ACCOUNT_CAPABILITIES, MAX_PROFILE_BATCH, MAX_PROFILE_PHOTO_BYTES, profileBio, profileColor, validateProfilePhoto } from './account-profile.js';

export interface AccountEndpoint { host: string; port: number; fingerprint: string }
export function accountEndpoint(value: unknown): AccountEndpoint {
  const v = value as AccountEndpoint;
  if (!v || !validAdvertise(v) || !fingerprintOK(v.fingerprint)) throw new Error('Account service configuration is invalid');
  return { host: v.host, port: v.port, fingerprint: v.fingerprint };
}
export function accountUsername(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_]{3,24}$/.test(value)) throw new Error('Username must be 3–24 letters, numbers or underscores');
  return value.toLowerCase();
}
export function accountPassword(value: unknown): string {
  if (typeof value !== 'string' || value.length < 4 || value.length > 128 || /\p{Cc}/u.test(value)) throw new Error('Use a password of 4–128 characters with no control characters');
  return value;
}
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const hashPassword = (s: string, salt: string) => new Promise<Buffer>((resolve,reject) => derive(s,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024},(e,key)=>e?reject(e):resolve(key)));
const DAY = 86400000;
/** A friend counts as online for this long after their app last checked in (a hidden app checks in every minute). */
const PRESENCE_MS = 150000;

/** No world files, relay authority or game traffic ever pass through this directory. */
export class AccountService {
  private db?: DatabaseSync;
  private listener?: Awaited<ReturnType<typeof listenPeer>>;
  private rates = new Map<string,{start:number;count:number}>();
  private hashing = 0;
  /** Splices encrypted group connections between a friend and a group's host PC that is not directly reachable. */
  readonly rendezvous = new RelayRendezvous();
  /** When each account last checked in (any signed-in request; open apps poll every 15-60 s). Memory only: presence
   *  is never stored, and a restarted directory simply shows everyone offline until their apps check in again. */
  private readonly seen = new Map<string,number>();
  private readonly presenceMs: number;
  constructor(readonly root: string, readonly identity: PeerIdentity, options: {presenceMs?: number} = {}) {
    this.presenceMs = Number.isSafeInteger(options.presenceMs) && options.presenceMs! > 0 ? options.presenceMs! : PRESENCE_MS;
  }
  get endpoint() { return this.listener && {host:this.listener.host,port:this.listener.port}; }
  async listen(options: {host?:string;port?:number;proxyProtocolFrom?:string[]} = {}): Promise<void> {
    await mkdir(this.root,{recursive:true,mode:0o700});
    this.db = new DatabaseSync(path.join(this.root,'accounts.sqlite'));
    await chmod(path.join(this.root,'accounts.sqlite'),0o600);
    this.db.exec(`PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS accounts(username TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(digest TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES accounts(username), fingerprint TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS sessions_user ON sessions(username);
      CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, fingerprint TEXT NOT NULL, code TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS requests_recipient ON requests(recipient);
      CREATE TABLE IF NOT EXISTS friend_requests(id TEXT PRIMARY KEY, sender TEXT NOT NULL REFERENCES accounts(username), recipient TEXT NOT NULL REFERENCES accounts(username), expires INTEGER NOT NULL, UNIQUE(sender,recipient), CHECK(sender<>recipient));
      CREATE INDEX IF NOT EXISTS friend_requests_recipient ON friend_requests(recipient);
      CREATE TABLE IF NOT EXISTS account_friends(username TEXT NOT NULL REFERENCES accounts(username), friend TEXT NOT NULL REFERENCES accounts(username), since INTEGER NOT NULL, PRIMARY KEY(username,friend), CHECK(username<>friend));
      -- Protocol 2. No foreign keys on purpose: a directory rolled back to 0.8.x code renames accounts without knowing
      -- these tables, and a foreign key would then refuse that rename. Rows are cleaned up by this code instead.
      CREATE TABLE IF NOT EXISTS profiles(username TEXT PRIMARY KEY, color TEXT, bio TEXT NOT NULL DEFAULT '', photo TEXT, photo_data BLOB, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS group_links(relay TEXT NOT NULL, username TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','member')), PRIMARY KEY(relay,username));
      CREATE INDEX IF NOT EXISTS group_links_user ON group_links(username);`);
    // The Seed Hosting version each signed-in PC reports (NULL: an app that never reports, so older than 0.8.2), and the
    // sender's version on each hosting invitation. Added in place to databases from earlier directories.
    for (const table of ['sessions','requests']) {
      const columns=this.db.prepare(`PRAGMA table_info(${table})`).all().map(c=>c.name);
      if(!columns.includes('version'))this.db.exec(`ALTER TABLE ${table} ADD COLUMN version TEXT`);
    }
    try {
      // Any certificate may reach account registration; this is a separate listener with no transfer APIs.
      // Relayed group connections hold two sockets each (plus one control socket per online group host), so the total
      // cap is generous, while sockets that have not finished TLS stay tightly capped against handshake floods.
      this.listener = await listenPeer(this.identity,[],(socket,fp)=>{void this.handle(socket,fp);},{...options,maxConnections:1024,maxHandshakes:64,authorizeCertificate:async()=> 'trusted'});
    } catch(e) { this.db.close(); this.db=undefined; throw e; }
  }
  private limit(key:string,max:number) {
    const now=Date.now();
    for (const [k,v] of this.rates) if(now-v.start>60000)this.rates.delete(k);
    const old=this.rates.get(key) ?? {start:now,count:0};
    if (this.rates.size>=10000 && !this.rates.has(key)) throw new Error('Service is busy; try again shortly');
    if (++old.count>max) throw new Error('Too many requests; try again in a minute');
    this.rates.set(key,old);
  }
  private async handle(socket:TLSSocket,fp:string) {
    let handedOff=false;
    try {
      const client=peerClientAddress(socket);
      this.limit('request:'+client,120);
      const request=await readFrame(socket,8192,5000) as Record<string,unknown>;
      if (!request || request.type!=='account' || request.version!==1 || typeof request.op!=='string' || !request.payload || typeof request.payload!=='object' || Array.isArray(request.payload) || Object.keys(request).sort().join(',')!=='op,payload,type,version') throw new Error('Invalid account request');
      if (RelayRendezvous.handles(request.op)) {
        // The rendezvous owns the socket from here on (a control channel or one end of a splice).
        await this.rendezvous.handle(socket,request.op,request.payload as Record<string,unknown>,fp,client);
        handedOff=true;
        return;
      }
      let photo:Buffer|undefined;
      if(request.op==='profile-photo-set')photo=await this.receivePhoto(socket,request.payload as Record<string,unknown>,fp);
      const data=await this.perform(request.op,request.payload as Record<string,unknown>,fp,client,photo);
      await writeFrame(socket,{type:'account-result',data});
    } catch(e) {
      await writeFrame(socket,{type:'account-error',message:e instanceof Error?e.message.slice(0,200):'Account operation failed'}).catch(()=>{});
    } finally {if(!handedOff)socket.destroy();}
  }
  /** A photo upload is two frames: the signed-in request, then the bytes. Nothing is read until the session is proven,
   *  and the bytes must be exactly the declared size; their type and dimensions are then checked from the bytes alone. */
  private async receivePhoto(socket:TLSSocket,p:Record<string,unknown>,fp:string):Promise<Buffer> {
    if(Object.keys(p).sort().join(',')!=='size,token'||!Number.isSafeInteger(p.size)||(p.size as number)<1)throw new Error('Invalid account request');
    const username=this.session(p.token,fp);
    if((p.size as number)>MAX_PROFILE_PHOTO_BYTES)throw new Error('The photo must be 128 KB or smaller');
    this.limit('profile:'+username,30);
    await writeFrame(socket,{type:'account-ready'});
    const frame=await readFrame(socket,Math.ceil(MAX_PROFILE_PHOTO_BYTES/3)*4+64,10000) as Record<string,unknown>;
    if(!frame||frame.type!=='account-photo'||Object.keys(frame).sort().join(',')!=='data,type'||typeof frame.data!=='string'||frame.data.length%4||!/^[A-Za-z0-9+/]*={0,2}$/.test(frame.data))throw new Error('The photo must be a valid PNG or WebP image');
    const bytes=Buffer.from(frame.data,'base64');
    if(bytes.length!==p.size)throw new Error('The photo did not arrive at its declared size; try again');
    return bytes;
  }
  /** Who may see an account's profile look: its owner, friends, someone it has a pending friend request out to, either
   *  side of a pending hosting invitation, and the accounts its owner invited to the same hosting group. */
  private canSee(viewer:string,target:string):boolean {
    if(viewer===target)return true;
    const now=Date.now();
    return Boolean(this.db!.prepare(`SELECT 1 WHERE EXISTS(SELECT 1 FROM account_friends WHERE username=? AND friend=?)
      OR EXISTS(SELECT 1 FROM friend_requests WHERE sender=? AND recipient=? AND expires>?)
      OR EXISTS(SELECT 1 FROM requests WHERE ((sender=? AND recipient=?) OR (sender=? AND recipient=?)) AND expires>?)
      OR EXISTS(SELECT 1 FROM group_links a JOIN group_links b ON a.relay=b.relay WHERE a.username=? AND b.username=?)`)
      .get(viewer,target,target,viewer,now,viewer,target,target,viewer,now,viewer,target));
  }
  private profileRow(username:string) {
    const row=this.db!.prepare('SELECT color,bio,photo FROM profiles WHERE username=?').get(username);
    return {username,color:(row?.color as string|null)??null,bio:(row?.bio as string)??'',photo:(row?.photo as string|null)??null};
  }
  private saveProfile(username:string,change:{color?:string|null;bio?:string;photo?:string|null;photoData?:Buffer|null}) {
    const current=this.db!.prepare('SELECT color,bio,photo,photo_data FROM profiles WHERE username=?').get(username);
    const next={color:'color' in change?change.color!:(current?.color as string|null)??null,bio:'bio' in change?change.bio!:(current?.bio as string)??'',
      photo:'photo' in change?change.photo!:(current?.photo as string|null)??null,data:'photoData' in change?change.photoData!:(current?.photo_data as Uint8Array|null)??null};
    this.db!.prepare('INSERT INTO profiles(username,color,bio,photo,photo_data,updated) VALUES(?,?,?,?,?,?) ON CONFLICT(username) DO UPDATE SET color=excluded.color,bio=excluded.bio,photo=excluded.photo,photo_data=excluded.photo_data,updated=excluded.updated')
      .run(username,next.color,next.bio,next.photo,next.data,Date.now());
  }
  private session(token:unknown,fp:string):string {
    if(typeof token!=='string'||!fingerprintOK(token))throw new Error('Sign in again');
    const row=this.db!.prepare('SELECT username FROM sessions WHERE digest=? AND fingerprint=? AND expires>?').get(digest(token),fp,Date.now());
    if(!row)throw new Error('Sign in again');
    this.seen.set(row.username as string,Date.now());
    return row.username as string;
  }
  private async perform(op:string,p:Record<string,unknown>,fp:string,ip:string,photo?:Buffer):Promise<unknown> {
    const db=this.db!;
    // Asked before signing in, so an app can tell what this directory supports. 0.8.x directories answer
    // "Sign in again" here, which the app reads as protocol 1.
    if(op==='capabilities') {
      if(Object.keys(p).length)throw new Error('Invalid account request');
      return {protocol:ACCOUNT_CAPABILITIES.protocol,features:[...ACCOUNT_CAPABILITIES.features]};
    }
    if(op==='register'||op==='login') {
      if(Object.keys(p).sort().join(',')!=='password,username')throw new Error('Invalid account request');
      this.limit('auth:'+ip,10);
      const username=accountUsername(p.username), secret=accountPassword(p.password);
      if(this.hashing>=2)throw new Error('Service is busy; try again shortly');
      if(op==='register' && db.prepare('SELECT 1 FROM accounts WHERE username=?').get(username))throw new Error('That username is taken');
      if(op==='register' && Number(db.prepare('SELECT COUNT(*) AS n FROM accounts').get()!.n)>=100000)throw new Error('Service is full');
      const row=db.prepare('SELECT salt,hash FROM accounts WHERE username=?').get(username);
      const salt=row?.salt as string || randomBytes(32).toString('hex');
      let hashed:Buffer;
      this.hashing++;try{hashed=await hashPassword(secret,salt);}finally{this.hashing--;}
      if(op==='login') {
        if(!row||!timingSafeEqual(hashed,Buffer.from(row.hash as string,'hex')))throw new Error('Username or password is incorrect');
        const current=db.prepare('SELECT salt,hash FROM accounts WHERE username=?').get(username);
        if(!current||current.salt!==row.salt||current.hash!==row.hash)throw new Error('Account changed; sign in again');
      }
      if(op==='register') {
        // Recheck after asynchronous hashing: concurrent registrations cannot steal or overwrite a name.
        if(db.prepare('SELECT 1 FROM accounts WHERE username=?').get(username))throw new Error('That username is taken');
        db.prepare('INSERT INTO accounts VALUES(?,?,?)').run(username,salt,hashed.toString('hex'));
      }
      db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
      db.prepare('DELETE FROM sessions WHERE username=? AND fingerprint=?').run(username,fp);
      if(Number(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE username=?').get(username)!.n)>=8)throw new Error('Device limit reached; sign out on another PC first');
      const token=randomBytes(32).toString('hex'), expiresAt=Date.now()+30*DAY;
      db.prepare('INSERT INTO sessions(digest,username,fingerprint,expires) VALUES(?,?,?,?)').run(digest(token),username,fp,expiresAt);
      return {username,token,expiresAt};
    }
    const username=this.session(p.token,fp);
    if(['friend-send','friend-accept','friend-decline','friend-remove'].includes(op))this.limit('social:'+username,30);
    if(op==='friend-list') {
      if(Object.keys(p).join(',')!=='token')throw new Error('Invalid account request');
      return {friends:db.prepare('SELECT friend AS username,since FROM account_friends WHERE username=? ORDER BY friend').all(username)};
    }
    if(op==='friend-presence') {
      // Only this account's own friends, and only whether their app checked in recently: nothing else about them.
      if(Object.keys(p).join(',')!=='token')throw new Error('Invalid account request');
      const now=Date.now(),friends=db.prepare('SELECT friend FROM account_friends WHERE username=? ORDER BY friend').all(username).map(r=>r.friend as string);
      return {online:friends.filter(name=>now-(this.seen.get(name)??0)<this.presenceMs)};
    }
    if(op==='friend-inbox') {
      if(Object.keys(p).join(',')!=='token')throw new Error('Invalid account request');
      return {requests:db.prepare('SELECT id,sender AS "from",expires AS expiresAt FROM friend_requests WHERE recipient=? AND expires>? ORDER BY expires,id').all(username,Date.now()),
        sent:db.prepare('SELECT id,recipient AS username,expires AS expiresAt FROM friend_requests WHERE sender=? AND expires>? ORDER BY expires,id').all(username,Date.now())};
    }
    if(op==='friend-send') {
      if(Object.keys(p).sort().join(',')!=='token,username')throw new Error('Invalid account request');
      const recipient=accountUsername(p.username);
      if(recipient===username)throw new Error('You cannot add yourself');
      if(!db.prepare('SELECT 1 FROM accounts WHERE username=?').get(recipient))throw new Error('That username does not exist');
      db.prepare('DELETE FROM friend_requests WHERE expires<=?').run(Date.now());
      if(db.prepare('SELECT 1 FROM account_friends WHERE username=? AND friend=?').get(username,recipient))throw new Error('Already friends');
      // Mutual intent: they already asked you, so sending back is acceptance. One atomic step, no second click.
      const reverse=db.prepare('SELECT id FROM friend_requests WHERE sender=? AND recipient=?').get(recipient,username);
      if(reverse) {
        db.exec('BEGIN IMMEDIATE');
        try {
          for(const name of [username,recipient])if(Number(db.prepare('SELECT COUNT(*) AS n FROM account_friends WHERE username=?').get(name)!.n)>=1000)throw new Error('Too many friends');
          const since=Date.now();
          db.prepare('INSERT INTO account_friends VALUES(?,?,?)').run(username,recipient,since);
          db.prepare('INSERT INTO account_friends VALUES(?,?,?)').run(recipient,username,since);
          db.prepare('DELETE FROM friend_requests WHERE id=?').run(reverse.id as string);
          db.exec('COMMIT');
        }catch(e){db.exec('ROLLBACK');throw e;}
        return {added:true,username:recipient};
      }
      if(db.prepare('SELECT 1 FROM friend_requests WHERE sender=? AND recipient=?').get(username,recipient))throw new Error('A friend request is already waiting');
      if(Number(db.prepare('SELECT COUNT(*) AS n FROM friend_requests WHERE sender=?').get(username)!.n)>=30 || Number(db.prepare('SELECT COUNT(*) AS n FROM friend_requests WHERE recipient=?').get(recipient)!.n)>=100)throw new Error('Too many pending friend requests');
      const id=randomUUID();db.prepare('INSERT INTO friend_requests VALUES(?,?,?,?)').run(id,username,recipient,Date.now()+30*DAY);
      return {sent:true,username:recipient,id};
    }
    if(op==='friend-accept'||op==='friend-decline') {
      if(Object.keys(p).sort().join(',')!=='id,token'||typeof p.id!=='string'||! /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(p.id))throw new Error('Invalid friend request');
      db.exec('BEGIN IMMEDIATE');
      try {
        const r=db.prepare('SELECT sender FROM friend_requests WHERE id=? AND recipient=? AND expires>?').get(p.id,username,Date.now());
        if(!r)throw new Error('Friend request not found');
        const sender=r.sender as string;
        if(op==='friend-accept') {
          for(const name of [username,sender])if(Number(db.prepare('SELECT COUNT(*) AS n FROM account_friends WHERE username=?').get(name)!.n)>=1000)throw new Error('Too many friends');
          const since=Date.now();
          db.prepare('INSERT INTO account_friends VALUES(?,?,?)').run(username,sender,since);
          db.prepare('INSERT INTO account_friends VALUES(?,?,?)').run(sender,username,since);
        }
        db.prepare('DELETE FROM friend_requests WHERE id=?').run(p.id);db.exec('COMMIT');
        return op==='friend-accept'?{added:true,username:r.sender}:{declined:true,id:p.id};
      }catch(e){db.exec('ROLLBACK');throw e;}
    }
    if(op==='friend-remove') {
      if(Object.keys(p).sort().join(',')!=='token,username')throw new Error('Invalid account request');
      const friend=accountUsername(p.username);
      db.exec('BEGIN IMMEDIATE');
      try {
        if(!db.prepare('SELECT 1 FROM account_friends WHERE username=? AND friend=?').get(username,friend))throw new Error('Friend not found');
        db.prepare('DELETE FROM account_friends WHERE (username=? AND friend=?) OR (username=? AND friend=?)').run(username,friend,friend,username);
        // A removed friend must not keep a live hosting invitation (or friend request) addressed to or from you.
        db.prepare('DELETE FROM requests WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?)').run(username,friend,friend,username);
        db.prepare('DELETE FROM friend_requests WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?)').run(username,friend,friend,username);
        db.exec('COMMIT');return {removed:true,username:friend};
      }catch(e){db.exec('ROLLBACK');throw e;}
    }
    if(op==='update-profile') {
      const keys=Object.keys(p).sort().join(',');
      if(keys!=='currentPassword,token,username'&&keys!=='currentPassword,newPassword,token,username')throw new Error('Invalid account request');
      this.limit('auth:'+ip,10);
      const nextUsername=accountUsername(p.username), secret=accountPassword(p.currentPassword);
      const newSecret=keys.includes('newPassword')?accountPassword(p.newPassword):undefined;
      if(this.hashing>=2)throw new Error('Service is busy; try again shortly');
      const row=db.prepare('SELECT salt,hash FROM accounts WHERE username=?').get(username)!;
      let salt=row.salt as string, hash=row.hash as string;
      // Hold one hashing slot across both derivations; at most two account jobs derive concurrently.
      this.hashing++;
      try {
        const hashed=await hashPassword(secret,salt);
        if(!timingSafeEqual(hashed,Buffer.from(hash,'hex')))throw new Error('Current password is incorrect');
        if(newSecret!==undefined){salt=randomBytes(32).toString('hex');hash=(await hashPassword(newSecret,salt)).toString('hex');}
      } finally {this.hashing--;}
      db.exec('BEGIN IMMEDIATE');
      try {
        if(this.session(p.token,fp)!==username)throw new Error('Account changed; sign in again');
        const current=db.prepare('SELECT salt,hash FROM accounts WHERE username=?').get(username);
        if(!current||current.salt!==row.salt||current.hash!==row.hash)throw new Error('Account changed; sign in again');
        if(nextUsername!==username) {
          if(db.prepare('SELECT 1 FROM accounts WHERE username=?').get(nextUsername))throw new Error('That username is taken');
          // Insert before moving the session foreign keys; the original credentials and device bindings remain intact.
          db.prepare('INSERT INTO accounts VALUES(?,?,?)').run(nextUsername,row.salt as string,row.hash as string);
          db.prepare('UPDATE sessions SET username=? WHERE username=?').run(nextUsername,username);
          db.prepare('UPDATE requests SET sender=? WHERE sender=?').run(nextUsername,username);
          db.prepare('UPDATE requests SET recipient=? WHERE recipient=?').run(nextUsername,username);
          db.prepare('UPDATE friend_requests SET sender=? WHERE sender=?').run(nextUsername,username);
          db.prepare('UPDATE friend_requests SET recipient=? WHERE recipient=?').run(nextUsername,username);
          db.prepare('UPDATE account_friends SET username=? WHERE username=?').run(nextUsername,username);
          db.prepare('UPDATE account_friends SET friend=? WHERE friend=?').run(nextUsername,username);
          // The look travels with the account; a stale row left under the new name (a rename made by older code) yields.
          db.prepare('DELETE FROM profiles WHERE username=?').run(nextUsername);
          db.prepare('UPDATE profiles SET username=? WHERE username=?').run(nextUsername,username);
          db.prepare('DELETE FROM group_links WHERE username=?').run(nextUsername);
          db.prepare('UPDATE group_links SET username=? WHERE username=?').run(nextUsername,username);
          db.prepare('DELETE FROM accounts WHERE username=?').run(username);
        }
        if(newSecret!==undefined) {
          db.prepare('UPDATE accounts SET salt=?,hash=? WHERE username=?').run(salt,hash,nextUsername);
          db.prepare('DELETE FROM sessions WHERE username=? AND digest<>?').run(nextUsername,digest(p.token as string));
        }
        db.exec('COMMIT');
      } catch(e) {db.exec('ROLLBACK');throw e;}
      return {username:nextUsername};
    }
    if(op==='profile-get') {
      if(Object.keys(p).sort().join(',')!=='token,usernames'||!Array.isArray(p.usernames)||!p.usernames.length||p.usernames.length>MAX_PROFILE_BATCH)throw new Error('Invalid account request');
      const names=[...new Set(p.usernames.map(name=>accountUsername(name)))];
      // Strangers get nothing back for a name, exactly as for one that does not exist.
      const profiles=names.filter(name=>db.prepare('SELECT 1 FROM accounts WHERE username=?').get(name)&&this.canSee(username,name)).map(name=>this.profileRow(name));
      return {profiles};
    }
    if(op==='profile-set') {
      if(Object.keys(p).sort().join(',')!=='bio,color,token')throw new Error('Invalid account request');
      this.limit('profile:'+username,30);
      const color=profileColor(p.color),bio=profileBio(p.bio);
      this.saveProfile(username,{color,bio});
      return this.profileRow(username);
    }
    if(op==='profile-photo-set') {
      if(!photo)throw new Error('Invalid account request');
      validateProfilePhoto(photo);
      const hash=createHash('sha256').update(photo).digest('hex');
      this.saveProfile(username,{photo:hash,photoData:photo});
      return {photo:hash};
    }
    if(op==='profile-photo-remove') {
      if(Object.keys(p).join(',')!=='token')throw new Error('Invalid account request');
      this.limit('profile:'+username,30);
      this.saveProfile(username,{photo:null,photoData:null});
      return {photo:null};
    }
    if(op==='profile-photo') {
      if(Object.keys(p).sort().join(',')!=='token,username')throw new Error('Invalid account request');
      const target=accountUsername(p.username);
      const row=this.canSee(username,target)?db.prepare('SELECT photo,photo_data FROM profiles WHERE username=? AND photo IS NOT NULL').get(target):undefined;
      if(!row||!row.photo_data)throw new Error('Profile photo not found');
      return {username:target,photo:row.photo,data:Buffer.from(row.photo_data as Uint8Array).toString('base64')};
    }
    if(op==='me') {if(Object.keys(p).join(',')!=='token')throw new Error('Invalid account request');return {username};}
    if(op==='client-version') {
      // Which Seed Hosting this signed-in PC runs, so a friend inviting it (or invited by it) can be told it is too old.
      if(Object.keys(p).sort().join(',')!=='token,version'||!validAppVersion(p.version))throw new Error('Invalid account request');
      db.prepare('UPDATE sessions SET version=? WHERE digest=? AND fingerprint=?').run(p.version,digest(p.token as string),fp);
      return {version:p.version};
    }
    if(op==='logout') {if(Object.keys(p).join(',')!=='token')throw new Error('Invalid account request');db.prepare('DELETE FROM sessions WHERE digest=?').run(digest(p.token as string));return {signedOut:true};}
    if(op==='lookup') {
      if(Object.keys(p).sort().join(',')!=='token,username')throw new Error('Invalid account request');
      const recipient=accountUsername(p.username);
      if(recipient===username)throw new Error('You cannot invite yourself');
      // Hosting invitations carry a relay address the recipient may trust and join: strangers never get one.
      if(!db.prepare('SELECT 1 FROM account_friends WHERE username=? AND friend=?').get(username,recipient))throw new Error('Add this person as a friend before inviting them');
      const rows=db.prepare('SELECT fingerprint,version FROM sessions WHERE username=? AND expires>? ORDER BY expires DESC').all(recipient,Date.now());
      const devices:string[]=[],versions:(string|null)[]=[];
      for(const r of rows)if(!devices.includes(r.fingerprint as string)){devices.push(r.fingerprint as string);versions.push(validAppVersion(r.version)?r.version:null);}
      if(!devices.length)throw new Error('That username is not available; ask your friend to sign in');
      // versions[i] is the Seed Hosting version devices[i] reported, or null when that PC's app never reports one.
      return {username:recipient,devices,versions};
    }
    db.prepare('DELETE FROM requests WHERE expires<=?').run(Date.now());
    if(op==='send') {
      if(Object.keys(p).sort().join(',')!=='code,fingerprint,token,username' || !fingerprintOK(p.fingerprint) || typeof p.code!=='string' || p.code.length>1500)throw new Error('Invalid friend request');
      const recipient=accountUsername(p.username);
      if(recipient===username)throw new Error('You cannot invite yourself');
      if(!db.prepare('SELECT 1 FROM account_friends WHERE username=? AND friend=?').get(username,recipient))throw new Error('Add this person as a friend before inviting them');
      if(!db.prepare('SELECT 1 FROM sessions WHERE username=? AND fingerprint=? AND expires>?').get(recipient,p.fingerprint,Date.now()))throw new Error('Friend must sign in on that PC first');
      const invite=decodeInvite(p.code), expires=invite.expiresAt*1000;
      if(expires<=Date.now() || expires>Date.now()+31*DAY)throw new Error('Invalid invitation expiry');
      // Scope replacement to this sender, recipient device AND hosting group.
      // Fresh IDs fence stale inbox views; exact delivery retries preserve the ID.
      const pending=db.prepare('SELECT id,code FROM requests WHERE sender=? AND recipient=? AND fingerprint=?').all(username,recipient,p.fingerprint);
      const sameGroup=pending.find(row=>{try{return decodeInvite(row.code as string).relayFingerprint===invite.relayFingerprint}catch{return false}});
      if(sameGroup?.code===p.code)return {id:sameGroup.id};
      if(!sameGroup&&(Number(db.prepare('SELECT COUNT(*) AS n FROM requests WHERE sender=?').get(username)!.n)>=30 || Number(db.prepare('SELECT COUNT(*) AS n FROM requests WHERE recipient=?').get(recipient)!.n)>=100))throw new Error('Too many pending invitations');
      const id=randomUUID();
      db.exec('BEGIN IMMEDIATE');
      try {
        if(sameGroup)db.prepare('DELETE FROM requests WHERE id=?').run(sameGroup.id as string);
        const sender=db.prepare('SELECT version FROM sessions WHERE digest=? AND fingerprint=?').get(digest(p.token as string),fp);
        db.prepare('INSERT INTO requests(id,sender,recipient,fingerprint,code,expires,version) VALUES(?,?,?,?,?,?,?)').run(id,username,recipient,p.fingerprint,p.code,expires,validAppVersion(sender?.version)?sender!.version as string:null);
        this.linkGroup(invite.relayFingerprint,username,recipient);
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return {id};
    }
    if(op==='retract') {
      // A disbanded or replaced group can never admit anyone again: its owner withdraws the invitations already
      // delivered for it. Sender-scoped: only the signed-in account's own requests for that exact group are removed,
      // for every recipient; nobody can withdraw another sender's invitation or one they received.
      if(Object.keys(p).sort().join(',')!=='relayFingerprint,token'||!fingerprintOK(p.relayFingerprint))throw new Error('Invalid account request');
      this.limit('retract:'+username,30);
      const ids=db.prepare('SELECT id,code FROM requests WHERE sender=?').all(username)
        .filter(row=>{try{return decodeInvite(row.code as string).relayFingerprint===p.relayFingerprint}catch{return false}}).map(row=>row.id as string);
      db.exec('BEGIN IMMEDIATE');
      try {
        for(const id of ids)db.prepare('DELETE FROM requests WHERE id=? AND sender=?').run(id,username);
        // A closed group links nobody any more; only its owner can close it here.
        if(db.prepare('SELECT 1 FROM group_links WHERE relay=? AND username=? AND role=?').get(p.relayFingerprint,username,'owner'))db.prepare('DELETE FROM group_links WHERE relay=?').run(p.relayFingerprint);
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return {retracted:ids.length};
    }
    if(op==='sent') {
      if(Object.keys(p).join(',')!=='token')throw new Error('Invalid account request');
      return {ids:db.prepare('SELECT id FROM requests WHERE sender=?').all(username).map(r=>r.id)};
    }
    if(op==='inbox') {
      if(Object.keys(p).join(',')!=='token')throw new Error('Invalid account request');
      // Newest first: an invitation for a group the sender has since replaced must not be the one on top.
      const requests=db.prepare('SELECT id,sender AS "from",code,expires AS expiresAt,version AS fromVersion FROM requests WHERE recipient=? AND fingerprint=? ORDER BY expires DESC,id').all(username,fp);
      return {requests};
    }
    if(op==='request'||op==='dismiss') {
      if(Object.keys(p).sort().join(',')!=='id,token' || typeof p.id!=='string' || !/^[a-f0-9-]{36}$/.test(p.id))throw new Error('Invalid friend request');
      const row=db.prepare('SELECT id,sender AS "from",code,expires AS expiresAt,version AS fromVersion FROM requests WHERE id=? AND recipient=? AND fingerprint=?').get(p.id,username,fp);
      if(!row)throw new Error('Invitation not found');
      if(op==='dismiss'){db.prepare('DELETE FROM requests WHERE id=?').run(p.id);return {dismissed:true};}
      return row;
    }
    throw new Error('Unsupported account operation');
  }
  /** Group members see each other's look. The first account to invite anyone to a group owns its links; an invitation
   *  another account makes for the same group (or a forged one) delivers normally but links nobody. */
  private linkGroup(relay:string,sender:string,recipient:string) {
    const db=this.db!;
    const owner=db.prepare('SELECT username FROM group_links WHERE relay=? AND role=?').get(relay,'owner');
    if(owner&&owner.username!==sender)return;
    if(Number(db.prepare('SELECT COUNT(*) AS n FROM group_links WHERE relay=?').get(relay)!.n)>=100)return;
    if(!owner)db.prepare('INSERT OR IGNORE INTO group_links VALUES(?,?,?)').run(relay,sender,'owner');
    db.prepare('INSERT OR IGNORE INTO group_links VALUES(?,?,?)').run(relay,recipient,'member');
  }
  async close() { this.rendezvous.close(); if(this.listener){await this.listener.close();this.listener=undefined;}this.db?.close();this.db=undefined; }
}

// Only this typed error proves a complete, authenticated service error frame was received.
export class AccountOperationError extends Error {}

export class AccountClient {
  readonly endpoint:AccountEndpoint;
  constructor(private readonly identity:PeerIdentity,endpoint:AccountEndpoint){this.endpoint=accountEndpoint(endpoint);}
  /** `photo` sends image bytes after the request, only once the directory has accepted the session (profile photos). */
  async call(op:string,payload:Record<string,unknown>,photo?:Buffer):Promise<any> {
    const socket=await connectPeer(this.identity,this.endpoint.fingerprint,this.endpoint.host,this.endpoint.port);
    try {
      await writeFrame(socket,{type:'account',version:1,op,payload});
      let reply=await readFrame(socket,262144,10000) as Record<string,unknown>;
      if(photo&&reply?.type==='account-ready'&&Object.keys(reply).join(',')==='type'){
        await writeFrame(socket,{type:'account-photo',data:photo.toString('base64')});
        reply=await readFrame(socket,262144,10000) as Record<string,unknown>;
      }
      if(reply?.type==='account-error'){
        if(Object.keys(reply).sort().join(',')!=='message,type'||typeof reply.message!=='string'||!reply.message||reply.message.length>200)throw new Error('Invalid account service reply');
        throw new AccountOperationError(reply.message);
      }
      if(reply?.type!=='account-result'||!reply.data||typeof reply.data!=='object'||Array.isArray(reply.data))throw new Error('Invalid account service reply');
      return reply.data;
    } finally {socket.destroy();}
  }
}
