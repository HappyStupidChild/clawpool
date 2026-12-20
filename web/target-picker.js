'use strict';

// Both the ordinary task and schedule forms use the employee's existing
// grant snapshot. Never look up a host, device name or resolved role member.
let targetPicker=null;
function resetTargetPicker(){targetPicker?.close();}
function openTargetPicker(container,scheduled,agent,byRole,apply){
  const parent=container.closest('dialog'),trigger=container.querySelector('.epBrowse');
  if(!parent?.open||!pool||role()!=='employee'||trigger.disabled||document.hidden||!$('#warning').hidden)return;
  resetTargetPicker();
  const {id:owner,revision,department}=pool.user;
  const token=activeToken;
  const dialog=document.createElement('dialog');
  dialog.id='targetPicker';
  dialog.setAttribute('aria-labelledby','tpTitle');
  dialog.innerHTML=`<div class="dialogHead">
      <div class="tpHeading"><span>${icon('people')}</span><div>
        <h2 id="tpTitle">查找派单目标</h2><p>${esc(department)} · ${scheduled?'定时派单':'新建任务'}</p></div>
      </div>
      <button type="button" id="tpClose" class="simple" aria-label="关闭目标选择" autofocus>${icon('x')}</button>
    </div>
    <div class="tpBody">
      <div class="find">${icon('searchIcon')}<input id="tpQ" type="search" maxlength="120" autocomplete="off"
        autocapitalize="none" spellcheck="false" placeholder="搜索名称、ID 或说明" aria-label="搜索名称、ID 或说明"></div>
      <div class="tpFilters">
        <select id="tpKind" aria-label="目标类型"><option value="all">所有类型</option>
          <option value="agent">智能体</option><option value="role">岗位</option></select>
        <select id="tpStatus" aria-label="接单状态"><option value="all">所有状态</option>
          <option value="ready">可接单</option><option value="busy">并发已满</option>
          <option value="offline">暂不可接单</option><option value="missing">暂无匹配</option></select>
      </div>
      <div class="tpCounts"><span id="tpCount" role="status" aria-atomic="true"></span>
        <button class="simple" id="tpClear" type="button">重置筛选</button></div>
      <div id="tpRows"></div>
      <div id="tpPager" hidden><button id="tpPrev" type="button">上一页</button>
        <span id="tpPage"></span><button id="tpNext" type="button">下一页</button></div>
    </div>
    <p class="tpFoot">${scheduled?'选择后只填入计划，接单状态以触发时为准。':'选择后只填入表单，提交前仍可修改。'}</p>`;
  document.body.append(dialog);
  const get=id=>dialog.querySelector('#tp'+id);
  const q=get('Q'),kind=get('Kind'),status=get('Status'),rows=get('Rows'),body=dialog.querySelector('.tpBody');
  const size=10,controller=new AbortController(),opts={signal:controller.signal};
  const selected=employeeKey({agent,byRole});
  let choices=employeeChoices(),number=1,shown=[],composing=false,search='';
  // Keep ordering fixed as heartbeats arrive. Under an active status filter
  // a newly busy entry must leave the list, never inherit the previous click.
  const first=choices.map(t=>[employeeKey(t),t.status==='ready'?0:1]);
  const priority=new Map(first);
  if(trigger.classList.contains('epSuggest'))status.value='ready';
  function close(){
    if(targetPicker!==session)return;
    targetPicker=null;
    controller.abort();
    if(dialog.open)dialog.close();
    dialog.replaceChildren();
    dialog.remove();
    choices=shown=[];
  }
  function valid(){
    return targetPicker===session&&dialog.open&&parent.open&&container.isConnected&&!trigger.disabled&&
      !document.hidden&&$('#warning').hidden&&activeToken===token&&token===sessionStorage.getItem(tokenKey)&&
      pool?.user?.id===owner&&role()==='employee'&&pool.user.department===department&&pool.user.revision===revision;
  }
  function row(t,i){
    const current=employeeKey(t)===selected;
    const title=t.name||t.agent,label=employeeLabel(t.byRole);
    const state=Object.hasOwn(employeeStatusNames,t.status)?t.status:'unknown';
    return `<button type="button" class="tpRow" data-agent="${esc(t.agent)}" data-role="${t.byRole}" data-index="${i}"
      ${current?'aria-current="true"':''}>
      <span class="tpRowTop"><strong>${esc(title)}</strong>
        <span class="tpState" data-state="${state}">${employeeStatusNames[state]||'状态待更新'}</span></span>
      <span class="tpMeta"><span>${label}</span>${t.name?'<span>'+esc(t.agent)+'</span>':''}
        ${current?'<b>当前选择</b>':''}</span>
      ${t.description?'<span class="tpDescription">'+esc(t.description)+'</span>':''}
      ${icon(current?'check':'next')}
    </button>`;
  }
  function paint(reset=false){
    if(!valid())return close();
    const query=search,words=query.split(/\s+/);
    const filtered=choices.filter(t=>{
      if(kind.value!=='all'&&t.byRole!==(kind.value==='role')||status.value!=='all'&&t.status!==status.value)return false;
      if(!query)return true;
      const text=[t.agent,t.name,t.description,employeeLabel(t.byRole),employeeStatusNames[t.status]].join(' ').toLowerCase();
      return words.every(word=>text.includes(word));
    });
    const rank=t=>query&&(t.agent.toLowerCase()===query||t.name?.toLowerCase()===query)?-1:priority.get(employeeKey(t));
    filtered.sort((a,b)=>rank(a)-rank(b));
    const n=filtered.length,pages=Math.max(1,Math.ceil(n/size));
    number=Math.min(number,pages);
    const next=filtered.slice((number-1)*size,number*size);
    const ready=filtered.filter(t=>t.status==='ready').length;
    const count='共 '+n+' 项 · '+ready+' 项可接单';
    if(get('Count').textContent!==count)get('Count').textContent=count;
    if(reset||JSON.stringify(shown)!==JSON.stringify(next)||!rows.childElementCount){
      const focus=rows.contains(document.activeElement)?document.activeElement:null;
      shown=next;
      rows.innerHTML=shown.length?shown.map(row).join(''):
        '<p class="tpEmpty">没有匹配的目标。请调整筛选条件或联系管理员核对授权。</p>';
      if(focus){
        const same=[...rows.children].find(r=>r.dataset.agent===focus.dataset.agent&&r.dataset.role===focus.dataset.role);
        (same||get('Clear')).focus({preventScroll:true});
      }
    }
    get('Pager').hidden=pages===1;
    get('Prev').disabled=number===1;
    get('Next').disabled=number===pages;
    get('Page').textContent=number+' / '+pages;
    if(reset)body.scrollTop=0;
  }
  const session=targetPicker={container,close,sync(next){
    if(!valid()||next.length!==priority.size||next.some(t=>!priority.has(employeeKey(t))))return close();
    choices=next;
    paint();
  }};
  const filter=()=>{search=q.value.trim().toLowerCase();number=1;paint(true);};
  get('Close').onclick=close;
  get('Clear').onclick=()=>{q.value='';kind.value=status.value='all';filter();};
  kind.onchange=status.onchange=filter;
  q.addEventListener('compositionstart',()=>{composing=true;},opts);
  q.addEventListener('compositionend',()=>{composing=false;filter();},opts);
  q.oninput=e=>{if(!composing&&!e.isComposing)filter();};
  q.onkeydown=e=>{
    if(composing||e.isComposing)return;
    if(e.key==='Enter'){e.preventDefault();q.blur();}
    else if(e.key==='ArrowDown'&&shown.length){e.preventDefault();rows.firstElementChild.focus();}
  };
  function step(delta){
    number+=delta;
    paint(true);
    if(shown.length)rows.firstElementChild.focus({preventScroll:true});
  }
  get('Prev').onclick=()=>step(-1);
  get('Next').onclick=()=>step(1);
  rows.onclick=e=>{
    const button=e.target.closest('.tpRow');
    if(!button||!rows.contains(button))return;
    if(!valid())return close();
    const choice=shown[Number(button.dataset.index)];
    if(!choice||button.dataset.agent!==choice.agent||button.dataset.role!==String(choice.byRole)||
        !employeeAllowed(choice.agent,choice.byRole))return close();
    close();
    apply(choice);
    trigger.focus({preventScroll:true});
  };
  dialog.onclose=close;
  parent.addEventListener('close',()=>{if(!parent.open)close();},opts);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)close();},opts);
  window.addEventListener('pagehide',close,opts);
  window.addEventListener('storage',e=>{if(e.key===tokenKey||e.key===null)close();},opts);
  dialog.showModal();
  paint(true);
  if(matchMedia('(pointer:fine)').matches)q.focus();
}
