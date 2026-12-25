// Local controller Mac only. Leave the Caddyfile, private keys and CA volume alone.
// Changes target one verified container ID and the in-container loopback API.
// A container restart always loads the mounted canonical Caddyfile.
import {execFile,execFileSync} from 'node:child_process';
import {createHash,X509Certificate} from 'node:crypto';
import {constants,existsSync,statSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {isIPv4} from 'node:net';
import {homedir,networkInterfaces} from 'node:os';
import {join} from 'node:path';
import {checkServerIdentity,connect} from 'node:tls';
import {setTimeout as wait} from 'node:timers/promises';
import {isDeepStrictEqual,parseEnv,promisify} from 'node:util';

const project='clawpool-worker-lan',name=project+'-edge-1',hour=3600000;
const mounted='/etc/caddy/Caddyfile',source='Caddyfile.worker-lan';
// Pin the reviewed ingress, including the separate /api/worker/drive body limit.
// Do not derive this from the file mounted on the controller.
export const workerLanTemplateHash='8cba5de3cc6992c63ab4fe3b38a62abf28a9dda28361198cfb72a7a0b3cb0cdc';
const digest=value=>createHash('sha256').update(value).digest('hex');
const run=promisify(execFile);
const guard=(ok,code='unsupported')=>{if(!ok)throw Object.assign(Error(),{controlCode:code})};
const result=(code,mode='unknown',pauseUntil=null)=>({mode,pauseUntil,code,ok:code==='ok'});

async function file(dir,part){
  const fd=await open(join(dir,part),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const st=await fd.stat();
    guard(st.isFile()&&!(st.mode&0o022)&&st.size>0&&st.size<=65536,'unsafe');
    return await fd.readFile('utf8');
  }finally{await fd.close()}
}
function localDocker(){
  const home=homedir();
  const socket=[join(home,'.docker/run/docker.sock'),'/var/run/docker.sock']
    .find(path=>statSync(path,{throwIfNoEntry:false})?.isSocket());
  const cli=['/Applications/Docker.app/Contents/Resources/bin/docker','/usr/local/bin/docker',
    '/opt/homebrew/bin/docker','/usr/bin/docker'].find(existsSync);
  guard(socket&&cli,'unavailable');
  return async args=>(await run(cli,['--host','unix://'+socket,...args],{
    timeout:2000,killSignal:'SIGKILL',maxBuffer:32768,encoding:'utf8',
    env:{HOME:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C'}
  })).stdout.trim();
}
const format=['.Id','.State.Running','.HostConfig.Privileged','.Config.Image','.Config.Entrypoint',
  '.Config.Cmd','(index .Config.Labels "com.docker.compose.project")',
  '(index .Config.Labels "com.docker.compose.service")','.NetworkSettings.Ports','.Mounts']
  .map(key=>'{{json '+key+'}}').join('\t');
async function managed({dir,docker,addresses}){
  const ip=parseEnv(await file(dir,'worker-lan.env')).CLAWPOOL_PRIVATE_IP;
  guard(isIPv4(ip),'unsafe');
  const [a,b]=ip.split('.').map(Number);
  guard((a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168))&&addresses.includes(ip),'unsafe');
  guard(digest(await file(dir,source))===workerLanTemplateHash);
  const row=await docker(['inspect','--type','container','--format',format,name]);
  const [id,running,privileged,image,entry,cmd,label,service,ports,mounts]=row.split('\t').map(x=>JSON.parse(x));
  guard(/^[a-f0-9]{64}$/.test(id)&&running===true,'unavailable');
  guard(!privileged&&image==='caddy:2-alpine'&&!entry&&label===project&&service==='edge'&&
    isDeepStrictEqual(cmd,['caddy','run','--config',mounted,'--adapter','caddyfile'])&&
    isDeepStrictEqual(ports,{'9443/tcp':[{HostIp:ip,HostPort:'9443'}]})&&mounts.length===3);
  guard(mounts.some(m=>m.Destination===mounted&&m.Source===join(dir,source)&&m.Type==='bind'&&!m.RW));
  for(const [dest,key] of [['/data','certificates'],['/config','config']])
    guard(mounts.some(m=>m.Destination===dest&&m.Name===project+'_'+key&&m.Type==='volume'&&m.RW));
  const exec=(...args)=>docker(['exec',id,...args]);
  // Adapt only a byte-identical mounted file with the exact host we expect.
  const checked=await exec('sh','-ec',verifyTemplate,'verify',ip,workerLanTemplateHash);
  guard(checked.startsWith('{'));
  const base=JSON.parse(checked);
  guard(isDeepStrictEqual(base.apps?.tls?.automation?.policies,[{subjects:[ip],issuers:[{module:'internal'}]}]));
  return {id,ip,base,exec};
}
const verifyTemplate=`
[ "$PRIVATE_NAME" = "$1" ] || exit 0
[ "$(sha256sum /etc/caddy/Caddyfile)" = "$2  /etc/caddy/Caddyfile" ] || exit 0
exec caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile
`;

// Canonical key order matches Caddy's GET /config/ encoding for this template.
function sorted(o){
  if(Array.isArray(o))return o.map(sorted);
  if(o&&typeof o==='object')return Object.fromEntries(Object.keys(o).sort().map(k=>[k,sorted(o[k])]));
  return o;
}
function config(edge,stage,until){
  const c=structuredClone(edge.base);
  // Keep the cached chain managed throughout. Switching to a manual TLS
  // loader can evict Caddy's active certificate during reload. The pause
  // ends before the final hour, well before the temporary 0.01% window.
  const policy=c.apps.tls.automation.policies[0];
  if(stage==='paused')policy.renewal_window_ratio=0.0001;
  if(stage==='renewing'){
    // Only the exact pre-validated IP uses the local issuer, never a wildcard.
    policy.on_demand=true;
    policy.renewal_window_ratio=0.9999;
  }
  if(stage!=='auto')c.apps.tls['@id']='clawpool-'+stage+'-'+until;
  const json=JSON.stringify(sorted(c));
  return {json,hash:digest(json)};
}

// Limit even malformed replies. Only an Etag, digest and operation marker can
// leave the container. Never send raw live config or secret values to the host.
const readState=`
u=http://127.0.0.1:2019/config/
r=$(wget -T 2 -SqO- "$u" 2>&1 | head -c 8192)
etag=$(printf '%s\\n' "$r" | sed -n 's/^  Etag: //p')
body=$(printf '%s\\n' "$r" | sed -n '/^{/p')
hash=$(printf %s "$body" | sha256sum | cut -d' ' -f1)
`;
const metadata=readState+`
printf '%s\\n%s\\n' "$etag" "$hash"
printf %s "$body" | grep -Eo 'clawpool-(paused|renewing)-[0-9]{13}' || true
`;
const replace=`
exec wget -T 2 -q -O /dev/null --header='Content-Type: application/json' --header="If-Match: $1" --post-data="$2" http://127.0.0.1:2019/config/
`;
// A detached, fixed watchdog runs *inside* this container even when the Mac's
// login agent is stopped. A later user change has a different digest or Etag.
const watchdog=`
sleep "$1"
for retry in 1 2 3; do
`+readState+`
  if [ "$hash" = "$2" ]; then
    wget -T 2 -q -O /dev/null --header='Content-Type: application/json' --header="If-Match: $etag" --post-data="$3" "$u" && exit 0
  fi
  sleep 2
done
`;
async function current(edge){
  const [etag,hash,tag='']= (await edge.exec('sh','-ec',metadata)).split('\n');
  guard(/^"\/config\/ [a-f0-9]{1,64}"$/.test(etag));
  const [,stage='auto',stamp]=tag.split('-');
  const until=stamp?Number(stamp):null;
  guard(['auto','paused','renewing'].includes(stage));
  guard(hash===config(edge,stage,until).hash);
  return {etag,hash,mode:stage,pauseUntil:stage==='paused'?until:null};
}
async function apply(edge,previous,next){
  await edge.exec('sh','-ec',replace,'update',previous.etag,next.json);
  const observed=await current(edge);
  guard(observed.hash===next.hash,'failed');
  return observed;
}
function handshake(dial,ip,ca){
  return new Promise((resolve,reject)=>{
    const socket=dial({host:ip,port:9443,servername:'',ca,minVersion:'TLSv1.2',rejectUnauthorized:true,
      signal:AbortSignal.timeout(1800),checkServerIdentity:(_,cert)=>checkServerIdentity(ip,cert)});
    socket.once('error',reject);
    socket.once('close',()=>reject(Error()));
    socket.once('secureConnect',()=>{
      try{
        const cert=socket.getPeerX509Certificate();
        guard(socket.authorized&&cert&&!cert.ca&&cert.checkIP(ip),'unsafe');
        resolve({id:cert.fingerprint256,from:cert.validFromDate.getTime(),until:cert.validToDate.getTime()});
      }catch(e){reject(e)}
      finally{socket.destroy()}
    });
  });
}
// The usual Worker handshake omits SNI for an IP literal. This trigger uses
// an explicit SNI to select Caddy's one-IP policy and never sends HTTP data.
// A successful process exit alone is not proof. Recheck the live certificate
// independently with strict IP and CA verification both before and after restore.
function triggerRenewal(io,ip,root){
  io.openssl('/usr/bin/openssl',['s_client','-connect',ip+':9443','-servername',ip,
    '-CAfile',root,'-verify_return_error','-no_ign_eof'],{
    stdio:'pipe',input:'',maxBuffer:32768,timeout:2500,killSignal:'SIGKILL',env:{PATH:'/usr/bin:/bin',LANG:'C'}
  });
}
async function operation(action,io,edge,before){
  const auto=config(edge,'auto',null);
  if(action==='resume'){
    await apply(edge,before,auto);
    return result('ok','auto');
  }
  const ca=await file(io.dir,'worker-lan-root.crt');
  guard(/^-----BEGIN CERTIFICATE-----[\sA-Za-z0-9+/=]+-----END CERTIFICATE-----$/.test(ca.trim()),'unsafe');
  const root=new X509Certificate(ca);
  guard(root.ca&&root.checkIssued(root)&&root.verify(root.publicKey)&&root.validFromDate<=Date.now()&&
    root.validToDate>Date.now(),'unsafe');
  const caFile='/data/caddy/pki/authorities/local/root.crt';
  guard((await edge.exec('sha256sum',caFile))===digest(ca)+'  '+caFile,'unsafe');
  const probe=()=>handshake(io.dial,edge.ip,ca);
  const old=await probe().catch(e=>{
    if(action==='renew'&&e.code==='CERT_HAS_EXPIRED')return null;
    guard(false,'unsafe');
  });
  const pause=action==='pause',now=Date.now();
  if(pause)guard(old.until-now>=2*hour&&root.validToDate-now>=2*hour,'unsafe');
  else if(old&&now-old.from<6000){
    if(before.mode==='paused')await apply(edge,before,auto);
    return result('unchanged','auto');
  }
  const delay=pause?3600:15,until=now+delay*1000;
  const target=config(edge,pause?'paused':'renewing',until);
  await io.docker(['exec','-d',edge.id,'sh','-ec',watchdog,'restore',String(delay),target.hash,auto.json]);
  let keep=false;
  const renewed=next=>next.id!==old?.id&&next.from>(old?.from??0)&&next.until>(old?.until??now);
  try{
    await apply(edge,before,target);
    if(pause){
      guard((await probe()).id===old.id,'failed');
      keep=true;
      return result('ok','paused',until);
    }
    try{triggerRenewal(io,edge.ip,join(io.dir,'worker-lan-root.crt'))}
    catch(e){
      // An expired previous leaf may be rejected while Caddy is replacing it.
      if(old)throw e;
    }
    for(let i=0;i<10;i++){
      await wait(200);
      try{if(renewed(await probe()))break}
      catch(e){if(old||e.code!=='CERT_HAS_EXPIRED')throw e}
    }
  }finally{
    if(!keep){
      const active=await current(edge);
      if(active.hash===target.hash)await apply(edge,active,auto);
      else guard(active.hash===auto.hash,'failed');
    }
  }
  const verified=await probe();
  guard(renewed(verified),'unchanged');
  return result('ok','auto');
}

// IO is explicit for the isolated Docker acceptance test. Only the wrapper
// below can open a host socket. No CLI, env or API override selects a target.
export async function controlManagedEdge(action,io){
  if(!['status','pause','resume','renew'].includes(action))return result('unsupported');
  let edge,before;
  try{
    edge=await managed(io);
    before=await current(edge);
    if(action==='status'||(action==='pause'&&before.mode==='paused')||(action==='resume'&&before.mode==='auto'))
      return result('ok',before.mode,before.pauseUntil);
    guard(before.mode!=='renewing','unsafe');
    return await operation(action,io,edge,before);
  }catch(e){
    const code=e.controlCode||(before?'failed':'unavailable');
    if(before){
      try{const active=await current(edge);return result(code,active.mode,active.pauseUntil)}catch{}
    }
    return result(code);
  }
}
export async function caddyControl(action='status'){
  try{
    const addresses=Object.values(networkInterfaces()).flat().filter(n=>n?.family==='IPv4').map(n=>n.address);
    return await controlManagedEdge(action,{docker:localDocker(),dir:import.meta.dirname,dial:connect,addresses,
      openssl:execFileSync});
  }catch{return result('unavailable')}
}
