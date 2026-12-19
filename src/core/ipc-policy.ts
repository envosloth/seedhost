import { DASHBOARD_METHODS, validateDashboardCall } from './server-dashboard-policy.js';
import { validAdvertise } from './relay-friends-store.js';
import { validateSettings } from './settings.js';
import { isValidEndpointHost } from './endpoints.js';
import { validTimeout, isServerId, MIN_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS } from './saved-state.js';
import { isModKind, isModName } from './mods.js';
import { isGameVersion, isModLoader, isProjectKey, validateModCategory, validateModEnvironment, validateModSort } from './modrinth.js';
import { accountPassword, accountSignInPassword, accountUsername } from './accounts.js';
import { MAX_PROFILE_BATCH, MAX_PROFILE_PHOTO_BYTES, profileBio, profileColor } from './account-profile.js';
import { validateOnboarding } from './onboarding.js';
import { NOTIFY_DESTINATIONS, NOTIFY_KINDS } from './notify-kinds.js';
import { validateSimpleProfileInput } from './java-arguments.js';
import { SUPPORTED_SERVER_LOADERS, type ServerLoader } from './server-setup.js';
import { MIN_BACKUP_RETENTION, MAX_BACKUP_RETENTION } from './hosting-prefs.js';
import { isCrashReportFilename } from './crash-reports.js';
import { isMinecraftPlayerName, isOperatorPlayerAction } from './player-admin.js';
import { isStorageCategory, isStorageScope } from './storage-cleanup.js';
import { ISSUE_TYPES, type IssueType } from './issue-report.js';
/** Optional mod browser filters: a fixed category and "works on" choice, validated against fixed lists. */
const modFilters=(p:Record<string,unknown>)=>({...('category' in p?{category:validateModCategory(p.category)}:{}),...('environment' in p?{environment:validateModEnvironment(p.environment)}:{})});
const NO_PAYLOAD=new Set(['pendingGroupInvite','notifySettings','updateAllMods','keepOnlineRequests','checkHostingGroups','accountFriendPresence','undoModChange','pickMrpack','exportClientMrpack','playitAgentStatus','playitAgentConnect','playitAgentOpenApproval','describeInstalledMods','listHostingGroups','accountFriends','accountFriendRequests','accountStartGroup','accountStatus','accountRequests','accountLogout','playitStatus','playitImport','playitCheck','playitCreate','playitDisconnect','playitSetup','getState','importServer','createSnapshot','startServer','stopServer','startPeerListener','cleanUp','parkAtRelay','claimFromRelay','checkRelay','syncGroupWorld','exportClientPack','createInvite','listFriends','listSnapshots','listServerVersions','discoverJava','pickJava','checkGameGateway','alwaysOnStatus','alwaysOnDisable','alwaysOnNewCode','groupRecoveryStatus','groupAddressSetup','groupHostingOverview',
  // Window chrome acts only on the trusted app window.
  'getWindowState','windowMinimize','windowToggleMaximize','windowToggleFullscreen','windowClose','quitApp','dataLocationInfo','relocateDataLocation','updateStatus','updateCheck','updateDownload','updateInstall']);
const METHODS=new Set(['createGroupInvite','dismissGroupInvite','parseGroupInvite','acceptGroupInviteLink','cancelDisband','dismissDisbandNotice','notify','saveNotifySettings','resetWorld','setGroupMembersCanReset','deleteSnapshot','scanStorage','freeUpSpace','dataLocationInfo','relocateDataLocation','chooseServerImport','chooseServerZip','importServerZip','chooseServerFolder','importServerFolder','clearConsole','getPlayerHead','setWindowTheme','checkHostingGroups','accountFriendPresence','friendAlerts','saveAppHostingPrefs','saveServerHostingPrefs','pickBackupMirrorDir','mirrorLatestBackup','pinSnapshot','listCrashReports','readCrashReport','manageOperator','probeTickHealth','searchModpacks','createServerFromMrpack','previewServerUpgrade','listUpgradeVersions','upgradeServer','previewOptimize','optimizeServer','undoOptimize','forceStopServer','respondIncomingHandoff','openServerFolder','getHostingControlRoute','setHostingControlRoute','setGroupMemberInvites','updateMod','claimPendingGroup','startGroup','recoverStuckHosting','withdrawDirectHandoff','groupHostStats','groupHostConsole','groupConsoleCommand','getServerPerformance',...DASHBOARD_METHODS,...NO_PAYLOAD,'leaveGroup','disbandGroup','renameServer','setServerIcon','setBedrock','publicAddressStatus','publicAddressEnable','publicAddressDisable','publicAddressReapprove','publicAddressOpenApproval','publicAddressReplace','oldAddressRemove','oldAddressKeep','accountUpdateProfile','accountProfiles','accountProfileSave','accountProfilePhoto','accountRegister','accountLogin','accountSend','accountAccept','accountDecline','accountFriendSend','accountFriendAccept','accountFriendDecline','accountFriendRemove','removeFriend','saveProfile','sendCommand','saveSettings','addPeer','sendSnapshot','handoff','recoverStopped','groupRecoveryStatus','saveRelay','addMods','removeMod','searchMods','installMod','saveModTarget','openModPage','previewInvite','joinWithInvite','saveOnboarding','restoreSnapshot','createServer','configureSimpleProfile','saveGameGateway','openSetupLink','openIssueReport','selectServer','deleteServer','alwaysOnEnable','pairAlwaysOn','setupFabricMods','searchSetupMods','sharedInstallLocation','serverMoveInfo','pickServerLocation','moveServerFiles','keepOnlineStatus','keepOnlineSet','keepOnlineApprove','keepOnlineSetUpAddress']);
function boundedString(v:unknown,max:number):v is string{return typeof v==='string'&&v.length<=max&&!v.includes('\0');}
function fingerprint(v:unknown):v is string{return typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);}
function locationToken(v:unknown):v is string|null{return v===null||(typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v));}
export interface TrustedIpcContext {senderId:number;expectedSenderId:number;isMainFrame:boolean}
export function validateCall(method:unknown,payload:unknown,senderUrl:string,expectedUrl:string,context?:TrustedIpcContext):Record<string,any>{
  if(senderUrl!==expectedUrl||!context||!Number.isSafeInteger(context.senderId)||context.senderId<1||context.senderId!==context.expectedSenderId||context.isMainFrame!==true)throw new Error('Untrusted IPC sender');
  if(typeof method!=='string'||!METHODS.has(method))throw new Error('Unknown IPC method');
  if(NO_PAYLOAD.has(method)){
    if(payload!==undefined)throw new Error('Invalid payload: this operation accepts no arguments');
    return {};
  }
  if(method==='saveRelay'){
    if(payload===null)return {relay:null};
    const r=payload as Record<string,unknown>;
    if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).sort().join(',')!=='fingerprint,parkOnStop'||!fingerprint(r.fingerprint)||typeof r.parkOnStop!=='boolean')throw new Error('Invalid relay configuration');
    return {relay:{fingerprint:r.fingerprint,parkOnStop:r.parkOnStop}};
  }
  if(!payload||typeof payload!=='object'||Array.isArray(payload))throw new Error('Invalid payload');
  const p=payload as Record<string,unknown>;
  if(DASHBOARD_METHODS.has(method))return validateDashboardCall(method,p);
  switch(method){
    case 'forceStopServer':
      if(Object.keys(p).sort().join(',')!=='attemptId,serverId'||!isServerId(p.serverId)||typeof p.attemptId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p.attemptId))throw new Error('Invalid shutdown recovery action');
      return {serverId:p.serverId,attemptId:p.attemptId};
    case 'respondIncomingHandoff':
      if(Object.keys(p).sort().join(',')!=='accepted,id'||typeof p.id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(p.id)||typeof p.accepted!=='boolean')throw new Error('Invalid handoff response');
      return {id:p.id,accepted:p.accepted};
    // Both are irreversible custody decisions and are only ever sent after an in-app two-step confirmation.
    case 'recoverStuckHosting':
    case 'withdrawDirectHandoff':
      if(Object.keys(p).join(',')!=='confirmed'||p.confirmed!==true)throw new Error('Invalid recovery confirmation');
      return {confirmed:true};
    // Read-only: who hosts this group server right now and that PC's live stats.
    case 'getPlayerHead':{
      const keyList=Object.keys(p).sort().join(',');
      if(keyList!=='id,name'&&keyList!=='id,name,uuid')throw new Error('Invalid player head request');
      if(!isServerId(p.id)||!isMinecraftPlayerName(p.name))throw new Error('Invalid player head request');
      if('uuid' in p&&p.uuid!==null&&p.uuid!==undefined&&(typeof p.uuid!=='string'||!/^[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}$/.test(p.uuid)))throw new Error('Invalid player head request');
      return {id:p.id,name:p.name,...(typeof p.uuid==='string'?{uuid:p.uuid}:{})};
    }
    case 'groupHostStats':
    case 'openServerFolder':
      if(Object.keys(p).join(',')!=='id'||!isServerId(p.id))throw new Error('Invalid server id');
      return {id:p.id};
    case 'groupHostConsole':{
      const keyList=Object.keys(p).sort().join(',');
      if((keyList!=='id'&&keyList!=='after,id')||!isServerId(p.id))throw new Error('Invalid console request');
      const after='after' in p?p.after:0;
      if(typeof after!=='number'||!Number.isSafeInteger(after)||after<0)throw new Error('Invalid console cursor');
      return {id:p.id,after};
    }
    case 'groupConsoleCommand':
      if(Object.keys(p).sort().join(',')!=='command,id'||!isServerId(p.id)||!boundedString(p.command,1024)||/[\r\n]/.test(p.command)||!p.command.trim())throw new Error('Invalid console command');
      return {id:p.id,command:p.command};
    case 'accountRegister':
      if(Object.keys(p).sort().join(',')!=='password,username')throw new Error('Invalid account request');
      return {username:accountUsername(p.username),password:accountPassword(p.password)};
    case 'accountLogin':
      if(Object.keys(p).sort().join(',')!=='password,username')throw new Error('Invalid account request');
      return {username:accountUsername(p.username),password:accountSignInPassword(p.password)};
    case 'accountUpdateProfile':
      if(Object.keys(p).sort().join(',')!==('newPassword' in p?'currentPassword,newPassword,username':'currentPassword,username'))throw new Error('Invalid account profile request');
      return {username:accountUsername(p.username),currentPassword:accountSignInPassword(p.currentPassword),...('newPassword' in p?{newPassword:accountPassword(p.newPassword)}:{})};
    case 'accountProfiles':
      if(!['usernames','fresh,usernames'].includes(Object.keys(p).sort().join(','))||!Array.isArray(p.usernames)||!p.usernames.length||p.usernames.length>MAX_PROFILE_BATCH||('fresh' in p&&typeof p.fresh!=='boolean'))throw new Error('Invalid profile request');
      return {usernames:p.usernames.map(name=>accountUsername(name)),fresh:p.fresh===true};
    case 'accountProfileSave':
      if(Object.keys(p).sort().join(',')!=='bio,color')throw new Error('Invalid profile request');
      return {color:profileColor(p.color),bio:profileBio(p.bio)};
    case 'accountProfilePhoto':
      // The bytes themselves are checked (type, size, dimensions) by the account code before anything is uploaded.
      if(Object.keys(p).join(',')!=='data'||!(p.data===null||(typeof p.data==='string'&&p.data.length>0&&p.data.length<=Math.ceil(MAX_PROFILE_PHOTO_BYTES/3)*4&&p.data.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(p.data))))throw new Error('Invalid profile photo');
      return {data:p.data};
    case 'accountSend':
      if(Object.keys(p).sort().join(',')!=='fingerprint,serverId,username'||!fingerprint(p.fingerprint)||!(p.serverId===null||isServerId(p.serverId)))throw new Error('Invalid hosting group');
      return {username:accountUsername(p.username),fingerprint:p.fingerprint,serverId:p.serverId};
    case 'createGroupInvite':
      if(Object.keys(p).sort().join(',')!=='fingerprint,serverId'||!fingerprint(p.fingerprint)||!(p.serverId===null||isServerId(p.serverId)))throw new Error('Invalid hosting group');
      return {fingerprint:p.fingerprint,serverId:p.serverId};
    case 'dismissGroupInvite':
      if(Object.keys(p).join(',')!=='token'||typeof p.token!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(p.token))throw new Error('Invalid group invite');
      return {token:p.token};
    case 'parseGroupInvite':
      if(Object.keys(p).join(',')!=='input'||!boundedString(p.input,4096)||!p.input.trim())throw new Error('Invalid group invite link');
      return {input:p.input};
    case 'acceptGroupInviteLink':
      if(Object.keys(p).sort().join(',')!=='name,token'||typeof p.token!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(p.token)||!boundedString(p.name,50)||!p.name.trim()||/[\u0000-\u001f\u007f]/.test(p.name))throw new Error('Invalid group invite or name');
      return {token:p.token,name:p.name.trim()};
    case 'accountAccept':case 'accountDecline':
      if(Object.keys(p).join(',')!=='id'||typeof p.id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(p.id))throw new Error('Invalid friend request');
      return {id:p.id};
    case 'accountFriendSend':case 'accountFriendRemove':
      if(Object.keys(p).join(',')!=='username')throw new Error('Invalid username');
      return {username:accountUsername(p.username)};
    case 'accountFriendAccept':case 'accountFriendDecline':
      if(Object.keys(p).join(',')!=='id'||typeof p.id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(p.id))throw new Error('Invalid friend request');
      return {id:p.id};
    case 'friendAlerts':{
      // Requests and invitations waiting on this PC: the count for the badge/tray, and the newest one to announce.
      if(Object.keys(p).sort().join(',')!=='alert,count'||!Number.isSafeInteger(p.count)||(p.count as number)<0||(p.count as number)>999)throw new Error('Invalid alert');
      if(p.alert===null)return {count:p.count,alert:null};
      const a=p.alert as Record<string,unknown>;
      if(!a||typeof a!=='object'||Array.isArray(a)||!['friend','hosting'].includes(a.kind as string)||Object.keys(a).sort().join(',')!==(a.kind==='hosting'?'from,group,kind':'from,kind'))throw new Error('Invalid alert');
      if(a.kind==='hosting'&&(!boundedString(a.group,100)||!(a.group as string).trim()||/[\u0000-\u001f\u007f]/.test(a.group as string)))throw new Error('Invalid alert');
      let from:string;try{from=accountUsername(a.from);}catch{throw new Error('Invalid alert');}
      if(from!==a.from)throw new Error('Invalid alert');
      return {count:p.count,alert:a.kind==='hosting'?{kind:'hosting',from,group:a.group}:{kind:'friend',from}};
    }
    case 'leaveGroup':
      if(Object.keys(p).sort().join(',')!=='fingerprint,id'||(p.id!==null&&!isServerId(p.id))||!fingerprint(p.fingerprint))throw new Error('Invalid server group');
      return {id:p.id,fingerprint:p.fingerprint};
    case 'cancelDisband':
      if(Object.keys(p).join(',')!=='fingerprint'||!fingerprint(p.fingerprint))throw new Error('Invalid group');return {fingerprint:p.fingerprint};
    case 'dismissDisbandNotice':
      if(Object.keys(p).join(',')!=='id'||typeof p.id!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(p.id))throw new Error('Invalid notice');return {id:p.id};
    case 'disbandGroup':
      if(Object.keys(p).sort().join(',')!=='fingerprint,id'||!isServerId(p.id)||!fingerprint(p.fingerprint))throw new Error('Invalid server group');
      return {id:p.id,fingerprint:p.fingerprint};
    case 'setHostingControlRoute':
      if(Object.keys(p).sort().join(',')!=='fingerprint,host,port'||!fingerprint(p.fingerprint)||!validAdvertise({host:p.host,port:p.port}))throw new Error('Invalid advertised control route');
      return {fingerprint:p.fingerprint,host:p.host,port:p.port};
    case 'setGroupMemberInvites':
      if(Object.keys(p).sort().join(',')!=='enabled,fingerprint'||!fingerprint(p.fingerprint)||typeof p.enabled!=='boolean')throw new Error('Invalid group invitation setting');
      return {fingerprint:p.fingerprint,enabled:p.enabled};
    case 'setGroupMembersCanReset':
      if(Object.keys(p).sort().join(',')!=='enabled,fingerprint'||!fingerprint(p.fingerprint)||typeof p.enabled!=='boolean')throw new Error('Invalid world reset setting');
      return {fingerprint:p.fingerprint,enabled:p.enabled};
    case 'resetWorld':{
      const keys=Object.keys(p).sort().join(',');
      if((keys!=='id,seedMode'&&keys!=='customSeed,id,seedMode')||!isServerId(p.id)||!['random','same','custom'].includes(p.seedMode as string))throw new Error('Invalid world reset request');
      if(p.seedMode==='custom'){
        if(typeof p.customSeed!=='string'||!p.customSeed.trim()||p.customSeed.trim().length>128||/[\x00-\x1f\x7f]/.test(p.customSeed)||/[\ud800-\udfff]/u.test(p.customSeed))throw new Error('Invalid custom seed');
        return {id:p.id,seedMode:'custom',customSeed:p.customSeed.trim()};
      }
      if('customSeed' in p)throw new Error('Invalid world reset request');
      return {id:p.id,seedMode:p.seedMode};
    }
    case 'keepOnlineSet':
      if(Object.keys(p).sort().join(',')!=='fingerprint,mode'||!fingerprint(p.fingerprint)||!['off','address','server'].includes(p.mode as string))throw new Error('Invalid keep-online setting');
      return {fingerprint:p.fingerprint,mode:p.mode};
    case 'keepOnlineApprove':
      if(Object.keys(p).sort().join(',')!=='allow,device,fingerprint'||!fingerprint(p.fingerprint)||!fingerprint(p.device)||typeof p.allow!=='boolean')throw new Error('Invalid keep-online approval');
      return {fingerprint:p.fingerprint,device:p.device,allow:p.allow};
    case 'keepOnlineStatus':
    case 'keepOnlineSetUpAddress':
    case 'sharedInstallLocation':
    case 'getHostingControlRoute':
    case 'removeFriend':
      if(Object.keys(p).join(',')!=='fingerprint'||!fingerprint(p.fingerprint))throw new Error('Invalid friend');
      return {fingerprint:p.fingerprint};
    case 'startGroup':
    case 'claimPendingGroup':{
      const keys=Object.keys(p).sort().join(',');
      if(keys==='fingerprint'&&fingerprint(p.fingerprint))return {fingerprint:p.fingerprint};
      if(keys==='fingerprint,locationToken'&&fingerprint(p.fingerprint)&&locationToken(p.locationToken))return {fingerprint:p.fingerprint,locationToken:p.locationToken};
      throw new Error('Invalid hosting group request');
    }
    case 'serverMoveInfo':
      if(Object.keys(p).join(',')!=='id'||!isServerId(p.id))throw new Error('Invalid server id');
      return {id:p.id};
    case 'pickServerLocation':
      if(Object.keys(p).join(',')!=='serverId'||(p.serverId!==null&&!isServerId(p.serverId)))throw new Error('Invalid server location picker request');
      return {serverId:p.serverId};
    case 'moveServerFiles':
      if(Object.keys(p).sort().join(',')!=='id,locationToken'||!isServerId(p.id)||!locationToken(p.locationToken))throw new Error('Invalid server move request');
      return {id:p.id,locationToken:p.locationToken};
    case 'createServer':
      // The setup guide may add its world choices: difficulty and Hardcore (both optional).
      if(Object.keys(p).filter(key=>!['difficulty','hardcore','seed','worldType'].includes(key)).sort().join(',')!=='eulaAccepted,gameVersion,javaExecutable,loader,memoryMiB,name'||
        (p.seed!==undefined&&(!boundedString(p.seed,128)||/[\x00-\x1f\x7f]/.test(p.seed)))||
        (p.worldType!==undefined&& !['normal','flat','amplified','large_biomes'].includes(p.worldType as string))||
        (p.difficulty!==undefined&&!['peaceful','easy','normal','hard'].includes(p.difficulty as string))||(p.hardcore!==undefined&&typeof p.hardcore!=='boolean')||
        !boundedString(p.name,80)||!p.name.trim()||/[\x00-\x1f]/.test(p.name)||
        !(SUPPORTED_SERVER_LOADERS as readonly string[]).includes(String(p.loader))||!isGameVersion(p.gameVersion)||
        // Empty Java = automatic (found or installed by the main process).
        !boundedString(p.javaExecutable,4096)||(p.javaExecutable!==''&&!p.javaExecutable.trim())||/[\r\n]/.test(p.javaExecutable)||
        !Number.isInteger(p.memoryMiB)||Number(p.memoryMiB)<512||Number(p.memoryMiB)>65536||typeof p.eulaAccepted!=='boolean')throw new Error('Invalid new server configuration');
      return {...p};
    case 'configureSimpleProfile':
      return {...validateSimpleProfileInput(p)};
    case 'saveGameGateway':
      if(Object.keys(p).sort().join(',')!=='enabled,localPort'||typeof p.enabled!=='boolean'||!Number.isInteger(p.localPort)||Number(p.localPort)<1||Number(p.localPort)>65535)throw new Error('Invalid game gateway configuration');
      return {enabled:p.enabled,localPort:p.localPort};
    case 'openSetupLink':
      if(Object.keys(p).join(',')!=='page'||!['eula','java','fabric','paper','purpur','neoforge','forge','modrinth','relay','playit-agents'].includes(p.page as string))throw new Error('Invalid setup link');
      return {page:p.page};
    case 'openIssueReport':{
      if(Object.keys(p).sort().join(',')!=='description,expected,extra,server,steps,title,types')throw new Error('Invalid issue report');
      const reportText=(v:unknown,max:number,multiline=false):v is string=>typeof v==='string'&&v.length<=max&&(multiline?!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v):!/[\u0000-\u001f\u007f]/.test(v));
      if(!Array.isArray(p.types)||p.types.length<1||p.types.length>ISSUE_TYPES.length||new Set(p.types).size!==p.types.length||p.types.some(t=>typeof t!=='string'||!ISSUE_TYPES.includes(t as IssueType)))throw new Error('Invalid issue report types');
      if(!reportText(p.title,120)||!p.title.trim()||!reportText(p.description,4000,true)||!p.description.trim()||!reportText(p.steps,2000,true)||!reportText(p.expected,1000,true)||!reportText(p.server,120)||!reportText(p.extra,2000,true))throw new Error('Invalid issue report');
      return {types:p.types.slice() as IssueType[],title:p.title.trim(),description:p.description.trim(),steps:p.steps.trim(),expected:p.expected.trim(),server:p.server.trim(),extra:p.extra.trim()};
    }
    case 'alwaysOnEnable':
      if(Object.keys(p).join(',')!=='name'||!boundedString(p.name,60)||!p.name.trim()||/[\x00-\x1f\x7f]/.test(p.name))throw new Error('Invalid always-on PC name');
      return {name:p.name.trim()};
    case 'pairAlwaysOn':
      if(Object.keys(p).sort().join(',')!=='code,name'||!boundedString(p.code,64)||!/^[0-9A-Za-z\s-]{12,40}$/.test(p.code)||!boundedString(p.name,60)||!p.name.trim()||/[\x00-\x1f\x7f]/.test(p.name))throw new Error('Invalid pairing code or name');
      return {code:p.code,name:p.name};
    case 'setupFabricMods':{
      const keys=Object.keys(p);
      if(!keys.includes('projectIds')||keys.some(k=>k!=='projectIds'&&k!=='targets')||!Array.isArray(p.projectIds)||p.projectIds.length>50||!p.projectIds.every(isProjectKey)||new Set(p.projectIds).size!==p.projectIds.length)throw new Error('Invalid mod selection');
      const projectIds=[...(p.projectIds as string[])];
      if(!('targets' in p))return {projectIds};
      // Where each picked mod goes: only picked ids, each to one or both sides, nothing else.
      const t=p.targets;
      if(!t||typeof t!=='object'||Array.isArray(t))throw new Error('Invalid mod targets');
      const targets=new Map<string,string[]>();
      for(const [id,sides] of Object.entries(t as Record<string,unknown>)){
        if(!projectIds.includes(id)||!Array.isArray(sides)||sides.length<1||sides.length>2||!sides.every(isModKind)||new Set(sides).size!==sides.length)throw new Error('Invalid mod targets');
        targets.set(id,[...(sides as string[])]);
      }
      return {projectIds,targets:Object.fromEntries(targets)};
    }
    case 'searchSetupMods':{
      const allowedKeys=new Set(['gameVersion','offset','query','sort','loader','category','environment']);
      if(Object.keys(p).some(k=>!allowedKeys.has(k))||!('gameVersion' in p)||!('offset' in p)||!('query' in p)||!boundedString(p.query,200)||!isGameVersion(p.gameVersion)||!Number.isSafeInteger(p.offset)||Number(p.offset)<0||Number(p.offset)>10000||('loader' in p&&!isModLoader(p.loader)))throw new Error('Invalid mod search');
      return {query:p.query,gameVersion:p.gameVersion,offset:p.offset,...('loader' in p?{loader:p.loader}:{}),...('sort' in p?{sort:validateModSort(p.sort)}:{}),...modFilters(p)};
    }
    case 'setWindowTheme':
      if(Object.keys(p).join(',')!=='theme'||(p.theme!=='dark'&&p.theme!=='light'&&p.theme!=='system'))throw new Error('Invalid window theme');
      return {theme:p.theme};
    case 'notify':{
      // One important event for the notification system: bounded plain text, a known kind and destination.
      const keys=Object.keys(p).sort().join(',');
      const allowed=['body,destination,key,kind,title','body,destination,key,kind,serverId,title','body,destination,fingerprint,key,kind,title','body,destination,fingerprint,key,kind,serverId,title'];
      const line=(v:unknown,max:number,empty=false)=>boundedString(v,max)&&(empty||v.trim().length>0)&&!/[\u0000-\u001f\u007f]/.test(v);
      if(!allowed.includes(keys)||!line(p.key,300)||typeof p.kind!=='string'||!Object.hasOwn(NOTIFY_KINDS,p.kind)||!line(p.title,160)||!line(p.body,200,true)||!(NOTIFY_DESTINATIONS as readonly string[]).includes(p.destination as string)
        ||(p.serverId!==undefined&&!isServerId(p.serverId))||(p.fingerprint!==undefined&&!fingerprint(p.fingerprint)))throw new Error('Invalid notification');
      return {key:p.key,kind:p.kind,title:p.title,body:p.body,destination:p.destination,...(p.serverId!==undefined?{serverId:p.serverId}:{}),...(p.fingerprint!==undefined?{fingerprint:p.fingerprint}:{})};
    }
    case 'saveNotifySettings':
      if(Object.keys(p).sort().join(',')!=='sound,windows'||typeof p.windows!=='boolean'||typeof p.sound!=='boolean')throw new Error('Invalid notification settings');
      return {windows:p.windows,sound:p.sound};
    case 'saveAppHostingPrefs':
      if(Object.keys(p).join(',')!=='startMinimizedToTray'||typeof p.startMinimizedToTray!=='boolean')throw new Error('Invalid app hosting preferences');
      return {startMinimizedToTray:p.startMinimizedToTray};
    case 'saveServerHostingPrefs':{
      if(!isServerId(p.id))throw new Error('Invalid server id');
      const allowed=new Set(['id','autoStart','autoRestartOnCrash','backupRetentionCount','clearBackupMirrorDir']);
      const keys=Object.keys(p);
      if(keys.length<2||keys.some(k=>!allowed.has(k)))throw new Error('Invalid server hosting preferences');
      const out:Record<string,unknown>={id:p.id};
      if('autoStart' in p){if(typeof p.autoStart!=='boolean')throw new Error('Invalid autoStart flag');out.autoStart=p.autoStart;}
      if('autoRestartOnCrash' in p){if(typeof p.autoRestartOnCrash!=='boolean')throw new Error('Invalid autoRestartOnCrash flag');out.autoRestartOnCrash=p.autoRestartOnCrash;}
      if('backupRetentionCount' in p){if(typeof p.backupRetentionCount!=='number'||!Number.isInteger(p.backupRetentionCount)||p.backupRetentionCount<MIN_BACKUP_RETENTION||p.backupRetentionCount>MAX_BACKUP_RETENTION)throw new Error('Invalid backup retention count');out.backupRetentionCount=p.backupRetentionCount;}
      if('clearBackupMirrorDir' in p){if(p.clearBackupMirrorDir!==true)throw new Error('Invalid clearBackupMirrorDir flag');out.clearBackupMirrorDir=true;}
      return out;
    }
    case 'pickBackupMirrorDir':
    case 'mirrorLatestBackup':
    case 'listCrashReports':
    case 'probeTickHealth':
    case 'getServerPerformance':
      if(Object.keys(p).join(',')!=='id'||!isServerId(p.id))throw new Error('Invalid server id');
      return {id:p.id};
    case 'pinSnapshot':
      if(Object.keys(p).sort().join(',')!=='id,pinned,snapshotId'||!isServerId(p.id)||!fingerprint(p.snapshotId)||typeof p.pinned!=='boolean')throw new Error('Invalid snapshot pin request');
      return {id:p.id,snapshotId:p.snapshotId,pinned:p.pinned};
    case 'deleteSnapshot':
      if(Object.keys(p).sort().join(',')!=='id,snapshotId'||!isServerId(p.id))throw new Error('Invalid server id');
      if(!fingerprint(p.snapshotId))throw new Error('Invalid backup');
      return {id:p.id,snapshotId:p.snapshotId};
    case 'scanStorage':
      if(Object.keys(p).join(',')!=='scope'||!isStorageScope(p.scope))throw new Error('Invalid storage scope');
      return {scope:p.scope};
    case 'freeUpSpace':
      if(Object.keys(p).sort().join(',')!=='categories,scope'||!isStorageScope(p.scope))throw new Error('Invalid storage scope');
      if(!Array.isArray(p.categories)||p.categories.length>16||!p.categories.every(isStorageCategory)||new Set(p.categories).size!==p.categories.length)throw new Error('Invalid storage categories');
      return {scope:p.scope,categories:[...p.categories]};
    case 'readCrashReport':
      if(Object.keys(p).sort().join(',')!=='filename,id'||!isServerId(p.id)||!isCrashReportFilename(p.filename))throw new Error('Invalid crash report request');
      return {id:p.id,filename:p.filename};
    case 'manageOperator':
      if(Object.keys(p).sort().join(',')!=='action,id,name'||!isServerId(p.id)||!isOperatorPlayerAction(p.action)||!isMinecraftPlayerName(p.name))throw new Error('Invalid operator action or Minecraft name');
      return {id:p.id,action:p.action,name:p.name};
    case 'searchModpacks':{
      const allowed=new Set(['query','offset','gameVersion','loader','sort']);
      if(Object.keys(p).some(k=>!allowed.has(k))||!('query' in p)||!('offset' in p)||!boundedString(p.query,200)||!Number.isSafeInteger(p.offset)||Number(p.offset)<0||Number(p.offset)>10000||('gameVersion' in p&&p.gameVersion!==''&&!isGameVersion(p.gameVersion))||('loader' in p&&p.loader!==''&&!isModLoader(p.loader)))throw new Error('Invalid modpack search');
      return {query:p.query,offset:p.offset,...('gameVersion' in p&&p.gameVersion?{gameVersion:p.gameVersion}:{}),...('loader' in p&&p.loader?{loader:p.loader}:{}),...('sort' in p?{sort:validateModSort(p.sort)}:{})};
    }
    case 'chooseServerZip':{
      // {} opens the native picker; a dropped file arrives as one absolute .zip path (turned into a path by the preload).
      const keys=Object.keys(p);
      if(keys.length===0)return {};
      if(keys.length!==1||keys[0]!=='path'||!boundedString(p.path,4096)||/[\0\r\n]/.test(p.path)||!/\.zip$/i.test(p.path)||!(/^[A-Za-z]:[\\/]/.test(p.path)||p.path.startsWith('/')))throw new Error('Invalid server .zip choice');
      return {path:p.path};
    }
    case 'importServerZip':{
      if(Object.keys(p).sort().join(',')!=='eulaAccepted,name,token'||typeof p.token!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p.token)||!boundedString(p.name,100)||!p.name.trim()||/[\x00-\x1f\x7f]/.test(p.name)||typeof p.eulaAccepted!=='boolean')throw new Error('Invalid server .zip import');
      return {token:p.token,name:p.name,eulaAccepted:p.eulaAccepted};
    }
    case 'chooseServerImport':
    case 'chooseServerFolder':{
      // {} opens the native folder picker; a dropped folder arrives as one absolute path (turned into a path by the preload).
      const keys=Object.keys(p);
      if(keys.length===0)return {};
      if(keys.length!==1||keys[0]!=='path'||!boundedString(p.path,4096)||/[\0\r\n]/.test(p.path)||!(/^[A-Za-z]:[\\/]/.test(p.path)||p.path.startsWith('/')))throw new Error('Invalid server folder choice');
      return {path:p.path};
    }
    case 'importServerFolder':{
      if(Object.keys(p).sort().join(',')!=='eulaAccepted,name,token'||typeof p.token!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p.token)||!boundedString(p.name,100)||!p.name.trim()||/[\x00-\x1f\x7f]/.test(p.name)||typeof p.eulaAccepted!=='boolean')throw new Error('Invalid server folder import');
      return {token:p.token,name:p.name,eulaAccepted:p.eulaAccepted};
    }
    // The console's Clear button: one world's on-screen output.
    case 'clearConsole':
      if(Object.keys(p).join(',')!=='id'||!isServerId(p.id))throw new Error('Invalid server id');
      return {id:p.id};
    case 'createServerFromMrpack':{
      const isModrinth=p.source==='modrinth'&&Object.keys(p).sort().join(',')==='eulaAccepted,javaExecutable,memoryMiB,name,projectId,source'&&isProjectKey(p.projectId);
      const isLocal=p.source==='local'&&Object.keys(p).sort().join(',')==='eulaAccepted,javaExecutable,memoryMiB,name,source,token'&&typeof p.token==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p.token);
      if((!isModrinth&&!isLocal)||!boundedString(p.name,80)||!p.name.trim()||/[\x00-\x1f]/.test(p.name)||!boundedString(p.javaExecutable,4096)||(p.javaExecutable!==''&&!p.javaExecutable.trim())||/[\r\n]/.test(p.javaExecutable)||!Number.isInteger(p.memoryMiB)||Number(p.memoryMiB)<512||Number(p.memoryMiB)>65536||typeof p.eulaAccepted!=='boolean')throw new Error('Invalid modpack server configuration');
      return {...p};
    }
    case 'previewServerUpgrade':{
      const allowed=new Set(['id','targetGameVersion','targetLoader']);
      if(Object.keys(p).some(k=>!allowed.has(k))||!isServerId(p.id)||!isGameVersion(p.targetGameVersion)||('targetLoader' in p&&!(SUPPORTED_SERVER_LOADERS as readonly string[]).includes(String(p.targetLoader))))throw new Error('Invalid server upgrade preview request');
      return {id:p.id,targetGameVersion:p.targetGameVersion,...('targetLoader' in p?{targetLoader:p.targetLoader as ServerLoader}:{})};
    }
    case 'listUpgradeVersions':{
      if(Object.keys(p).some(k=>k!=='id'&&k!=='loader')||!isServerId(p.id)||('loader' in p&&!(SUPPORTED_SERVER_LOADERS as readonly string[]).includes(String(p.loader))))throw new Error('Invalid version list request');
      return {id:p.id,...('loader' in p?{loader:p.loader as ServerLoader}:{})};
    }
    case 'upgradeServer':{
      const allowed=new Set(['id','targetGameVersion','targetLoader','updateMods','allowOlder']);
      if(Object.keys(p).some(k=>!allowed.has(k))||!isServerId(p.id)||!isGameVersion(p.targetGameVersion)||typeof p.updateMods!=='boolean'||('allowOlder' in p&&p.allowOlder!==true)||('targetLoader' in p&&!(SUPPORTED_SERVER_LOADERS as readonly string[]).includes(String(p.targetLoader))))throw new Error('Invalid server upgrade request');
      return {id:p.id,targetGameVersion:p.targetGameVersion,updateMods:p.updateMods,...('targetLoader' in p?{targetLoader:p.targetLoader as ServerLoader}:{}),...(p.allowOlder===true?{allowOlder:true}:{})};
    }
    case 'previewOptimize':case 'optimizeServer':{
      const allowed=new Set(method==='optimizeServer'?['id','switchToFabric','signature']:['id','switchToFabric']);
      if(Object.keys(p).some(k=>!allowed.has(k))||!isServerId(p.id)||('switchToFabric' in p&&typeof p.switchToFabric!=='boolean')||('signature' in p&&(typeof p.signature!=='string'||!/^[a-f0-9]{64}$/.test(p.signature))))throw new Error('Invalid optimize request');
      return {id:p.id,...('switchToFabric' in p?{switchToFabric:p.switchToFabric as boolean}:{}),...('signature' in p?{signature:p.signature as string}:{})};
    }
    case 'undoOptimize':
    case 'publicAddressStatus':case 'publicAddressEnable':case 'publicAddressDisable':case 'publicAddressOpenApproval':case 'publicAddressReapprove':case 'publicAddressReplace':
    case 'oldAddressRemove':case 'oldAddressKeep':
    case 'selectServer':case 'deleteServer':
      if(Object.keys(p).join(',')!=='id'||!isServerId(p.id))throw new Error('Invalid server id');
      return {id:p.id};
    case 'setBedrock':
      if(Object.keys(p).sort().join(',')!=='enabled,id'||!isServerId(p.id)||typeof p.enabled!=='boolean')throw new Error('Invalid Bedrock setting');
      return {id:p.id,enabled:p.enabled};
    case 'renameServer':
      if(Object.keys(p).sort().join(',')!=='id,name'||!isServerId(p.id))throw new Error('Invalid server id');
      if(typeof p.name!=='string'||!p.name.trim()||p.name.length>100||Buffer.byteLength(p.name.trim())>100||/[\u0000-\u001f\u007f]/.test(p.name))throw new Error('Enter a server name of up to 100 characters');
      return {id:p.id,name:p.name};
    case 'setServerIcon':
      if(Object.keys(p).sort().join(',')!=='data,id'||!isServerId(p.id))throw new Error('Invalid server photo request');
      if(!(p.data===null||(typeof p.data==='string'&&p.data.length>0&&p.data.length<=Math.ceil(MAX_PROFILE_PHOTO_BYTES/3)*4&&p.data.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(p.data))))throw new Error('Invalid server photo');
      return {id:p.id,data:p.data};
    case 'saveOnboarding': {
      const scoped = Object.hasOwn(p, 'serverId');
      const {serverId, ...input} = p;
      if(scoped && serverId !== null && !isServerId(serverId))throw new Error('Invalid setup server id');
      const progress = validateOnboarding(input);
      return scoped ? {...progress, serverId} : progress;
    }
    case 'restoreSnapshot':
      if(Object.keys(p).join(',')!=='snapshotId'||!fingerprint(p.snapshotId))throw new Error('Invalid snapshot revision');
      return {snapshotId:p.snapshotId};
    case 'saveSettings':return validateSettings(p) as unknown as Record<string,any>;
    case 'saveProfile':
      if(!boundedString(p.executable,4096)||!p.executable.trim())throw new Error('Invalid executable');
      if(!Array.isArray(p.args)||p.args.length>100||p.args.some(v=>!boundedString(v,4096)))throw new Error('Launch arguments must be a bounded string array');
      for(const key of ['startTimeoutSeconds','stopTimeoutSeconds'] as const){
        if(key in p&&!validTimeout(p[key]))throw new Error(`Launch timeouts must be whole seconds from ${MIN_TIMEOUT_SECONDS} to ${MAX_TIMEOUT_SECONDS}`);
      }
      return {executable:p.executable,args:[...p.args],...('startTimeoutSeconds' in p?{startTimeoutSeconds:p.startTimeoutSeconds}:{}),...('stopTimeoutSeconds' in p?{stopTimeoutSeconds:p.stopTimeoutSeconds}:{})};
    case 'sendCommand':
      if(!boundedString(p.command,1024)||/[\r\n]/.test(p.command)||!p.command.trim())throw new Error('Invalid console command');return {command:p.command};
    case 'addPeer':
      if(!boundedString(p.name,100)||!p.name.trim()||!fingerprint(p.fingerprint)||!isValidEndpointHost(p.host)||!Number.isInteger(p.port)||Number(p.port)<1||Number(p.port)>65535)throw new Error('Invalid peer identity or endpoint (ASCII DNS or IPv4 only; IPv6 is not supported)');
      return {name:p.name,fingerprint:p.fingerprint,host:p.host,port:p.port};
    case 'sendSnapshot':case 'handoff':
      if(!fingerprint(p.fingerprint))throw new Error('Invalid peer fingerprint');return {fingerprint:p.fingerprint};
    case 'searchMods':
      if(Object.keys(p).some(k=>!['query','offset','sort','category','environment'].includes(k))||!('query' in p)||!('offset' in p)||!boundedString(p.query,200)||!Number.isSafeInteger(p.offset)||Number(p.offset)<0||Number(p.offset)>10000)throw new Error('Invalid mod query or offset');
      return {query:p.query,offset:p.offset,...('sort' in p?{sort:validateModSort(p.sort)}:{}),...modFilters(p)};
    case 'installMod':
      if(!isProjectKey(p.projectId)||Object.keys(p).some(k=>!['projectId','targets'].includes(k)))throw new Error('Invalid mod project');
      if('targets' in p&&(!Array.isArray(p.targets)||p.targets.length<1||p.targets.length>2||!p.targets.every(isModKind)||new Set(p.targets).size!==p.targets.length))throw new Error('Invalid mod targets');
      return {projectId:p.projectId,...('targets' in p?{targets:[...(p.targets as string[])]}:{})};
    case 'saveModTarget':
      if(Object.keys(p).sort().join(',')!=='gameVersion,loader'||!isModLoader(p.loader)||!isGameVersion(p.gameVersion))throw new Error('Invalid mod loader or Minecraft version');
      return {loader:p.loader,gameVersion:p.gameVersion};
    case 'openModPage':
      if(Object.keys(p).join(',')!=='slug'||!isProjectKey(p.slug)||p.slug==='..')throw new Error('Invalid mod slug');
      return {slug:p.slug};
    case 'previewInvite': {
      if(Object.keys(p).join(',')!=='code'||!boundedString(p.code,1500)||!p.code.trim())throw new Error('Invalid invite code');
      return {code:p.code};
    }
    case 'joinWithInvite': {
      if(Object.keys(p).sort().join(',')!=='code,name'||!boundedString(p.code,1500)||!p.code.trim()||!boundedString(p.name,60)||!p.name.trim()||/[\r\n]/.test(p.name))throw new Error('Invalid invite code or friend name');
      return {code:p.code,name:p.name};
    }
    case 'addMods':
      if(Object.keys(p).join(',')!=='kind'||!isModKind(p.kind))throw new Error('Invalid mod kind');
      return {kind:p.kind};
    case 'updateMod':
    case 'removeMod':
      if(Object.keys(p).sort().join(',')!=='kind,name'||!isModKind(p.kind)||!isModName(p.name))throw new Error('Invalid mod name');
      return {kind:p.kind,name:p.name};
    case 'recoverStopped':{
      if(Object.keys(p).some(key=>key!=='confirmed'&&key!=='id'&&key!=='epoch'))throw new Error('Invalid recovery request');
      if(p.confirmed!==true)throw new Error('Confirm the previous server process is stopped');
      if(p.id!==undefined&&!isServerId(p.id))throw new Error('Invalid recovery server binding');
      if(p.epoch!==undefined&&(typeof p.epoch!=='number'||!Number.isSafeInteger(p.epoch)||(p.epoch as number)<0))throw new Error('Invalid recovery context');
      return {confirmed:true,id:p.id??null,epoch:p.epoch??null};
    }
    default:throw new Error('Unknown IPC method');
  }
}
