'use strict';

let directorySession=null;
function resetDirectory(){
  directorySession?.dispose();
  directorySession=null;
}
const directoryState={ready:'可接单',busy:'繁忙',unavailable:'不可接单'};
const directoryCoverage={none:'无可承接设备',single:'仅一台可承接',multi:'多台可承接'};

// Empty string means "all", null means "unassigned". Escape real names that
// start with the sentinel so even a department named "!" remains selectable.
const directoryValue=s=>s===null?'!':s.startsWith('!')?'!'+s:s;
const directoryName=s=>s==='!'?null:s.startsWith('!!')?s.slice(1):s;
function directoryForm(){
  const input=(id,label,placeholder,list='')=>`<label>${label}
    <input type="text" id="ad${id}" spellcheck="false" autocapitalize="off" placeholder="${placeholder}"
      ${list?`list="${list}"`:''}></label>`;
  const select=(id,label)=>`<label>${label}<select id="ad${id}"></select></label>`;
  return `<div id="adDirectory">
    <div class="adHeader">
      <div class="adTabs" role="group" aria-label="目录视图">
        <button id="adAgents" type="button">${icon('agentsIcon')}智能体</button>
        <button id="adRoles" type="button">${icon('flow')}岗位</button>
      </div>
      <button id="adRefresh" class="simple" type="button">${icon('refresh')}刷新目录</button>
    </div>
    <form class="panel" id="adForm" autocomplete="off">
      <div class="adQuery">
        <label class="adFind">${icon('searchIcon')}<input id="adQ" aria-label="目录搜索" type="search" spellcheck="false" autocapitalize="off"></label>
        <button type="button" id="adToggle" aria-controls="adFilters" aria-expanded="false">${icon('controls')}筛选</button>
        <button class="primary" type="submit" id="adSearch">查询</button>
        <button class="simple" type="button" id="adReset">重置</button>
      </div>
      <div id="adFilters">
        ${select('Node','Mac 设备')}${select('Department','部门')}${select('Group','资源池')}
        ${input('Role','岗位 ID','精确匹配','adRoleList')}${input('Skill','可用技能','精确匹配','adSkillList')}
        ${select('Status','状态')}
        <label class="tick"><input type="checkbox" id="adDesktop">独占桌面</label>
      </div>
      <datalist id="adRoleList"></datalist><datalist id="adSkillList"></datalist>
      <p id="adApplied" hidden></p>
    </form>
    <div id="adResults" aria-live="polite"></div>
  </div>`;
}

function directorySummary(summary,roles){
  const metric=(value,label,style='')=>`<div class="${style}"><span>${label}</span><strong>${appCount(value)}</strong></div>`;
  const cols=roles?[
    [summary.roles,'匹配岗位'],[summary.none,'无可承接','adRed'],[summary.single,'仅一台','adAmber'],[summary.multi,'多台可承接','adGreen']
  ]:[
    [summary.agents,'匹配智能体'],[summary.ready,'可接单','adGreen'],[summary.busy,'繁忙','adAmber'],[summary.unavailable,'不可接单','adRed']
  ];
  return `<div id="adSummary" class="panel">${cols.map(c=>metric(...c)).join('')}
    ${metric(summary.nodes,'涉及 Mac')+metric(summary.freeSlots,'空闲并发','adBlue')}</div>`;
}
function directoryAgent(row,{role,skill},ids){
  const {agent,node,policy,availability:state}=row;
  const list=role?[role,...policy.roles.filter(id=>id!==role)]:policy.roles;
  const skills=skill&&!row.skills.includes(skill)?[skill,...row.skills.slice(0,4)]:row.skills;
  const skillText=row.skillCount===null?'清单未上报':row.skillCount?
    skills.join('、')+(row.skillCount>skills.length?' 等 '+row.skillCount+' 项':''):'暂无可用技能';
  return `<article class="adAgent" data-node="${esc(node)}" data-agent="${esc(agent)}" data-status="${state}">
    <div class="adIdentity">
      <div><strong>${esc(row.agentName?row.agentName+'（'+agent+'）':agent)}</strong>${row.isDefault?'<span class="adDefault">默认</span>':''}</div>
      <span>${esc(row.name||node)}${row.name&&row.name!==node?' · '+esc(node):''}</span>
      ${ids?.size>1&&ids.has(node)?`<small class="adSharedId">全局有 ${ids.size} 台 Mac 上报相同 ID，请核对设备</small>`:''}
      <small>${esc(row.department||'未分配部门')} · ${esc(row.group||'未分配资源池')}</small>
    </div>
    <div class="adCapabilities">
      <div>岗位 <b>${esc(list.slice(0,4).join('、')||'未分配')}${list.length>4?' 等 '+list.length+' 项':''}</b></div>
      <small>可用技能　${esc(skillText)}</small>
      <small>模型　${esc(row.model||'未上报')}</small>
    </div>
    <div class="adHealth">
      <span class="adBadge">${directoryState[state]}</span>
      ${row.reason&&row.reason!==directoryState[state]?`<span>${esc(row.reason)}</span>`:''}
      ${row.action?`<small>${esc(row.action)}</small>`:''}
    </div>
    <div class="adLoad">
      <span>智能体　<b>${row.active} / ${row.limit}</b></span>
      <span>本机　<b>${row.nodeActive} / ${row.slots}</b></span>
      <small>指定排队 ${row.queued??'—'} · 可用 ${row.freeSlots}</small>
    </div>
    <div class="adActions">
      <a data-ad="detail" href="${agentRoute({id:node},agent)}">详情</a>
      ${executionLink('Directory',node,agent)}
      ${isAdmin()?'<button type="button" class="simple" data-ad="policy">并发与角色</button>':''}
      <button type="button" data-ad="compose" ${state==='unavailable'?'disabled':''}>派单</button>
    </div>
  </article>`;
}
function directoryRole(row){
  return `<article class="adRole" data-role="${esc(row.role)}" data-coverage="${row.coverage}">
    <div class="adIdentity"><strong>${esc(row.role)}</strong><small>${row.nodes} 台 Mac · ${row.agents} 个智能体</small></div>
    <div class="adHealth"><span class="adBadge">${directoryCoverage[row.coverage]}</span>
      <small>可承接 ${row.eligibleNodes} 台 · 有空位 ${row.readyNodes} 台</small></div>
    <div class="adRoster"><span>可接单 ${row.ready} · 繁忙 ${row.busy}</span><small>不可接单 ${row.unavailable} · 执行中 ${row.active}</small></div>
    <div class="adFree">空闲并发 <strong>${row.freeSlots}</strong></div>
    <button type="button" data-ad="members">查看成员${icon('next')}</button>
  </article>`;
}

function renderDirectory(){
  if(!pool||!canOperate()||page!=='agents')return;
  if(directorySession)return directorySession.sync();
  const owner=pool.user.id,access=role(),content=$('#content');
  views.delete(content);
  content.innerHTML=directoryForm();
  const root=$('#adDirectory'),results=$('#adResults'),fields=$('#adFilters');
  const query=$('#adForm'),search=$('#adQ'),reload=$('#adRefresh');
  const defaults=view=>({view,page:1,q:'',node:'',department:'',group:'',role:'',skill:'',desktop:false,status:''});
  let current=defaults('agents'),ticket=0,report=null,timer=null,deadline=0;
  let dirty=false,loading=false,resume=false,needState=false;
  const session=directorySession={sync,refresh:reloadReport,offline,dispose};
  const live=()=>session===directorySession&&page==='agents'&&root.isConnected&&pool?.user.id===owner&&role()===access;
  const visible=()=>live()&&!document.hidden;
  const fresh=()=>report&&performance.now()<deadline&&pool.now<report.now+60000;
  const fingerprint=new Map();
  function clear(){
    ++ticket;
    clearTimeout(timer);
    report=null;
    loading=false;
    reload.disabled=dirty;
    fingerprint.clear();
    results.replaceChildren();
  }
  function dispose(){
    clear();
    document.removeEventListener('visibilitychange',visibility);
    window.removeEventListener('pagehide',suspend);
    window.removeEventListener('pageshow',restore);
  }
  function offline(){
    if(live()&&!dirty)error('控制端连接已中断，请恢复网络后重新查询。');
  }
  function suspend(){
    if(!live()||dirty)return;
    clear();
    resume=true;
    results.innerHTML='<p class="adNotice">回到前台后重新核对目录。</p>';
  }
  function restore(e){if(e.persisted)visibility();}
  function visibility(){
    if(document.hidden)return suspend();
    if(visible()&&resume&&!syncing)reloadReport();
  }
  function sync(){
    if(!visible())return;
    if(resume&&!dirty)return reloadReport();
    if(report&&!fresh())expire();
  }
  function reloadReport(){
    if(visible()&&!dirty&&!loading)return load(current);
  }
  function expire(){
    error('这份目录已超过 60 秒，请刷新后重新核对接单状态。');
  }
  function error(message,retry=true){
    if(!live())return;
    clear();
    results.innerHTML=`<div class="panel adNote" role="alert"><p id="adError">${esc(message)}</p>
      ${retry?'<button type="button" id="adRetry">重新查询</button>':''}</div>`;
    if(retry)$('#adRetry').onclick=reloadReport;
  }

  // Do not replace selects while the user is editing. Keep old exact values
  // explicitly selected if a department or device disappeared in the meantime.
  function choices(filters){
    const nodes=pool.nodes;
    const nodeMap=new Map(nodes.map(n=>[n.id,n.name?n.name+' · '+n.id:n.id]));
    for(const id of pool.registeredNodes||[])if(!nodeMap.has(id))nodeMap.set(id,id+' · 未上报');
    function choose(id,all,values,value){
      if(value&&!values.has(value))values.set(value,directoryName(value)+' · 上次选择');
      const el=$('#ad'+id);
      el.innerHTML=option('',all)+Array.from(values,([k,v])=>option(k,v)).join('');
      el.value=value;
    }
    choose('Node','全部设备',nodeMap,filters.node);
    for(const [key,id,title] of [['department','Department','全部部门'],['group','Group','全部资源池']]){
      const names=[...new Set(nodes.map(n=>n[key]).filter(Boolean))].sort();
      const values=new Map([['!','未分配'],...names.map(name=>[directoryValue(name),name])]);
      choose(id,title,values,directoryValue(filters[key]));
    }
    const roleSet=new Set(),skillSet=new Set();
    for(const n of nodes){
      if(roleSet.size>=200&&skillSet.size>=200)break;
      for(const a of n.machine?.agents||[]){
        for(const role of a.policy?.roles||[])if(roleSet.size<200)roleSet.add(role);
        if(skillSet.size<200)for(const s of a.skills||[])if(skillSet.size<200&&skillReady(s))skillSet.add(s.name);
      }
    }
    $('#adRoleList').innerHTML=selectItems([...roleSet].sort());
    $('#adSkillList').innerHTML=selectItems([...skillSet].sort());
    const roles=filters.view==='roles';
    $('#adAgents').setAttribute('aria-pressed',String(!roles));
    $('#adRoles').setAttribute('aria-pressed',String(roles));
    $('#adStatus').innerHTML=option('',roles?'全部覆盖情况':'全部状态')+options(roles?directoryCoverage:directoryState);
    $('#adStatus').value=filters.status;
    search.placeholder=roles?'搜索岗位名称':'搜索智能体、Mac、模型或技能';
    search.value=filters.q;
    $('#adRole').value=filters.role;
    $('#adSkill').value=filters.skill;
    $('#adDesktop').checked=filters.desktop;
    const labels=[filters.node&&'Mac '+filters.node,filters.department!==''&&'部门 '+(filters.department??'未分配'),
      filters.group!==''&&'资源池 '+(filters.group??'未分配'),filters.role&&'岗位 '+filters.role,
      filters.skill&&'技能 '+filters.skill,filters.status&&(roles?directoryCoverage:directoryState)[filters.status],
      filters.desktop&&'独占桌面'].filter(Boolean);
    $('#adApplied').textContent=labels.join('　·　');
    $('#adApplied').hidden=!labels.length;
  }
  function readFilters(){
    return {view:current.view,page:1,q:search.value,node:$('#adNode').value,
      department:directoryName($('#adDepartment').value),group:directoryName($('#adGroup').value),
      role:$('#adRole').value,skill:$('#adSkill').value,desktop:$('#adDesktop').checked,status:$('#adStatus').value};
  }
  function markDirty(){
    dirty=true;
    resume=false;
    clear();
    $('#adApplied').hidden=true;
    results.innerHTML='<p class="adNotice">筛选条件已改变，点击查询以更新目录。</p>';
  }
  function showFilters(show){
    fields.dataset.expanded=String(show);
    $('#adToggle').setAttribute('aria-expanded',String(show));
  }
  function changeView(view){
    if(view===current.view)return;
    load({...readFilters(),view,q:'',status:''});
  }
  async function load(filters,scroll=false){
    if(!visible())return;
    const {view,role,skill,q}=filters;
    if(invalidSearchText(q,192)||[role,skill].some(invalidHistoryInput)||role&&!portalId.test(role)||
      skill&&!validSkillName(skill)){
      dirty=true;
      showFilters(true);
      error('请核对搜索词（最多 192 字）、岗位 ID 和技能名。精确筛选区分大小写，请勿输入令牌。',false);
      return;
    }
    current=filters;
    resume=dirty=false;
    clear();
    loading=reload.disabled=true;
    const requestNumber=ticket,start=performance.now();
    choices(current);
    results.innerHTML='<p class="adNotice" role="status">正在读取目录…</p>';
    const active=()=>visible()&&requestNumber===ticket;
    try{
      // A policy conflict can make the editor's source older than a new
      // directory response. Re-read both before allowing another edit.
      if(needState||!$('#warning').hidden){
        await refresh(false);
        if(!active())return;
        needState=false;
        choices(current);
      }
      for(const n of pool.nodes)fingerprint.set(n.id,n.machine?.fingerprint);
      const data=await request('agents/directory',filters);
      if(!active())return;
      if(data.view!==view||data.page!==filters.page||!Number.isFinite(data.now)||!Array.isArray(data.items))
        throw Error('目录响应不完整，请重新查询。');
      report=data;
      deadline=start+60000;
      if(!fresh())return expire();
      render(data,filters);
      timer=setTimeout(expire,deadline-performance.now());
      if(scroll)results.scrollIntoView({block:'start'});
    }catch(err){
      if(active())error(err.status?err.message:'暂时无法读取目录，请检查网络后重试。');
    }finally{
      if(active())loading=reload.disabled=false;
    }
  }
  function render(data,filters){
    const {view,page,pageSize,total,summary,items,unreportedNodes,now}=data;
    const shared=new Map();
    if(view==='agents'){
      for(const {agent} of items)shared.set(agent,new Set());
      for(const n of pool.nodes)for(const a of n.machine?.agents||[])shared.get(a.id)?.add(n.id);
    }
    const roles=view==='roles',count=Math.max(1,Math.ceil(total/pageSize));
    const note=roles?'可承接设备包含繁忙的 Mac。岗位间可能共用设备，空位不可相加。':
      '执行数 / 并发上限。同机智能体共享并发，空闲并发按 Mac 合并。';
    const emptyHint=page>1?'本页暂无记录，请返回前一页或首页。':
      roles?'没有匹配的岗位。请检查筛选条件，管理员可在智能体的「并发与角色」中分配岗位。':
        '没有匹配的智能体。请检查筛选条件，或前往 <a href="#nodes">节点管理</a> 核对设备接入与上报情况。';
    results.innerHTML=`${directorySummary(summary,roles)}
      <div class="adCaption"><span>${note}${filters.desktop?' 独占桌面每台最多一个空位。':''}</span>
        <small>${esc(clock(now))} 查询 · 60 秒后需刷新</small></div>
      ${unreportedNodes?`<p class="adMissing">此设备范围内另有 ${unreportedNodes} 台 Mac 未上报清单，未计入统计。</p>`:''}
      ${items.length?`<div class="panel adRows">${items.map(row=>roles?directoryRole(row):directoryAgent(row,filters,shared.get(row.agent))).join('')}</div>`:
        `<p class="panel adNotice">${emptyHint}</p>`}
      <div class="adPaging"><span>共 ${appCount(total)} 项 · 第 ${page} / ${count} 页</span>
        ${page>2?'<button type="button" id="adFirst" class="simple">首页</button>':''}
        <button id="adPrev" type="button" ${page===1?'disabled':''}>上一页</button>
        <button id="adNext" type="button" ${page>=count?'disabled':''}>下一页</button>
      </div>`;
    $('#adPrev').onclick=()=>load({...current,page:page-1},true);
    $('#adNext').onclick=()=>load({...current,page:page+1},true);
    if($('#adFirst'))$('#adFirst').onclick=()=>load({...current,page:1},true);
  }

  function validate(row){
    const n=findNode(row.node),agent=machineAgent(n,row.agent);
    if(!visible()||!fresh()||!$('#warning').hidden||!n||!agent||fingerprint.get(n.id)!==n.machine.fingerprint||
        (n.department||'')!==(row.department||'')||(n.group||'')!==(row.group||'')||
        JSON.stringify(agentPolicy(agent))!==JSON.stringify(agentPolicy(row)))
      throw Error('设备或智能体信息已变化，请刷新后重新核对。');
    return {n,agent};
  }
  function manage(row,n,agent){
    if(!isAdmin())return;
    const revision=ticket;
    agentSettings(n,agent,{
      current:()=>live()&&editor.open,
      validate(){
        if(revision!==ticket)throw Error('目录信息已更新，请关闭后重新核对。');
        validate(row);
      },
      stop(err){
        editHandler=null;
        $('#save').disabled=true;
        const message=err.name==='Error'?err.message:'没有收到保存结果，请关闭弹窗并重新查询，核对当前设置。';
        needState=true;
        error(message);
        return message;
      }
    });
  }
  function composeFor(row,n){
    if(row.availability==='unavailable'||!n.agents.includes(row.agent)||nodeStatus(n)!=='online'||
        current.skill&&!listReadySkills(n,row.agent).includes(current.skill))
      return error('智能体的接单状态或技能已变化，请重新查询。');
    if(!compose('',row.agent))return;
    const f=form.elements;
    f.pin.value=row.node;
    f.byRole.value='agent';
    f.agent.value=row.agent;
    f.skill.value=current.skill;
    f.desktop.checked=current.desktop;
    if(f.pin.value!==row.node||f.agent.value!==row.agent||f.skill.value!==current.skill){
      $('#composer').close();
      return error('派单目标有变，请重新查询。');
    }
    $('#scheduling').open=!!(current.skill||current.desktop);
    routeSuggestions();
    availability();
  }
  results.addEventListener('click',e=>{
    const control=e.target.closest('[data-ad]');
    if(!control||control.dataset.ad==='executions')return;
    if(!visible()||!fresh()||dirty||submitting){
      e.preventDefault();
      if(visible()&&!fresh())expire();
      return;
    }
    const verb=control.dataset.ad;
    if(verb==='members'){
      const role=control.closest('.adRole').dataset.role;
      if(report.items.some(r=>r.role===role))load({...current,view:'agents',role,status:'',q:'',page:1});
      return;
    }
    const {node,agent}=control.closest('.adAgent').dataset;
    const row=report.items.find(r=>r.node===node&&r.agent===agent);
    try{
      const source=validate(row);
      if(verb==='policy')manage(row,source.n,source.agent);
      if(verb==='compose')composeFor(row,source.n);
    }catch(err){
      e.preventDefault();
      needState=true;
      error(err.message);
    }
  });
  root.querySelector('#adAgents').onclick=()=>changeView('agents');
  root.querySelector('#adRoles').onclick=()=>changeView('roles');
  query.addEventListener('input',markDirty);
  query.onsubmit=e=>{e.preventDefault();load(readFilters());};
  reload.onclick=()=>{needState=true;reloadReport();};
  $('#adToggle').onclick=()=>showFilters(fields.dataset.expanded!=='true');
  $('#adReset').onclick=()=>{showFilters(false);load(defaults(current.view));};
  document.addEventListener('visibilitychange',visibility);
  window.addEventListener('pagehide',suspend);
  window.addEventListener('pageshow',restore);
  load(current);
}
