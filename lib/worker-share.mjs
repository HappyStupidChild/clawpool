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
export function localShare(dir,id,url,token){
  requireOk(/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id)&&url&&token);
  const base=resolve(dir),file=join(base,id+'.share.json'),root=resolve(base,'..','ClawPool-Shared-'+id);
  const binding=hash([id,new URL(url).origin,token]);
  function state(){
    directory(base);
    const st=stat(file);
    if(!st)return {mode:'off',revision:'initial'};
    requireOk(st.size<=1024&&!(st.mode&0o077));
    const doc=JSON.parse(ownedFile(file,mark(st)));
    requireOk(['off','read','write'].includes(doc.mode)&&typeof doc.revision==='string');
    return {mode:doc.binding===binding?doc.mode:'off',revision:doc.revision};
  }
  function save(revision,mode){
    requireOk(state().revision===revision&&['off','read','write'].includes(mode));
    if(mode!=='off'){
      directory(resolve(base,'..'));
      if(!stat(root))mkdirSync(root,{mode:0o700});
      directory(root);
    }
    const tmp=file+'.'+randomUUID();
    writeFileSync(tmp,JSON.stringify({revision:randomUUID(),binding,mode}),{flag:'wx',mode:0o600});
    try{requireOk(state().revision===revision);renameSync(tmp,file);}
    finally{if(stat(tmp))unlinkSync(tmp);}
    return state();
  }
  function report(){
    try{
      const r=state();
      if(r.mode==='off')return;
      const st=directory(root);
      return {mode:r.mode,revision:hash([r.revision,st.dev,st.ino])};
    }catch{return;}
  }
  function handle(task){
    const grant=report();
    requireOk(grant&&grant.revision===task.revision&&Array.isArray(task.path)&&task.path.length<=16&&task.path.every(segment));
    const resolveFolder=()=>{
      let where=root;
      directory(where);
      for(const name of task.path){where=join(where,name);directory(where);}
      return where;
    };
    const where=resolveFolder();
    if(task.op==='list'){
      const names=readdirSync(where);
      requireOk(names.length<=3000);
      const items=names.map(n=>metadata(where,n)).filter(Boolean).sort((a,b)=>Number(b.folder)-Number(a.folder)||a.name.localeCompare(b.name));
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
    requireOk(grant.mode==='write'&&!stat(path));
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
