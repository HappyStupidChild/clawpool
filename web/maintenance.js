'use strict';

let maintenanceSession=null;
function resetMaintenance(){
  const session=maintenanceSession;
  maintenanceSession=null;
  session?.dispose();
}

function openMaintenance(ids){
  if(!pool||!canOperate()||page!=='nodes'||maintenanceSession)return;
  const targets=new Set(ids);
  if(!ids.length||ids.length>50||targets.size!==ids.length)return toast('请选择 1 至 50 台不同的设备。');
  // The selection and actor are fixed for this dialog, independent of the
  // node list polling and any filters that hide part of a batch.
  const owner=pool.user.id,access=role(),single=deviceId;
  const visible=new Set(filteredNodes().map(n=>n.id));
  const hidden=single?0:ids.filter(id=>!visible.has(id)).length;
  const dialog=document.createElement('dialog');
  dialog.id='maintenanceDialog';
  dialog.setAttribute('aria-labelledby','mtTitle');
  dialog.innerHTML=`<div class="dialogHead">
      <div class="mtHeading"><span>${icon('events')}</span><div>
        <h2 id="mtTitle" tabindex="-1">维护检查 <small>${pool.demo?'模拟环境 · ':''}已选 ${ids.length} 台</small></h2>
        <p>暂停接单，等待已有任务完成</p>
      </div></div>
      <button type="button" id="mtRefresh">${icon('refresh')}刷新</button>
      <button type="button" id="mtClose" class="simple" aria-label="关闭维护检查">${icon('x')}</button>
    </div>
    <div id="mtBody" tabindex="0" role="region" aria-labelledby="mtTitle"></div>
    <div id="mtFoot">
      <span id="mtStatus" role="status"></span>
      <label id="mtCheck" class="tick" hidden><input id="mtConsent" type="checkbox">
        我已核对这 ${ids.length} 台设备及暂停影响</label>
      <div class="mtActions">
        <button id="mtBack" type="button">返回</button>
        <button id="mtPause" type="button" class="primary" hidden disabled>${icon('pause')}暂停并跟踪</button>
      </div>
    </div>`;
  document.body.append(dialog);
  const get=id=>dialog.querySelector('#mt'+id);
  const body=get('Body'),status=get('Status'),check=get('Check'),consent=get('Consent'),pause=get('Pause');
  const reload=get('Refresh'),back=get('Back'),close=get('Close');
  let timer,loading=false,writing=false,tracking=false,generation=0,confirmation=null,receipt='';
  let cleared=null;
  const session=maintenanceSession={state,dispose(){
    clearTimeout(timer);
    document.removeEventListener('visibilitychange',visibility);
    window.removeEventListener('offline',offline);
    dialog.close();
    dialog.replaceChildren();
    dialog.remove();
  }};
  const active=()=>maintenanceSession===session&&dialog.open&&pool?.user.id===owner&&
    access===role()&&canOperate()&&page==='nodes'&&single===deviceId;
  const phases={needsPause:'未暂停',waiting:'等新心跳',running:'执行中',delivery:'检查回传',
    offline:'离线',review:'需核查',unknown:'未确认',drained:'已排空'};
  const kinds={queued:'排队任务',pending:'待审请求',schedule:'定时计划'};
  const outcomes={pinned:'指定设备',uncovered:'无替补',busy:'替补繁忙',covered:'可接手'};
  const count=value=>value==null?'未知':value.toLocaleString('zh-CN');
  const stat=(label,value,key)=>`<div data-stat="${key}"><b>${value}</b><span>${label}</span></div>`;
  const total=s=>s.queued+s.pending+s.schedules;

  // A state poll can invalidate a prior all-clear, never establish one. Only
  // use polls started after the report was shown, including network failures.
  function state(ticket,received){
    if(!cleared||ticket<=cleared.version||!active()||loading||writing)return;
    if(!received)return failure('控制端连接异常','无法核对最新状态，请重新检查后再执行运维。');
    if(!(pool.now>cleared.now))return;
    if(ids.some(id=>{
      const n=findNode(id);
      return !n||!n.paused||!n.online||n.active||n.maintenance||
        !n.delivery||n.delivery.fault||n.delivery.blocked||n.delivery.pending;
    }))failure('设备状态已变化','上次排空结论已失效，请重新检查所选设备。');
  }

  function node(n,now){
    const name=n.name&&n.name!==n.id?n.name:'';
    const seen=n.lastSeen>0&&n.lastSeen<=now?elapsedLabel(now,n.lastSeen):'时间未知';
    const detail=(label,value)=>`<span>${label} <strong>${count(value)}</strong></span>`;
    return `<article class="mtNode" data-node="${esc(n.id)}" data-phase="${esc(n.phase)}">
      <div class="mtLine">
        <strong>${esc(name||n.id)}</strong>
        <span class="mtPhase"><i class="dot"></i>${phases[n.phase]}</span>
      </div>
      <small>${name?esc(n.id)+' · ':''}${n.paused?'已暂停':'未暂停'} · ${n.online?'在线':'离线'}
        <span title="${n.lastSeen?esc(date(n.lastSeen)):''}"> · 心跳距今 ${esc(seen)}</span></small>
      <div class="mtMeasures">
        ${detail('调度器',n.active)}${detail('本机',n.workerRunning)}
        ${detail('待回传',n.pending)}${detail('待核查',n.review)}
      </div>
      <p>${esc(n.reason)}</p>
    </article>`;
  }
  function job(item){
    const route=[item.tag&&'标签 '+item.tag,item.skill&&'技能 '+item.skill,item.desktop&&'独占桌面'].filter(Boolean);
    const details=item.status==='pinned'?'仅限 '+item.pin:item.status==='covered'?'候选 '+item.candidate:
      item.status==='busy'?item.alternatives+' 台匹配，暂无空闲':'其他设备暂不匹配';
    return `<article class="mtJob" data-job="${esc(item.id)}" data-kind="${esc(item.kind)}" data-status="${esc(item.status)}">
      <div><strong>${kinds[item.kind]}</strong>
        <small>${esc(item.id)}</small>${item.nextAt?`<small>下次 ${esc(date(item.nextAt))}</small>`:''}</div>
      <div><strong>${item.byRole?'岗位':'智能体'} · ${esc(item.agent)}</strong>
        ${route.length?`<small>${esc(route.join(' · '))}</small>`:''}</div>
      <span class="mtOutcome">${outcomes[item.status]}</span>
      <div>${esc(details)}${item.status==='covered'?`<small>匹配 ${count(item.alternatives)} 台，含繁忙设备</small>`:''}</div>
    </article>`;
  }
  function impact({summary:s,items,restricted=0}){
    const accessible=total(s)-restricted;
    const truncated=accessible>items.length;
    return `<section id="mtImpact">
      <div class="mtLine">
        <h3>暂停后的接手估算</h3>
        <span>排队 ${count(s.queued)} · 待审批 ${count(s.pending)} · 定时计划 ${count(s.schedules)}</span>
      </div>
      <div id="mtOutcomes">${Object.entries(outcomes).map(([key,label])=>stat(label,count(s[key]),key)).join('')}</div>
      <p>逐项检查所选设备以外的替补，不保证能同时接手。指定设备的任务无法自动转移。</p>
      ${restricted?`<p id="mtRestricted">有 ${count(restricted)} 项其他用户的定时计划仅计入汇总，详情由计划所有人或管理员查看。</p>`:''}
      ${truncated?`<p class="mtWarn">可查看的明细共 ${count(accessible)} 项，仅列出前 ${items.length} 项，优先展示指定设备和无替补的记录。</p>`:''}
      ${items.length?`<div id="mtJobs">${items.map(job).join('')}</div>`:
        restricted?'':'<p class="mtQuiet">当前没有匹配的排队任务、待审批请求或定时计划。</p>'}
    </section>`;
  }
  function report(data,resumed){
    const {summary:s,impact:i,nodes,now}=data;
    const all=s.paused===s.total,drained=s.drained===s.total;
    const unknown=nodes.filter(n=>n.pending===null).length;
    const blocked=!all&&!data.confirmation;
    const notice=blocked?'存在冲突的运维操作，暂不能整批暂停。请先核查运维记录。':
      resumed?'所选设备已不再全部暂停，自动跟踪已停止。请重新核对后再操作。':'';
    const keyMessage=drained?'所选设备已排空':'正在等待设备排空';
    const hint=drained?'本次检查仅覆盖 ClawPool 的工作。执行运维前请手动刷新核对。':
      '每 5 秒自动检查。需要暂停后新的心跳、任务及回传清空、没有待核查事项。';
    return `<div id="mtReport">
      ${all?`<div id="mtTracking" data-drained="${drained}">
        <strong>${icon(drained?'check':'clock')}${keyMessage}</strong><p>${esc(hint)}</p>
      </div>`:''}
      ${notice?`<p class="mtWarn">${esc(notice)}</p>`:''}
      ${hidden?`<p class="mtWarn">选择包含筛选后隐藏的 ${hidden} 台设备，请核对下方完整清单。</p>`:''}
      <div id="mtSummary">
        ${stat('已暂停',s.paused+' / '+s.total,'paused')+stat('已排空',s.drained,'drained')+
          stat('执行中',s.running,'running')+stat('待回传',unknown===s.total?'未知':count(s.pending)+(unknown?'*':''),'pending')+
          stat('待核查',s.review,'review')}
      </div>
      <p class="mtExplain">执行中按调度器统计，待核查含任务与运维。${unknown?`<b>* ${unknown} 台回传状态未知，未计入合计。</b>`:''}</p>
      <div class="mtLine mtSection">
        <h3>设备排空状态</h3>
        <button type="button" class="simple" id="mtJump">查看接手估算 · ${count(total(i.summary))} 项 ${icon('next')}</button>
      </div>
      <div id="mtNodes">${nodes.map(n=>node(n,now)).join('')}</div>
      ${impact(i)}
      <p class="mtEnd">暂停不会中断执行中的任务，也不会触发关机、重启或自动恢复。需要恢复时请回到节点管理，选择「恢复接单」。</p>
    </div>`;
  }

  function failure(title,message){
    clearTimeout(timer);
    cleared=null;
    tracking=false;
    confirmation=null;
    status.textContent='';
    pause.hidden=check.hidden=reload.hidden=true;
    body.innerHTML=`<div id="mtError" role="alert" tabindex="-1">
      <h3>${esc(title)}</h3><p>${esc(message)}</p>
      <p>本次选择 · ${esc(ids.join('、'))}</p>
      <button id="mtRetry" type="button">重新检查</button>
    </div>`;
    get('Retry').onclick=()=>read();
    get('Error').focus();
  }
  function visibility(){
    clearTimeout(timer);
    if(!active())return;
    if(document.hidden){
      consent.checked=false;
      pause.disabled=true;
    }else if(!writing&&(loading||tracking||get('Tracking'))){
      loading=false;
      void read();
    }
  }
  function offline(){
    if(!active()||writing||(!loading&&!get('Report')))return;
    generation++;
    loading=reload.disabled=false;
    failure('网络已断开','无法确认设备的最新状态，请检查网络后重新检查。');
  }
  function validate(data){
    const exact=values=>Array.isArray(values)&&values.length===ids.length&&
      new Set(values).size===ids.length&&values.every(id=>targets.has(id));
    const s=data?.summary;
    if(!s||!exact(data.ids)||!exact(data.nodes?.map(n=>n.id))||!Number.isFinite(data.now)||
        data.demo!==!!pool.demo||s.total!==ids.length||s.paused!==data.nodes.filter(n=>n.paused).length||
        s.drained!==data.nodes.filter(n=>n.phase==='drained').length||
        data.nodes.some(n=>!Object.hasOwn(phases,n.phase))||
        (data.confirmation!==null&&typeof data.confirmation!=='string'))throw Error();
  }
  async function read(automatic=false){
    if(!active()||writing||loading)return;
    clearTimeout(timer);
    const ticket=++generation,wasPaused=tracking||!!get('Tracking');
    cleared=null;
    loading=reload.disabled=pause.disabled=true;
    confirmation=null;
    consent.checked=false;
    if(!automatic){
      pause.hidden=check.hidden=true;
      status.textContent='正在检查…';
      body.innerHTML='<p class="mtQuiet">正在核对设备和任务…</p>';
    }
    try{
      const data=await request('nodes/maintenance/preview',{ids});
      if(!active()||ticket!==generation)return;
      validate(data);
      const {summary:s}=data,all=s.paused===s.total;
      const html=report(data,wasPaused&&!all);
      const top=body.scrollTop,focus=get('Jump')===document.activeElement;
      body.innerHTML=html;
      body.scrollTop=automatic?top:0;
      if(focus)get('Jump').focus({preventScroll:true});
      get('Jump').onclick=()=>{
        const section=get('Impact');
        section.tabIndex=-1;
        section.focus({preventScroll:true});
        section.scrollIntoView({block:'start'});
      };
      reload.hidden=false;
      tracking=all&&s.drained<s.total;
      if(all&&!tracking)cleared={now:data.now,version};
      if(!all)confirmation=data.confirmation;
      pause.hidden=check.hidden=!confirmation;
      status.textContent=[all&&receipt,clock(data.now)+' 检查'].filter(Boolean).join(' · ');
      if(tracking&&!document.hidden)timer=setTimeout(()=>read(true),5000);
      receipt='';
    }catch(error){
      if(!active()||ticket!==generation)return;
      failure(receipt?'已确认暂停，排空状态待核对':'维护状态待核对',
        error.status?error.message:'未收到最新状态。请检查网络后重新检查，本页不会自动重复暂停。');
    }finally{
      if(ticket===generation)loading=reload.disabled=false;
    }
  }
  // This button is the sole write. A lost reply, changed selection, or stale
  // snapshot is resolved only by a new preview and a fresh user confirmation.
  async function apply(){
    if(!active()||loading||writing||!consent.checked||!confirmation||document.hidden)return;
    const value=confirmation;
    confirmation=null;
    writing=pause.disabled=close.disabled=back.disabled=consent.disabled=reload.disabled=true;
    status.textContent='正在确认暂停…';
    let problem;
    try{
      const outcome=await request('nodes/maintenance/confirm-pause',{ids,confirmation:value,confirm:true});
      if(!active())return;
      if(!Number.isInteger(outcome?.changed)||!Number.isInteger(outcome.unchanged)||
         outcome.changed+outcome.unchanged!==ids.length)throw Error();
      receipt=outcome.changed+' 台已暂停'+(outcome.unchanged?'，另有 '+outcome.unchanged+' 台原已暂停':'');
    }catch(error){problem=error;}
    finally{
      writing=close.disabled=back.disabled=consent.disabled=reload.disabled=false;
      consent.checked=false;
    }
    if(!active())return;
    if(problem){
      const known=[400,403,404,409].includes(problem.status);
      failure(known?'未执行本次暂停':'暂停结果待核实',
        known?problem.message:'未收到暂停确认，操作可能已经生效。请重新检查所选设备，不会自动重复提交。');
      return;
    }
    tracking=true;
    void refresh(false);
    await read();
  }
  document.addEventListener('visibilitychange',visibility);
  window.addEventListener('offline',offline);
  close.onclick=back.onclick=resetMaintenance;
  dialog.oncancel=e=>{if(writing)e.preventDefault();};
  dialog.onclose=()=>{if(maintenanceSession===session)resetMaintenance();};
  consent.onchange=()=>{pause.disabled=!consent.checked||!confirmation||writing||loading;};
  pause.onclick=apply;
  reload.onclick=()=>read();
  dialog.showModal();
  get('Title').focus();
  void read();
}
