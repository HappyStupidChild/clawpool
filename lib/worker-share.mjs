// Local file grants, never a general path supplied by the controller.
// Only the loopback panel can change the grant. It is bound to the enrollment.
import {createHash,randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {constants as fs,accessSync,closeSync,fstatSync,openSync,readFileSync,writeFileSync,renameSync,
  mkdirSync,lstatSync,realpathSync,linkSync,unlinkSync,opendirSync} from 'node:fs';

const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const requireOk=v=>{if(!v)throw Error('请核对共享授权、文件名、类型和目录权限');};
export const segment=s=>typeof s==='string'&&s.length>0&&s.length<=140&&s===s.trim()&&!s.startsWith('.')&&
  !/[\\\/:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s)&&s.isWellFormed();
// The controller only sees the random handle, display label and access mode.
// Share the validation rules across both ends of the file ticket.
const sensitive=/(?:^|[ ._-])(?:api[-_]?keys?|credentials?|access[-_]?keys?|passwords?|secrets?|tokens?|auth(?:orization)?|cookies?|private[-_]?keys?|keychains?|openclaw|id_(?:ed25519|rsa)|cp_[a-z0-9_-]{43}|sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9_-]{16,})(?:[ ._-]|$)|密码|密钥|私钥|口令|令牌|凭据|^clawpool-(?:shared-|worker(?:$|[-_]))|\.share\.json$|^node_modules$/iu;
const normalized=s=>s.normalize('NFKC').toLowerCase();
export const shareName=s=>segment(s)&&!sensitive.test(normalized(s))&&
  !/^(?:identity|soul|memory|user|agents|tools|bootstrap|heartbeat)\.md$|\.(?:keychain-db|app|bundle|photoslibrary|photolibrary|mailbox|keychain)$/i.test(s);
export const supported=s=>shareName(s)&&/\.(txt|md|csv|json|pdf|docx|xlsx|pptx|png|jpe?g|webp)$/i.test(s);
export const scanQuery=s=>typeof s==='string'&&s.length<=140&&s.isWellFormed()&&!/[\\\/:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s);
export const scanMatch=(name,query)=>normalized(name).includes(normalized(query).trim());
export const scanLimits={inspected:5000,rows:500,bytes:1024*1024,ms:350};
export const folderId=id=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
export const validFolders=rows=>Array.isArray(rows)&&rows.length<=8&&
  rows.every(r=>folderId(r?.id)&&shareName(r.label)&&r.label.length<=48&&['read','write'].includes(r.mode))&&
  rows.length===new Set(rows.map(r=>r.id)).size&&rows.length===new Set(rows.map(r=>normalized(r.label))).size;

const within=(a,b)=>a===b||a.startsWith(b+'/');
const overlaps=(a,b)=>within(normalized(a),normalized(b))||within(normalized(b),normalized(a));
function customFolder(path,worker,mode){
  requireOk(typeof path==='string'&&path.startsWith('/')&&path!=='/'&&path.length<=1024&&resolve(path)===path);
  const parts=path.slice(1).split('/');
  // .local may be an ancestor (XDG user data). Hidden folders cannot be
  // authorized themselves or entered through a grant.
  requireOk(parts.every((s,i)=>shareName(s)||s==='.local'&&i<parts.length-1));
  requireOk(!/^\/(?:system|library|applications|etc|bin|sbin|var|dev|proc|sys|opt|usr|cores|root)(?:\/|$)|^\/(?:users|volumes|home)(?:\/[^/]+)?$|^\/private(?:$|\/(?!tmp\/))/i.test(path));
  requireOk(!['/tmp','/private/tmp','/mnt','/media'].includes(normalized(path)));
  requireOk(!within(normalized(homedir()),normalized(path))&&!within(normalized(path),normalized(join(homedir(),'Library')))&&!overlaps(path,worker));
  const st=directory(path);
  accessSync(path,fs.R_OK|fs.X_OK|(mode==='write'?fs.W_OK:0));
  requireOk(st.dev===stat(dirname(path))?.dev); // never grant an entire mounted volume
  return hash([path,st.dev,st.ino,st.birthtimeMs]);
}
const stat=path=>lstatSync(path,{throwIfNoEntry:false});
const directory=path=>{
  const st=stat(path);
  requireOk(st?.isDirectory()&&st.uid===process.getuid()&&!(st.mode&0o022)&&realpathSync(path)===path);
  return st;
};
const small=st=>st?.isFile()&&st.uid===process.getuid()&&st.nlink===1&&st.size>0&&st.size<=5242880;
const mark=st=>hash([st.dev,st.ino,st.size,st.ctimeMs,st.mtimeMs]);
const metadata=(where,name,device)=>{
  if(!shareName(name))return;
  const path=join(where,name),st=stat(path);
  if(!st||st.uid!==process.getuid()||st.dev!==device)return;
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
// Walk breadth first with bounded work and a separate response-size limit.
// Never read file contents here. An excluded file is not a traversal error.
function scan(start,resolveFolder,device,query){
  requireOk(scanQuery(query));
  const items=[],queue=[start],deadline=performance.now()+scanLimits.ms;
  let scanned=0,truncated=false,bytes=0;
  walk:for(const path of queue){
    if(performance.now()>=deadline||scanned>=scanLimits.inspected){truncated=true;break;}
    let dir;
    try{
      const where=resolveFolder(path);
      dir=opendirSync(where);
      let count=0;
      while(true){
        if(performance.now()>=deadline||scanned>=scanLimits.inspected){truncated=true;break walk;}
        const entry=dir.readSync();
        if(!entry)break;
        if(++count>3000){truncated=true;break;}
        scanned++;
        const item=metadata(where,entry.name,device);
        if(!item)continue;
        if(item.folder){
          if(path.length===16){truncated=true;continue;}
          queue.push([...path,item.name]);
        }
        if(!scanMatch(item.name,query))continue;
        const row={...item,path};
        bytes+=Buffer.byteLength(JSON.stringify(row))+1;
        if(items.length===scanLimits.rows||bytes>scanLimits.bytes){truncated=true;break walk;}
        items.push(row);
      }
      requireOk(where===resolveFolder(path));
    }catch(e){
      if(path===start)throw e;
      truncated=true;
    }finally{dir?.closeSync();}
  }
  return {items,truncated,scanned};
}

const agentId=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(s);
export function localShare(dir,id,url,token,inventory=()=>[]){
  requireOk(/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id)&&url&&token);
  const base=resolve(dir),worker=dirname(base),file=join(base,id+'.share.json'),root=resolve(base,'..','ClawPool-Shared-'+id);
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
    requireOk(st.size<=65536&&!(st.mode&0o077));
    const doc=JSON.parse(ownedFile(file,mark(st)));
    requireOk(['off','read','write'].includes(doc.mode)&&typeof doc.revision==='string');
    if(doc.binding!==binding)return {mode:'off',revision:doc.revision};
    const spaces=doc.spaces||[];
    requireOk(Array.isArray(spaces)&&spaces.length<=16&&spaces.every(x=>agentId(x.agent)&&typeof x.identity==='string')&&
      (!spaces.length||['read','write'].includes(doc.access)));
    const folders=doc.folders??[];
    requireOk(validFolders(folders)&&folders.every(f=>typeof f.path==='string'&&typeof f.identity==='string'));
    return {mode:doc.mode,revision:doc.revision,...(folders.length?{folders}:{}),...(spaces.length?{spaces,access:doc.access}:{})};
  }
  function save(revision,mode,agents=[],access='off',requested){
    const prior=state();
    requireOk(prior.revision===revision&&['off','read','write'].includes(mode));
    requireOk(Array.isArray(agents)&&agents.length<=16&&agents.every(agentId)&&new Set(agents).size===agents.length&&
      (agents.length?['read','write'].includes(access):access==='off'));
    requireOk(requested!==undefined||!prior.folders?.length);
    const rows=requested===undefined?[]:requested;
    requireOk(Array.isArray(rows)&&rows.length<=8);
    const folders=rows.map(r=>{
      const existing=r&&Object.hasOwn(r,'id');
      requireOk(r&&Object.keys(r).every(k=>['label','mode',existing?'id':'path'].includes(k)));
      const old=existing&&prior.folders?.find(s=>s.id===r.id);
      requireOk(!existing||old);
      const path=existing?old.path:r.path;
      const identity=customFolder(path,worker,r.mode);
      requireOk(!existing||identity===old.identity);
      return {id:existing?old.id:randomUUID(),path,identity,label:r.label,mode:r.mode};
    });
    requireOk(validFolders(folders)&&folders.every((a,i)=>folders.slice(i+1).every(b=>!overlaps(a.path,b.path))));
    const spaces=agents.map(agent=>({agent,identity:workspace(agent,true).identity}));
    if(mode!=='off'){
      directory(resolve(base,'..'));
      if(!stat(root))mkdirSync(root,{mode:0o700});
      directory(root);
    }
    const tmp=file+'.'+randomUUID();
    writeFileSync(tmp,JSON.stringify({revision:randomUUID(),binding,mode,spaces,access,folders}),{flag:'wx',mode:0o600});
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
      const folders=[];
      for(const {id,path,label,identity,mode} of r.folders||[]){
        try{
          if(customFolder(path,worker,mode)===identity)folders.push({id,label,mode});
        }catch{/* A missing or re-mounted volume cannot inherit the previous grant. */}
      }
      if(r.mode==='off'&&!spaces.length&&!folders.length)return;
      const st=r.mode==='off'?null:directory(root);
      return {mode:r.mode,scan:true,revision:hash([r.revision,st?.dev,st?.ino,spaces,folders]),
        ...(spaces.length?{spaces}:{}),...(folders.length?{folders}:{})};
    }catch{return;}
  }
  function handle(task){
    const grant=report();
    requireOk(grant&&grant.revision===task.revision&&Array.isArray(task.path)&&task.path.length<=16&&task.path.every(shareName));
    const scoped=task.agent!==undefined,custom=task.folder!==undefined;
    requireOk(!(scoped&&custom));
    const mode=custom?grant.folders?.find(s=>s.id===task.folder)?.mode:
      scoped?grant.spaces?.find(s=>s.agent===task.agent)?.mode:grant.mode;
    requireOk(['read','write'].includes(mode));
    const selected=custom&&state().folders?.find(x=>x.id===task.folder);
    const anchor=custom?selected.path:scoped?workspace(task.agent).path:root;
    const device=directory(anchor).dev;
    const resolveFolder=(parts=task.path)=>{
      if(custom)requireOk(customFolder(anchor,worker,mode)===selected.identity);
      let where=anchor;
      directory(where);
      for(const name of parts){
        where=join(where,name);
        requireOk(directory(where).dev===device);
      }
      return where;
    };
    const where=resolveFolder();
    if(task.op==='scan'){
      const result=scan(task.path,resolveFolder,device,task.query===undefined?'':task.query);
      requireOk(report()?.revision===task.revision&&resolveFolder()===where);
      return result;
    }
    if(task.op==='list'){
      const entries=opendirSync(where),items=[];
      let skipped=0;
      try{
        let entry,count=0;
        while((entry=entries.readSync())){
          requireOk(++count<=3000);
          const item=metadata(where,entry.name,device);
          if(item&&(!item.folder||task.path.length<16))items.push(item);else skipped++;
        }
      }finally{entries.closeSync();}
      items.sort((a,b)=>Number(b.folder)-Number(a.folder)||a.name.localeCompare(b.name));
      requireOk(report()?.revision===task.revision&&resolveFolder()===where);
      return {items,skipped};
    }
    const {name}=task;
    requireOk(shareName(name));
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
