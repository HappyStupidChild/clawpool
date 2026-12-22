'use strict';

// Never persist order filters or treat an app's request number as a task ID.
let appOrdersSession=null;
function resetAppOrders(){
  appOrdersSession?.dispose();
  appOrdersSession=null;
}

const aoFilters={all:'全部',pending:'待审批',active:'进行中',attention:'需关注',done:'已完成',cancelled:'已取消'};
const aoPeriods={'24h':86400000,'7d':604800000,'30d':2592000000};
const aoActions={approve:'批准',reject:'拒绝',none:'无审批记录'};
const aoSecret=/cp_[a-z0-9_-]{43}|tk_[a-z0-9_-]{29}|^(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]{16,}/i;
const aoId=x=>typeof x==='string'&&portalId.test(x)&&!/cp_[a-zA-Z0-9_-]{43}/.test(x);
const aoQueryId=x=>aoId(x)&&!aoSecret.test(x)&&!invalidHistoryInput(x);
const aoShape=(x,fields)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===fields.length&&fields.every(k=>Object.hasOwn(x,k));
const aoCount=x=>Number.isSafeInteger(x)&&x>=0;
const aoTime=x=>aoCount(x)&&x<=8.64e15;
const aoNumber=x=>x.toLocaleString('zh-CN');

function aoMatch(j,filter){
  switch(filter){
    case 'pending':return j.status==='pending';
    case 'active':return j.status==='queued'||j.status==='running';
    case 'attention':return j.status==='failed'||j.needsReview||!!j.outputWarning;
    case 'done':return j.status==='succeeded';
    case 'cancelled':return j.status==='cancelled';
    default:return true;
  }
}

// A request number or decision ID is unique only within its originating app.
function aoValid(data,scope,owner){
  if(!aoShape(data,['page','pageSize','total','now','counts','items']))return false;
  const {page,pageSize,total,now,counts,items}=data,keys=Object.keys(aoFilters);
  if(page!==scope.page||pageSize!==20||!aoTime(now)||!aoShape(counts,keys)||
    !keys.every(k=>aoCount(counts[k])&&counts[k]<=counts.all)||
    counts.pending+counts.active+Math.max(counts.attention,counts.done+counts.cancelled)>counts.all||
    counts.pending+counts.active+counts.done+counts.cancelled+counts.attention<counts.all||
    total!==counts[scope.filter||'all']||!Array.isArray(items)||
    items.length!==Math.max(0,Math.min(pageSize,total-(page-1)*pageSize)))return false;
  const ids=new Set(),requests=new Set(),decisions=new Set();
  for(const [i,j] of items.entries()){
    if(!aoShape(j,['id','appId','capability','requestId','status','createdAt','updatedAt','needsReview','outputWarning','decision']))return false;
    const {id,appId,capability,requestId,status,createdAt,updatedAt,needsReview,outputWarning,decision:d}=j;
    if(!validRef(id)||ids.has(id)||![appId,capability,requestId].every(aoId)||requests.has(appId+'/'+requestId)||
      !aoTime(createdAt)||!aoTime(updatedAt)||i&&createdAt>items[i-1].createdAt||
      scope.period&&(createdAt<now-aoPeriods[scope.period]||createdAt>now)||
      typeof status!=='string'||!Object.hasOwn(states,status)||typeof needsReview!=='boolean'||
      status!=='cancelled'&&needsReview!==(status==='review')||
      typeof outputWarning!=='string'||!Object.hasOwn(rsWarnings,outputWarning)||outputWarning&&status!=='succeeded'||
      !aoMatch(j,scope.filter)||['appId','capability','requestId'].some(k=>scope[k]&&j[k]!==scope[k]))return false;
    ids.add(id);requests.add(appId+'/'+requestId);
    if(d!==null){
      if(!aoShape(d,['action','actor','at','decisionId'])||!['approve','reject'].includes(d.action)||
        !aoId(d.actor)||!aoTime(d.at)||d.decisionId!==null&&!validRef(d.decisionId)||
        status==='pending'||d.action==='reject'&&status!=='cancelled')return false;
      if(d.decisionId){
        const key=appId+'/'+d.decisionId.toLowerCase();
        if(decisions.has(key))return false;
        decisions.add(key);
      }
    }
    if(scope.mine&&d?.actor!==owner||scope.actor&&d?.actor!==scope.actor||
      scope.action&&(d?.action||'none')!==scope.action||
      scope.decisionId&&d?.decisionId?.toLowerCase()!==scope.decisionId.toLowerCase())return false;
  }
  return keys.every(k=>items.filter(j=>aoMatch(j,k)).length<=counts[k]);
}

function aoTemplate(appId){
  const input=(field,label,hint)=>`<input id="ao${field}" type="search" placeholder="${hint}" aria-label="${label}"
    autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="search">`;
  return `<div class="aoBar" id="aoTop">
      <a id="aoBack" href="#apps${appId?'/'+appId:''}">${icon('next')}${appId?'应用详情':'应用接入'}</a>
      <div><small id="aoStamp"></small><button type="button" id="aoRefresh">${icon('refresh')}刷新</button></div>
    </div>
    ${appId?`<div class="aoBar" id="aoScope"><span>${icon('plug')}仅看应用 <strong>${esc(appId)}</strong></span><a href="#appOrders">全部应用</a></div>`:''}
    <form class="panel" id="aoForm" autocomplete="off">
      <div class="aoSearch">
        <label class="aoFind">${icon('searchIcon')}${input('Request','请求号','输入完整请求号')}</label>
        <select id="aoPeriod" aria-label="按提交时间筛选">${option('','全部时间')+options(rsPeriods)}</select>
        <label class="aoMine"><input id="aoMine" type="checkbox">我的审批</label>
        <button id="aoToggle" type="button" aria-expanded="false" aria-controls="aoFilters">${icon('controls')}筛选</button>
        <button id="aoSearch" type="submit" class="primary">查询</button>
        <button id="aoReset" type="button" class="simple">重置</button>
      </div>
      <div id="aoFilters" hidden>
        ${appId?'':`<label>应用 ID${input('AppId','应用 ID','全部应用')}</label>`}
        <label>能力 ID${input('Cap','能力 ID','全部能力')}</label>
        <label>审批人${input('Actor','审批人','账号 ID')}</label>
        <label>审批决定<select id="aoAction">${option('','全部决定')+options(aoActions)}</select></label>
        <label class="aoLong">审批号${input('Decision','审批号','完整 UUID')}</label>
        <small>输入完整编号，除审批号外区分大小写。「我的审批」只包含本人已批准或拒绝的请求。</small>
      </div>
      <small id="aoCriteria" hidden></small>
      <div id="aoCounts" role="group" aria-label="按工单状态筛选">
        ${Object.entries(aoFilters).map(([key,label])=>`<button type="button" data-ao-filter="${key}">
          <span>${label}</span><strong>—</strong></button>`).join('')}
      </div>
    </form>
    <div id="aoResults" tabindex="-1"></div>`;
}

function aoRow(j,expanded){
  const {id,appId,requestId,capability,status,decision:d}=j;
  const pending=status==='pending',app=appById(appId);
  const warning=rsWarnings[j.outputWarning]||(j.needsReview&&status==='cancelled'?'人工核查已结案':'');
  return `<article class="panel aoRow" data-id="${id}" data-state="${status}">
    <div class="aoSource">
      <h3>${icon('plug')}${esc(app?.name||appId)}</h3>
      <small>${esc(appId)} <span>/</span> ${esc(capability)}</small>
      ${app?.environment||app?.platform?`<small>当前 · ${esc(appLabels(app).slice(0,2).join(' · '))}</small>`:''}
    </div>
    <div class="aoRequest"><strong>${esc(requestId)}</strong><small>提交 ${esc(date(j.createdAt))}</small></div>
    <div class="aoState">${pill(status)}${warning?`<small class="aoIssue">${esc(warning)}</small>`:''}</div>
    <div class="aoBy">
      ${d?`<span><b data-decision="${d.action}">已${aoActions[d.action]}</b> · ${esc(d.actor)}</span><small>${esc(date(d.at))}</small>`:
        `<small>${pending?'等待管理员审核':'无审批记录'}</small>`}
    </div>
    <div class="aoButtons">
      <button type="button" class="aoIds simple" aria-controls="aoRef-${id}" aria-expanded="${expanded}">编号${icon('next')}</button>
      <button type="button" class="aoDetail simple">任务详情</button>
      <button type="button" class="aoDecision${pending?' primary':''}">${pending?'审核请求':'审批记录'}</button>
    </div>
    <div class="aoRefs" id="aoRef-${id}" ${expanded?'':'hidden'}>
      <div>任务 ID<strong>${id}</strong></div>
      <div>审批号<strong>${d?.decisionId||(d?'未记录':'暂无')}</strong></div>
      <div>更新于<strong>${esc(date(j.updatedAt))}</strong></div>
      ${app?.ownerLabel?`<div>当前负责人<strong>${esc(app.ownerLabel)}</strong></div>`:''}
    </div>
  </article>`;
}

function aoList(data,expanded){
  const {total,page,pageSize,items}=data,pages=Math.max(1,Math.ceil(total/pageSize));
  const message=page>1?'本页已无工单，请返回首页。':!data.counts.all?
    '暂无匹配的应用工单。请核对完整编号，或重置筛选。':'此状态下暂无工单，试试其他状态。';
  return `<div class="aoBar aoCaption"><h2>请求记录 <small role="status">共 ${aoNumber(total)} 条</small></h2><small>最近提交优先</small></div>
    <div id="aoList">${items.length?items.map(j=>aoRow(j,expanded.has(j.id))).join(''):empty(message)}</div>
    ${page>1||pages>1?`<div class="aoBar" id="aoPages"><small>第 ${page} 页 · 共 ${pages} 页</small><div>
      <button type="button" id="aoFirst" ${page===1?'disabled':''}>首页</button>
      <button type="button" id="aoPrev" ${page===1?'disabled':''}>上一页</button>
      <button type="button" id="aoNext" ${page>=pages?'disabled':''}>下一页</button>
    </div></div>`:''}
    <p class="aoFoot">同一请求号可能来自不同应用，请先核对应用 ID。「需关注」包含失败、待核查、人工核查已结案和结果异常，可能与已完成、已取消重叠。</p>`;
}

function renderAppOrders(){
  if(!pool||!isAdmin())return resetAppOrders();
  if(appOrdersSession)return;
  const root=document.createElement('section'),host=$('#content'),hash=location.hash;
  root.id='aoPage';
  views.delete(host);
  host.replaceChildren(root);
  const path=hash.split('/'),appId=path[1]||'';
  if(path[0]!=='#appOrders'||path.length>2||path.length===2&&!aoQueryId(appId)){
    root.innerHTML=empty('应用工单链接无效。<a href="#apps">返回应用接入</a>');
    history.replaceState(null,'','#appOrders/invalid/');
    appOrdersSession={dispose:()=>root.remove(),refresh(){},offline(){}};
    return;
  }
  root.innerHTML=aoTemplate(appId);
  const field=name=>root.querySelector('#ao'+name);
  const results=field('Results'),stamp=field('Stamp'),form=field('Form');
  const owner=pool.user.id,token=activeToken;
  const events=new AbortController(),listener={signal:events.signal};
  const session=appOrdersSession={dispose,refresh:reload,offline};
  const live=()=>appOrdersSession===session&&root.isConnected&&location.hash===hash&&page==='appOrders'&&
    pool?.user?.id===owner&&isAdmin()&&token===activeToken&&activeToken===sessionStorage.getItem(tokenKey);
  const ready=()=>live()&&!document.hidden&&$('#warning').hidden&&navigator.onLine!==false;
  const signature=()=>JSON.stringify([pool.appApprovalCount,pool.jobs.filter(j=>j.appId).map(j=>[j.id,j.updatedAt,j.status])]);
  const criteria=filter=>({page:1,appId:appId||field('AppId').value.trim(),capability:field('Cap').value.trim(),
    requestId:field('Request').value.trim(),actor:field('Actor').value.trim(),decisionId:field('Decision').value.trim(),
    mine:field('Mine').checked,period:field('Period').value,action:field('Action').value,filter});
  const expanded=new Set();
  let scope=criteria(''),snapshot=null,revision=0,lastSignature='',lastMarkup='',dirty=false,resume=false,retryRead=false,loading=false;

  function dispose(){
    events.abort();
    revision++;
    snapshot=null;
    root.remove();
  }
  function counts(){
    for(const b of root.querySelectorAll('[data-ao-filter]')){
      const key=b.dataset.aoFilter;
      b.setAttribute('aria-pressed',String(key===(scope.filter||'all')));
      b.querySelector('strong').textContent=snapshot?aoNumber(snapshot.counts[key]):'—';
    }
  }
  function notice(message,retry=false){
    snapshot=null;lastMarkup='';
    stamp.textContent='';
    counts();
    results.innerHTML=`<div class="panel aoNotice" role="status">${esc(message)}${retry?'<button type="button" id="aoRetry">重新查询</button>':''}</div>`;
  }
  function offline(){
    revision++;
    loading=false;
    resume=true;
    if(live())notice(document.hidden?'返回后重新读取工单。':'连接中断，恢复后将重新核对工单。');
  }
  function reload(explicit){
    if(!ready())return;
    if(dirty){
      if(resume){resume=false;notice('已修改条件，请点击查询。');}
      return;
    }
    if(explicit)return read();
    if(loading||pressingNavigation())return;
    if(resume)return read();
    if(retryRead)return read({retry:true});
    if(!snapshot||lastSignature===signature()&&pool.now-snapshot.now<30000)return;
    return read({quiet:true});
  }
  function paint(scroll=false){
    const b=document.activeElement,card=b?.closest('.aoRow'),same=card&&results.contains(card);
    for(const id of expanded)if(!snapshot.items.some(j=>j.id===id))expanded.delete(id);
    counts();
    const markup=aoList(snapshot,expanded);
    if(markup!==lastMarkup){
      results.innerHTML=markup;
      lastMarkup=markup;
      if(!scroll&&same){
        const selector=b.matches('.aoIds')?'.aoIds':b.matches('.aoDetail')?'.aoDetail':'.aoDecision';
        results.querySelector(`[data-id="${card.dataset.id}"] ${selector}`)?.focus({preventScroll:true});
      }else if(!scroll&&b?.matches('#aoPages button'))results.querySelector('#'+b.id)?.focus({preventScroll:true});
    }
    if(scroll){
      results.focus({preventScroll:true});
      results.scrollIntoView({block:'start'});
    }
  }
  function toggle(show){
    field('Filters').hidden=!show;
    field('Toggle').setAttribute('aria-expanded',String(show));
    field('Criteria').hidden=show||!field('Criteria').textContent;
  }
  function edited(){
    dirty=true;revision++;loading=false;
    field('Criteria').textContent='';
    field('Criteria').hidden=true;
    notice('已修改条件，请点击查询。');
  }
  async function read({quiet=false,scroll=false,retry=false}={}){
    if(!live())return;
    if(!ready())return offline();
    const ticket=++revision,query=scope,stampAtRequest=signature();
    loading=true;resume=false;retryRead=false;
    if(!quiet)notice('正在核对应用工单…');
    try{
      const data=await request('apps/orders',query);
      if(ticket!==revision||!ready()||quiet&&pressingNavigation())return;
      if(!aoValid(data,query,owner))return notice('工单内容不完整或不符合筛选条件，请重新查询。',true);
      snapshot=data;
      lastSignature=stampAtRequest;
      stamp.textContent='截至 '+clock(data.now);
      paint(scroll);
    }catch(err){
      if(ticket!==revision||!ready())return;
      if(err.status===400){
        form.reset();edited();
        return notice('已清除无效筛选条件，请核对完整编号并移除凭据。');
      }
      const transient=['TypeError','AbortError','TimeoutError'].includes(err.name)||err.status>=500;
      retryRead=transient&&!retry;
      const message=err.status===409?'应用记录不完整，请核对原申请和审批记录。':
        err.status===404?'控制端暂不支持应用工单，请先升级控制端。':
        retryRead?'读取工单失败，下次同步时将自动重试一次。':'未能核对工单，请重新查询。';
      notice(message,true);
    }finally{
      if(ticket===revision)loading=false;
    }
  }
  function apply(filter=scope.filter){
    const next=criteria(filter);
    for(const name of ['Request','AppId','Cap','Actor','Decision']){
      const input=field(name),value=input?.value.trim();
      if(!value||!invalidHistoryInput(input.value)&&(name==='Decision'?validRef(value):aoQueryId(value)))continue;
      input.value='';edited();
      if(name!=='Request')toggle(true);
      input.focus();
      return notice(name==='Decision'?'请输入完整审批号（UUID）。':'请核对完整 ID 或请求号，请勿输入凭据或控制字符。');
    }
    const labels=[!appId&&next.appId&&'应用 '+next.appId,next.capability&&'能力 '+next.capability,
      next.actor&&'审批人 '+next.actor,aoActions[next.action],next.decisionId&&'审批号 '+next.decisionId].filter(Boolean);
    field('Criteria').textContent=labels.join(' · ');
    field('Criteria').hidden=!field('Filters').hidden||!labels.length;
    scope=next;dirty=false;expanded.clear();
    void read();
  }
  form.onsubmit=e=>{e.preventDefault();apply();};
  form.oninput=e=>{if(e.target.type==='search')edited();};
  form.onchange=e=>{if(e.target.matches('select,input[type=checkbox]'))apply();};
  root.addEventListener('click',event=>{
    const b=event.target.closest('button');
    if(!b||!live())return;
    if(b.id==='aoToggle')return toggle(field('Filters').hidden);
    if(b.id==='aoReset'){form.reset();toggle(false);return apply('');}
    if(b.dataset.aoFilter)return apply(b.dataset.aoFilter==='all'?'':b.dataset.aoFilter);
    if(b.id==='aoRefresh'||b.id==='aoRetry')return dirty?apply():void read();
    if(!ready()||!snapshot)return;
    const next={aoFirst:1,aoNext:scope.page+1,aoPrev:scope.page-1}[b.id];
    if(next){
      scope={...scope,page:next};expanded.clear();
      return void read({scroll:true});
    }
    const card=b.closest('.aoRow'),j=snapshot.items.find(j=>j.id===card?.dataset.id);
    if(!j)return;
    if(b.matches('.aoIds')){
      if(expanded.has(j.id))expanded.delete(j.id);else expanded.add(j.id);
      return paint();
    }
    if(b.matches('.aoDetail,.aoDecision'))return openAppOrder(j,b.matches('.aoDetail')?'detail':'decision');
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden)offline();},listener);
  window.addEventListener('pagehide',offline,listener);
  void read();
}
