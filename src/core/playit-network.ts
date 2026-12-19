import {Resolver, lookup, resolveSrv} from 'node:dns/promises';
import {connect, isIPv4} from 'node:net';
const allowed = new Set(['/v1/agents/rundata','/v1/tunnels/list','/tunnels/create','/tunnels/update','/tunnels/delete']);
export class PlayitApiRefusal extends Error { readonly definitiveRefusal = true; constructor(message:string, readonly code?:string) {super(message);} }
/** Plain-English explanations for the definitive refusals a normal user can actually hit. */
const REFUSAL_HELP:Record<string,string>={
  RequiresVerifiedAccount:'playit needs you to verify your playit.gg account (check your email) before it creates more addresses.',
  RequiresPlayitPremium:'Your playit.gg plan does not allow another address. Remove an unused tunnel at playit.gg, or upgrade your plan.',
  AgentOverLimit:'Your playit.gg account has reached its limit. Remove an unused tunnel at playit.gg and try again.',
  AgentVersionTooOld:'playit hasn’t confirmed this playit agent yet (it checks in a few seconds after it starts). Wait a minute and try again.',
  AgentNotFound:'playit no longer knows this PC’s approval. Approve this PC again.',
};
export async function playitApi(key:string, route:string, payload:unknown={}) {
  if (!allowed.has(route)) throw new Error('Invalid playit route');
  try {
    const response=await fetch('https://api.playit.gg'+route,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json',Authorization:'Agent-Key '+key},body:JSON.stringify(payload)});
    if(!response.body)throw Error();
    const reader=response.body.getReader();let size=0;const chunks:Uint8Array[]=[];
    try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>1024*1024)throw Error();chunks.push(r.value);}}finally{await reader.cancel().catch(()=>undefined);}
    const result=JSON.parse(Buffer.concat(chunks).toString());
    // An agent deleted (or replaced) on playit.gg: its key is answered with HTTP 401 {status:'error',data:{type:'auth'}}.
    // That is definitive, not "uncertain": the only way forward is approving a new agent.
    if(response.status===401&&result?.status==='error'&&result?.data?.type==='auth'){
      const raw=typeof result.data.message==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(result.data.message)&&!result.data.message.includes(key)?result.data.message:'InvalidAgentKey';
      throw new PlayitApiRefusal(`playit no longer accepts this PC’s agent (${raw}): it was deleted or replaced on playit.gg. Approve a new agent. No existing tunnel was changed.`,raw);
    }
    // playit answers definitive refusals ({status:'fail'}) with HTTP 4xx. Treating those as "uncertain" used to
    // leave a world permanently stuck behind an unresolvable reservation, so a fail body is always definitive.
    if(result?.status==='fail'&&response.status<500){
      const raw=typeof result.data==='string'?result.data:result.data?.type;
      const code=typeof raw==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(raw)&&!raw.includes(key)?raw:'request refused';
      throw new PlayitApiRefusal(`playit refused the request (${code}). ${REFUSAL_HELP[code]??'Check agent approval and your account’s tunnel/port limits.'} No existing tunnel was changed.`,code);
    }
    if(!response.ok||result?.status!=='success')throw Error();return result.data;
  }catch(error){if(error instanceof PlayitApiRefusal)throw error;throw new Error('playit request failed. The result may be uncertain; check connectivity, agent approval and your playit account before retrying.');}
}
export function publicIPv4(ip:string):boolean {
  if(!isIPv4(ip))return false;const [a=0,b=0,c=0]=ip.split('.').map(Number);
  return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===168||b===0||b===88&&c===99)||a===100&&b>=64&&b<=127||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);
}
const vi=(n:number)=>{const out:number[]=[];do{let b=n&127;n>>>=7;if(n)b|=128;out.push(b);}while(n);return Buffer.from(out);};
function readVi(b:Buffer, offset:number):[number,number]|null {let n=0;for(let i=0;i<5;i++){if(offset+i>=b.length)return null;const v=b[offset+i]!;n|=(v&127)<<(7*i);if(!(v&128))return [n,offset+i+1];}throw Error();}
const PLAYIT_HOST=/^[a-z0-9][a-z0-9-]{0,62}\.(?:tun\.ply\.gg|(?:[a-z0-9]{1,8}\.)?joinmc\.link)$/;
function withTimeout<T>(promise:Promise<T>,ms:number):Promise<T>{
  return new Promise<T>((resolve,reject)=>{
    const t=setTimeout(()=>reject(Error('timeout')),ms);
    t.unref?.();
    promise.then(
      value=>{clearTimeout(t);resolve(value);},
      error=>{clearTimeout(t);reject(error);},
    );
  });
}
export interface MinecraftEndpoint { host:string; port:number; serverName:string }
export interface MinecraftDns {
  resolveSrv: (name:string) => Promise<Array<{name:string;port:number;priority:number;weight:number}>>;
  lookup: (host:string, options:{family:4;all:true}) => Promise<Array<{address:string;family:number}>>;
}
const edgeHost = (host:string) => host.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:ply\.gg|joinmc\.link)$/.test(host);
/*
 * playit publishes a new tunnel name on its own name servers first. Asking them directly keeps a PC's or router's
 * cached "does not exist" answer (playit's negative TTL is 5 minutes) from a lookup made seconds after creation from
 * hiding a working address. The system resolver is used only when playit's servers cannot be reached at all.
 */
const PLAYIT_NAMESERVERS=['ns1.playit-dns.com','ns2.playit-dns.com'];
let authoritative:{servers:string[];at:number}|undefined;
let cachedResolver:{key:string;resolver:Resolver}|undefined;
async function authoritativeServers():Promise<string[]>{
  if(authoritative&&Date.now()-authoritative.at<3_600_000)return authoritative.servers;
  const answers=await Promise.all(PLAYIT_NAMESERVERS.map(name=>withTimeout(lookup(name,{family:4,all:true}),3000).catch(()=>[] as Array<{address:string;family:number}>)));
  const servers=[...new Set(answers.flat().map(answer=>answer.address).filter(publicIPv4))].slice(0,4);
  if(servers.length)authoritative={servers,at:Date.now()};
  return servers;
}
function getAuthoritativeResolver(servers:string[]):Resolver{
  const key=servers.join(',');
  if(cachedResolver&&cachedResolver.key===key)return cachedResolver.resolver;
  const resolver=new Resolver({timeout:2500,tries:2});
  resolver.setServers(servers);
  cachedResolver={key,resolver};
  return resolver;
}
const DNS_UNAVAILABLE=new Set(['ETIMEOUT','ECONNREFUSED','EREFUSED','ESERVFAIL','ECANCELLED','ECONNRESET','EAI_AGAIN','ENETUNREACH','EBADRESP','EBADFAMILY','ENOTIMP','timeout']);
/** Authoritative-first resolver for playit names; never trusts a stale negative cache on this PC. */
export function playitDns():MinecraftDns{
  const viaAuthority=async<T>(query:(resolver:Resolver)=>Promise<T>,fallback:()=>Promise<T>):Promise<T>=>{
    const servers=await authoritativeServers().catch(()=>[] as string[]);
    if(!servers.length)return fallback();
    const resolver=getAuthoritativeResolver(servers);
    try{return await query(resolver);}
    catch(error){if(DNS_UNAVAILABLE.has((error as NodeJS.ErrnoException).code??(error as Error).message))return fallback();throw error;}
  };
  return {
    resolveSrv:name=>viaAuthority(resolver=>resolver.resolveSrv(name),()=>resolveSrv(name)),
    lookup:(host,options)=>viaAuthority(async resolver=>(await resolver.resolve4(host)).map(address=>({address,family:4})),()=>lookup(host,options)),
  };
}
/** Resolve the SRV target AND port; retain the address typed by the player in the handshake. */
export async function resolveMinecraftEndpoint(ep:MinecraftEndpoint, dns:MinecraftDns=playitDns()):Promise<MinecraftEndpoint>{
  if(!PLAYIT_HOST.test(ep.host)||ep.serverName!==ep.host||!Number.isInteger(ep.port)||ep.port<1||ep.port>65535)throw Error('Unsafe Minecraft endpoint');
  let host=ep.host,port=ep.port;
  let records:Awaited<ReturnType<MinecraftDns['resolveSrv']>>=[];
  try{records=await withTimeout(dns.resolveSrv('_minecraft._tcp.'+host),5000);}
  catch(error){if(!['ENODATA','ENOTFOUND'].includes((error as NodeJS.ErrnoException).code ?? ''))throw Error('Minecraft DNS unavailable');}
  if(records.length){
    if(records.length>100 || records.some(r=>!edgeHost(r.name)||!Number.isInteger(r.port)||r.port<1||r.port>65535||!Number.isInteger(r.priority)||r.priority<0||r.priority>65535||!Number.isInteger(r.weight)||r.weight<0||r.weight>65535))throw Error('Unsafe Minecraft SRV');
    const selected=[...records].sort((a,b)=>a.priority-b.priority||b.weight-a.weight||a.name.localeCompare(b.name)||a.port-b.port)[0]!;
    host=selected.name;port=selected.port;
  }
  const addresses=await withTimeout(dns.lookup(host,{family:4,all:true}),5000);
  if(!addresses.length||addresses.length>100||addresses.some(a=>a.family!==4||!publicIPv4(a.address)))throw Error('Unsafe Minecraft DNS address');
  return {host:addresses[0]!.address,port,serverName:ep.serverName};
}
export async function probeMinecraft(ep:{host:string;port:number;serverName:string}):Promise<boolean>{
  return (await probeMinecraftDetailed(ep)).ok;
}
/** nameReady: whether the public NAME already resolves (players type the name; the route itself may already work). */
export interface MinecraftProbeResult {ok:boolean;failure?:'dns-failure'|'game-failure';nameReady?:boolean}
/** The tunnel's numeric public endpoint as reported by the authenticated playit API (addr4 / ip4). */
export interface DirectEndpoint {host:string;port:number}
export interface PlayitProbeEndpoint extends MinecraftEndpoint {direct?:DirectEndpoint|null}
export function safeDirectEndpoint(direct:unknown):DirectEndpoint|null{
  const value=direct as DirectEndpoint|null|undefined;
  return value&&typeof value.host==='string'&&publicIPv4(value.host)&&Number.isInteger(value.port)&&value.port>=1&&value.port<=65535?{host:value.host,port:value.port}:null;
}
/** Minecraft server-list ping against a validated numeric address (never a second DNS lookup). */
function statusPing(host:string,port:number,serverName:string):Promise<boolean>{
  return new Promise<boolean>(resolve=>{
    const socket=connect({host,port});let buf=Buffer.alloc(0);let done=false;
    const finish=(ok:boolean)=>{if(done)return;done=true;clearTimeout(timer);socket.destroy();resolve(ok);};
    const timer=setTimeout(()=>finish(false),8000);
    timer.unref?.();
    socket.on('error',()=>finish(false));socket.on('end',()=>finish(false));
    socket.on('connect',()=>{const name=Buffer.from(serverName);const p=Buffer.alloc(2);p.writeUInt16BE(port);const body=Buffer.concat([vi(0),vi(776),vi(name.length),name,p,vi(1)]);socket.write(Buffer.concat([vi(body.length),body,Buffer.from([1,0])]));});
    socket.on('data',chunk=>{try{
      buf=Buffer.concat([buf,typeof chunk==='string'?Buffer.from(chunk):chunk]);if(buf.length>1024*1024)return finish(false);
      const frame=readVi(buf,0);if(!frame)return;if(frame[0]<1||frame[0]>1024*1024)return finish(false);if(buf.length<frame[1]+frame[0])return;
      const id=readVi(buf,frame[1]);if(!id||id[0]!==0)return finish(false);const len=readVi(buf,id[1]);if(!len||len[0]<1||len[1]+len[0]!==frame[1]+frame[0])return finish(false);
      const data=JSON.parse(buf.subarray(len[1],len[1]+len[0]).toString());finish(typeof data.version?.name==='string'&&Number.isInteger(data.version?.protocol)&&Number.isInteger(data.players?.online));
    }catch{finish(false);}});
  });
}
export async function probeMinecraftDetailed(ep:PlayitProbeEndpoint, dns:MinecraftDns=playitDns()):Promise<MinecraftProbeResult>{
  const direct=safeDirectEndpoint(ep.direct);
  if(direct){
    // Verify the route itself through playit's numeric endpoint, independent of DNS publication/caching;
    // report separately whether the name players type already resolves.
    const [ok,nameReady]=await Promise.all([
      statusPing(direct.host,direct.port,ep.serverName).catch(()=>false),
      resolveMinecraftEndpoint({host:ep.host,port:ep.port,serverName:ep.serverName},dns).then(()=>true,()=>false),
    ]);
    return ok?{ok:true,nameReady}:{ok:false,failure:'game-failure',nameReady};
  }
  let endpoint:MinecraftEndpoint;
  try { endpoint=await resolveMinecraftEndpoint(ep,dns); } catch { return {ok:false,failure:'dns-failure'}; }
  const ok=await statusPing(endpoint.host,endpoint.port,ep.serverName).catch(()=>false);
  return ok ? {ok:true,nameReady:true} : {ok:false,failure:'game-failure',nameReady:true};
}
