'use strict';

// Counts and controls use controller time and the same validated projection.
// Keep public generation references out of the DOM and the browser history.
function enrollmentRows(state){
  const validRef=s=>typeof s==='string'&&portalId.test(s);
  const time=n=>Number.isSafeInteger(n)&&n>0&&n<=8640000000000000;
  if(!Array.isArray(state?.enrollments)||!time(state.now))return null;
  const seen=new Set(),rows=[];
  for(const item of state.enrollments){
    if(!item||!validRef(item.id)||seen.has(item.id.toLowerCase())||typeof item.claimed!=='boolean')return null;
    const {id,claimed,expiresAt}=item;
    seen.add(id.toLowerCase());
    if(claimed?expiresAt!==null||!validRef(item.registrationId)||'inviteId' in item:
      !time(expiresAt)||!validRef(item.inviteId)||'registrationId' in item)return null;
    const status=claimed?'claimed':expiresAt<=state.now?'expired':'active';
    rows.push({id,status,expiresAt,ref:claimed?item.registrationId:item.inviteId,
      soon:status==='active'&&expiresAt-state.now<=300000});
  }
  return rows;
}
function enrollmentCounts(rows){
  const counts={all:rows.length,claimed:0,active:0,expired:0,soon:0};
  for(const row of rows){
    counts[row.status]++;
    if(row.soon)counts.soon++;
  }
  return counts;
}
function enrollmentSummary(state){
  const rows=enrollmentRows(state);
  return rows&&enrollmentCounts(rows);
}

let inboxSession=null;
function resetEnrollmentInbox(){
  const current=inboxSession;
  inboxSession=null;
  current?.close();
}

document.addEventListener('visibilitychange',()=>{if(document.hidden)resetEnrollmentInbox();});
window.addEventListener('pagehide',resetEnrollmentInbox);
window.addEventListener('offline',resetEnrollmentInbox);
window.addEventListener('storage',e=>{if(e.key===null||e.key===tokenKey)resetEnrollmentInbox();});

function openEnrollmentInbox(filter='all'){
  const filters={all:'全部',claimed:'等首次心跳',active:'有效',soon:'5 分钟内',expired:'已过期'};
  if(!Object.hasOwn(filters,filter)||!pool||pool.demo||!isAdmin()||inboxSession||
    document.hidden||!$('#warning').hidden||activeToken!==sessionStorage.getItem(tokenKey))return;
  const owner=pool.user.id,credential=activeToken,hash=location.hash;
  const dialog=document.createElement('dialog');
  dialog.id='enrollmentInbox';
  dialog.setAttribute('aria-labelledby','eiHeading');
  dialog.innerHTML=`<div class="dialogHead">
    <div><h2 id="eiHeading" tabindex="-1">接入待办</h2><small id="eiTime"></small></div>
    <button id="eiClose" type="button" class="simple" aria-label="关闭接入待办">${icon('x')}</button></div>
    <div id="eiContent" role="region" aria-label="核对接入状态" tabindex="0">
      <div id="eiFilter">
        <label>${icon('searchIcon')}<input id="eiQ" aria-label="搜索节点 ID" placeholder="搜索节点 ID" type="search"
          maxlength="64" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
        <select id="eiState" aria-label="按接入状态筛选">${Object.entries(filters).map(([id,label])=>option(id,label)).join('')}</select>
      </div>
      <p id="eiHint"></p>
      <p id="eiStatus" role="status" tabindex="-1"></p>
      <button type="button" class="simple" id="eiAudit" hidden>查看我的清理记录${icon('next')}</button>
      <div id="eiTools"><strong id="eiTotal"></strong><button id="eiPage" type="button" class="simple">选择本页过期码</button></div>
      <div id="eiRows"></div>
      <div id="eiPages"><button id="eiPrev" type="button">上一页</button><span id="eiNumber"></span>
        <button id="eiNext" type="button">下一页</button></div>
    </div><div id="eiFoot"></div>`;
  document.body.append(dialog);
  const get=id=>dialog.querySelector('#ei'+id);
  const search=get('Q'),mode=get('State'),rows=get('Rows'),foot=get('Foot'),body=get('Content'),status=get('Status');
  mode.value=filter;
  let page=1,list=null,shown=[],phase='list',saving=false,receipt=null,lastPaint='';
  const limit=12,selected=new Map();
  const session=inboxSession={sync,close(){dialog.close();dialog.remove();selected.clear();}};
  const live=()=>inboxSession===session&&dialog.open&&pool&&pool.user.id===owner&&isAdmin()&&!pool.demo&&
    !document.hidden&&$('#warning').hidden&&credential===activeToken&&credential===sessionStorage.getItem(tokenKey)&&location.hash===hash;
  const same=(a,b)=>a&&b&&a.id===b.id&&a.status===b.status&&a.ref===b.ref&&a.expiresAt===b.expiresAt;
  const current=r=>list?.find(t=>t.id===r.id);
  const unchanged=()=>[...selected.values()].every(r=>same(r,current(r)));
  const button=(id,label,style='')=>`<button type="button" id="ei${id}" class="${style}">${label}</button>`;
  const hints={
    all:'这里显示待登记、已过期和已登记但还没上报心跳的设备。',
    claimed:'先在原机检查 Worker 和网络。仅在无法继续原登记时撤销。',
    active:'接入码签发后有效 30 分钟。丢失时请先核对批次，重新签发会替换旧码。',
    soon:'仅显示有效期剩余 5 分钟以内的接入码，按到期时间排列。',
    expired:'只可选择已过期的接入码。清理后仍可查阅原批次。'
  };
  const announce=msg=>{status.textContent=msg;get('Audit').hidden=true;};
  const first=()=>{body.scrollTop=0;get('Heading').focus({preventScroll:true});};
  function listMode(){
    phase='list';
    get('Heading').textContent='接入待办';
    get('Filter').hidden=false;
    get('Tools').hidden=false;
    lastPaint='';
    foot.innerHTML=button('History','接入批次','simple')+button('New','接入设备','primary');
  }
  function mark(){
    const n=selected.size;
    const all=shown.filter(r=>r.status==='expired');
    get('Page').hidden=!all.length;
    get('Page').textContent=all.length&&all.every(r=>selected.has(r.id))?'取消本页选择':'选择本页过期码';
    if(n){
      if(!get('Review'))foot.innerHTML=button('Clear','清空','simple')+button('Review','','primary');
      get('Review').textContent='核对已选 '+n+' 项';
    }else if(!get('New')){
      foot.innerHTML=button('History','接入批次','simple')+button('New','接入设备','primary');
    }
    for(const input of rows.querySelectorAll('input[data-index]')){
      input.checked=selected.has(shown[+input.dataset.index].id);
      input.closest('article').classList.toggle('eiSelected',input.checked);
    }
  }
  function card(r,i){
    const {id,expiresAt,status:kind,soon}=r,expired=kind==='expired';
    const label=soon?'即将到期':filters[kind];
    const sub=kind==='claimed'?'已登记 · 等待 Worker 首次上报':(expired?'已过期 · ':'有效至 ')+date(expiresAt);
    const check=expired?`<label><input type="checkbox" data-index="${i}" aria-label="选择过期码 ${esc(id)}"><strong>${esc(id)}</strong></label>`:
      `<strong>${esc(id)}</strong>`;
    return `<article data-id="${esc(id)}" data-state="${kind}">
      <div class="eiLine">${check}<span class="eiPill ${soon?'soon':kind}">${label}</span></div>
      <small>${esc(sub)}</small>
      <div class="eiActions"><button class="simple" type="button" data-batch="${i}">查看批次</button>
        ${kind==='claimed'?`<a href="#connections/${encodeURIComponent(id)}">接入诊断</a>`:
          `<button type="button" class="simple" data-prepare="${i}">准备重签</button>`}
        ${expired?'':`<button type="button" class="simple eiWithdraw" data-withdraw="${i}">${kind==='claimed'?'撤销登记':'撤销接入码'}</button>`}
      </div></article>`;
  }
  function draw(){
    if(phase!=='list'||!list)return;
    const counts=enrollmentCounts(list),state=mode.value,q=search.value.trim().toLowerCase();
    for(const entry of mode.options){
      const label=filters[entry.value]+' · '+counts[entry.value];
      if(entry.textContent!==label)entry.textContent=label;
    }
    const hits=list.filter(r=>(state==='all'||r.status===state||state==='soon'&&r.soon)&&r.id.toLowerCase().includes(q));
    get('Hint').textContent=hints[state];
    const pages=Math.max(1,Math.ceil(hits.length/limit));
    page=Math.min(page,pages);
    shown=hits.slice((page-1)*limit,page*limit);
    get('Total').textContent=hits.length+' 台设备';
    const paint=JSON.stringify(shown);
    if(lastPaint!==paint){
      lastPaint=paint;
      rows.innerHTML=shown.map(card).join('')||`<p class="eiEmpty">${list.length?'暂无符合条件的设备。':'当前没有接入待办。可在接入批次查看已登记设备的进度。'}</p>`;
    }
    get('Pages').hidden=pages===1;
    get('Number').textContent=page+' / '+pages;
    get('Prev').disabled=page===1;
    get('Next').disabled=page===pages;
    mark();
  }
  function choose(items,checked){
    const add=items.filter(r=>!selected.has(r.id));
    if(checked&&selected.size+add.length>100){
      announce('每次最多选择 100 个已过期接入码。请分批核对。');
      mark();status.scrollIntoView({block:'nearest'});return;
    }
    announce('');
    for(const row of items)checked?selected.set(row.id,row):selected.delete(row.id);
    mark();
  }
  function prepare(items){
    if(!live()||!items.length||items.some(r=>r.status==='claimed'||!same(r,current(r))))return;
    const ids=items.map(r=>r.id);
    resetEnrollmentInbox();
    resetOnboarding();
    startOnboarding($('#enroll'),ids);
  }
  function review(){
    if(!live()||!selected.size||!unchanged())return;
    phase='review';
    get('Filter').hidden=get('Tools').hidden=get('Pages').hidden=true;
    get('Heading').textContent='核对 '+selected.size+' 个过期接入码';
    get('Hint').textContent='清理会移除下列未兑换的过期码，保留批次记录。若有一项状态变化，整批取消。如需再次接入，可直接准备重签，只带入节点 ID。';
    announce('');
    rows.innerHTML=`<ol>${[...selected.values()].map(r=>`<li><strong>${esc(r.id)}</strong><small>到期于 ${esc(date(r.expiresAt))}</small></li>`).join('')}</ol>`;
    foot.innerHTML=button('Back','返回','simple')+button('Reissue','准备重签')+button('Confirm','确认清理','eiDanger');
    first();
  }

  async function clearExpired(){
    if(!live()||phase!=='review'||saving||!selected.size||!unchanged())return;
    saving=true;
    const batch=[...selected.values()];
    const items=batch.map(({id,ref:inviteId,expiresAt})=>({id,inviteId,expiresAt}));
    for(const b of foot.querySelectorAll('button'))b.disabled=true;
    announce('正在提交清理，关闭窗口不会撤回请求。');
    let outcome='unknown';
    try{
      const data=await request('invitations/clear-expired',{confirm:true,items});
      if(Array.isArray(data?.cleared)&&data.cleared.length===batch.length&&
         data.cleared.every((id,i)=>id===batch[i].id))outcome='success';
    }catch(e){
      if(e.status===409)outcome='conflict';
      else if(e.status===400||e.status===403)outcome='rejected';
    }
    if(!live())return;
    // A fresh controller snapshot is required even if the write reply was
    // lost. Never repeat the request or present missing IDs as proof of success.
    receipt={batch,outcome};
    await refresh(false);
  }
  function sync(data){
    if(!live())return resetEnrollmentInbox();
    const fresh=enrollmentRows(data);
    if(!fresh){
      resetEnrollmentInbox();
      toast('未能核对接入状态，请刷新后重新打开。');
      return;
    }
    const rank={claimed:0,active:1,expired:2};
    list=fresh.sort((a,b)=>rank[a.status]-rank[b.status]||
      (a.status==='expired'?b.expiresAt-a.expiresAt:a.expiresAt-b.expiresAt)||a.id.localeCompare(b.id));
    get('Time').textContent='更新于 '+clock(data.now);
    if(receipt){
      const {batch,outcome}=receipt;
      const pending=batch.filter(r=>same(r,current(r))).length;
      saving=false;receipt=null;selected.clear();listMode();
      announce(outcome==='success'&&!pending?'已清理 '+batch.length+' 个过期接入码。':
        outcome==='conflict'?'接入状态已变化，整批未清理。请重新核对。':
        outcome==='rejected'?'清理未获受理，请重新核对权限和接入状态。':
        '未能确认清理结果，原选择中仍有 '+pending+' 项待处理。请核对接入批次和操作审计，系统不会自动重试。');
      get('Audit').hidden=false;
      first();
    }
    if(saving)return;
    if(!unchanged()){
      selected.clear();listMode();
      announce('已选接入码有变化，已清空选择，请重新核对。');
      first();
    }
    draw();
  }
  function showHistory(id){
    if(!live())return;
    resetEnrollmentInbox();openEnrollmentHistory(id);
  }
  function filterList(){
    if(!live()||phase!=='list')return;
    announce(selected.size?'筛选条件已变化，已清空选择。':'');
    selected.clear();page=1;draw();
  }
  function turn(delta){
    if(!live()||phase!=='list')return;
    page=Math.max(1,page+delta);draw();first();
  }
  search.oninput=mode.onchange=filterList;
  get('Prev').onclick=()=>turn(-1);get('Next').onclick=()=>turn(1);
  get('Page').onclick=()=>{
    if(!live()||phase!=='list')return;
    const expired=shown.filter(r=>r.status==='expired');
    choose(expired,!expired.every(r=>selected.has(r.id)));
  };
  rows.onchange=e=>{
    if(!live()||phase!=='list'||!e.target.matches('input[data-index]'))return;
    const row=shown[+e.target.dataset.index];
    if(row?.status==='expired')choose([row],e.target.checked);
  };
  rows.onclick=e=>{
    if(!live()||phase!=='list')return;
    if(e.target.closest('a'))return resetEnrollmentInbox();
    const b=e.target.closest('button');
    if(!b)return;
    const {batch,prepare:renew,withdraw}=b.dataset;
    const row=shown[Number(batch??renew??withdraw)];
    if(!row||!same(row,current(row)))return;
    if(batch!==undefined)return showHistory(row.id);
    if(renew!==undefined)return prepare([row]);
    if(withdraw!==undefined&&row.status!=='expired'){
      const control=document.createElement('button');
      Object.assign(control.dataset,{action:'clearTicket',id:row.id});
      control.dataset[row.status==='claimed'?'registration':'invite']=row.ref;
      resetEnrollmentInbox();
      void portalAction(control).catch(error=>{if(pool?.user.id===owner)toast(error.message);});
    }
  };
  foot.onclick=e=>{
    if(!live()||saving)return;
    switch(e.target.closest('button')?.id){
      case 'eiReview': return review();
      case 'eiBack': listMode();draw();first();return;
      case 'eiConfirm': return clearExpired();
      case 'eiClear': selected.clear();announce('');mark();return;
      case 'eiHistory': return showHistory('');
      case 'eiNew': resetEnrollmentInbox();$('#addDevice').click();return;
      case 'eiReissue': return prepare([...selected.values()]);
    }
  };
  get('Audit').onclick=()=>{
    if(!live()||saving||get('Audit').hidden)return;
    resetEnrollmentInbox();
    if(location.hash!=='#events'){
      history.pushState(null,'','#events');
      route();
    }
    openAudit('enrollmentCleanup');
  };
  get('Close').onclick=resetEnrollmentInbox;
  dialog.onclose=()=>{if(inboxSession===session)resetEnrollmentInbox();};
  listMode();dialog.showModal();sync(pool);first();
}
