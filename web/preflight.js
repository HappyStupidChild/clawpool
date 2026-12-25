'use strict';

let preflightDialog=null;
function resetPreflight(){
  const dialog=preflightDialog;
  preflightDialog=null;
  if(dialog){dialog.close();dialog.replaceChildren();dialog.remove();}
}

// Use only routing fields. The underlying composer, grant draft and identity
// remain untouched. Published grants are always resolved on the controller.
function openPreflight(control){
  if(!pool||!canOperate()||preflightDialog?.open)return;
  const {action,id,capability}=control.dataset;
  const kind={jobPreflight:'manual',stepPreflight:'manual',capPreflight:'draft',appPreflight:'application',memberPreflight:'employee'}[action];
  if(!kind||kind!=='manual'&&!isAdmin())return;
  const owner=pool.user.id,origin=page,admin=isAdmin();
  const parent=control.closest('dialog');
  // Coverage may see a newly granted employee before the next roster poll.
  // Resolve the selected row on the server, including current authorization.
  const fromCoverage=origin==='coverage'&&control.classList.contains('cvCheck');
  const chooseEmployee=kind==='employee'&&!fromCoverage;
  const employee=chooseEmployee?pool.users.find(u=>u.id===id&&u.role==='employee'):null;
  if(chooseEmployee&&!employee)return toast('未找到在用的员工账号，请刷新后核对。');
  const editor=kind==='draft'?control.closest('.grantEntry'):null;
  const step=control.closest('.flowStep');
  if(action==='stepPreflight'&&(!step||page!=='workflows'))return;
  const source=step?'工作流 · '+esc(step.querySelector('strong').textContent):
    {manual:'新建任务',draft:'应用草稿',application:'应用能力',employee:'员工授权'}[kind];
  const back=fromCoverage?'返回授权覆盖':step?'返回工作流':{manual:'返回任务',draft:'返回草稿',application:'返回应用',employee:'返回用户'}[kind];
  const dialog=preflightDialog=document.createElement('dialog');
  dialog.id='preflightDialog';
  dialog.setAttribute('aria-labelledby','pfTitle');
  dialog.innerHTML=`<div class="dialogHead">
      <div class="pfHeading"><span>${icon('flow')}</span><div>
        <h2 id="pfTitle" tabindex="-1">派单预检 <small>${source}</small></h2>
        <p>${pool.demo?'演示快照':'只读快照'} · 不提交任务，不预留设备</p>
        ${fromCoverage?'<p>按当前设备预检，仍包含影响评估中选定的设备。</p>':''}
      </div></div>
      <button type="button" id="pfClose" class="simple" aria-label="关闭派单预检">${icon('x')}</button>
    </div>
    <div id="pfBody" role="region" aria-labelledby="pfTitle" tabindex="0">
      ${employee?`<div id="pfChoose">
        <p>员工 <strong>${esc(employee.id)}</strong> · ${esc(employee.department)}</p>
        <label>已授权目标<select id="pfTarget">
          ${employee.agents.map(a=>option('agent:'+a,'智能体 · '+a)).join('')}
          ${(employee.roles||[]).map(r=>option('role:'+r,'岗位 · '+r)).join('')}
        </select></label>
        <button type="button" id="pfCheck" class="primary">检查目标</button>
      </div>`:''}
      <div id="pfView"></div>
    </div>
    <div id="pfFoot">
      <span id="pfStamp" role="status"></span>
      <button type="button" id="pfBack">${back}</button>
      <button type="button" id="pfRefresh" class="primary" hidden>${icon('refresh')}重新预检</button>
    </div>`;
  document.body.append(dialog);
  const get=id=>dialog.querySelector('#pf'+id);
  const view=get('View'),stamp=get('Stamp'),refresh=get('Refresh'),target=get('Target');
  const active=()=>preflightDialog===dialog&&dialog.open&&pool?.user.id===owner&&admin===isAdmin()&&
    page===origin&&canOperate()&&(!parent||parent.open);
  let generation=0;
  get('Close').onclick=get('Back').onclick=resetPreflight;
  dialog.onclose=()=>{if(dialog===preflightDialog)resetPreflight();};
  dialog.showModal();

  function route(){
    if(step)return {...flowStepRoute(step),...(step.hasAttribute('data-needs-files')?{needsFiles:true}:{})};
    if(kind==='application')return {appId:id,capability};
    if(kind==='employee'){
      const [type,agent]=(fromCoverage?control.dataset.target:target.value).split(':');
      return {employeeId:id,agent,byRole:type==='role'};
    }
    if(kind==='draft'){
      const text=key=>capField(editor,key).value.trim();
      return {nodes:pickedNodes(editor),agent:text('routeTarget'),byRole:text('routeType')==='role',
        skill:text('skill'),tag:text('tag'),desktop:capField(editor,'desktop').checked};
    }
    const f=form.elements;
    return {agent:f.agent.value,byRole:f.byRole.value==='role',tag:f.tag.value,pin:f.pin.value,
      skill:f.skill.value.trim(),desktop:f.desktop.checked,...(currentJobHandoff?.needsFiles()?{needsFiles:true}:{})};
  }
  function unavailable(message,retry){
    view.innerHTML=`<div id="pfError" role="alert" tabindex="-1">
      <strong>暂时无法预检</strong><p>${esc(message)}</p>
      ${retry?'<button type="button" id="pfRetry">重试预检</button>':''}</div>`;
    if(retry)get('Retry').onclick=check;
    get('Error').focus();
  }
  function clearResult(){
    generation++;
    stamp.textContent='';
    refresh.hidden=true;
    view.replaceChildren();
    get('Body').scrollTop=0;
    if(target)get('Check').disabled=!target.value;
  }
  async function check(){
    if(!active())return;
    clearResult();
    const ticket=generation,query=route();
    if(query.nodes&&!query.nodes.length)return unavailable('请返回草稿，至少选择一台允许执行的 Mac。');
    if('agent' in query&&!query.agent)return unavailable('请先选择'+(query.byRole?'岗位':'智能体')+'。');
    get('Title').focus({preventScroll:true});
    if(target)get('Check').disabled=true;
    stamp.textContent='正在核对派单条件…';
    try{
      const data=await request('dispatch/preview',query);
      if(!active()||ticket!==generation)return;
      if(!data?.summary||!data.query||data.scope?.kind!==kind||!Array.isArray(data.options)||
        !Number.isFinite(data.now))throw Error();
      show(data);
      stamp.textContent='快照 · '+date(data.now);
      refresh.hidden=false;
    }catch(error){
      if(!active()||ticket!==generation)return;
      stamp.textContent='';
      unavailable(error.status?error.message:'未收到有效结果。请检查控制端连接后重新预检。',true);
    }
  }
  const labels={ready:'可接单',busy:'繁忙',unavailable:'不可用'};
  const badge=status=>`<span class="pfBadge" data-status="${esc(status)}"><i class="dot"></i>${labels[status]}</span>`;
  const num=value=>value.toLocaleString('zh-CN');

  function quota(scope){
    if(kind==='draft')return '<p class="pfNote">仅核对已选 Mac 和派单条件，未签发应用，也未校验审批和配额。</p>';
    if(kind==='employee')return `<p class="pfNote">仅核对员工 ${esc(scope.employeeId)} 的已授权目标和 ${esc(scope.department)} 部门的设备。</p>`;
    if(kind!=='application')return '';
    const {dailyLimit,today,maxActive,active}=scope.limits;
    const blocked=today>=dailyLimit||active>=maxActive;
    return `<div id="pfQuota" data-blocked="${blocked||!!scope.submissionsPaused}">
      <strong>${esc(scope.appId)} / ${esc(scope.capability)} · ${scope.approval?'逐次审批':'自动排队'}</strong>
      <p>今日提交（UTC）${num(today)} / ${num(dailyLimit)}　未完成 ${num(active)} / ${num(maxActive)}</p>
      ${scope.submissionsPaused?'<p><strong>应用已暂停新单。</strong>已有任务按原流程处理，下方仅展示设备状态。</p>':''}
      ${blocked?'<p><strong>应用额度已满，不能提交新任务。</strong>下方仅展示设备状态。</p>':''}
    </div>`;
  }
  function overview({summary:s,availability,reason,scope,query:q}){
    const details=[
      q.pin?'指定设备 '+(step?flowTargetLabel(q).device:q.pin):kind==='manual'?'自动调度':'授权范围内调度',
      q.tag&&'标签 '+q.tag,q.skill&&'技能 '+q.skill,q.desktop&&'独占桌面',q.needsFiles&&'文件交接'
    ].filter(Boolean);
    const stat=(value,label)=>`<div><strong>${num(value)}</strong><span>${label}</span></div>`;
    const priority=q.pin?'已指定设备，仍需等待设备接单。':
      s.preferred>1?s.preferred+' 台设备负载相同，并列优先。':s.preferred?'当前负载较低的设备优先。':'';
    return `${quota(scope)}
      <div class="pfRoute">
        <h3>${q.byRole?'岗位':'智能体'} · ${esc(step?flowTargetLabel(q).member:q.agent)}</h3>
        ${badge(availability)}
        <div>${details.map(text=>`<span>${esc(text)}</span>`).join('')}</div>
      </div>
      <div id="pfSummary">
        ${stat(s.freeSlots,'空闲并发')+stat(s.ready,'可接单设备')+stat(s.busy,'繁忙设备')+stat(s.unavailable,'不可用设备')}
      </div>
      <p class="pfExplain">${availability==='ready'?priority+'实际分配以领取时为准。':esc(reason)}</p>`;
  }

  function agentRow(a,n){
    const preferred=a.id===n.candidate;
    const note=a.reason&&a.reason!==n.reason&&a.availability!=='ready'?a.reason:'';
    const fix=a.action&&a.action!==n.action?a.action:'';
    return `<div class="pfAgent" data-agent="${esc(a.id)}" data-status="${esc(a.availability)}">
      <div class="pfAgentId"><strong>${esc(step?flowTargetLabel({agent:a.id,pin:n.id}).member:a.id)}</strong>${preferred?'<small>本机候选</small>':''}</div>
      <span>占用 ${a.active} / ${a.limit}　空闲 ${a.freeSlots}</span>
      ${badge(a.availability)}
      ${note||fix?`<p>${esc([note,fix].filter(Boolean).join(' · '))}</p>`:''}
    </div>`;
  }
  function nodeRow(n,first,tied,pin){
    const pref=pin?'指定设备':tied?'并列优先':'负载优先';
    const info=n.availability==='ready'?n.candidate&&'候选 '+n.candidate:n.reason;
    return `<details class="pfNode" data-node="${esc(n.id)}" data-status="${esc(n.availability)}"
        data-preferred="${n.preferred}" ${first?'open':''}>
      <summary>
        <svg class="pfMac" aria-hidden="true"><use href="#mini"/></svg>
        <span class="pfDevice"><strong>${esc(n.name||n.id)}</strong>
          ${n.name&&n.name!==n.id?`<small>${esc(n.id)}</small>`:''}
        </span>
        <span class="pfDecision">
          ${n.preferred?`<b>${pref}</b>`:''}
          <span>${esc(info)}</span>
        </span>
        <span class="pfCapacity">空闲 <strong>${n.freeSlots}</strong></span>
        ${badge(n.availability)}${icon('next')}
      </summary>
      <div class="pfDetails">
        ${n.action?`<p class="pfAction"><strong>${esc(n.reason)}</strong> · ${esc(n.action)}</p>`:''}
        ${n.slots?`<div class="pfLimits"><span>设备占用 ${n.active} / ${n.slots}</span>
          <span>匹配智能体 ${n.agents.length} 个</span></div>`:''}
        ${n.agents.map(a=>agentRow(a,n)).join('')}
        ${n.agents.length>1?'<p class="pfShared">同机智能体共享设备并发，空闲数不能直接相加。</p>':''}
      </div>
    </details>`;
  }
  function show(data){
    const {summary:s,options:rows}=data;
    view.innerHTML=`<div id="pfResult" data-status="${esc(data.availability)}">
      ${overview(data)}
      <div class="pfListHead"><h3>设备明细 <small>${num(s.total)} 台</small></h3>
        <span>展开查看同机智能体与建议</span></div>
      ${rows.length>8?`<div class="pfFilters">
        <div class="find">${icon('searchIcon')}<input type="search" id="pfSearch" aria-label="查找设备或智能体" placeholder="设备或智能体"></div>
        <select id="pfFilter" aria-label="筛选设备">${options({all:'全部设备',preferred:'优先设备',...labels})}</select>
      </div>`:''}
      <div id="pfNodes"></div>
      <button type="button" id="pfMore" hidden>显示更多设备</button>
    </div>`;
    let limit=20;
    const search=get('Search'),filter=get('Filter'),nodes=get('Nodes');
    function display(start=0){
      const word=search?.value.trim().toLowerCase();
      const matches=rows.filter(n=>(!filter||filter.value==='all'||
        (filter.value==='preferred'?n.preferred:n.availability===filter.value))&&
        (!word||[n.name,n.id,...n.agents.map(a=>a.id)].some(v=>v?.toLowerCase().includes(word))));
      if(!start)nodes.replaceChildren();
      nodes.insertAdjacentHTML('beforeend',matches.slice(start,limit)
        .map((n,i)=>nodeRow(n,!start&&!i,s.preferred>1,data.query.pin)).join(''));
      if(!matches.length)nodes.textContent=rows.length?'没有符合筛选条件的设备。':'请先核对设备接入、所属部门和授权范围。';
      get('More').hidden=limit>=matches.length;
    }
    if(search)search.oninput=filter.onchange=()=>{limit=20;display();};
    get('More').onclick=()=>{limit+=20;display(limit-20);};
    display();
  }
  refresh.onclick=check;
  if(target){
    target.onchange=clearResult;
    get('Check').onclick=check;
    clearResult();
    target.focus();
  }else check();
}
