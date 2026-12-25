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
function readRules(row){
  const get=name=>row.querySelector('[name='+name+']');
  const {parallel,approval,delaySeconds,ifContains,elsePrompt}={
    parallel:get('parallel').checked,approval:get('approval').checked,delaySeconds:Number(get('delaySeconds').value),
    ifContains:get('ifContains').value.trim(),elsePrompt:get('elsePrompt').value.trim()};
  return {...(parallel?{parallel}:{}),...(approval?{approval}:{}),...(delaySeconds?{delaySeconds}:{}),
    ...(ifContains||elsePrompt?{ifContains,elsePrompt}:{})};
}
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
  const actual=node?flowTargetLabel({agent:assignedAgent||'未记录智能体',pin:node}).label:
    ({waiting:'前一步完成后启动',skipped:'流程已结束，未执行',missing:'请核查任务记录'})[status]||
      (step.attempts?'暂无本轮领取记录':'尚未领取');
  const route=agent?[(pin?'指定 '+flowTargetLabel(step).device:'自动调度'),tag&&'标签 '+tag,skill&&'技能 '+skill,desktop&&'独占桌面'].filter(Boolean):[];
  return `<article class="wfStep" data-step="${number}" data-status="${esc(status)}">
    <span class="wfIndex">${number}</span>
    <div class="wfStepBox">
      <div class="wfIdentity"><strong>${agent?(byRole?'岗位 · ':'智能体 · ')+esc(flowTargetLabel(step).member):'目标未记录'}</strong>
        ${extra?`<span class="pill ${status}">${extra}</span>`:pill(status)}</div>
      ${route.length?`<div class="wfRoute">${route.map(v=>`<span>${esc(v)}</span>`).join('')}</div>`:''}
      <div class="wfActual"><span>实际执行</span><b>${esc(actual)}</b></div>
      ${step.group?`<div class="wfRoute">${[step.group===number?'组首 '+number:'与第 '+step.group+' 步并行',
        step.approval?'管理员审批':'',step.delaySeconds?'等待 '+step.delaySeconds+' 秒':'',
        step.condition==null?'':step.condition?'条件匹配':'采用备用指令',
        step.elapsedMs==null?'':'含排队 '+Math.ceil(step.elapsedMs/1000)+' 秒',
        step.costUsd===undefined?'':step.costUsd===null?'成本未核实':'US$ '+step.costUsd.toFixed(6)
        ].filter(Boolean).map(s=>'<span>'+esc(s)+'</span>').join('')}</div>`:''}
      ${flowHandoffTrace(step)}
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
      <p>按步骤或并行组依次派单，可设置等待、交接和审批。${pool.demo?'':'需要自由分支、汇合或单步调试时，使用<a href="#studio">工作流画布 ↗</a>。'}</p>
      <div>${pool.demo?flowBtn('Demo',icon('play')+'体验示例','simple'):''}
        ${flowBtn('TemplatesToggle','我的模板')}${flowBtn('Lookup','凭请求号查回','simple')}${flowBtn('Refresh',icon('refresh')+'刷新列表','simple')}</div>
    </div>
    <section id="wfTemplates" class="panel" hidden></section>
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
  let dialog=null,modalId='',generation=0,cancelling=false,cancelTimer,approvalTimer;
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
    if(visible()&&editor.open)$('#wfEditor')?.refreshTargets?.();
    if(!visible()||dirty||loading)return;
    if(resume)return reload();
    if(snapshot&&!dialog&&!editor.open&&!selected&&!submitting&&!checking&&snapshot!==recent(pool.workflows))
      return load(filters,false,true);
  }
  function offline(){
    if(!live())return;
    if(editor.open)$('#wfEditor')?.refreshTargets?.();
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
  const templatePath='workflow-templates',library=$('#wfTemplates');
  let catalogTicket=0;
  async function loadTemplates(){
    const ticket=++catalogTicket;
    library.hidden=false;
    library.textContent='正在读取个人流程模板…';
    try{
      const items=await request(templatePath);
      if(!live()||ticket!==catalogTicket)return;
      library.innerHTML=`<div class="wfCaption"><strong>我的流程模板 · ${items.length} / 50</strong>
        ${flowBtn('ReloadTemplates','刷新','simple')}</div>
        <p>在工作流的步骤设置区保存模板。打开后可更新原模板，或修改名称后另存为新模板。只有点击「启动工作流」才会派单。</p>
        ${items.map((row,i)=>`<div class="wfTemplateItem">
          <div><strong>${esc(row.name)}</strong><br><small>${row.total} 步 · 第 ${row.revision} 版 · ${esc(date(row.updatedAt))}</small></div>
          <div><button type="button" data-wft-open="${i}">打开编辑</button>
          <button type="button" class="simple" data-wft-delete="${i}">删除</button></div></div>`).join('')}
        <p role="alert" class="error"></p>`;
      $('#wfReloadTemplates').onclick=loadTemplates;
      library.onclick=async e=>{
        const b=e.target.closest('[data-wft-open],[data-wft-delete]');
        if(!b||ticket!==catalogTicket||!live()||editor.open)return;
        const deleting=b.dataset.wftDelete!==undefined,row=items[Number(b.dataset.wftOpen??b.dataset.wftDelete)];
        if(deleting&&!confirm('删除个人流程模板「'+row.name+'」？已启动的流程不受影响。'))return;
        if(!deleting&&(pending()||checking||sending))return toast('请先核对上次启动请求。');
        b.disabled=true;
        const path=templatePath+'/'+row.id;
        try{
          if(deleting){
            await request(path+'/delete',{revision:row.revision});
            if(live()&&ticket===catalogTicket)await loadTemplates();
          }else{
            const template=await request(path);
            if(live()&&ticket===catalogTicket&&!library.hidden)create(false,template);
          }
        }catch(err){if(live()&&ticket===catalogTicket)library.querySelector('[role=alert]').textContent=err.message;}
        finally{b.disabled=false;}
      };
    }catch(err){if(live()&&ticket===catalogTicket)library.textContent=err.message+'，请收起后重新打开。';}
  }
  $('#wfTemplatesToggle').onclick=()=>{
    if(library.hidden)loadTemplates();
    else {library.hidden=true;++catalogTicket;library.replaceChildren();}
    $('#wfTemplatesToggle').setAttribute('aria-expanded',String(!library.hidden));
  };

  function create(example=false,template=null){
    if(!visible()||editor.open||submitting||checking||sending||pending())return;
    if(example&&!pool.demo)return;
    edit(example?'体验示例 · 步骤编排':template?'编辑流程模板':'新建工作流',`<div id="wfEditor">
      ${example?'<p class="wfDemoHint">演示草稿 · 可逐步预检。点击启动工作流后才会模拟执行。</p>':''}
      <label>流程名称<input name="name" required maxlength="64"></label>
      <p>设置 2 至 12 步，每步最多 2,000 字。连线表示执行顺序，各步接收的内容由「交接与产出」决定。请核对接收设备和智能体的资料权限。</p>
      <div id="steps"></div>${button('addStep','','添加步骤')}</div>`,'启动工作流',submit);
    addStep();
    addStep();
    const draft=$('#wfEditor');
    if(template){
      draft.querySelector('[name=name]').value=template.name;
      for(const [i,step] of template.steps.entries()){
        if(i>=2)addStep();
        const row=$('#steps').children[i],field=name=>row.querySelector('[name='+name+']');
        field('route').value=step.byRole?'role':'agent';
        field('route').dispatchEvent(new Event('change'));
        if(step.pin&&!pool.nodes.some(n=>n.id===step.pin))
          field('pin').add(new Option(step.pin+' · 尚未上报',step.pin));
        for(const name of ['agent','tag','pin','skill','prompt'])field(name).value=step[name]||'';
        field('desktop').checked=!!step.desktop;
        for(const key of ['approval','parallel'])field(key).checked=!!step[key];
        for(const key of ['delaySeconds','ifContains','elsePrompt'])field(key).value=step[key]??'';
      }
    }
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
    const handoff=installFlowCanvas(draft);
    let rosterKey=flowRosterKey();
    draft.refreshTargets=()=>{
      const next=flowRosterKey();
      if(rosterKey===next||draft.inert)return;
      rosterKey=next;
      handoff.repaint();
    };
    if(template){
      handoff.sync();
      const rows=[...$('#steps').children];
      for(const [i,step] of template.steps.entries()){
        const item=handoff.get(rows[i]);
        item.manual=new Set(step.handoff.steps.map(n=>handoff.get(rows[n-1]).ref));
        item.include.checked=step.handoff.includeShared;
        item.output.value=step.handoff.publish||'';
      }
      handoff.repaint();
    }
    if(!example){
      const box=document.createElement('div');
      box.className='wfTemplateSave';
      box.innerHTML=`${flowBtn('SaveTemplate',template?'更新模板':'保存为模板')}${flowBtn('CopyTemplate','另存为新模板')}
        <small role="status">仅自己可用。保存指令、派单条件、前序选择和产出文件名。请勿填写机密信息。</small>`;
      $('#fcInspector').prepend(box);
      const save=$('#wfSaveTemplate'),copy=$('#wfCopyTemplate'),note=box.querySelector('small');
      copy.hidden=!template;
      if(template)note.textContent='正在编辑「'+template.name+'」第 '+template.revision+' 版。更改流程名称后可另存一份，保留原模板。';
      save.onclick=()=>saveTemplate(false);
      copy.onclick=()=>saveTemplate(true);
      async function saveTemplate(duplicate){
        if(!live()||sending||submitting||!editor.open||save.disabled)return;
        let requested=false;
        try{
          const {shared,name,steps}=readDraft();
          if(duplicate&&(!template||name===template.name)){
            draft.querySelector('[name=name]').focus();
            throw Error('请先为副本填写新的流程名称。原模板会保留。');
          }
          if(shared||steps.some(step=>step.handoff.jobs.length||step.handoff.files.length))
            throw Error('模板不能保存共享背景、历史结果或资料。请移除这些来源，再保存模板。');
          for(const step of steps){
            delete step.handoff.jobs;
            delete step.handoff.files;
          }
          const updating=!duplicate&&template;
          save.disabled=copy.disabled=draft.inert=true;
          $('#save').disabled=true;
          $('#editError').textContent='';
          note.textContent='保存中…';
          requested=true;
          const result=await request(templatePath+(updating?'/'+template.id:''),
            {name,steps,...(updating?{revision:template.revision}:{})});
          if(!live())return;
          if(!library.hidden)loadTemplates();
          if(!draft.isConnected)return;
          template=result;
          copy.hidden=false;
          save.textContent='更新模板';
          note.textContent='已保存第 '+result.revision+' 版，尚未启动。'+(duplicate?'当前编辑的是副本「'+result.name+'」，原模板已保留。':'');
        }catch(err){
          if(live()&&draft.isConnected){
            $('#editError').textContent=err.message;
            if(requested)note.textContent=err.status&&err.status<500?'未保存，请按提示核对。':'保存未确认，请核对「我的模板」。';
          }
        }finally{
          save.disabled=copy.disabled=draft.inert=false;
          if(live()&&draft.isConnected)$('#save').disabled=false;
        }
      }
    }
    function readDraft(){
      const name=draft.querySelector('[name=name]').value.trim();
      const {shared,handoffs}=handoff.read();
      const steps=[...$('#steps').children].map((row,i)=>({...flowStepRoute(row),...readRules(row),prompt:row.querySelector('[name=prompt]').value.trim(),handoff:handoffs[i]}));
      if(!name||steps.some(s=>!s.agent||!s.prompt))throw Error('请填写流程名称、每一步的目标和指令。');
      return {name,steps,shared};
    }
    async function submit(){
      if(!visible()||!draft.isConnected||sending||pending()||$('#wfSaveTemplate')?.disabled)return false;
      const {shared,name,steps}=readDraft();
      const requestId=crypto.randomUUID();
      sessionStorage.setItem(storage,requestId);
      receipt='';
      sending=true;
      draft.inert=true;
      receiptBar();
      try{
        const created=await request('workflows',{name,steps,requestId,shared});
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
    clearTimeout(approvalTimer);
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
    clearTimeout(approvalTimer);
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
      const w=await request(flowPath(modalId)),receivedAt=performance.now();
      if(!current(ticket))return;
      if(w.id!==modalId||!Array.isArray(w.steps)||w.steps.length!==w.total)throw Error();
      if(review&&w.cancelGuard)return reviewCancel(w);
      const changed=review?'当前步骤不允许取消，请核对下方记录。':'';
      const displayed=detailScreen('步骤轨迹',`<div id="wfDetail" data-id="${esc(w.id)}" data-status="${esc(w.status)}">
        ${notice?`<p class="wfGood">${esc(notice)}</p>`:''}
        ${changed?`<p class="wfWarning">${changed}</p>`:''}
        <div class="wfOverview">${flowTitle(w)}
          <span>${esc(w.actor)} · ${esc(date(w.createdAt))} 创建</span>
          <small>${esc(w.id)}</small></div>
        <div class="wfCaption"><b>步骤 ${w.step} / ${w.total}</b><span>${esc(clock(w.now))} 查询</span></div>
        ${(w.gates||[]).map(g=>{
          const waiting=g.state==='waiting'&&flowActive(w)&&g.step===w.group.end+1;
          const label=g.state==='approved'?'已通过 · '+g.actor:g.state==='rejected'?'已拒绝 · '+g.actor:
            waiting?'等待管理员审批':g.state==='delay'&&flowActive(w)&&!w.steps[g.step-1].jobId?'定时等待':'已结束';
          return `<div class="wfGate"><strong>第 ${g.step} 步 · ${esc(label)}</strong>
            <span>最早开始于 ${esc(date(g.readyAt))}</span>
            ${waiting&&isAdmin()?`<div id="wfInspection" hidden></div>
              <div><button type="button" id="wfInspect">核对步骤指令</button>
              <button type="button" id="wfApprove" disabled>通过并继续</button>
              <button type="button" id="wfReject" class="danger">拒绝并停止</button></div>`:''}</div>`;
        }).join('')}
        ${w.handoffError?`<p id="wfHandoffError" class="wfWarning" role="alert">${esc(w.handoffError)}</p>`:''}
        <div class="wfTimeline">${w.steps.map(flowStep).join('')}</div>
      </div>`,flowBtn('Reload',icon('refresh')+'刷新轨迹')+(w.cancelGuard?flowBtn('Cancel','取消工作流','danger'):''));
      if($('#wfInspect'))$('#wfInspect').onclick=async()=>{
        const g=w.gates.find(g=>g.step===w.group.end+1);
        if(!g||!current(displayed)||!isAdmin())return;
        $('#wfInspect').disabled=true;
        try{
          const {rows}=await request(flowPath(w.id)+'/decision',{revision:g.revision,decision:'inspect'});
          if(!current(displayed))return;
          const box=$('#wfInspection');
          box.textContent=rows.map(s=>[
            '第 '+s.step+' 步 · '+(s.byRole?'':'智能体 ')+flowTargetLabel(s).label,
            '接收前序 '+(s.sources.join('、')||'无')+' · 资料 '+s.files+' · 历史结果 '+s.jobs+' · 背景 '+s.contextLength+' 字',
            s.ifContains?'包含「'+s.ifContains+'」时执行':'步骤指令',s.prompt,
            ...(s.elsePrompt?['未匹配时执行',s.elsePrompt]:[])
          ].join('\n')).join('\n\n');
          box.hidden=false;
          $('#wfInspect').hidden=true;
          const button=$('#wfApprove');
          // The workflow snapshot may predate inspection by minutes. Query the
          // controller again at the deadline, without submitting any decision.
          const checkTime=(now,remaining=g.readyAt-now)=>{
            if(now>=g.readyAt){
              button.textContent='通过并继续';
              button.disabled=false;
              return;
            }
            button.textContent='到时可手动通过';
            approvalTimer=setTimeout(async()=>{
              if(!current(displayed))return;
              try{
                const fresh=await request(flowPath(w.id));
                if(!current(displayed))return;
                const gate=fresh.gates?.find(item=>item.step===g.step);
                if(fresh.id!==w.id||fresh.status!=='review'||gate?.state!=='waiting'||
                  gate.revision!==g.revision||gate.readyAt!==g.readyAt)return readDetail();
                checkTime(fresh.now);
              }catch{if(current(displayed))detailError('未能确认审批时间，请重新读取轨迹。');}
            },Math.max(500,remaining));
          };
          checkTime(w.now,g.readyAt-w.now-(performance.now()-receivedAt));
        }catch{if(current(displayed))detailError('未能核对待审步骤，请重新读取轨迹。');}
      };
      for(const [selector,decision] of [['#wfApprove','approve'],['#wfReject','reject']]){
        const button=$(selector);
        if(!button)continue;
        button.onclick=async()=>{
          const g=w.gates.find(g=>g.step===w.group.end+1);
          if(!g||!current(displayed)||!isAdmin()||!confirm((decision==='approve'?'允许继续执行':'拒绝并停止')+'「'+w.name+'」第 '+g.step+' 步及后续流程？'))return;
          const op=detailScreen('工作流审批','<p>正在提交决定…</p>');
          try{
            await request(flowPath(w.id)+'/decision',{revision:g.revision,decision});
            if(current(op))await Promise.all([readDetail(false,'已记录审批决定。'),reload()]);
          }catch{if(current(op))detailError('决定尚未核实，请刷新轨迹后确认。');}
        };
      }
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
      <p class="wfWarning">${w.group?'取消所有仍在排队的分支，停止后续派单。正在执行的分支可能继续完成，已产生的业务结果不会撤销。':hint+'后续 '+(w.total-w.step)+' 步将不再启动。'}</p>
      <div class="wfCaption"><b>当前步骤 ${w.step} / ${w.total}</b><span>${esc(clock(w.now))} 核对</span></div>
      ${w.group?w.steps.slice(w.group.start-1,w.group.end).map(flowStep).join(''):flowStep(step)}
      <label class="tick"><input type="checkbox" id="wfConsent">已核对本步的执行状态，确认停止后续步骤</label>
      </div>`,flowBtn('Back','返回轨迹')+flowBtn('Confirm','确认取消','danger'));
    const validUntil=performance.now()+60000;
    const confirm=$('#wfConfirm'),consent=$('#wfConsent');
    const expire=()=>detailError('取消确认已过期，请先重新查询步骤轨迹。');
    document.querySelectorAll('#wfReview .wfJob button').forEach(b=>b.remove());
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

// Shared by the workflow and schedule editors. IDs remain the routing key.
// An installed but unauthorized agent must never become a suggestion.
function taskTargetChoices(devices,{byRole,pin,tag,agent},limit=Infinity,collectMembers=false){
  const groups=new Map(),tags=new Set(),skills=new Set();
  for(const n of devices){
    if(pin&&pin!==n.id)continue;
    for(const t of n.tags||[])if(tags.size<limit)tags.add(t);
    if(tag&&!n.tags?.includes(tag))continue;
    const roster=new Map((n.machine?.agents||[]).map(a=>[a.id,a]));
    for(const id of n.agents||[]){
      const a=roster.get(id);
      if(a?.policy?.paused)continue;
      for(const target of byRole?(a?.policy?.roles||[]):[id]){
        if(target!==agent&&groups.size>=limit&&!groups.has(target))continue;
        if(!groups.has(target))groups.set(target,{nodes:new Set(),names:new Set()});
        const group=groups.get(target);
        group.nodes.add(n.id);
        if(collectMembers){
          group.members??=new Map();
          if(!group.members.has(n.id))group.members.set(n.id,[]);
          group.members.get(n.id).push(agentWithId(a?.name,id));
        }
        if(!byRole&&a?.name&&a.name!==id)group.names.add(a.name);
        if(target===agent)for(const skill of a?.skills||[])
          if(skillReady(skill)&&skills.size<limit)skills.add(skill.name);
      }
    }
  }
  return {groups,tags,skills};
}

// Keep the ID fields authoritative. Labels are only taken from the current
// authorized roster; a stale or missing machine must never unpin a step.
function flowTargetLabel({agent,byRole,pin}){
  const n=pin&&findNode(pin);
  const device=pin?agentWithId(n?.name,pin):'自动调度';
  const name=!byRole&&n&&n.agents?.includes(agent)?machineAgent(n,agent)?.name:'';
  const member=agentWithId(name,agent);
  return {member,device,label:(byRole?'岗位 ':'')+(member||'待选择')+' · '+device};
}
function flowRosterKey(){
  return JSON.stringify([operationOnline(),pool.nodes.map(n=>[n.id,n.name,n.online,n.tags,n.agents,
    n.machine?.agents?.map(a=>[a.id,a.name,a.policy?.paused,a.policy?.roles,a.skills?.filter(skillReady).map(s=>s.name)])])]);
}

function flowSuggestions(row,index){
  const input=name=>row.querySelector('[name='+name+']');
  const lists={};
  for(const key of ['tag','skill']){
    const list=lists[key]=document.createElement('datalist');
    list.id='wfPick'+index+'_'+key;
    row.append(list);
    input(key).setAttribute('list',list.id);
  }
  const pinField=input('pin'),agentField=input('agent'),route=input('route');
  route.options[0].textContent='按智能体';
  route.options[1].textContent='按岗位';
  agentField.placeholder='选择或手填 ID';
  const picker=document.createElement('details');
  picker.className='wfTarget';
  picker.innerHTML=`<summary>${icon('people')}<span><b></b><small></small></span>${icon('next')}</summary>
    <div class="wfPickBody">
      <div class="wfPickModes"><button type="button" data-wf-mode="fixed">指定设备</button>
        <button type="button" data-wf-mode="auto">自动调度</button></div>
      <input type="search" aria-label="搜索设备、智能体或岗位" placeholder="输入设备名、智能体、岗位或 ID" autocomplete="off" maxlength="120">
      <small role="status"></small>
      <div class="wfPickRows"></div>
      <button type="button" class="simple" data-wf-more hidden>显示更多</button>
    </div>`;
  const hint=document.createElement('small');
  hint.className='wfScope';
  const pair=route.closest('.pair');
  pair.before(picker);
  pair.after(hint);
  const head=picker.querySelector('b'),summary=picker.querySelector('summary small');
  const search=picker.querySelector('input'),status=picker.querySelector('[role=status]');
  const rows=picker.querySelector('.wfPickRows'),more=picker.querySelector('[data-wf-more]');
  const modes=[...picker.querySelectorAll('[data-wf-mode]')];
  const fill=(el,html)=>{if(el.innerHTML!==html)el.innerHTML=html;};
  let auto=false,limit=20,last='',source=null,lastOptions='';
  function paint(){
    if(!picker.open)return;
    const {agent,byRole,pin,tag}=flowStepRoute(row);
    const words=search.value.toLowerCase().trim().split(/\s+/);
    const choices=[],online=operationOnline();
    for(const b of modes)b.setAttribute('aria-pressed',String(auto===(b.dataset.wfMode==='auto')));
    const matches=text=>words.every(w=>text.toLowerCase().includes(w));
    if(online){
      // Group only when the user explicitly asks for automatic dispatch.
      const devices=new Map(pool.nodes.map(n=>[n.id,n]));
      for(const [id,group] of taskTargetChoices(pool.nodes,{byRole,tag},Infinity,true).groups){
        const members=[];
        for(const [node,names] of group.members){
          const n=devices.get(node),device=agentWithId(n.name,node);
          const title=byRole?'岗位 · '+id:names[0];
          const line=device+(byRole?' · '+names.join('、'):'');
          members.push(line);
          if(!auto&&matches(title+' '+line))choices.push({id,node,title,line,state:n.online?'在线':'离线'});
        }
        if(auto&&matches(id+' '+members.join(' '))){
          const title=byRole?'岗位 · '+id:group.names.size===1?agentWithId([...group.names][0],id):id;
          const line=members.slice(0,3).join('、')+(members.length>3?' 等':'');
          choices.push({id,node:'',title,line,state:members.length+' 台'});
        }
      }
    }
    status.textContent=!online?'连接中断，恢复后可重新选择。':!choices.length?
      (tag?'没有匹配项，请核对搜索词、标签和接单授权。':'暂无匹配项，请核对搜索词和接单授权。'):
      choices.length+' 项 · '+(auto?'由符合条件的设备接单，搜索词不会限制调度范围。':'只派给选中的设备。离线时等待。');
    fill(rows,choices.slice(0,limit).map(({id,node,title,line,state})=>
      `<button type="button" data-wf-target="${esc(id)}" data-wf-node="${esc(node)}" aria-pressed="${agent===id&&pin===node}">
        <b>${esc(title)}</b><span>${esc(state)}</span><small>${esc(line)}</small></button>`).join(''));
    more.hidden=limit>=choices.length;
  }
  picker.ontoggle=()=>{
    if(picker.open){
      search.value='';limit=20;
      auto=false;paint();
      // Keep the mode, search and first choices together when the inspector is short.
      const pane=picker.closest('#fcInspector');
      if(pane){
        const bounds=pane.getBoundingClientRect(),box=picker.getBoundingClientRect();
        if(box.bottom>bounds.bottom||box.top<bounds.top)pane.scrollTop+=box.top-bounds.top-6;
      }
    }else rows.replaceChildren();
  };
  search.oninput=e=>{e.stopPropagation();limit=20;paint();};
  search.onchange=e=>e.stopPropagation();
  search.onkeydown=e=>{
    if(e.key==='Enter')e.preventDefault();
    if(e.key==='Escape'){e.preventDefault();picker.open=false;picker.querySelector('summary').focus();}
  };
  for(const b of modes)b.onclick=()=>{auto=b.dataset.wfMode==='auto';limit=20;paint();};
  more.onclick=()=>{limit+=20;paint();};
  rows.onclick=e=>{
    const button=e.target.closest('[data-wf-target]');
    if(!button||!operationOnline()||!rows.contains(button))return;
    const {wfTarget:id,wfNode:pin}=button.dataset;
    const {byRole,tag}=flowStepRoute(row);
    const candidate=taskTargetChoices(pool.nodes,{byRole,tag,agent:id}).groups.get(id);
    if(!candidate||(pin&&!candidate.nodes.has(pin))||(!pin&&!auto)||!Array.from(pinField.options).some(o=>o.value===pin)){
      paint();return;
    }
    pinField.value=pin;
    agentField.value=id;
    picker.open=false;
    agentField.dispatchEvent(new Event('input',{bubbles:true}));
    picker.querySelector('summary').focus();
  };
  return ({agent,byRole,pin,tag})=>{
    agentField.removeAttribute('list');
    const key=JSON.stringify([agent,byRole,pin,tag,operationOnline()]);
    if(last===key&&source===pool.nodes)return;
    source=pool.nodes;last=key;
    row.querySelector('[data-agent]').textContent=byRole?'岗位 ID':'智能体 ID';
    const {groups,tags,skills}=taskTargetChoices(pool.nodes,{agent,byRole,pin,tag},200);
    const options=option('','自动调度')+pool.nodes.map(n=>option(n.id,agentWithId(n.name,n.id))).join('')+
      (pin&&!findNode(pin)?option(pin,pin+' · 尚未上报'):'');
    if(lastOptions!==options){
      pinField.innerHTML=options;
      lastOptions=options;
      pinField.value=pin;
    }
    fill(lists.tag,selectItems([...tags]));
    fill(lists.skill,selectItems([...skills].sort()));
    const match=groups.get(agent),{member,device}=flowTargetLabel({agent,byRole,pin});
    head.textContent=agent?(byRole?'岗位 · ':'')+member:byRole?'选择岗位及设备':'选择智能体及设备';
    summary.textContent=pin?'指定设备 · '+device:agent?'自动调度 · '+(match?.nodes.size||0)+' 台匹配':'按设备名称、智能体或 ID 查找';
    hint.hidden=!agent||(!!match&&!!pin&&findNode(pin)?.online&&operationOnline());
    hint.textContent=!operationOnline()?'连接中断，当前显示上次清单。':!match?'当前清单未匹配此目标。请核对设备、标签和接单授权。':
      pin?'设备离线，固定目标不会转派。':match.nodes.size>1?'匹配 '+match.nodes.size+' 台设备。要指定其中一台，请点上方接单目标。':'未固定设备，同一目标可由其他匹配设备接单。';
    paint();
  };
}


// Keep rules attached to a step even if moving it changes which settings
// are allowed. An incompatible saved value must remain visible and editable.
function flowRuleControls(row,box){
  const panel=row.querySelector('.wfRules'),get=k=>panel.querySelector('[name='+k+']');
  const parallel=get('parallel'),delay=get('delaySeconds'),approval=get('approval');
  const match=get('ifContains'),alternate=get('elsePrompt'),summary=panel.querySelector('small');
  const position=parallel.closest('label').nextElementSibling;
  const error=document.createElement('p');
  error.className='wfRuleError';
  error.setAttribute('role','alert');
  panel.querySelector('summary').after(error);
  const sources=document.createElement('button');
  sources.type='button';sources.className='simple wfRuleSources';
  sources.onclick=()=>{
    box.open=true;
    const target=box.querySelector('[data-wf-source]')||box.querySelector('summary');
    target.focus({preventScroll:true});
    box.querySelector('.wfResults').scrollIntoView({block:'center'});
  };
  match.closest('label').before(sources);
  alternate.closest('label').nextElementSibling.textContent='条件区分大小写。改选前序结果也会更改交接内容。两条指令使用同一接单范围。';
  return (rule,i,total,start,steps)=>{
    const grouped=!!rule.parallel,first=i===0,last=i===total-1,seconds=rule.delaySeconds??0;
    const conditional=!!(rule.ifContains||rule.elsePrompt);
    const invalidDelay=delay.validity.badInput||!Number.isSafeInteger(seconds)||seconds<0||seconds>604800;
    const hasRules=rule.approval||rule.delaySeconds||invalidDelay||conditional;
    parallel.disabled=!grouped&&(first||last||!!hasRules);
    approval.disabled=(first||grouped)&&!approval.checked;
    delay.disabled=(first||grouped)&&!delay.value&&!delay.validity.badInput;
    match.disabled=alternate.disabled=(first||grouped)&&!match.value&&!alternate.value;
    position.textContent=first?'首步直接开始。至少需要三步才能并行，请在第二步勾选并行，最后一步独立汇总。':
      last?'最后一步独立汇总，可在本步设置等待、审批或条件。':
      grouped?'与第 '+(start+1)+' 步同组，整组成功后继续。取消并行后可单独设置规则。':
      hasRules?'如需与上一步并行，请先清空本步的等待、审批和条件。':
      '同组可以同时接单，下一组等待整组成功。';
    // Hide the unavailable controls as a group, except when there is
    // existing input to correct after reordering.
    panel.classList.toggle('wfGroupMember',(first||grouped)&&!hasRules);
    sources.hidden=first||grouped;
    // A textarea blur dispatches change before the touch click. Replacing the
    // tapped button's text node at that point can cancel the click on WebKit.
    const caption=steps.length===1?'条件依据 · 第 '+steps[0]+' 步结果 · 更改':
      '选择条件依据 · 已选 '+steps.length+' 项前序结果';
    if(sources.textContent!==caption)sources.textContent=caption;
    const issue=grouped&&(first||last)?'首步与最终汇总不能设为并行。请取消并行或调整顺序。':
      (first||grouped)&&hasRules?'此位置不能单独设置等待、审批或条件。请清空原设置或调整分组。':
      invalidDelay?'等待时间须为 0 至 604800 的整数秒。':
      conditional&&(!rule.ifContains||!rule.elsePrompt)?'请同时填写匹配文字和未匹配时的指令，或清空两项以取消条件。':
      conditional&&steps.length!==1?'条件只匹配一份前序结果。请在「交接与产出」中只勾选一项。':'';
    panel.classList.toggle('wfInvalid',!!issue);
    error.hidden=!issue;
    if(error.textContent!==issue)error.textContent=issue;
    summary.textContent=issue?'待核对':[grouped?'并行':'',rule.approval?'审批':'',
      rule.delaySeconds?rule.delaySeconds+' 秒':'',conditional?'条件':''].filter(Boolean).join(' · ');
    return issue;
  };
}

// A customized source is an opaque step identity. Its index is calculated only
// when rendering and submitting. Deletion never rebinds it to a replacement.
function flowHandoffs(draft,inspector,redraw){
  const rows=draft.querySelector('#steps'),state=new Map();
  const shared=document.createElement('details');
  shared.id='wfShared';
  shared.className='wfInputs';
  shared.innerHTML=`<summary><span>共享背景及资料</span><small></small></summary>
    <label>公共背景（选填）<textarea id="wfContext" rows="3" maxlength="4000"
      placeholder="说明业务目标、已有决定或需要统一的要求"></textarea></label>
    <p>最多 4,000 字。默认发送给每一步，可在各步「交接与产出」中取消。</p>
    <div id="wfSharedPicker"></div>
    <div id="wfConsumers" hidden></div>
    <p>与本步来源合并后，相同资料只传一次。超限或资料失效时停止交接，请核对接收方的资料权限。</p>`;
  inspector.prepend(shared);
  let lastError='';
  const missingRecipient='共享背景及资料没有接收步骤。请至少为一步勾选「使用共享背景及资料」，或清空共享内容。';
  const context=shared.querySelector('textarea');
  const sharedPicker=createHandoffPicker({root:shared.querySelector('#wfSharedPicker'),mode:'shared',onChange:redraw});
  context.oninput=redraw;
  const count=v=>v.jobs.length+v.files.length;
  let nextRow=0;
  function setup(row){
    const box=document.createElement('details');
    box.className='wfInputs wfStepInputs';
    box.innerHTML=`<summary><span>交接与产出</span><small></small></summary>
      <label class="tick"><input type="checkbox" data-wf-shared checked>使用共享背景及资料</label>
      <div class="wfResults">
        <div class="wfSourcesHead"><b>前序步骤结果</b>
          <button type="button" class="simple" data-wf-auto>跟随上一组</button>
          <button type="button" class="simple" data-wf-clear>全部取消</button></div>
        <p class="wfSourcesHint"></p>
        <div class="wfSourceList"></div>
      </div>
      <p class="wfSourceError" role="alert" hidden></p>
      <div class="wfStepPicker"></div>
      <p class="wfCombined" hidden></p>
      <label class="wfPublish">产出文件（选填）
        <input type="text" data-wf-publish placeholder="例如 report.xlsx" maxlength="100" autocapitalize="none" spellcheck="false"></label>
      <p>仅填文件名，限 PDF、DOCX、XLSX、PPTX、PNG、JPG、JPEG、TXT、MD、CSV 或 JSON。新版 Worker 需同时返回文字和文件，文件最大 1 MiB。引用此步时会一起传递。</p>`;
    row.querySelector('[data-action=stepPreflight]').before(box);
    const get=s=>box.querySelector(s);
    const output=get('[data-wf-publish]');
    output.oninput=redraw;
    const item={box,output,ref:{},manual:null,include:get('[data-wf-shared]'),options:get('.wfSourceList'),
      suggest:flowSuggestions(row,++nextRow),rules:flowRuleControls(row,box),
      picker:createHandoffPicker({root:get('.wfStepPicker'),mode:'step',onChange:redraw})};
    get('[data-wf-auto]').onclick=()=>{item.manual=null;redraw();};
    get('[data-wf-clear]').onclick=()=>{item.manual=new Set();redraw();};
    item.include.onchange=redraw;
    item.options.onchange=e=>{
      if(!e.target.hasAttribute('data-wf-source'))return;
      item.manual=new Set(item.candidates.filter((_,i)=>item.options.children[i].querySelector('input').checked));
      redraw();
    };
    state.set(row,item);
  }

  // Changes to order are applied synchronously by the canvas and again just
  // before sending. The same live picker stays attached through all moves.
  function sync(){
    const list=[...rows.children],sharedValue={context:context.value.trim(),...sharedPicker.value()};
    const hasShared=sharedValue.context||count(sharedValue);
    shared.querySelector('small').textContent=hasShared?[sharedValue.context.length+' 字',count(sharedValue)+' 项'].join(' · '):'选填';
    for(const [row,item] of state)if(!list.includes(row)){
      item.picker.destroy();
      state.delete(row);
    }
    const refs=list.map((row,i)=>{
      if(!state.has(row))setup(row);
      const {ref,output}=state.get(row),s=flowStepRoute(row);
      state.get(row).suggest(s);
      ref.label=`步骤 ${i+1} · ${flowTargetLabel(s).label}${output.value?' · '+output.value:''}`;
      return ref;
    });
    const consumers=shared.querySelector('#wfConsumers');
    consumers.hidden=!hasShared;
    if(hasShared){
      const recipients=refs.filter((_,i)=>state.get(list[i]).include.checked);
      const summary=recipients.length?
        '<strong>直接接收共享内容的步骤 · '+recipients.length+' / '+list.length+'</strong>'+
          '<ul>'+recipients.map(ref=>'<li>'+esc(ref.label)+'</li>').join('')+'</ul>'+
          '<p>未直接接收的步骤仍可能通过前序结果获得内容。未指定设备时会自动调度。</p>':
        '<p>'+missingRecipient+'</p>';
      if(consumers.innerHTML!==summary)consumers.innerHTML=summary;
    }else consumers.replaceChildren();
    const sharedMeta=sharedPicker.metadata();
    for(const [i,row] of list.entries()){
      const item=state.get(row),{box,manual,include,options}=item;
      const rule=readRules(row);
      let start=i;
      while(start&&readRules(list[start]).parallel)start--;
      let prev=Math.max(0,start-1);
      while(prev&&readRules(list[prev]).parallel)prev--;
      const earlier=item.candidates=refs.slice(0,start);
      const sources=manual||new Set(earlier.slice(prev));
      const missing=[...sources].filter(ref=>!earlier.includes(ref));
      const steps=earlier.flatMap((ref,index)=>sources.has(ref)?[index+1]:[]);
      const selected=item.picker.value(),publish=item.output.value;
      const invalid=publish&&!validArtifactName(publish);
      item.output.setAttribute('aria-invalid',String(!!invalid));
      item.handoff={steps,includeShared:include.checked,...selected,...(publish?{publish}:{})};
      // Only selected predecessors contribute their published files. A
      // previous step's own input attachments are never inherited implicitly.
      const upstream=steps.filter(n=>state.get(list[n-1]).output.value).length;
      row.toggleAttribute('data-needs-files',!!publish||item.picker.needsFiles()||
        (include.checked&&sharedPicker.needsFiles())||upstream>0);
      const combined=handoffBudget([include.checked?sharedMeta:[],item.picker.metadata()],
        include.checked?sharedValue.context.length:0,upstream);
      const meter=box.querySelector('.wfCombined');
      meter.hidden=!combined.detail||(!upstream&&!(include.checked&&hasShared));
      meter.textContent=meter.hidden?'':'合并去重后 · '+combined.detail+' 最终用量以交接时为准。';
      const tooMany=key=>new Set([...(include.checked?sharedValue[key]:[]),...selected[key]]).size>6;
      item.ruleProblem=item.rules(rule,i,list.length,start,steps);
      const problem=invalid?'请填写支持的产出文件名，最多 100 字符，不能有路径、不可见字符或首尾空格。':
        missing.length?missing.map(ref=>refs.includes(ref)?ref.label+' 已移到同组或后续步骤':'原'+ref.label+' 已移除').join('、')+
        '。请重新勾选来源，或点击「全部取消」。':tooMany('jobs')||tooMany('files')?'合并共享及本步来源后，历史结果和资料各限 6 项。':combined.problem;
      item.problem=item.ruleProblem||problem;
      const error=box.querySelector('.wfSourceError');
      error.hidden=!problem;
      error.textContent=problem;
      const details=[steps.length?'第 '+steps.join('、')+' 步':'',hasShared&&include.checked?'共享':'',
        count(selected)?'另选 '+count(selected)+' 项':'',publish?'产出文件':''].filter(Boolean);
      item.label=problem?'待核对':details.join(' · ')||'不引用';
      box.classList.toggle('wfInvalid',!!problem);
      box.querySelector('summary small').textContent=item.label;
      box.querySelector('.wfSourcesHint').textContent=!start?(i?'本步与首步并行，没有可交接的前序结果。':'首步没有前序结果。'):
        (manual?'自选来源随原步骤移动。':'默认跟随上一组。')+'所选步骤的结果与产出文件会一起交接。';
      box.querySelector('[data-wf-auto]').hidden=!manual;
      box.querySelector('[data-wf-clear]').hidden=!start&&!manual;
      while(options.children.length>earlier.length)options.lastElementChild.remove();
      earlier.forEach((ref,k)=>{
        let label=options.children[k];
        if(!label){
          label=document.createElement('label');label.className='tick';
          label.innerHTML=`<input type="checkbox" data-wf-source="${k+1}"><span></span>`;
          options.append(label);
        }
        label.firstElementChild.checked=sources.has(ref);
        label.lastElementChild.textContent=ref.label;
      });
    }
    if(lastError&&$('#editError').textContent===lastError&&list.every(row=>!state.get(row).problem)&&
        (lastError!==missingRecipient||!hasShared||list.some(row=>state.get(row).include.checked))){
      $('#editError').textContent='';
      lastError='';
    }
    return hasShared?sharedValue:undefined;
  }
  function read(){
    const shared=sync();
    const handoffs=[...rows.children].map((row,i)=>{
      const {box,problem,handoff,ruleProblem}=state.get(row);
      if(problem){
        const section=ruleProblem?row.querySelector('.wfRules'):box;
        section.open=true;
        // The submit handler temporarily makes fields inert. Do not scroll
        // again on the next frame or steal focus from a correction in progress.
        const owner=document.activeElement;
        section.querySelector(ruleProblem?'.wfRuleError':'.wfSourceError').scrollIntoView({block:'center'});
        const focusError=()=>{
          if(!section.isConnected||!section.open||state.get(row)?.problem!==problem)return;
          if(document.activeElement!==owner&&draft.contains(document.activeElement))return;
          section.querySelector('summary').focus({preventScroll:true});
        };
        if(section.closest('[inert]'))requestAnimationFrame(focusError);
        else focusError();
        lastError='请核对步骤 '+(i+1)+(ruleProblem?' 的并行、等待与条件设置。':' 的交接与产出设置。');
        throw Error(lastError);
      }
      return handoff;
    });
    if(shared&&!handoffs.some(h=>h.includeShared)){
      draft.querySelector('#wfShared').open=true;
      draft.querySelector('#wfShared summary').focus();
      lastError=missingRecipient;
      throw Error(lastError);
    }
    return {shared,handoffs};
  }
  return {sync,repaint:redraw,read,get:row=>state.get(row),destroy(){
    sharedPicker.destroy();
    for(const item of state.values())item.picker.destroy();
    state.clear();
  }};
}

function flowHandoffTrace(step){
  const h=step.handoff;
  if(!h)return '';
  const previous=h.steps??[],jobs=h.jobs??[],files=h.files??[];
  const sources=[previous.length?'步骤 '+previous.join('、')+' 的结果':'',h.contextUnits?'公共背景 '+h.contextUnits+' 字':'',
    jobs.length?jobs.length+' 条历史结果':'',files.length?files.length+' 份资料':''].filter(Boolean);
  const publication=h.publish?`<p class="wfTraceOutput">指定产出文件 · ${esc(h.publish)}</p>`:'';
  if(!sources.length)return '<p class="wfTraceEmpty">本步不引用其他内容</p>'+publication;
  const status=h.units!=null?(step.attempts?'已交接':'已准备')+' · '+h.units.toLocaleString('zh-CN')+' 字符'+
    (h.attachmentBytes?' · 附件 '+formatSize(h.attachmentBytes):''):
    step.status==='waiting'?'待交接':step.status==='missing'?'记录待核对':'未交接';
  return `<div class="wfTrace"><b>${esc(status)}</b><span>${esc(sources.join(' · '))}</span>
    ${files.length||jobs.length?`<details><summary>核对交接清单</summary>
      ${jobs.map(id=>`<small>历史任务 · ${esc(id)}</small>`).join('')}
      ${files.map(f=>`<small>${f.source==='result'?'任务产出 · ':''}${esc(f.name)} · ${esc(f.id)}</small>`).join('')}</details>`:''}</div>${publication}`;
}
