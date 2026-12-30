// Local grants are separate from login credentials and OpenClaw. A missing file grants nothing.
import {join,isAbsolute} from 'node:path';
import {constants,lstatSync,openSync,closeSync,fstatSync,readFileSync,mkdirSync,renameSync,writeFileSync,unlinkSync} from 'node:fs';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {inspectClaw,validRoute} from './claw-config.mjs';
import {defaultPermissions,validPermissions,object,newProvider,labels} from './device-settings.mjs';

const stat=path=>lstatSync(path,{throwIfNoEntry:false});
const guard=ok=>{if(!ok)throw Error('请核对本机配置授权和目录权限');};
const localKey=randomBytes(32);
function read(path,personal=false){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=fstatSync(fd);
    guard(s.isFile()&&s.uid===process.getuid()&&s.nlink===1&&!(s.mode&(personal?0o077:0o022))&&s.size<=(personal?200000:4194304));
    return readFileSync(fd);
  }finally{closeSync(fd)}
}
export function loadPolicy(dir,id){
  const container=stat(dir);
  guard(container?.isDirectory()&&container.uid===process.getuid()&&!(container.mode&0o022)&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id));
  const home=join(dir,'.device-policy'),file=join(home,id+'.json'),s=stat(home);
  if(s)guard(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077));
  if(!s||!stat(file))return defaultPermissions();
  const data=JSON.parse(read(file,true));
  guard(data?.protocol===1&&data.id===id&&validPermissions(data.permissions));
  return data.permissions;
}
export function allowedModels(env){
  const models=[...new Set((env.WORKER_MODELS||'').split(',').map(x=>x.trim()).filter(Boolean))];
  return models.length<=256&&models.every(validRoute)?models:[];
}
export function directConfig(bytes){
  try{
    const c=JSON.parse(bytes.toString('utf8'));
    if(object(c)&&!/"(?:\$include|__proto__)"\s*:/.test(JSON.stringify(c)))return c;
  }catch{}
}
export function profileNames(status){
  if(!Array.isArray(status?.auth?.providers))return;
  return new Set(status.auth.providers.filter(p=>p?.profiles?.count>0||p?.effective?.kind==='profiles')
    .map(p=>p.provider).filter(p=>typeof p==='string').map(p=>p.toLowerCase()));
}
export function providerInventory(raw,status){
  const report=inspectClaw(raw);
  const names=profileNames(status);
  for(const p of report?.providers||[])if(!names||names.has(p.id.toLowerCase()))p.profile=true;
  return report;
}
const command=promisify(execFile);
export async function panelPolicy(dir,id){
  const {readConfig}=await import('../ops/worker-settings.mjs');
  const {env}=readConfig(dir,id);
  guard(env.WORKER_MANAGED==='1');
  const permissions=loadPolicy(dir,id);
  const local={};
  for(const k of ['HOME','PATH','LANG','USER','TMPDIR','OPENCLAW_PROFILE','OPENCLAW_STATE_DIR','OPENCLAW_CONFIG_PATH']){
    if(env[k]||process.env[k])local[k]=env[k]||process.env[k];
  }
  const json=async(...args)=>{
    const result=command('openclaw',[...args,'--json'],{env:local,timeout:15_000,killSignal:'SIGKILL',maxBuffer:4194304,shell:false});
    result.child?.stdin?.end();
    return JSON.parse((await result).stdout);
  };
  const providers=[];
  let reason='',stamp='';
  try{
    const [file,status]=await Promise.all([json('config','file'),json('models','status').catch(()=>null)]);
    guard(isAbsolute(file.path)&&/\.json5?$/i.test(file.path));
    const bytes=read(file.path);
    stamp=createHmac('sha256',localKey).update(bytes).digest('hex');
    const raw=directConfig(bytes),report=raw&&providerInventory(raw,status);
    if(!report)reason=labels.unsupported;
    else{
      for(const p of report.providers)providers.push({id:p.id,baseUrl:p.baseUrl,editable:p.editable,profile:p.profile});
      const profiles=profileNames(status);
      if(!report.truncated&&profiles)for(const model of allowedModels(env)){
        const provider=model.split('/')[0];
        if(newProvider(provider)&&!profiles.has(provider)&&!providers.some(p=>p.id===provider))
          providers.push({id:provider,baseUrl:'',editable:true,create:true});
      }
      if(report.truncated)reason=labels.partial;
    }
  }catch{reason=labels.unavailable;}
  const revision=createHmac('sha256',localKey).update(JSON.stringify([id,stamp,providers,permissions])).digest('hex');
  return {revision,permissions,providers,reason};
}
export async function savePanelPolicy(dir,id,revision,permissions){
  const previous=await panelPolicy(dir,id);
  guard(previous.revision===revision&&validPermissions(permissions));
  for(const p of permissions.providers){
    const view=previous.providers.find(v=>v.id===p.id);
    guard(view?.editable&&(!view.create||p.keys)&&(!view.profile||p.urls.every(url=>url===view.baseUrl)));
  }
  writePermissions(dir,id,previous.permissions,permissions);
}
// The pre-authorized profile can only set these two booleans. Do not
// discover providers, add a URL or grant key access during a heartbeat.
export function applyRuntimeProfile(dir,id,previous){
  guard(validPermissions(previous));
  writePermissions(dir,id,previous,{...previous,runtime:true,mac:true});
}
function writePermissions(dir,id,prior,permissions){
  const base=join(dir,'.device-policy');
  if(!stat(base))mkdirSync(base,{mode:0o700});
  guard(JSON.stringify(loadPolicy(dir,id))===JSON.stringify(prior));
  const temp=join(base,'.'+randomUUID());
  try{
    writeFileSync(temp,JSON.stringify({protocol:1,id,permissions})+'\n',{mode:0o600,flag:'wx',flush:true});
    renameSync(temp,join(base,id+'.json'));
  }finally{if(stat(temp))unlinkSync(temp)}
}
