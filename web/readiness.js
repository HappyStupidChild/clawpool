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

function openReadiness(nodes=[],member=''){
  if(!pool || page!=='nodes' || !canOperate() || readinessSession?.dialog.open)return;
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
  const owner=pool.user.id,admin=isAdmin(),key='clawpoolTrial.'+owner;
  const get=s=>dialog.querySelector(s);
  const body=get('.rdBody'),foot=get('.rdFoot'),error=get('#rdError');
  const btn=(name,label,style='',disabled=false)=>`<button type="button" id="rd${name}" class="${style}" ${disabled?'disabled':''}>${label}</button>`;
  const on=(name,fn)=>{const b=get('#rd'+name);if(b)b.onclick=fn;};
  const session=readinessSession={dialog,release};
  const active=()=>readinessSession===session && dialog.open && pool && pool.user.id===owner && canOperate() && admin===isAdmin();
  const valid=ticket=>active() && generation===ticket;
  let generation=0,timer,download,writing=false,report=null,index=0,query='',issuesOnly=false;
  let options={hours:24,allAgents:true,agent:'',requireAttempts:true,requireOutbox:true,
    requireVersion:true,requirePowerStatus:false,requireBlueprints:false,requireTrials:false};
  if(member)Object.assign(options,{agent:member,allAgents:false,requireTrials:true});
  const selectedTargets=new Map();
  const pending=()=>sessionStorage.getItem(key);
  const clearPending=id=>{if(pending()===id)sessionStorage.removeItem(key);};
  const settingLabels={
    requireAttempts:'成功执行须有轨迹',requireOutbox:'本地回传队列正常',
    requireVersion:'执行机版本与控制端一致',requireBlueprints:'检查全群岗位方案',
    ...(admin?{requirePowerStatus:'电源与 FileVault 状态已上报'}:{})
  };
  const formatTime=t=>t?esc(date(t)):'未发现';
  const scope=nodes.length?`已选 ${nodes.length} 台`:'全部节点';
  function release(){
    generation++;
    clearTimeout(timer);
    if(download)URL.revokeObjectURL(download);
    selectedTargets.clear();
    report=null;
    dialog.replaceChildren();
  }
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
    return ++generation;
  }
  function fail(message){
    error.textContent=message;
    error.focus({preventScroll:true});
  }
  const tabs=trials=>`<div class="rdRow rdTabs">
    <div class="rdSwitch">
      <button type="button" id="rdReport" aria-pressed="${!trials}">检查报告</button>
      <button type="button" id="rdTrials" aria-pressed="${trials}">我的试单</button>
    </div>${btn('Refresh',icon('refresh')+'刷新')}</div>`;
  const timeLabel=()=>options.requireTrials?'试单匹配':options.requireAttempts?'成功轨迹':'成功记录';
  const ruleLabel=()=>options.agent?'智能体 '+esc(options.agent):options.allAgents?'全部有效智能体':'每台任一智能体';
  const notes=(title,items)=>items.length?`<div class="rdNote"><strong>${title}</strong><ul>${items.map(x=>`<li>${esc(x)}</li>`).join('')}</ul></div>`:'';
  const rules=()=>Object.entries(settingLabels).filter(([k])=>options[k]).map(([,v])=>v).join(' · ');
  function settings(){
    const mode=options.agent?'one':options.allAgents?'all':'any';
    screen('检查条件',`
      <form id="rdSettings" autocomplete="off">
        <div class="rdBox"><strong>${scope}</strong><p>${nodes.length?esc(nodes.join('、')):'检查本次读取时的全部设备。可先在节点管理中勾选部分设备。'}</p></div>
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
      loadReport(next);
    };
  }
  async function loadReport(next){
    if(!active() || writing)return;
    const ticket=screen('投产检查','<p class="rdEmpty" role="status">正在读取控制端状态…</p>',btn('Trials','我的试单'));
    const params=new URLSearchParams();
    if(nodes.length)params.set('nodes',nodes.join(','));
    for(const [k,v] of Object.entries(next)){
      if(v==='' || (k==='requirePowerStatus' && !admin))continue;
      params.set(k,typeof v==='boolean'?Number(v):v);
    }
    let data;
    try {
      data=await request('readiness?'+params);
      if(!valid(ticket))return;
      if(!Array.isArray(data?.nodes) || !Array.isArray(data?.manual))throw Error();
    }catch(e){
      if(!valid(ticket))return;
      options=next;
      report=null;
      screen('投产检查','',btn('Settings','检查条件')+btn('Trials','我的试单')+btn('Retry','重试读取','primary'));
      fail(e.status?e.message:'无法读取报告，请检查网络和调度器连接。');
      on('Settings',settings);
      on('Retry',()=>loadReport(next));
      return;
    }
    options=next;
    selectedTargets.clear();
    index=0;query='';issuesOnly=false;
    report=data;
    drawReport();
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
  function drawReport(scroll=0){
    const r=report,b=r.blueprintSummary;
    const success=r.automaticPass && !r.demo;
    const passed=r.nodes.filter(n=>!n.issues.length).length;
    const agents=r.nodes.flatMap(n=>n.agents),verified=agents.filter(a=>a.latestSuccess).length;
    const counters=[[passed+'/'+r.nodes.length,'节点通过'],[verified+'/'+agents.length,'智能体有记录'],[r.blockers.length,'全群阻断']];
    const ticket=screen('投产检查',tabs(false)+pendingNotice()+`
      <section class="rdHero">
        <div><h3 class="${success?'rdGreen':'rdAmber'}">${icon(success?'check':'events')}${success?'自动检查通过，仍需人工验收':'自动检查未通过'}</h3>
          <p>${scope} · 近 ${r.hours} 小时 · ${ruleLabel()}</p></div>
        <div class="rdStats">${counters.map(([value,label])=>`<div><b>${value}</b><span>${label}</span></div>`).join('')}</div>
      </section>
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
      `<span id="rdCount" role="status"></span><div class="tools">${btn('Clear','清空','simple')+btn('Review','核对试单'+icon('next'),'primary',true)}</div>`);
    on('Settings',settings);
    on('Export',downloadReport);
    on('Receipt',()=>readBatch(pending()));
    on('Refresh',()=>loadReport(options));
    get('#rdQuick').onchange=e=>loadReport({...options,requireTrials:e.target.checked,requireAttempts:true});
    on('Review',()=>{if(valid(ticket) && selectedTargets.size && !pending())confirmTrials(body.scrollTop);});
    const list=get('#rdNodes');
    function updateCount(){
      const count=selectedTargets.size;
      get('#rdCount').textContent=`已选 ${count} / 10 项`;
      get('#rdClear').hidden=!count;
      get('#rdReview').disabled=!count || !!pending();
    }
    on('Clear',()=>{
      error.textContent='';
      selectedTargets.clear();
      for(const box of list.querySelectorAll('input'))box.checked=false;
      updateCount();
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
              ${selectedTargets.has(n.id+'/'+a.id)?'checked':''} ${!n.trialReady || pending()?'disabled':''}>
            <b>${esc(a.id)}</b><span class="${a.latestSuccess?'rdGreen':'rdAmber'}">${a.latestSuccess?formatTime(a.latestSuccess):'暂无记录'}</span></label>`).join('')}
      </details>`;
    }
    list.onchange=e=>{
      const input=e.target;
      if(!valid(ticket) || !input.matches('input[data-agent]'))return;
      const {node,agent}=input.dataset,id=node+'/'+agent;
      error.textContent='';
      if(!input.checked)selectedTargets.delete(id);
      else if(selectedTargets.size>=10){input.checked=false;fail('每批最多 10 项，请分批操作。');}
      else selectedTargets.set(id,{node,agent});
      updateCount();
    };
    showPage();updateCount();
    body.scrollTop=scroll;
  }
  function confirmTrials(scroll){
    const targets=[...selectedTargets.values()].map(({node,agent})=>({
      node,agent,version:report.nodes.find(n=>n.id===node)?.agents.find(a=>a.id===agent)?.version
    }));
    if(targets.some(t=>!/^[0-9a-f]{64}$/i.test(t.version)))return fail('未获得目标版本，请确认控制端已升级，再刷新报告。');
    const ticket=screen('核对试单',`
      <div class="rdWarn"><strong>${report.demo?'模拟发送 · 不会调用真实模型':'将调用目标模型，可能产生费用'}</strong>
        <p>共 ${targets.length} 项。每个目标各执行一次，最长 120 秒，失败不重派，排队满 10 分钟自动取消。</p>
      </div>
      <div class="rdBox"><strong>固定指令</strong><p>只回复 CLAWPOOL_OK，不要调用工具或修改任何数据。</p>
        <p>请提前限制工具权限。仅凭文字指令无法保证工具隔离。</p></div>
      <h3>本次目标</h3>
      <ol class="rdTargets">${targets.map(t=>`<li>${esc(t.node)} / <strong>${esc(t.agent)}</strong></li>`).join('')}</ol>
      <label class="tick rdConsent"><input type="checkbox" id="rdConsent" autocomplete="off">${report.demo?'已核对目标，确认模拟发送':'已核对目标与权限，同意消耗模型额度并发送'}</label>`,
      btn('Back','返回修改')+btn('Send','确认发送 '+targets.length+' 项','primary',true));
    on('Back',()=>{if(!writing)drawReport(scroll);});
    const consent=get('#rdConsent');
    consent.onchange=()=>get('#rdSend').disabled=!consent.checked || writing;
    on('Send',async()=>{
      if(!valid(ticket) || writing || !consent.checked || pending())return;
      let id;
      try{
        id=crypto.randomUUID();
        sessionStorage.setItem(key,id);
      }catch{return fail('发送需要 HTTPS 或本机回环地址和浏览器会话存储。请检查后再试。');}
      writing=true;
      for(const ctrl of dialog.querySelectorAll('button,input'))ctrl.disabled=true;
      get('#rdSend').textContent='正在发送…';
      let result,err;
      try{
        result=await request('trials',{targets,confirm:true},id);
      }catch(e){err=e;}
      if(!valid(ticket))return;
      writing=false;
      get('#rdClose').disabled=false;
      selectedTargets.clear();
      if(result?.id===id && result.items?.length===targets.length){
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
  function receiptError(id,missing=false){
    const isPending=pending()===id;
    screen(isPending?'试单待确认':'读取试单失败',`
      <div class="rdBox"><strong>请求号</strong><p>${esc(id)}</p></div>
      <p>请检查连接后查询回执。查询不会重新发送试单。</p>
      ${isPending && missing?`<div class="rdWarn"><p>服务器暂未查到记录，请稍后重查并核对「我的试单」。过早解除提醒可能造成重复发送。</p>
        <label class="tick"><input type="checkbox" id="rdAcknowledge">我已核对记录，了解重复发送风险</label>
        ${btn('Forget','清除此提醒','',true)}</div>`:''}`,
      btn('Trials','我的试单')+btn('Receipt','查询回执','primary'));
    on('Receipt',()=>readBatch(id));
    if(get('#rdAcknowledge')){
      get('#rdAcknowledge').onchange=e=>get('#rdForget').disabled=!e.target.checked;
      on('Forget',()=>{clearPending(id);loadReport(options);});
    }
    fail(isPending?'暂时无法确认是否已发送，请勿重复提交。':'未能读取此批次，请核对账号与连接。');
  }
  const inProgress=x=>['queued','running','pending'].includes(x.status);
  function summary(items){
    const matched=items.filter(x=>x.matched===true).length,waiting=items.filter(inProgress).length;
    const other=items.length-matched-waiting;
    return `${items.length} 项 · ${matched} 匹配`+(waiting?' · '+waiting+' 未完成':'')+(other?' · '+other+' 未通过':'');
  }
  let cursors=[null];
  async function historyView(cursor=[null]){
    if(!active())return;
    const ticket=screen('投产检查','<p class="rdEmpty" role="status">正在读取我的试单…</p>',btn('Report','检查报告'));
    const before=cursor.at(-1);
    let data;
    try{
      data=await request('trials'+(before?'?before='+before:''));
      if(!Array.isArray(data.items))throw Error();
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
    for(const row of dialog.querySelectorAll('[data-batch]'))row.onclick=()=>readBatch(row.dataset.batch);
  }
  async function readBatch(id){
    if(!active() || !id)return;
    const ticket=screen('试单详情','<p class="rdEmpty" role="status">正在查询回执…</p>',btn('Trials','我的试单'));
    let data;
    try{
      data=await request('trials/'+encodeURIComponent(id));
      if(data?.id!==id || !data.items?.length)throw Error();
    }catch(e){
      if(valid(ticket))receiptError(id,e.status===404);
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
      <p class="rdHelp">仅去除首尾空白后恰为 CLAWPOOL_OK 才算匹配。重新检查将按${scope}、${ruleLabel()}、近 ${options.hours} 小时核对最新试单，不会发送任务。</p>`,
      btn('Report','检查报告')+btn('Verify','复查标准试单','primary'));
    on('Verify',()=>loadReport({...options,requireTrials:true,requireAttempts:true}));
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
      get('#rdTracking').textContent=wait?'本页每 5 秒自动更新，离开后可从我的试单继续查看。':'本批已结束。';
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
        if(data?.id!==batch.id || data.items?.length!==batch.items.length ||
          data.items.some((item,i)=>item.jobId!==batch.items[i].jobId))throw Error();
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
  }else loadReport(options);
}
