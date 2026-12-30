// Local file grants, never a general path supplied by the controller.
// Only the loopback panel can change the grant. It is bound to the enrollment.
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {homedir} from 'node:os';
import {promisify} from 'node:util';
import {dirname,join,resolve} from 'node:path';
import {constants as fs,accessSync,closeSync,fstatSync,openSync,readFileSync,writeFileSync,renameSync,
  mkdirSync,lstatSync,realpathSync,linkSync,unlinkSync,opendirSync,
  read,write,fsync,ftruncateSync,fsyncSync,statfsSync} from 'node:fs';

const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const requireOk=v=>{if(!v)throw Error('请核对共享授权、文件名、类型和目录权限');};
export const segment=(s,hidden=false)=>typeof s==='string'&&s.length>0&&s.length<=140&&s===s.trim()&&
  (!s.startsWith('.')||hidden===true&&s.length>1&&!s.startsWith('..'))&&
  !/[\\\/:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s)&&s.isWellFormed();
// The controller only sees the random handle, display label and access mode.
// Share the validation rules across both ends of the file ticket.
const sensitive=/(?:^|[ ._-])(?:api[-_]?keys?|credentials?|access[-_]?keys?|passwords?|secrets?|tokens?|auth(?:orization)?|cookies?|private[-_]?keys?|keychains?|openclaw|id_(?:ed25519|rsa)|cp_[a-z0-9_-]{43}|sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9_-]{16,})(?:[ ._-]|$)|密码|密钥|私钥|口令|令牌|凭据|^clawpool-(?:shared-|worker(?:$|[-_]))|\.share\.json$|^node_modules$/iu;
const normalized=s=>s.normalize('NFKC').toLowerCase();
// "Show hidden" is an explicit browse choice, never permission to read a
// credential store, shell profile, private staging area or backup metadata.
const privateDot=/^\.(?:_|ssh|aws|aws-sso|azure|gnupg|gpg|kube|config|git|svn|hg|docker|npm|nvm|pki|local|netrc|npmrc|env|envrc|profile|bash|zsh|auth|vault|op|ds_store|trash|trashes|spotlight|fseventsd|temporaryitems|documentrevisions|mobilebackups|clawpool|openclaw|codex|claude|cursor|vscode|cache|gradle|m2|cargo|rustup|secrets?|keychains?|mozilla|chromium|icloud|dropbox|onedrive|google|password|tokens?|history|bash_history|zsh_history|well-known|htaccess|htpasswd|idea|sshconfig|gem|bundle|settings|sqlite|terraform|android|iterm|vim|apple|partial-|vol(?:$|\.))/iu;
export const shareName=(s,hidden=false)=>segment(s,hidden)&&!sensitive.test(normalized(s))&&
  (!normalized(s).startsWith('.')||hidden===true&&s.startsWith('.')&&!privateDot.test(normalized(s))&&
    !/^\.[.\s]|(?:^|\.)[a-z]*rc(?:$|\.)|^\.DS_Store$/iu.test(normalized(s)))&&
  !/^(?:identity|soul|memory|user|agents|tools|bootstrap|heartbeat)\.md$|\.(?:keychain-db|app|bundle|photoslibrary|photolibrary|mailbox|keychain)$/i.test(s);
export const supported=(s,hidden=false)=>shareName(s,hidden)&&/\.(txt|md|csv|json|pdf|docx|xlsx|pptx|png|jpe?g|webp)$/i.test(s);

// A controller policy can narrow this set. Never infer permission from MIME,
// nor use a chunk policy to increase the legacy single-request byte limit.
export const transferExtensions=Object.freeze([
  'txt','md','csv','json','pdf','docx','xlsx','pptx','png','jpg','jpeg','webp',
  'tsv','rtf','odt','ods','odp','jsonl','ndjson','gif','bmp','tif','tiff','heic','heif','avif',
  'mp3','m4a','aac','wav','flac','ogg','opus','mp4','m4v','mov','avi','mkv','webm',
  'zip','7z','rar','tar','gz','bz2','xz'
]);
export function transferFile(name,size,policy,hidden=false){
  if(!shareName(name,hidden)||!Number.isSafeInteger(size)||size<=0||
    !Number.isSafeInteger(policy?.maxBytes)||policy.maxBytes<=0||policy.maxBytes>2**40||size>policy.maxBytes||
    !Array.isArray(policy.extensions)||policy.extensions.length>transferExtensions.length)return false;
  if(/\.(?:env|pem|key|pfx|p12|keychain-db|app|command|exe|sh|js|ps1|bat|dmg|pkg|sqlite|db)(?:\.|$)/i.test(name))return false;
  const ext=/\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
  return transferExtensions.includes(ext)&&policy.extensions.includes(ext);
}

export const scanQuery=s=>typeof s==='string'&&s.length<=140&&s.isWellFormed()&&!/[\\\/:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s);
export const scanMatch=(name,query)=>normalized(name).includes(normalized(query).trim());
export const scanLimits={inspected:5000,rows:500,bytes:1024*1024,ms:350};
export const folderId=id=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
export const validFolders=(rows,disks=false)=>Array.isArray(rows)&&rows.length<=(disks?72:8)&&
  rows.filter(r=>!r?.volume).length<=8&&rows.filter(r=>r?.volume).length<=64&&
  rows.filter(r=>r?.systemRoot).length<=1&&rows.filter(r=>r?.home).length<=1&&
  rows.every(r=>folderId(r?.id)&&shareName(r.label)&&r.label.length<=48&&
    (r.systemRoot===undefined||r.systemRoot===true&&r.volume===true&&r.mode!=='write'&&!r.home)&&
    (r.home===undefined||r.home===true&&r.volume===true)&&
    (r.volume===undefined?['read','write']:disks&&r.volume===true?['off','read','write']:[]).includes(r.mode))&&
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
const metadata=(where,name,device,policy,hidden)=>{
  if(!shareName(name,hidden))return;
  const path=join(where,name),st=stat(path);
  if(!st||st.uid!==process.getuid()||st.dev!==device)return;
  if(st.isDirectory()&&!(st.mode&0o022))return {name,folder:true};
  if(st.isFile()&&st.nlink===1&&(policy===undefined?small(st)&&supported(name,hidden):transferFile(name,st.size,policy,hidden)))
    return {name,folder:false,version:mark(st),size:st.size,updated:Math.floor(st.mtimeMs)};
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
function scan(start,resolveFolder,device,query,policy,visible,hidden,prefix){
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
        if(!visible(where,entry.name))continue;
        const item=metadata(where,entry.name,device,policy,hidden);
        if(!item)continue;
        if(item.folder){
          if(path.length+prefix.length>=16){truncated=true;continue;}
          queue.push([...path,item.name]);
        }
        if(!scanMatch(item.name,query))continue;
        const row={...item,path:[...prefix,...path]};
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

const readBytes=promisify(read),writeBytes=promisify(write),flush=promisify(fsync);
const chunkOps=['space','chunkRead','chunkHash','chunkOpen','chunkWrite','chunkCommit','chunkAbort'];
const chunkBytes=4*1024*1024,partLifetime=24*3600*1000,activeTransfers=new Set();
const digest=b=>createHash('sha256').update(b).digest('hex');
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
function guard(ok,transferCode='DENIED'){
  if(!ok)throw Object.assign(Error('传输未完成'),{transferCode});
}
function safeFailure(e){
  const code=['ENOSPC','EDQUOT','EFBIG'].includes(e.code)?'NO_SPACE':e.code==='EEXIST'?'CONFLICT':
    ['EMFILE','ENFILE','EBUSY'].includes(e.code)?'BUSY':['ENOENT','ELOOP','ENOTDIR','ESTALE'].includes(e.code)?'CHANGED':'DENIED';
  guard(false,e.transferCode||code);
}
function available(where){
  const st=statfsSync(where,{bigint:true});
  return Math.max(0,Math.min(Number.MAX_SAFE_INTEGER,Number(st.bavail*st.bsize))-64*1024*1024);
}
function room(where,remaining){
  const freeBytes=available(where);
  guard(freeBytes>=remaining,'NO_SPACE');
  return freeBytes;
}
function syncDir(path){
  const fd=openSync(path,fs.O_RDONLY|fs.O_NOFOLLOW|fs.O_DIRECTORY);
  try{fsyncSync(fd);}finally{closeSync(fd);}
}
function blockLength(size,offset){
  guard(Number.isSafeInteger(offset)&&offset>=0&&offset<size&&offset%chunkBytes===0,'OFFSET');
  return Math.min(chunkBytes,size-offset);
}
async function readBlock(fd,buffer,offset,length){
  let done=0;
  while(done<length){
    const {bytesRead:n}=await readBytes(fd,buffer,done,length-done,offset+done);
    guard(n,'CHANGED');done+=n;
  }
  return buffer.subarray(0,length);
}
const inode=st=>hash([st.dev,st.ino,st.birthtimeMs]);
function folderChain(anchor,parts,base=directory){
  const chain=[inode(base(anchor))];
  let cursor=anchor;
  for(const segment of parts){
    cursor=join(cursor,segment);
    chain.push(inode(directory(cursor)));
  }
  return chain;
}

// The Worker allows six concurrent tickets. Bound source and staging digests
// here as well, using one reusable buffer per file and yielding between reads.
let hashing=0;
async function hashFile(fd,size,verify){
  guard(hashing<6,'BUSY');
  hashing++;
  try{
    const sum=createHash('sha256'),buf=Buffer.allocUnsafe(Math.min(size,chunkBytes));
    let nextCheck=0;
    for(let start=0;start<size;start+=chunkBytes){
      sum.update(await readBlock(fd,buf,start,Math.min(chunkBytes,size-start)));
      if(start%(chunkBytes*32)===0||performance.now()>=nextCheck){
        verify();nextCheck=performance.now()+1000;
      }
    }
    verify();
    return sum.digest('hex');
  }finally{hashing--;}
}
async function chunkRead(task,path,scope){
  const {version,size,offset}=task,full=task.op==='chunkHash';
  const matches=st=>st?.isFile()&&st.uid===process.getuid()&&st.dev===scope.device&&
    st.nlink===1&&st.size===size&&mark(st)===version;
  if(full)guard(offset===undefined,'OFFSET');
  const length=full?0:blockLength(size,offset);
  const origin=scope.origin??(()=>hash(folderChain(scope.anchor,task.path,scope.base)));
  const selected=origin();
  guard(matches(stat(path)),'CHANGED');
  const fd=openSync(path,fs.O_RDONLY|fs.O_NOFOLLOW|fs.O_NONBLOCK);
  try{
    const verify=()=>guard(matches(fstatSync(fd))&&matches(stat(path))&&scope.current()&&origin()===selected,'CHANGED');
    guard(matches(fstatSync(fd)),'CHANGED');
    if(full)return {sha256:await hashFile(fd,size,verify)};
    const bytes=await readBlock(fd,Buffer.allocUnsafe(length),offset,length);
    verify();
    return {data:bytes.toString('base64'),sha256:digest(bytes)};
  }finally{closeSync(fd);}
}
const privatePart=st=>st?.isFile()&&st.uid===process.getuid()&&st.nlink===1&&!(st.mode&0o077);

// One private staging area per grant root, on the same volume as the destination.
// A signed checkpoint advances only after the file bytes have reached disk.
// Neither the original path nor the file name is written to the checkpoint.
function chunkStorage(binding,token){
  const folder=anchor=>join(anchor,'.clawpool-parts-'+binding.slice(0,24));
  const sign=value=>createHmac('sha256',token).update(JSON.stringify([binding,value])).digest('hex');
  const swept=new Map();
  function openArea(anchor,create){
    const area=folder(anchor);
    if(!stat(area)){
      if(!create)return;
      mkdirSync(area,{mode:0o700});syncDir(anchor);
    }
    const st=directory(area);
    guard(!(st.mode&0o077)&&st.dev===directory(anchor).dev);
    return area;
  }
  function record(path,transfer){
    const st=stat(path);
    if(!st)return;
    guard(privatePart(st)&&st.size<=2048,'CHANGED');
    const {value,mac}=JSON.parse(ownedFile(path,mark(st)));
    guard(mac===sign(value)&&value.transfer===transfer,'CHANGED');
    return value;
  }
  function checkpoint(area,info){
    const path=join(area,info.transfer+'.json'),tmp=path+'.'+randomUUID();
    const value={...info,at:Date.now()};
    const fd=openSync(tmp,'wx',0o600);
    try{
      writeFileSync(fd,JSON.stringify({value,mac:sign(value)}));fsyncSync(fd);
      renameSync(tmp,path);syncDir(area);
    }finally{
      const own=inode(fstatSync(fd));closeSync(fd);
      const pending=stat(tmp);
      if(privatePart(pending)&&inode(pending)===own)unlinkSync(tmp);
    }
  }
  function discard(area,info){
    const part=join(area,info.transfer+'.part'),meta=join(area,info.transfer+'.json');
    const st=stat(part);
    guard(privatePart(st)&&inode(st)===info.inode,'CHANGED');
    unlinkSync(part);unlinkSync(meta);syncDir(area);
  }
  function sweep(anchor){
    if(Date.now()-(swept.get(anchor)??-Infinity)<300000)return;
    swept.set(anchor,Date.now());
    const area=openArea(anchor,false);
    if(!area)return;
    const dir=opendirSync(area);
    try{
      for(let i=0;i<512;i++){
        const entry=dir.readSync();
        if(!entry)break;
        const transfer=/^([0-9a-f]{64})\.json$/.exec(entry.name)?.[1];
        if(!transfer||activeTransfers.has(transfer))continue;
        try{
          const meta=join(area,entry.name),part=join(area,transfer+'.part');
          const item=record(meta,transfer),st=stat(part);
          if(!item)continue;
          // A power cut between link and unlink can leave one staging link
          // to an already published file. Remove only this verified link.
          if(!st){unlinkSync(meta);syncDir(area);}
          else if(item.publishing&&st.nlink===2&&st.isFile()&&inode(st)===item.inode){
            unlinkSync(part);unlinkSync(meta);syncDir(area);
          }else if(Date.now()-item.at>=partLifetime)discard(area,item);
        }catch{/* Unrecognized or replaced files do not belong to this cleanup. */}
      }
    }finally{dir.closeSync();}
  }
  async function act(task,scope){
    const {op,name,size,policy,transfer,offset,sha256,data}=task,{mode,anchor,where,device,current}=scope;
    if(op==='space')return {freeBytes:available(where)};
    guard(hex(transfer)&&transferFile(name,size,policy,task.hidden));
    const final=join(where,name);
    if(op==='chunkRead'||op==='chunkHash')return chunkRead(task,final,scope);
    guard(mode==='write');
    guard(!activeTransfers.has(transfer),'BUSY');
    activeTransfers.add(transfer);
    try{
      const area=openArea(anchor,op==='chunkOpen');
      guard(area,'CHANGED');
      const target=()=>hash([task.revision,task.folder,task.agent,name,size,where,
        folderChain(anchor,task.path),inode(directory(area))]);
      const key=target(),part=join(area,transfer+'.part'),meta=join(area,transfer+'.json');
      const verify=()=>{
        guard(current()&&key===target(),'CHANGED');
        guard(!stat(final),'CONFLICT');
      };
      if(op!=='chunkAbort')verify();
      const info=record(meta,transfer);
      if(!info){
        guard(op==='chunkOpen','CHANGED');
        const freeBytes=room(where,size);
        const fd=openSync(part,'wx',0o600);
        try{
          fsyncSync(fd);
          checkpoint(area,{transfer,target:key,inode:inode(fstatSync(fd)),offset:0});
        }catch(e){
          const orphan=stat(part);
          if(!stat(meta)&&privatePart(orphan)&&inode(orphan)===inode(fstatSync(fd)))unlinkSync(part);
          throw e;
        }finally{closeSync(fd);}
        return {offset:0,freeBytes};
      }
      guard(info.target===key,'CHANGED');
      if(op==='chunkAbort'){discard(area,info);return {removed:true};}
      const pos=info.offset;
      guard(pos<=size&&(pos===size||pos%chunkBytes===0),'OFFSET');
      const matches=st=>privatePart(st)&&st.dev===device&&inode(st)===info.inode;
      guard(matches(stat(part)),'CHANGED');
      const fd=openSync(part,fs.O_NOFOLLOW|fs.O_NONBLOCK|fs.O_RDWR);
      try{
        const before=fstatSync(fd);
        guard(matches(before)&&before.size>=pos&&before.size<=Math.min(size,pos+chunkBytes),'CHANGED');
        if(op==='chunkOpen'){
          // A crash after a partial write may leave a tail beyond the durable offset.
          if(before.size!==pos){ftruncateSync(fd,pos);fsyncSync(fd);}
          const freeBytes=room(where,size-pos);
          checkpoint(area,info);
          return {offset:pos,freeBytes};
        }
        guard(before.size===pos,'OFFSET');
        if(op==='chunkWrite'){
          guard(offset===pos,'OFFSET');
          const length=blockLength(size,offset);
          guard(typeof data==='string'&&data.length===4*Math.ceil(length/3),'OFFSET');
          const buf=Buffer.from(data,'base64');
          guard(buf.length===length&&buf.toString('base64')===data&&hex(sha256)&&digest(buf)===sha256,'CHECKSUM');
          room(where,size-pos);
          let done=0;
          while(done<length){
            const {bytesWritten:n}=await writeBytes(fd,buf,done,length-done,pos+done);
            guard(n,'NO_SPACE');done+=n;
          }
          await flush(fd);verify();
          guard(matches(stat(part))&&fstatSync(fd).size===pos+done,'CHANGED');
          checkpoint(area,{...info,offset:pos+done});
          return {offset:pos+done};
        }
        guard(op==='chunkCommit'&&pos===size,'OFFSET');
        guard(hex(sha256),'CHECKSUM');
        guard(await hashFile(fd,size,verify)===sha256,'CHECKSUM');
        verify();
        checkpoint(area,{...info,publishing:true});
        verify();
        const now=stat(part);
        guard(matches(now)&&mark(now)===mark(before)&&mark(fstatSync(fd))===mark(before),'CHANGED');
        // link is atomic and refuses an existing destination, including a symlink.
        linkSync(part,final);syncDir(where);
        unlinkSync(part);unlinkSync(meta);syncDir(area);
        return {created:true,sha256};
      }finally{closeSync(fd);}
    }finally{activeTransfers.delete(transfer);}
  }
  return {act,sweep};
}

// Read only the local mount table. Treat OS, virtual and network mounts as
// separate trust boundaries. No recursive traversal or file data on heartbeat.
export function parseLocalVolumes(mounts,home=homedir()){
  const rows=[{home:true,path:home,label:'启动磁盘 · 当前用户'}],seen=new Set([home]);
  for(const line of mounts.split('\n')){
    const match=/^(\/dev\/disk\d+(?:s\d+)*) on (\/Volumes\/[^/]+) \(([^()]*)\)$/.exec(line);
    if(!match)continue;
    const [,device,path,properties]=match,flags=properties.split(/,\s*/);
    if(!flags.includes('local')||flags.includes('nobrowse')||flags.includes('quarantine')||
       seen.has(path)||/[\p{C}\p{Zl}\p{Zp}]/u.test(path)||resolve(path)!==path)continue;
    seen.add(path);
    rows.push({path,label:path.slice(9),readOnly:flags.includes('read-only'),device});
  }
  return rows;
}
const withRoot=rows=>[...rows.slice(0,1),{path:'/',systemRoot:true,readOnly:true,label:'启动磁盘 · 根目录'},...rows.slice(1)];
export async function localVolumes(){
  if(process.platform!=='darwin')return [];
  try{
    const {stdout}=await promisify(execFile)('/sbin/mount',[],{encoding:'utf8',env:{LC_ALL:'C',PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},
      timeout:2000,killSignal:'SIGKILL',maxBuffer:1024*1024});
    return withRoot(parseLocalVolumes(stdout));
  }catch{return withRoot(parseLocalVolumes(''));}
}
// Only directories allow root ownership. All file reads still require the current UID.
function rootDirectory(path){
  const st=stat(path);
  requireOk(st?.isDirectory()&&(st.uid===0||st.uid===process.getuid())&&realpathSync(path)===path);
  accessSync(path,fs.R_OK|fs.X_OK);
  return st;
}
// External macOS volumes can have a root-owned top directory. Only
// browse that mountpoint, never grant writes or relax ownership below it.
function mountedDirectory(path){
  const st=stat(path);
  if(st?.isDirectory()&&st.uid===0&&!(st.mode&0o002)&&realpathSync(path)===path&&st.dev!==stat(dirname(path))?.dev)return st;
  return directory(path);
}
export function volumeInventory(){
  let rows=process.platform==='darwin'?withRoot(parseLocalVolumes('')):[],next=0,inflight=false;
  return ()=>{
    if(!inflight&&performance.now()>=next){
      inflight=true;
      localVolumes().then(items=>{rows=items;}).finally(()=>{next=performance.now()+30000;inflight=false;});
    }
    return rows;
  };
}

const agentId=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(s);
export function localShare(dir,id,url,token,inventory=()=>[],volumeSource=()=>[],protectedWorkspaces=inventory){
  requireOk(/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id)&&url&&token);
  const base=resolve(dir),worker=dirname(base),file=join(base,id+'.share.json'),root=resolve(base,'..','ClawPool-Shared-'+id);
  const binding=hash([id,new URL(url).origin,token]);
  const parts=chunkStorage(binding,token);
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
    const volumeMode=doc.volumeMode??'off';
    requireOk(['off','read','write'].includes(volumeMode));
    return {mode:doc.mode,revision:doc.revision,...(volumeMode!=='off'?{volumeMode}:{}),...(folders.length?{folders}:{}),...(spaces.length?{spaces,access:doc.access}:{})};
  }
  function save(revision,mode,agents=[],access='off',requested,volumeMode){
    const prior=state();
    if(volumeMode===undefined)volumeMode=prior.volumeMode??'off';
    requireOk(['off','read','write'].includes(volumeMode));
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
    return commit(revision,{mode,spaces,access,folders,volumeMode});
  }
  // Updating the disk scope must never rebind a workspace or folder to a
  // replacement directory, even when it still has the same ID and name.
  function setVolumeMode(revision,volumeMode){
    const prior=state();
    requireOk(prior.revision===revision&&['off','read','write'].includes(volumeMode));
    return commit(revision,{...prior,volumeMode});
  }
  function commit(revision,settings){
    const tmp=file+'.'+randomUUID();
    writeFileSync(tmp,JSON.stringify({...settings,revision:randomUUID(),binding}),{flag:'wx',mode:0o600,flush:true});
    try{requireOk(state().revision===revision);renameSync(tmp,file);}
    finally{if(stat(tmp))unlinkSync(tmp);}
    return state();
  }
  // The mounted paths never cross the device boundary. A new mount or a
  // different registration cannot inherit the previous disk's transfer IDs.
  function volumes(r=state()){
    const rows=[],used=new Set((r.folders||[]).map(f=>normalized(f.label))),paths=new Set();
    const sources=volumeSource();
    if(!Array.isArray(sources))return rows;
    for(const source of sources){
      if(rows.length>=64)break;
      try{
        const {path,home,device,readOnly,systemRoot}=source;
        if(typeof path!=='string'||!path.startsWith('/')||path==='/'&&!systemRoot||resolve(path)!==path||paths.has(path))continue;
        let mode='off',stamp;
        if(r.volumeMode&&r.volumeMode!=='off'&&!within(normalized(path),normalized(worker))){
          try{
            const st=systemRoot?rootDirectory(path):device?mountedDirectory(path):directory(path);
            if(device&&st.dev===stat(dirname(path))?.dev)continue;
            stamp=inode(st);
            accessSync(path,fs.R_OK|fs.X_OK);
            mode='read';
            if(r.volumeMode==='write'&&!systemRoot&&!readOnly&&st.uid===process.getuid()){
              accessSync(path,fs.W_OK);
              mode='write';
            }
          }catch{/* Keep the disk visible when the OS does not grant access. */}
        }
        const opaque=createHmac('sha256',token).update(JSON.stringify([binding,path,!!home,device,stamp,...(systemRoot?['root']:[])])).digest('hex');
        const id=opaque.slice(0,8)+'-'+opaque.slice(8,12)+'-4'+opaque.slice(13,16)+'-a'+opaque.slice(17,20)+'-'+opaque.slice(20,32);
        const title=shareName(source.label)&&source.label.length<=40?source.label:'本地磁盘';
        let label=title,n=1;
        while(used.has(normalized(label)))label=title+' ('+(++n)+')';
        used.add(normalized(label));paths.add(path);
        rows.push({id,label,mode,volume:true,path,device,home:!!home,systemRoot:!!systemRoot});
      }catch{/* A removable drive may disappear between enumeration and lstat. */}
    }
    return rows;
  }
  function clean(anchor,mode){
    if(mode==='write')try{parts.sweep(anchor);}catch{/* Cleanup never disables existing grants. */}
  }
  function report(){
    try{
      const r=state();
      const spaces=[];
      for(const s of r.spaces||[]){
        try{
          const current=workspace(s.agent);
          if(current.identity===s.identity){
            spaces.push({agent:s.agent,mode:r.access});
            clean(current.path,r.access);
          }
        }catch{/* This grant no longer matches the local directory. */}
      }
      const folders=[];
      for(const {id,path,label,identity,mode} of r.folders||[]){
        try{
          if(customFolder(path,worker,mode)===identity){
            folders.push({id,label,mode});
            clean(path,mode);
          }
        }catch{/* A missing or re-mounted volume cannot inherit the previous grant. */}
      }
      for(const {id,label,mode,path,home,systemRoot} of volumes(r)){
        folders.push({id,label,mode,volume:true,...(home?{home:true}:{}),...(systemRoot?{systemRoot:true}:{})});
        clean(path,mode);
      }
      if(r.mode==='off'&&!spaces.length&&!folders.length)return;
      const st=r.mode==='off'?null:directory(root);
      clean(root,r.mode);
      return {mode:r.mode,scan:true,chunks:true,hidden:true,revision:hash([r.revision,st?.dev,st?.ino,spaces,folders]),
        ...(spaces.length?{spaces}:{}),...(folders.length?{folders}:{})};
    }catch{return;}
  }
  function handle(task){
    if(!chunkOps.includes(task?.op))return operate(task,false);
    return Promise.resolve().then(()=>operate(task,true)).catch(safeFailure);
  }
  // Root is a read-only navigation entry. Re-enter a user's home or
  // mounted data disk through the same checked handle used by its shortcut.
  // Never follow an alternate path around a user's grant or enumerate peers.
  function browseRoot(task,entry,r,blocked){
    const {op,path,policy,query=''}=task,base=entry.path,hidden=task.hidden===true;
    requireOk(['list','scan','read','space','chunkRead','chunkHash'].includes(op)&&scanQuery(query));
    const disks=volumes(r).filter(x=>!x.systemRoot&&x.mode!=='off');
    const homes=join(base,'Users'),mounts=join(base,'Volumes');
    const match=(where,name)=>disks.find(d=>(where===homes?d.home:where===mounts&&!d.home)&&join(where,name)===d.path);
    const excluded=/^(?:private|etc|var|tmp|dev|cores|root|proc|sys|sbin|bin|usr|network|keychains?|preferences|accounts|application support|launchagents|launchdaemons|backups\.backupdb|system keychains|security|mail|messages|cookies|containers|group containers|databases|logs|caches|managed preferences|mobile documents|cloudstorage)$/i;
    const permit=(where,name)=>{
      if(!shareName(name,hidden)||excluded.test(normalized(name)))return false;
      // Case-insensitive APFS may resolve aliases even when realpath preserves the input.
      if(where===base&&['Users','Volumes'].some(key=>normalized(name)===normalized(key)&&name!==key))return false;
      if(where===homes&&name!=='Shared'&&!match(where,name))return false;
      if(where===mounts&&!match(where,name))return false;
      if(normalized(name)==='volumes'&&where!==base)return false;
      const next=normalized(join(where,name));
      return !blocked.some(p=>within(next,p));
    };
    const verify=parts=>{
      let where=base;
      const chain=[inode(rootDirectory(base))];
      for(const name of parts){
        requireOk(permit(where,name));
        const child=join(where,name),st=rootDirectory(child);
        // Compare filesystem identity too, including aliases outside JS case folding.
        if(where===base)for(const gate of [homes,mounts]){
          const key=stat(gate);
          requireOk(child===gate||!key||key.dev!==st.dev||key.ino!==st.ino);
        }
        requireOk(!match(where,name));
        where=child;chain.push(inode(st));
      }
      return {where,stamp:hash(chain)};
    };
    if(path.length>=2){
      const {where}=verify(path.slice(0,1));
      const volume=match(where,path[1]);
      if(volume){
        requireOk(permit(where,path[1]));
        return operate({...task,folder:volume.id,path:path.slice(2)},chunkOps.includes(op),path.slice(0,2));
      }
    }
    const {where,stamp}=verify(path);
    const current=()=>report()?.revision===task.revision&&verify(path).stamp===stamp;
    if(op==='space')return {freeBytes:available(where)};
    const device=stat(where).dev;
    if(op==='list'||op==='scan'){
      const dir=opendirSync(where),items=[];
      let skipped=0,scanned=0,truncated=false,bytes=0;
      try{
        for(let e;(e=dir.readSync());){
          if(scanned>=3000){truncated=true;break;}
          scanned++;
          if(!permit(where,e.name)){skipped++;continue;}
          const child=join(where,e.name);
          let item;
          try{
            const st=stat(child);
            if(st?.isDirectory()){
              if(path.length<16){
                rootDirectory(child);
                item={name:e.name,folder:true,browseOnly:true};
              }
            }else if(path.length&&st?.isFile())item=metadata(where,e.name,device,policy,hidden);
          }catch{/* Inaccessible entries are never re-tried with broader rights. */}
          if(!item){skipped++;continue;}
          if(op==='scan'){
            if(item.folder)truncated=true;
            if(!scanMatch(e.name,query))continue;
            item.path=path;
            bytes+=Buffer.byteLength(JSON.stringify(item))+1;
            if(items.length>=scanLimits.rows||bytes>scanLimits.bytes){truncated=true;break;}
          }
          items.push(item);
        }
      }finally{dir.closeSync();}
      requireOk(current());
      items.sort((a,b)=>Number(b.folder)-Number(a.folder)||a.name.localeCompare(b.name));
      if(op==='scan')return {items,scanned,truncated};
      requireOk(!truncated);
      return {items,skipped};
    }
    requireOk(path.length&&permit(where,task.name));
    const item=metadata(where,task.name,device,policy,hidden);
    requireOk(item&&!item.folder&&task.version===item.version);
    const file=join(where,item.name);
    if(op==='read'){
      requireOk(supported(item.name,hidden));
      const content=ownedFile(file,item.version);
      requireOk(current());
      return {name:item.name,data:content.toString('base64')};
    }
    requireOk(task.size===item.size);
    return chunkRead(task,file,{anchor:where,device,current,origin:()=>verify(path).stamp});
  }
  function operate(task,chunked,prefix=[]){
    const grant=report(),hidden=task?.hidden===true;
    if(chunked)guard(grant&&grant.revision===task.revision,'CHANGED');
    requireOk(grant&&grant.revision===task.revision&&Array.isArray(task.path)&&task.path.length<=16&&task.path.every(s=>shareName(s,hidden)));
    const scoped=task.agent!==undefined,custom=task.folder!==undefined;
    requireOk(!(scoped&&custom));
    const mode=custom?grant.folders?.find(s=>s.id===task.folder)?.mode:
      scoped?grant.spaces?.find(s=>s.agent===task.agent)?.mode:grant.mode;
    requireOk(['read','write'].includes(mode));
    const disk=custom&&grant.folders.find(s=>s.id===task.folder)?.volume===true;
    const r=custom&&state();
    const selected=custom&&(disk?volumes(r):r.folders)?.find(x=>x.id===task.folder);
    requireOk(!custom||selected?.mode===mode);
    const anchor=custom?selected.path:scoped?workspace(task.agent).path:root;
    // Explicit folder policies must not be bypassed by entering through the
    // disk. Keep private app data and all Worker/workspace files out of view.
    const protectedPaths=disk?[worker,...(r.folders||[]).map(f=>f.path),
      ...(protectedWorkspaces()||[]).map(x=>x.workspace).filter(x=>typeof x==='string'&&x.startsWith('/')&&x!=='/')].map(normalized):[];
    if(disk&&selected.systemRoot)return browseRoot(task,selected,r,protectedPaths);
    const inspect=disk&&selected.device&&mode==='read'?mountedDirectory:directory;
    const device=inspect(anchor).dev;
    const visible=(where,name)=>{
      if(!disk)return true;
      if(!shareName(name,hidden)||/^(?:library|applications|system|private|users|volumes|backups\.backupdb|lost\+found|autorun\.inf)$/i.test(normalized(name)))return false;
      const child=normalized(join(where,name));
      return !protectedPaths.some(p=>within(child,p));
    };
    const resolveFolder=(parts=task.path)=>{
      if(custom&&!disk)requireOk(customFolder(anchor,worker,mode)===selected.identity);
      let where=anchor;
      requireOk(inspect(where).dev===device);
      for(const name of parts){
        requireOk(visible(where,name));
        where=join(where,name);
        requireOk(directory(where).dev===device);
      }
      return where;
    };
    const where=resolveFolder();
    if(task.name!==undefined)requireOk(visible(where,task.name));
    if(chunked){
      const current=()=>report()?.revision===task.revision&&resolveFolder()===where;
      return parts.act(task,{current,mode,anchor,where,device,base:inspect});
    }
    if(task.op==='scan'){
      const result=scan(task.path,resolveFolder,device,task.query===undefined?'':task.query,task.policy,visible,hidden,prefix);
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
          const item=visible(where,entry.name)&&metadata(where,entry.name,device,task.policy,hidden);
          if(item&&(!item.folder||task.path.length+prefix.length<16))items.push(item);else skipped++;
        }
      }finally{entries.closeSync();}
      items.sort((a,b)=>Number(b.folder)-Number(a.folder)||a.name.localeCompare(b.name));
      requireOk(report()?.revision===task.revision&&resolveFolder()===where);
      return {items,skipped};
    }
    const {name}=task;
    requireOk(shareName(name,hidden));
    const path=join(where,name);
    if(task.op==='read'){
      requireOk(supported(name,hidden));
      const content=ownedFile(path,task.version);
      requireOk(report()?.revision===task.revision&&resolveFolder()===where);
      return {name,data:content.toString('base64')};
    }
    requireOk(mode==='write'&&report()?.revision===task.revision&&resolveFolder()===where&&!stat(path));
    if(task.op==='mkdir'){
      requireOk(task.path.length<16);
      mkdirSync(path,{mode:0o700});return {created:true};
    }
    requireOk(task.op==='put'&&supported(name,hidden)&&typeof task.data==='string'&&task.data.length<=6990508);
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
  return {state,save,setVolumeMode,report,handle,volumes};
}
