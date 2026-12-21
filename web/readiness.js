'use strict';

// One report snapshot per open dialog. The background /state timer must never
// change a reviewed target list, approve a trial or replace an export.
let readinessSession=null;
function resetReadiness(){
  const current=readinessSession;
  if(!current)return;
  readinessSession=null;
  current.release();
  current.dialog.close();
  current.dialog.remove();
}

// Export the checked scope only. Never serialize the raw state, a response
// object, display names, account metadata, task IDs, prompts or actual output.
function readinessExport(r,options){
  const aliases=new Map();
  const alias=id=>{
    if(!id)return null;
    if(!aliases.has(id))aliases.set(id,'agent-'+(aliases.size+1));
    return aliases.get(id);
  };
  const version=v=>typeof v==='string' && /^v?\d{1,6}(?:\.\d{1,6}){1,3}(?:-(?:rc\.)?\d{1,5})?$/i.test(v)?v:null;
  const checks=items=>items.map(s=>s.replace(/[a-zA-Z0-9_-]{24,}/g,'[已隐藏]'));
  const b=r.blueprintSummary;
  return {
    schema:'clawpool.readiness.v1',checkedAt:r.checkedAt,demo:r.demo,automaticPass:r.automaticPass && !r.demo,
    controllerVersion:version(r.controllerVersion),hours:r.hours,evidenceSource:r.evidenceSource,
    conditions:{agent:alias(options.agent),allAgents:options.allAgents,requireTrials:options.requireTrials,
      requireAttempts:options.requireAttempts,requireOutbox:options.requireOutbox,requireVersion:options.requireVersion,
      requireBlueprints:options.requireBlueprints,requirePowerStatus:options.requirePowerStatus},snapshot:r.snapshot,
    review:{jobs:r.review.jobs,operations:r.review.operations,workflows:r.review.workflows,approvals:r.review.approvals},
    blueprintScope:'fleet',blueprintSummary:b?{assigned:b.assigned,drift:b.drift,unavailable:b.unavailable}:null,
    blockers:checks(r.blockers),warnings:checks(r.warnings),manual:checks(r.manual),
    nodes:r.nodes.map((n,i)=>({
      id:'node-'+(i+1),online:n.online,workerVersion:version(n.workerVersion),openClawVersion:version(n.openClawVersion),
      slots:n.slots,busy:n.busy,nodeConfigBackups:n.nodeConfigBackups,powerStatusKnown:n.powerStatusKnown,
      outbox:n.outbox?{pending:n.outbox.pending,blocked:n.outbox.blocked,fault:n.outbox.fault,expired:n.outbox.expired}:null,
      issues:checks(n.issues),latestSuccess:n.latestSuccess,trialReady:n.trialReady,
      agents:n.agents.map(a=>({id:alias(a.id),latestSuccess:a.latestSuccess}))
    }))
  };
}

function openReadiness(nodes=[],member='',showCoverage=false,sourceBatch=''){
  if(sourceBatch&&(!pool||!isAdmin()||!nodes.length||pool.demo))return;
  if(!pool || page!=='nodes' || !canOperate() || readinessSession?.dialog.open || document.hidden || !$('#warning').hidden)return;
  resetReadiness();
  const dialog=document.createElement('dialog');
  dialog.id='readinessDialog';
  dialog.setAttribute('aria-labelledby','rdTitle');
  dialog.innerHTML=`
    <div class="dialogHead">
      <div class="rdHeading"><span>${icon('check')}</span><div>
        <h2 tabindex="-1" id="rdTitle">投产检查</h2>
        <p>${pool.demo?'模拟环境 · 不可作为投产依据':'只读检查 · 发送试单须另行确认'}</p>
      </div></div>
      <button id="rdClose" type="button" class="simple" aria-label="关闭投产检查">${icon('x')}</button>
    </div>
    <p id="rdError" tabindex="-1" role="alert"></p>
    <div class="rdBody" tabindex="0" role="region" aria-labelledby="rdTitle"></div>
    <div class="rdFoot"></div>`;
  document.body.append(dialog);
  const owner=pool.user.id,admin=isAdmin(),key='clawpoolTrial.'+owner,token=activeToken;
  const events=new AbortController();
  const get=s=>dialog.querySelector(s);
  const body=get('.rdBody'),foot=get('.rdFoot'),error=get('#rdError');
  const btn=(name,label,style='',disabled=false)=>`<button type="button" id="rd${name}" class="${style}" ${disabled?'disabled':''}>${label}</button>`;
  const on=(name,fn)=>{const b=get('#rd'+name);if(b)b.onclick=fn;};
  const session=readinessSession={dialog,release};
  const active=()=>readinessSession===session && dialog.open && pool && pool.user.id===owner && canOperate() &&
    admin===isAdmin() && token===activeToken && token===sessionStorage.getItem(tokenKey) &&
    !document.hidden && $('#warning').hidden && page==='nodes';
  const valid=ticket=>active() && generation===ticket;
  let generation=0,timer,download,writing=false,report=null,index=0,query='',issuesOnly=false;
  let coverage=null,verifiedBatch=null;
  let options={hours:24,allAgents:true,agent:'',requireAttempts:true,requireOutbox:true,
    requireVersion:true,requirePowerStatus:false,requireBlueprints:false,requireTrials:false};
  if(member)Object.assign(options,{agent:member,allAgents:false,requireTrials:true});
  const selectedTargets=new Map();
  const pending=()=>sessionStorage.getItem(key);
  const scopeKey='clawpoolTrialScope.'+owner;
  const clearPending=id=>{
    if(pending()!==id)return;
    sessionStorage.removeItem(key);
    sessionStorage.removeItem(scopeKey);
  };
  // Retain only a request-bound count and digest across a reload. The
  // original names, model configuration and prompt stay out of storage.
  async function targetProof(id,targets){
    const pairs=targets.map(t=>[t.node,t.agent]);
    const bytes=new TextEncoder().encode(JSON.stringify([owner,id,pairs]));
    const digest=await crypto.subtle.digest('SHA-256',bytes);
    return id+'/'+pairs.length+'/'+Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  }
  const trialId=x=>typeof x==='string'&&portalId.test(x);
  const shape=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&
    keys.every(k=>Object.hasOwn(x,k));
  const batchFields=['id','createdAt','items'];
  async function checkBatch(batch,id,previous,submitted=false){
    const fields=submitted&&batch?.duplicate===true?[...batchFields,'duplicate']:batchFields;
    if(!shape(batch,fields)||!trialId(id)||batch.id!==id||!Number.isSafeInteger(batch.createdAt)||
      batch.createdAt<0||batch.createdAt>8.64e15||!Array.isArray(batch.items)||
      batch.items.length<1||batch.items.length>10||
      previous&&(previous.createdAt!==batch.createdAt||previous.items.length!==batch.items.length))throw Error();
    const seen=new Set(),jobs=new Set();
    for(const [i,item] of batch.items.entries()){
      if(!shape(item,['node','agent','jobId','status','matched']))throw Error();
      const {node,agent,jobId,status,matched}=item,expected=previous?.items[i];
      if(!trialId(node)||!trialId(agent)||!validRef(jobId)||seen.has(node+'/'+agent)||jobs.has(jobId)||
        submitted&&!batch.duplicate&&status!=='queued'||
        (status==='succeeded'?typeof matched!=='boolean':
          !['queued','running','review','failed','cancelled'].includes(status)||matched!==null)||
        expected&&(expected.node!==node||expected.agent!==agent||expected.jobId!==jobId))throw Error();
      seen.add(node+'/'+agent);
      jobs.add(jobId);
    }
    // A pending request created by an older dashboard has no stored proof.
    if(pending()===id){
      const proof=sessionStorage.getItem(scopeKey);
      if(proof!==null&&proof!==await targetProof(id,batch.items))throw Error();
    }
  }
  const settingLabels={
    requireAttempts:'成功执行须有轨迹',requireOutbox:'本地回传队列正常',
    requireVersion:'执行机版本与控制端一致',requireBlueprints:'检查全群岗位方案',
    ...(admin?{requirePowerStatus:'电源与 FileVault 状态已上报'}:{})
  };
  const formatTime=t=>t?esc(date(t)):'未发现';
  const scope=()=>nodes.length?`已选 ${nodes.length} 台`:'全部节点';
  function release(){
    generation++;
    events.abort();
    clearTimeout(timer);
    if(download)URL.revokeObjectURL(download);
    selectedTargets.clear();
    report=coverage=verifiedBatch=null;
    dialog.replaceChildren();
  }
  // A hidden or disconnected confirmation must never send on resume. An
  // outstanding POST retains its request key for the read-only receipt flow.
  document.addEventListener('visibilitychange',()=>{if(document.hidden)resetReadiness();},{signal:events.signal});
  window.addEventListener('pagehide',resetReadiness,{signal:events.signal});
  window.addEventListener('offline',resetReadiness,{signal:events.signal});
  dialog.oncancel=e=>{if(writing)e.preventDefault();};
  dialog.onclose=()=>{if(readinessSession===session)resetReadiness();};
  on('Close',()=>{if(!writing)resetReadiness();});
  dialog.showModal();

  function screen(title,html,actions=''){
    clearTimeout(timer);
    error.textContent='';
    body.innerHTML=html;
    foot.innerHTML=actions;
    body.scrollTop=0;
    get('#rdTitle').textContent=title;
    get('#rdTitle').focus({preventScroll:true});
    on('Report',()=>loadReport(options));
    on('Trials',()=>historyView());
    on('Coverage',()=>loadReport(options,true));
    return ++generation;
  }
  function fail(message){
    error.textContent=message;
    error.focus({preventScroll:true});
  }
  const tabs=(trials,details=false)=>`<div class="rdRow rdTabs">
    <div class="rdSwitch">
      <button type="button" id="rdReport" aria-pressed="${!trials&&!details}">检查报告</button>
      <button type="button" id="rdTrials" aria-pressed="${trials}">我的试单</button>
      <button type="button" id="rdCoverage" aria-pressed="${details}">试单覆盖</button>
    </div><button type="button" id="rdRefresh" aria-label="刷新">${icon('refresh')}<span>刷新</span></button></div>`;
  const timeLabel=()=>options.requireTrials?'试单匹配':options.requireAttempts?'成功轨迹':'成功记录';
  const ruleLabel=()=>options.agent?'智能体 '+esc(options.agent):options.allAgents?'全部有效智能体':'每台任一智能体';
  const notes=(title,items)=>items.length?`<div class="rdNote"><strong>${title}</strong><ul>${items.map(x=>`<li>${esc(x)}</li>`).join('')}</ul></div>`:'';
  const rules=()=>Object.entries(settingLabels).filter(([k])=>options[k]).map(([,v])=>v).join(' · ');
  function settings(){
    const mode=options.agent?'one':options.allAgents?'all':'any';
    screen('检查条件',`
      <form id="rdSettings" autocomplete="off">
        <div class="rdBox"><strong>${scope()}</strong><p>${nodes.length?esc(nodes.join('、')):'检查本次读取时的全部设备。可先在节点管理中勾选部分设备。'}</p></div>
        <div class="pair">
          <label>回溯时长（小时）<input type="number" name="hours" required min="1" max="8760" value="${options.hours}"></label>
          <label>每台检查对象<select name="mode">${optionsForMode()}</select></label>
        </div>
        <label id="rdAgentLabel">智能体 ID<input name="agent" maxlength="64" autocapitalize="none" spellcheck="false" placeholder="例如，research" value="${esc(options.agent)}"></label>
        <label class="tick rdTrialRule"><input type="checkbox" name="requireTrials" ${options.requireTrials?'checked':''}>仅认可最近一次标准试单回复匹配</label>
        <p>选中后会检查试单轨迹与回复。修改条件和重新检查均不会发起任务。</p>
        <div class="rdChecks">${Object.entries(settingLabels).map(([key,label])=>`<label class="tick"><input type="checkbox" name="${key}" ${options[key]?'checked':''}>${label}</label>`).join('')}</div>
        <p>全群快照、待核查和岗位方案汇总始终覆盖整个集群。放宽条件后，报告仅反映所选范围。</p>
      </form>`,btn('Back','返回')+'<button type="submit" form="rdSettings" class="primary" id="rdCheck">只读检查</button>');
    function optionsForMode(){return [['all','全部有效智能体'],['any','任一有效智能体'],['one','指定智能体']].map(([v,label])=>option(v,label)).join('');}
    const form=get('#rdSettings'),f=form.elements;
    f.mode.value=mode;
    const sync=()=>{
      f.agent.required=f.mode.value==='one';
      get('#rdAgentLabel').hidden=!f.agent.required;
      if(f.requireTrials.checked)f.requireAttempts.checked=true;
      f.requireAttempts.disabled=f.requireTrials.checked;
    };
    f.mode.onchange=f.requireTrials.onchange=sync;
    sync();
    on('Back',()=>report?drawReport():loadReport(options));
    form.onsubmit=e=>{
      e.preventDefault();
      const agent=f.agent.required?f.agent.value.trim():'';
      if(f.agent.required && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(agent))return fail('请填写有效的智能体 ID。');
      const next={...options,hours:Number(f.hours.value),allAgents:f.mode.value==='all',agent,requireTrials:f.requireTrials.checked};
      for(const k of Object.keys(settingLabels))next[k]=f[k].checked;
      if(next.agent||!next.allAgents)verifiedBatch=null;
      loadReport(next);
    };
  }
  async function loadReport(next,details=false){
    if(!active() || writing)return;
    const ticket=screen('投产检查','<p class="rdEmpty" role="status">正在读取控制端状态…</p>',btn('Trials','我的试单'));
    const params=new URLSearchParams({trialDetails:'1'});
    if(nodes.length)params.set('nodes',nodes.join(','));
    if(sourceBatch)params.set('sourceBatch',sourceBatch);
    for(const [k,v] of Object.entries(next)){
      if(v==='' || (k==='requirePowerStatus' && !admin))continue;
      params.set(k,typeof v==='boolean'?Number(v):v);
    }
    let data,snapshot;
    try {
      data=await request('readiness?'+params);
      if(!valid(ticket))return;
      if(!Array.isArray(data?.nodes) || !Array.isArray(data?.manual) || data.hours!==next.hours ||
        data.agent!==(next.agent||null) || data.requireTrials!==next.requireTrials || data.demo!==pool.demo ||
        (sourceBatch&&data.sourceBatch!==sourceBatch)||
        (nodes.length&&(data.nodes.length!==nodes.length||new Set(data.nodes.map(n=>n.id)).size!==nodes.length||
          data.nodes.some(n=>!nodes.includes(n.id)))))throw Error();
      snapshot=trialCoverage(data,selectedTargets,details?coverage?.position:null);
    }catch(e){
      if(!valid(ticket))return;
      options=next;
      report=coverage=null;
      selectedTargets.clear();
      screen('投产检查','',btn('Settings','检查条件')+btn('Trials','我的试单')+btn('Retry','重试读取','primary'));
      fail(e.status===414?'请求地址过长，请缩小设备筛选范围再检查。':
        e.status?e.message:'无法读取报告，请检查网络和调度器连接。');
      on('Settings',settings);
      on('Retry',()=>loadReport(next,details));
      return;
    }
    options=next;
    selectedTargets.clear();
    index=0;query='';issuesOnly=false;
    report=data;
    coverage=snapshot;
    if(details)drawCoverage();
    else drawReport();
  }
  function downloadReport(){
    if(!report || !active())return;
    const content=JSON.stringify(readinessExport(report,options),null,2)+'\n';
    if(download)URL.revokeObjectURL(download);
    const href=download=URL.createObjectURL(new Blob([content],{type:'application/json;charset=utf-8'}));
    const a=document.createElement('a');
    a.href=href;
    a.download='clawpool-readiness-'+new Date(report.checkedAt).getTime()+'.json';
    dialog.append(a);a.click();a.remove();
    setTimeout(()=>{if(download===href){URL.revokeObjectURL(href);download=null;}},2000);
  }


  const pendingNotice=()=>pending()?`<div class="rdRow rdWarn">
    <strong>上次发送尚未确认，请先查询回执。</strong>${btn('Receipt','查询回执')}</div>`:'';
  const selectionBar=()=>`<span id="rdCount" role="status"></span><div class="tools">${btn('Clear','清空','simple')+btn('Review','核对试单'+icon('next'),'primary',true)}</div>`;
  function updateCount(){
    const count=selectedTargets.size;
    get('#rdCount').textContent=`已选 ${count} / 10 项`;
    get('#rdClear').hidden=!count;
    get('#rdReview').disabled=!count || !!pending();
  }
  function choose(rows,checked){
    if(!active()||pending()||writing||rows.some(row=>!row?.selectable))return;
    error.textContent='';
    const fresh=rows.filter(row=>!selectedTargets.has(row.key));
    if(checked&&selectedTargets.size+fresh.length>10)return fail('每批最多 10 项，请减少勾选或分批操作。');
    for(const row of rows){
      if(checked)selectedTargets.set(row.key,row.target);
      else selectedTargets.delete(row.key);
    }
    updateCount();
  }
  function bindSelection(ticket,back,clear){
    on('Review',()=>{
      if(valid(ticket)&&selectedTargets.size&&!pending())confirmTrials(body.scrollTop,back);
    });
    on('Clear',()=>{
      if(!valid(ticket))return;
      error.textContent='';
      selectedTargets.clear();
      clear();
      updateCount();
    });
    updateCount();
  }
  function batchNotice(){
    if(!verifiedBatch)return '';
    const rows=verifiedBatch.map(({node,agent})=>coverage.member(node,agent));
    const outside=rows.filter(r=>!r?.agent.eligible).length;
    const matched=rows.filter(r=>r?.group==='passed').length;
    return `<details id="rdBatchScope" class="rdSummary" ${outside?'open':''}>
      <summary>本批目标 · 当前匹配 ${matched}/${rows.length}${outside?' · 未纳入 '+outside:''}</summary>
      <p>报告覆盖本批设备的全部有效成员。这里按本批目标逐项核对最新标准试单，含后来发送的试单。</p>
      <ul>${verifiedBatch.map(({node,agent},i)=>{
        const row=rows[i];
        return `<li>${esc(node)} / ${esc(agent)} · ${!row?'不在当前清单中':!row.agent.eligible?'未纳入 · '+esc(row.agent.reason):row.label}</li>`;
      }).join('')}</ul>
    </details>`;
  }
  function drawCoverage(scroll=0){
    const ticket=screen('试单覆盖',tabs(false,true)+pendingNotice()+batchNotice()+coverage.markup(),selectionBar());
    const live=()=>valid(ticket);
    const paint=coverage.bind({get,live,pending,choose,notice:s=>error.textContent=s,close:resetReadiness});
    on('Refresh',()=>loadReport(options,true));
    get('#rdCoverage').onclick=null;
    on('Report',()=>{if(live())drawReport();});
    on('Receipt',()=>readBatch(pending()));
    bindSelection(ticket,drawCoverage,paint);
    body.scrollTop=scroll;
  }
  function drawReport(scroll=0){
    const r=report,b=r.blueprintSummary;
    const success=r.automaticPass && !r.demo;
    const passed=r.nodes.filter(n=>!n.issues.length).length;
    const agents=r.nodes.flatMap(n=>n.agents),verified=agents.filter(a=>a.latestSuccess).length;
    const counters=[[passed+'/'+r.nodes.length,'节点通过'],[verified+'/'+agents.length,'智能体有记录'],[r.blockers.length,'全群阻断']];
    const ticket=screen('投产检查',tabs(false)+pendingNotice()+`
      <section class="rdHero">
        <div><h3 class="${success?'rdGreen':'rdAmber'}">${icon(success?'check':'events')}${success?'自动检查通过，仍需人工验收':'自动检查未通过'}</h3>
          <p>${scope()} · 近 ${r.hours} 小时 · ${ruleLabel()}</p></div>
        <div class="rdStats">${counters.map(([value,label])=>`<div><b>${value}</b><span>${label}</span></div>`).join('')}</div>
      </section>
      ${batchNotice()}
      <button type="button" id="rdShowCoverage">${coverage.info}${icon('next')}</button>
      <div class="rdRow rdControls">
        <label class="tick"><input type="checkbox" id="rdQuick" ${options.requireTrials?'checked':''}>仅查标准试单</label>
        <div class="tools">${btn('Settings',icon('controls')+'检查条件')+btn('Export','导出脱敏 JSON')}</div>
      </div>
      <details class="rdSummary" ${r.blockers.length?'open':''}>
        <summary>全群检查 · ${r.warnings.length} 条提醒 · 人工验收清单</summary>
        <p>控制端 ${val(r.controllerVersion)} · 快照${esc(r.snapshot)} · 检查时间 ${formatTime(r.checkedAt)}</p>
        <p>待核查任务 ${r.review.jobs} · 运维 ${r.review.operations} · 流程 ${r.review.workflows} · 待审批 ${r.review.approvals}</p>
        <p>全群岗位方案${b?`已关联 ${b.assigned} · 配置偏差 ${b.drift} · 不可用 ${b.unavailable}`:'未提供汇总'}</p>
        <p>检查条件 · ${timeLabel()}${rules()?' · '+rules():''}</p>
        ${notes('全群阻断',r.blockers)}${notes('请留意',r.warnings)}
        <details><summary>人工验收清单（${r.manual.length}）</summary>${notes('',r.manual)}</details>
        <p>导出包含本次报告的全部节点，设备和智能体 ID 将替换为代号，不含名称、任务内容、凭据或远程连接信息。</p>
      </details>
      <div class="rdRow rdFilters"><h3>逐台核对</h3>
        ${r.nodes.length>1?`<div><input id="rdSearch" type="search" placeholder="设备名称或 ID" aria-label="搜索设备名称或 ID" value="${esc(query)}">
          <label class="tick"><input type="checkbox" id="rdIssues" ${issuesOnly?'checked':''}>仅未通过</label></div>`:''}
      </div>
      <p class="rdHelp">${options.requireTrials?'只认可近期最新试单回复匹配的轨迹。':'成功记录不保证回复正确。'}勾选后可试单，每批最多 10 项。</p>
      <div id="rdNodes"></div>`,
      selectionBar());
    get('#rdReport').onclick=null;
    on('Settings',settings);
    on('Export',downloadReport);
    on('Coverage',()=>{if(valid(ticket))drawCoverage();});
    on('ShowCoverage',()=>{if(valid(ticket))drawCoverage();});
    on('Receipt',()=>readBatch(pending()));
    on('Refresh',()=>loadReport(options));
    get('#rdQuick').onchange=e=>loadReport({...options,requireTrials:e.target.checked,requireAttempts:true});
    const list=get('#rdNodes');
    bindSelection(ticket,drawReport,()=>{
      for(const box of list.querySelectorAll('input'))box.checked=false;
    });
    const filter=()=>{
      query=get('#rdSearch').value;
      issuesOnly=get('#rdIssues').checked;
      index=0;
      showPage();
    };
    if(get('#rdSearch')){get('#rdSearch').oninput=filter;get('#rdIssues').onchange=filter;}
    function showPage(){
      const matches=r.nodes.filter(n=>(!issuesOnly || n.issues.length) &&
        (n.id+' '+(findNode(n.id)?.name||'')).toLowerCase().includes(query.trim().toLowerCase()));
      const size=10,pages=Math.ceil(matches.length/size);
      list.innerHTML=matches.slice(index*size,index*size+size).map(nodeCard).join('')+
        (pages>1?`<div class="rdRow rdPager">${btn('Prev','上一页','',!index)} 第 ${index+1} / ${pages} 页 ${btn('Next','下一页','',index+1>=pages)}</div>`:'')+
        (matches.length?'':`<p class="rdEmpty">${r.nodes.length?'暂无符合筛选条件的节点':'尚无设备，请先在节点管理完成接入并等待首次心跳。'}</p>`);
      const step=delta=>{
        index+=delta;showPage();
        list.querySelector('summary').focus();
      };
      on('Prev',()=>step(-1));on('Next',()=>step(1));
    }
    function nodeCard(n,i){
      const name=findNode(n.id)?.name;
      const count=n.agents.filter(a=>a.latestSuccess).length;
      const message=n.issues.length?'待处理 '+n.issues.length+' 项':'通过';
      const extra=[
        n.slots?'并发 '+n.slots+(n.busy?'（满载）':''):'',
        n.nodeConfigBackups!=null?'配置备份 '+n.nodeConfigBackups:'',
        admin && n.rustDesk?'RustDesk '+n.rustDesk:'',
        options.requireOutbox?n.outbox?`待回传 ${n.outbox.pending} · 累计过期 ${n.outbox.expired}`:'回传队列未知':'',
        options.requirePowerStatus?'电源与加密状态'+(n.powerStatusKnown?'已上报':'未知'):''
      ].filter(Boolean).join(' · ');
      const open=scroll?selectedTargets.size && [...selectedTargets.values()].some(t=>t.node===n.id):!i;
      return `<details class="rdNode" ${open?'open':''}>
        <summary>
          <span class="rdNodeName">${icon('server')}<span>${esc(name || n.id)}${name?`<small>${esc(n.id)}</small>`:''}</span></span>
          <span class="rdNodeState ${n.issues.length?'rdAmber':'rdGreen'}">${message}</span>
        </summary>
        <div class="rdInfo">
          <p>${n.online?'在线':'离线'} · Worker ${val(n.workerVersion)} · OpenClaw ${val(n.openClawVersion)}</p>
          ${extra?`<p>${esc(extra)}</p>`:''}
          ${n.issues.length?`<p class="rdAmber">${esc(n.issues.join(' · '))}</p>`:''}
          ${!n.trialReady?'<p>当前无法试单，请先核对就绪状态、授权与回传队列。</p>':''}
        </div>
        ${n.agents.length?`<div class="rdRow rdAgentHead"><span>有效智能体 · ${count}/${n.agents.length} 有记录</span><span>最近${timeLabel()}</span></div>`:''}
        ${[...n.agents].sort((a,b)=>Number(!!a.latestSuccess)-Number(!!b.latestSuccess)).map(a=>`<label class="rdAgent">
            <input type="checkbox" data-node="${esc(n.id)}" data-agent="${esc(a.id)}" aria-label="准备 ${esc(n.id)} 的 ${esc(a.id)} 试单"
              ${selectedTargets.has(n.id+'/'+a.id)?'checked':''} ${!coverage.member(n.id,a.id).selectable || pending()?'disabled':''}>
            <b>${esc(a.id)}</b><span class="${a.latestSuccess?'rdGreen':'rdAmber'}">${a.latestSuccess?formatTime(a.latestSuccess):'暂无记录'}
              <small data-trial="${coverage.member(n.id,a.id).group}">试单${coverage.member(n.id,a.id).label}</small></span></label>`).join('')}
      </details>`;
    }
    list.onchange=e=>{
      const input=e.target;
      if(!valid(ticket) || !input.matches('input[data-agent]'))return;
      const {node,agent}=input.dataset,id=node+'/'+agent;
      choose([coverage.member(node,agent)],input.checked);
      input.checked=selectedTargets.has(id);
    };
    showPage();
    body.scrollTop=scroll;
  }
  function confirmTrials(scroll,back){
    const targets=[...selectedTargets.values()];
    if(targets.some(t=>!coverage.member(t.node,t.agent)?.selectable))return fail('目标已变化，请刷新检查报告。');
    const ticket=screen('核对试单',`
      <div class="rdWarn"><strong>${report.demo?'模拟发送 · 不会调用真实模型':'将调用目标模型，可能产生费用'}</strong>
        <p>共 ${targets.length} 项。每个目标各执行一次，最长 120 秒，失败不重派，排队满 10 分钟自动取消。</p>
      </div>
      <div class="rdBox"><strong>固定指令</strong><p>只回复 CLAWPOOL_OK，不要调用工具或修改任何数据。</p>
        <p>请提前限制工具权限。仅凭文字指令无法保证工具隔离。</p></div>
      <h3>本次目标</h3>
      <ol class="rdTargets">${targets.map(t=>{
        const row=coverage.member(t.node,t.agent);
        return `<li><span class="rdTargetId">${esc(t.node)} / <strong>${esc(t.agent)}</strong></span>
          <p>模型 ${val(row.agent.model)} · 试单${row.label}${row.agent.availability==='busy'?' · 繁忙，可能排队':''}</p></li>`;
      }).join('')}</ol>
      <label class="tick rdConsent"><input type="checkbox" id="rdConsent" autocomplete="off">${report.demo?'已核对目标，确认模拟发送':'已核对目标与权限，同意消耗模型额度并发送'}</label>`,
      btn('Back','返回修改')+btn('Send','确认发送 '+targets.length+' 项','primary',true));
    on('Back',()=>{if(!writing&&valid(ticket))back(scroll);});
    const consent=get('#rdConsent');
    consent.onchange=()=>get('#rdSend').disabled=!consent.checked || writing;
    on('Send',async()=>{
      if(!valid(ticket) || writing || !consent.checked || pending())return;
      let id;
      writing=true;
      try{
        id=crypto.randomUUID();
        const proof=await targetProof(id,targets);
        if(!valid(ticket))return;
        if(!consent.checked||pending()){writing=false;return;}
        sessionStorage.setItem(scopeKey,proof);
        sessionStorage.setItem(key,id);
      }catch{
        writing=false;
        if(valid(ticket))fail('发送需要 HTTPS 或本机回环地址和浏览器会话存储。请检查后再试。');
        return;
      }
      for(const ctrl of dialog.querySelectorAll('button,input'))ctrl.disabled=true;
      get('#rdSend').textContent='正在发送…';
      let result,err;
      try{
        result=await request('trials',{targets,confirm:true},id);
        if(!valid(ticket))return;
        await checkBatch(result,id,null,true);
      }catch(e){err=e;}
      if(!valid(ticket))return;
      writing=false;
      get('#rdClose').disabled=false;
      selectedTargets.clear();
      if(!err && result.items.length===targets.length &&
        result.items.every((x,i)=>x.node===targets[i].node && x.agent===targets[i].agent)){
        clearPending(id);
        cursors=[null];
        showBatch(result);
        refresh(false);
      }else if([400,403,409,429].includes(err?.status)){
        clearPending(id);
        screen('未能发送','<p>本批没有新增试单，请刷新检查报告或查看我的试单。</p>',btn('Trials','我的试单')+btn('Report','重新检查','primary'));
        fail(err.message);
      }else receiptError(id);
    });
  }


  // No automatic resubmission. A lost POST may have completed on the server.
  function receiptError(id,missing=false,previous){
    const isPending=pending()===id;
    screen(isPending?'试单待确认':'读取试单失败',`
      <div class="rdBox"><strong>请求号</strong><p>${esc(id)}</p></div>
      <p>请检查连接后查询回执。查询不会重新发送试单。</p>
      ${isPending && missing?`<div class="rdWarn"><p>服务器暂未查到记录，请稍后重查并核对「我的试单」。过早解除提醒可能造成重复发送。</p>
        <label class="tick"><input type="checkbox" id="rdAcknowledge">我已核对记录，了解重复发送风险</label>
        ${btn('Forget','清除此提醒','',true)}</div>`:''}`,
      btn('Trials','我的试单')+btn('Receipt','查询回执','primary'));
    on('Receipt',()=>readBatch(id,previous));
    if(get('#rdAcknowledge')){
      get('#rdAcknowledge').onchange=e=>get('#rdForget').disabled=!e.target.checked;
      on('Forget',()=>{clearPending(id);loadReport(options);});
    }
    fail(isPending?'暂时无法确认是否已发送，请勿重复提交。':'未能读取此批次，请核对账号与连接。');
  }
  const inProgress=x=>['queued','running'].includes(x.status);
  function summary(items){
    const matched=items.filter(x=>x.matched===true).length,waiting=items.filter(inProgress).length;
    const review=items.filter(x=>x.status==='review').length,other=items.length-matched-waiting-review;
    return `${items.length} 项 · ${matched} 匹配`+(waiting?' · '+waiting+' 未完成':'')+
      (review?' · '+review+' 待核查':'')+(other?' · '+other+' 未通过':'');
  }
  let cursors=[null];
  async function historyView(cursor=[null]){
    if(!active())return;
    const ticket=screen('投产检查','<p class="rdEmpty" role="status">正在读取我的试单…</p>',btn('Report','检查报告'));
    const before=cursor.at(-1);
    let data;
    try{
      data=await request('trials'+(before?'?before='+before:''));
      if(!valid(ticket))return;
      if(!shape(data,['items','nextBefore'])||!Array.isArray(data.items)||data.items.length>20||
        data.nextBefore!==null&&(!Number.isSafeInteger(data.nextBefore)||data.nextBefore<=0||
          before&&data.nextBefore>=before||data.items.length!==20))throw Error();
      const seen=new Set(),jobs=new Set();
      for(const batch of data.items){
        await checkBatch(batch,batch?.id);
        if(seen.has(batch.id))throw Error();
        seen.add(batch.id);
        for(const item of batch.items){
          if(jobs.has(item.jobId))throw Error();
          jobs.add(item.jobId);
        }
      }
    }catch{
      if(!valid(ticket))return;
      screen('我的试单',pendingNotice(),btn('Report','检查报告')+btn('Retry','重试读取','primary'));
      fail('无法读取试单列表，请检查网络和调度器连接。');
      on('Retry',()=>historyView(cursor));
      on('Receipt',()=>readBatch(pending()));
      return;
    }
    if(!valid(ticket))return;
    cursors=cursor;
    for(const item of data.items)clearPending(item.id);
    screen('投产检查',tabs(true)+pendingNotice()+`
      <p class="rdHelp">此处展示本人发送的全部批次，不受节点筛选限制。打开批次即可跟踪进度。</p>
      <div class="rdHistory">${data.items.map(b=>`<button type="button" data-batch="${esc(b.id)}">
        <span><strong>${formatTime(b.createdAt)}</strong><small>${esc(b.items[0].node)} / ${esc(b.items[0].agent)}${b.items.length>1?' 等':''} · ${esc(b.id.slice(0,8))}</small></span>
        <span>${summary(b.items)}</span>${icon('next')}</button>`).join('') ||
          '<p class="rdEmpty">暂无试单。可从检查报告选择智能体，核对后另行确认发送。</p>'}</div>`,
      cursor.length>1 || data.nextBefore?btn('Prev','上一页','',cursor.length===1)+'第 '+cursor.length+' 页'+btn('Next','下一页','',!data.nextBefore):'');
    on('Receipt',()=>readBatch(pending()));
    on('Refresh',()=>historyView(cursor));
    on('Next',()=>historyView([...cursor,data.nextBefore]));
    on('Prev',()=>historyView(cursor.slice(0,-1)));
    for(const [i,row] of dialog.querySelectorAll('[data-batch]').entries()){
      const batch=data.items[i];
      row.onclick=()=>readBatch(batch.id,batch);
    }
  }
  async function readBatch(id,previous){
    if(!active() || !id)return;
    const ticket=screen('试单详情','<p class="rdEmpty" role="status">正在查询回执…</p>',btn('Trials','我的试单'));
    let data;
    try{
      data=await request('trials/'+encodeURIComponent(id));
      if(!valid(ticket))return;
      await checkBatch(data,id,previous);
    }catch(e){
      if(valid(ticket))receiptError(id,e.status===404,previous);
      return;
    }
    if(!valid(ticket))return;
    clearPending(id);
    showBatch(data);
  }
  function showBatch(batch){
    const ticket=screen('试单详情',`
      <div class="rdRow rdTabs">${btn('Trials','‹ 我的试单','simple')+btn('Refresh',icon('refresh')+'刷新')}</div>
      <div class="rdBox"><strong id="rdProgress" role="status"></strong>
        <p>${formatTime(batch.createdAt)} · 请求号 ${esc(batch.id)}</p><p id="rdTracking"></p></div>
      ${batch.items.map((x,i)=>`<section class="rdTrial">
        <div class="rdRow"><strong>${esc(x.node)} / ${esc(x.agent)}</strong>${button('job',x.jobId,'任务详情','simple')}</div>
        <div class="rdRow" id="rdState${i}"></div>
      </section>`).join('')}
      <p class="rdHelp">仅去除首尾空白后恰为 CLAWPOOL_OK 才算匹配。复查将检查本批设备的全部有效成员，按近 ${options.hours} 小时的最新标准试单核对，同时标出本批目标。复查不会发送任务。</p>`,
      btn('Report','检查报告')+btn('Verify','复查标准试单','primary'));
    on('Verify',()=>{
      if(!valid(ticket))return;
      // An explicit switch to an earlier trial uses its own target set.
      sourceBatch='';
      verifiedBatch=batch.items.map(({node,agent})=>({node,agent}));
      nodes=[...new Set(verifiedBatch.map(t=>t.node))];
      loadReport({...options,agent:'',allAgents:true,requireTrials:true,requireAttempts:true});
    });
    on('Trials',()=>historyView(cursors));
    on('Refresh',poll);
    let reading=false;
    function update(data){
      get('#rdProgress').textContent=summary(data.items);
      data.items.forEach((x,i)=>{
        get('#rdState'+i).innerHTML=pill(x.status)+(x.status==='succeeded'?
          x.matched?'<strong class="rdGreen">标准回复匹配</strong>':'<strong class="rdAmber">回复不匹配</strong>':
          x.status==='review'?'<span>结果不确定，请核查执行轨迹</span>':'');
      });
      const wait=data.items.some(inProgress);
      get('#rdTracking').textContent=wait?'本页每 5 秒自动更新，离开后可从我的试单继续查看。':
        data.items.some(x=>x.status==='review')?'仍有结果待核查。请先核对原任务，处理后点击刷新。':'本批已结束。';
      if(wait)timer=setTimeout(poll,5000);
    }
    async function poll(){
      if(!valid(ticket) || reading)return;
      clearTimeout(timer);
      if(document.hidden){timer=setTimeout(poll,5000);return;}
      reading=true;
      try{
        const data=await request('trials/'+encodeURIComponent(batch.id));
        if(!valid(ticket))return;
        await checkBatch(data,batch.id,batch);
        if(!valid(ticket))return;
        error.textContent='';
        update(data);
      }catch{
        if(!valid(ticket))return;
        error.textContent='刷新失败，当前显示上次读取的进度。请恢复连接后点击刷新。';
        get('#rdTracking').textContent='已暂停自动更新。';
      }finally{reading=false;}
    }
    update(batch);
  }

  if(nodes.length>100){
    screen('投产检查','<p class="rdEmpty">最多可指定 100 台设备，请关闭后重新选择。清空选择可直接检查全部节点。</p>',btn('Trials','我的试单'));
  }else loadReport(options,showCoverage);
}
