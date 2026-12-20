'use strict';

// Only the controller can resolve historical task IDs and request numbers.
// Typing, changing search modes and looking up console shortcuts stay local.
let quickSession=null;
function resetQuick(){
  const session=quickSession;
  quickSession=null;
  session?.dispose();
}

function initializeQuick(){
  const button=$('#quickOpen');
  button.setAttribute('aria-expanded','false');
  button.onclick=openQuick;
  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.repeat||event.isComposing||event.keyCode===229||
      event.altKey||event.shiftKey||(!event.metaKey&&!event.ctrlKey)||event.key.toLowerCase()!=='k')return;
    if(!pool||$('dialog[open]'))return;
    event.preventDefault();
    openQuick();
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden)resetQuick();});
  window.addEventListener('pagehide',resetQuick);
}

function quickJobRows(data,mode,number){
  const valid=value=>typeof value==='string'&&executionId(value);
  const {items,total,pageSize}=data;
  if(data.mode!==mode||data.page!==number||pageSize!==20||!Number.isFinite(data.now)||
    data.demo!==pool.demo||!Number.isSafeInteger(total)||total<0||
    !Array.isArray(items)||items.length!==Math.max(0,Math.min(pageSize,total-(number-1)*pageSize))||
    new Set(items.map(j=>j.id)).size!==items.length)throw Error();
  return items.map(j=>{
    if(!valid(j.id)||!valid(j.agent)||typeof j.byRole!=='boolean'||typeof j.status!=='string'||
      !Object.hasOwn(states,j.status)||!Number.isFinite(j.createdAt)||
      (mode==='request'&&(!valid(j.appId)||!valid(j.capability))))throw Error();
    const target=(j.byRole?'岗位':'智能体')+' · '+j.agent;
    const source=mode==='request'?j.appId+' / '+j.capability+' · ':'';
    return {kind:'job',id:j.id,title:j.id,subtitle:source+target+' · '+date(j.createdAt),icon:'jobs',status:j.status};
  });
}

function quickRow(item,i){
  const {kind,id,node,byRole,title,subtitle,status}=item;
  const category={feature:'功能',node:'设备',agent:'智能体',app:'应用',target:'派单目标'};
  const badge=kind==='job'?pill(status):`<span class="qkKind">${category[kind]}</span>`;
  return `<button type="button" tabindex="-1" role="option" id="quickOption${i}" aria-selected="false"
      data-index="${i}" data-quick-kind="${kind}" data-quick-id="${esc(id)}"
      ${kind==='agent'?`data-quick-node="${esc(node)}"`:''}
      ${kind==='target'?`data-quick-role="${byRole}"`:''}>
    <span class="qkIcon">${icon(item.icon)}</span>
    <span class="qkName"><strong>${esc(title)}</strong>${subtitle?`<small>${esc(subtitle)}</small>`:''}</span>
    ${badge}${icon('next')}
  </button>`;
}

function openQuick(){
  if(!pool||document.hidden||submitting||$('dialog[open]'))return;
  if(!$('#warning').hidden)return toast('连接恢复后再查找。');
  if(sessionStorage.getItem(tokenKey)!==activeToken)return signOut('登录状态已改变，请重新登录。');
  const account=pool.user.id,identity=role(),token=activeToken;
  const modes={local:'功能与资源'};
  if(canOperate()||identity==='employee')modes.job='任务';
  if(isAdmin())modes.request='应用请求号';
  const localHint=identity==='employee'?'功能、岗位或智能体':isAdmin()?'功能、Mac、智能体或应用':'功能、Mac 或智能体';
  const placeholders={local:localHint,job:'任务 ID、岗位或智能体',request:'完整应用请求号'};
  const dialog=document.createElement('dialog'),button=$('#quickOpen');
  dialog.id='quickDialog';
  dialog.setAttribute('aria-labelledby','quickTitle');
  dialog.innerHTML=`<div class="qkTop">
    <h2 id="quickTitle">快速查找</h2>
    <div id="quickModes" role="group" aria-label="查找范围" ${modes.job?'':'hidden'}>
      ${Object.entries(modes).map(([key,label])=>`<button type="button" data-quick-mode="${key}">${label}</button>`).join('')}
    </div>
    <button id="quickClose" aria-label="关闭快速查找" type="button">${icon('x')}</button>
  </div>
  <div class="qkSearch">
    <div class="qkField">
      ${icon('searchIcon')}
      <input id="quickQ" type="search" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"
        role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="quickRows"
        aria-describedby="quickStatus" enterkeyhint="search" autofocus>
      <button id="quickClear" type="button" aria-label="清空搜索" hidden>${icon('x')}</button>
    </div>
    <button id="quickSubmit" type="button" class="primary" hidden>查询</button>
  </div>
  <div id="quickStatus" role="status"></div>
  <div id="quickError" role="alert" hidden></div>
  <div id="quickRows" role="listbox" aria-label="查找结果"></div>
  <div id="quickFoot">
    <div class="qkKeys" aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd>选择<kbd>↵</kbd>打开<kbd>Esc</kbd>关闭</div>
    <div id="quickPager" hidden>
      <button id="quickPrev" type="button">上一页</button>
      <span id="quickPages"></span>
      <button id="quickNext" type="button">下一页</button>
    </div>
  </div>`;
  const get=id=>dialog.querySelector('#quick'+id);
  const input=get('Q'),rows=get('Rows'),submit=get('Submit');
  let mode='local',revision=0,number=1,results=[],cursor=-1,composing=false;
  const events=new AbortController();
  const session=quickSession={syncTargets(previous){
    if(identity!=='employee'||mode!=='local'||!input.value.trim())return;
    if(pool.user.revision!==previous.user.revision)return resetQuick();
    if(JSON.stringify(pool.employeeTargets)!==JSON.stringify(previous.employeeTargets)&&live()){
      if(composing)clear();
      else localPage(number);
    }
  },dispose(){
    events.abort();
    button.setAttribute('aria-expanded','false');
    input.value='';
    results=[];
    dialog.close();
    dialog.replaceChildren();
    dialog.remove();
  }};
  function live(){
    if(quickSession!==session)return false;
    if(!dialog.open||!pool||pool.user.id!==account||role()!==identity||activeToken!==token||
      sessionStorage.getItem(tokenKey)!==token||!$('#warning').hidden||document.hidden){
      resetQuick();
      return false;
    }
    return true;
  }
  function clear(){
    revision++;
    results=[];
    cursor=-1;
    submit.disabled=false;
    input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-expanded','false');
    get('Status').textContent=get('Error').textContent=get('Pages').textContent='';
    get('Error').hidden=get('Pager').hidden=true;
    rows.replaceChildren();
    rows.hidden=true;
    rows.removeAttribute('aria-busy');
  }
  function problem(message){
    clear();
    get('Error').textContent=message;
    get('Error').hidden=false;
  }
  function show(items,total,pageNumber,now){
    clear();
    number=pageNumber;
    results=items;
    const pages=Math.ceil(total/20);
    const local=mode==='local';
    const prefix=local?'':pool.demo?'演示快照 · ':identity==='employee'?'我的任务 · ':'';
    get('Status').textContent=total?
      (local&&!input.value.trim()?'常用入口':prefix+'共 '+total+' 项'+(local?'':' · '+clock(now))):
      local?'没有匹配项，请换个关键词。':mode==='request'?'未找到记录，请核对完整请求号和大小写。':'未找到任务，请核对任务 ID 或派单目标。';
    if(!total)return;
    rows.innerHTML=items.map(quickRow).join('');
    rows.hidden=false;
    rows.scrollTop=0;
    input.setAttribute('aria-expanded','true');
    get('Pages').textContent=number+' / '+pages;
    get('Pager').hidden=pages<2;
    get('Prev').disabled=number<=1;
    get('Next').disabled=number>=pages;
  }
  function localPage(n){
    const all=quickItems(input.value.trim());
    const target=Math.min(n,Math.max(1,Math.ceil(all.length/20)));
    show(all.slice((target-1)*20,target*20),all.length,target);
  }
  function change(){
    if(!live())return;
    clear();
    get('Clear').hidden=!input.value;
    if(composing)return;
    if(!executionSafe(input.value)||!input.value.isWellFormed()){
      input.value='';
      get('Clear').hidden=true;
      return problem('不要输入令牌或控制字符。内容已清空，请输入 120 字以内的关键词。');
    }
    if(mode==='local')return localPage(1);
    get('Status').textContent=mode==='request'?'区分大小写。点「查询」按原请求号核对所有应用。':
      (identity==='employee'?'仅查我的任务。':'')+'点「查询」搜索历史任务，不检索正文。';
  }
  function switchMode(value){
    if(!Object.hasOwn(modes,value))return;
    mode=value;
    for(const el of get('Modes').children)el.setAttribute('aria-pressed',String(el.dataset.quickMode===mode));
    input.setAttribute('aria-label',placeholders[mode]);
    input.placeholder=placeholders[mode];
    submit.hidden=mode==='local';
    change();
    input.focus({preventScroll:true});
  }
  async function lookup(n){
    if(!live()||mode==='local'||submit.disabled||composing)return;
    const q=input.value.trim();
    if(!executionSafe(input.value))return change();
    if(mode==='job'?!/^[a-zA-Z0-9_-]{1,64}$/.test(q):!executionId(q))
      return problem(mode==='job'?'请输入 1 至 64 位英文字母、数字、短横线或下划线。':'请输入完整应用请求号，限 64 位，以英文字母或数字开头。');
    clear();
    const ticket=revision;
    submit.disabled=true;
    get('Status').textContent='正在查询…';
    rows.setAttribute('aria-busy','true');
    try{
      const data=await request('jobs/lookup',{q,mode,page:n});
      if(ticket!==revision||!live())return;
      const items=quickJobRows(data,mode,n);
      if(!items.length&&data.total)return problem('当前页没有记录，请重新查询。');
      show(items,data.total,n,data.now);
    }catch(error){
      if(ticket!==revision||!live())return;
      problem(error.status===403?'当前账号无法查询该范围。':'未能获取有效结果，请检查网络后重新查询。');
    }
  }
  function visit(i){
    if(!live()||!results[i])return;
    const item=results[i];
    resetQuick();
    quickVisit(item.kind==='job'?{kind:'job',id:item.id}:item);
  }
  function move(delta){
    if(!results.length)return;
    const previous=rows.children[cursor];
    if(previous)previous.setAttribute('aria-selected','false');
    cursor=cursor<0?(delta>0?0:results.length-1):(cursor+delta+results.length)%results.length;
    const chosen=rows.children[cursor];
    chosen.setAttribute('aria-selected','true');
    input.setAttribute('aria-activedescendant',chosen.id);
    chosen.scrollIntoView({block:'nearest'});
  }
  dialog.oncancel=event=>{event.preventDefault();if(!composing)resetQuick();};
  dialog.onclose=()=>{if(quickSession===session)resetQuick();};
  dialog.onclick=event=>{
    if(event.target!==dialog)return;
    const r=dialog.getBoundingClientRect();
    if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)resetQuick();
  };
  get('Close').onclick=resetQuick;
  get('Clear').onclick=()=>{input.value='';change();input.focus();};
  get('Modes').onclick=event=>{
    const target=event.target.closest('[data-quick-mode]');
    if(target&&mode!==target.dataset.quickMode)switchMode(target.dataset.quickMode);
  };
  input.addEventListener('compositionstart',()=>{composing=true;clear();});
  input.addEventListener('compositionend',()=>{composing=false;change();});
  input.oninput=change;
  input.onkeydown=event=>{
    if(composing||event.isComposing||event.keyCode===229)return;
    if(!['ArrowDown','ArrowUp','Enter','Escape'].includes(event.key))return;
    event.preventDefault();
    if(event.key==='Escape')return resetQuick();
    if(event.key!=='Enter')return move(event.key==='ArrowDown'?1:-1);
    if(event.repeat)return;
    if(cursor!==-1)return visit(cursor);
    if(mode!=='local')lookup(1);
    else if(input.value.trim())visit(0);
  };
  rows.onclick=event=>{
    const el=event.target.closest('[data-index]');
    if(el)visit(Number(el.dataset.index));
  };
  submit.onclick=()=>lookup(1);
  for(const [id,delta] of [['Prev',-1],['Next',1]])get(id).onclick=()=>{
    if(!live())return;
    input.focus({preventScroll:true});
    if(mode==='local')localPage(number+delta);
    else lookup(number+delta);
  };

  // The software keyboard can resize the visual viewport without updating
  // dvh. Keep the query and the scrolling result list above it.
  function resize(){
    const viewport=window.visualViewport;
    if(!viewport||viewport.scale!==1)return;
    dialog.style.setProperty('--qkHeight',Math.round(viewport.height)+'px');
    dialog.style.setProperty('--qkTop',Math.round(viewport.offsetTop)+'px');
    dialog.classList.toggle('qkShort',viewport.height<420);
  }
  window.visualViewport?.addEventListener('resize',resize,{signal:events.signal});
  window.visualViewport?.addEventListener('scroll',resize,{signal:events.signal});
  document.body.append(dialog);
  button.setAttribute('aria-expanded','true');
  dialog.showModal();
  resize();
  switchMode('local');
}
