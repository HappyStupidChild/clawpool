'use strict';

// The selection belongs only to this navigation. Neither grant searches nor
// the maintenance scenario are part of the URL or persisted across sessions.
let coverageSession=null,coverageOrigin='nodes',coverageTransfer=null;
function resetCoverage(){
  coverageSession?.dispose();
  coverageSession=null;
  coverageOrigin=pool&&['users','apps','nodes'].includes(page)?page:'nodes';
  if(!pool||location.hash!=='#coverage')coverageTransfer=null;
}
function coverageEntry(place){
  return isAdmin()?`<a class="adLink" href="#coverage" id="cv${place}">${icon('flow')}授权覆盖</a>`:'';
}
function startCoverageBatch(){
  if(!pool||!isAdmin()||page!=='nodes'||deviceId||!batch.size||batch.size>50)return;
  coverageTransfer={owner:pool.user.id,ids:[...batch]};
  location.hash='coverage';
}

const coverageLabels={
  all:'全部授权',unavailable:'无匹配',single:'仅一台',multiple:'多台匹配',
  lost:'失去覆盖',affected:'受影响',ready:'可接单',busy:'全部繁忙',quota:'额度已满',approval:'逐次审批'
};
function coverageLayout(){
  const metric=key=>`<button type="button" data-state="${key}" aria-pressed="false">
    <span>${coverageLabels[key]}</span><strong></strong></button>`;
  return `<div class="cvTop">
    <a href="#${coverageOrigin}" id="cvBack">${icon('next')}返回${titles[coverageOrigin]}</a>
    <span id="cvStamp"></span>
    <button type="button" id="cvRefresh" class="simple">${icon('refresh')}刷新</button>
  </div>
  <div class="panel cvTools">
    <div class="cvIntro">
      <div><h2>有几台 Mac 能接单？</h2><p>逐项检查员工与应用授权，无需建任务。</p></div>
      <button type="button" id="cvChoose" aria-haspopup="dialog" title="选择计划暂停接单的设备">${icon('server')}选择设备</button>
    </div>
    <div id="cvSimulation" hidden>
      <div><strong id="cvScenario"></strong>
        <p>按当前授权和设备状态计算暂停接单后的影响。评估不会暂停接单或删除设备。</p>
        <p id="cvNextStep"></p>
      </div>
      <div class="cvActions">
        <button type="button" id="cvClear">退出评估</button>
        <button type="button" class="primary" id="cvMaintain" aria-haspopup="dialog" disabled hidden>去维护检查</button>
      </div>
    </div>
    <form id="cvForm" autocomplete="off" role="search">
      <label class="cvSearchBox">${icon('searchIcon')}<input id="cvQ" type="search" placeholder="账号、部门、能力等"
        maxlength="120" spellcheck="false" autocapitalize="off" aria-label="搜索员工或应用 ID、部门、能力、智能体、岗位、标签或技能"></label>
      <button id="cvToggle" type="button" aria-controls="cvFilters" aria-expanded="false">${icon('controls')}筛选</button>
      <div id="cvFilters">
        <select id="cvKind" aria-label="授权来源">${options({'':'全部来源',employee:'员工',application:'应用'})}</select>
        <select id="cvTarget" aria-label="派单目标类型">${options({'':'全部目标',role:'岗位',agent:'智能体'})}</select>
        <input id="cvOwner" type="text" maxlength="64" aria-label="精确匹配员工或应用 ID" placeholder="精确匹配账号 ID"
          spellcheck="false" autocapitalize="off">
      </div>
      <button type="submit" class="primary" id="cvSearch">查询</button>
      <button type="button" class="simple" id="cvReset">重置</button>
    </form>
    <details id="cvGuide"><summary>如何判断暂停接单的影响</summary>
      <p>选择 1 至 50 台 Mac，评估后先看「失去覆盖」。这类授权原本有匹配设备，移出后归零。「受影响」包含所有匹配设备减少的授权。「无匹配」也包括原本就没有合适设备的授权。</p>
      <p>一名员工的一个智能体或岗位、一项已发布的应用能力各算一项授权。每项按不同的 Mac 数量统计，多名智能体共用一台 Mac 仍算一台。匹配设备包括繁忙设备，只有一台时没有备用。空位可能重叠，不能跨授权相加。</p>
      <p>可接单仅反映设备条件。应用额度与逐次审批单独计算，可能同时命中。点击「实际预检」可按当前配置检查设备，仍包含评估中选定的设备。</p>
    </details>
    <div id="cvPractice" hidden></div>
  </div>
  <p role="status" id="cvStatus" hidden></p>
  <div id="cvError" role="alert" hidden><p></p><button type="button" id="cvRetry">重试</button></div>
  <div id="cvResults" hidden>
    <div id="cvSummary" role="group" aria-label="按授权状态筛选">
      <div class="cvCounts">${['all','unavailable','single','multiple','lost','affected'].map(metric).join('')}</div>
      <div class="cvStates">${['ready','busy','quota','approval'].map(metric).join('')}</div>
    </div>
    <div class="cvCaption"><h2 tabindex="-1">授权明细</h2><span id="cvTotal" role="status"></span></div>
    <div id="cvRows"></div>
    <div id="cvPager" hidden><span id="cvPages"></span>
      <button type="button" id="cvPrev">上一页</button><button type="button" id="cvNext">下一页</button></div>
  </div>`;
}

function coverageRow(item,simulation){
  const {kind,owner,capability,agent,byRole,quota,approval,limits,department,current,after,lost,affected}=item;
  const app=kind==='application';
  const name=(app?'应用 '+owner+' 能力 '+capability:'员工 '+owner)+(byRole?' 岗位 ':' 智能体 ')+agent;
  const constraints=[item.tag&&'标签 '+item.tag,item.skill&&'技能 '+item.skill,item.desktop&&'独占桌面'].filter(Boolean);
  const state=after.availability;
  const before=simulation?`<span>${current.eligible} → </span>`:'';
  const device=after.only?'唯一设备 '+after.only:lost&&current.only?'原设备 '+current.only:'';
  const slots=after.eligible?`<small>${after.ready} 台可接单 · ${after.busy} 台繁忙 · ${after.freeSlots} 个空位</small>`:'';
  return `<article class="cvRow" data-kind="${kind}" data-owner="${esc(owner)}" data-capability="${esc(capability)}"
      data-agent="${esc(agent)}" data-role="${byRole}" data-eligible="${after.eligible}" data-availability="${state}"
      data-lost="${lost}" data-affected="${affected}" data-quota="${quota}" data-approval="${approval}">
    <div class="cvIdentity">
      <div><small>${app?'应用':'员工'}</small><strong>${esc(owner)}</strong></div>
      <span>${app?'能力':'部门'} · ${esc(capability||department||'未指定')}</span>
    </div>
    <div class="cvTargetInfo">
      <div>${icon(byRole?'people':'agentsIcon')}${byRole?'岗位':'智能体'} · ${esc(agent)}</div>
      ${constraints.length?`<small>${esc(constraints.join(' · '))}</small>`:''}
    </div>
    <div class="cvMatch">
      <div><strong>${before}${after.eligible} 台匹配</strong>
        <b class="cvBadge">${lost?'失去覆盖':coverageLabels[state]}</b>
        ${affected&&!lost?'<b class="cvAffected">受影响</b>':''}</div>
      ${device?`<span>${esc(device)}</span>`:''}${slots}
    </div>
    <button type="button" class="cvCheck" aria-haspopup="dialog" aria-label="实际预检 ${esc(name)}"
      data-action="${app?'appPreflight':'memberPreflight'}" data-id="${esc(owner)}"
      data-capability="${esc(capability)}" data-target="${byRole?'role':'agent'}:${esc(agent)}">实际预检${icon('next')}</button>
    ${app?`<div class="cvLimits">
      ${item.submissionsPaused?'<b>已暂停新单</b>':''}${quota?'<b>额度已满</b>':''}${approval?'<b>逐次审批</b>':''}
      <small>应用未完成 ${limits.active}/${limits.maxActive} · 今日 ${limits.today}/${limits.dailyLimit}（UTC）</small>
    </div>`:''}
    ${state==='ready'?'':`<p class="cvCause"><strong>${esc(after.reason)}</strong> · ${esc(after.action)}</p>`}
  </article>`;
}

function coveragePicker(exclude,apply){
  const dialog=document.createElement('dialog'),chosen=new Set(exclude);
  const nodes=new Map(pool.nodes.map(node=>[node.id,node]));
  const ids=[...new Set([...chosen,...nodes.keys()])];
  const get=id=>dialog.querySelector('#cv'+id);
  dialog.id='cvPicker';
  dialog.setAttribute('aria-labelledby','cvPickTitle');
  dialog.innerHTML=`<div class="dialogHead">
      <h2 id="cvPickTitle" tabindex="-1" autofocus>选择计划暂停接单的 Mac</h2>
      <button type="button" class="simple" id="cvClose" aria-label="关闭设备选择">${icon('x')}</button>
    </div>
    <div class="cvPickFind">
      <p>选择 1 至 50 台设备。只计算影响，不修改设备或任务。</p>
      <input type="search" id="cvFind" autocomplete="off" maxlength="120" aria-label="搜索待评估设备"
        placeholder="搜索设备 ID、名称、部门或资源池" spellcheck="false" autocapitalize="off">
    </div>
    <div id="cvList">
      ${ids.map(id=>{
        const n=nodes.get(id);
        const state=!n?'已移除，请取消选择':!n.online?'离线':n.maintenance?'维护中':n.paused?'暂停接单':'在线';
        return `<label><input type="checkbox" data-cv-node="${esc(id)}" ${chosen.has(id)?'checked':''}>
          <span><strong>${esc(id)}</strong><small>${esc([n?.name!==id&&n?.name,n?.department,n?.group].filter(Boolean).join(' · '))}</small></span>
          <small>${state}</small></label>`;
      }).join('')}
      <p id="cvNoNodes" hidden>${ids.length?'没有符合搜索条件的设备。':'暂无登记设备，请先到「节点管理」接入 Mac。'}</p>
    </div>
    <div class="cvPickFoot">
      <div><span id="cvCount" role="status"></span><button class="simple" id="cvNone" type="button">清空选择</button></div>
      <button type="button" id="cvCancel">取消</button>
      <button type="button" id="cvApply" class="primary">移出影响评估</button>
    </div>`;
  const checks=[...dialog.querySelectorAll('[data-cv-node]')];
  function sync(){
    const q=get('Find').value.trim().toLowerCase();
    let hidden=0,shown=0;
    for(const input of checks){
      const row=input.closest('label'),id=input.dataset.cvNode;
      input.checked=chosen.has(id);
      input.disabled=!input.checked&&(!nodes.has(id)||chosen.size>=50);
      row.hidden=!row.textContent.toLowerCase().includes(q);
      if(!row.hidden)shown++;
      else if(input.checked)hidden++;
    }
    get('NoNodes').hidden=!!shown;
    get('Count').textContent=`已选 ${chosen.size} / 50 台`+(hidden?'（含隐藏的 '+hidden+' 台）':'');
    get('None').disabled=!chosen.size;
    get('Apply').disabled=!chosen.size||chosen.size>50||[...chosen].some(id=>!nodes.has(id));
  }
  get('Find').oninput=()=>{get('List').scrollTop=0;sync();};
  get('None').onclick=()=>{chosen.clear();sync();};
  get('List').onchange=event=>{
    const input=event.target;
    if(input.checked)chosen.add(input.dataset.cvNode);
    else chosen.delete(input.dataset.cvNode);
    sync();
  };
  get('Close').onclick=get('Cancel').onclick=()=>dialog.close();
  get('Apply').onclick=()=>{
    if(get('Apply').disabled)return;
    dialog.close();
    apply([...chosen]);
  };
  dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);
  sync();
  dialog.showModal();
  return dialog;
}

function renderCoverage(){
  if(!pool||!isAdmin())return;
  if(coverageSession)return coverageSession.sync();
  const host=$('#content'),root=document.createElement('section');
  const owner=pool.user.id,account=activeToken,events=new AbortController();
  const get=id=>root.querySelector('#cv'+id);
  let exclude=coverageTransfer?.owner===owner?coverageTransfer.ids:[];
  coverageTransfer=null;
  let picker=null,filter='',generation=0,current=1,dirty=false,resume=false,stamp=0,received=0;
  const session=coverageSession={sync,refresh:reload,offline,dispose};
  const live=()=>coverageSession===session&&page==='coverage'&&root.isConnected&&pool?.user.id===owner&&isAdmin();
  root.id='cvPage';
  root.innerHTML=coverageLayout();
  views.delete(host);
  host.replaceChildren(root);

  function closePicker(){
    if(picker){picker.close();picker.remove();picker=null;}
  }
  function dispose(){
    generation++;
    events.abort();
    closePicker();
    root.remove();
  }
  function clear(message=''){
    generation++;
    stamp=0;
    get('Maintain').disabled=true;
    get('Stamp').textContent='';
    get('Error').hidden=true;
    get('Error').querySelector('p').textContent='';
    get('Results').hidden=true;
    get('Rows').replaceChildren();
    get('Total').textContent=get('Pages').textContent='';
    for(const value of get('Summary').querySelectorAll('strong'))value.textContent='';
    get('Status').textContent=message;
    get('Status').hidden=!message;
  }
  function offline(){
    if(!live())return;
    resume=true;
    clear('等待重新同步，已清除上次的检查结果。');
    delete get('Practice').dataset.created;
    get('Practice').replaceChildren();
    get('Practice').hidden=get('Simulation').hidden=true;
    get('Scenario').textContent='';
    get('Choose').disabled=true;
    closePicker();
    resetPreflight();
  }
  function syncMaintenance(){
    const button=get('Maintain'),hint=get('NextStep');
    const stale=stamp&&(pool.now-stamp>=60000||performance.now()-received>=60000);
    const chosen=exclude.map(findNode);
    const missing=chosen.some(n=>!n);
    button.hidden=!!pool.demo||!exclude.length;
    button.disabled=button.hidden||!stamp||stale||missing||!operationOnline()||
      activeToken!==account||sessionStorage.getItem(tokenKey)!==account;
    const paused=chosen.length&&chosen.every(n=>n?.paused);
    button.textContent=paused?'查看排空状态':'去维护检查';
    hint.textContent=button.hidden?'':missing?'设备清单已变化，请重新选择。':stale?
      '评估已过期，请刷新后重新核对。':paused?'所选设备已暂停接单。可在节点管理恢复接单。':
      '如需暂停，进入维护检查并确认。可在节点管理恢复接单。';
    if(stale)get('Stamp').textContent='快照已超过 1 分钟，请刷新';
  }
  function sync(){
    if(!live())return;
    if(document.hidden||!$('#warning').hidden)return offline();
    get('Choose').disabled=false;
    get('Simulation').hidden=!exclude.length;
    const scenario=exclude.length?`移出影响评估 · ${exclude.length} 台 · ${exclude.slice(0,2).join('、')}${exclude.length>2?' 等':''}`:'';
    if(get('Scenario').textContent!==scenario)get('Scenario').textContent=scenario;
    const pickerLabel=exclude.length?'重选设备':'选择设备';
    if(get('Choose').textContent!==pickerLabel)get('Choose').innerHTML=icon('server')+pickerLabel;
    const practice=get('Practice');
    practice.hidden=!pool.approvalDemo;
    if(pool.approvalDemo){
      const created=!!appById('approval-lab');
      if(practice.dataset.created!==String(created)){
        practice.dataset.created=created;
        practice.innerHTML=created?'试试选择 mini-03 评估移出影响，检查演练应用的 report 能力是否仍有设备可用。':
          '<p>首次试用？确认创建模拟应用与 3 条待审批请求，就能在这里检查覆盖。</p><button type="button" id="cvDemo" data-action="approvalDemo">演练应用审批</button>';
      }
    }else practice.replaceChildren();
    syncMaintenance();
  }
  async function reload(explicit){
    if(!live()||document.hidden||!$('#warning').hidden||(!explicit&&!resume))return;
    resume=false;
    if(dirty)return clear('条件已更改，点击「查询」更新结果。');
    await load(current);
  }
  function problem(message,retry=true){
    clear();
    get('Error').querySelector('p').textContent=message;
    get('Error').hidden=false;
    get('Retry').hidden=!retry;
  }
  function show(data,focus){
    const {total,items,counts,pageSize,now,demo}=data;
    stamp=now;
    received=performance.now();
    syncMaintenance();
    const simulation=!!exclude.length;
    get('Stamp').textContent=(demo?'演示快照':'快照')+' · '+clock(now);
    get('Status').hidden=true;
    get('Results').hidden=false;
    get('Summary').classList.toggle('cvSim',simulation);
    for(const button of get('Summary').querySelectorAll('[data-state]')){
      const key=button.dataset.state;
      button.hidden=!simulation&&['lost','affected'].includes(key);
      button.setAttribute('aria-pressed',String(key===(filter||'all')));
      button.querySelector('strong').textContent=counts[key];
    }
    get('Total').textContent=`${filter?coverageLabels[filter]+' · ':''}${total} 项（筛选范围内共 ${counts.employees} 名员工、${counts.applications} 个应用）`;
    const constrained=filter||get('Q').value.trim()||get('Kind').value||get('Target').value||get('Owner').value.trim();
    const empty=demo?'暂无在用授权，可到<a href="#apps">应用接入</a>试用模拟应用。':
      '还没有在用的授权。可到<a href="#users">用户权限</a>设置员工目标，或到<a href="#apps">应用接入</a>发布能力。';
    get('Rows').innerHTML=items.length?items.map(item=>coverageRow(item,simulation)).join(''):
      `<div class="cvEmpty panel">${constrained?'没有符合条件的授权。<button type="button" class="simple" id="cvAll">重置筛选</button>':
        empty}</div>`;
    if(get('All'))get('All').onclick=reset;
    const pages=Math.ceil(total/pageSize);
    get('Pager').hidden=pages<2;
    get('Pages').textContent=`第 ${current} / ${pages} 页`;
    get('Prev').disabled=current<=1;
    get('Next').disabled=current>=pages;
    if(focus){
      const caption=root.querySelector('.cvCaption h2');
      caption.focus({preventScroll:true});
      caption.scrollIntoView({block:'start'});
    }
  }
  async function load(number=1,focus=false){
    if(!live())return;
    if(document.hidden||!$('#warning').hidden)return offline();
    resume=dirty=false;
    current=number;
    clear('正在核对授权和设备…');
    const ticket=generation;
    const query={q:get('Q').value.trim(),kind:get('Kind').value,target:get('Target').value,owner:get('Owner').value.trim(),filter,exclude,page:number};
    if(!executionSafe(query.q)||query.owner&&!executionId(query.owner))
      return problem('请检查搜索词和账号 ID，并移除令牌等敏感信息。',false);
    try{
      const data=await request('dispatch/coverage',query);
      if(ticket!==generation||!live())return;
      if(document.hidden||!$('#warning').hidden)return offline();
      if(!data?.counts||!!data.demo!==!!pool.demo||!Array.isArray(data.items)||!Number.isFinite(data.now)||data.page!==number||
        !Number.isInteger(data.total)||!(data.pageSize>0)||!Array.isArray(data.exclude)||
        data.exclude.length!==exclude.length||data.exclude.some((id,i)=>id!==exclude[i]))throw Error();
      const last=Math.max(1,Math.ceil(data.total/data.pageSize));
      if(number>last)return load(last,focus);
      show(data,focus);
    }catch(error){
      if(ticket!==generation||!live())return;
      problem(error.status?error.message:'未收到有效结果，请检查控制端连接后重试。');
    }
  }
  function reset(){
    get('Form').reset();
    filter='';
    get('Toggle').setAttribute('aria-expanded','false');
    return load();
  }
  get('Form').oninput=()=>{
    dirty=true;
    filter='';
    clear('条件已更改，点击「查询」更新结果。');
  };
  get('Form').onsubmit=event=>{event.preventDefault();load();};
  get('Toggle').onclick=event=>{
    const button=event.currentTarget;
    button.setAttribute('aria-expanded',String(button.getAttribute('aria-expanded')!=='true'));
  };
  get('Reset').onclick=reset;
  get('Refresh').onclick=()=>refresh();
  get('Retry').onclick=()=>load(current);
  get('Choose').onclick=()=>{
    if(!live()||!$('#warning').hidden)return;
    closePicker();
    picker=coveragePicker(exclude,ids=>{
      if(!live())return;
      exclude=ids;
      filter='';
      sync();
      load();
    });
  };
  get('Maintain').onclick=()=>{
    if(!live()||location.hash!=='#coverage'||submitting||document.querySelector('dialog[open]'))return;
    syncMaintenance();
    if(get('Maintain').disabled)return;
    // Only carry the selection. The maintenance dialog fetches its own snapshot
    // and requires fresh consent before the server may change any intake switch.
    const ids=[...exclude];
    history.pushState(null,'','#nodes');
    route();
    if(page!=='nodes'||deviceId||!pool||!isAdmin()||pool.user.id!==owner||activeToken!==account)return;
    for(const id of ids)batch.add(id);
    nodeList.sync();
    openMaintenance(ids);
  };
  get('Clear').onclick=()=>{
    exclude=[];
    if(['lost','affected'].includes(filter))filter='';
    sync();
    load();
  };
  get('Summary').onclick=event=>{
    const key=event.target.closest('[data-state]')?.dataset.state;
    if(!key)return;
    filter=key===filter||key==='all'?'':key;
    load();
  };
  get('Prev').onclick=()=>load(current-1,true);
  get('Next').onclick=()=>load(current+1,true);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)offline();},{signal:events.signal});
  window.addEventListener('pagehide',offline,{signal:events.signal});
  sync();
  load();
}
