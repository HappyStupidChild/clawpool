import {constants,closeSync,openSync,fstatSync,readFileSync,writeFileSync,fsyncSync,realpathSync,
  lstatSync,readdirSync,mkdirSync,renameSync,unlinkSync,rmdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHmac,randomUUID} from 'node:crypto';
import {marketAction,marketInventory,sha,skillText,edition} from './skill-bundle.mjs';

const ensure=v=>{if(!v)throw Error('skill state changed');};
const stat=p=>lstatSync(p,{throwIfNoEntry:false});
const directory=p=>{
  const s=stat(p);
  ensure(s?.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o022)&&realpathSync(p)===p);
  return [s.dev,s.ino];
};
function workspace(c,agent){
  const all=c.workspaces(),matches=all.filter(a=>a.id===agent);
  const root=matches[0]?.workspace;
  ensure(matches.length===1&&c.allowed.has(agent)&&typeof root==='string'&&root.startsWith('/')&&root!=='/'&&resolve(root)===root);
  const identity=directory(root);
  ensure(all.every(a=>{
    if(a.id===agent)return true;
    if(typeof a.workspace!=='string'||!a.workspace.startsWith('/'))return false;
    const path=stat(a.workspace)?realpathSync(a.workspace):resolve(a.workspace);
    return path!==root&&!path.startsWith(root+'/skills/');
  }));
  return {root,identity};
}
const stamp=(c,parts)=>createHmac('sha256',c.env.WORKER_TOKEN).update(JSON.stringify(['skill-market-v1',c.id,c.fingerprint,...parts])).digest('hex');
const footer=(c,a,slug,n,bytes)=>'\n<!-- clawpool:'+n+':'+stamp(c,['owned',a,slug,n,sha(bytes)])+' -->\n';
function inspect(c,agent,slug){
  const {root,identity}=workspace(c,agent);
  const parent=join(root,'skills'),dir=join(parent,slug),file=join(dir,'SKILL.md');
  const parentId=stat(parent)?directory(parent):null;
  const base={root,identity,parent,parentId,dir,file,installed:0,checksum:''};
  if(!stat(dir))return base;
  const dirId=directory(dir),names=readdirSync(dir);
  ensure(names.length===1&&names[0]==='SKILL.md');
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=fstatSync(fd);
    ensure(s.isFile()&&s.uid===process.getuid()&&s.nlink===1&&!(s.mode&0o022)&&s.size<=33792);
    const bytes=readFileSync(fd),text=bytes.toString('utf8');
    ensure(Buffer.from(text).equals(bytes));
    const match=/\n<!-- clawpool:(\d+):[a-f0-9]{64} -->\n$/.exec(text);
    ensure(match&&edition(Number(match[1])));
    const installed=Number(match[1]),content=text.slice(0,match.index);
    ensure(content+footer(c,agent,slug,installed,content)===text);
    return {...base,dirId,fileId:[s.dev,s.ino],installed,checksum:sha(content)};
  }finally{closeSync(fd);}
}
async function read(c,d,agent){
  const {slug}=d.query;
  const row={agent,installed:0,checksum:'',phase:'unavailable',ref:''};
  let local;
  try{
    const {root}=workspace(c,agent);
    const list=await c.json('skills','list','--agent',agent);
    ensure(list?.ok!==false&&!list?.error&&Array.isArray(list?.skills)&&list.skills.length<=1024&&
      (!Object.hasOwn(list,'agentId')||list.agentId===agent)&&typeof list.workspaceDir==='string'&&resolve(list.workspaceDir)===root);
    row.phase='conflict';
    local=inspect(c,agent,slug);
    ensure(root===local.root);
    const matches=list.skills.filter(x=>x.name?.toLowerCase()===slug);
    if(!local.installed){
      if(!matches.length)row.phase='missing';
    }else{
      const s=matches[0];
      row.installed=local.installed;row.checksum=local.checksum;
      row.phase=matches.length!==1||s.name!==slug||s.source!=='openclaw-workspace'?'unlisted':
        s.eligible===true&&s.blockedByAgentFilter===false&&!s.disabled&&!s.blockedByAllowlist&&s.modelVisible!==false?'ready':'blocked';
    }
  }catch{/* The controller only needs the decision. Never report paths or file contents. */}
  row.ref=stamp(c,['scan',d.revision,slug,agent,local,row.phase]);
  return {local,row};
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function replace(c,d,item,guard,mutating){
  const {local:old,row:{agent}}=item,{slug}=d.query;
  guard();
  const {parent,dir,file}=old;
  let current=inspect(c,agent,slug);
  // Verify the workspace and exact file immediately before changing either.
  ensure(same(current,old));
  if(d.op==='remove'){
    ensure(old.installed);
    mutating();unlinkSync(file);
    rmdirSync(dir);
    ensure(!stat(dir));return;
  }
  const content=skillText(d.value);
  const bytes=content+footer(c,agent,slug,d.value.version,content);
  if(!old.installed){
    mutating();
    if(!old.parentId)mkdirSync(parent,{mode:0o700});
    directory(parent);
    mkdirSync(dir,{mode:0o700});
    directory(dir);
  }
  const tmp=old.installed?join(parent,'.cp-'+randomUUID()+'.tmp'):file;
  let staged=false;
  try{
    guard();directory(parent);directory(dir);
    const fd=openSync(tmp,'wx',0o600);
    try{staged=true;writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}
    if(old.installed){
      guard();current=inspect(c,agent,slug);
      ensure(same(current,old));
      mutating();renameSync(tmp,file);
    }
    staged=false;
    const result=inspect(c,agent,slug);
    ensure(result.installed===d.value.version&&result.checksum===d.value.checksum);
  }finally{
    if(staged&&old.installed)unlinkSync(tmp);
  }
}

export async function marketCommand({id,kind,args:d},c){
  let changed=false,completed=0;
  try{
    ensure(marketAction(d)&&kind===(d.op==='scan'?'remote.scan':'remote.apply'));
    const guard=()=>{
      c.checkCurrent();
      const grant=c.grant();
      ensure(c.fingerprint===d.fingerprint&&grant?.protocol===1&&grant.revision===d.revision&&grant.scopes.includes('market'));
    };
    const items=[];
    for(const agent of d.query.agents){guard();items.push(await read(c,d,agent));}
    const inventory={rows:items.map(x=>x.row)};
    guard();ensure(marketInventory(inventory,d.query));
    if(d.op==='scan')return {id,ok:true,inventory,message:'已核对 '+items.length+' 个工作区 · '+d.query.slug};
    for(const [i,{row}] of items.entries()){
      ensure(row.ref===d.refs[i]&&!['unavailable','conflict'].includes(row.phase));
      ensure(d.op==='remove'?row.installed>0:row.phase!=='unlisted'&&
        (row.installed!==d.value.version||row.checksum!==d.value.checksum));
    }
    for(const item of items){
      replace(c,d,item,guard,()=>{changed=true;});completed++;
    }
    let ready=0,blocked=0,unknown=0;
    for(const agent of d.query.agents){
      guard();
      const {row}=await read(c,d,agent);
      if(d.op==='remove'){ensure(!row.installed);if(row.phase!=='missing')unknown++;}
      else{
        ensure(row.installed===d.value.version&&row.checksum===d.value.checksum);
        if(row.phase==='ready')ready++;
        else if(row.phase==='blocked')blocked++;
        else unknown++;
      }
    }
    return {id,ok:true,message:d.query.slug+' · '+(d.op==='remove'?'已移除 '+completed:
      '已写入并校验 v'+d.value.version+' × '+completed+' · 可用 '+ready+' · 受限 '+blocked)+(unknown?' · 需复核发现状态 '+unknown:'')};
  }catch{
    return {id,ok:false,...(changed?{uncertain:true}:{}),message:changed?
      '技能操作未完整核实，已回读 '+completed+' 个工作区。请逐项重新检查并核对运维记录。':
      '未更改技能。请核对授权、独立工作区、技能来源和本机变动后重新检查。'};
  }
}
