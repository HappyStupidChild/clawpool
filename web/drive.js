'use strict';
function renderDrive(onDevice=''){
  if(!canOpen('drive'))return;
  if(onDevice){
    if(!isAdmin()||page!=='nodes'||onDevice!==deviceId||!findNode(onDevice)||$('#editor').open)return;
  }else if(page!=='drive')return;
  const initialSpace=onDevice?'':location.hash.split('/')[1]||'';
  if(!onDevice&&$('#driveRoot')?.refreshDrive&&$('#driveRoot').dataset.from===initialSpace)return $('#driveRoot').refreshDrive();
  const host=$('#content'),owner=pool.user.id,auth=activeToken;
  function mount(){
    views.delete(host);
    host.innerHTML=`<section id="driveRoot" class="panel">
    <aside><h3>文件空间</h3><div id="drSpaces"></div>
      <div id="drStorage"></div>
      <div class="drActions"><button data-dr="bin">回收站</button>${isAdmin()?'<button data-dr="project">新建项目</button>':''}</div>
      ${isAdmin()?'<button type="button" id="drDevice" data-dr="devices" class="primary">文件互传</button>':''}
      <a href="#knowledge">企业知识库与问答 ↗</a><a href="#files">资料库 ↗</a></aside>
    <div class="drMain">
      <div id="drTools"></div>
      <form id="drSearch"><input type="search" placeholder="按名称搜索当前空间" maxlength="120" aria-label="搜索当前空间"><button>搜索</button><button type="button" data-dr="reload" aria-label="刷新">${icon('refresh')}</button></form>
      <div id="drPath"></div><div role="alert" id="drError"></div>
      <div id="drList">正在读取文件…</div><div id="drPages"></div>
    </div></section>`;
    return $('#driveRoot');
  }
  const root=onDevice?null:mount(),get=id=>root.querySelector('#dr'+id);
  const current=()=>owner===pool?.user.id&&auth===activeToken&&auth===sessionStorage.getItem(tokenKey)&&canOpen('drive')&&
    (onDevice?page==='nodes'&&deviceId===onDevice&&isAdmin()&&$('#editor').open&&!!findNode(onDevice):page==='drive'&&root.isConnected);
  const ready=()=>current()&&operationOnline();
  const btn=(op,text,id='',extra='')=>`<button type="button" data-dr="${op}" data-id="${esc(id)}" ${extra}>${text}</button>`;
  const date=t=>new Date(t).toLocaleString('zh-CN',{hour12:false});
  const ref=r=>({id:r.id,revision:r.revision});
  const fileType=name=>name.includes('.')?name.split('.').at(-1).toUpperCase().slice(0,6):'文件';
  const scopeName=s=>({private:'本人',project:'项目',department:'部门'})[s.type];
  const roleLabel={manage:'管理',edit:'读写',read:'只读'};
  if(root)root.dataset.from=initialSpace;
  let data,state={...(initialSpace?{space:initialSpace}:{}),parent:'',trash:false,page:1,q:''},sequence=0,busy=false,next=0,loading=false;
  function draw(){
    const {space:s,spaces,quota:q,items,path,trash,total}=data;
    const write=s.role!=='read'&&!trash;
    update(get('Spaces'),spaces.map(a=>btn('space',`<b>${esc(a.name)}</b><small>${scopeName(a)} · ${roleLabel[a.role]}${a.department&&a.department!==a.name?' · '+esc(a.department):''}</small>`,a.id,'aria-pressed="'+(a.id===s.id)+'"')).join(''));
    update(get('Storage'),`<small>我的资料用量</small><progress value="${Math.min(q.used,q.limit)}" max="${q.limit}"></progress><small>${formatSize(q.used)} / ${formatSize(q.limit)}<br>含资料库、旧版本和回收站</small>`);
    update(get('Tools'),`<div class="drHeading"><h2>${esc(s.name)}${trash?' · 回收站':''}</h2><div class="drActions">
      ${s.type==='project'&&isAdmin()?btn('project','共享设置',s.id):''}
      ${isAdmin()&&!trash&&items.some(f=>f.kind==='file')?btn('batchExport','仅发送文件'):''}
      ${write?btn('mkdir','新建文件夹')+btn('import','从资料库复制')+btn('upload','上传文件','','class="primary"'):''}</div></div>
      <small>${trash?'还原将放回原目录。永久删除会同时清除历史版本。':s.type==='private'?'仅当前账号可见。':s.type==='project'?'项目成员按授权访问。编辑者可以整理项目中的所有文件。':'本部门成员及运维人员可以读取。上传者与管理员可以修改。'}</small>`);
    root.querySelector('[data-dr=bin]').textContent=trash?'返回文件':'回收站';
    update(get('Path'),trash?'':btn('open','根目录')+path.map(a=>' / '+btn('open',esc(a.name),a.id)).join('')+(state.q?' · 搜索结果':''));
    const row=r=>{
      const folder=r.kind==='folder',actions=trash?(r.canEdit?btn('restore','还原',r.id)+btn('purge','永久删除',r.id):''):
        (folder?'':btn('send','发给智能体',r.id)+btn('download','下载',r.id))+btn('more',folder?'整理':'更多',r.id);
      const label=`<span class="drIcon ${folder?'drFolder':''}">${folder?icon('file'):esc(fileType(r.name))}</span>
        <span><b>${esc(r.name)}</b><small>${folder?'文件夹':formatSize(r.size)+' · '+r.versions+' 版'} · ${esc(r.owner)} · ${date(r.updated)}</small></span>`;
      return `<article>${trash?'<div class="drName">'+label+'</div>':btn(folder?'open':'preview',label,r.id,'class="drName"')}<div class="drActions">${actions}</div></article>`;
    };
    update(get('List'),items.map(row).join('')||`<p class="drEmpty">${state.q?'未找到匹配的项目':trash?'回收站为空':write?'文件夹为空，可以上传文件或从资料库复制。':'暂无共享文件'}</p>`);
    update(get('Pages'),`<small>共 ${total} 项</small>`+(state.page>1?btn('prev','上一页'):'')+(state.page*50<total?btn('next','下一页'):''));
  }
  async function read(op,body){
    if(!ready())throw Error('请先恢复连接');
    const v=await request('drive/'+op,body);
    if(!current())throw Error('账号或页面已切换');
    return v;
  }
  async function load(change={}){
    if(onDevice)return;
    const i=++sequence;
    loading=true;
    const query={...state,...change};
    try{
      const v=await read('list',query);
      if(i!==sequence)return;
      if(!v.items.length&&query.page>1)return load({...query,page:Math.max(1,Math.ceil(v.total/50))});
      data=v;state={...query,space:v.space.id};
      if('q' in change)get('Search').querySelector('input').value=query.q;
      get('Error').textContent='';draw();
    }catch(e){
      if(i!==sequence||!current())return;
      get('Error').textContent=e.message;
      if(e.status===404&&query.space){
        data=null;state={parent:'',q:'',trash:false,page:1};
        get('List').replaceChildren();get('Spaces').replaceChildren();
        await load();
      }
    }finally{if(i===sequence){loading=false;next=Date.now()+12000;}}
  }
  const jump=changes=>load({parent:'',q:'',trash:false,page:1,...changes});
  function editor(title,html,label,submit){
    const id=Array.from(crypto.getRandomValues(new Uint32Array(4)),v=>v.toString(16).padStart(8,'0')).join('');
    edit(title,'<div class="drEditor">'+html+'</div>',label,async f=>{
      if(!ready()||busy)throw Error('请等待其他操作完成并核对连接');
      busy=true;sequence++;loading=false;
      try{
        const submitted=await submit(f);
        if(!submitted)return false;
        const [op,body]=submitted;
        if(!ready())throw Error('连接已变化，请重新核对');
        const form=$('#fields .drEditor');
        let result;
        try{result=await request('drive/'+op,body,id);}
        catch(e){
          if(e.status!==409||!['trash','restore','purge'].includes(op))throw e;
          // A retry of this confirmation would still carry the stale revision.
          // Reload the list but require a new explicit choice before resubmission.
          if(current())await load();
          if(current()&&form?.isConnected&&$('#editor').open)
            info('操作未执行','<p>'+esc(e.message)+'</p><p>请关闭此窗口，核对最新列表后重新选择。</p>');
          return false;
        }
        if(!current())return;
        if(result.room){location.hash='chat/'+result.room;return '已提交，可在统一对话跟进';}
        if(op==='project')await jump({space:result.space});
        else await load();
        return '已完成';
      }finally{busy=false;}
    });
  }
  const nameField=name=>`<label>名称<input name="name" required maxlength="160" value="${esc(name)}"></label>`;
  const fileField=()=>`<label>选择文件<input type="file" name="file" required></label>
    <p>单个文件上限 ${formatSize(policy?.storageBytes??legacyLimit)}。我的资料剩余 ${formatSize(Math.max(0,data.quota.limit-data.quota.used))}，新版本也会占用配额。</p>
    ${policy&&policy.storageBytes>legacyLimit?'<details><summary>大文件分块传输</summary><p>超过 5 MiB 需符合传输策略，不支持在线预览或直接交接。断线后请选择相同文件和目标继续。支持 '+esc(policy.extensions.join('、'))+'。</p></details>':''}`;
  const bytes=file=>new Promise((resolve,reject)=>{
    if(!file?.size||file.size>5242880)return reject(Error('请选择不超过 5 MiB 的非空文件'));
    const r=new FileReader();r.onerror=()=>reject(Error('无法读取所选文件'));
    r.onload=()=>resolve(r.result.split(',')[1]);r.readAsDataURL(file);
  });

  // Keep browser file and directory handles only while this dialog is open.
  // The same controls serve one file, both panes, and the advanced relay.
  const legacyLimit=5*1024*1024;
  let policy=null;
  async function settings(){
    policy=null;
    if(window.DriveTransfer){
      try{policy=await DriveTransfer.policy();}
      catch(e){
        if(e.status!==404)throw Error('无法核对传输策略，请刷新后再试。'+e.message);
      }
    }
    if(!current())throw Error('账号或页面已切换');
    return policy;
  }
  const workerPath=(node,path)=>({kind:'worker',node:node.id,identity:node.identity,agent:node.agent,folder:node.folder,path});
  const fileSource=file=>({kind:'file',file});
  const deviceSource=s=>s.node?{...workerPath(s.node,s.path),version:s.version}:s.file?fileSource(s.file):
    {kind:'pool',version:s.version,expected:s.expected};
  const duration=n=>{
    const t=Math.max(1,Math.ceil(n));
    return t<60?t+' 秒':t<3600?Math.ceil(t/60)+' 分钟':Math.floor(t/3600)+' 小时 '+Math.floor(t%3600/60)+' 分钟';
  };
  const meter=`<div class="ftMeter" hidden>
    <div><progress aria-label="传输进度" max="100" value="0"></progress><span class="ftStats"></span><small class="ftSpace"></small></div>
    <button type="button" class="ftPause" hidden>暂停</button><button type="button" class="ftRetry" hidden>重试未完成项</button>
    <button type="button" class="ftDiscard" hidden>清除断点</button>
  </div>`;
  function streamQueue(box,live,lock){
    const panel=box.querySelector('.ftMeter'),find=s=>panel.querySelector(s);
    const bar=find('progress'),stats=find('.ftStats'),space=find('.ftSpace');
    const pause=find('.ftPause'),again=find('.ftRetry'),discard=find('.ftDiscard');
    let jobs=[],spec,signal,waiting,wake,stopped=false,pending=false,closed=false;
    const halt=reason=>{
      stopped=true;closed=reason==='close';
      signal?.abort(reason);wake?.();waiting=wake=null;
      pause.disabled=true;
    };
    const close=()=>halt('close');
    const valid=()=>!stopped&&live()&&ready();
    const check=async()=>{
      while(waiting&&live())await waiting;
      if(!valid())throw new DOMException(stopped?'已停止':'连接中断，请核对网络后重试','AbortError');
    };
    function measure(){
      if(!live())return;
      let total=0,sent=0,speed=0;
      for(const j of jobs){
        total+=j.file.size;
        sent+=j.complete?j.file.size:j.progress?.bytes||0;
        if(j.active)speed+=j.progress?.speed||0;
      }
      sent=Math.min(sent,total);
      const pct=total?Math.floor(sent*100/total):0;
      bar.value=pct;
      const eta=speed&&total>sent?' · 剩余约 '+duration((total-sent)/speed):'';
      const draining=(waiting||stopped)&&jobs.some(j=>j.active);
      const state=draining?(waiting?'暂停中':'停止中')+'，等待当前分块回执 · ':waiting?'已暂停 · ':stopped?'已停止 · ':'';
      stats.textContent=state+pct+'% · '+formatSize(sent)+' / '+formatSize(total)+
        (speed&&!waiting&&!stopped?' · '+formatSize(Math.round(speed))+'/s'+eta:'');
    }
    const reset=()=>{
      panel.hidden=again.hidden=discard.hidden=pause.hidden=true;
      pause.disabled=discard.disabled=again.disabled=false;pause.textContent='暂停';
      again.onclick=discard.onclick=null;
      space.textContent=stats.textContent='';bar.value=0;
      jobs=[];spec=null;
    };
    pause.onclick=()=>{
      if(!pending||stopped||!live())return;
      if(waiting){
        if(!ready()){space.textContent='请恢复网络连接，再点继续。';return;}
        signal=new AbortController();
        wake();waiting=wake=null;pause.textContent='暂停';
      }else{
        waiting=new Promise(resolve=>{wake=resolve;});
        signal.abort('pause');pause.textContent='继续';
      }
      measure();
    };
    async function clean(){
      let failed=0;
      for(const j of jobs){
        if(!j.options||j.complete)continue;
        if(!live()||!ready()){failed++;continue;}
        try{await DriveTransfer.cancel({...j.options,active:()=>live()&&ready()});j.options=null;}
        catch{failed++;}
      }
      return failed;
    }
    return {
      reset,check,
      start(rows,p){
        reset();
        jobs=rows;spec=p;pending=true;stopped=closed=false;signal=new AbortController();
        $('#editor').addEventListener('close',close,{once:true});
        if(!p||!jobs.length)return;
        panel.hidden=pause.hidden=false;
        space.textContent='核对目标可用空间…';
        measure();
      },
      async preflight(target){
        if(!spec||!jobs.length)return;
        await check();
        const {freeBytes}=await DriveTransfer.space(target,spec);
        await check();
        const size=jobs.reduce((n,r)=>n+r.file.size,0);
        space.textContent=Number.isFinite(freeBytes)?'目标可用 '+formatSize(freeBytes):
          target.kind==='disk'||target.kind==='save'?'请确认此电脑有足够可用空间':'无法预估可用空间，写入时将再次核对';
        // Partial uploads already occupy space. The receiving end checks the
        // actual remaining bytes after matching this exact source and target.
        if(Number.isFinite(freeBytes)&&size>freeBytes)
          space.textContent+='，整批 '+formatSize(size)+'，将逐个核对断点和剩余容量';
      },
      async copy(row,source,target,update){
        const {name,size}=row.file;
        for(;;){
          await check();
          const controller=signal;
          row.options={source,target,name,size,policy:spec};
          row.active=true;
          try{
            const result=await DriveTransfer.copy({...row.options,signal:controller.signal,active:valid,
              onProgress:p=>{
                if(!live()||stopped||controller.signal.aborted)return;
                row.progress=p;measure();update(p);
              }});
            row.complete=true;row.options=null;
            return result;
          }catch(e){
            if(stopped){
              // Active local sinks clean themselves on cancel. Paused ones
              // remain resumable until explicitly removed by clean().
              if(controller.signal.reason==='cancel'&&e.name==='AbortError'&&['save','disk'].includes(target.kind))row.options=null;
              throw new DOMException('已停止','AbortError');
            }
            if(controller.signal.reason!=='pause'||e.name!=='AbortError')throw e;
          }finally{row.active=false;measure();}
        }
      },
      cancel(){halt('cancel');measure();},
      async finish(retry){
        pending=false;wake?.();waiting=wake=null;
        $('#editor').removeEventListener('close',close);
        if(!spec||!jobs.length||closed||!live())return;
        pause.hidden=true;measure();
        if(stopped){
          space.textContent='正在清理未完成的传输…';
          const failed=await clean();
          space.textContent=failed?'部分断点清理未确认，请恢复连接后核对目标。':'已停止，已提交的文件和目录会保留。';
          return;
        }
        if(!retry)return;
        space.textContent='请先核对目标再重试。断线或浏览器意外关闭后，请在同一浏览器重新选择原文件和目标目录，系统会核对可用断点。';
        again.hidden=false;
        again.onclick=()=>{
          if(!live()||!ready()){space.textContent='请恢复网络后重试。';return;}
          again.hidden=discard.hidden=true;void retry();
        };
        if(jobs.some(j=>j.options)){
          discard.hidden=false;
          discard.onclick=async()=>{
            discard.disabled=again.disabled=true;lock?.(true);
            const failed=await clean();
            lock?.(false);
            discard.disabled=again.disabled=false;
            discard.hidden=!failed;
            space.textContent=failed?'部分断点清理未确认，请恢复连接后重试。':'已清除断点，重试时将从头传输。';
          };
        }
      }
    };
  }
  async function parallel(rows,count,work){
    let next=0;
    await Promise.all(Array.from({length:Math.min(rows.length,Math.max(1,count||1))},async()=>{
      while(next<rows.length)await work(rows[next++]);
    }));
  }
  const progressText=p=>(p.phase||'传输中')+' · '+(p.total?Math.floor(100*p.bytes/p.total):0)+'%';
  const resumeText=result=>result?.resumedBytes?' · 续传 '+formatSize(result.resumedBytes):'';
  function singleTransfer(title,file,source,target){
    info(title,`<div class="drSingle"><b>${esc(file.name)}</b> · ${formatSize(file.size)}
      ${meter}<div class="drActions"><span role="status"></span><button type="button" class="ftStop">取消传输</button></div></div>`);
    const panel=$('#fields .drSingle'),status=panel.querySelector('span[role=status]'),stop=panel.querySelector('.ftStop');
    const live=()=>current()&&panel.isConnected&&$('#editor').open;
    const flow=streamQueue(panel,live),row={file},p=policy;
    stop.onclick=()=>{flow.cancel();stop.disabled=true;};
    const run=async()=>{
      stop.hidden=stop.disabled=false;
      flow.start([row],p);
      let result;
      try{
        status.textContent='正在核对文件…';
        await flow.preflight(target);
        result=await flow.copy(row,source,target,x=>{status.textContent=progressText(x);});
      }catch(e){status.textContent=e.message;}
      finally{stop.hidden=true;await flow.finish(result?null:run);}
      if(!result||!live())return;
      if(target.kind==='pool')await load();
      if(live()){$('#editor').close();toast('已完成 · '+file.name+resumeText(result));}
    };
    void run();
  }
  async function saveLarge(file,source){
    if(!window.showSaveFilePicker){
      info('分块下载','<p>请使用 Chrome 或 Edge，通过 HTTPS 或本机回环地址打开调度端，选择文件保存位置。</p>');return;
    }
    const origin=$('#editor').open?$('#fields').firstElementChild:null;
    const here=()=>ready()&&(!origin||origin.isConnected&&$('#editor').open);
    try{
      // Native file pickers require a live user gesture, before network I/O.
      const handle=await window.showSaveFilePicker({suggestedName:file.name});
      if(!here())return;
      if(source.kind==='pool'&&!source.name){
        const metadata=await read('read',{version:source.version,metadata:true});
        source={...source,name:metadata.name};
      }
      if(!policy)await settings();
      if(!policy)throw Error('此服务暂不支持分块下载，请核对调度端版本。');
      if(here())singleTransfer('下载文件',file,source,{kind:'save',handle});
    }catch(e){if(e.name!=='AbortError')throw e;}
  }

  async function project(s){
    const {members}=await read('members',{});
    const grants=s?.grants||[];
    const rows=members.map(m=>{
      const role=grants.find(g=>g.id===m.id&&g.department===m.department)?.role;
      return `<label>${esc(m.name)} · ${esc(m.id)}${m.department?' · '+esc(m.department):''}
        <select name="grant-${esc(m.id)}"><option value="">不共享</option><option value="read" ${role==='read'?'selected':''}>只读</option>
        <option value="edit" ${role==='edit'?'selected':''}>编辑</option></select></label>`;
    });
    editor(s?'项目共享设置':'新建项目空间',nameField(s?.name||'')+'<p>管理员管理项目。编辑者可修改和删除项目内所有文件。成员转部门后需重新授权。</p>'+
      rows.join('')+(s?'<label><input name="remove" type="checkbox">删除空项目（需要先清空回收站）</label>':''),'保存',f=>['project',{
        ...(s?ref(s):{}),name:f.get('name'),remove:f.has('remove'),grants:members.flatMap(m=>{
          const role=f.get('grant-'+m.id);return role?[{id:m.id,department:m.department,role}]:[];
        })}]);
  }
  async function destination(r,copy){
    const spaces=data.spaces.filter(a=>a.role!=='read'&&(copy||a.id===r.space));
    const chosen=spaces.some(a=>a.id===r.space)?r.space:spaces[0].id;
    editor(copy?'复制文件':'移动或重命名',nameField(r.name)+`<label>目标空间<select name="space">${spaces.map(a=>`<option value="${esc(a.id)}" ${a.id===chosen?'selected':''}>${esc(a.name)} · ${scopeName(a)}</option>`).join('')}</select></label>
      <div id="drDest"></div><p>目标空间的成员将按该空间的权限访问文件。复制只包含当前版本。</p>`,copy?'确认复制':'确认移动',f=>{
        if(!f.has('folder'))throw Error('请先选择目标目录');
        return [copy?'copy':'move',{...ref(r),space:f.get('space'),parent:f.get('folder'),name:f.get('name')}];
      });
    const select=$('#fields [name=space]'),box=$('#drDest');
    let step=0;
    const browse=async (parent='',page=1)=>{
      const i=++step;
      box.textContent='正在读取目录…';
      try{
        const v=await read('list',{space:select.value,parent,page});
        if(i!==step||!box.isConnected)return;
        box.innerHTML=`<input type="hidden" name="folder" value="${esc(parent)}"><b>选中目录</b><div class="drActions">${btn('folder','根目录')}${v.path.map(d=>btn('folder',esc(d.name),d.id)).join(' / ')}</div>
          <div class="drActions">${v.items.filter(d=>d.kind==='folder'&&d.id!==r.id).map(d=>btn('folder','进入 '+esc(d.name),d.id)).join('')}
          ${page>1?btn('prev','上一页'):''}${v.total>page*50?btn('next','下一页'):''}</div>`;
        box.onclick=e=>{
          const b=e.target.closest('button');if(!b)return;
          if(b.dataset.dr==='folder')void browse(b.dataset.id);else void browse(parent,page+(b.dataset.dr==='next'?1:-1));
        };
      }catch(e){box.textContent=e.message;}
    };
    select.onchange=()=>browse();
    await browse(chosen===r.space?r.parent:'');
  }
  async function showFile(version,download=false,currentName){
    const v=await read('read',{version,metadata:true});
    const source={kind:'pool',version,name:v.name};
    if(currentName)v.name=currentName;
    if(v.size>legacyLimit||v.chunked){
      if(download)return saveLarge(v,source);
      info(v.name,`<div class="drPreview"><p>${formatSize(v.size)} · 大文件请下载后查看。向设备发送请选择「文件互传」。</p>${btn('download','下载此版本')}</div>`);
      $('#fields [data-dr=download]').onclick=()=>saveLarge(v,source).catch(e=>toast(e.message));
      return;
    }
    if(!v.data)v.data=(await read('read',{version})).data;
    const buf=Uint8Array.from(atob(v.data),c=>c.charCodeAt(0)),blob=new Blob([buf],{type:'application/octet-stream'});
    if(download){
      const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=v.name;
      a.click();setTimeout(()=>URL.revokeObjectURL(a.href),20000);return;
    }
    info(v.name,`<div class="drPreview"><div id="drBody"></div>${btn('download','下载此版本')}</div>`);
    const body=$('#drBody');
    $('#fields [data-dr=download]').onclick=()=>showFile(version,true,v.name).catch(e=>toast(e.message));
    try{
      if(/\.(txt|md|json|csv|log|yaml|yml)$/i.test(v.name)){
        const text=new TextDecoder('utf-8',{fatal:true}).decode(buf);
        body.textContent=text.slice(0,24000)+(text.length>24000?'\n…仅显示前 24000 字':'');
      }else if(/\.(png|jpe?g|webp|gif)$/i.test(v.name)){
        const bitmap=await createImageBitmap(blob,{resizeWidth:800});
        if(!body.isConnected){bitmap.close();return;}
        const canvas=document.createElement('canvas');
        canvas.width=bitmap.width;canvas.height=bitmap.height;canvas.getContext('2d').drawImage(bitmap,0,0);
        bitmap.close();body.append(canvas);
      }else body.textContent='此格式请下载后查看。';
    }catch{body.textContent='无法预览，请下载后查看。';}
  }
  async function versions(r){
    const v=await read('history',{id:r.id});
    info('文件版本 · '+r.name,'<div class="drVersions">'+v.versions.map((a,i)=>`<article>
      <b>第 ${v.versions.length-i} 版 ${a.id===v.item.head?'· 当前':''}</b> · ${esc(a.name)}<small>${esc(a.owner)} · ${formatSize(a.size)} · ${date(a.created)}</small>
      <div class="drActions">${btn('preview','查看',a.id)}${a.id!==v.item.head&&v.item.canEdit?btn('revert','恢复为新版',a.id)+btn('prune','永久删除',a.id):''}</div></article>`).join('')+'</div>');
    $('#fields .drVersions').onclick=e=>{
      const b=e.target.closest('button');if(!b)return;
      const {dr,id}=b.dataset;
      if(dr==='preview')return showFile(id).catch(e=>toast(e.message));
      const a=v.versions.find(x=>x.id===id);
      editor(b.textContent,'<p>'+esc(a.name)+' · '+date(a.created)+'</p><p>'+(dr==='prune'?'不可撤销。将阻止尚未下发的交接任务。':'保留所有版本，新增一个文件副本。')+'</p>',
        '确认',()=>[dr,{...ref(v.item),version:id,confirm:true}]);
    };
  }

  const maxBatch=20;
  // Filter common sensitive names before a browser file body is read. Both
  // ends of a transfer also enforce the independent Worker filename policy.
  const localSensitive=/(?:^|[ ._-])(?:api[-_]?keys?|credentials?|access[-_]?keys?|passwords?|secrets?|tokens?|auth(?:orization)?|cookies?|private[-_]?keys?|keychains?|openclaw|id_(?:ed25519|rsa)|cp_[a-z0-9_-]{43}|sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9_-]{16,})(?:[ ._-]|$)|密码|密钥|私钥|口令|令牌|凭据|^clawpool-(?:shared-|worker(?:$|[-_]))|\.share\.json$|^node_modules$/iu;
  const excluded=s=>s.startsWith('.')||localSensitive.test(s.normalize('NFKC'))||
    /^(?:identity|soul|memory|user|agents|tools|bootstrap|heartbeat)\.md$|\.(?:keychain-db|app|bundle|photoslibrary|photolibrary|mailbox|keychain)$/i.test(s);
  const dot=name=>typeof name==='string'&&name.startsWith('.');
  const deviceFolder=(name,hidden=false)=>!!name&&name.length<=140&&name===name.trim()&&
    (dot(name)?hidden===true&&DriveTransfer.hiddenName(name)&&!excluded(name.slice(1)):!excluded(name))&&
    !/[\\/:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name);
  const legacyType=name=>/\.(txt|md|csv|json|pdf|docx|xlsx|pptx|png|jpe?g|webp)$/i.test(name);
  const deviceFile=(r,chunks=!!policy,storage=false,hidden=false)=>deviceFolder(r.name,hidden)&&r.size>0&&
    (!policy||DriveTransfer.allowed(r.name,r.size,policy,storage,hidden)&&(!storage||r.size<=policy.maxBytes))&&
    (chunks||r.size<=legacyLimit&&legacyType(r.name));
  const conflict=e=>/^目标(?:目录有|已有)同名|^目标(?:目录|文件)已存在/.test(e.message);
  const nameKey=s=>s.normalize('NFC').toLowerCase();
  const batchInfo=files=>files.length+' 个文件 · '+formatSize(files.reduce((n,f)=>n+f.size,0));
  const sourceTitle=s=>[s.node?.caption||s.spaceName||'此电脑',...(s.path||[]),s.name].join(' / ');
  const fileGuide=(chunks=!!policy)=>chunks?
    '单文件不超过 '+formatSize(policy.maxBytes)+'。支持 '+policy.extensions.join('、')+'。':
    (policy?'此设备使用旧版传输，升级 Worker 后可分块。':'分块策略不可用，使用兼容模式。')+
    '仅支持 TXT、MD、CSV、JSON、PDF、DOCX、XLSX、PPTX、PNG、JPG、JPEG、WEBP，非空且不超过 '+formatSize(Math.min(policy?.maxBytes??legacyLimit,legacyLimit))+'。';
  const poolSource=(f,space)=>({id:f.id,revision:f.revision,space,parent:f.parent,name:f.name});
  const asSource=r=>({name:r.name,size:r.size,version:r.head,spaceName:data.space.name,expected:poolSource(r,r.space)});
  function chooseFiles(title,files,caption,initial=false,preferred){
    info(title,`<section class="drRemote"><p>${esc(caption)} 每批最多 ${maxBatch} 项，文件将放在同一目标目录。${esc(fileGuide())}</p>
      <div id="drPicks">${files.map((r,i)=>`<label class="drChoice">
        <input type="checkbox" value="${i}" ${deviceFile(r)?(initial&&files.length<=maxBatch?'checked':''):'disabled'}>
        <span>${esc([...(r.path||[]),r.name].join(' / '))}<small>${formatSize(r.size)}${deviceFile(r)?'':' · 不支持此名称、格式或大小'}</small></span></label>`).join('')||'没有可发送的文件。'}</div>
      <div class="drActions"><small role="status" id="drPicked"></small>${btn('chooseDevice','选择接收设备','','class="primary"')}</div></section>`);
    const panel=$('#drPicks'),go=$('#fields [data-dr=chooseDevice]');
    const chosen=()=>[...panel.querySelectorAll('input:checked')].map(c=>files[+c.value]);
    panel.onchange=()=>{
      const selected=chosen();
      go.disabled=!selected.length||selected.length>maxBatch;
      $('#drPicked').textContent=selected.length>maxBatch?'每批最多 '+maxBatch+' 项':batchInfo(selected);
    };
    go.onclick=()=>remote(chosen(),false,preferred);
    panel.onchange();
  }
  function fromComputer(picker,preferred){
    if(!picker.files.length)return;
    const files=[];
    // Do not read file bodies here. The browser selection is only a preview.
    for(const file of picker.files){
      const path=file.webkitRelativePath?.split('/').slice(0,-1)||[];
      if(path.some(excluded)||excluded(file.name))continue;
      files.push({file,name:file.name,size:file.size,path});
      if(files.length>1000)break;
    }
    if(files.length>1000){info('请缩小选择范围','<p>本次选择超过 1000 项，请分批选择较小的目录。</p>');return;}
    chooseFiles('从此电脑发送到设备',files,'已跳过隐藏项和常见敏感名称，请核对文件内容。仅发送勾选的文件，不保留目录层级。',!picker.webkitdirectory,preferred);
  }
  const directoryChoices=devices=>devices.flatMap(n=>{
    const label=(n.controllerHost?'调度端主机 · ':'')+n.id;
    const dirs=(n.folders||[]).map(s=>({...n,folder:s.id,label:s.label,mode:s.mode,volume:s.volume===true,
      systemRoot:s.systemRoot===true,home:s.home===true,key:n.id+'/folder/'+s.id,caption:label+(s.volume?' · ':' · 文件夹 · ')+s.label}));
    const spaces=(n.spaces||[]).map(s=>({...n,...s,key:n.id+'/'+s.agent,
      caption:label+'/'+s.agent+' · 工作区 · '+(n.agents.find(a=>a.id===s.agent)?.name||s.agent)}));
    return [...dirs.filter(s=>s.volume),{...n,key:n.id,caption:label+' · '+(n.name||'共享目录')},
      ...dirs.filter(s=>!s.volume),...spaces].filter(s=>s.volume||s.mode!=='off').map(o=>({...o,kind:'worker'}));
  });
  const hiddenFlag=(t,path,name,show=false)=>t.hidden===true&&(show||path.some(dot)||dot(name))?{hidden:true}:{};
  async function transfer(){
    const btn=(c,title,content=esc(title))=>`<button type="button" class="${c}" title="${title}" aria-label="${title}">${content}</button>`;
    const layout=left=>`<section class="ftSide ${left?'ftLeft':'ftRight'}" data-loading="true">
      <div class="ftTitle">${icon(left?'mini':'server')}<b>${left?'机器与文件空间':'远程执行机'}</b><span></span></div>
      <select class="ftSource" aria-label="${left?'选择机器、磁盘或平台空间':'设备、磁盘与目录'}"></select>
      <div class="ftBar">${btn('ftUp','返回上一级','↑')}<div class="ftPath"></div>${btn('ftReload','刷新目录',icon('refresh'))}${btn('ftNew','新建文件夹',icon('add'))}</div>
      <div class="ftTools">${left?`${window.showDirectoryPicker?btn('ftDisk','打开目录'):''}${btn('ftFiles','选文件')}${btn('ftTree','选文件夹')}<input type="file" multiple hidden><input class="ftTreeInput" type="file" webkitdirectory multiple hidden>`:''}
        <input class="ftQuery" type="search" placeholder="搜索子目录" aria-label="按名称查找" maxlength="140">${btn('ftScan','扫描')}
        ${btn('ftSend primary',left?'发送到右侧':'发送到左侧',left?'发送 →':'← 发送')}</div>
      <div class="ftTable"></div><div class="ftBottom"><span role="status"></span>
        <label class="ftHiddenLabel" hidden title="显示普通隐藏文件和文件夹，始终排除敏感配置与凭据"><input type="checkbox" class="ftHidden">显示隐藏文件</label>
        <div></div></div>
    </section>`;
    info(onDevice?'文件互传 · '+onDevice:'文件互传',`<div id="drTransfer"><div class="ftPanels">${layout(true)}${layout(false)}</div>
      <div class="ftTabs">${btn('ftPending','传输列表')}${btn('ftHistory','传输日志')}
        <span role="status" id="ftCount"></span>${btn('ftStop','停止')}${btn('ftClear','清除已完成')}</div>
      ${meter}<div id="ftQueue"></div>
      <div class="ftFoot"><div>${onDevice?'<a class="ftUpgrade" hidden href="#management/versions">升级 Worker 以识别磁盘 ↗</a>':''}<small>可选 20 项 · 展开后最多 500 项 · 同名跳过</small>
        <details class="ftGuide"><summary id="ftPolicy"></summary><div id="ftLimits"></div></details></div><button type="button" id="drMore">预览、另存与设备间复制</button></div>
    </div>`);
    const box=$('#drTransfer'),live=()=>current()&&isAdmin()&&box.isConnected&&$('#editor').open;
    const active=()=>live()&&ready();
    const one=s=>box.querySelector(s),text=(el,t)=>{el.textContent=t;el.title=t;};
    const panel=selector=>{
      const host=one(selector),find=s=>host.querySelector(s);
      return {host,find,select:find('.ftSource'),table:find('.ftTable'),note:find('.ftBottom span'),
        path:[],items:[],selected:new Set(),options:[],page:1,loaded:false,loading:true,hidden:false};
    };
    const left=panel('.ftLeft'),right=panel('.ftRight'),sides=[left,right];
    let running=false,stop=false,logs=false,queue=[],history=[],modified=false;
    const flow=streamQueue(box,live,value=>{running=value;if(live())status();});
    const peer=s=>s===left?right:left;
    const worker=s=>s.target?.kind==='worker';
    const canStream=()=>!!(policy&&right.target?.chunks&&(!worker(left)||left.target.chunks));
    const limit=()=>Math.min(canStream()?policy.maxBytes:legacyLimit,policy?.maxBytes??legacyLimit);
    const canHide=s=>s.hidden&&(!worker(peer(s))||peer(s).target.hidden===true);
    const allowed=(f,s)=>deviceFile(f,canStream(),false,s?canHide(s):false);
    const selectable=(f,s)=>!f.browseOnly&&(f.folder?!s.target.systemRoot&&deviceFolder(f.name,canHide(s)):allowed(f,s));
    let lastPolicy;
    const record=()=>{if(modified&&current())void load();};
    $('#editor').addEventListener('close',record,{once:true});
    const nameOf=x=>typeof x==='string'?x:x.name;
    const route=s=>[s.target?.caption||'目录',...s.path.map(nameOf)].join(' / ');
    const parent=s=>s.path.at(-1)?.id||'';
    const call=(s,op,more={})=>read('device',{op,node:s.target.id,identity:s.target.identity,agent:s.target.agent,
      folder:s.target.folder,path:s.path,...more,
      ...hiddenFlag(s.target,more.path||s.path,more.name,s.hidden&&(op==='list'||op==='scan'))});
    function clear(s){
      s.selected.clear();
      if(s.loaded&&!s.loading)draw(s);
    }
    function overlaps(s,other){
      if(!worker(s)||!worker(other)||s.target.key!==other.target.key)return false;
      const dest=other.path.map(nameKey);
      return [...s.selected].some(i=>{
        const f=s.items[i],source=(f.path||s.path).map(nameKey);
        return source.every((v,i)=>dest[i]===v)&&(dest.length===source.length||f.folder&&dest[source.length]===nameKey(f.name));
      });
    }
    const status=()=>{
      box.dataset.running=String(running);
      const hint=canStream()?'单文件 '+formatSize(limit())+' · 并发 '+policy.concurrency:
        (!policy?'兼容模式':right.target?'旧版 Worker · 升级可分块':'等待设备')+' · 上限 '+formatSize(limit());
      const policyKey=[hint,left.target?.hidden,right.target?.hidden].join('/');
      if(policyKey!==lastPolicy){
        text(one('#ftPolicy'),hint+' · 传输规则');lastPolicy=policyKey;
        const rate=n=>n?formatSize(n*1024)+'/s':'不限速';
        const details=canStream()?' 调度端单文件存储上限 '+formatSize(policy.storageBytes)+'，还受个人配额约束。上传 '+rate(policy.uploadKiB)+'，下载 '+rate(policy.downloadKiB)+'。关闭窗口会中止后续传输。断网或浏览器意外关闭后，请在同一浏览器重选原文件和同一目录，系统会核对可用断点。整夹中断请进入已建目录补传剩余文件。':'';
        one('#ftLimits').textContent=fileGuide(canStream())+details;
        if(!running)for(const s of sides)clear(s);
      }
      const halt=one('.ftStop');
      halt.textContent=halt.title=canStream()?'取消传输':'停止';
      halt.setAttribute('aria-label',halt.textContent);
      one('#drMore').disabled=running||!!onDevice&&(!right.loaded||right.loading);
      for(const s of sides){
        const other=s===left?right:left;
        const blocked=s.loading||running,write=s.loaded&&s.target?.mode==='write';
        s.host.dataset.loading=String(s.loading);
        s.select.disabled=blocked||!s.options.length;
        s.find('.ftUp').disabled=blocked||(!s.path.length&&!s.scan);
        s.find('.ftNew').disabled=blocked||!write||s.scan;
        s.find('.ftReload').disabled=blocked;
        for(const el of s.host.querySelectorAll('.ftDisk,.ftFiles,.ftTree,.ftTable input:not([data-invalid]),.ftTable button,.ftPath button,.ftBottom button'))el.disabled=blocked;
        for(const el of s.host.querySelectorAll('.ftDisk,.ftFiles,.ftTree'))el.hidden=worker(s);
        for(const el of s.host.querySelectorAll('.ftScan,.ftQuery')){
          el.hidden=s===left&&!worker(s);
          el.disabled=blocked||!s.loaded||!s.target?.scan;
        }
        s.find('.ftHiddenLabel').hidden=!(s.target?.hidden&&s.target.mode!=='off');
        s.find('.ftHidden').checked=s.hidden;
        s.find('.ftHidden').disabled=blocked;
        const same=overlaps(s,other);
        const send=s.find('.ftSend');
        send.disabled=blocked||same||!s.loaded||!s.selected.size||s.selected.size>20||other.loading||!other.loaded||other.target?.mode!=='write'||other.scan;
        send.title=same?'请选择其他目录，不能复制到原处或自身子目录':other.scan?'请退出对面的扫描结果，选择目标目录':other.target?.mode==='read'?'目标只允许读取':s.selected.size>20?'每次最多选择 20 项':'复制到 '+route(other);
        if(s.loaded&&!s.loading){
          const selected=[...s.selected].map(i=>s.items[i]);
          const count=selected.filter(f=>f.folder).length;
          const tip=count?'已选 '+count+' 个文件夹、'+(selected.length-count)+' 个文件 · '+(s.hidden?'含可传隐藏项':'不含隐藏项'):selected.length?'已选 '+batchInfo(selected):s.total+' 项';
          text(s.note,(s.hint?s.hint+' · ':'')+tip);
        }
      }
      one('.ftStop').hidden=!running;one('.ftStop').disabled=stop;one('.ftClear').disabled=running;
    };
    function draw(s){
      const {path,items,target}=s;
      const crumbs=[target.systemRoot?'启动磁盘 /':target.home?'当前用户目录':'根目录',...path.map(nameOf)];
      s.find('.ftPath').innerHTML=crumbs.map((x,i)=>`<button type="button" data-level="${i}" title="${esc(x)}">${esc(x)}</button>`).join('<span>/</span>');
      s.find('.ftPath').scrollLeft=s.find('.ftPath').scrollWidth;
      text(s.find('.ftTitle span'),target.mode==='write'?'可新增':target.kind==='files'?'仅发送':'只读');
      s.find('.ftBottom div').innerHTML=s.pages>1?`${s.page>1?btn('ftPrev','上一页','‹'):''}${s.page}/${s.pages}${s.page<s.pages?btn('ftNext','下一页','›'):''}`:'';
      s.table.innerHTML=`<div class="ftHead"><span>名称</span><span>大小</span><span>类型</span><span>修改时间</span></div>`+
        (items.map((f,i)=>{
          const filename=esc(f.name),hint=f.path?.length?esc(f.path.join(' / ')):'';
          const when=f.updated?new Date(f.updated).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'—';
          const valid=selectable(f,s);
          const reason=valid?'':dot(f.name)&&!canHide(s)?'目标 Worker 不支持隐藏项，请升级或改选其他位置':
            f.folder?'请打开文件夹后选择可传内容':'名称、格式或大小不支持。'+fileGuide(canStream());
          return `<div class="ftRow" data-index="${i}">
            ${f.folder?`<div class="ftDir"><input type="checkbox" aria-label="选择整个文件夹 ${filename}" ${valid?'':'disabled data-invalid title="'+esc(reason)+'"'}><button type="button" class="ftOpen" title="打开 ${filename}"><i></i><span>${filename}</span></button></div>`:
              `<label title="${valid?filename:esc(reason)}"><input type="checkbox" ${valid?'':'disabled data-invalid'}><span>${filename}</span></label>`}
            <span>${f.folder?'—':formatSize(f.size)}</span><span>${f.folder?'文件夹':esc(fileType(f.name))}</span><span>${when}</span>
            ${hint?`<small>${hint}</small>`:''}</div>`;
        }).join('')||'<p>此处没有可显示的文件</p>');
      s.table.scrollTop=0;
    }
    const usable=o=>o.online!==false&&o.mode!=='off';
    const preferred=options=>options.find(o=>o.home&&usable(o))||
      options.find(o=>o.volume&&o.mode==='write'&&usable(o))||
      options.find(o=>o.volume&&!o.systemRoot&&usable(o))||options.find(usable)||options.find(o=>o.online!==false);
    function choices(s,devices){
      const include=n=>s===left||!onDevice||n.id===onDevice;
      const options=directoryChoices(devices.filter(include));
      const ids=new Set(options.map(o=>o.id));
      for(const n of pool.nodes||[]){
        if(include(n)&&!n.mock&&!ids.has(n.id))
          options.push({id:n.id,key:'no-grant/'+n.id,kind:'worker',online:false,unavailable:true,
            caption:n.id+' · '+(!n.online?'离线':n.setupPending?'待完成接入':!n.machine?.managed?'未开受限管理':'未上报可用目录')});
      }
      s.options=s===right?options:[
        ...options.filter(o=>o.controllerHost),
        ...data.spaces.map(x=>({...x,kind:'pool',key:x.id,caption:'平台空间 / '+x.name,mode:x.role==='read'?'read':'write',hidden:true})),
        ...options.filter(o=>!o.controllerHost),
        {kind:'computer',key:'$computer',caption:'浏览器所在电脑 / 选择文件或目录'},
        ...s.options.filter(o=>o.kind==='disk'||o.kind==='files')
      ];
    }
    function choose(s,key){
      s.select.replaceChildren();
      const groups=new Map();
      for(const o of s.options){
        let parent=s.select;
        if(s===left){
          const label=o.kind==='pool'?'平台空间':o.kind!=='worker'?'浏览器所在电脑':
            (o.controllerHost?'调度端主机 · ':'执行机 · ')+o.id;
          if(!groups.has(label)){
            const group=document.createElement('optgroup');
            group.label=label;groups.set(label,group);s.select.append(group);
          }
          parent=groups.get(label);
        }
        const option=new Option(o.caption+(o.unavailable?'':o.online===false?' · 离线':o.mode==='off'?' · 仅识别':o.mode==='read'?' · 只读':''),o.key);
        option.disabled=o.online===false;parent.append(option);
      }
      s.target=s.options.find(o=>o.key===key&&o.online!==false);
      s.select.value=s.target?.key||'';
      if(onDevice&&s===right)one('.ftUpgrade').hidden=!s.target||s.options.some(o=>o.volume);
    }
    function resetVisibility(s){
      s.hidden=false;s.find('.ftQuery').value='';
    }
    async function refresh(s,path=[],page=1,scan=false,devices=false){
      if(!live())return;
      if(!running)flow.reset();
      s.path=path;s.scan=scan;s.page=page;s.loading=true;s.loaded=false;s.selected.clear();
      s.table.textContent='';s.find('.ftBottom div').replaceChildren();s.find('.ftPath').textContent='';
      text(s.note,'读取中…');status();
      try{
        if(devices){
          const result=await read('device',{op:'devices'});
          const prior=s.target;
          choices(s,result.devices);
          // A named, newly enabled volume may replace its inventory ID only
          // on the same machine. Losing a live grant never selects another.
          const matches=prior?.volume&&prior.mode==='off'&&!running?
            s.options.filter(o=>o.volume&&o.id===prior.id&&o.label===prior.label&&usable(o)):[];
          const activated=matches.length===1?matches[0]:null;
          choose(s,activated?.key||prior?.key||(!s.reselect&&s===right?preferred(s.options)?.key:''));
          if(activated){
            path=s.path=[];s.scan=scan=false;
            clear(peer(s));
          }else if(prior&&(!s.target||prior.kind!==s.target.kind||prior.mode!=='off'&&s.target.mode!=='off'&&
              (prior.identity!==s.target.identity||prior.id!==s.target.id||prior.controllerHost!==s.target.controllerHost))){
            s.target=null;s.select.value='';s.reselect=true;resetVisibility(s);clear(peer(s));
            throw Error('设备或授权已变化，请重新选择并核对目录。');
          }
          if(!s.target?.hidden||s.target.mode==='off')resetVisibility(s);
        }
        const t=s.target;
        if(!t){
          if(s.reselect)throw Error('请重新选择机器或空间。');
          const n=onDevice&&findNode(onDevice);
          const title=!n?'暂无可用的设备目录':!n.online?'设备离线':n.setupPending?'待完成接入':
            !n.machine?.managed?'未开启受限管理':'尚未收到磁盘清单';
          const tip=n&&!n.online?'请确认此设备上的 Worker 正在运行。设备上线后点击右上方的刷新按钮。':
            n?.setupPending?'请先完成设备接入配置。':n&&!n.machine?.managed?'请在执行机控制台开启受限管理，等待下一次心跳后刷新。':
            '请核对设备是否在线并已开启受限管理。旧版 Worker 需升级才能自动识别磁盘。';
          const action=n?.setupPending?'<a href="#nodes/'+encodeURIComponent(n.id)+'/enrollment">接入配置</a>':
            '<a href="#management/versions">版本与升级</a>';
          s.table.innerHTML='<div class="ftNotice"><b>'+title+'</b><p>'+tip+'</p>'+action+'</div>';
          text(s.find('.ftTitle span'),n&&!n.online?'离线':'待核对');text(s.note,n?n.id:'等待设备上报');
          return;
        }
        if(t.kind==='computer'){
          s.table.innerHTML='<div class="ftNotice"><b>浏览器所在电脑</b><p>点击上方按钮选择文件或文件夹。'+
            (s.find('.ftDisk')?'需要接收文件时，请使用「打开目录」。':'需要接收文件时，请使用支持「打开目录」的浏览器。')+'</p></div>';
          text(s.find('.ftTitle span'),'待选择');text(s.note,'使用浏览器选择文件');return;
        }
        if(t.mode==='off'){
          s.table.innerHTML='<div class="ftNotice"><b>已识别磁盘，暂时无法访问</b>'+
            '<p>在执行机控制台「文件与网络 → 设备文件共享 → 磁盘访问」选择「允许读取」或「允许读取和新增」，保存后点刷新。无需逐个选择文件夹。</p>'+
            '<small>已开启仍不可用时，请检查 macOS 权限和磁盘挂载状态。</small></div>';
          text(s.find('.ftTitle span'),'仅磁盘清单');text(s.note,t.label);return;
        }
        s.pages=1;s.hint='';
        if(t.kind==='pool'){
          const v=await read('list',{space:t.id,parent:parent(s),page});
          s.path=v.path;s.quota=v.quota;
          const {name,type,revision}=v.space;
          s.expected={type,name,revision,path:v.path};
          s.items=v.items.map(f=>({...f,folder:f.kind==='folder',version:f.head}));
          s.total=v.total;s.pages=Math.ceil(v.total/50);
        }else{
          const v=t.kind==='disk'?await t.disk.list(path,false,s.hidden):t.kind==='files'?{items:t.items}:
            scan?await call(s,'scan',{query:s.find('.ftQuery').value.trim()}):await call(s,'list');
          s.items=v.items;s.total=v.items.length;
          s.hint=v.truncated?'结果不完整，请进入子目录':scan?'扫描结果 · ↑ 退出':v.skipped?'已过滤 '+v.skipped+' 项':'';
        }
        if(!live())return;
        if(t.kind==='pool'||t.kind==='worker'){
          const before=s.items.length;
          s.items=s.items.filter(f=>(!dot(f.name)||deviceFolder(f.name,s.hidden))&&
            (!f.path||f.path.every(name=>!dot(name)||deviceFolder(name,s.hidden))));
          s.total-=before-s.items.length;
        }
        s.loaded=true;draw(s);
      }catch(e){text(s.find('.ftTitle span'),'未连接');text(s.note,e.message);s.table.textContent=e.message;}
      finally{s.loading=false;if(live())status();}
    }
    function progress(){
      one('.ftPending').setAttribute('aria-pressed',String(!logs));one('.ftHistory').setAttribute('aria-pressed',String(logs));
      one('#ftCount').textContent=queue.length?queue.filter(r=>r.finished).length+' / '+queue.length:'';
      const rows=logs?history:queue;
      one('#ftQueue').innerHTML=rows.map(r=>`<div class="ftJob" data-kind="${r.kind||''}"><b title="${esc(r.file.name)}">${esc(r.file.name)}</b><span title="${esc(r.route)}">${esc(r.route)}</span><span>${esc(r.message)}</span></div>`).join('')||
        '<p>'+(logs?'暂无传输记录':'勾选文件或文件夹，点击发送。点击文件夹名称可进入目录。')+'</p>';
      if(!logs){
        const elements=one('#ftQueue').children;
        queue.forEach((r,i)=>{r.elem=elements[i];});
      }
    }
    const key=()=>Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    // Enumerate before creating anything: the browser and Worker may see the
    // same disk, including a target nested inside the source. Read bytes only
    // for the current file, never while traversing a folder.
    async function send(from,to){
      if(!active()||running||from.find('.ftSend').disabled)return;
      running=true;stop=logs=false;queue=[];flow.reset();status();
      const chunks=canStream();
      const dest=to.target,src=from.target,selected=[...from.selected].map(i=>from.items[i]);
      const hasFolders=selected.some(f=>f.folder);
      const check=()=>{if(stop||!active())throw Error('已停止');};
      const label=route(from)+' → '+route(to);
      const log=r=>{
        r.finished=true;
        history.unshift({file:{name:r.file.name},message:r.message,route:r.route,kind:r.kind});
        history.length=Math.min(500,history.length);
      };
      const listPool=async(f,path)=>{
        const items=[];
        for(let page=1;;page++){
          check();
          const v=await read('list',{space:src.id,parent:f.id,parentRevision:f.revision,page});
          const {type,name,revision}=v.space;
          if(JSON.stringify({...from.expected,path})!==JSON.stringify({type,name,revision,path:v.path}))
            throw Error('源项目或目录已变化，请刷新后重新选择');
          if(v.total>500-queue.length)throw Error('展开后超过 500 项，请选择较小的子目录');
          items.push(...v.items.map(x=>({...x,folder:x.kind==='folder',version:x.head})));
          if(items.length===v.total)return {items};
          if(!v.items.length||items.length>v.total)throw Error('目录已变化，请重新选择');
        }
      };
      const levels=dest.kind==='pool'?32:16;
      let totalBytes=0,skipped=0,changed=false;
      const plan=async(files,path,above,seen=new Set())=>{
        for(const f of files){
          check();
          if(queue.length>=500)throw Error('展开后超过 500 项，请选择较小的子目录');
          const origin=f.path||path,rel=above?[...above.rel,above.file.name]:[];
          const row={file:f,origin,above,rel,route:rel.length?label+' / '+rel.join(' / '):label,message:'等待中'};
          queue.push(row);
          if(from.scan&&!above&&selected.some(x=>x.folder&&x!==f&&origin.length>x.path.length&&
            [...x.path,x.name].every((name,i)=>origin[i]===name))){
            row.skip='已跳过 · 已包含在所选目录中';continue;
          }
          if(!selectable(f,from)||!f.folder&&!deviceFile(f,chunks,dest.kind==='pool',canHide(from))){
            if(dot(f.name)&&!from.hidden){queue.pop();skipped++;continue;}
            row.skip='已跳过 · 名称、格式或大小不支持';continue;
          }
          const key=nameKey(f.name);
          if(seen.has(key)){row.skip='已跳过 · 同名';continue;}
          seen.add(key);
          if(!f.folder){totalBytes+=f.size;continue;}
          if(to.path.length+rel.length>=levels)throw Error('目标目录层级超过 '+levels+' 层，请改选上级目录');
          const next=[...origin,src.kind==='pool'?{id:f.id,name:f.name}:f.name];
          one('#ftCount').textContent='正在核对目录 · '+queue.length+' 项';
          const result=src.kind==='pool'?await listPool(f,next):src.kind==='disk'?await src.disk.list(next,true,from.hidden):
            await call(from,'list',{path:next});
          check();
          if(result.truncated)throw Error('目录读取不完整，请进入子目录分批发送');
          row.skipped=result.skipped||0;
          skipped+=row.skipped;
          await plan(result.items,next,row);
        }
      };

      const rootTarget=dest.kind==='pool'?{kind:'pool',space:dest.id,parent:parent(to),expected:to.expected}:
        dest.kind==='disk'?{kind:'disk'}:workerPath(dest,to.path);
      const run=async()=>{
        running=true;stop=false;logs=false;changed=false;
        const rows=queue.filter(r=>!r.finished||r.retry);
        for(const r of rows){
          r.finished=false;r.retry=false;r.kind='';r.message='等待中';
        }
        const jobs=rows.filter(r=>!r.skip&&!r.file.folder);
        flow.start(jobs,chunks?policy:null);
        progress();status();
        const updateRow=r=>{
          if(!live()||logs||!r.elem?.isConnected)return;
          r.elem.dataset.kind=r.kind||'';
          r.elem.lastElementChild.textContent=r.message;
        };
        let interrupted=false;
        async function write(r){
          const f=r.file,{name,version}=f;
          let writing=false,stream=false;
          const show=message=>{r.message=message;updateRow(r);};
          try{
            if(!live())return;
            if(r.skip){r.message=r.skip;return;}
            if(stop){r.message='已停止';return;}
            if(interrupted||!active()){
              r.message='未传输 · 请核对连接与目录';r.retry=chunks&&!f.folder;return;
            }
            if(r.above&&r.above.kind!=='done'){r.message='已跳过 · 上级目录未创建';return;}
            await flow.check();
            const path=r.above?r.above.created:to.path;
            const poolTarget=dest.kind==='pool'?{space:dest.id,parent:path.at(-1)?.id||'',expected:{...to.expected,path}}:null;
            if(f.folder){
              show('正在建目录');writing=true;
              let child=name;
              if(poolTarget){
                const created=await request('drive/mkdir',{...poolTarget,name},key());
                modified=true;child={id:created.id,name};
              }else if(dest.kind==='disk')await dest.disk.mkdir(path,name);
              else await call(to,'mkdir',{path,name});
              r.created=[...path,child];
              r.message='已创建目录'+(r.skipped?' · 已过滤 '+r.skipped+' 项':'');
            }else{
              show('读取中');
              const expected=src.kind==='pool'?poolSource(f,src.id):undefined;
              const file=src.kind==='disk'?await src.disk.read(r.origin,f):f.file;
              if(chunks){
                const source=file?fileSource(file):expected?{kind:'pool',version,expected}:{...workerPath(src,r.origin),version};
                const target=poolTarget?{kind:'pool',...poolTarget}:dest.kind==='disk'?await dest.disk.destination(path):workerPath(dest,path);
                stream=true;
                const result=await flow.copy(r,source,target,x=>show(progressText(x)));
                r.message='已完成 · '+formatSize(f.size)+resumeText(result);
              }else{
                const body=file?await bytes(file):expected?(await read('read',{version,expected})).data:
                  (await call(from,'read',{name,version,path:r.origin})).data;
                await flow.check();
                writing=true;show('正在写入');
                if(poolTarget)await request('drive/upload',{...poolTarget,name,data:body},key());
                else if(dest.kind==='disk')await dest.disk.put(path,name,body);
                else await call(to,'put',{path,name,data:body});
                r.message='已完成 · '+formatSize(f.size);
              }
              if(poolTarget)modified=true;
            }
            changed=true;r.kind='done';
          }catch(e){
            if(stop&&e.name==='AbortError'){r.message='已停止';return;}
            if((writing||stream)&&conflict(e)){
              r.message='已跳过 · 同名';return;
            }
            r.kind='error';
            if(writing&&(!e.status||e.status>=500)){interrupted=true;r.message='未确认，先核对目标 · '+e.message;}
            else{
              r.message='失败 · '+e.message;
              r.retry=chunks&&!f.folder&&![401,403,404,409].includes(e.status);
              if(!active()||[401,403,413,429,507].includes(e.status))interrupted=true;
            }
          }finally{
            log(r);updateRow(r);
            if(live())one('#ftCount').textContent=queue.filter(x=>x.finished).length+' / '+queue.length;
          }
        }
        let retry=false;
        try{
          await flow.preflight(rootTarget);
          // Create parents in order. Only independent file copies may overlap.
          for(const r of rows)if(r.file.folder||r.skip)await write(r);
          await parallel(jobs,chunks?policy.concurrency:1,write);
          retry=rows.some(r=>r.retry)&&!stop;
        }catch(e){
          for(const r of rows)if(!r.finished){
            if(r.skip){r.message=r.skip;log(r);continue;}
            r.kind=stop?'':'error';r.message=stop?'已停止':'未复制 · '+e.message;
            r.retry=!stop&&chunks;log(r);
          }
          retry=!stop&&chunks;
        }finally{
          if(live()){
            from.selected.clear();draw(from);
            if(changed)await refresh(to,to.path,to.page);
            if(!retry&&hasFolders&&src.kind==='disk'&&src.mode==='write')await refresh(from,from.path);
          }
          await flow.finish(retry?run:null);
          running=false;stop=false;
          if(live()){
            progress();
            const done=queue.filter(x=>x.kind==='done').length;
            const issues=queue.length-done;
            if(to.loaded&&!to.hidden&&queue.some(r=>r.kind==='done'&&dot(r.file.name)))
              to.hint='勾选「显示隐藏文件」查看已接收的隐藏项';
            status();
            one('#ftCount').textContent='已完成 '+done+' 项'+(issues?' · 未传 '+issues+' 项':'')+(skipped?' · 过滤 '+skipped+' 项':'');
          }
        }
      };
      try{
        one('#ftQueue').innerHTML='<p>正在核对所选内容…</p>';
        await plan(selected,from.path,null,new Set(to.items.map(f=>nameKey(f.name))));
        check();
        if(dest.kind==='pool'&&to.quota&&totalBytes>to.quota.limit-to.quota.used)
          throw Error('可用资料配额 '+formatSize(Math.max(0,to.quota.limit-to.quota.used))+'，需要 '+formatSize(totalBytes)+'。请清理历史版本或回收站，再刷新重试。');
      }catch(e){
        const r={file:{name:'核对目录'},route:label,kind:'error',message:stop?'已停止':'未复制 · '+e.message};
        queue=[r];log(r);running=false;stop=false;
        if(live()){progress();status();}
        return;
      }
      await run();
    }

    for(const s of sides){
      const click=(selector,fn)=>{s.find(selector).onclick=()=>{if(active()&&!s.loading&&!running)void fn();};};
      s.select.onchange=()=>{
        if(!active()||s.loading||running){s.select.value=s.target?.key||'';return;}
        s.target=s.options.find(t=>t.key===s.select.value&&t.online!==false);
        resetVisibility(s);s.reselect=false;clear(peer(s));
        void refresh(s);
      };
      click('.ftUp',()=>refresh(s,s.scan?s.path:s.path.slice(0,-1)));
      click('.ftReload',()=>refresh(s,s.path,s.page,false,true));
      s.find('.ftHidden').onchange=e=>{
        if(!active()||s.loading||running){e.target.checked=s.hidden;return;}
        s.hidden=e.target.checked;
        const first=s.path.findIndex(part=>dot(nameOf(part)));
        void refresh(s,!s.hidden&&first>=0?s.path.slice(0,first):s.path,1,s.scan);
      };
      click('.ftScan',()=>refresh(s,s.path,1,true));
      s.find('.ftQuery').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();s.find('.ftScan').click();}};
      click('.ftSend',()=>send(s,s===left?right:left));
      click('.ftNew',async()=>{
        const name=prompt('在 '+route(s)+' 新建文件夹')?.trim();if(!name)return;
        s.loading=true;status();
        try{
          const t=s.target;
          if(dot(name)&&!deviceFolder(name,s.hidden))throw Error('请先勾选显示隐藏文件，并使用普通业务目录名。');
          if(t.kind==='pool'){await request('drive/mkdir',{space:t.id,parent:parent(s),name},key());modified=true;}
          else if(t.kind==='disk')await t.disk.mkdir(s.path,name);
          else await call(s,'mkdir',{name});
          await refresh(s,s.path);
        }catch(e){s.loading=false;status();text(s.note,e.message);}
      });
      s.host.addEventListener('click',e=>{
        if(!active()||s.loading||running)return;
        const b=e.target.closest('button');
        if(!b)return;
        if(b.dataset.level!==undefined)void refresh(s,s.path.slice(0,+b.dataset.level));
        if(b.matches('.ftPrev,.ftNext'))void refresh(s,s.path,s.page+(b.matches('.ftPrev')?-1:1));
        if(b.matches('.ftOpen')){
          const f=s.items[+b.closest('[data-index]').dataset.index];
          void refresh(s,[...(f.path||s.path),s.target.kind==='pool'?{id:f.id,name:f.name}:f.name]);
        }
      });
      s.table.onchange=e=>{
        if(!e.target.matches('input[type=checkbox]'))return;
        const i=+e.target.closest('[data-index]').dataset.index;
        if(e.target.checked)s.selected.add(i);else s.selected.delete(i);status();
      };
    }
    const local=t=>{
      left.options=left.options.filter(x=>x.kind!=='disk'&&x.kind!=='files');left.options.push(t);
      resetVisibility(left);left.reselect=false;clear(right);
      choose(left,t.key);return refresh(left);
    };
    if(left.find('.ftDisk'))left.find('.ftDisk').onclick=async()=>{
      if(running||!active())return;
      left.loading=true;status();
      try{
        const disk=await chooseDriveFolder(s=>!excluded(s),active,(f,hidden)=>deviceFile(f,!!policy,false,hidden),name=>deviceFolder(name,true));
        if(active())local({kind:'disk',disk,hidden:true,mode:'write',caption:'浏览器所在电脑 / '+disk.label,key:'$local'});
        else{left.loading=false;status();}
      }catch(e){
        left.loading=false;status();
        if(e.name!=='AbortError')text(left.note,e.message);
      }
    };
    const treePicker=left.find('.ftTreeInput');
    left.find('.ftTree').onclick=()=>treePicker.click();
    treePicker.onchange=async()=>{
      if(!active()||running||left.loading||!treePicker.files.length)return;
      try{
        const disk=pickedFolder(treePicker.files,deviceFolder);
        await local({kind:'disk',disk,mode:'read',caption:'浏览器所在电脑 / 已选文件夹',key:'$tree'});
        if(active()&&left.target.disk===disk)left.table.querySelector('input:enabled')?.click();
      }catch(e){text(left.note,e.message);}
      finally{treePicker.value='';}
    };
    const picker=left.find('input[type=file]:not([webkitdirectory])');
    left.find('.ftFiles').onclick=()=>picker.click();
    picker.onchange=()=>{
      if(!active()||running||left.loading)return;
      const files=Array.from(picker.files);picker.value='';
      if(!files.length)return;
      if(files.length>20||!files.every(f=>allowed(f))){text(left.note,'每次最多选择 20 个文件。'+fileGuide(canStream()));return;}
      local({kind:'files',mode:'read',key:'$files',caption:'浏览器所在电脑 / 已选文件',
        items:files.map(f=>({name:f.name,size:f.size,updated:f.lastModified,file:f}))});
      for(const c of left.table.querySelectorAll('input:enabled'))c.click();
    };
    one('.ftHistory').onclick=()=>{logs=true;progress();};
    one('.ftPending').onclick=()=>{logs=false;progress();};
    one('.ftClear').onclick=()=>{if(!running){if(logs)history=[];else{queue=queue.filter(x=>!x.finished);flow.reset();}progress();}};
    one('.ftStop').onclick=()=>{stop=true;flow.cancel();status();};
    one('#drMore').onclick=()=>{
      if(!running&&active())void remote([],false,onDevice?{node:right.target,path:right.path,hidden:right.hidden}:undefined);
    };
    progress();
    status();
    let devices=[],error;
    try{({devices}=await read('device',{op:'devices'}));}catch(e){error=e.message;}
    if(!live())return;
    choices(right,devices);choices(left,devices);
    const candidate=preferred(right.options.filter(o=>!o.controllerHost));
    choose(right,(candidate&&usable(candidate)?candidate:preferred(right.options))?.key);
    const host=preferred(left.options.filter(o=>o.controllerHost&&o.id!==right.target?.id&&o.volume&&!o.systemRoot&&usable(o)));
    choose(left,host?.key||data.space.id);
    await Promise.all([refresh(left,host||data.trash?[]:data.path),refresh(right)]);
    if(error&&live())text(right.note,error);
  }

  async function remote(sources=[],toPool=false,preferred){
    const sending=sources.length>0;
    const title=toPool?'存到调度端':sending?'复制到设备':'设备与智能体工作区';
    info(title,`<div class="drRemote">
      <fieldset id="drScope">
        ${sending?`<details id="drPreview" open><summary>待发送 · ${batchInfo(sources)}</summary>
          <ul>${sources.map(src=>'<li>'+esc(sourceTitle(src))+'</li>').join('')}</ul>
          <small>保留原件。仅复制文件，不保留目录层级，同名项会跳过。传输过程中请保持此窗口打开。</small></details>`:
          '<p>在执行机控制台「文件与网络 → 设备文件共享」设置磁盘访问。设备只提供可访问的目录，预览或传输时才读取文件内容。</p>'}
        <label>${toPool?'调度端可写空间':sending?'目标设备与目录':'设备、磁盘与目录'}<select id="drNode" disabled><option value="">正在读取…</option></select></label>
        <div id="drFolder"></div>
      </fieldset>
      <div id="drProgress"><span role="status" id="drFeedback"></span><button type="button" id="drStop" hidden>停止后续传输</button></div>
      ${meter}<div id="drReport"></div><fieldset id="drEntries">
        <div id="drSelection"></div><div id="drRemoteRows"></div></fieldset></div>`);
    const box=$('#fields .drRemote'),select=$('#drNode'),folder=$('#drFolder'),feedback=$('#drFeedback'),rows=$('#drRemoteRows');
    const scope=$('#drScope'),entries=$('#drEntries'),selection=$('#drSelection'),report=$('#drReport'),stop=$('#drStop');
    const live=()=>current()&&isAdmin()&&box.isConnected&&$('#editor').open;
    let node,path=[],items=[],running=false,options=[],dest,stopping=false,scanning=false;
    let showHidden=preferred?.hidden===true||!!preferred?.path?.some(dot);
    const call=(target,route,op,other={})=>read('device',{node:target.id,agent:target.agent,folder:target.folder,
      identity:target.identity,path:route,op,...other,...hiddenFlag(target,route,other.name,showHidden&&(op==='list'||op==='scan'))});
    const contents=src=>src.file?bytes(src.file):src.node?
      call(src.node,src.path,'read',{name:src.name,version:src.version}).then(x=>x.data):read('read',{version:src.version,expected:src.expected}).then(x=>x.data);
    const perform=async fn=>{
      if(running||!live())return;
      box.setAttribute('aria-busy','true');
      entries.disabled=scope.disabled=running=true;
      feedback.textContent=toPool?'正在读取文件空间…':'正在等待执行机响应…';
      try{const message=await fn();if(live())feedback.textContent=message||'';}
      catch(e){if(live())feedback.textContent=e.message;}
      finally{entries.disabled=scope.disabled=running=false;box.removeAttribute('aria-busy');stop.hidden=true;}
    };
    const itemPath=item=>item.path||path;
    const remoteSource=item=>({node,name:item.name,size:item.size,version:item.version,path:itemPath(item)});
    const rootName=()=>toPool?'根目录':node.folder?node.label:node.agent?node.agent+' · 工作区共享目录':'共享根目录';
    const crumbs=()=>`<div class="drActions drCrumbs">${btn('dir',esc(rootName()),'0')}${path.map((part,i)=>btn('dir',esc(part),String(i+1))).join(' / ')}</div>`;
    const picked=()=>[...rows.querySelectorAll('input:checked')].map(c=>remoteSource(items[+c.value]));
    const pickSummary=()=>{
      const selected=picked();
      selection.querySelector('small').textContent=selected.length>maxBatch?'每批最多 '+maxBatch+' 项':batchInfo(selected);
      for(const b of selection.querySelectorAll('button'))b.disabled=!selected.length||selected.length>maxBatch;
    };
    function showEntries(){
      selection.innerHTML=sending||!items.some(f=>!f.folder)?'':`<small role="status"></small><div class="drActions">${btn('collect','存到调度端','','class="primary"')}${btn('relay','复制到设备')}</div>`;
      rows.innerHTML=items.map((r,i)=>`<article class="drEntry">
        <label class="drChoice">${sending||r.folder?'':`<input type="checkbox" value="${i}">`}
          <span><b>${esc(r.name)}</b><small>${r.folder?'文件夹':formatSize(r.size)+' · '+date(r.updated)}</small>
          ${scanning?'<small>'+esc([rootName(),...itemPath(r)].join(' / '))+'</small>':''}</span></label>
        <div class="drActions">${r.folder?btn('enter','进入',String(i)):sending?'':(scanning?btn('locate','定位',String(i)):'')+
          (/\.(txt|md|csv|json)$/i.test(r.name)&&r.size<=262144?btn('text',node.mode==='write'?'预览与编辑':'预览',String(i)):'')+
          btn('receive','下载',String(i))+btn('keep','存到个人文件',String(i))+btn('forward','复制到设备',String(i))}</div></article>`).join('')||'<p>没有可显示的项目。</p>';
      if(selection.firstChild)pickSummary();
    }
    rows.onchange=pickSummary;
    async function list(parts,query){
      rows.replaceChildren();folder.replaceChildren();selection.replaceChildren();items=[];dest=null;
      scanning=query!==undefined;
      const result=await call(node,parts,scanning?'scan':'list',scanning?{query}:{});
      if(!live())return;
      path=parts;items=result.items.filter(f=>(!dot(f.name)||deviceFolder(f.name,showHidden))&&
        (!f.path||f.path.every(name=>!dot(name)||deviceFolder(name,showHidden))));
      const capable=policy&&node.chunks&&sources.every(s=>!s.node||s.node.chunks);
      folder.innerHTML=crumbs()+(node.hidden?'<label class="drChoice"><input type="checkbox" id="drShowHidden" '+(showHidden?'checked':'')+'>显示隐藏文件</label>':'')+
        '<small>'+esc(capable?'单文件 '+formatSize(policy.maxBytes)+' · 并发 '+policy.concurrency:fileGuide(false))+'</small>'+(sending?'':node.scan?`<div class="drActions drScan"><input id="drQuery" maxlength="140" type="search" placeholder="按文件名筛选，可留空" aria-label="文件名筛选">${btn('scan','扫描含子目录')}${scanning?btn('reset','退出扫描'):''}</div>`:'<small>新版 Worker 可扫描子目录。</small>')+
        (scanning?`<p class="drScanResult">已检查 ${result.scanned} 项，匹配 ${items.length} 项。${result.truncated?'仅显示部分结果。请进入子目录缩小范围，并核对读取权限。':''}</p>`:'')+
        (node.mode==='write'&&!scanning?`<label>新目录名称<input id="drNewName" maxlength="140" list="drAgentFolders" placeholder="输入名称或选择智能体编号"></label>
        <datalist id="drAgentFolders">${node.agents.map(a=>`<option value="${esc(a.id)}">${esc(a.name||a.id)}</option>`).join('')}</datalist>
        <div class="drActions">${btn('newdir','新建文件夹')}${sending?btn('commit','确认复制到此目录','','class="primary"'):btn('put','从电脑上传')+('webkitdirectory' in document.createElement('input')?btn('pickFolder','从文件夹挑选文件'):'')}
          <input type="file" id="drLocalFile" multiple hidden><input type="file" id="drLocalFolder" webkitdirectory multiple hidden></div>`:'');
      if($('#drShowHidden'))$('#drShowHidden').onchange=e=>{
        showHidden=e.target.checked;
        const first=path.findIndex(dot);
        void perform(()=>list(!showHidden&&first>=0?path.slice(0,first):path,query));
      };
      if($('#drQuery')){
        $('#drQuery').value=query||'';
        $('#drQuery').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();folder.querySelector('[data-dr=scan]').click();}};
      }
      for(const file of folder.querySelectorAll('input[type=file]'))file.onchange=()=>{
        if(live()&&file.isConnected&&!running)fromComputer(file,{node,path,hidden:showHidden});
      };
      showEntries();
    }
    async function controller(parent='',number=1){
      rows.replaceChildren();folder.replaceChildren();dest=null;
      const result=await read('list',{space:node.id,parent,page:number});
      if(!live())return;
      const {type,name,revision}=result.space;
      path=result.path.map(a=>a.name);items=result.items;
      dest={space:node.id,parent,expected:{type,name,revision,path:result.path}};
      folder.innerHTML=crumbs()+`<p>${type==='private'?'仅本人可见。':'此空间的成员将按共享权限访问这些文件。'}文件占用本人资料配额。</p>
        <div class="drActions">${btn('commit','确认存到此目录','','class="primary"')}</div>
        <div class="drActions">${number>1?btn('dirPage','上一页',String(number-1)):''}${number*50<result.total?btn('dirPage','下一页',String(number+1)):''}</div>`;
      rows.innerHTML=items.filter(r=>r.kind==='folder').map(r=>`<article class="drEntry"><b>${esc(r.name)}</b>${btn('enterPool','进入',r.id)}</article>`).join('')||'<small>此页没有子文件夹。</small>';
    }

    const flow=streamQueue(box,live,value=>{running=value;});
    stop.onclick=()=>{
      stopping=true;stop.disabled=true;stop.textContent='正在停止，等待回执';flow.cancel();
    };
    async function transfer(){
      if(!sending||sources.length>maxBatch||!ready()||!live())throw Error('请核对文件数量与网络');
      const target=node,route=path,endpoint=dest;
      if(toPool?!endpoint:target.mode!=='write')throw Error('请重新选择可写位置');
      const chunks=!!(policy&&(toPool||target.chunks)&&sources.every(s=>!s.node||s.node.chunks));
      const receiver=toPool?{kind:'pool',...endpoint}:workerPath(target,route);
      entries.hidden=scope.hidden=true;
      feedback.textContent='正在传输…';
      report.innerHTML=`<b>${esc([target.caption,...route].join(' / '))}</b>
        <p>关闭窗口会停止后续传输，已发送的操作可能完成。连接中断时，请先核对目标目录。</p>
        ${sources.map(src=>'<article>'+esc(sourceTitle(src))+'<small>等待发送</small></article>').join('')}`;
      $('#editor').scrollTop=0;
      const counts=new Map(),states=report.querySelectorAll('small');
      for(const src of sources)counts.set(nameKey(src.name),(counts.get(nameKey(src.name))||0)+1);
      const rows=sources.map((file,i)=>{
        const key=nameKey(file.name),state=states[i];
        if(counts.get(key)>1||items.some(r=>nameKey(r.name)===key))
          state.textContent=counts.get(key)>1?'已跳过，所选文件中有重名，请分别发送':'已跳过，目标目录有同名项';
        else if(!deviceFile(file,chunks,toPool,toPool||target.hidden===true))
          state.textContent='已跳过，名称、格式或大小不受支持。'+fileGuide(chunks);
        else return {file,state};
        return {file,state,status:'skipped'};
      });
      const run=async()=>{
        stopping=stop.disabled=stop.hidden=false;
        stop.textContent=chunks?'取消传输':'停止后续传输';
        report.querySelector('button')?.remove();
        const jobs=rows.filter(r=>!r.status||r.retry);
        flow.start(jobs,chunks?policy:null);
        for(const r of jobs){r.status='';r.retry=false;r.state.textContent='等待发送';}
        let interrupted=false;
        async function write(r){
          if(!live())return;
          const {file:src,state}=r,name=src.name;
          const fail=e=>{
            r.status='failed';r.retry=chunks&&![401,403,404,409].includes(e.status);
            state.textContent='未完成 · '+e.message;
          };
          if(stopping){state.textContent='未发送';r.status='skipped';return;}
          if(interrupted||!ready())return fail(Error('请核对连接和目录授权'));
          let writing=false;
          try{
            state.textContent='读取中';
            let result;
            if(chunks){
              result=await flow.copy(r,deviceSource(src),receiver,p=>{
                state.textContent=(p.bytes?'':'读取中 · ')+progressText(p);
              });
            }else{
              const data=await contents(src);
              await flow.check();
              state.textContent='等待写入回执';writing=true;
              if(toPool)await request('drive/upload',{...endpoint,name,data},Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'));
              else await call(target,route,'put',{name,data});
            }
            state.textContent='已确认写入'+resumeText(result);state.className='drWritten';r.status='sent';
          }catch(e){
            if(!live())return;
            if(stopping&&e.name==='AbortError'){state.textContent='已停止';r.status='skipped';return;}
            if(conflict(e)){state.textContent='已跳过，目标目录有同名项';r.status='skipped';return;}
            if(writing&&(!e.status||e.status>=500)){
              r.status='uncertain';interrupted=true;state.textContent='写入未确认，请检查目标目录。';
            }else{
              fail(e);
              if(!ready()||[401,403,413,429,507].includes(e.status)||toPool&&e.status===409)interrupted=true;
            }
          }
        }
        try{
          await flow.preflight(receiver);
          await parallel(jobs,chunks?policy.concurrency:1,write);
        }catch(e){
          for(const r of jobs)if(!r.status){
            r.status=stopping?'skipped':'failed';r.retry=chunks&&!stopping;
            r.state.textContent=stopping?'已停止':'未完成 · '+e.message;
          }
        }
        await flow.finish(jobs.some(r=>r.retry)?()=>perform(run):null);
        if(!live())return;
        stop.hidden=true;
        const count=k=>rows.filter(r=>r.status===k).length;
        const sent=count('sent'),skipped=count('skipped'),failed=count('failed'),uncertain=count('uncertain');
        if(toPool){
          if(sent||uncertain)await load();
          if(live())report.insertAdjacentHTML('beforeend',btn('openPool','打开目标目录'));
        }else report.insertAdjacentHTML('beforeend',btn('openDevice','查看目标目录'));
        return (toPool?'调度端已确认':'目标设备已确认')+'写入 '+sent+' 项，跳过 '+skipped+' 项，失败 '+failed+' 项，待核对 '+uncertain+' 项。';
      };
      return run();
    }

    select.onchange=()=>{
      if(running||!live())return;
      showHidden=false;node=options.find(a=>a.key===select.value);
      if(node)return void perform(()=>toPool?controller():list([]));
      folder.replaceChildren();rows.replaceChildren();selection.replaceChildren();feedback.textContent='';
    };
    box.onclick=e=>{
      const b=e.target.closest('button[data-dr]');
      if(!b||!node||running||!live())return;
      const {dr,id}=b.dataset,item=items[+id];
      if(dr==='put'||dr==='pickFolder')return $(dr==='put'?'#drLocalFile':'#drLocalFolder').click();
      if(dr==='forward')return void remote([remoteSource(item)]);
      if(dr==='collect'||dr==='relay')return void remote(picked(),dr==='collect');
      if(dr==='openPool'){
        $('#editor').close();
        if(onDevice){location.hash='drive/'+encodeURIComponent(dest.space);return;}
        return void jump({space:dest.space,parent:dest.parent});
      }
      if(dr==='openDevice')return void remote([],false,{node,path,hidden:showHidden});
      void perform(async()=>{
        if(dr==='commit')return transfer();
        if(toPool){
          if(dr==='dir')return controller(+id?dest.expected.path[+id-1].id:'');
          if(dr==='dirPage')return controller(dest.parent,+id);
          if(dr==='enterPool')return controller(id);
          return;
        }
        if(dr==='dir')return list(path.slice(0,+id));
        if(dr==='enter')return list([...itemPath(item),item.name]);
        if(dr==='locate')return list(itemPath(item));
        if(dr==='scan')return list(path,$('#drQuery').value.trim());
        if(dr==='reset')return list(path);
        if(dr==='newdir'){
          const name=$('#drNewName').value;
          if(dot(name)&&!deviceFolder(name,showHidden))throw Error('请先勾选显示隐藏文件，并使用普通业务目录名。');
          await call(node,path,'mkdir',{name});
          if(live())await list(path);
          return '已在设备上创建目录。';
        }
        const src=remoteSource(item);
        if(!deviceFile(item,!!(node.chunks&&policy),dr==='keep',showHidden))throw Error('名称、类型或大小不受支持。'+fileGuide(!!(node.chunks&&policy)));
        if(node.chunks&&policy){
          if(dr==='receive'&&(item.size>legacyLimit||!legacyType(item.name)||window.showSaveFilePicker))
            return saveLarge(item,deviceSource(src));
          if(dr==='keep'){
            const space=await read('list',{});
            if(!live()||!ready())return;
            return singleTransfer('存到个人文件',item,deviceSource(src),{kind:'pool',space:space.space.id,parent:''});
          }
        }
        const data=await contents(src);
        if(!live())return;
        if(dr==='text'){
          const content=new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(data),c=>c.charCodeAt(0)));
          if(content.includes('\0'))throw Error('无法作为文本打开，请下载核对。');
          const writable=node.mode==='write',label=node.caption+' · '+item.name;
          const body=`<div class="drRemote"><label>文本内容<textarea id="drRemoteText" rows="12" name="text" ${writable?'':'readonly'}></textarea></label>
            ${writable?`<label>另存文件名<input name="copyName" required maxlength="140" value="${esc(item.name.replace(/(\.[^.]+)$/,'-修订$1'))}"></label>
            <small>在相同目录创建新文件。不会替换原件，保存前请核对文件名和内容。</small>`:''}</div>`;
          if(writable)edit(label,body,'另存到当前目录',async f=>{
            const name=f.get('copyName').trim(),text=f.get('text');
            if(!name||!text||name===item.name||!/\.(txt|md|csv|json)$/i.test(name))throw Error('请输入新的文本文件名和正文。');
            if(!ready())throw Error('请检查登录和网络');
            const file=new File([text],name,{type:'text/plain'});
            if(!deviceFile(file,!!(node.chunks&&policy),false,showHidden))throw Error('文件名、格式或大小不符合当前传输策略');
            if(node.chunks&&policy){
              singleTransfer('另存到当前目录',file,fileSource(file),workerPath(node,src.path));
              return false;
            }
            const data=await bytes(file);
            if(!ready()||!$('#editor').open||!$('#drRemoteText'))return false;
            await call(node,src.path,'put',{name,data});return '已另存 '+name;
          });
          else info(label,body);
          $('#drRemoteText').value=content;
          return;
        }
        if(dr==='receive'){
          const a=document.createElement('a');
          a.href=URL.createObjectURL(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:'application/octet-stream'}));
          a.download=item.name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),20000);
          return '已开始下载。';
        }
        if(dr==='keep'){
          const space=await read('list',{});
          if(!live()||!ready())return;
          const key=Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
          await request('drive/upload',{space:space.space.id,name:item.name,data},key);
          if(live())await load();return '已存到个人文件根目录，可从那里发给智能体。';
        }
      });
    };
    await perform(async()=>{
      if(toPool){
        const {spaces}=await read('list',{});
        options=spaces.filter(s=>s.role!=='read').map(s=>({...s,key:s.id,online:true,caption:s.name+' · '+scopeName(s)}));
      }else{
        const {devices}=await read('device',{op:'devices'});
        // In the device panel only an explicit relay can name another Mac.
        const sourceId=preferred?.node?.id||onDevice;
        options=directoryChoices(devices).filter(n=>n.mode!=='off'&&
          (sending?n.mode==='write':!onDevice||n.id===sourceId));
      }
      if(!live())return;
      select.innerHTML=`<option value="">${options.length?(toPool?'请选择空间':'请选择设备'):'暂无可用位置'}</option>`+
        options.map(n=>`<option value="${esc(n.key)}" ${n.online?'':'disabled'}>${esc(n.caption)}${toPool?'':n.mode==='read'?' · 只读':' · 可新增'}${!n.online?' · 离线':''}</option>`).join('');
      select.disabled=false;
      if(!options.length&&!toPool)return '暂无可用位置。请在执行机控制台「文件与网络 → 设备文件共享」设置'+(sending?'允许读取和新增':'磁盘访问')+'，等待下一次心跳。';
      if(toPool){
        node=options.find(n=>n.type==='private');select.value=node.key;
        return controller();
      }
      if(preferred){
        node=options.find(n=>n.online&&n.key===preferred.node.key&&n.identity===preferred.node.identity);
        if(!node)return '设备状态或授权已变化，请重新核对。';
        select.value=node.key;return list(preferred.path);
      }
    });
  }

  async function act(op,id,r){
    if(op==='download'&&r?.size>legacyLimit)return saveLarge(r,{kind:'pool',version:r.head});
    if(['devices','batchExport','export','upload','replace','preview','history','send'].includes(op))await settings();
    if(op==='devices')return transfer();
    if(op==='batchExport')return chooseFiles('发送调度端文件',data.items.filter(f=>f.kind==='file').map(asSource),'这里仅选择文件，整夹发送请打开「文件互传」。');
    if(op==='export')return deviceFile(r)?remote([asSource(r)]):info('无法发送','<p>'+esc(fileGuide())+'请检查文件名长度和格式。</p>');
    if(op==='reload')return load();
    if(op==='space')return jump({space:id});
    if(op==='open')return jump({parent:id});
    if(op==='bin')return jump({trash:!state.trash});
    if(op==='prev'||op==='next')return load({page:state.page+(op==='next'?1:-1)});
    if(op==='project')return project(id?data.space:null);
    const place={space:state.space,parent:state.parent};
    if(op==='mkdir')return editor('新建文件夹',nameField(''),'创建',f=>[op,{...place,name:f.get('name')}]);
    if(op==='upload'||op==='replace')return editor(op==='upload'?'上传文件':'添加新版本',fileField(),'上传',async f=>{
      const file=f.get('file');
      const name=r?r.name:file.name;
      if(file.size>(policy?.storageBytes??legacyLimit))throw Error('超出单文件存储上限 '+formatSize(policy?.storageBytes??legacyLimit));
      if(file.size>data.quota.limit-data.quota.used)throw Error('可用资料配额不足，请清理历史版本或回收站。');
      if(policy&&file.size>legacyLimit){
        if(!DriveTransfer.allowed(name,file.size,policy,true)||!DriveTransfer.allowed(file.name,file.size,policy,true))
          throw Error('大文件名称、格式或大小不符合传输策略，请核对所选文件和目标文件名。');
        const {type,revision}=data.space;
        const target={kind:'pool',...(r?{space:r.space,parent:r.parent,replace:ref(r)}:
          {...place,expected:{type,name:data.space.name,revision,path:data.path}})};
        return singleTransfer(op==='upload'?'分块上传':'上传新版',{name,size:file.size},fileSource(file),target);
      }
      return [op,{...(r?ref(r):{...place,name:file.name}),data:await bytes(file)}];
    });
    if(op==='import'){
      const catalog=await request('files/search',{kind:'',mine:false,q:'',offset:0});
      if(!current())return;
      editor('复制资料库文件',`<label>选择资料<select name="doc" required><option value="">请选择</option>${catalog.items.map(a=>`<option value="${esc(a.id)}">${esc(a.name)} · ${esc(a.owner)}</option>`).join('')}</select></label>
        <p>最近 ${catalog.items.length} 项，复制后使用目标空间的权限，源资料删除不影响此副本。</p>`,'确认复制',f=>[op,{...place,document:f.get('doc')}]);
      return;
    }
    if(!r)return;
    if(op==='preview'||op==='download')return showFile(r.head,op==='download',r.name);
    if(op==='move'||op==='copy')return destination(r,op==='copy');
    if(op==='history')return versions(r);
    if(op==='send'){
      const limit=Math.min(legacyLimit,policy?.attachmentBytes??legacyLimit);
      if(r.size>limit)return info('文件超过交接上限','<p>当前文件 '+formatSize(r.size)+'，直接交接最多 '+formatSize(limit)+'。请拆分、精简文件或使用文件互传。</p>');
      const {targets}=await read('targets',{});
      return editor('发给智能体 · '+r.name,`<label>接收者<select name="target" required><option value="">请选择接收者</option>
        ${targets.map(a=>`<option value="${esc(a.key)}">${esc(a.label)} · ${a.ready?'可接单':'需等待'}</option>`).join('')}</select></label>
        <label>处理要求<textarea name="text" rows="4" maxlength="6000" required></textarea></label><p>向所选智能体发送当前版本并新建会话。已接单的副本无法撤回。</p>`,'提交并查看对话',f=>{
          const a=targets.find(t=>t.key===f.get('target'));
          return [op,{...ref(r),target:a.key,device:a.device??null,text:f.get('text')}];
        });
    }
    if(op==='more'){
      const file=r.kind==='file';
      info(r.name,'<div class="drActions">'+(file?btn('history','版本记录')+btn('copy','复制到')+(isAdmin()?btn('export','复制到设备'):''):'')+
        (r.canEdit?(file?btn('replace','上传新版'):'')+btn('move','移动或重命名')+btn('trash','移到回收站'):'')+'</div>');
      $('#fields .drActions').onclick=e=>{
        const b=e.target.closest('button');if(!b)return;
        act(b.dataset.dr,r.id,r).catch(e=>toast(e.message));
      };
      return;
    }
    const action={trash:'移到回收站',restore:'还原',purge:'永久删除'}[op];
    if(action)return editor(action+' · '+r.name,'<p>'+(op==='purge'?'将永久删除该项目和所有版本，无法撤销。':op==='trash'?'包含所有子目录和版本，停止尚未下发的交接任务。回收站仍占配额。':'还原到原目录。不会恢复已取消的交接任务。')+'</p>',action,()=>[op,{...ref(r),confirm:true}]);
  }
  // The device page owns the background and its refresh cycle. Mount only the
  // dialog and never fall back to a different device if its report disappears.
  if(onDevice){
    info('文件互传 · '+onDevice,'<p id="drOpening" role="status">正在读取文件空间和传输策略…</p>');
    const pending=$('#drOpening');
    return Promise.all([read('list',{}),settings()]).then(([listing])=>{
      if(!current()||!pending.isConnected)return;
      data=listing;
      return transfer();
    }).catch(e=>{if(current()&&pending.isConnected)pending.textContent=e.message;});
  }
  root.onclick=e=>{
    const b=e.target.closest('button[data-dr]');
    if(!b||busy||!data)return;
    const {dr,id}=b.dataset;
    act(dr,id,data.items.find(r=>r.id===id)).catch(e=>{if(current())get('Error').textContent=e.message;});
  };
  get('Search').onsubmit=e=>{e.preventDefault();if(!busy)void load({q:e.target.elements[0].value.trim(),page:1});};
  root.refreshDrive=()=>{if(ready()&&!busy&&!loading&&!$('#editor').open&&!document.hidden&&Date.now()>=next)void load();};
  void load();
}


// Handles live only in this transfer dialog. Never persist the user's selection.
async function chooseDriveFolder(validName,live,canTransfer,allowHidden){
  const check=(ok,message='文件或目录已变化，请重新选择并刷新')=>{if(!ok)throw Error(message);};
  const active=()=>check(live(),'账号或页面已切换，传输已停止');
  active();
  check(typeof window.showDirectoryPicker==='function','此浏览器或连接不支持文件夹访问，请使用文件选择或下载');
  const root=await window.showDirectoryPicker({mode:'readwrite'});
  active();
  const label=root.name,maxSize=5*1024*1024;
  const allowed=name=>typeof name==='string'&&name.length>0&&name.length<=140&&validName(name)&&
    !/^(?:\.|\s|clawpool-(?:shared-|worker\b)|node_modules$)|[\\/:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|\s$|\.share\.json$|(?:^|[ ._-])(?:credentials?|passwords?|tokens?|api[-_]?keys?|secrets?|auth|cookies?|private[-_]?keys?|keychains?|openclaw)(?:[ ._-]|$)|密码|密钥|私钥|令牌|凭据|^(?:identity|soul|memory|user|agents|tools|bootstrap|heartbeat)\.md$|\.(?:app|bundle|photoslibrary|photolibrary|keychain)$/iu.test(name.normalize('NFKC'));
  const permitted=(name,hidden)=>allowed(name)||!!(hidden&&name.startsWith('.')&&allowHidden?.(name));
  const supported=(name,hidden)=>permitted(name,hidden)&&(canTransfer?canTransfer({name,size:1},hidden):/\.(txt|md|csv|json|pdf|docx|xlsx|pptx|png|jpe?g|webp)$/i.test(name));
  check(allowed(label)&&!/^(?:system|library|applications|users|volumes|bin|etc|home|root|usr|private|windows|program files)$/i.test(label),
    '请选择普通业务文件夹，避开系统目录、隐藏目录和私密文件');
  const same=async(a,b)=>check(a===b||await a.isSameEntry(b));
  const child=async(h,parts)=>{
    if(root.resolve){
      const relative=await root.resolve(h);
      check(relative&&relative.length===parts.length&&relative.every((s,i)=>s===parts[i]));
    }
    active();
  };
  let dirs=new Map(),files=new Map(),writing=false;
  const route=path=>{
    check(Array.isArray(path)&&path.length<=16&&path.every(name=>permitted(name,true)),'目录层级或名称不符合要求');
    return [...path];
  };
  async function open(parts){
    active();
    check(root.name===label);
    if(root.queryPermission)check(await root.queryPermission({mode:'readwrite'})==='granted','文件夹授权已失效，请重新选择');
    let dir=root;
    const key=[];
    for(const name of parts){
      active();
      dir=await dir.getDirectoryHandle(name);
      key.push(name);
      const old=dirs.get(key.join('/'));
      if(old)await same(dir,old);
    }
    await child(dir,parts);
    return dir;
  }
  const verify=async(dir,parts)=>{await same(dir,await open(parts));active();};
  async function list(path,retain=false,hidden=false){
    const parts=route(path),dir=await open(parts),items=[];
    // Keep earlier file versions only for the lifetime of a recursive copy.
    const nextFiles=retain?files:new Map(),nextDirs=retain?dirs:new Map();
    for(let i=1;i<=parts.length;i++){
      const key=parts.slice(0,i).join('/');
      if(dirs.has(key))nextDirs.set(key,dirs.get(key));
    }
    if(parts.length)nextDirs.set(parts.join('/'),dir);
    let count=0,truncated=false;
    for await(const [name,h] of dir.entries()){
      active();
      if(++count>3000){truncated=true;break;}
      if(!permitted(name,hidden)||name!==h.name)continue;
      if(h.kind==='directory'){
        if(parts.length===16){truncated=true;continue;}
        nextDirs.set([...parts,name].join('/'),h);
        items.push({name,folder:true});
      }else if(h.kind==='file'&&supported(name,hidden)){
        let file;
        try{file=await h.getFile();}catch{truncated=true;continue;}
        if(!file.size||(canTransfer?!canTransfer(file,hidden):file.size>maxSize))continue;
        const version=crypto.randomUUID();
        nextFiles.set(version,{h,file,key:[...parts,name].join('/')});
        items.push({name,folder:false,size:file.size,updated:file.lastModified,version});
      }
    }
    await verify(dir,parts);
    dirs=nextDirs;files=nextFiles;
    items.sort((a,b)=>Number(b.folder)-Number(a.folder)||a.name.localeCompare(b.name));
    return {items,truncated,skipped:count-items.length};
  }
  async function read(path,item){
    const parts=route(path),prior=files.get(item?.version);
    check(prior&&supported(item.name,true)&&prior.key===[...parts,item.name].join('/'));
    const dir=await open(parts),h=await dir.getFileHandle(item.name);
    await same(h,prior.h);
    await child(h,[...parts,item.name]);
    const file=await h.getFile();
    check(file.size===prior.file.size&&file.lastModified===prior.file.lastModified);
    await verify(dir,parts);
    return prior.file;
  }
  async function create(path,name,bytes){
    const parts=route(path);
    check(!writing,'请等待当前写入完成');
    check(bytes?supported(name,true):parts.length<16&&permitted(name,true),'请检查文件名、扩展名或目录层级');
    writing=true;
    let writer;
    try{
      const dir=await open(parts);
      const conflict='目标已有同名文件或目录，请先改名';
      try{await dir.getFileHandle(name);throw Error(conflict);}
      catch(e){if(e.name!=='NotFoundError')throw Error(conflict);}
      active();
      if(!bytes){
        const folder=await dir.getDirectoryHandle(name,{create:true});
        await child(folder,[...parts,name]);
        await verify(dir,parts);
        dirs.set([...parts,name].join('/'),folder);
        return;
      }
      // The browser has no atomic create-only flag. Check the new empty file
      // before opening, then again before committing. Never remove on failure.
      const h=await dir.getFileHandle(name,{create:true});
      await child(h,[...parts,name]);
      const empty=await h.getFile();
      check(empty.size===0,conflict);
      active();
      writer=await h.createWritable({mode:'exclusive'});
      active();
      await writer.write(bytes);
      await verify(dir,parts);
      await same(h,await dir.getFileHandle(name));
      const before=await h.getFile();
      check(before.size===0&&before.lastModified===empty.lastModified,conflict);
      active();
      await writer.close();writer=null;
      await verify(dir,parts);
      const saved=await dir.getFileHandle(name);
      await same(h,saved);
      const file=await saved.getFile();
      const warning='写入后核对失败，请检查目标目录，勿重复发送';
      check(file.size===bytes.length,warning);
      const result=new Uint8Array(await file.arrayBuffer());
      check(result.length===bytes.length&&result.every((v,i)=>v===bytes[i]),warning);
      active();
    }finally{
      if(writer)try{await writer.abort();}catch{}
      writing=false;
    }
  }
  async function put(path,name,data){
    active();
    const invalid='文件为空、格式有误或超过 5 MiB';
    check(typeof data==='string'&&data.length>0&&data.length<=6990508,invalid);
    let raw;
    try{raw=atob(data);}catch{throw Error(invalid);}
    check(raw.length&&raw.length<=maxSize&&btoa(raw)===data,invalid);
    const bytes=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
    return create(path,name,bytes);
  }
  async function destination(path){
    const parts=route(path),dir=await open(parts);
    await verify(dir,parts);
    return {kind:'disk',dir,verify:()=>verify(dir,parts)};
  }
  return {label,list,read,put,destination,mkdir:(path,name)=>create(path,name)};
}

// A directory input is a read-only snapshot. Do not flatten duplicate names,
// inspect bytes during selection, or expose skipped names to the UI.
function pickedFolder(files,allowed){
  const check=(ok,message='所选目录的相对路径缺失、无效或重名，请重新选择单个文件夹')=>{if(!ok)throw Error(message);};
  check(Number.isInteger(files?.length)&&files.length>0,'未收到可用文件，请选择包含文件的文件夹');
  check(files.length<=5000,'一次最多选择 5000 个文件，请选择较小的子目录');
  const folder=name=>({name,children:new Map(),skipped:new Set()});
  const tree=folder(''),key=name=>name.normalize('NFC').toLowerCase();
  const prefix=crypto.getRandomValues(new Uint32Array(4)).join('-');
  let label;
  for(let i=0;i<files.length;i++){
    const file=files[i],path=file?.webkitRelativePath;
    check(typeof path==='string'&&path.length<=4096);
    const parts=path.split('/');
    check(parts.length>=2&&parts.at(-1)===file.name&&parts.every(s=>s&&s!=='.'&&s!=='..'&&!/[\\:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s)));
    if(i===0)label=parts[0];
    check(parts[0]===label);
    let parent=tree;
    for(const [index,name] of parts.entries()){
      const normalized=name.normalize('NFKC'),k=key(name);
      if(normalized.startsWith('.')||/[\\/:]/.test(normalized)||!allowed(name)||!allowed(normalized)){
        check(index!==0,'请避开隐藏目录及敏感目录，重新选择普通业务文件夹');
        parent.skipped.add(k);
        break;
      }
      const old=parent.children.get(k);
      if(index===parts.length-1){
        check(!old&&Number.isSafeInteger(file.size)&&file.size>=0&&Number.isSafeInteger(file.lastModified));
        const item={name,folder:false,size:file.size,updated:file.lastModified,version:prefix+'-'+i};
        parent.children.set(k,{name,file,item});
      }else{
        check(!old||old.children&&old.name===name);
        if(!old)parent.children.set(k,folder(name));
        parent=parent.children.get(k);
      }
    }
  }
  function lookup(path){
    check(Array.isArray(path));
    let node=tree;
    for(const name of path){
      check(typeof name==='string');
      node=node.children.get(key(name));
      check(node?.children&&node.name===name);
    }
    return node;
  }
  async function list(path){
    const node=lookup(path);
    const items=[...node.children.values()].map(r=>r.children?{name:r.name,folder:true}:{...r.item});
    items.sort((a,b)=>Number(b.folder)-Number(a.folder)||a.name.localeCompare(b.name));
    return {items,skipped:node.skipped.size};
  }
  async function read(path,f){
    check(typeof f?.name==='string');
    const r=lookup(path).children.get(key(f.name));
    check(r?.file&&r.name===f.name&&r.item.version===f.version&&r.file.size===r.item.size&&r.file.lastModified===r.item.updated,
      '所选文件已变化，请重新选择文件夹');
    return r.file;
  }
  return {label,list,read};
}
