'use strict';

let operationBatchesSession=null;
function resetOperationBatches(logout=false){
  operationBatchesSession?.dispose();
  operationBatchesSession=null;
  if(logout)operationViews.clear();
}

const obFilters={all:'全部',active:'进行中',pending:'待审批',attention:'需关注',done:'已完成'};
const obIssues=['review','failed','rejected','cancelled'];
const obLive=['pending','queued','running'];
const obStates=['done','running','queued','pending',...obIssues];
const obNumber=n=>n.toLocaleString('zh-CN');
const obSecret=/tk_[a-z0-9_-]{29}/i;
const obId=x=>typeof x==='string'&&executionId(x)&&!obSecret.test(x);
const obCounter=x=>Number.isSafeInteger(x)&&x>=0;
const obTime=x=>obCounter(x)&&x<=8.64e15;
const obShape=(x,keys)=>x&&typeof x==='object'&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const obFold=text=>text.replace(/[A-Z]/g,c=>c.toLowerCase());
function obMatches(members,filter){
  switch(filter){
    case 'active':return members.some(m=>obLive.includes(m.status));
    case 'pending':return members.some(m=>m.status==='pending');
    case 'attention':return members.some(m=>obIssues.includes(m.status));
    case 'done':return members.every(m=>m.status==='done');
    default:return true;
  }
}

// Validate the entire batch before making any drill-down controls available.
// A row contains no operation arguments, messages, decisions or request IDs.
function obValid(data,scope,owner){
  if(!obShape(data,['page','pageSize','total','now','counts','items']))return false;
  const {page,pageSize,total,now,counts,items}=data,keys=Object.keys(obFilters);
  if(page!==scope.page||pageSize!==10||!obTime(now)||!obShape(counts,keys)||
    !keys.every(k=>obCounter(counts[k])&&counts[k]<=counts.all)||counts.pending>counts.active||
    counts.done+Math.max(counts.active,counts.attention)>counts.all||
    counts.done+counts.active+counts.attention<counts.all||total!==counts[scope.filter||'all']||
    !Array.isArray(items)||items.length!==Math.max(0,Math.min(pageSize,total-(page-1)*pageSize)))return false;
  const ids=new Set(),batches=new Set(),q=obFold(scope.q);
  for(const [i,row] of items.entries()){
    if(!obShape(row,['batchId','actor','kind','createdAt','updatedAt','members']))return false;
    const {batchId,actor,kind,createdAt,updatedAt,members}=row;
    if(!validRef(batchId)||batches.has(batchId)||!obId(actor)||(scope.mine&&actor!==owner)||
      typeof kind!=='string'||!(Object.hasOwn(operationLabels,kind)||
        kind.startsWith('power.')&&Object.hasOwn(powerNames,kind))||
      !obTime(createdAt)||!obTime(updatedAt)||i&&createdAt>items[i-1].createdAt||
      !Array.isArray(members)||!members.length||members.length>50)return false;
    batches.add(batchId);
    const devices=new Set();
    for(const m of members){
      if(!obShape(m,['id','node','status','updatedAt','deadlineAt'])||!obId(m.id)||!obId(m.node)||
        ids.has(m.id)||devices.has(m.node)||!obStates.includes(m.status)||!obTime(m.updatedAt)||
        (obLive.includes(m.status)?!obTime(m.deadlineAt)||m.deadlineAt<=m.updatedAt:m.deadlineAt!==null))return false;
      ids.add(m.id);devices.add(m.node);
    }
    if(scope.node&&!devices.has(scope.node)||!obMatches(members,scope.filter)||
      updatedAt!==Math.max(...members.map(m=>m.updatedAt))||
      q&&![batchId,actor,...members.flatMap(m=>[m.id,m.node])].some(value=>obFold(value).includes(q)))return false;
  }
  return keys.every(key=>items.filter(row=>obMatches(row.members,key)).length<=counts[key]);
}

function obTemplate(node){
  return `<div class="obBar" id="obTop">
      <a id="obBack" href="${node?'#nodes/'+node+'/commands':'#commands'}">${icon('next')}${node?'设备运维记录':'运维审批'}</a>
      <div><small id="obStamp"></small><button type="button" id="obRefresh">${icon('refresh')}刷新</button></div>
    </div>
    ${node?`<div id="obScope"><span>${icon('server')}包含 <b>${esc(node)}</b> 的完整批次</span><a href="#operationBatches">查看全部批次</a></div>`:''}
    <form id="obForm" class="panel" autocomplete="off">
      <div class="obSearch">
        <label>${icon('searchIcon')}<input id="obQ" type="search" placeholder="批次号、设备 ID、操作号或发起人" aria-label="搜索批次号、设备 ID、操作号或发起人" enterkeyhint="search" autocapitalize="none" autocorrect="off" spellcheck="false"></label>
        <label class="obMine"><input type="checkbox" id="obMine">我发起的</label>
        <button id="obSearch" class="primary" type="submit">查询</button>
        <button id="obReset" class="simple" type="button">重置</button>
      </div>
      <div id="obCounts" role="group" aria-label="按批次状态筛选">
        ${Object.entries(obFilters).map(([key,label])=>`<button type="button" data-ob-filter="${key}">
          <span>${label}</span><strong>—</strong></button>`).join('')}
      </div>
    </form>
    <div id="obResults" tabindex="-1"></div>`;
}

function obMemberDetails(row,selected,node,now){
  const members=row.members;
  return `<div class="obMembers" id="ob-${row.batchId}">
    <div class="obBar obLegend"><h3>批次设备 · ${selected?commandStates[selected]:'全部'}</h3>
      ${selected?'<button type="button" class="obShowAll simple">显示全部设备</button>':'<small>按提交顺序</small>'}</div>
    ${members.map((m,i)=>{
      if(selected&&m.status!==selected)return '';
      const expired=m.deadlineAt!==null&&m.deadlineAt<=now;
      return `<div class="obMember" data-state="${m.status}" data-node="${m.node}">
        <div class="obDevice"><span>${String(i+1).padStart(2,'0')}</span><strong>${esc(m.node)}</strong>${m.node===node?'<em>当前设备</em>':''}</div>
        <div class="obMemberStatus"><i></i>${commandStates[m.status]}</div>
        <small class="obDeadline">${expired?'截止时间已到，请刷新核对':m.deadlineAt!==null?'截止 '+esc(date(m.deadlineAt)):'更新 '+esc(date(m.updatedAt))}</small>
        <div class="obDrill">
          <small class="obOpId">操作号　${esc(m.id)}</small>
          <button type="button" class="simple obInspectOne" data-member="${esc(m.id)}" aria-label="查看 ${esc(m.node)} 的操作详情">操作详情${icon('next')}</button>
        </div>
      </div>`;
    }).join('')}
    <div class="obClose"><button type="button" class="simple obCollapse">收起设备${icon('next')}</button></div>
  </div>`;
}

function obRow(row,expanded,selected,node,now){
  const {batchId,kind,createdAt,actor,updatedAt,members}=row;
  const states=obStates.map(state=>({state,n:members.filter(m=>m.status===state).length})).filter(s=>s.n);
  const hint=obMatches(members,'attention')?'attention':obMatches(members,'pending')?'pending':obMatches(members,'done')?'done':'active';
  let x=0;
  return `<article class="panel obRow" data-batch="${batchId}">
    <div class="obBody">
      <div class="obIdentity">
        <div class="obTitle"><h3>${esc(operationName(kind))}</h3>
          <span data-ob-tone="${hint}">${obFilters[hint]}</span></div>
        <div class="obMeta">${icon('people')}<b>${esc(actor)}</b> · ${esc(date(createdAt))}</div>
        <small class="obId">批次号　${batchId}</small>
      </div>
      <div class="obBatchProgress">
        <div class="obBar"><strong>${members.length} 台 Mac</strong><small>更新于 ${clock(updatedAt)}</small></div>
        <svg class="obMeter" aria-hidden="true" viewBox="0 0 ${members.length} 1" preserveAspectRatio="none">
          ${states.map(({state,n})=>{
            const start=x;x+=n;
            return `<rect data-state="${state}" x="${start}" y="0" width="${n}" height="1"/>`;
          }).join('')}
        </svg>
        <div class="obChips" role="group" aria-label="按状态查看本批次设备">
          ${states.map(({state,n})=>`<button type="button" data-state="${state}" aria-pressed="${expanded&&selected===state}">
            <i></i>${commandStates[state]} <b>${n}</b>
          </button>`).join('')}
        </div>
      </div>
      <div class="obButtons">
        <button type="button" class="obExpand" aria-expanded="${expanded}">
          ${expanded?'收起设备':'查看设备'}${icon('next')}</button>
        <button type="button" class="obInspect simple" title="在运维审批中查看本批次的全部操作">查看本批次${icon('next')}</button>
      </div>
    </div>
    ${expanded?obMemberDetails(row,selected,node,now):''}
  </article>`;
}

function obList(data,scope,expanded,selected){
  const {total,page,pageSize,items}=data,pages=Math.max(1,Math.ceil(total/pageSize));
  const noMatch=scope.q||scope.node||scope.mine||scope.filter;
  const message=page>1?'本页已无批次，请返回首页。':noMatch?'没有匹配的运维批次，请调整筛选条件。':
    '还没有可查看的批次。旧版未记录批次号的操作可在 <a href="#commands">运维审批</a> 查询。';
  return `<div class="obBar obCaption"><h2>运维批次 <small role="status">共 ${obNumber(total)} 批</small></h2>
      <small>点按状态查看设备</small></div>
    <div id="obList">${items.length?items.map(row=>obRow(row,row.batchId===expanded,selected,scope.node,data.now)).join(''):empty(message)}</div>
    ${page>1||pages>1?`<div id="obPages"><small>第 ${page} 页 · 共 ${pages} 页</small><div>
      <button type="button" id="obFirst" ${page<=1?'disabled':''}>首页</button>
      <button type="button" id="obPrev" ${page<=1?'disabled':''}>上一页</button>
      <button type="button" id="obNext" ${page>=pages?'disabled':''}>下一页</button>
    </div></div>`:''}
    <p class="obFoot">最近提交的批次排在前面。待审批计入进行中。含待核查、失败、拒绝或取消的批次计入需关注，同一批可同时处于进行中。无批次号的历史操作请到 <a href="#commands">运维审批</a> 查询。</p>`;
}


// Restore filters for this navigation entry, but always read fresh data.
function renderOperationBatches(){
  if(!pool||!canOperate())return resetOperationBatches(true);
  if(operationBatchesSession)return;
  const root=document.createElement('section'),host=$('#content'),hash=location.hash;
  root.id='obPage';
  views.delete(host);
  host.replaceChildren(root);
  const path=hash.split('/'),node=path[1]||'';
  if(path[0]!=='#operationBatches'||path.length>2||path.length===2&&!obId(node)){
    root.innerHTML=empty('运维批次链接无效。<a href="#commands">返回运维审批</a>');
    history.replaceState(null,'','#operationBatches/invalid/');
    operationBatchesSession={dispose:()=>root.remove(),refresh(){},offline(){}};
    return;
  }
  root.innerHTML=obTemplate(node);
  const field=name=>root.querySelector('#ob'+name);
  const owner=pool.user.id,identity=role(),token=activeToken;
  const restored=operationView(hash);
  const q=field('Q'),mine=field('Mine'),stamp=field('Stamp'),results=field('Results');
  const events=new AbortController(),listener={signal:events.signal};
  const session=operationBatchesSession={dispose,refresh:reload,offline};
  const live=()=>operationBatchesSession===session&&root.isConnected&&location.hash===hash&&page==='operationBatches'&&
    pool?.user?.id===owner&&role()===identity&&token===activeToken&&activeToken===sessionStorage.getItem(tokenKey);
  const ready=()=>live()&&!document.hidden&&$('#warning').hidden;
  const signature=()=>JSON.stringify([pool.commandCounts,pool.commands.map(c=>[c.id,c.status,c.updatedAt])]);
  let scope=restored?.scope||{page:1,q:'',node,mine:false,filter:''},expanded=restored?.expanded||'',selected=restored?.selected||'';
  let lastMarkup='',retryRead=false;
  let focusBatch=restored?.id||'',focusMember=restored?.memberId||'',snapshot=null,revision=0,lastSignature='',dirty=false,resume=false,loading=false;
  q.value=scope.q;
  mine.checked=scope.mine;

  function dispose(){
    events.abort();
    revision++;
    snapshot=null;lastMarkup='';
    root.remove();
  }
  function counts(){
    for(const b of root.querySelectorAll('[data-ob-filter]')){
      const key=b.dataset.obFilter;
      b.setAttribute('aria-pressed',String(key===(scope.filter||'all')));
      b.querySelector('strong').textContent=snapshot?obNumber(snapshot.counts[key]):'—';
    }
  }
  function notice(message,retry=false){
    snapshot=null;lastMarkup='';
    stamp.textContent='';
    counts();
    results.innerHTML=`<div class="panel obBatchNotice" role="status">${esc(message)}${retry?'<button type="button" id="obRetry">重新查询</button>':''}</div>`;
  }
  function offline(){
    revision++;
    loading=false;
    resume=true;
    if(live())notice(document.hidden?'返回后重新读取批次。':'连接中断，恢复后将重新核对批次。');
  }
  function reload(explicit){
    if(!ready())return;
    if(dirty){
      if(resume){resume=false;notice('已修改条件，请点击查询。');}
      return;
    }
    if(explicit||resume)return read();
    if(retryRead&&!loading&&!pressingNavigation())return read({retry:true});
    if(!snapshot||loading||pressingNavigation()||lastSignature===signature()&&pool.now-snapshot.now<60000)return;
    return read({quiet:true});
  }
  function focus(id,selector,scroll=false){
    const card=results.querySelector(`[data-batch="${id}"]`);
    const element=card?.querySelector(selector)||card?.querySelector('.obExpand')||field('Retry')||results;
    element.focus({preventScroll:true});
    if(scroll)(element.closest('.obMember,.obRow')||element).scrollIntoView({block:'start'});
  }
  function paint(scroll=false){
    const b=document.activeElement,card=b?.closest('.obRow');
    const same=card&&results.contains(card);
    const selector=b?.dataset.member?'button[data-member="'+CSS.escape(b.dataset.member)+'"]':
      b?.dataset.state?'button[data-state="'+b.dataset.state+'"]':
      b?.matches('.obInspect')?'.obInspect':'.obExpand';
    if(!snapshot.items.some(row=>row.batchId===expanded)){
      expanded='';selected='';
    }else if(selected&&!snapshot.items.find(row=>row.batchId===expanded).members.some(m=>m.status===selected)){
      selected='';
    }
    counts();
    const markup=obList(snapshot,scope,expanded,selected);
    if(markup!==lastMarkup||!field('List')){
      results.innerHTML=markup;
      lastMarkup=markup;
      if(same&&!scroll)focus(card.dataset.batch,selector);
      else if(!scroll&&b?.matches('#obPages button'))results.querySelector('#'+b.id)?.focus({preventScroll:true});
    }
    if(focusBatch){
      focus(focusBatch,focusMember?'button[data-member="'+CSS.escape(focusMember)+'"]':'.obInspect',true);
      focusBatch=focusMember='';
    }else if(scroll){
      results.focus({preventScroll:true});
      results.scrollIntoView({block:'start'});
    }
  }
  async function read({quiet=false,scroll=false,retry=false}={}){
    if(!live())return;
    if(!ready())return offline();
    const ticket=++revision,requestScope=scope,stampAtRequest=signature();
    loading=true;resume=false;retryRead=false;
    if(!quiet)notice('正在核对运维批次…');
    let received=false;
    try{
      const data=await request('commands/batches',requestScope);
      received=true;
      if(ticket!==revision||!ready()||quiet&&pressingNavigation())return;
      if(!obValid(data,requestScope,owner))throw Error();
      snapshot=data;
      lastSignature=stampAtRequest;
      stamp.textContent='截至 '+clock(data.now);
      paint(scroll);
    }catch(err){
      if(ticket!==revision||!ready())return;
      // Avoid resending rejected text on foreground refresh or reconnect.
      if(err.status===400&&requestScope.q){
        dirty=true;q.value='';
        scope={...scope,q:''};
        return notice('已清除无效搜索词，请移除凭据和控制字符后再查询。');
      }
      retryRead=!retry&&!received&&(!err.status||err.status>=500);
      const message=retryRead?'读取中断，下次同步时将自动重试一次。':err.status===409?'批次记录不完整，请在运维审批中核对单台设备。':
        err.status===400?'请检查搜索条件，移除凭据和控制字符。':'未能核对批次，请重新查询。';
      notice(message,true);
    }finally{
      if(ticket===revision)loading=false;
    }
  }
  function apply(filter=scope.filter){
    revision++;
    loading=false;
    dirty=true;
    if(!executionSafe(q.value)||obSecret.test(q.value)||!q.value.isWellFormed()||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(q.value)){
      q.value='';
      return notice('搜索词最多 120 个字符，请勿输入令牌或控制字符。');
    }
    scope={page:1,node,q:q.value.trim(),mine:mine.checked,filter};
    expanded=selected=focusBatch=focusMember='';
    dirty=false;
    void read();
  }
  function toggle(row,b){
    const id=row.batchId;
    const state=b.dataset.state;
    const closing=b.matches('.obCollapse')||b.matches('.obExpand')&&expanded===id;
    expanded=closing?'':id;
    selected=state&&b.getAttribute('aria-pressed')!=='true'?state:'';
    const scroll=b.matches('.obCollapse');
    paint();
    if(scroll)focus(id,'.obExpand',true);
    else if(b.matches('.obShowAll'))focus(id,'.obExpand');
    else if(!closing){
      const details=field('-'+id),card=details.closest('.obRow');
      const top=details.getBoundingClientRect().top;
      if(top<85||top>innerHeight-160){
        const target=top-card.getBoundingClientRect().top>innerHeight-245?details:card;
        target.scrollIntoView({block:'start'});
      }
    }
  }
  field('Form').onsubmit=e=>{e.preventDefault();apply();};
  q.oninput=()=>{
    dirty=true;revision++;loading=false;
    notice('已修改条件，请点击查询。');
  };
  mine.onchange=()=>apply();
  root.addEventListener('click',event=>{
    const b=event.target.closest('button');
    if(!b||!live())return;
    if(b.id==='obReset'){
      q.value='';mine.checked=false;return apply('');
    }
    if(b.dataset.obFilter)return apply(b.dataset.obFilter==='all'?'':b.dataset.obFilter);
    if(b.id==='obRefresh'||b.id==='obRetry')return dirty?apply():void read();
    if(!ready()||!snapshot)return;
    const next={obFirst:1,obNext:scope.page+1,obPrev:scope.page-1}[b.id];
    if(next){
      scope={...scope,page:next};
      selected=expanded='';
      return void read({scroll:true});
    }
    const card=b.closest('.obRow');
    const row=snapshot.items.find(row=>row.batchId===card?.dataset.batch);
    if(!row)return;
    if(b.matches('.obInspect,.obInspectOne')){
      const member=row.members.find(m=>m.id===b.dataset.member&&m.node===b.closest('.obMember')?.dataset.node);
      if(b.matches('.obInspectOne')&&!member)return;
      rememberOperationView(hash,{scope,id:row.batchId,expanded,selected,memberId:member?.id});
      return openOperationBatch(row.batchId,member);
    }
    toggle(row,b);
  });
  // mobile.js checks the current session with /state before reloading the foreground view.
  document.addEventListener('visibilitychange',()=>{if(document.hidden)offline();},listener);
  window.addEventListener('pagehide',offline,listener);
  void read();
}
