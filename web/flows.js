'use strict';

const flowStates={running:'执行中',review:'待核查',succeeded:'已完成',failed:'失败',cancelled:'已取消'};
const flowStepStates={waiting:'待启动',skipped:'已跳过',missing:'记录缺失'};
const flowActive=w=>w.status==='running'||w.status==='review';
const flowTitle=w=>`<div class="wfIdentity"><strong>${esc(w.name)}</strong>${pill(w.status)}</div>`;
const flowBtn=(id,label,style='')=>`<button type="button" class="${style}" id="wf${id}">${label}</button>`;
const flowPath=id=>'workflows/'+encodeURIComponent(id);

let flowSession=null;
function resetFlows(){
  flowSession?.dispose();
  flowSession=null;
}

// Preflight and creation read the same routing controls. Only creation reads
// a prompt. Never serialize the whole editor to preview a single step.
function flowStepRoute(row){
  const text=name=>row.querySelector('[name='+name+']').value.trim();
  return {agent:text('agent'),byRole:text('route')==='role',tag:text('tag'),pin:text('pin'),
    skill:text('skill'),desktop:row.querySelector('[name=desktop]').checked};
}
function workflowEditor(){
  flowSession?.create();
}
function flowRow(w){
  const status=w.jobStatus?(states[w.jobStatus]||w.jobStatus):'任务记录缺失';
  return `<article class="wfRow" data-id="${esc(w.id)}">
    <div class="wfSource">
      ${flowTitle(w)}
      <p>${esc(w.actor)} · ${esc(date(w.createdAt))} 创建</p>
      <small>${esc(w.id)}</small>
    </div>
    <div class="wfMeter">
      <div><span>当前步骤</span><strong>${w.step} / ${w.total}</strong></div>
      <progress aria-label="当前步骤" value="${w.step}" max="${w.total}"></progress>
    </div>
    <div class="wfLatest">
      <span>任务${esc(status)}${w.attempts?' · 第 '+w.attempts+' 次执行':''}</span>
      ${w.status==='failed'&&w.jobStatus==='succeeded'?'<small>未能推进，请核对当前任务结果和操作日志。</small>':''}
      <small>${esc(date(Math.max(w.jobUpdatedAt||0,w.updatedAt)))} 更新</small>
    </div>
    <div class="wfTools">
      ${w.jobStatus?action('job',w.jobId,w.status==='succeeded'?'查看结果':'当前任务'):''}
      ${flowActive(w)?'<button data-wf="cancel" type="button" class="simple">取消工作流</button>':''}
      <button data-wf="detail" type="button">步骤轨迹${icon('next')}</button>
    </div>
  </article>`;
}

function flowStep(step){
  const {step:number,jobId,status,node,assignedAgent,agent,byRole,tag,skill,desktop,pin}=step;
  const extra=flowStepStates[status];
  const actual=node?[node,assignedAgent||'未记录智能体'].join(' · '):
    ({waiting:'前一步完成后启动',skipped:'流程已结束，未执行',missing:'请核查任务记录'})[status]||
      (step.attempts?'暂无本轮领取记录':'尚未领取');
  const route=agent?[(pin?'指定 '+pin:'自动调度'),tag&&'标签 '+tag,skill&&'技能 '+skill,desktop&&'独占桌面'].filter(Boolean):[];
  return `<article class="wfStep" data-step="${number}" data-status="${esc(status)}">
    <span class="wfIndex">${number}</span>
    <div class="wfStepBox">
      <div class="wfIdentity"><strong>${agent?(byRole?'岗位 · ':'智能体 · ')+esc(agent):'目标未记录'}</strong>
        ${extra?`<span class="pill ${status}">${extra}</span>`:pill(status)}</div>
      ${route.length?`<div class="wfRoute">${route.map(v=>`<span>${esc(v)}</span>`).join('')}</div>`:''}
      <div class="wfActual"><span>实际执行</span><b>${esc(actual)}</b></div>
      ${jobId?`<div class="wfJob">
        <div><small>${esc(jobId)}</small>
        ${step.updatedAt?`<p>${step.attempts?'执行 '+step.attempts+' 次 · ':''}${esc(date(step.updatedAt))} 更新</p>`:''}</div>
        ${status!=='missing'?action('job',jobId,'查看任务'):''}</div>`:''}
    </div>
  </article>`;
}

function renderFlows(){
  if(!pool||!canOperate()||page!=='workflows')return;
  if(flowSession)return flowSession.sync();
  const owner=pool.user.id,access=role(),storage='clawpoolWorkflow.'+owner;
  const host=$('#content');
  views.delete(host);
  host.innerHTML=`<section id="wfPage">
    <div id="wfReceipt" class="panel" tabindex="-1" hidden></div>
    <div class="wfIntro">
      <p>按顺序执行，前一步的结果会传给下一步。打开步骤轨迹可查看实际执行设备与智能体。</p>
      <div>${pool.demo?flowBtn('Demo',icon('play')+'体验示例','simple'):''}
        ${flowBtn('Lookup','凭请求号查回','simple')}${flowBtn('Refresh',icon('refresh')+'刷新列表','simple')}</div>
    </div>
    <form id="wfFind" class="panel" autocomplete="off" hidden>
      <label>启动请求号<input id="wfRequest" required autocapitalize="off" spellcheck="false" placeholder="仅查询当前账号发起的工作流"></label>
      <button class="primary" id="wfLookupCheck" type="submit">查询回执</button>
      <p id="wfLookupNote" role="alert"></p>
    </form>
    <form class="panel" id="wfFilters" autocomplete="off">
      <label class="wfFind">${icon('searchIcon')}<input id="wfQ" placeholder="名称、发起人、流程或任一步任务 ID" aria-label="搜索工作流" type="search" autocapitalize="off" spellcheck="false"></label>
      <select id="wfStatus" aria-label="工作流状态">${option('','全部状态')+options(flowStates)}</select>
      <button type="submit" id="wfSearch" class="primary">查询</button>
      ${flowBtn('Reset','重置','simple')}
    </form>
    <div id="wfList"></div>
  </section>`;
  const root=$('#wfPage'),output=$('#wfList'),bar=$('#wfReceipt');
  const search=$('#wfQ'),status=$('#wfStatus'),refreshList=$('#wfRefresh'),lookup=$('#wfFind');
  status.value=$('#status').value;
  let filters={page:1,q:'',status:status.value};
  let dirty=false,loading=false,sequence=0,reading=0,checking=false,receipt='',sending=false,resume=false;
  let dialog=null,modalId='',generation=0,cancelling=false,cancelTimer;
  let snapshot=null,linked=location.hash.slice('#workflows/'.length);
  const session=flowSession={dispose,sync,refresh:reload,offline,create,inspect:showFlow,
    showing:id=>dialog?.open&&modalId===id};
  const live=()=>flowSession===session&&pool?.user.id===owner&&role()===access&&page==='workflows'&&root.isConnected;
  const visible=()=>live()&&!document.hidden;
  const pending=()=>sessionStorage.getItem(storage);
  const forget=id=>{if(pending()===id)sessionStorage.removeItem(storage);};
  function dispose(){
    ++sequence;
    ++reading;
    closeDialog(true);
    $('#contextAction').disabled=false;
    document.removeEventListener('visibilitychange',visibility);
    window.removeEventListener('pagehide',suspend);
    window.removeEventListener('pageshow',restore);
  }
  function suspend(){
    if(!live())return;
    ++reading;
    checking=false;
    if(!dirty){
      clearList();
      resume=true;
    }
    if(dialog?.open)detailError('返回后请重新核对最新步骤，之前的取消确认已经失效。');
  }
  function restore(event){if(event.persisted)visibility();}
  function visibility(){
    if(document.hidden)return suspend();
    if(!visible())return;
    receiptBar();
    checkLink();
    if(resume&&!syncing)reload();
  }
  function checkLink(){
    if(visible()&&itemId.test(linked)&&location.hash==='#workflows/'+linked)showFlow(linked);
    linked='';
  }
  // Use the normal state poll as a change signal only. Names, task output
  // and instructions do not enter this signature or the history request.
  function recent(rows){
    return JSON.stringify(rows.slice(0,25).map(w=>[w.id,w.status,w.step,w.updatedAt,w.jobId,w.jobStatus,w.attempts,w.jobUpdatedAt]));
  }
  function sync(){
    if(!visible()||dirty||loading)return;
    if(resume)return reload();
    if(snapshot&&!dialog&&!editor.open&&!selected&&!submitting&&!checking&&snapshot!==recent(pool.workflows))
      return load(filters,false,true);
  }
  function offline(){
    if(!live())return;
    if(!dirty)listError('连接中断，请恢复网络后重新查询。');
    if(dialog?.open)detailError(cancelling?'未能确认取消结果，请先查询当前状态。':'连接中断，请重新查询当前步骤。');
  }
  function clearList(){
    ++sequence;
    loading=false;
    snapshot=null;
    refreshList.disabled=dirty;
    output.replaceChildren();
  }
  function listError(message,retry=true){
    clearList();
    output.innerHTML=`<div class="wfNote panel"><p id="wfListError" role="alert">${esc(message)}</p>
      ${retry?flowBtn('ListRetry','重新查询'):''}</div>`;
    if(retry)$('#wfListRetry').onclick=reload;
  }
  function reload(){
    if(!dirty&&!loading&&visible())return load(filters);
  }
  async function load(criteria,scroll=false,background=false){
    if(!visible())return;
    if(invalidHistoryInput(criteria.q)||/cp_[a-z0-9_-]{43}/i.test(criteria.q)){
      dirty=true;
      return listError('请使用 120 字以内的搜索词，不要输入令牌。',false);
    }
    resume=dirty=false;
    // Keep controls usable during an automatic refresh. A user action
    // always advances sequence and supersedes this response, even on error.
    if(background)++sequence;
    else clearList();
    filters=criteria;
    status.value=filters.status;
    search.value=filters.q;
    const ticket=sequence;
    loading=refreshList.disabled=true;
    if(!background)output.innerHTML='<p class="wfEmpty" role="status">正在读取工作流…</p>';
    try{
      const data=await request('workflows/history',criteria);
      if(!visible()||ticket!==sequence)return;
      if(data.page!==filters.page||!data.counts||!Array.isArray(data.items))throw Error();
      renderList(data);
      if(criteria.page===1&&!criteria.q&&!criteria.status)snapshot=recent(data.items);
      if(scroll)output.scrollIntoView({block:'start'});
    }catch(err){
      if(visible()&&ticket===sequence)listError(err.status?err.message:'工作流列表读取失败，请检查网络后重试。');
    }finally{
      if(live()&&ticket===sequence)loading=refreshList.disabled=false;
    }
  }
  function renderList({counts,items,total,page,pageSize,now}){
    const pages=Math.max(1,Math.ceil(total/pageSize));
    output.innerHTML=`
      <div class="panel" id="wfSummary" role="group" aria-label="按状态筛选搜索结果">
        ${Object.entries(flowStates).map(([state,label])=>`<button data-state="${state}" type="button" aria-pressed="${filters.status===state}">
          <span>${label}</span><strong>${appCount(counts[state])}</strong></button>`).join('')}
      </div>
      <div class="wfCaption"><span>共 ${appCount(total)} 条 · 按创建时间倒序</span><span>${esc(clock(now))} 查询</span></div>
      ${items.length?`<div class="panel flows">${items.map(flowRow).join('')}</div>`:
        `<div class="wfEmpty panel"><strong>${page>1?'本页暂无记录':filters.q||filters.status?'没有匹配的工作流':'还没有工作流'}</strong>
          <p>${page>1?'请返回上一页或首页。':filters.q||filters.status?'可重置筛选，搜索不包含指令或执行结果。':'点击新建工作流，给每一步选择智能体或岗位。'}</p></div>`}
      <div class="wfPaging"><span>第 ${page} / ${pages} 页</span>
        ${page>2?flowBtn('First','首页','simple'):''}
        <button type="button" id="wfPrev" ${page===1?'disabled':''}>上一页</button>
        <button type="button" id="wfNext" ${page>=pages?'disabled':''}>下一页</button></div>`;
    $('#wfPrev').onclick=()=>load({...filters,page:page-1},true);
    $('#wfNext').onclick=()=>load({...filters,page:page+1},true);
    if($('#wfFirst'))$('#wfFirst').onclick=()=>load({...filters,page:1},true);
  }
  output.onclick=e=>{
    const button=e.target.closest('[data-wf],[data-state]');
    if(!button||!visible()||submitting||dirty)return;
    if(button.dataset.state)return load({...filters,page:1,status:filters.status===button.dataset.state?'':button.dataset.state});
    const id=button.closest('.wfRow')?.dataset.id;
    if(id)showFlow(id,button.dataset.wf==='cancel');
  };
  $('#wfFilters').oninput=()=>{
    dirty=true;
    resume=false;
    clearList();
    output.innerHTML='<p class="wfEmpty">筛选条件已改变，请点击查询。</p>';
  };
  $('#wfFilters').onsubmit=e=>{e.preventDefault();load({page:1,q:search.value,status:status.value});};
  $('#wfReset').onclick=()=>load({page:1,q:'',status:''});
  refreshList.onclick=reload;

  // Persist one opaque request number per user and tab, never instructions,
  // flow names, step selections or results. Recovery is read-only.
  function receiptBar(note=''){
    if(!live())return;
    const requestId=pending();
    const locked=!!requestId||checking||sending;
    $('#contextAction').disabled=locked;
    if($('#wfDemo'))$('#wfDemo').disabled=locked;
    $('#wfLookup').hidden=!!requestId;
    if(requestId)lookup.hidden=true;
    $('#wfLookupCheck').disabled=checking;
    $('#wfRequest').disabled=checking;
    bar.hidden=!requestId&&!receipt;
    bar.replaceChildren();
    if(bar.hidden)return;
    bar.classList.toggle('wfConfirmed',!!receipt);
    bar.innerHTML=`<div role="status">
      <strong>${receipt?'已找到工作流':sending?'正在启动工作流':'启动结果尚未确认'}</strong>
      <small>${receipt?'流程 ID　'+esc(receipt):'请求号　'+esc(requestId)}</small>
      <p>${esc(note||(receipt?'查看步骤轨迹，核对当前执行状态。':'请先查询回执，避免重复启动。系统不会自动重发。'))}</p></div>
      <div>${receipt?flowBtn('Inspect','查看步骤','primary'):flowBtn('Check',checking?'正在核对…':'查询回执','primary')}
        ${flowBtn('Clear',receipt?'关闭':'放弃核对','simple')}</div>`;
    for(const b of bar.querySelectorAll('button'))b.disabled=checking||sending;
    if($('#wfCheck'))$('#wfCheck').onclick=()=>check(requestId,true);
    if($('#wfInspect'))$('#wfInspect').onclick=()=>{
      showFlow(receipt);
      receipt='';
      receiptBar();
    };
    $('#wfClear').onclick=()=>{
      if(requestId&&!confirm('控制端可能已启动工作流。放弃后将清除此页签保存的请求号，再次创建可能重复执行。确定放弃核对吗？'))return;
      if(requestId)forget(requestId);
      receipt='';
      receiptBar();
    };
  }
  async function check(requestId,saved){
    if(!visible()||checking||sending||!requestId)return;
    const ticket=++reading;
    checking=true;
    receipt='';
    $('#wfLookupNote').textContent='';
    receiptBar();
    try{
      const data=await request('workflows/receipt',{requestId});
      if(!live()||ticket!==reading)return;
      if(!portalId.test(data.id||''))throw Error();
      if(saved)forget(requestId);
      receipt=data.id;
      checking=false;
      lookup.hidden=true;
      lookup.reset();
      receiptBar();
      bar.focus();
    }catch(err){
      if(!live()||ticket!==reading)return;
      checking=false;
      const note=err.status===404?'当前账号暂未查到启动记录。请核对请求号并稍后再查，避免重复执行。':
        err.status?err.message:'无法确认结果，请检查网络后重新查询。';
      receiptBar(note);
      if(!saved)$('#wfLookupNote').textContent=note;
    }
  }
  $('#wfLookup').onclick=()=>{
    if(checking||sending)return;
    lookup.hidden=!lookup.hidden;
    if(!lookup.hidden)$('#wfRequest').focus();
  };
  $('#wfRequest').oninput=()=>{$('#wfLookupNote').textContent='';};
  lookup.onsubmit=e=>{
    e.preventDefault();
    const id=$('#wfRequest').value.trim();
    if(!portalId.test(id)||invalidHistoryInput(id)||/cp_[a-z0-9_-]{43}/i.test(id)){
      $('#wfLookupNote').textContent='请输入有效请求号，请勿填写令牌。';
      return;
    }
    if(!pending())check(id,false);
  };
  function create(example=false){
    if(!visible()||editor.open||submitting||checking||sending||pending())return;
    if(example&&!pool.demo)return;
    const roles=new Set();
    for(const n of pool.nodes)for(const a of n.machine?.agents||[])for(const id of a.policy?.roles||[])if(roles.size<200)roles.add(id);
    edit(example?'体验示例 · 工作流画布':'新建工作流',`<div id="wfEditor">
      ${example?'<p class="wfDemoHint">演示草稿 · 可逐步预检。点击启动工作流后才会模拟执行。</p>':''}
      <label>流程名称<input name="name" required maxlength="64"></label>
      <p>设置 2 至 12 步，每步最多 2000 字。前一步的输出将作为下一步的参考资料，过长会截断。请确认所有目标都有权接收相关内容。</p>
      <datalist id="flowAgents">${selectItems(list(pool.nodes,'agents').slice(0,200))}</datalist>
      <datalist id="flowRoles">${selectItems([...roles])}</datalist>
      <div id="steps"></div>${button('addStep','','添加步骤')}</div>`,'启动工作流',submit);
    addStep();
    addStep();
    const draft=$('#wfEditor');
    if(example){
      draft.querySelector('[name=name]').value='示例 · 从调研摘要到周报';
      const samples=[
        ['role','brief','mini-03','整理模拟门店反馈。顾客希望增加晚间自提时段，员工建议优化库存查询。请归纳两条要点。'],
        ['agent','writer','mini-02','将上一步的两条要点改写为一段简短周报，提出一项后续行动。']
      ];
      for(const [i,row] of [...$('#steps').children].entries()){
        const [route,agent,pin,prompt]=samples[i];
        const field=name=>row.querySelector('[name='+name+']');
        field('route').value=route;
        field('route').dispatchEvent(new Event('change'));
        if(!pool.nodes.some(n=>n.id===pin))field('pin').add(new Option(pin+' · 尚未上报',pin));
        field('pin').value=pin;
        field('agent').value=agent;
        field('prompt').value=prompt;
      }
    }
    installFlowCanvas(draft);
    async function submit(data){
      if(!visible()||!draft.isConnected||sending||pending())return;
      const name=data.get('name').trim();
      const steps=[...$('#steps').children].map(row=>({...flowStepRoute(row),prompt:row.querySelector('[name=prompt]').value.trim()}));
      if(!name||steps.some(s=>!s.agent||!s.prompt))throw Error('请填写流程名称、每一步的目标和指令。');
      const requestId=crypto.randomUUID();
      sessionStorage.setItem(storage,requestId);
      receipt='';
      sending=true;
      draft.inert=true;
      receiptBar();
      try{
        const created=await request('workflows',{name,steps,requestId});
        if(!live()||pending()!==requestId)return;
        if(!portalId.test(created.id||''))throw Error();
        forget(requestId);
        if(dirty||filters.status||filters.q)receipt=created.id;
        if(!dirty)filters={...filters,page:1};
        return created.duplicate?'已核对原工作流，没有重复启动':'工作流已启动';
      }catch(err){
        if(!live()||pending()!==requestId)return;
        if([400,403,404,413,415,422,429].includes(err.status)){
          forget(requestId);
          throw err;
        }
        // Unknown outcome, including a request-number conflict: close the
        // editor and offer a read, not a button that could submit a new flow.
        requestAnimationFrame(()=>{if(visible()&&pending()===requestId)bar.focus();});
      }finally{
        sending=false;
        draft.inert=false;
        receiptBar();
      }
    }
  }
  if($('#wfDemo'))$('#wfDemo').onclick=()=>create(true);

  function closeDialog(preserveLink=false){
    ++generation;
    clearTimeout(cancelTimer);
    if(!preserveLink&&location.hash==='#workflows/'+modalId)history.replaceState(null,'','#workflows');
    if(selected?.fromFlow)selected=null;
    const old=dialog;
    dialog=null;
    if(old){
      old.close();
      old.replaceChildren();
      old.remove();
    }
  }
  function showFlow(id,review=false){
    if(!visible()||!id||dialog||cancelling)return;
    modalId=id;
    const panel=dialog=document.createElement('dialog');
    panel.id='flowDialog';
    panel.setAttribute('aria-labelledby','wfTitle');
    panel.innerHTML=`<div class="dialogHead"><h2 id="wfTitle" tabindex="-1">步骤轨迹</h2>
      <button type="button" id="wfClose" class="simple" aria-label="关闭步骤轨迹">${icon('x')}</button></div>
      <div id="wfBody" tabindex="0" role="region" aria-labelledby="wfTitle"></div>
      <div id="wfFoot"></div>`;
    document.body.append(panel);
    $('#wfClose').onclick=()=>closeDialog();
    panel.oncancel=e=>{if(cancelling)e.preventDefault();};
    panel.onclose=()=>{if(dialog===panel)closeDialog();};
    panel.showModal();
    readDetail(review);
  }
  function detailScreen(title,markup,foot=''){
    clearTimeout(cancelTimer);
    $('#wfTitle').textContent=title;
    $('#wfBody').innerHTML=markup;
    $('#wfFoot').innerHTML=foot;
    $('#wfFoot').hidden=!foot;
    $('#wfBody').scrollTop=0;
    $('#wfClose').disabled=cancelling;
    if(!$('#detail').open&&visible())$('#wfTitle').focus({preventScroll:true});
    return ++generation;
  }
  function detailError(message){
    detailScreen('核对工作流状态',`<p class="wfWarning" id="wfError" role="alert">${esc(message)}</p>`,flowBtn('Retry','重新查询','primary'));
    $('#wfRetry').disabled=cancelling;
    $('#wfRetry').onclick=()=>readDetail();
  }
  const current=ticket=>visible()&&dialog?.open&&generation===ticket;
  async function readDetail(review=false,notice=''){
    if(!visible()||!dialog?.open||cancelling)return;
    const ticket=detailScreen('步骤轨迹','<p class="wfEmpty">正在核对工作流…</p>');
    try{
      const w=await request(flowPath(modalId));
      if(!current(ticket))return;
      if(w.id!==modalId||!Array.isArray(w.steps)||w.steps.length!==w.total)throw Error();
      if(review&&w.cancelGuard)return reviewCancel(w);
      const changed=review?'当前步骤不允许取消，请核对下方记录。':'';
      detailScreen('步骤轨迹',`<div id="wfDetail" data-id="${esc(w.id)}" data-status="${esc(w.status)}">
        ${notice?`<p class="wfGood">${esc(notice)}</p>`:''}
        ${changed?`<p class="wfWarning">${changed}</p>`:''}
        <div class="wfOverview">${flowTitle(w)}
          <span>${esc(w.actor)} · ${esc(date(w.createdAt))} 创建</span>
          <small>${esc(w.id)}</small></div>
        <div class="wfCaption"><b>步骤 ${w.step} / ${w.total}</b><span>${esc(clock(w.now))} 查询</span></div>
        <div class="wfTimeline">${w.steps.map(flowStep).join('')}</div>
      </div>`,flowBtn('Reload',icon('refresh')+'刷新轨迹')+(w.cancelGuard?flowBtn('Cancel','取消工作流','danger'):''));
      $('#wfReload').onclick=()=>readDetail();
      if($('#wfCancel'))$('#wfCancel').onclick=()=>readDetail(true);
    }catch(err){
      if(current(ticket))detailError(notice+(err.status?err.message:'暂时无法核对工作流，请检查网络后重新查询。'));
    }
  }
  function reviewCancel(w){
    const step=w.steps[w.step-1];
    if(!step||!w.cancelGuard||step.jobId!==w.jobId)return detailError('当前任务已变化，请重新核对。');
    const hint={
      queued:'当前排队任务也会取消。',
      running:'本步正在执行，取消流程不会中止正在进行的操作，任务仍可能完成。',
      review:'本步结果仍须核查，取消流程不会撤销已经发生的操作。',
      succeeded:'本步已完成，已产生的结果会保留。'
    }[w.jobStatus]||'已经执行的操作无法通过取消工作流撤销。';
    const ticket=detailScreen('确认取消工作流',`<div id="wfReview">
      <div class="wfOverview">${flowTitle(w)}<span>发起人　${esc(w.actor)}</span><small>${esc(w.id)}</small></div>
      <p class="wfWarning">${hint}后续 ${w.total-w.step} 步将不再启动。</p>
      <div class="wfCaption"><b>当前步骤 ${w.step} / ${w.total}</b><span>${esc(clock(w.now))} 核对</span></div>
      ${flowStep(step)}
      <label class="tick"><input type="checkbox" id="wfConsent">已核对本步的执行状态，确认停止后续步骤</label>
      </div>`,flowBtn('Back','返回轨迹')+flowBtn('Confirm','确认取消','danger'));
    const validUntil=performance.now()+60000;
    const confirm=$('#wfConfirm'),consent=$('#wfConsent');
    const expire=()=>detailError('取消确认已过期，请先重新查询步骤轨迹。');
    $('#wfReview .wfJob button')?.remove();
    $('#wfBack').onclick=()=>readDetail();
    confirm.disabled=true;
    consent.onchange=()=>{confirm.disabled=!consent.checked;};
    cancelTimer=setTimeout(()=>{if(current(ticket))expire();},60000);
    confirm.onclick=async()=>{
      if(!current(ticket)||cancelling||!consent.checked)return;
      if(performance.now()>=validUntil||pool.now>=w.now+60000)return expire();
      cancelling=true;
      const writeTicket=detailScreen('取消工作流','<p class="wfEmpty">正在提交取消请求，请勿重复操作…</p>');
      try{
        const result=await request(flowPath(w.id)+'/cancel',{cancelGuard:w.cancelGuard});
        if(!current(writeTicket))return;
        if(result.ok!==true)throw Error();
        cancelling=false;
        await Promise.all([readDetail(false,'已取消工作流，后续步骤不会启动。'),reload()]);
      }catch(err){
        if(current(writeTicket))detailError(err.status===409?'工作流或当前任务已变化，请重新核对。':
          '未确认取消结果，请查询当前状态。系统不会自动重发。');
      }finally{
        cancelling=false;
        if(live()&&dialog?.open){
          $('#wfClose').disabled=false;
          if($('#wfRetry'))$('#wfRetry').disabled=false;
        }
      }
    };
  }

  document.addEventListener('visibilitychange',visibility);
  window.addEventListener('pagehide',suspend);
  window.addEventListener('pageshow',restore);
  receiptBar();
  if(document.hidden)resume=true;
  else {load(filters);checkLink();}
}
