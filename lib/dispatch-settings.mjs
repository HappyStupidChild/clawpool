// This file is also used by the local-only Worker control panel.
// A controller suggestion is data for review, never a grant or an env file.
import {createHash,randomUUID} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {maxWorkerLabels} from './protocol.mjs';

const label=s=>typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(s)&&!/^(constructor|prototype)$/i.test(s);
const count=n=>Number.isInteger(n)&&n>=1&&n<=64;
const csv=value=>[...new Set(value.split(',').map(x=>x.trim()).filter(Boolean))];

export function localDispatch(env){
  const slots=Number(env.SLOTS??'2');
  const slotCeiling=env.WORKER_SLOT_CEILING?Number(env.WORKER_SLOT_CEILING):slots;
  const agents=csv(env.AGENTS??'main'),tags=csv(env.TAGS??'');
  if(!count(slots)||!count(slotCeiling)||slotCeiling<slots)
    throw Error('请核对本机默认并发和可调上限，需满足 1 ≤ 默认并发 ≤ 可调上限 ≤ 64。');
  if(![undefined,'0','1'].includes(env.WORKER_FOLLOW_AGENTS)||!agents.length||
    [agents,tags].some(items=>items.length>maxWorkerLabels||!items.every(label)))
    throw Error('请核对本机智能体名单、自动跟随选项和能力标签。');
  return {slots,slotCeiling,agents,tags,followAgents:env.WORKER_FOLLOW_AGENTS==='1'};
}

function noticeFile(directory,id,create=false){
  if(!label(id)||id.toLowerCase()==='server')throw Error('节点 ID 无效');
  const folder=join(directory,'.worker-notices');
  if(create)mkdirSync(folder,{recursive:true,mode:0o700});
  const st=lstatSync(folder,{throwIfNoEntry:false});
  if(!st)return null;
  if(!st.isDirectory()||st.uid!==process.getuid()||st.mode&0o077)throw Error('请核对接单建议目录权限');
  return join(folder,id+'.json');
}

function validRequest(r){
  return r&&(r.slots===null||count(r.slots))&&Array.isArray(r.agents)&&r.agents.length<=maxWorkerLabels&&
    r.agents.every(label)&&new Set(r.agents).size===r.agents.length&&(r.slots!==null||r.agents.length>0);
}

export function readDispatchNotice(directory,id){
  let fd;
  try{
    const file=noticeFile(directory,id);
    if(!file)return null;
    fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const st=fstatSync(fd);
    if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||st.mode&0o077||st.size>24576)return null;
    const data=JSON.parse(readFileSync(fd,'utf8'));
    const age=Date.now()-data.seenAt;
    if(!validRequest(data)||data.id!==id||!Number.isSafeInteger(data.seenAt)||age<0||age>120000)return null;
    return {slots:data.slots,agents:data.agents,seenAt:data.seenAt};
  }catch{return null}
  finally{if(fd!==undefined)closeSync(fd)}
}

export function writeDispatchNotice(directory,id,request){
  if(request==null){
    const file=noticeFile(directory,id);
    if(file&&lstatSync(file,{throwIfNoEntry:false})?.isFile())unlinkSync(file);
    return;
  }
  if(!validRequest(request))throw Error('接单建议格式无效');
  const {slots,agents}=request,old=readDispatchNotice(directory,id);
  if(old&&old.slots===slots&&old.agents.join(',')===agents.join(',')&&Date.now()-old.seenAt<30000)return;
  const file=noticeFile(directory,id,true),temp=file+'.'+randomUUID();
  writeFileSync(temp,JSON.stringify({id,slots,agents,seenAt:Date.now()}),{flag:'wx',mode:0o600});
  try{renameSync(temp,file)}catch(error){unlinkSync(temp);throw error}
}


// This file only carries a proposal and its local disposition. No field is a
// permission. Bind to the exact enrolled controller, ID and token, and require
// a local decision or an explicit local delegation for the fixed profile.
const accessLife=86400_000;
const isProposal=x=>typeof x?.operation==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x.operation)&&
  typeof x.version==='string'&&/^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-rc\.\d{1,5})?$/.test(x.version)&&
  Number.isSafeInteger(x.expiresAt)&&x.expiresAt>Date.now()&&x.expiresAt<=Date.now()+accessLife+60000;
function accessFile(directory,id,url,token,create=false){
  if(!token||!url)throw Error('请核对本机登记');
  const root=noticeFile(directory,id,create);
  if(!root)return;
  return root+'.access-'+createHash('sha256').update(JSON.stringify([id,new URL(url).origin,token])).digest('hex');
}
export function readAccessRequest(dir,id,url,token){
  const file=accessFile(dir,id,url,token);
  if(!file)return null;
  let fd;
  try{
    fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const st=fstatSync(fd);
    if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&0o077)||st.size>1024)throw Error('请核对本机权限申请文件');
    const x=JSON.parse(readFileSync(fd,'utf8'));
    if(!isProposal(x)||!['pending','declined','accepted','applied','covered'].includes(x.decision))return null;
    const {operation,version,decision}=x;
    return {operation,version,decision,expiresAt:x.expiresAt};
  }catch(e){if(e.code!=='ENOENT')throw e;return null;}
  finally{if(fd!==undefined)closeSync(fd);}
}
function saveRequest(file,{operation,version,expiresAt},decision){
  const tmp=file+'.'+randomUUID();
  writeFileSync(tmp,JSON.stringify({operation,version,expiresAt,decision}),{mode:0o600,flag:'wx',flush:true});
  try{renameSync(tmp,file);}catch(e){unlinkSync(tmp);throw e;}
}
export function writeAccessRequest(dir,id,url,token,request){
  if(!isProposal(request))throw Error('权限申请无效或已过期');
  const old=readAccessRequest(dir,id,url,token);
  if(old?.operation===request.operation||old&&old.expiresAt>request.expiresAt)return;
  saveRequest(accessFile(dir,id,url,token,true),request,'pending');
  return true;
}
export function decideAccessRequest(dir,id,url,token,operation,decision){
  const old=readAccessRequest(dir,id,url,token);
  if(!old||old.operation!==operation||old.decision!=='pending'||!['accepted','declined','applied','covered'].includes(decision))
    throw Error('权限申请已处理或失效，请刷新后核对');
  saveRequest(accessFile(dir,id,url,token),old,decision);
}

export function dispatchSource(directory,env,readConfig){
  const {WORKER_ID:id,POOL_URL:origin,WORKER_TOKEN:token}=env;
  return {
    read(){
      const next=readConfig(directory,id).env;
      if(next.POOL_URL!==origin||next.WORKER_TOKEN!==token||next.WORKER_ID!==id)
        throw Error('节点身份或调度端已变化，请在原机重载服务');
      return localDispatch(next);
    },
    notify(request,inventory){
      if(request!=null&&(!validRequest(request)||!request.agents.every(agent=>inventory.some(a=>a.id===agent))))
        throw Error('接单建议与本机清单不匹配');
      writeDispatchNotice(directory,id,request);
    }
  };
}
