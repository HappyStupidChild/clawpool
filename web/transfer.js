'use strict';
// Each call handles one file. Control messages carry a capability scoped to the
// actor and destination. No binary payloads are stored in localStorage.
window.DriveTransfer=(()=>{
  const block=4*1024*1024,hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
  const digest=s=>sha256(new TextEncoder().encode(JSON.stringify(s)));
  const policy=()=>request('drive/transfer-policy',{});
  // Keep the browser's hidden-name guard aligned with Worker shareName.
  const privateDot=/^\.(?:_|ssh|aws|aws-sso|azure|gnupg|gpg|kube|config|git|svn|hg|docker|npm|nvm|pki|local|netrc|npmrc|env|envrc|profile|bash|zsh|auth|vault|op|ds_store|trash|trashes|spotlight|fseventsd|temporaryitems|documentrevisions|mobilebackups|clawpool|openclaw|codex|claude|cursor|vscode|cache|gradle|m2|cargo|rustup|secrets?|keychains?|mozilla|chromium|icloud|dropbox|onedrive|google|password|tokens?|history|bash_history|zsh_history|well-known|htaccess|htpasswd|idea|sshconfig|gem|bundle|settings|sqlite|terraform|android|iterm|vim|apple|partial-|vol(?:$|\.))/iu;
  const hiddenName=s=>typeof s==='string'&&s.startsWith('.')&&s.length>1&&
    !privateDot.test(s.normalize('NFKC'))&&
    !/(?:^|[ ._-])(?:credentials?|private[-_]?keys?|api[-_]?keys?|access[-_]?keys?|id_(?:rsa|ed25519)|passwords?|secrets?|tokens?|cookies?|keychains?)(?:[ ._-]|$)|密码|密钥|私钥|口令|令牌|凭据/iu.test(s.normalize('NFKC'))&&
    !/^\.[.\s]|(?:^|\.)[a-z]*rc(?:$|\.)/iu.test(s.normalize('NFKC'));
  const dot=s=>typeof s==='string'&&s.startsWith('.');
  const allowed=(name,size,p,storage=false,hidden=false)=>typeof name==='string'&&name.length<=140&&
    !!name.trim()&&name===name.trim()&&(!dot(name)||hidden===true&&hiddenName(name))&&!/[\\/:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)&&
    Number.isSafeInteger(size)&&size>0&&size<=(storage?p.storageBytes:p.maxBytes)&&
    name.lastIndexOf('.')>0&&p.extensions.includes(name.split('.').at(-1).toLowerCase());
  const local=t=>t.kind==='disk'||t.kind==='save';
  const endpoint=t=>{
    if(t.kind==='worker'){
      const {node,identity,agent,folder,path,version}=t;
      return {node,identity,agent,folder,path,version};
    }
    if(t.kind!=='pool')throw Error('请重新选择文件传输位置');
    const {space,parent,version,expected,replace}=t;
    return {space,parent,version,expected,replace};
  };
  const api=(t,op,fields={})=>{
    const hidden=dot(fields.name)||t.path?.some(dot);
    return request('drive/'+(t.kind==='pool'?'chunk':'device'),{...endpoint(t),op,...fields,...(hidden?{hidden:true}:{})});
  };
  const space=t=>local(t)?Promise.resolve({freeBytes:null}):api(t,'space');
  function encode(data){
    if(data.toBase64)return data.toBase64();
    const pieces=[];
    for(let n=0;n<data.length;n+=24576)pieces.push(btoa(String.fromCharCode(...data.subarray(n,n+24576))));
    return pieces.join('');
  }
  function decode(s){
    if(Uint8Array.fromBase64)return Uint8Array.fromBase64(s);
    const raw=atob(s),data=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++)data[i]=raw.charCodeAt(i);
    return data;
  }
  // A new upload of a previously deleted file must not reuse its old receipt.
  // Keep only a random nonce and time, indexed by a non-reversible key.
  const memory=new Map(),ttl=86400000,prefix='clawpool:file:';
  function resumeKey({source:s,target:t,name,size}){
    const path=s.kind==='file'?[s.file.name,s.file.lastModified,s.file.webkitRelativePath]:endpoint(s);
    const id=digest([pool.user.id,pool.user.department,s.kind,path,t.kind,local(t)?(t.dir||t.handle)?.name:endpoint(t),name,size]);
    const key=prefix+id;
    let state=memory.get(key);
    try{
      const old=JSON.parse(localStorage.getItem(key));
      if(old?.time>Date.now()-ttl&&hex(old.value))state=old;
      if(localStorage.length>100){
        for(const k of Object.keys(localStorage))if(k.startsWith(prefix)&&JSON.parse(localStorage.getItem(k))?.time<Date.now()-ttl)
          localStorage.removeItem(k);
      }
    }catch{}
    if(!state||state.time<Date.now()-ttl)state={value:digest([id,...crypto.getRandomValues(new Uint32Array(8))])};
    let next=0;
    function keep(){
      if(Date.now()<next)return;
      state.time=Date.now();next=state.time+60000;
      memory.set(key,state);
      try{localStorage.setItem(key,JSON.stringify(state));}catch{}
    }
    keep();
    return {transfer:state.value,keep,clear(){
      memory.delete(key);
      try{if(JSON.parse(localStorage.getItem(key))?.value===state.value)localStorage.removeItem(key);}catch{}
    }};
  }
  const stopped=()=>new DOMException('传输中断，重新选择相同来源和目标可继续','AbortError');
  async function cancel(options){
    const {active,target,name,size}=options;
    if(!active())throw stopped();
    const checkpoint=resumeKey(options);
    if(!local(target)){
      const result=await api(target,'chunkAbort',{name,size,transfer:checkpoint.transfer});
      if(typeof result.removed!=='boolean')throw Error('请核对未完成的传输');
    }else{
      const sink=await localTransferSink(target,name,size,checkpoint.transfer,active);
      try{await sink.open();await sink.cancel();}finally{await sink.close();}
    }
    checkpoint.clear();
  }
  async function copy(options){
    const {source,target,name,size,policy:p,active,signal,onProgress=()=>{}}=options;
    const ok=()=>!signal.aborted&&active();
    const check=()=>{if(!ok())throw stopped();};
    check();
    const remote=target.kind==='worker'||source.kind==='worker';
    if(p?.chunkBytes!==block||!Number.isSafeInteger(size)||size<=0||
        remote&&!allowed(name,size,p,false,true)||target.kind==='pool'&&!allowed(name,size,p,true,true))
      throw Error('请核对文件名、格式和单文件上限');
    if(source.kind==='file'&&source.file.size!==size)throw Error('文件已变化，请重新选择');
    const checkpoint=resumeKey(options),base={transfer:checkpoint.transfer,name,size,policyRevision:p.revision};
    const src={...base,name:source.name||name};
    let sink,pos=0,resumedBytes=0,start=0;
    const progress=(phase,sent=pos)=>{
      const elapsed=(performance.now()-start)/1000;
      const speed=start&&elapsed>0?(sent-resumedBytes)/elapsed:0;
      onProgress({bytes:sent,total:size,speed:Math.max(0,speed),eta:speed>0?(size-sent)/speed:null,phase});
    };
    try{
      progress('核对断点');
      if(local(target)){
        sink=await localTransferSink(target,name,size,base.transfer,ok,
          n=>progress('本机写入 '+Math.floor(n/size*100)+'%'));
        pos=await sink.open();
      }else{
        const state=await api(target,'chunkOpen',base);
        pos=state.offset;
      }
      if(!Number.isSafeInteger(pos)||pos<0||pos>size||(pos!==size&&pos%block))throw Error('目标断点无效，请重新选择');
      check();
      resumedBytes=pos;
      const hash=sha256.create();
      const file=source.kind==='file'?source.file:null;
      let whole='';
      if(pos){
        // Rebuild the digest locally, or obtain it from the immutable version
        // at the source. Never fetch the already received prefix over the WAN.
        progress('核对已传部分');
        if(file){
          for(let at=0;at<pos;at+=block){
            check();hash.update(new Uint8Array(await file.slice(at,Math.min(at+block,pos)).arrayBuffer()));
          }
        }else{
          whole=(await api(source,'chunkHash',src)).sha256;
          if(!hex(whole))throw Error('未收到完整文件摘要');
        }
      }
      start=performance.now();
      while(pos<size){
        check();checkpoint.keep();
        const end=Math.min(size,pos+block);
        progress('读取中');
        const input=file?null:await api(source,'chunkRead',{...src,offset:pos});
        check();
        const data=file?new Uint8Array(await file.slice(pos,end).arrayBuffer()):decode(input.data);
        check();
        const sum=sha256(data);
        if(data.length!==end-pos||input&&input.sha256!==sum)throw Error('分块长度或 SHA-256 校验失败');
        if(!whole)hash.update(data);
        progress('传输中');
        const next=sink?await sink.write(pos,data,sum):
          (await api(target,'chunkWrite',{...base,offset:pos,data:input?.data??encode(data),sha256:sum})).offset;
        if(next!==end)throw Error('接收进度与预期不一致，请重新核对断点');
        pos=next;
        progress('传输中');
      }
      check();
      whole=whole||hash.hex();
      progress('整文件校验');
      const result=sink?await sink.commit(whole):await api(target,'chunkCommit',{...base,sha256:whole});
      if(result.sha256!==whole)throw Error('整文件校验失败，请核对目标');
      checkpoint.clear();
      return {...result,resumedBytes};
    }catch(e){
      if(signal.aborted){
        if(signal.reason==='cancel'&&sink){await sink.cancel();checkpoint.clear();}
        throw stopped();
      }
      throw e;
    }finally{if(sink)await sink.close();}
  }
  return Object.freeze({allowed,hiddenName,policy,space,copy,cancel});
})();

// Browser-only staging. Persist the handle for identity checks, never a path.
// Files remain private to this origin until all chunks pass the final hash.
async function localTransferSink(target,name,size,transfer,active,report=()=>{}){
  const step=4*1024*1024,ttl=86400000,hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
  const check=(ok,text='文件夹或目标文件已变更，请重新选择')=>{if(!ok)throw Error(text);};
  const conflict=()=>{throw Object.assign(Error('目标已有同名文件或目录'),{status:409});};
  const busy='该文件正在另一个窗口传输，请稍后再试',broken='本机暂存不完整，请取消后重新传输';
  const quota='浏览器暂存空间不足，请释放本站存储空间或选择较小文件';
  const stageName=v=>typeof v==='string'&&/^\.clawpool-transfer-[a-f0-9-]{36}$/.test(v);
  const disk=target.kind==='disk',handle=disk?target.dir:target.handle;
  check((disk||target.kind==='save')&&handle&&hex(transfer)&&Number.isSafeInteger(size)&&size>0&&size<=2**40);
  check(typeof name==='string'&&name&&name===name.trim()&&
    (!name.normalize('NFKC').startsWith('.')||DriveTransfer.hiddenName(name))&&!/[\\/:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name.normalize('NFKC')),'请核对目标名称');
  const tag=sha256(new TextEncoder().encode(name));
  let db,row,area,unlock,locked,closed=false,pending;
  const live=()=>check(!closed&&active(),'传输已停止，重新选择同一文件和目标可继续');
  async function verify(){
    live();
    if(disk)await target.verify();
    if(handle.queryPermission)check(await handle.queryPermission({mode:'readwrite'})==='granted','本机写入授权已失效，请重新选择目标');
    live();
  }
  async function capacity(bytes){
    const v=await navigator.storage?.estimate?.();
    if(Number.isFinite(v?.quota)&&Number.isFinite(v.usage))check(v.quota-v.usage>=bytes,quota);
  }
  function database(){
    return new Promise((resolve,reject)=>{
      const r=indexedDB.open('clawpool-local-receipts-v1',1);
      r.onupgradeneeded=()=>{
        r.result.createObjectStore('files').createIndex('updated','updated');
        r.result.createObjectStore('parts');
      };
      r.onerror=()=>reject(Error('浏览器无法保存传输进度，请允许本站存储'));
      r.onsuccess=()=>resolve(r.result);
    });
  }
  function transaction(write,fn){
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(['files','parts'],write?'readwrite':'readonly');
      let result;
      tx.oncomplete=()=>resolve(result?.result);
      tx.onabort=()=>reject(tx.error||Error('本机传输进度未保存'));
      try{result=fn(tx.objectStore('files'),tx.objectStore('parts'));}
      catch(e){tx.abort();reject(e);}
    });
  }
  const get=id=>transaction(false,f=>f.get(id));
  async function clear(id,item){
    if(item.stage){
      check(stageName(item.stage),broken);
      // Only the browser's private directory can be removed, never target.dir.
      const root=await navigator.storage.getDirectory();
      try{await root.removeEntry(item.stage,{recursive:true});}catch(e){if(e.name!=='NotFoundError')throw e;}
    }
    await transaction(true,(f,p)=>{
      p.delete(IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER]));
      f.delete(id);
    });
  }
  const lockName=id=>'clawpool-local-write-'+id;
  async function expire(){
    const cutoff=Date.now()-ttl;
    const old=await transaction(false,f=>f.index('updated').getAllKeys(IDBKeyRange.upperBound(cutoff),32));
    for(const id of old){
      if(id===transfer||!hex(id))continue;
      await navigator.locks.request(lockName(id),{ifAvailable:true},async lock=>{
        if(!lock)return;
        const item=await get(id);
        if(item&&item.updated<=cutoff)await clear(id,item);
      }).catch(()=>{});
    }
  }
  async function same(a,b){check(await a.isSameEntry(b));}
  async function unchanged(){
    await verify();
    if(!disk||row?.placeholder){
      const h=disk?row.placeholder:handle;
      if(disk)await same(h,await handle.getFileHandle(name));
      const f=await h.getFile();
      if(f.size!==0||row&&row.modified!==f.lastModified)conflict();
      return f.lastModified;
    }
    try{await handle.getFileHandle(name);conflict();}
    catch(e){if(e.name==='TypeMismatchError')conflict();if(e.name!=='NotFoundError')throw e;}
  }
  async function readPart(offset){
    const part=await transaction(false,(_,p)=>p.get([transfer,offset]));
    check(part,broken);
    let bytes=part.bytes;
    if(area){
      const file=await (await area.getFileHandle(String(offset))).getFile();
      check(file.size===Math.min(step,size-offset),broken);
      bytes=new Uint8Array(await file.arrayBuffer());
    }
    check(bytes?.length===Math.min(step,size-offset)&&sha256(bytes)===part.hash,broken);
    return bytes;
  }
  async function open(){
    check(!db&&!locked,busy);await verify();
    check(navigator.locks&&globalThis.indexedDB,'浏览器不支持安全暂存，请使用新版浏览器或单文件下载');
    await new Promise((resolve,reject)=>{
      locked=navigator.locks.request(lockName(transfer),{ifAvailable:true},lock=>{
        check(lock,busy);
        return new Promise(done=>{unlock=done;resolve();});
      });
      locked.catch(reject);
    });
    db=await database();
    await expire();
    let prior=await get(transfer);
    if(prior&&Date.now()-prior.updated>=ttl){await clear(transfer,prior);prior=null;}
    if(prior){
      check(prior.kind===target.kind&&prior.tag===tag&&prior.size===size);
      await same(handle,prior.handle);
      check(Number.isSafeInteger(prior.offset)&&prior.offset>=0&&prior.offset<=size&&
        (prior.offset===size||prior.offset%step===0),broken);
      row=prior;
    }
    const modified=await unchanged();
    await capacity(size-(row?.offset||0));
    if(row?.stage){
      check(stageName(row.stage)&&navigator.storage?.getDirectory,broken);
      const root=await navigator.storage.getDirectory();
      area=await root.getDirectoryHandle(row.stage);
    }else if(!row){
      if(navigator.storage?.getDirectory){
        try{
          const root=await navigator.storage.getDirectory();
          area=await root.getDirectoryHandle('.clawpool-transfer-'+crypto.randomUUID(),{create:true});
        }catch{/* Some browsers allow IndexedDB only. */}
      }
      row={kind:target.kind,tag,size,handle,modified,stage:area?.name,offset:0};
    }
    if(row.offset)await readPart(Math.floor((row.offset-1)/step)*step);
    try{
      live();
      row.updated=Date.now();
      await transaction(true,f=>f.put(row,transfer));
    }catch(e){
      if(!prior&&area)await clear(transfer,row).catch(()=>{});
      throw e;
    }
    return row.offset;
  }
  async function write(offset,bytes,hash){
    live();
    check(row&&offset===row.offset&&offset<size&&offset%step===0,'请从已确认的分块位置继续');
    check(bytes instanceof Uint8Array&&bytes.length===Math.min(step,size-offset)&&hex(hash)&&sha256(bytes)===hash,'文件分块校验失败');
    await unchanged();
    await capacity(size-offset);
    live();
    if(area){
      const h=await area.getFileHandle(String(offset),{create:true});
      const writer=await h.createWritable({mode:'exclusive'});
      try{await writer.write(bytes);await writer.close();}
      catch(e){try{await writer.abort();}catch{}throw e;}
    }
    live();
    const next={...row,offset:offset+bytes.length,updated:Date.now()};
    await transaction(true,(f,p)=>{
      p.put(area?{hash}:{hash,bytes:bytes.slice()},[transfer,offset]);
      f.put(next,transfer);
    });
    row=next;
    return row.offset;
  }
  async function commit(expected){
    live();check(row&&row.offset===size&&hex(expected),broken);
    const checksum='整份文件校验失败，请确认来源并重新传输';
    const sum=sha256.create();
    for(let i=0;i<size;i+=step){live();sum.update(await readPart(i));}
    check(sum.hex()===expected,checksum);
    await unchanged();live();
    if(disk&&!row.placeholder){
      const h=await handle.getFileHandle(name,{create:true});
      const f=await h.getFile();
      if(f.size)conflict();
      row={...row,placeholder:h,modified:f.lastModified,updated:Date.now()};
      await transaction(true,f=>f.put(row,transfer));
    }
    const h=disk?row.placeholder:handle;
    await unchanged();live();
    // Never truncate or remove an existing target. Browser streams publish on
    // close. Recheck the empty placeholder immediately before that operation.
    const writer=await h.createWritable({mode:'exclusive'});
    try{
      const written=sha256.create();
      for(let i=0;i<size;i+=step){
        live();
        const bytes=await readPart(i);
        written.update(bytes);
        await writer.write(bytes);
        report(i+bytes.length);
      }
      check(written.hex()===expected,checksum);
      await unchanged();live();
      await writer.close();
    }catch(e){try{await writer.abort();}catch{}throw e;}
    await verify();
    if(disk)await same(h,await handle.getFileHandle(name));
    const saved=await h.getFile();
    check(saved.size===size,'本机落盘长度不符，请先核对文件');
    const actual=sha256.create();
    for(let i=0;i<size;i+=step){
      live();actual.update(new Uint8Array(await saved.slice(i,i+step).arrayBuffer()));
    }
    check(actual.hex()===expected,'本机落盘校验失败，请先核对文件');
    await clear(transfer,row);row=null;
    return {sha256:expected};
  }
  async function finish(cancel){
    closed=true;
    try{
      await pending?.catch(()=>{});
      if(cancel&&row&&db)await clear(transfer,row);
    }finally{
      db?.close();db=row=area=null;unlock?.();
      await locked?.catch(()=>{});
    }
  }
  const run=fn=>async(...args)=>{
    live();check(!pending,busy);
    pending=fn(...args);
    try{return await pending;}
    catch(e){
      if(fn===open){
        db?.close();db=row=area=null;
        unlock?.();await locked?.catch(()=>{});locked=unlock=null;
      }
      if(e.name==='QuotaExceededError')throw Error(quota);
      if(e.name==='NotAllowedError'||e.name==='SecurityError')throw Error('浏览器拒绝访问，请重新选择目录并检查权限');
      if(e.name==='NotFoundError')throw Error('目标或暂存已变化，请核对目录及浏览器存储');
      if(e.name==='DataCloneError')throw Error('浏览器无法保存文件夹授权，请更换浏览器');
      if(e.name==='NoModificationAllowedError')throw Error('目标正在使用，请关闭其他写入程序');
      throw e;
    }finally{pending=null;}
  };
  return {open:run(open),write:run(write),commit:run(commit),cancel:()=>finish(true),close:()=>finish(false)};
}
