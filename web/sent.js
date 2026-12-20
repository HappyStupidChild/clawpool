'use strict';

// The queue can advance by hundreds of rows before a mobile client gets
// its response. Always use the acknowledged ID. Never guess from row order.
let sentSession=null;
function resetSent(){
  sentSession?.dispose();
  sentSession=null;
}
function sentLink(){
  return canOpen('sent')?'<a href="#sent" id="sentLink">'+icon('jobs')+'我的派单'+icon('next')+'</a>'+followingLink():'';
}

async function copySentId(label,id,current){
  const valid=()=>current()&&label?.isConnected&&label.textContent===id&&!document.hidden&&
    activeToken===sessionStorage.getItem(tokenKey);
  if(!valid())return;
  try{
    await navigator.clipboard.writeText(id);
    if(valid())toast('已复制任务 ID');
  }catch{
    if(!valid())return;
    const range=document.createRange(),selection=window.getSelection();
    range.selectNodeContents(label);
    selection.removeAllRanges();
    selection.addRange(range);
    toast('请手动复制选中的任务 ID');
  }
}

const stStatuses=['queued','running','succeeded','failed','review','cancelled'];
const stId=v=>typeof v==='string'&&executionId(v);
const stCount=v=>Number.isSafeInteger(v)&&v>=0;
const stAction=(name,text,extra='')=>`<button type="button" id="st${name}" ${extra}>${text}</button>`;
function sentLayout(){
  const filters=Object.fromEntries(stStatuses.map(k=>[k,states[k]]));
  filters.cancelled='已取消（含已结案）';
  return `<div class="stBar stTop">
      <a href="#jobs" id="stBack">${icon('next')}${role()==='employee'?'我的任务':'任务队列'}</a>
      <div class="stTools">${followingLink('stFollowing')}<small id="stStamp"></small>${stAction('Refresh',icon('refresh')+'查看最新')}</div>
    </div>
    <form id="stForm" class="panel" autocomplete="off">
      <div class="stIntro"><strong>${icon('jobs')}手动派单</strong>
        <span>仅显示当前账号提交的手动任务，按提交时间排列。</span></div>
      <div class="stFilters">
        <label>${icon('searchIcon')}<input id="stQ" type="search" placeholder="搜个人标题、任务 ID 或派单目标" aria-label="搜索个人标题、任务 ID 或派单目标" maxlength="64" spellcheck="false" autocorrect="off" autocapitalize="none" enterkeyhint="search"></label>
        <select id="stPeriod" aria-label="提交时间">${option('','全部时间')+options({'24h':'近 24 小时','7d':'近 7 天','30d':'近 30 天'})}</select>
        <select id="stStatus" aria-label="任务状态">${option('','全部状态')+options(filters)}</select>
        <div class="stTools"><button class="primary" id="stSearch" type="submit">查询</button>
          ${stAction('Reset','重置','class="simple"')}</div>
      </div>
    </form>
    <div id="stResults"></div>`;
}

// This endpoint returns bounded metadata only. Reject mismatched pages,
// duplicate identities and unexpected fields before constructing any rows.
function validSent(data,scope){
  const {page,pageSize,total,anchor,counts,items,now}=data||{};
  if(page!==scope.page||pageSize!==20||!stCount(now)||!stCount(total)||!counts||
    !stCount(counts.all)||!stStatuses.every(k=>stCount(counts[k]))||
    counts.all!==stStatuses.reduce((sum,k)=>sum+counts[k],0)||total!==counts[scope.status||'all']||
    !(stId(anchor)||anchor===''&&!counts.all)||scope.anchor&&anchor!==scope.anchor||
    !Array.isArray(items)||items.length!==Math.min(pageSize,Math.max(0,total-(page-1)*pageSize)))return false;
  const fields=['id','agent','title','byRole','status','createdAt','updatedAt','attempts','maxAttempts','resolved','outputWarning'];
  const fold=s=>s.replace(/[A-Z]/g,c=>c.toLowerCase()),q=fold(scope.q);
  return items.every((j,i)=>j&&Object.keys(j).every(k=>fields.includes(k))&&stId(j.id)&&stId(j.agent)&&
    typeof j.title==='string'&&j.title.length<=40&&j.title.isWellFormed()&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(j.title)&&
    typeof j.byRole==='boolean'&&typeof j.resolved==='boolean'&&stStatuses.includes(j.status)&&
    (!Object.hasOwn(j,'outputWarning')||j.status==='succeeded'&&typeof j.outputWarning==='string'&&Object.hasOwn(resultWarnings,j.outputWarning))&&
    (!scope.status||j.status===scope.status)&&[j.createdAt,j.updatedAt,j.attempts,j.maxAttempts].every(stCount)&&
    (!i||items[i-1].createdAt>=j.createdAt)&&[j.id,j.agent,j.title].some(s=>fold(s).includes(q)))&&
    new Set(items.map(j=>j.id)).size===items.length;
}
function sentRow(j){
  const target=employeeLabel(j.byRole)+' · '+esc(j.agent);
  const state=j.resolved?'<span class="pill cancelled"><span class="dot"></span>已核查结案</span>':pill(j.status);
  return `<article class="stRow" data-id="${esc(j.id)}" data-status="${j.status}">
    <div class="stIdentity"><strong>${esc(j.title)||target}</strong>
      ${j.title?`<small>${target}</small>`:''}${resultHint(j)}</div>
    <div class="stWhen">${esc(date(j.createdAt))}<small>已执行 ${j.attempts} 次</small></div>
    <div class="stState">${state}</div>
    <div class="stNumber"><span class="stId">${esc(j.id)}</span>
      <button type="button" class="simple stCopy" aria-label="复制任务 ID ${esc(j.id)}">${icon('copy')}复制 ID</button></div>
    <button type="button" class="stOpen" aria-label="查看任务 ${esc(j.id)}">查看任务${icon('next')}</button>
  </article>`;
}
function sentRows(data,scope){
  const {items,total,counts,page,pageSize}=data,pages=Math.ceil(total/pageSize);
  const labels={all:'全部',queued:'排队中',running:'执行中',succeeded:'已完成'};
  const emptyText=scope.q||scope.period||scope.status?'没有匹配的派单。请调整条件或重置筛选。':
    '还没有手动派单。点击「新建任务」发送第一条，受理后即可在这里查看。';
  return `<div id="stSummary" role="group" aria-label="按状态筛选派单">
    ${Object.entries(labels).map(([key,name])=>`<button type="button" data-status="${key}" aria-pressed="${key===(scope.status||'all')}">
      <span>${name}</span><strong>${counts[key].toLocaleString('zh-CN')}</strong></button>`).join('')}</div>
    <div class="stBar stCaption"><h2>派单记录 <small role="status">${total.toLocaleString('zh-CN')} 条</small></h2>
      <small>翻页时保留原查询范围。「查看最新」会加载新派单。</small></div>
    ${items.length?`<div id="stRows" class="panel">
      <div class="stHead"><span>个人标题 / 派单目标</span><span>提交时间</span><span>状态</span><span>任务 ID</span><span>操作</span></div>
      ${items.map(sentRow).join('')}</div>`:empty(emptyText)}
    ${pages>1?`<div class="stPages">
      ${stAction('First','首页',page===1?'disabled':'')}
      ${stAction('Prev','上一页',page===1?'disabled':'')}
      <span id="stPage">${page} / ${pages}</span>
      ${stAction('Next','下一页',page===pages?'disabled':'')}</div>`:''}`;
}

function renderSent(){
  if(!canOpen('sent'))return resetSent();
  if(sentSession)return sentSession.sync();
  const host=$('#content'),root=document.createElement('section');
  root.id='sentPage';
  root.innerHTML=sentLayout();
  views.delete(host);
  host.replaceChildren(root);
  const el=key=>root.querySelector('#st'+key);
  const results=el('Results'),filter=el('Form'),stamp=el('Stamp'),q=el('Q');
  const owner=pool.user.id,access=role(),token=activeToken,events=new AbortController();
  let snapshot=null,number=1,anchor='',revision=0,dirty=false,resume=false;
  const session=sentSession={sync,refresh,offline:()=>suspend(true),dispose(){
    revision++;
    events.abort();
    snapshot=null;
    root.remove();
  }};
  const live=()=>sentSession===session&&page==='sent'&&root.isConnected&&pool?.user?.id===owner&&
    role()===access&&activeToken===token&&sessionStorage.getItem(tokenKey)===token;
  const ready=()=>live()&&!document.hidden&&$('#warning').hidden;
  function sync(){
    if(!snapshot)return;
    const changed=snapshot.items.some(j=>{
      const recent=pool.jobs.find(r=>r.id===j.id);
      return recent&&(recent.status!==j.status||recent.attempts!==j.attempts);
    });
    const stale=changed||pool.now-snapshot.now>=60000;
    stamp.textContent='截至 '+clock(snapshot.now)+(changed?' · 有新进展':stale?' · 建议刷新':'');
    stamp.classList.toggle('stOld',stale);
  }
  function refresh(explicit){
    if(!ready()||dirty||!explicit&&!resume)return;
    return load(number);
  }
  function message(text,failed=false){
    stamp.textContent='';
    snapshot=null;
    results.innerHTML=failed?`<div id="stError" role="alert" class="panel stBar"><span>${esc(text)}</span>
      ${stAction('Retry','重新查询')}</div>`:empty(esc(text));
  }
  function suspend(offline){
    if(!live())return;
    revision++;
    resume=true;
    if(!dirty)message(offline?'连接中断，恢复网络后再核对派单记录。':'返回后重新核对派单记录。',offline);
  }
  function edit(){
    revision++;
    dirty=true;
    el('Refresh').disabled=true;
    message('筛选已修改，请点击查询。');
  }
  async function load(target,{fresh=false,scroll=false}={}){
    if(!live()||document.hidden)return;
    const ticket=++revision;
    const current=()=>ready()&&ticket===revision;
    if(fresh)anchor='';
    number=target;
    dirty=false;
    el('Refresh').disabled=false;
    if(!$('#warning').hidden)return suspend(true);
    resume=false;
    if(q.value.length>64||!q.value.isWellFormed()||!executionSafe(q.value)||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(q.value)){
      q.value='';
      edit();
      return message('请用标题、任务 ID 或目标查询，勿输入凭据。',true);
    }
    const scope={page:target,q:q.value.trim(),status:el('Status').value,period:el('Period').value,anchor};
    message('正在核对本人派单…');
    try{
      const data=await request('jobs/sent',scope);
      if(!current())return;
      if(!validSent(data,scope))throw Error();
      anchor=data.anchor;
      const last=Math.max(1,Math.ceil(data.total/data.pageSize));
      if(target>last)return load(last,{scroll});
      snapshot=data;
      results.innerHTML=sentRows(data,scope);
      sync();
      if(scroll)results.scrollIntoView({block:'start'});
    }catch(error){
      if(!current())return;
      if(error.status===409){
        anchor='';number=1;
        message('原分页位置已失效，请重新查询最新派单。',true);
      }else message(error.status===400?'请检查筛选条件，勿输入凭据或邮箱。':'无法核对派单，请检查网络和登录状态。',true);
    }
  }
  // Pressing Enter leaves the search field focused. Its later change on
  // blur must not remove the matched row under the user's finger.
  filter.oninput=edit;
  filter.onchange=event=>{if(event.target!==q)edit();};
  filter.onsubmit=e=>{e.preventDefault();void load(1,{fresh:true});};
  root.addEventListener('click',event=>{
    const b=event.target.closest('button');
    if(!b||b.disabled||!live())return;
    switch(b.id){
      case 'stRefresh':return void load(1,{fresh:true});
      case 'stReset':filter.reset();return void load(1,{fresh:true});
      case 'stRetry':return void load(number);
      case 'stFirst':return void load(1,{scroll:true});
      case 'stPrev':return void load(number-1,{scroll:true});
      case 'stNext':return void load(number+1,{scroll:true});
    }
    if(!snapshot||!ready())return;
    const status=b.dataset.status;
    if(status){
      el('Status').value=status==='all'||status===el('Status').value?'':status;
      return void load(1);
    }
    const row=b.closest('.stRow'),id=row?.dataset.id;
    if(!snapshot.items.some(j=>j.id===id))return;
    if(b.classList.contains('stOpen'))return void openScopedDetail(id,{fromSent:true});
    if(b.classList.contains('stCopy'))return void copySentId(row.querySelector('.stId'),id,()=>ready()&&row.isConnected);
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden)suspend(false);},{signal:events.signal});
  window.addEventListener('pagehide',()=>suspend(false),{signal:events.signal});
  if(document.hidden)suspend(false);
  else void load(1);
}
