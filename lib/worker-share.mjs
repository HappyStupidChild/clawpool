// A local drop folder, never a general path supplied by the controller.
// Only the loopback panel can change the grant. It is bound to the enrollment.
import {createHash,randomUUID} from 'node:crypto';
import {join,resolve} from 'node:path';
import {constants as fs,closeSync,fstatSync,openSync,readFileSync,writeFileSync,renameSync,
  mkdirSync,lstatSync,realpathSync,linkSync,unlinkSync,readdirSync} from 'node:fs';

const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const requireOk=v=>{if(!v)throw Error('请核对共享授权、文件名、类型和目录权限');};
const segment=s=>typeof s==='string'&&s.length>0&&s.length<=140&&s===s.trim()&&!s.startsWith('.')&&
  !/[\\\/:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s)&&s.isWellFormed();
const supported=s=>segment(s)&&/\.(txt|md|csv|json|pdf|docx|xlsx|pptx|png|jpe?g|webp)$/i.test(s);
const stat=path=>lstatSync(path,{throwIfNoEntry:false});
const directory=path=>{
  const st=stat(path);
  requireOk(st?.isDirectory()&&st.uid===process.getuid()&&!(st.mode&0o022)&&realpathSync(path)===path);
  return st;
};
const small=st=>st?.isFile()&&st.uid===process.getuid()&&st.nlink===1&&st.size>0&&st.size<=5242880;
const mark=st=>hash([st.dev,st.ino,st.size,st.ctimeMs,st.mtimeMs]);
const metadata=(where,name)=>{
  if(!segment(name))return;
  const path=join(where,name),st=stat(path);
  if(!st||st.uid!==process.getuid())return;
  if(st.isDirectory()&&!(st.mode&0o022))return {name,folder:true};
  if(small(st)&&supported(name))return {name,folder:false,version:mark(st),size:st.size,updated:Math.floor(st.mtimeMs)};
};
function ownedFile(path,version){
  const st=stat(path);
  requireOk(small(st)&&mark(st)===version);
  const fd=openSync(path,fs.O_RDONLY|fs.O_NOFOLLOW|fs.O_NONBLOCK);
  try{
    requireOk(mark(fstatSync(fd))===version);
    const bytes=readFileSync(fd);
    requireOk(bytes.length===st.size&&mark(fstatSync(fd))===version);
    return bytes;
  }finally{closeSync(fd);}
}
const agentId=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(s);
export function localShare(dir,id,url,token,inventory=()=>[]){
  requireOk(/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id)&&url&&token);
  const base=resolve(dir),file=join(base,id+'.share.json'),root=resolve(base,'..','ClawPool-Shared-'+id);
  const binding=hash([id,new URL(url).origin,token]);
  function workspace(agent,create=false){
    requireOk(agentId(agent));
    const entries=inventory();
    const matches=entries.filter(a=>a.id===agent);
    requireOk(matches.length===1);
    const location=matches[0].workspace;
    requireOk(typeof location==='string'&&location.startsWith('/')&&location!=='/'&&resolve(location)===location);
    const st=directory(location);
    requireOk(entries.filter(a=>typeof a.workspace==='string'&&resolve(a.workspace)===location).length===1);
    const path=join(location,'ClawPool-Shared-'+id);
    requireOk(path!==root);
    if(create&&!stat(path))mkdirSync(path,{mode:0o700});
    const shared=directory(path);
    return {agent,path,identity:hash([agent,location,st.dev,st.ino,shared.dev,shared.ino])};
  }
  function state(){
    directory(base);
    const st=stat(file);
    if(!st)return {mode:'off',revision:'initial'};
    requireOk(st.size<=8192&&!(st.mode&0o077));
    const doc=JSON.parse(ownedFile(file,mark(st)));
    requireOk(['off','read','write'].includes(doc.mode)&&typeof doc.revision==='string');
    if(doc.binding!==binding)return {mode:'off',revision:doc.revision};
    const spaces=doc.spaces||[];
    requireOk(Array.isArray(spaces)&&spaces.length<=16&&spaces.every(x=>agentId(x.agent)&&typeof x.identity==='string')&&
      (!spaces.length||['read','write'].includes(doc.access)));
    return {mode:doc.mode,revision:doc.revision,...(spaces.length?{spaces,access:doc.access}:{})};
  }
  function save(revision,mode,agents=[],access='off'){
    requireOk(state().revision===revision&&['off','read','write'].includes(mode));
    requireOk(Array.isArray(agents)&&agents.length<=16&&agents.every(agentId)&&new Set(agents).size===agents.length&&
      (agents.length?['read','write'].includes(access):access==='off'));
    const spaces=agents.map(agent=>({agent,identity:workspace(agent,true).identity}));
    if(mode!=='off'){
      directory(resolve(base,'..'));
      if(!stat(root))mkdirSync(root,{mode:0o700});
      directory(root);
    }
    const tmp=file+'.'+randomUUID();
    writeFileSync(tmp,JSON.stringify({revision:randomUUID(),binding,mode,spaces,access}),{flag:'wx',mode:0o600});
    try{requireOk(state().revision===revision);renameSync(tmp,file);}
    finally{if(stat(tmp))unlinkSync(tmp);}
    return state();
  }
  function report(){
    try{
      const r=state();
      const spaces=[];
      for(const s of r.spaces||[]){
        try{
          if(workspace(s.agent).identity===s.identity)spaces.push({agent:s.agent,mode:r.access});
        }catch{/* This grant no longer matches the local directory. */}
      }
      if(r.mode==='off'&&!spaces.length)return;
      const st=r.mode==='off'?null:directory(root);
      return {mode:r.mode,revision:hash([r.revision,st?.dev,st?.ino,spaces]),...(spaces.length?{spaces}:{})};
    }catch{return;}
  }
  function handle(task){
    const grant=report();
    requireOk(grant&&grant.revision===task.revision&&Array.isArray(task.path)&&task.path.length<=16&&task.path.every(segment));
    const scoped=task.agent!==undefined;
    const mode=scoped?grant.spaces?.find(s=>s.agent===task.agent)?.mode:grant.mode;
    requireOk(['read','write'].includes(mode));
    const resolveFolder=()=>{
      let where=scoped?workspace(task.agent).path:root;
      directory(where);
      for(const name of task.path){where=join(where,name);directory(where);}
      return where;
    };
    const where=resolveFolder();
    if(task.op==='list'){
      const names=readdirSync(where);
      requireOk(names.length<=3000);
      const items=names.map(n=>metadata(where,n)).filter(Boolean).sort((a,b)=>Number(b.folder)-Number(a.folder)||a.name.localeCompare(b.name));
      requireOk(report()?.revision===task.revision&&resolveFolder()===where);
      return {items};
    }
    const {name}=task;
    requireOk(segment(name));
    const path=join(where,name);
    if(task.op==='read'){
      requireOk(supported(name));
      const content=ownedFile(path,task.version);
      requireOk(report()?.revision===task.revision&&resolveFolder()===where);
      return {name,data:content.toString('base64')};
    }
    requireOk(mode==='write'&&report()?.revision===task.revision&&resolveFolder()===where&&!stat(path));
    if(task.op==='mkdir'){
      requireOk(task.path.length<16);
      mkdirSync(path,{mode:0o700});return {created:true};
    }
    requireOk(task.op==='put'&&supported(name)&&typeof task.data==='string'&&task.data.length<=6990508);
    const content=Buffer.from(task.data,'base64');
    requireOk(content.length&&content.length<=5242880&&content.toString('base64')===task.data);
    const tmp=join(where,'.partial-'+randomUUID());
    let own=false;
    try{
      const fd=openSync(tmp,'wx',0o600);own=true;
      try{writeFileSync(fd,content);}finally{closeSync(fd);}
      requireOk(report()?.revision===task.revision&&resolveFolder()===where);
      linkSync(tmp,path);
    }finally{if(own&&stat(tmp))unlinkSync(tmp);}
    return {created:true};
  }
  return {state,save,report,handle};
}
