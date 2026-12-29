import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {mkdirSync,mkdtempSync,lstatSync,readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {digest,files,addressTool} from './locator-macos.mjs';
import {sharedFix} from './worker-network.mjs';

const run=promisify(execFile);
const env={PATH:'/usr/bin:/bin',HOME:process.env.HOME};
const options={env,timeout:5000,maxBuffer:4096,killSignal:'SIGKILL'};
const statuses=['ready','denied','restricted','permission','timeout','unavailable','servicesOff'];
function privateDirectory(path){
  const st=lstatSync(path);
  if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077))throw Error('定位目录权限异常');
}
export async function installLocator(folder){
  privateDirectory(folder);
  const parent=join(folder,'helper-'+digest);
  const app=join(parent,'ClawPool Location.app');
  if(createHash('sha256').update(JSON.stringify(files)).digest('hex')!==digest)throw Error('定位组件校验失败');
  if(!lstatSync(parent,{throwIfNoEntry:false})){
    const stage=mkdtempSync(join(folder,'build-'));
    try{
      const contents=join(stage,'ClawPool Location.app','Contents');
      for(const dir of ['MacOS','_CodeSignature'])mkdirSync(join(contents,dir),{mode:0o700,recursive:true});
      for(const [key,data] of Object.entries(files)){
        writeFileSync(join(contents,key),gunzipSync(Buffer.from(data,'base64')),{mode:key.startsWith('MacOS/')?0o700:0o600,flag:'wx'});
      }
      try{renameSync(stage,parent)}catch(e){if(!['ENOTEMPTY','EEXIST'].includes(e.code))throw e}
    }finally{rmSync(stage,{recursive:true,force:true})}
  }
  for(const path of [parent,app,...['','MacOS','_CodeSignature'].map(k=>join(app,'Contents',k))])privateDirectory(path);
  for(const [key,data] of Object.entries(files)){
    const path=join(app,'Contents',key),st=lstatSync(path);
    if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||st.size>500000||
        !readFileSync(path).equals(gunzipSync(Buffer.from(data,'base64'))))throw Error('定位组件已变更');
  }
  await run('/usr/bin/codesign',['--verify','--strict','--all-architectures',app],options);
  return app;
}
export async function sampleMac(folder,mode='--locate'){
  if(process.platform!=='darwin')return {status:'unsupported'};
  const app=await installLocator(folder);
  const tmp=mkdtempSync(join(folder,'sample-')),file=join(tmp,'result');
  try{
    // LaunchServices creates stdout itself. A fast exit may race open -W;
    // only accept a complete, validated response from this private directory.
    try{await run('/usr/bin/open',['-n','-g','-W','--stdout',file,app,'--args',mode],{...options,timeout:55000})}
    catch(e){if(e.timedOut||!lstatSync(file,{throwIfNoEntry:false})?.size)throw e}
    const st=lstatSync(file);
    if(!st.isFile()||st.size>1024||st.nlink!==1||st.uid!==process.getuid())throw Error();
    return JSON.parse(readFileSync(file,'utf8'));
  }finally{rmSync(tmp,{recursive:true,force:true})}
}

// Pass only the local, rounded fix through stdin. Coordinates never appear
// in a process listing, external URL, command line or application log.
export async function resolveMacAddress(folder,fix){
  if(process.platform!=='darwin')throw Error('需要 macOS');
  privateDirectory(folder);
  const temp=mkdtempSync(join(folder,'address-'));
  const tool=join(temp,'ClawPoolAddress');
  try{
    writeFileSync(tool,gunzipSync(Buffer.from(addressTool,'base64')),{mode:0o700,flag:'wx'});
    const task=run(tool,[],{...options,timeout:20000});
    task.child.stdin.on('error',()=>{});
    task.child.stdin.end(fix.lat.toFixed(3)+' '+fix.lon.toFixed(3)+'\n');
    const {stdout}=await task;
    return stdout.trim();
  }finally{rmSync(temp,{recursive:true,force:true})}
}

// Work is independent of lease renewals. Only a successful controller heartbeat
// starts a check. The controller cannot grant permission or supply a command.
export function nativeMonitor(store,{sample=sampleMac,resolve=resolveMacAddress,clock=Date.now}={}){
  let next=0,busy=false,lastRequest='',ack='',state='waiting',stopped=false;
  let addressErrorAt=0,lookupRequest,lookupAt,retryAt=0;
  function report(){
    const {enabled,fix,addressHours,request}=store.nativeState(clock());
    return {automatic:enabled,fix,native:enabled?state:'off',locationAck:ack,
      addressHours,addressBusy:!!fix&&lookupRequest===request&&lookupAt===fix.at,
      addressLookup:enabled,addressFailed:!!fix&&(fix.at===addressErrorAt||(!fix.address&&retryAt>clock()))};
  }
  async function lookup(id,current){
    busy=true;
    const {fix,request}=current;
    lookupRequest=request;lookupAt=fix.at;
    try{
      const address=await resolve(store.prepare(),fix);
      if(stopped)return;
      const latest=store.nativeState(clock());
      if(!latest.enabled||latest.request!==request||latest.fix?.at!==fix.at||
          latest.fix.lat!==fix.lat||latest.fix.lon!==fix.lon)return;
      const result=sharedFix({...fix,address,addressUpdated:clock()},clock());
      if(!result?.address)throw Error('地址解析失败');
      store.publish(result,request);
      addressErrorAt=retryAt=0;
    }catch{addressErrorAt=fix.at;retryAt=clock()+900000;}
    finally{if(id)ack=id;busy=false;lookupRequest=lookupAt=undefined;}
  }
  // Only perform background geocoding for a fresh successful native sample.
  // Never use coordinates supplied by a controller or an old cached fix at startup.
  function automaticLookup(current){
    const {fix,addressHours}=current;
    if(!addressHours||state!=='ready'||!fix||clock()<retryAt)return;
    if(!fix.address||!fix.addressUpdated||clock()>=fix.addressUpdated+addressHours*3600000)
      return lookup('',current);
  }
  function tick(remote,addressAt){
    if(stopped||busy)return;
    const current=store.nativeState(clock());
    if(!current.enabled){state='off';next=0;return}
    if(state==='off'||current.request!==lastRequest){
      next=0;addressErrorAt=retryAt=0;
    }
    const id=typeof remote==='string'&&/^[0-9a-f-]{36}$/.test(remote)?remote:'';
    if(id&&id!==ack&&addressAt!==undefined){
      if(current.fix&&current.fix.at===addressAt&&!current.fix.address)return lookup(id,current);
      ack=id;
      return;
    }
    if(clock()<next&&(!id||id===ack))return automaticLookup(current);
    lastRequest=current.request;
    state='locating';busy=true;
    return (async()=>{
      try{
        const raw=await sample(store.prepare());
        if(stopped)return;
        const check=store.nativeState(clock());
        if(!check.enabled||check.request!==lastRequest){state='waiting';return}
        state=statuses.includes(raw?.status)?raw.status:'unavailable';
        if(state==='ready'){
          const fix=sharedFix(raw,clock());
          if(!fix||Math.abs(clock()-fix.at)>120000)state='unavailable';
          else{
            delete fix.address;delete fix.addressUpdated;
            const previous=check.fix;
            if(check.addressHours&&previous?.address&&previous.addressUpdated&&
              previous.lat===fix.lat&&previous.lon===fix.lon&&clock()<previous.addressUpdated+check.addressHours*3600000){
              fix.address=previous.address;
              fix.addressUpdated=previous.addressUpdated;
            }
            store.publish(fix,lastRequest);
          }
        }
        if(['denied','restricted','servicesOff','permission'].includes(state))store.publish(null,lastRequest);
      }catch{state='helperError'}
      finally{
        if(id)ack=id;
        busy=false;
        next=clock()+(['ready','restricted','denied','permission','servicesOff'].includes(state)?3600000:300000);
      }
      if(!stopped&&state==='ready'&&current.addressHours){
        try{
          const latest=store.nativeState(clock());
          if(latest.request===lastRequest)return automaticLookup(latest);
        }catch{state='helperError'}
      }
    })();
  }
  return {report,tick,stop(){stopped=true}};
}
