// This store is owned by the local account. Neither a controller request nor
// permission to upgrade the Worker can create or extend a delegation.
import {createHash,createHmac,randomBytes} from 'node:crypto';
import {constants,closeSync,fstatSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,realpathSync,
  renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {LocalError,readConfig} from '../ops/worker-settings.mjs';
import {managementScopes} from './managed-operations.mjs';

const keys=(value,names)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===names.length&&names.every(k=>Object.hasOwn(value,k));
const hex=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const stat=path=>lstatSync(path,{throwIfNoEntry:false});
const guard=(ok,msg='请检查调度端托管文件、所属账号和目录权限。')=>{if(!ok)throw new LocalError(msg)};
function storage(scopes,remote=false,upgrade=false){
  const none=()=>Object.fromEntries(scopes.map(k=>[k,false]));
  const valid=value=>keys(value,scopes)&&scopes.every(k=>typeof value[k]==='boolean');
  const fresh='登记或托管授权已变化，请重新检测后核对。';

  function locations(dir,id){
    guard(typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)&&
      !/^(server|constructor|prototype)$/i.test(id)&&isAbsolute(dir)&&realpathSync(dir)===dir);
    const ops=stat(dir);
    guard(ops.isDirectory()&&ops.uid===process.getuid()&&!(ops.mode&0o022));
    const home=join(dir,'.worker-delegation'),s=stat(home);
    if(s)guard(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077));
    return {home,file:join(home,id+(upgrade?'.upgrade-access.json':remote?'.remote.json':'.json'))};
  }

  function record(file,id){
    if(!stat(file))return null;
    const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const s=fstatSync(fd);
      guard(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&0o077)&&s.size<=2048);
      let data;
      try{data=JSON.parse(readFileSync(fd,'utf8'));}catch{guard(false)}
      guard(keys(data,['protocol','id','binding','nonce','grants'])&&data.protocol===1&&data.id===id&&
        hex(data.binding)&&hex(data.nonce));
      // rc.91/92 files predate the skill market. Preserve the exact old
      // authorization, never infer permission to install a new skill.
      if(remote&&scopes.includes('market')&&keys(data.grants,scopes.filter(k=>k!=='market')))
        data.grants.market=false;
      guard(valid(data.grants));
      return data;
    }finally{closeSync(fd)}
  }

  function inspect(dir,id,file){
    const {env}=readConfig(dir,id);
    guard(env.POOL_URL);
    const managed=env.WORKER_MANAGED==='1';
    // A new enrollment of the same ID must not inherit grants from the old
    // registration. Changes to the dispatch roster do not break this binding.
    let epoch;
    if(upgrade){
      const folder=join(dir,'.worker-updates'),s=stat(folder);
      if(s)guard(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077));
      const marker=s&&lstatSync(join(folder,id+'.json'),{bigint:true,throwIfNoEntry:false});
      if(marker){
        guard(marker.isFile()&&marker.uid===BigInt(process.getuid())&&marker.nlink===1n&&!(marker.mode&0o077n));
        epoch=[marker.dev,marker.ino,marker.birthtimeNs].join('/');
      }
    }
    const binding=createHmac('sha256',env.WORKER_TOKEN)
      .update(JSON.stringify([upgrade?'worker-upgrade-profile-v1':remote?'worker-remote-v1':'worker-delegation-v1',id,env.POOL_URL,...(upgrade?[epoch]:[])])).digest('hex');
    const saved=record(file,id);
    const revision=createHash('sha256').update(JSON.stringify([binding,managed,saved])).digest('hex');
    return {binding,managed:managed&&(!upgrade||!!epoch),revision,grants:managed&&(!upgrade||epoch)&&saved?.binding===binding?saved.grants:none()};
  }

  function readDelegation(dir,id){
    const {file}=locations(dir,id);
    const {revision,grants}=inspect(dir,id,file);
    return {revision,grants};
  }

  function loadDelegation(dir,id){
    const {file}=locations(dir,id);
    return stat(file)?inspect(dir,id,file).grants:none();
  }

  function saveDelegation(dir,id,revision,grants){
    guard(valid(grants)&&hex(revision),'请核对托管范围和本机授权版本。');
    const {home,file}=locations(dir,id);
    const current=inspect(dir,id,file);
    guard(revision===current.revision,fresh);
    guard(current.managed,'请先在本机开启受限管理。');
    guard(scopes.some(k=>grants[k]!==current.grants[k]),'托管范围未变化。');
    if(!stat(home))mkdirSync(home,{mode:0o700});
    locations(dir,id);
    // Editors can be open in more than one local panel. An exclusive staging
    // file serializes the final comparison and atomic replacement.
    const temp=file+'.pending';
    let fd;
    try{fd=openSync(temp,'wx',0o600);}
    catch{throw new LocalError('本机授权正在保存或有未完成的写入，请检查后重新检测。')}
    let renamed=false;
    try{
      const nonce=randomBytes(32).toString('hex');
      writeFileSync(fd,JSON.stringify({protocol:1,id,binding:current.binding,nonce,grants})+'\n');
      fsyncSync(fd);
      guard(inspect(dir,id,file).revision===revision,fresh);
      renameSync(temp,file);
      renamed=true;
    }finally{
      closeSync(fd);
      if(!renamed)unlinkSync(temp);
    }
    return readDelegation(dir,id);
  }
  return {readDelegation,loadDelegation,saveDelegation};
}
export const {readDelegation,loadDelegation,saveDelegation}=storage(managementScopes);
export const remoteStore=scopes=>storage(scopes,true);
// Local opt-in only. Keep the preset version, file and enrollment binding
// separate from both the updater and the actual operation grants.
export const upgradeAccessStore=storage(['profileV1'],false,true);
