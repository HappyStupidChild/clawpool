'use strict';

// Result bodies only live in an open preview. Browsing pages and changing
// someone's personal favorites must never preload the body of another task.
let resultsSession=null;
function resetResults(){
  resultsSession?.dispose();
  resultsSession=null;
}

const rsPersonalSources={manual:'手动派单',schedule:'定时派单'};
const rsSources={...rsPersonalSources,app:'应用接入',workflow:'工作流',trial:'标准试单',integration:'外部集成',other:'其他'};
const rsPeriods={'24h':'近 24 小时','7d':'近 7 天','30d':'近 30 天'};
const rsWarnings={'':'',truncated:'内容已截断',omitted:'附件未传输',invalid:'字符已替换',empty:'无正文'};
const rsWarningTypes={any:'全部类型',...Object.fromEntries(Object.entries(rsWarnings).filter(([key])=>key))};
const rsStarIcon='<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2.5 3 6.1 6.7 1-4.85 4.7 1.15 6.7-6-3.15L6 21l1.15-6.7-4.85-4.7 6.7-1Z"/></svg>';
const rsNumber=n=>n.toLocaleString('zh-CN');
const rsTarget=j=>`<span class="rsKind" data-role="${j.byRole}">${employeeLabel(j.byRole)}</span><strong>${esc(j.agent)}</strong>`;
const rsApp=j=>[j.appId,j.capability].filter(Boolean).map(esc).join(' / ');
function rsStar(starred){
  return `<button type="button" class="rsStar" aria-pressed="${starred}" aria-label="收藏此结果"
    title="${starred?'取消收藏':'收藏'}">${rsStarIcon}<span>${starred?'取消收藏':'收藏'}</span></button>`;
}
function rsTemplate(personal){
  const hint=personal?'任务 ID、岗位或智能体':'任务 ID、岗位、智能体、Mac、应用或能力 ID';
  return `<div class="rsBar rsTop">
      <a href="#jobs" id="rsBack">${icon('next')}${personal?'我的任务':'任务队列'}</a>
      <a href="#results/files" id="rsFiles">${icon('file')}我的产出文件</a>
      <div><small id="rsStamp"></small><button id="rsRefresh" type="button">${icon('refresh')}刷新</button></div>
    </div>
    <form class="panel" id="rsForm" autocomplete="off">
      <div class="rsBar">
        <div id="rsTabs" role="group" aria-label="按收藏筛选">
          <button type="button" data-rs-tab="all" aria-pressed="true">${icon('jobs')}全部结果<b></b></button>
          <button type="button" data-rs-tab="starred" aria-pressed="false">${rsStarIcon}我的收藏<b></b></button>
        </div>
        <div id="rsChecks">
          <button type="button" id="rsAttention" aria-pressed="false" aria-controls="rsWarning">
            ${icon('check')}需核对<b></b></button>
          <select id="rsWarning" aria-label="需核对的原因" hidden>${options(rsWarningTypes)}</select>
          <small>${personal?'仅自己的成功任务':'仅成功任务'}，收藏仅自己可见。</small>
        </div>
      </div>
      <div class="rsSearch">
        <label>${icon('searchIcon')}<input id="rsQ" type="search" aria-label="搜索${hint}" placeholder="${hint}" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="search"></label>
        <select id="rsPeriod" aria-label="完成时间">${option('','全部时间')}${options(rsPeriods)}</select>
        <select id="rsSource" aria-label="任务来源">${option('','全部来源')}${options(personal?rsPersonalSources:rsSources)}</select>
        <button id="rsSubmit" type="submit" class="primary">查询</button>
        <button id="rsClear" type="button" class="simple">重置</button>
      </div>
    </form>
    <div id="rsResults"></div>
    <dialog id="rsPreview" aria-labelledby="rsTitle">
      <div class="dialogHead"><h2 id="rsTitle">结果预览</h2>
        <button id="rsClose" type="button" aria-label="关闭预览" autofocus>${icon('x')}</button>
      </div>
      <div id="rsBody"></div>
    </dialog>`;
}
function rsRow(j,personal){
  const warn=rsWarnings[j.outputWarning];
  return `<article class="rsRow" data-id="${esc(j.id)}" data-source="${j.source}">
      <div class="rsIdentity"><div>${rsTarget(j)}</div><small>${esc(j.id)}</small></div>
      <div class="rsSource">${rsSources[j.source]}${!personal&&j.appId?`<small>${rsApp(j)}</small>`:''}</div>
      ${personal?'':`<div class="rsWorker">${icon('server')}<div>${esc(j.node||'未记录')}<small>${esc(j.assignedAgent||'未记录智能体')}</small></div></div>`}
      <div class="rsTime">${esc(date(j.updatedAt))}<small>执行 ${rsNumber(j.attempts)} 次</small></div>
      <div class="rsSize">${warn?`<span>${warn}</span>`:''}${rsNumber(j.bytes)} 字节</div>
      ${rsStar(j.starred)}
      <button type="button" class="rsOpen">查看结果${icon('next')}</button>
    </article>`;
}
function rsList(data,scope,personal){
  const {total,page,pageSize,items}=data;
  const pages=Math.ceil(total/pageSize);
  const blank=scope.warning?'当前范围内没有需核对的结果。可关闭「需核对」或调整筛选条件。':
    scope.q||scope.source||scope.period?'没有符合条件的结果，请调整筛选条件。':
    scope.starred?'还没有收藏。在全部结果中点星标，方便下次查看。':'暂无成功任务。前往 <a href="#jobs">'+(personal?'我的任务':'任务队列')+'</a> 查看进度。';
  return `<div class="rsBar" id="rsCaption"><h2>${scope.starred?'我的收藏':'任务结果'} <small role="status">共 ${rsNumber(total)} 条</small></h2>
      <small>${scope.warning&&total?'任务已成功，使用前请核对正文或附件。':'最近完成优先'}</small></div>
    <div id="rsRows" class="${items.length?'panel':''}">${items.length?`
      <div class="rsHead"><span>派单目标 / 任务 ID</span><span>来源</span>${personal?'':'<span>实际 Mac / 智能体</span>'}
        <span>完成时间</span><span>结果大小</span><span>收藏</span><span>操作</span></div>
      ${items.map(item=>rsRow(item,personal)).join('')}`:empty(blank)}</div>
    ${pages>1?`<div class="rsPager">
      <button type="button" id="rsPrev" ${page===1?'disabled':''}>上一页</button>
      <span>第 ${page} / ${pages} 页</span>
      <button type="button" id="rsNext" ${page===pages?'disabled':''}>下一页</button>
    </div>`:''}`;
}
const resultCanHandoff=j=>j.canHandoff===true&&!j.outputWarning&&!j.artifactRemoved&&['manual','workflow'].includes(j.source);
function rsHandoffHint(j){
  if(resultCanHandoff(j)||j.artifactRemoved)return '';
  const reason=j.outputWarning?'此结果标记为「'+rsWarnings[j.outputWarning]+'」，请先核对原任务。':
    !['manual','workflow'].includes(j.source)?'仅本人手动派发的任务和工作流步骤支持直接交接。':
    '仅本人发起且来源、权限和内容均有效的结果支持交接。';
  return `<p class="rsHandoffHint">暂不可交给下一位。 ${esc(reason)}</p>`;
}
function rsPreviewBody(j,personal){
  return `<div class="rsInfo">
      <div class="rsIdentity"><div>${rsTarget(j)}</div><small>${esc(j.id)}</small></div>
      <div class="rsFacts"><span>${rsSources[j.source]}${!personal&&j.appId?' · '+rsApp(j):''}</span>
        <span>完成于 ${esc(date(j.updatedAt))}</span><span>执行 ${rsNumber(j.attempts)} 次</span>
        ${personal?'':`<span>执行端 ${esc(j.node||'未记录')} / ${esc(j.assignedAgent||'未记录')}</span>`}
      </div>
    </div>
    <div class="rsBar rsActions">${rsStar(j.starred)}
      ${resultCanHandoff(j)?'<button type="button" id="rsHandoff">交给下一位</button>':''}
      <button type="button" id="rsDetail">任务详情${icon('next')}</button></div>
    ${rsHandoffHint(j)}${artifactPanel(j)}${resultText(j)}`;
}

const rsAdminFields=['node','assignedAgent','appId','capability'];
const rsCount=n=>Number.isSafeInteger(n)&&n>=0;
function rsValidRow(j,personal){
  const id=value=>typeof value==='string'&&executionId(value);
  return id(j.id)&&id(j.agent)&&typeof j.byRole==='boolean'&&typeof j.starred==='boolean'&&
    typeof j.source==='string'&&Object.hasOwn(personal?rsPersonalSources:rsSources,j.source)&&
    [j.createdAt,j.updatedAt,j.attempts,j.bytes].every(rsCount)&&
    typeof j.outputWarning==='string'&&Object.hasOwn(rsWarnings,j.outputWarning)&&
    !Object.hasOwn(j,'prompt')&&rsAdminFields.every(key=>personal?!Object.hasOwn(j,key):
      j[key]===null||j[key]===''||id(j[key]));
}
function rsValidWarnings({warningCounts:counts,total,items},warning){
  const types=Object.keys(rsWarningTypes);
  if(!counts||!types.every(k=>rsCount(counts[k])))return false;
  const kinds=types.filter(k=>k!=='any');
  return kinds.reduce((n,k)=>n+counts[k],0)===counts.any&&
    (warning?counts[warning]===total:counts.any<=total)&&
    kinds.every(k=>items.filter(j=>j.outputWarning===k).length<=counts[k]);
}
function rsValidList(data,scope,personal){
  const {now,page,pageSize,total,counts,items}=data;
  const cutoff=now-({'24h':1,'7d':7,'30d':30}[scope.period]||0)*86400000;
  const q=scope.q.toLowerCase();
  return rsCount(now)&&page===scope.page&&pageSize===20&&[counts.all,counts.starred].every(rsCount)&&
    counts.starred<=counts.all&&total===counts[scope.starred?'starred':'all']&&
    Array.isArray(items)&&items.length===Math.max(0,Math.min(pageSize,total-(page-1)*pageSize))&&
    items.every(j=>rsValidRow(j,personal)&&!Object.hasOwn(j,'output')&&
      (!scope.warning||(scope.warning==='any'?j.outputWarning:j.outputWarning===scope.warning))&&
      (!scope.starred||j.starred)&&(!scope.period||j.updatedAt>=cutoff)&&(!scope.source||scope.source===j.source)&&
      (!q||['id','agent',...rsAdminFields].some(key=>j[key]?.toLowerCase().includes(q))))&&
    new Set(items.map(j=>j.id)).size===items.length&&rsValidWarnings(data,scope.warning);
}

function renderResults(){
  if(!pool||(!canOperate()&&role()!=='employee'))return resetResults();
  if(resultsSession)return resultsSession.sync();
  if(location.hash==='#results/files')return renderArtifactFiles();
  const owner=pool.user.id,access=role(),token=activeToken,personal=access==='employee';
  const root=document.createElement('section'),host=$('#content');
  root.id='rsPage';
  root.classList.toggle('rsPersonal',personal);
  root.innerHTML=rsTemplate(personal);
  views.delete(host);
  host.replaceChildren(root);
  const prefix='#results/?warning=';
  let warning=Object.keys(rsWarningTypes).find(k=>location.hash===prefix+k)||'';
  if(!warning&&!['#results','#results/'].includes(location.hash)){
    history.replaceState(null,'','#results/');
    resultsSession={sync(){},refresh(){},offline(){},dispose:()=>root.remove()};
    root.innerHTML=empty('结果筛选链接无效。<a href="#results">查看全部结果</a>');
    return;
  }
  const field=key=>root.querySelector('#rs'+key);
  const form=field('Form'),results=field('Results'),stamp=field('Stamp'),q=field('Q');
  const dialog=field('Preview'),body=field('Body');
  const events=new AbortController();
  if(!personal){
    const narrow=matchMedia('(max-width:490px)');
    const full=q.placeholder;
    const adapt=()=>{q.placeholder=narrow.matches?'任务 ID、目标、Mac 或应用':full;};
    narrow.addEventListener('change',adapt,{signal:events.signal});
    adapt();
  }
  const session=resultsSession={sync,dispose,refresh:reload,offline};
  let number=1,starred=false,revision=0,snapshot=null,dirty=false,resume=false;
  let preview=null,write=null;
  const live=()=>resultsSession===session&&root.isConnected&&page==='results'&&
    pool?.user?.id===owner&&role()===access&&activeToken===token&&sessionStorage.getItem(tokenKey)===token;
  const ready=()=>live()&&!document.hidden&&$('#warning').hidden;

  function focusRow(id,index,selector){
    const rows=[...results.querySelectorAll('.rsRow')];
    const row=rows.find(r=>r.dataset.id===id)||rows[Math.min(index,rows.length-1)];
    const control=row?.querySelector(selector)||field('Retry')||field('Tabs').querySelector('[aria-pressed=true]');
    control.focus({preventScroll:true});
  }
  function close(){
    const previous=preview;
    preview=null;
    body.replaceChildren();
    dialog.close();
    if(previous&&ready()&&document.activeElement===document.body)
      focusRow(previous.row.id,previous.index,'.rsOpen');
  }
  function dispose(){
    events.abort();
    revision++;
    snapshot=write=null;
    close();
    q.value='';
    root.remove();
  }
  function sync(){
    if(!snapshot)return;
    const stale=pool.now-snapshot.now>=60000;
    stamp.textContent='截至 '+clock(snapshot.now)+(stale?' · 建议刷新':'');
    stamp.classList.toggle('rsStale',stale);
  }
  function reload(explicit){
    if(!ready()||dirty||write||(!explicit&&!resume))return;
    return read(number);
  }
  function chooseWarning(value){
    if(!live()||document.hidden||value&&!Object.hasOwn(rsWarningTypes,value))return;
    warning=value;
    history.replaceState(null,'',warning?prefix+warning:'#results');
    return read(1);
  }
  function tabs(){
    const toggle=field('Attention'),select=field('Warning');
    toggle.setAttribute('aria-pressed',String(!!warning));
    toggle.querySelector('b').textContent=snapshot?rsNumber(snapshot.warningCounts.any):'';
    select.hidden=!warning;
    select.value=warning||'any';
    for(const opt of select.options)
      opt.textContent=rsWarningTypes[opt.value]+(snapshot?' · '+rsNumber(snapshot.warningCounts[opt.value]):'');
    for(const button of field('Tabs').children){
      const key=button.dataset.rsTab;
      button.setAttribute('aria-pressed',String((key==='starred')===starred));
      button.querySelector('b').textContent=snapshot?rsNumber(snapshot.counts[key]):'';
    }
  }
  function notice(text,error=false){
    snapshot=null;
    stamp.textContent='';
    tabs();
    results.innerHTML=error?`<div class="panel rsBar rsNotice" role="alert" id="rsError">
      <span>${esc(text)}</span><button type="button" id="rsRetry">重新查询</button></div>`:empty(esc(text));
  }
  function pause(offline){
    if(!live())return;
    resume=true;
    revision++;
    const pending=!!write;
    write=null;
    close();
    if(offline)return notice(pending?'收藏未确认，网络恢复后请核对收藏状态。':'连接已中断，请恢复网络后重新查询。',true);
    notice(dirty?'筛选条件已修改，请点击查询。':'返回后重新读取结果列表。');
  }
  function offline(){pause(true);}
  function edit(){
    dirty=true;
    revision++;
    close();
    notice('筛选条件已修改，请点击查询。');
  }
  async function read(target,{scroll=false,keepPreview=false,quiet=false}={}){
    if(!live()||document.hidden)return;
    if(!keepPreview)close();
    const ticket=++revision;
    const current=()=>ready()&&revision===ticket;
    if(!executionSafe(q.value)||!q.value.isWellFormed()){
      dirty=true;
      q.value='';
      return notice('关键词最多 120 字，请勿输入令牌或控制字符。',true);
    }
    if(!$('#warning').hidden)return offline();
    number=target;
    dirty=resume=false;
    const scope={page:number,q:q.value.trim(),period:field('Period').value,source:field('Source').value,starred,...(warning?{warning}:{})};
    if(!quiet)notice('正在读取结果列表…');
    try{
      const data=await request('jobs/results',scope);
      if(!current())return;
      if(!rsValidList(data,scope,personal))throw Error();
      const last=Math.max(1,Math.ceil(data.total/data.pageSize));
      if(number>last)return read(last,{scroll,keepPreview,quiet});
      snapshot=data;
      tabs();
      sync();
      results.innerHTML=rsList(data,scope,personal);
      lockActions();
      if(scroll)field('Caption').scrollIntoView({block:'start'});
    }catch(error){
      if(!current())return;
      if(error.status===403)close();
      notice(error.status===403?'当前账号无法查看结果。':'无法读取有效的结果列表，请重新查询。',true);
    }
  }
  async function open(row){
    if(!ready()||write)return;
    const target=preview={row,index:snapshot.items.indexOf(row)};
    const current=()=>ready()&&preview===target&&dialog.open;
    body.innerHTML='<p role="status">正在读取结果…</p>';
    if(!dialog.open)dialog.showModal();
    dialog.scrollTop=0;
    try{
      const data=await request('jobs/'+encodeURIComponent(row.id)+'/result');
      if(!current())return;
      // The favorite may have changed in another tab. The completed result's
      // identity, routing and contents must still match the selected row.
      if(!rsValidRow(data,personal)||Object.keys(row).some(k=>k!=='starred'&&row[k]!==data[k])||
        typeof data.output!=='string'||!data.output.isWellFormed()||data.output.includes('\0')||
        new TextEncoder().encode(data.output).length!==data.bytes)throw Error();
      body.innerHTML=rsPreviewBody(data,personal);
      target.starred=data.starred;
      target.canHandoff=resultCanHandoff(data);
      target.artifact=data.artifact;
    }catch(error){
      if(!current())return;
      const text=[403,404].includes(error.status)?'这条结果已不可访问，请关闭后刷新列表。':'无法读取有效的结果，请重试。';
      body.innerHTML=`<div class="rsBar rsNotice" role="alert" id="rsPreviewError">
        <span>${text}</span><button type="button" id="rsPreviewRetry">重新读取</button></div>`;
    }
  }
  function lockActions(){
    const removing=!!body.querySelector('.artifactPanel[data-removing]');
    for(const button of root.querySelectorAll('.rsStar,.rsOpen,#rsDetail,#rsHandoff'))
      button.disabled=!!write||removing&&button.id==='rsHandoff';
  }
  async function star(row,wasStarred){
    if(write||!ready())return;
    const id=row.id,desired=!wasStarred;
    const index=snapshot?.items.indexOf(row);
    const focused=document.activeElement?.matches('.rsStar');
    const inside=dialog.open;
    const pending=write={};
    const current=()=>ready()&&write===pending;
    lockActions();
    try{
      const data=await request('jobs/'+encodeURIComponent(id)+'/star',{starred:desired});
      if(!current())return;
      if(data.id!==id||data.starred!==desired)throw Error();
      if(preview?.row.id===id&&dialog.open){
        preview.starred=data.starred;
        body.querySelector('.rsStar').outerHTML=rsStar(data.starred);
        lockActions();
      }
      // Do not re-read the body or change the preview's scroll position.
      // A user may remove the last favorite from a partially filled page.
      if(!dirty)await read(number,{keepPreview:true,quiet:true});
    }catch{
      if(!current())return;
      revision++;
      close();
      notice('收藏状态未确认。请重新查询核对，系统不会自动重发收藏操作。',true);
    }finally{
      if(write===pending){
        write=null;
        lockActions();
        if(focused&&ready()&&[document.body,dialog].includes(document.activeElement)){
          if(inside&&dialog.open)body.querySelector('.rsStar')?.focus({preventScroll:true});
          else if(!inside&&!dialog.open)focusRow(id,index,'.rsStar');
        }
      }
    }
  }
  field('Warning').onchange=event=>chooseWarning(event.target.value);
  q.oninput=edit;
  field('Period').onchange=field('Source').onchange=()=>read(1);
  form.onsubmit=event=>{event.preventDefault();void read(1);};
  dialog.onclose=()=>{if(!dialog.open)close();};
  root.onclick=event=>{
    const b=event.target.closest('button');
    if(!b||b.disabled||!live()||document.hidden)return;
    if(b.dataset.rsTab){
      starred=b.dataset.rsTab==='starred';
      return void read(1);
    }
    switch(b.id){
      case 'rsRefresh':case 'rsRetry':return void read(dirty?1:number);
      case 'rsAttention':return void chooseWarning(warning?'':'any');
      case 'rsClear':form.reset();starred=false;return void chooseWarning('');
      case 'rsPrev':return void read(number-1,{scroll:true});
      case 'rsNext':return void read(number+1,{scroll:true});
      case 'rsClose':return close();
      case 'rsPreviewRetry':return preview&&open(preview.row);
      case 'rsHandoff':{
        if(!preview?.canHandoff||!ready()||write||!dialog.open||!dialog.contains(b)||
          body.querySelector('.artifactPanel[data-removing],.artifactRemoved'))return;
        const {id,agent}=preview.row,artifact=preview.artifact;
        close();
        return compose('','',undefined,undefined,{jobs:[{id,agent,artifact}]});
      }
      case 'rsDetail':{
        if(!preview||!ready())return;
        const id=preview.row.id;
        close();
        return openScopedDetail(id,{fromResults:true});
      }
    }
    if(dialog.contains(b)){
      if(preview&&b.classList.contains('rsStar'))void star(preview.row,preview.starred);
      return;
    }
    const id=b.closest('.rsRow')?.dataset.id;
    const row=snapshot?.items.find(item=>item.id===id);
    if(!row)return;
    if(b.classList.contains('rsOpen'))return void open(row);
    if(b.classList.contains('rsStar'))return void star(row,row.starred);
  };
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause(false);},{signal:events.signal});
  window.addEventListener('pagehide',()=>pause(false),{signal:events.signal});
  if(document.hidden)pause(false);
  else void read(1);
}
