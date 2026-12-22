'use strict';

// A pending receipt can reopen the very same request object. Keep just its
// file flags in memory, never in the submitted payload or browser storage.
const pendingFileFlags=new WeakMap();

// The catalog is scoped to the signed-in user. Never cache it across editors
// or include titles, file contents or routing details in a submission.
function createHandoffPicker({root,mode,onChange,initial={},expanded=false}){
  const owner=pool.user.id;
  const host=document.createElement('div');
  host.className='handoffPicker';
  root.replaceChildren(host);
  const internal={jobs:new Map(),documents:new Map()};
  for(const [kind,values] of [['jobs',initial.jobs],['documents',initial.files]]){
    for(const value of values||[]){
      const row=typeof value==='string'?{id:value,needsFile:pendingFileFlags.get(initial)?.[kind].has(value)}:value;
      internal[kind].set(row.id,row);
    }
  }
  const ordinary=mode==='job';
  host.innerHTML=`<button type="button" class="handoffToggle" aria-expanded="false">
      <span>${ordinary?'交接资料与产出文件':'接入结果与资料'}</span><span class="handoffCount"></span></button>
    <div class="handoffChosen"></div>
    <p class="handoffNotice" hidden>交接内容仅用于本次任务，草稿、模板和复制任务不会保留。</p>
    <div class="handoffPanel" hidden>
      ${ordinary?'<label>交接说明（可选）<textarea class="handoffContext" maxlength="4000" rows="3" placeholder="补充背景、已做的决定和注意事项"></textarea></label>':''}
      ${ordinary?`<label>要求交付的文件名（可选）<input class="handoffPublish" maxlength="100"
        spellcheck="false" autocapitalize="none" autocomplete="off" placeholder="例如 复核报告.pdf"></label>
        <p class="handoffHint">留空仅要求文字。填写后需新版 Worker 同时交付文字和一个 1 MiB 以内的文件。支持 PDF、DOCX、XLSX、PPTX、PNG、JPG、JPEG、TXT、MD、CSV、JSON。</p>`:''}
      <p class="handoffHint">${mode==='shared'?'供工作流步骤共用。':mode==='step'?'仅用于当前步骤。':''}最多 6 条本人完整结果与 6 份资料。选择结果会一同交接产出文件。全文与来源标注合计限 128,000 字符，附件最多 6 份、合计 5 MiB，接收端需支持附件。</p>
      <div class="handoffTabs"><button type="button" data-handoff-kind="jobs">历史结果</button>
        <button type="button" data-handoff-kind="documents">资料与附件</button></div>
      <input type="search" class="handoffQuery" aria-label="搜索交接来源" autocomplete="off" maxlength="64">
      <div class="handoffError" role="alert" hidden></div>
      <div class="handoffRows"></div>
      <div class="handoffPages"><button type="button" class="handoffPrev">上页</button>
        <span role="status"></span><button type="button" class="handoffNext">下页</button></div>
    </div>`;
  const find=s=>host.querySelector(s);
  const panel=find('.handoffPanel'),toggle=find('.handoffToggle'),query=find('.handoffQuery');
  const rows=find('.handoffRows'),error=find('.handoffError'),chosen=find('.handoffChosen');
  const contextInput=find('.handoffContext'),prev=find('.handoffPrev'),next=find('.handoffNext');
  if(contextInput)contextInput.value=initial.context||'';
  const output=find('.handoffPublish'),publish=()=>output?.value||'';
  if(output)output.value=initial.publish||'';
  let kind='jobs',generation=0,timer,closed=false,pageNo=1,items=[];
  const live=()=>!closed&&host.isConnected&&pool?.user?.id===owner;
  const value=()=>({jobs:[...internal.jobs.keys()],files:[...internal.documents.keys()]});
  const binary=row=>!!(row.needsFile||row.artifact||row.mode==='attachment');
  const needsFiles=()=>!!publish()||[...internal.jobs.values(),...internal.documents.values()].some(binary);
  function remember(handoff){
    pendingFileFlags.set(handoff,Object.fromEntries(Object.entries(internal).map(([key,map])=>
      [key,new Set([...map.values()].filter(binary).map(row=>row.id))])));
    return handoff;
  }
  const context=()=>contextInput?.value.trim()||'';
  const label=row=>row.title||row.name||(row.agent?row.agent+' · '+row.id.slice(0,8):row.id);
  const warn=message=>{error.hidden=!message;error.textContent=message;};
  function selected(changed=false){
    const count=internal.jobs.size+internal.documents.size;
    find('.handoffCount').textContent=(count?'已选 '+count+' 项':context()?'已写说明':publish()?'需交付文件':'可选')+(panel.hidden?' ＋':' −');
    chosen.innerHTML=Object.entries(internal).flatMap(([key,map])=>[...map.values()].map(row=>
      `<button type="button" data-handoff-remove="${esc(row.id)}" data-source="${key}"
        title="${esc(row.id)}" aria-label="移除${esc(label(row))}"><span>${key==='jobs'?'结果':'资料'} · ${esc(label(row))}${row.artifact?' ＋ '+esc(row.artifact.name):''}</span> ×</button>`)).join('')+
      (publish()?`<button type="button" data-clear-publish aria-label="移除文件交付要求"><span>产出 · ${esc(publish())}</span> ×</button>`:'');
    find('.handoffNotice').hidden=!ordinary||(!count&&!context()&&!publish());
    for(const b of rows.querySelectorAll('[data-handoff-id]'))
      b.setAttribute('aria-pressed',internal[kind].has(b.dataset.handoffId));
    if(changed)onChange?.(value());
  }
  function entry(row){
    const meta=kind==='jobs'?[row.source==='workflow'?'流程步骤':'普通任务',row.byRole?'岗位 '+row.agent:row.agent,
      date(row.updatedAt),row.units+' 字符',row.id.slice(0,8),row.artifact&&'含 '+row.artifact.name+'（'+row.artifact.size+' 字节）']:
      [row.kind==='knowledge'?'知识库':'共享文件',row.department,row.mode==='text'?'全文':'附件',
        row.size<1024?row.size+' B':Math.ceil(row.size/1024)+' KiB',row.id.slice(0,8)];
    return `<button type="button" class="handoffRow" data-handoff-id="${esc(row.id)}" title="${esc(row.id)}">
      <span><strong>${esc(label(row))}</strong><small>${esc(meta.filter(Boolean).join(' · '))}</small></span>
      <span aria-hidden="true" class="handoffCheck">✓</span></button>`;
  }
  function load(page=1,delay=0){
    clearTimeout(timer);
    const ticket=++generation;
    const current=()=>live()&&ticket===generation&&!panel.hidden;
    warn('');
    for(const tab of host.querySelectorAll('[data-handoff-kind]'))tab.setAttribute('aria-pressed',tab.dataset.handoffKind===kind);
    query.placeholder=kind==='jobs'?'搜索结果标题、智能体或任务 ID':'搜索资料名称';
    prev.disabled=next.disabled=true;
    find('.handoffPages span').textContent='查询中';
    rows.replaceChildren();
    items=[];
    timer=setTimeout(async()=>{
      if(!current())return;
      try{
        const data=await request('handoff/catalog',{kind,q:query.value.trim(),page});
        if(!current())return;
        pageNo=data.page;
        items=data.items;
        for(const row of items)if(internal[kind].has(row.id))internal[kind].set(row.id,row);
        rows.innerHTML=items.map(entry).join('')||'<p>暂无可交接的'+(kind==='jobs'?'完整结果':'资料')+'。</p>';
        rows.scrollTop=0;
        prev.disabled=pageNo<=1;next.disabled=pageNo>=data.pages;
        find('.handoffPages span').textContent=data.total+' 项 · '+pageNo+'/'+data.pages;
        selected();
      }catch(e){
        if(!current())return;
        warn(e.message||'读取交接目录失败。');
        find('.handoffPages span').textContent='暂时不可用';
        rows.innerHTML='<button type="button" class="handoffRetry">重新读取</button>';
      }
    },delay);
  }
  function expand(open){
    panel.hidden=!open;
    toggle.setAttribute('aria-expanded',open);
    selected();
    if(open)load();
    else{generation++;clearTimeout(timer);}
  }
  host.addEventListener('click',event=>{
    const b=event.target.closest('button');
    if(!b||!live()||b.disabled)return;
    const d=b.dataset;
    if(b===toggle)return expand(panel.hidden);
    if(b===prev||b===next)return load(pageNo+(b===next?1:-1));
    if(b.classList.contains('handoffRetry'))return load();
    if(d.handoffKind){
      kind=d.handoffKind;query.value='';return load();
    }
    warn('');
    if(b.hasAttribute('data-clear-publish')){output.value='';return selected(true);}
    if(d.handoffRemove)internal[d.source].delete(d.handoffRemove);
    else if(d.handoffId){
      const id=d.handoffId,map=internal[kind],row=items.find(r=>r.id===id);
      if(!row)return;
      if(!map.delete(id)){
        if(map.size>=6)return warn(kind==='jobs'?'最多选择 6 条历史结果。':'最多选择 6 份资料。');
        if(ordinary&&kind==='documents'&&selectedKnowledge().some(r=>(r.id||r)===id))
          return warn('该资料已引用知识片段，请先移除片段。');
        const attached=[...internal.jobs.values(),...internal.documents.values(),row]
          .map(r=>r.artifact||(r.mode==='attachment'?r:null)).filter(Boolean);
        if(attached.length>6||attached.reduce((n,r)=>n+r.size,0)>5*1024*1024)
          return warn('附件含历史产出文件，合计最多 6 份且不超过 5 MiB。');
        map.set(id,row);
      }
    }else return;
    selected(true);
  });
  query.oninput=e=>{e.stopPropagation();load(1,220);};
  query.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();load();}};
  if(contextInput)contextInput.oninput=e=>{e.stopPropagation();selected(true);};
  if(output)output.oninput=e=>{e.stopPropagation();selected(true);};
  expand(expanded);
  return {value,context,publish,needsFiles,remember,destroy(){
    closed=true;generation++;clearTimeout(timer);
    internal.jobs.clear();internal.documents.clear();items=[];
    host.remove();
  }};
}

let currentJobHandoff=null;
function clearJobHandoff(){
  currentJobHandoff?.destroy();
  currentJobHandoff=null;
  $('#jobHandoff')?.remove();
  $('#draftSave').disabled=false;
}
function jobHandoffValue(){
  if(!currentJobHandoff)return;
  const {jobs,files}=currentJobHandoff.value(),context=currentJobHandoff.context();
  const publish=currentJobHandoff.publish();
  if(jobs.length||files.length||context||publish)
    return currentJobHandoff.remember({jobs,files,...(context?{context}:{}),...(publish?{publish}:{})});
}
function validArtifactName(name){
  return typeof name==='string'&&name.length<=100&&name.isWellFormed()&&name.trim()===name&&
    !/[\\/:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)&&/^.+\.(?:pdf|docx|xlsx|pptx|png|jpe?g|txt|md|csv|json)$/i.test(name);
}
function startJobHandoff(initial){
  clearJobHandoff();
  const root=document.createElement('div');
  root.id='jobHandoff';
  $('#knowledgePicker').after(root);
  currentJobHandoff=createHandoffPicker({root,mode:'job',initial,onChange(){
    form.dataset.requestId=crypto.randomUUID();
    $('#formError').textContent='';
    personalDrafts.sync();
  }});
}

// The employee detail intentionally exposes no Mac identity or resolved routing.
function handoffDetail(job){
  const data=job.handoff;
  if(role()==='viewer')return '';
  if(!data)return artifactPanel(job);
  const jobs=data.jobs||[],files=data.files||[],steps=data.steps||[];
  const row=(heading,text)=>text?`<p><strong>${heading}</strong> ${esc(text)}</p>`:'';
  return `<section class="handoffDetail">
    <strong>交接来源</strong>
    ${row('说明',data.contextUnits?data.contextUnits+' 字符':'')}
    ${row('任务 ID',jobs.join('、'))}
    ${row('资料',files.map(f=>f.name+'（'+(f.source==='result'?'结果附件':f.mode==='attachment'?'附件':'全文')+' · '+f.id+'）').join('、'))}
    ${row('流程步骤',steps.join('、'))}
    ${data.includeShared?'<p>包含工作流共享资料</p>':''}
    ${row('交接文本',data.units?data.units+' 字符':'')}
    ${row('附件总量',data.attachmentBytes?data.attachmentBytes+' 字节':'')}
    ${row('要求交付',data.publish)}
    ${data.error?'<p role="alert">'+esc(data.error)+'</p>':''}
  </section>`+artifactPanel(job);
}

function artifactPanel(job){
  if(role()==='viewer')return '';
  if(job.artifactRemoved)return '<p class="artifactRemoved">产出文件已移除。文字结果保留，此任务不能再用于交接。</p>';
  const file=job.artifact;
  if(!file||!validArtifactName(file.name)||!Number.isSafeInteger(file.size)||file.size<=0||file.size>1024*1024)return '';
  return `<section class="artifactPanel" data-job="${esc(job.id)}" data-name="${esc(file.name)}" data-size="${file.size}">
    <div><strong>${esc(file.name)}</strong><p>产出文件 · ${file.size.toLocaleString('zh-CN')} 字节</p></div>
    <div><button type="button" data-artifact-download>下载文件</button>
      <button type="button" data-artifact-delete>移除文件</button></div>
    <p role="status">请核实来源后再打开下载的文件。个人产出文件总容量为 ${pool?.storageLimits?.artifactsMiB??512} MiB。</p>
  </section>`;
}

// A download is an explicit user gesture. Never render the returned bytes in
// the page or persist them with a receipt, and discard a stale response.
document.addEventListener('click',async event=>{
  const b=event.target.closest?.('[data-artifact-download],[data-artifact-delete]');
  const panel=b?.closest('.artifactPanel'),dialog=panel?.closest('dialog');
  const listing=panel?.closest('#artifactPage');
  if(!(dialog||listing)||b.disabled||!pool)return;
  const {job,name}=panel.dataset,size=Number(panel.dataset.size),owner=pool.user.id,token=activeToken;
  const live=()=>panel.isConnected&&(dialog?.open||listing&&location.hash==='#results/files')&&!document.hidden&&$('#warning').hidden&&
    pool?.user?.id===owner&&role()!=='viewer'&&activeToken===token&&sessionStorage.getItem(tokenKey)===token;
  if(!live()||!executionId(job)||!validArtifactName(name)||!Number.isSafeInteger(size)||size<=0||size>1024*1024)return;
  const remove=b.hasAttribute('data-artifact-delete'),status=panel.querySelector('[role=status]');
  if(remove&&!confirm('永久移除「'+name+'」？\n任务 '+job+'\n已完成的文字结果保留，之后不能再交接此结果。引用它的待执行任务将停止，已领取的任务不受影响。此操作无法撤销。'))return;
  const buttons=panel.querySelectorAll('button'),handoff=dialog?.querySelector('#rsHandoff')??panel.closest('.artifactItem')?.querySelector('[data-send-file]');
  for(const item of buttons)item.disabled=true;
  if(remove&&handoff)handoff.disabled=true;
  status.textContent=remove?'正在移除文件…':'正在获取文件…';
  const path='jobs/'+encodeURIComponent(job)+'/artifact';
  try{
    if(remove){
      const result=await request(path+'/delete',{confirmId:job});
      if(!live())return;
      if(result?.ok!==true)throw Error();
      handoff?.remove();
      panel.outerHTML=artifactPanel({artifactRemoved:true});
      if(listing)resultsSession?.refresh(true);
      return;
    }
    const data=await request(path);
    if(!live())return;
    if(data.name!==name||data.size!==size||typeof data.data!=='string'||data.data.length!==4*Math.ceil(size/3))throw Error();
    const binary=atob(data.data);
    if(binary.length!==size||btoa(binary)!==data.data)throw Error();
    const link=document.createElement('a');
    try{
      link.href=URL.createObjectURL(new Blob([Uint8Array.from(binary,c=>c.charCodeAt(0))],{type:'application/octet-stream'}));
      link.download=name;
      document.body.append(link);
      link.click();
      status.textContent='已请求下载，请核实来源后再打开。';
    }finally{
      link.remove();
      if(link.href)setTimeout(()=>URL.revokeObjectURL(link.href),30_000);
    }
  }catch(e){
    if(live())status.textContent=remove?'未确认移除结果，请重新打开任务核对。不会自动重试。':'无法下载，请重新核对文件和访问权限。';
  }finally{
    if(live()){
      for(const item of buttons)item.disabled=false;
      if(remove&&handoff)handoff.disabled=false;
    }
  }
});

function renderArtifactFiles(){
  const host=$('#content'),root=document.createElement('section'),actor=pool.user.id,token=activeToken;
  root.id='artifactPage';
  root.innerHTML=`<div class="afLine"><a href="#results">‹ 返回结果中心</a>
    ${isAdmin()&&!pool.demo?'<a href="#management/storage">调整存储配额</a>':''}</div>
    <section class="panel"><div class="afLine"><h2>我的产出文件</h2>
      <button type="button" id="afRefresh">${icon('refresh')}刷新</button></div>
      <p id="afUsage"></p><progress id="afProgress" value="0" max="1" aria-label="产出文件占用"></progress>
      <form autocomplete="off"><label>搜索文件<input name="q" type="search" placeholder="文件名、任务 ID 或智能体" maxlength="100"></label>
        <label>排序<select name="order"><option value="recent">最近完成</option><option value="size">文件最大</option></select></label>
        <button type="submit" class="primary">查询</button></form>
      <p id="afStatus" role="status"></p>
      <div id="afList"></div>
      <div class="afLine" id="afPages" hidden><button id="afPrev">上一页</button><span></span><button id="afNext">下一页</button></div>
    </section>`;
  views.delete(host);
  host.replaceChildren(root);
  const get=id=>root.querySelector('#af'+id),form=root.querySelector('form'),pager=get('Pages');
  let sequence=0,loading=false,criteria={q:'',page:1,order:'recent'},items=[],failed=false;
  const session=resultsSession={
    sync(){if(failed&&$('#warning').hidden&&!loading){failed=false;void load();}},
    refresh(explicit){if(explicit&&!loading)return load();},
    offline(){sequence++;loading=false;failed=true;get('Status').textContent='与调度端失去连接，请稍后刷新。';lock(true);},
    dispose(){sequence++;root.remove();items=[];}
  };
  const live=()=>resultsSession===session&&root.isConnected&&page==='results'&&location.hash==='#results/files'&&
    pool?.user?.id===actor&&role()!=='viewer'&&activeToken===token&&sessionStorage.getItem(tokenKey)===token;
  function lock(value){
    for(const b of get('List').querySelectorAll('button'))b.disabled=value;
  }
  const quantity=v=>v<1024?v+' B':v<1024**2?(v/1024).toFixed(1)+' KiB':+(v/1024**2).toFixed(2)+' MiB';
  async function load(){
    if(!live())return;
    const ticket=++sequence;
    loading=true;failed=false;
    lock(true);
    get('Status').textContent='正在读取文件清单…';
    try{
      const result=await request('handoff/files',criteria);
      if(!live()||ticket!==sequence)return;
      const {total,page:current,pages,usage}=result;
      items=result.items;
      criteria.page=current;
      failed=false;
      get('Usage').textContent='已用 '+quantity(usage.used)+' / '+quantity(usage.limit)+' · 预留 '+quantity(usage.reserved)+' · 共 '+usage.count+' 份';
      get('Progress').max=usage.limit;
      get('Progress').value=Math.min(usage.limit,usage.used+usage.reserved);
      get('Status').textContent=(total?'找到 '+total+' 份文件。':criteria.q?'没有符合条件的文件。':'暂无产出文件。在新建任务或流程步骤中填写交付文件名。')+
        (usage.limit<=usage.used+usage.reserved?' 当前额度已用完，请移除不再需要的产出或联系管理员。':'');
      get('List').innerHTML=items.map(item=>`<article class="artifactItem">
        <div class="afLine"><small>${item.workflow?'流程步骤':'普通任务'} · ${esc(item.agent)} · ${date(item.updatedAt)}</small>
          ${item.canHandoff?`<button data-send-file="${esc(item.id)}">交给下一位</button>`:'<small>仅供归档</small>'}</div>
        <small>任务 ID · ${esc(item.id)}</small>${artifactPanel(item)}
        </article>`).join('');
      pager.hidden=pages<2;
      pager.querySelector('span').textContent=current+' / '+pages;
      get('Prev').disabled=current===1;
      get('Next').disabled=current===pages;
    }catch(e){
      if(!live()||ticket!==sequence)return;
      get('Status').textContent=e.status?e.message:'文件清单未更新，请刷新。';
    }finally{if(ticket===sequence)loading=false;}
  }
  form.onsubmit=e=>{
    e.preventDefault();
    criteria={q:form.elements.q.value.trim(),order:form.elements.order.value,page:1};
    void load();
  };
  root.onclick=e=>{
    const b=e.target.closest('button');
    if(!live()||!b||b.disabled||loading||!$('#warning').hidden)return;
    if(b.dataset.sendFile){
      const selected=items.find(x=>x.id===b.dataset.sendFile&&x.canHandoff);
      if(selected)compose('','',undefined,undefined,{jobs:[selected]});
    }else if(['afNext','afPrev','afRefresh'].includes(b.id)){
      criteria.page+=b.id==='afNext'?1:b.id==='afPrev'?-1:0;
      void load();
    }
  };
  void load();
}
