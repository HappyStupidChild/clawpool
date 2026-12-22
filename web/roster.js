'use strict';

// Only a single eligible target may be preselected on entry. Once the
// operator has made a choice, a poll must never silently switch its ID.
let firstChoice=null;
function resetFirstAgent(){
  if(firstChoice)firstChoice.field.readOnly=false;
  firstChoice=null;
  delete form.dataset.guided;
  const select=$('#firstAgent');
  select.required=false;
  select.replaceChildren();
  select.oninput=select.onchange=null;
  $('#testNote').hidden=true;
  $('#firstNode').textContent=$('#firstHint').textContent='';
  $('#jobPreflight').disabled=false;
}
function startFirstAgent(node){
  const field=form.elements.agent;
  // The visible select owns constraint validation. Keep the hidden field
  // in FormData without letting the browser focus an invisible input.
  field.readOnly=true;
  firstChoice={node:node.id,field,initial:true,signature:null,options:'',lost:false};
  $('#firstNode').textContent=node.id;
  const select=$('#firstAgent');
  select.required=true;
  select.oninput=select.onchange=()=>{
    if(!firstChoice)return;
    firstChoice.lost=false;
    firstChoice.signature=null;
    form.dataset.requestId=crypto.randomUUID();
    $('#formError').textContent='';
    availability();
  };
  $('#testNote').hidden=false;
}
function syncFirstAgent(){
  const session=firstChoice;
  if(!session||!pool)return false;
  const select=$('#firstAgent'),n=findNode(session.node);
  const online=$('#warning').hidden&&n&&hasAgent(n)&&isAdmin()&&n.machine?.ready&&n.machine.gateway;
  const candidates=online?n.machine.agents.filter(a=>n.agents.includes(a.id)&&!a.policy?.paused):[];
  const options=option('','请选择本机智能体')+candidates.map(a=>option(a.id,
    (a.name?a.name+'（'+a.id+'）':a.id)+(a.isDefault?' · 默认':'')+(a.dispatch?.availability==='busy'?' · 繁忙':''))).join('');
  const current=select.value;
  if(session.options!==options){
    select.innerHTML=options;
    session.options=options;
    select.value=session.initial&&candidates.length===1?candidates[0].id:current;
  }
  session.initial=false;
  let member=candidates.find(a=>a.id===select.value);
  const signature=member?JSON.stringify([member.id,n.workerVersion,n.machine.fingerprint,n.machine.version,n.machine.model,member.model]):null;
  if(session.signature&&session.signature!==signature){
    session.lost=true;
    member=null;
  }
  if(!member)select.value='';
  session.signature=member?signature:null;
  const f=form.elements;
  f.pin.value=session.node;
  f.byRole.value='agent';
  f.agent.value=member?.id||'';
  const eligible=!!member&&f.pin.value===session.node;
  $('#jobPreflight').disabled=!eligible;
  const note=!$('#warning').hidden?'连接中断，请恢复后重新选择。':!candidates.length?
    '当前设备没有可供联调的智能体，请检查设备和授权。':session.lost?
    '刚才选择的目标已变化，请重新选择。':!member?'请核对目标。同一台 Mac 可配置多个智能体。':
    [member.name?member.name+'（'+member.id+'）':member.id,member.model||n.machine.model||'跟随本机模型',
      member.dispatch?.availability==='busy'?member.dispatch.reason+'，提交后将排队':'当前有空位'].join(' · ');
  if($('#firstHint').textContent!==note)$('#firstHint').textContent=note;
  return eligible;
}


// Keep the filter controls and their selection ranges mounted as the
// surrounding device header and the live member inventory change.
const memberRoster=(()=>{
  let state=null;
  const filters={'':'全部状态',free:'有空位',busy:'并发已满',waiting:'有指定排队',inactive:'暂不可用',
    unknown:'未获取技能',untested:'近 24 小时无匹配试单'};
  function clear(){
    if(!state)return;
    state.root.remove();
    state=null;
  }
  function mount(n){
    clear();
    const host=$('#content'),root=document.createElement('div'),staff=canOperate();
    state={root,id:n.id,staff,focus:false,chosen:'',n:null,entries:[],selected:null};
    const choices=Object.entries(filters).filter(([k])=>staff||k!=='untested').map(([k,v])=>option(k,v)).join('');
    root.innerHTML=`<div id="roHead"></div>
      <section class="deviceBody">
        <div class="agentWorkspace">
          <section class="panel agentRoster">
            <div class="sectionHead"><h2>本机智能体</h2><span id="roAdd"></span></div>
            <div id="roSummary"></div>
            <div id="roExtend"></div>
            <div id="roFields">
              <label>${icon('searchIcon')}<input id="roSearch" type="search" aria-label="搜索本机智能体名称、ID、岗位、模型或技能"
                placeholder="搜 ID、岗位、模型或技能" maxlength="192" autocomplete="off" autocorrect="off"
                spellcheck="false" autocapitalize="none" enterkeyhint="search"></label>
              <div><select id="roFilter" aria-label="筛选本机智能体">${choices}</select>
                <button type="button" id="roReset" class="simple">重置</button></div>
              <div><small id="roCount" role="status"></small>
                <button type="button" id="roLocate" class="simple">定位当前</button></div>
            </div>
            <div class="roster" aria-label="匹配的本机智能体" data-scroll-key="agents"></div>
            <p id="roCaption"></p>
          </section>
          <div class="agentPanel"></div>
        </div>
      </section>`;
    views.delete(host);
    host.replaceChildren(root);
    const redraw=()=>{paint();$('.roster').scrollTop=0;};
    $('#roSearch').oninput=redraw;
    $('#roFilter').onchange=redraw;
    $('#roSearch').onkeydown=event=>{
      if(event.key==='Enter'&&!event.isComposing){
        event.preventDefault();
        event.currentTarget.blur();
        $('.roster a')?.focus();
      }
    };
    const reset=()=>{
      $('#roSearch').value='';
      $('#roFilter').value='';
      redraw();
    };
    $('#roReset').onclick=reset;
    $('#roLocate').onclick=()=>{
      reset();
      const link=$('.roster a[aria-current]');
      if(link){link.focus({preventScroll:true});link.scrollIntoView({block:'nearest'});}
    };
    root.addEventListener('click',event=>{
      const link=event.target.closest('.roster a');
      if(link&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey){
        state.focus=true;
        if(link.hash===location.hash)focusSelected();
      }
      if(event.target.closest('#roBack'))$('#roSearch').focus();
      if(event.target.closest('#roTrial')){
        const a=state.selected;
        if(a&&live(a.id))openReadiness([state.id],a.id);
      }
    });
  }
  function row(n,a){
    const roles=a.roles.length?a.roles.join('、'):'';
    return `<a href="${agentRoute(n,a.id)}" data-id="${esc(a.id)}" data-availability="${a.availability}"
      ${a.id===state.chosen?'aria-current="page"':''}>
      <div><strong>${esc(a.label)}</strong><small>${esc(a.statusText)}</small></div>
      ${roles?`<p>${esc(roles)}</p>`:''}
      ${a.permitted?loadBar(a.active,a.limit,a.limit===n.slots):
        a.active?`<p>在途任务 ${a.active} 个</p>`:''}
      ${a.queued?`<p class="roQueue">指定排队 ${a.queued}</p>`:''}
    </a>`;
  }
  function paint(){
    if(!state?.n)return;
    const {n,entries,chosen}=state;
    const q=$('#roSearch').value.trim().toLowerCase(),filter=$('#roFilter').value;
    const match=a=>!filter||
      filter==='free'&&a.availability==='ready'||
      filter==='busy'&&a.availability==='busy'||
      filter==='inactive'&&a.availability==='unavailable'||
      filter==='waiting'&&a.queued>0||
      filter==='unknown'&&!Array.isArray(a.skills)||
      filter==='untested'&&a.permitted&&!a.trial;
    const found=entries.filter(a=>match(a)&&(!q||a.search.includes(q)));
    const target=found.find(a=>a.id===chosen);
    state.selected=target;
    const list=$('.roster'),panel=$('.agentPanel');
    const oldLink=list.contains(document.activeElement)?document.activeElement.dataset.id:'';
    const oldScroll=list.scrollTop;
    update(list,found.map(a=>row(n,a)).join('')||
      `<p class="roEmpty">${entries.length?'没有匹配项，请调整筛选。':'未上报本机智能体。'}</p>`);
    list.scrollTop=oldScroll;
    if(oldLink)[...list.children].find(a=>a.dataset.id===oldLink)?.focus({preventScroll:true});
    const count='匹配 '+found.length+' / '+entries.length;
    if($('#roCount').textContent!==count)$('#roCount').textContent=count;
    $('#roLocate').disabled=!entries.some(a=>a.id===chosen);
    if(target){
      update(panel,agentDetails(n,target));
      return;
    }
    const missing=!entries.some(a=>a.id===chosen);
    const message=!entries.length?'未收到智能体清单，请先刷新设备信息。':
      missing?'智能体不在最近上报的清单中。请重新选择。':'当前智能体不在筛选结果里。请选择一个成员，或点「定位当前」恢复原选择。';
    update(panel,`<section class="panel inset"><h2>${esc(chosen)||'本机智能体'}</h2>
      <p class="roEmpty">${message}</p>${missing&&chosen?executionLink('Agent',n.id,chosen):''}
      ${entries.length?'':toolsFor(n,'probe','刷新设备信息')}</section>`);
  }
  function render(n,head){
    if(state?.id!==n.id||state.staff!==canOperate()||!state.root.isConnected)mount(n);
    update($('#roHead'),head);
    const add=toolsFor(n,'agent.add','添加智能体'),limit=n.mock?256:512;
    const atLimit=n.machine?.inventoryOverflow||n.machine?.agents?.length>=limit;
    update($('#roExtend'),extendTool(n,'扩展接单授权'));
    update($('#roAdd'),add&&atLimit?'<small>已达 '+limit+' 名成员的发现上限，无法继续添加</small>':add);
    const connected=$('#warning').hidden,usable=connected&&nodeStatus(n)==='online';
    const trials=new Map();
    if(state.staff)for(const t of pool.evidence?.trialSuccesses||[]){
      if(t.node===n.id&&t.updatedAt<=pool.now&&pool.now-t.updatedAt<=86400000)trials.set(t.agent,t.updatedAt);
    }
    state.n=n;
    state.entries=(n.machine?.agents||[]).map(a=>agentView(n,a,connected,trials.get(a.id)));
    const chosen=agentChoice()||state.chosen||state.entries[0]?.id||'';
    const changed=chosen!==state.chosen;
    state.chosen=chosen;
    const numbers=[['已发现',state.entries.length],['参与调度',state.entries.filter(a=>a.permitted).length],
      ['空闲并发',!connected?'—':usable?n.freeSlots:0]];
    update($('#roSummary'),numbers.map(([k,v])=>`<div><small>${k}</small><strong>${esc(v)}</strong></div>`).join(''));
    update($('#roCaption'),connected?`整机共用 ${n.slots} 个执行位置，当前占用 ${n.active} 个。成员空位不能相加。`:
      '连接中断，当前为上次同步的清单。恢复后再核对接单状态。');
    paint();
    if(changed){
      const list=$('.roster'),item=list.querySelector('[aria-current]');
      if(item)list.scrollTop+=item.getBoundingClientRect().top-list.getBoundingClientRect().top;
    }
  }
  function live(id){
    return !!state&&page==='nodes'&&deviceId===state.id&&deviceTab==='agents'&&
      state.n===findNode(state.id)&&state.selected?.id===id&&(!agentChoice()||agentChoice()===id)&&
      !document.hidden&&$('#warning').hidden&&canOperate()&&activeToken===sessionStorage.getItem(tokenKey);
  }
  function dispatch(id){
    if(!live(id)||state.selected.availability==='unavailable')return toast('设备或成员状态已变化，请刷新后重新选择');
    compose('',id);
  }
  function focusSelected(){
    if(!state?.focus)return false;
    state.focus=false;
    const h=$('.agentPanel h2');
    if(!h)return false;
    h.tabIndex=-1;
    h.focus({preventScroll:true});
    $('.agentPanel').scrollIntoView({block:'start'});
    return true;
  }
  function stale(){
    if(state&&state.root.isConnected&&page==='nodes'&&deviceTab==='agents'&&state.id===deviceId){
      const n=findNode(deviceId);
      if(n)render(n,nodeManagement());
    }
  }
  return {render,dispatch,live,clear,stale,focusSelected};
})();
