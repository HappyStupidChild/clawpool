'use strict';

// Only the compact list of versioned IDs travels with the normal state poll.
// Load personal titles on the dedicated screen and never persist them in the browser.
let followingSession=null,followWrite=null;
const fwCount=n=>Number.isSafeInteger(n)&&n>=0;
const fwToken=r=>typeof r==='string'&&/^[0-9a-f]{64}$/.test(r);
const fwSnapshot=data=>JSON.stringify(data.items.map(j=>[j.id,j.revision,j.unread]));
function validFollowing(data,full=false){
  if(!data||data.limit!==30||!fwCount(data.now)||!Array.isArray(data.items)||
    data.total!==data.items.length||data.total>30||!fwCount(data.unread))return false;
  const fields=['id','revision','unread'];
  if(full)fields.push('source','status','resolved','byRole','title','agent','attempts','createdAt','updatedAt','followedAt');
  const ids=new Set();
  return data.items.every((j,i)=>{
    const warned=full&&j&&Object.hasOwn(j,'outputWarning');
    if(warned&&(j.status!=='succeeded'||j.resolved||typeof j.outputWarning!=='string'||!Object.hasOwn(resultWarnings,j.outputWarning)))return false;
    if(!j||Object.keys(j).length!==fields.length+(warned?1:0)||!fields.every(k=>Object.hasOwn(j,k))||
      !stId(j.id)||ids.has(j.id)||!fwToken(j.revision)||typeof j.unread!=='boolean'||j.unread!==(i<data.unread))return false;
    ids.add(j.id);
    return !full||(stStatuses.includes(j.status)&&['manual','schedule'].includes(j.source)&&
      typeof j.title==='string'&&j.title.length<=40&&j.title.isWellFormed()&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(j.title)&&
      stId(j.agent)&&typeof j.resolved==='boolean'&&typeof j.byRole==='boolean'&&
      [j.attempts,j.createdAt,j.updatedAt,j.followedAt].every(fwCount));
  })&&data.unread<=data.total;
}
const followAvailable=()=>pool&&canOpen('following')&&validFollowing(pool.following);
const followTarget=id=>pool?.following?.items?.find(j=>j.id===id);
const followOnline=()=>followAvailable()&&$('#warning').hidden&&!document.hidden&&
  activeToken===sessionStorage.getItem(tokenKey);

function resetFollowing(){
  followingSession?.dispose();
  followingSession=null;
}
function resetFollowAccount(){
  followWrite=null;
  const badge=$('#followBadge');
  badge.hidden=true;
  badge.textContent='';
  badge.removeAttribute('aria-label');
}
function followingLink(id='followingLink'){
  if(!followAvailable())return '';
  const n=pool.following.unread;
  return `<a href="#following" id="${id}" class="fwLink">${icon('bell')}我的关注<small ${n?'':'hidden'}>${n||''}</small>${icon('next')}</a>`;
}
function syncFollowBadge(){
  const n=followAvailable()?pool.following.unread:0;
  const badge=$('#followBadge');
  badge.hidden=!n;
  badge.textContent=n||'';
  if(n)badge.setAttribute('aria-label',n+' 项关注任务有新动态');
  else badge.removeAttribute('aria-label');
  const label=$('#stFollowing small');
  if(label){label.hidden=!n;label.textContent=n||'';}
}
function followToggle(j){
  if(!j.canFollow||!stId(j.id)||!followAvailable())return '';
  const item=followTarget(j.id);
  return `<button type="button" data-follow-id="${esc(j.id)}" data-revision="${item?.revision||''}"
    aria-pressed="${!!item}" ${!followOnline()||followWrite?'disabled':''}>${icon('bell')}${item?'取消关注':'关注任务'}</button>`;
}
function receiptFollowButton(id){
  const b=$('#receiptFollow');
  b.hidden=!id||!followAvailable();
  if(b.hidden){
    delete b.dataset.followId;
    delete b.dataset.revision;
    b.textContent='';
    b.removeAttribute('aria-pressed');
    return;
  }
  b.dataset.followId=id;
  updateFollowButton(b);
}
function updateFollowButton(b){
  const item=followTarget(b.dataset.followId);
  b.disabled=!!followWrite||!followOnline();
  if(b.dataset.revision===(item?.revision||''))return;
  b.dataset.revision=item?.revision||'';
  b.setAttribute('aria-pressed',String(!!item));
  b.innerHTML=icon('bell')+(item?'取消关注':'关注任务');
}
function syncFollowControls(){
  for(const b of document.querySelectorAll('[data-follow-id]'))updateFollowButton(b);
  followingSession?.buttons();
}

// A lost response is reconciled by reading, never by retrying a write.
// A stale action cannot acknowledge or remove a newer version of a task.
async function writeFollow(body){
  if(followWrite||!followOnline())return;
  const op=followWrite={};
  const owner=pool.user.id,token=activeToken,origin=followingSession;
  const current=()=>followWrite===op&&pool?.user.id===owner&&activeToken===token&&sessionStorage.getItem(tokenKey)===token;
  const report=(text,error=false)=>{
    if(document.hidden||(origin&&origin!==followingSession))return;
    if(origin&&origin===followingSession&&!$('#detail').open)origin.note(text,error);
    else toast(text);
  };
  syncFollowControls();
  let message,error=false;
  try{
    const result=await request('follows',body);
    if(!result?.ok||result.action!==body.action||!fwCount(result.changed)||result.changed>(body.items?.length??1))throw Error();
    message=body.action==='follow'?'已加入「我的关注」，可跨设备查看动态。':body.action==='unfollow'?
      '已取消关注，任务状态不变。':result.changed?'已将 '+result.changed+' 项动态标为已读。':'这些动态已经读过。';
  }catch(e){
    error=true;
    message=e.status===409?(body.action==='follow'?'已到 30 项上限，请先取消部分关注。':'任务状态或关注记录已变化，请核对后再操作。'):
      [403,404].includes(e.status)?'任务不在可关注范围内，请核对账号和权限。':'操作结果未确认，请刷新核对关注状态。';
  }
  if(!current())return;
  try{
    if(!document.hidden)await refresh(false);
    if(current()&&$('#warning').hidden)report(message,error);
  }finally{
    if(followWrite===op){
      followWrite=null;
      syncFollowControls();
    }
  }
}
const followRef=({id,revision})=>({id,revision});
document.addEventListener('click',event=>{
  const b=event.target.closest('button[data-follow-id]');
  if(!b||b.disabled||!b.isConnected||!followOnline())return;
  const {followId:id,revision}=b.dataset;
  if(!stId(id)||(b.id==='receiptFollow'?!receipts.current(id):!$('#detail').open||selected?.id!==id))return;
  const item=followTarget(id);
  if((item?.revision||'')!==revision)return syncFollowControls();
  void writeFollow(item?{action:'unfollow',items:[followRef(item)]}:{action:'follow',id});
});

const fwActive=j=>j.status==='queued'||j.status==='running';
const fwAttention=j=>j.status==='review'||j.status==='failed'||!!j.outputWarning;
const fwFilters={all:'全部',unread:'新动态',active:'进行中',attention:'异常'};
function fwRow(j){
  const target=employeeLabel(j.byRole)+' · '+j.agent;
  const badge=j.resolved?'<span class="pill cancelled"><span class="dot"></span>已核查结案</span>':pill(j.status);
  return `<article class="fwRow" data-id="${esc(j.id)}" data-unread="${j.unread}" data-revision="${j.revision}">
    <div class="fwIdentity">
      <h3>${j.unread?'<span class="fwDot" role="img" aria-label="新动态"></span>':''}${esc(j.title||target)}</h3>
      <p>${j.source==='manual'?'手动派单':'定时派单'}${j.title?' · '+esc(target):''} · 已执行 ${j.attempts} 次</p>
    </div>
    <div class="fwStatus">${badge}
      ${j.outputWarning?`<small class="fwWarning">结果需核对<span> · </span><span>${rsWarnings[j.outputWarning]}</span></small>`:''}
    </div>
    <div class="fwMeta"><span>${esc(date(j.updatedAt))} 更新</span><code>${esc(j.id)}</code></div>
    <div class="fwActions">
      <button type="button" class="simple fwRemove">取消关注</button>
      ${j.unread?'<button type="button" class="simple fwSeen">标为已读</button>':''}
      <button type="button" class="fwOpen">查看任务${icon('next')}</button>
    </div></article>`;
}
function renderFollowing(){
  if(!canOpen('following'))return resetFollowing();
  if(followingSession)return;
  const root=document.createElement('section'),host=$('#content');
  root.id='followingPage';
  root.innerHTML=`<div class="fwToolbar">
      <a href="#jobs" class="fwBack">${icon('next')}${role()==='employee'?'我的任务':'任务队列'}</a>
      <span id="fwStamp"></span>
      <button type="button" id="fwNotices" aria-haspopup="dialog" aria-controls="noticesDialog" disabled>${icon('bell')}手机提醒</button>
      <button type="button" id="fwRefresh" aria-label="刷新关注清单">${icon('refresh')}<span>刷新</span></button>
    </div>
    <section class="panel fwPanel">
      <div class="fwHeading"><h2>${icon('bell')}关注清单 <small id="fwQuota"></small></h2>
        <label>${icon('searchIcon')}<input id="fwQ" placeholder="标题/ID/目标" aria-label="按标题、任务 ID 或目标查找关注任务"
          type="search" maxlength="64" enterkeyhint="search" autocomplete="off" autocapitalize="none" spellcheck="false"></label></div>
      <div id="fwTabs" role="group" aria-label="筛选关注任务">${Object.entries(fwFilters).map(([key,label])=>
        `<button type="button" data-fw-filter="${key}" aria-pressed="${key==='all'}">${label}<b>0</b></button>`).join('')}</div>
    </section>
    <div class="fwToolbar fwCaption">
      <strong id="fwCount"></strong>
      <button type="button" class="simple" id="fwReadAll">本页标为已读</button>
    </div>
    <p id="fwNotice" role="status" hidden></p>
    <div id="fwRows"></div>
    <p class="fwHelp">关注仅自己可见，手机与电脑同步。状态变化后会显示新动态，查看详情不会自动标为已读。异常包括执行失败、待核查和结果需核对。</p>`;
  views.delete(host);
  host.replaceChildren(root);
  const el=name=>root.querySelector('#fw'+name);
  const rows=el('Rows'),q=el('Q'),tabs=el('Tabs'),notice=el('Notice'),stamp=el('Stamp');
  const token=activeToken,owner=pool.user.id,events=new AbortController();
  let data=null,filter='all',visible=[],query=0,busy=false,signature='',resume=false;
  const session=followingSession={refresh:sync,dispose,suspend,buttons,note};
  const live=()=>followingSession===session&&root.isConnected&&pool?.user.id===owner&&
    activeToken===token&&page==='following';
  const notices=followNotices(live);
  function note(text='',failed=false){
    notice.hidden=!text;
    notice.textContent=text;
    notice.classList.toggle('fwError',failed);
  }
  function dispose(){
    ++query;
    events.abort();
    notices.close();
    if(selected?.fromFollowing)clearScopedDetail();
    root.remove();
    data=null;
    visible=[];
  }
  function suspend(offline){
    notices.close();
    if(!live())return;
    ++query;
    data=null;
    busy=false;
    resume=true;
    signature='';
    if(selected?.fromFollowing)clearScopedDetail();
    q.value='';
    paint();
    note(offline?'连接中断，恢复后将重新核对关注清单。':'返回后重新读取关注清单。',true);
  }
  function buttons(){
    const blocked=!followOnline()||!data||busy||!!followWrite;
    el('Refresh').disabled=busy||!!followWrite||!followOnline();
    el('Notices').disabled=!followOnline();
    el('ReadAll').disabled=blocked||!visible.some(j=>j.unread);
    for(const b of rows.querySelectorAll('button'))b.disabled=blocked;
  }
  function paint(){
    const term=q.value.trim().toLowerCase();
    const matches=(data?.items||[]).filter(j=>[j.agent,j.title,j.id].some(s=>s.toLowerCase().includes(term)));
    const groups={all:matches,unread:matches.filter(j=>j.unread),active:matches.filter(fwActive),attention:matches.filter(fwAttention)};
    for(const t of tabs.children){
      const key=t.dataset.fwFilter;
      t.setAttribute('aria-pressed',String(key===filter));
      t.querySelector('b').textContent=data?groups[key].length:'—';
      t.disabled=!data;
    }
    visible=groups[filter];
    const unread=visible.filter(j=>j.unread).length;
    el('ReadAll').hidden=!unread;
    el('ReadAll').textContent='本页 '+unread+' 项标为已读';
    el('Count').textContent=data?(term||filter!=='all'?'匹配 ':'已关注 ')+visible.length+' 项':'';
    el('Quota').textContent=data?data.total+' / '+data.limit:'';
    stamp.textContent=data?'已核对 · '+clock(data.now):'';
    const focus=rows.contains(document.activeElement)?document.activeElement:null;
    const row=focus?.closest('.fwRow');
    if(!data)rows.replaceChildren();
    else if(visible.length)rows.innerHTML=visible.map(fwRow).join('');
    else rows.innerHTML=empty(data.total?'没有匹配的动态。请调整搜索词或筛选条件。':
      '打开 <a href="#sent">我的派单</a>，在任务详情点「关注任务」。新任务也可以从提交回执直接关注。');
    buttons();
    if(row){
      const next=[...rows.children].find(n=>n.dataset.id===row.dataset.id);
      const control=next&&[...next.querySelectorAll('button')].find(b=>b.className===focus.className);
      (control||next?.querySelector('.fwOpen')||q).focus({preventScroll:true});
    }
  }
  async function sync(explicit=false){
    if(!live()||document.hidden||!$('#warning').hidden)return;
    if(!followAvailable()){suspend(true);return note('当前版本未提供任务关注，请核对调度器。',true);}
    const key=fwSnapshot(pool.following);
    if(!explicit&&!resume&&key===signature)return;
    if(!explicit&&pressingNavigation())return;
    resume=false;
    signature=key;
    busy=true;
    const ticket=++query;
    const current=()=>ticket===query&&live()&&followOnline();
    buttons();
    if(!data)note('正在读取关注清单…');
    try{
      const list=await request('follows');
      if(!current())return;
      if(!validFollowing(list,true))throw Error();
      if(data&&fwSnapshot(list)===fwSnapshot(data)){
        stamp.textContent='已核对 · '+clock(list.now);
      }else{
        data=list;
        paint();
      }
      note();
    }catch{
      if(!current())return;
      if(selected?.fromFollowing)clearScopedDetail();
      data=null;
      // A failed list request must not cache the successful /state digest.
      // Retry on the next foreground sync even if no task changed.
      resume=true;
      paint();
      note('暂时无法核对关注任务，将自动重试。也可以点刷新。',true);
    }finally{
      if(live()&&ticket===query){busy=false;buttons();}
    }
  }
  function mark(action,items){
    if(!items.length||busy||!followOnline())return;
    if(items.some(j=>followTarget(j.id)?.revision!==j.revision)){
      note('任务状态已变化，请刷新核对。',true);
      void refresh(false);
      return;
    }
    void writeFollow({action,items:items.map(followRef)});
  }
  root.addEventListener('click',event=>{
    const b=event.target.closest('button');
    if(!b||b.disabled||!live()||!b.isConnected)return;
    if(b.id==='fwRefresh')return void refresh(true);
    if(b.id==='fwNotices')return notices.open();
    if(!data||!followOnline())return;
    if(b.dataset.fwFilter){
      filter=b.dataset.fwFilter;
      note();paint();return;
    }
    if(b.id==='fwReadAll')return mark('seen',visible.filter(j=>j.unread));
    const row=b.closest('.fwRow'),item=visible.find(j=>j.id===row?.dataset.id&&j.revision===row.dataset.revision);
    if(!item)return;
    if(b.classList.contains('fwOpen'))return void openScopedDetail(item.id,{fromFollowing:true});
    if(b.classList.contains('fwSeen'))return mark('seen',[item]);
    if(b.classList.contains('fwRemove'))mark('unfollow',[item]);
  });
  q.oninput=()=>{
    if(!executionSafe(q.value)){
      q.value='';
      paint();
      note('请用任务标题、ID 或目标查找，勿输入凭据。',true);
      return;
    }
    if(data)note();
    paint();
  };
  q.onkeydown=event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();q.blur();}};
  document.addEventListener('visibilitychange',()=>{if(document.hidden)suspend(false);},{signal:events.signal});
  window.addEventListener('pagehide',()=>suspend(false),{signal:events.signal});
  if(document.hidden||!$('#warning').hidden)suspend(!$('#warning').hidden);
  else void sync(true);
}
