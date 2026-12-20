'use strict';

// Always query claims, never infer a past assignment from today's roster or
// the destination of the most recent attempt on the same job.
let executionsSession=null;
function resetExecutions(){
  executionsSession?.dispose();
  executionsSession=null;
}
const executionFilters={
  running:'执行中',succeeded:'本次成功',failed:'本次失败',uncertain:'结果不确定',
  requeued:'自动重排',later:'已有后续尝试',late:'收到补传',review:'整单待核查'
};
const executionPeriods={'24h':'近 24 小时','7d':'近 7 天','30d':'近 30 天'};
const executionTargets={agent:'指定智能体',role:'按岗位分配'};
const executionKeys=['node','agent','period','filter','target'];
const executionSafe=value=>!invalidHistoryInput(value)&&!/cp_[a-z0-9_-]{43}/i.test(value);
const executionId=value=>portalId.test(value)&&executionSafe(value);
function validExecutionScope(scope){
  return (!scope.node||executionId(scope.node))&&(!scope.agent||executionId(scope.agent))&&
    (!scope.period||Object.hasOwn(executionPeriods,scope.period))&&
    (!scope.filter||Object.hasOwn(executionFilters,scope.filter))&&
    (!scope.target||Object.hasOwn(executionTargets,scope.target));
}

// Only allow known internal origins, never an arbitrary redirect or query.
function executionOrigin(value){
  if(value==='jobs'||value==='agents')return value;
  const [section,node,tab,agent,...extra]=value.split('/');
  if(section!=='nodes'||!executionId(node)||extra.length)return 'jobs';
  if(tab!==undefined&&!Object.hasOwn(deviceTabs,tab))return 'jobs';
  if(agent!==undefined&&(tab!=='agents'||!executionId(agent)))return 'jobs';
  return value;
}
function executionHash(scope,origin='jobs'){
  const query=new URLSearchParams();
  for(const key of executionKeys)if(scope[key])query.set(key,scope[key]);
  if(origin!=='jobs')query.set('from',origin);
  return '#executions'+(query.size?'/?'+query:'');
}
function executionLink(place,node='',agent=''){
  if(!canOperate()||!validExecutionScope({node,agent}))return '';
  const member=place==='Agent',directory=place==='Directory';
  const origin=directory?'agents':member?agentRoute({id:node},agent).slice(1):
    place==='Node'?executionOrigin(location.hash.slice(1)):'jobs';
  const href=esc(executionHash({node,agent},origin));
  if(directory)return `<a data-ad="executions" href="${href}">执行记录</a>`;
  return `<a href="${href}" id="ex${place}" class="exLink">${icon('flow')}执行记录${icon('next')}</a>`;
}
function readExecutionLink(){
  const path=location.hash.slice(1);
  const url=new URLSearchParams(path.split('?').slice(1).join('?'));
  const scope=Object.fromEntries(executionKeys.map(key=>[key,url.get(key)||'']));
  const valid=['executions','executions/'].includes(path.split('?')[0])&&validExecutionScope(scope)&&
    [...url.keys()].every(key=>(executionKeys.includes(key)||key==='from')&&url.getAll(key).length===1);
  return {scope,valid,origin:executionOrigin(url.get('from')||'jobs')};
}

const exButton=(id,text,style='')=>`<button id="ex${id}" type="button" class="${style}">${text}</button>`;
function executionLayout(origin){
  const back=origin==='agents'?'智能体目录':origin==='jobs'?'任务队列':origin.includes('/agents/')?'智能体详情':'设备详情';
  const agents=new Set();
  for(const node of pool.nodes){
    for(const agent of node.machine?.agents||[])if(agents.size<256)agents.add(agent.id);
    if(agents.size>=256)break;
  }
  return `<div class="exBar exIntro">
    <a id="exBack" href="#${esc(origin)}">${icon('next')}返回${back}</a>
    <div><small id="exStamp"></small>
      ${exButton('Share',icon('copy')+'复制筛选链接')}${exButton('Refresh',icon('refresh')+'刷新')}
    </div>
  </div>
  <div id="exShareNote" role="status" hidden></div>
  <form id="exForm" class="panel" autocomplete="off">
    <div class="exFind">
      <label>${icon('searchIcon')}<input id="exQ" type="search" maxlength="120" spellcheck="false" enterkeyhint="search" aria-label="搜索任务 ID、设备、智能体或原始目标" placeholder="任务 ID 或关键词"></label>
      <button type="button" id="exToggle" aria-controls="exFields" aria-expanded="false">${icon('controls')}筛选</button>
      <button type="submit" id="exSearch" class="primary">查询</button>
      ${exButton('Reset','重置','simple')}
    </div>
    <div id="exFields">
      <label>实际设备<input id="exNodeFilter" list="exNodes" maxlength="64" placeholder="精确设备 ID" spellcheck="false"></label>
      <datalist id="exNodes">${selectItems(pool.nodes.slice(0,256).map(n=>n.id))}</datalist>
      <label>实际智能体<input id="exAgentFilter" list="exAgents" maxlength="64" placeholder="精确智能体 ID" spellcheck="false"></label>
      <datalist id="exAgents">${selectItems([...agents].sort())}</datalist>
      <label>原派单目标<select id="exTarget">${option('','全部类型')}${options(executionTargets)}</select></label>
      <label>领取时间<select id="exPeriod">${option('','全部时间')}${options(executionPeriods)}</select></label>
      <label>执行情况<select id="exFilter">${option('','全部记录')}${options(executionFilters)}</select></label>
    </div>
    <small id="exApplied"></small>
  </form>
  <div id="exResults" aria-live="polite"></div>`;
}

function executionSummary(counts,filter){
  const metric=(state,label)=>`<button type="button" data-state="${state}" aria-pressed="${state===(filter||'all')}">
    <span>${label}</span><strong>${counts[state]}</strong></button>`;
  return `<section class="panel" id="exSummary" aria-label="按执行情况筛选">
    <div class="exMetrics">
      ${metric('all','全部尝试')}
      <div data-state="jobs"><span>涉及任务</span><strong>${counts.jobs}</strong></div>
      ${['running','succeeded','failed','uncertain'].map(k=>metric(k,executionFilters[k])).join('')}
    </div>
    <div class="exFlags">
      ${['requeued','later','late','review'].map(k=>metric(k,executionFilters[k])).join('')}
      <small>计数不随执行情况筛选变化，同一尝试可有多个标记。</small>
    </div>
  </section>`;
}

const executionOutcomes={running:'执行中',succeeded:'成功',failed:'失败',uncertain:'不确定'};
const executionTokens=n=>Number.isSafeInteger(n)?n.toLocaleString('zh-CN')+' Token':'Token 未上报';
function executionRow(run,now){
  const {id,attempt,outcome,requeued,later,late,status}=run;
  const label=outcome==='running'?'已运行':outcome==='uncertain'?'至判定':'用时';
  const time=at=>Number.isFinite(at)?date(at):'时间未记录';
  return `<article class="exRow" data-id="${esc(id)}" data-attempt="${attempt}" data-outcome="${esc(outcome)}" data-status="${esc(status)}">
    <div class="exWorker">
      <div>${icon('agentsIcon')}<strong>${esc(run.agent)}</strong></div>
      <span>${icon('server')}${esc(run.node)}</span>
    </div>
    <div class="exTarget">
      <div><span>${run.byRole?'岗位':'智能体'}</span><strong>${esc(run.target)}</strong></div>
      <small>${esc(id)}</small>
    </div>
    <div class="exTiming">
      <span>${time(run.startedAt)}</span><small>${label} ${attemptDuration(run,now)}</small>
    </div>
    <div class="exOutcome">
      <div><b>第 ${attempt} 次</b><span class="exBadge ${esc(outcome)}">${executionOutcomes[outcome]}</span></div>
      <small>${late?'补传 · ':''}${executionTokens(late?late.tokens:run.tokens)}</small>
    </div>
    <div class="exJob">
      <span>整单 ${pill(status)}</span>
      <small>共尝试 ${run.attempts} 次</small>
    </div>
    <div class="exActions">
      ${button('attempts',id,'执行轨迹','simple')}${button('job',id,'任务详情','simple')}
    </div>
    ${run.desktop||requeued||later||late||run.resolvedAt!=null?`<div class="exMarks">
      ${run.desktop?'<span class="exDesktop">独占桌面</span>':''}
      ${requeued?'<span class="exRequeued">已自动重排</span>':''}
      ${later?'<span class="exLater">已有后续尝试</span>':''}
      ${late?`<span class="exLate">补传${executionOutcomes[late.outcome]} · ${time(late.receivedAt)}，原判定保留</span>`:''}
      ${run.resolvedAt==null?'':`<span class="exResolved">人工结案 · ${time(run.resolvedAt)}</span>`}
    </div>`:''}
  </article>`;
}

function executionList(data,filter){
  const {items,total,counts,page,pageSize,now}=data;
  const pages=Math.max(1,Math.ceil(total/pageSize));
  return `${executionSummary(counts,filter)}
    <div class="exBar exCaption"><h2>领取明细 <small>${total} 条 · 最新领取在前</small></h2>
      <small>仅含已记录的领取。重试会单独列出，任务详情显示整单当前状态。</small>
    </div>
    ${items.length?`<div class="panel exRows">
      <div class="exHead"><span>实际智能体 / 设备</span><span>原派单目标 / 任务 ID</span><span>领取时间 / 时长</span>
        <span>本次结果 / 用量</span><span>任务现状</span><span>核对</span>
      </div>
      ${items.map(run=>executionRow(run,now)).join('')}
    </div>`:empty('未找到匹配的执行记录。请核对设备和智能体 ID 的大小写。未领取或未采集的尝试不会显示。')}
    ${pages>1?`<div class="exBar exPages"><small>第 ${page} / ${pages} 页 · 每页 ${pageSize} 条</small>
      <div><button type="button" id="exFirst" ${page===1?'disabled':''}>首页</button>
      <button type="button" id="exPrev" ${page===1?'disabled':''}>上一页</button>
      <button type="button" id="exNext" ${page>=pages?'disabled':''}>下一页</button></div>
    </div>`:''}`;
}


function renderExecutions(){
  if(!canOperate())return resetExecutions();
  if(executionsSession)return executionsSession.sync();
  const {scope,origin,valid}=readExecutionLink();
  const root=document.createElement('section'),host=$('#content');
  views.delete(host);
  root.id='exPage';
  root.innerHTML=executionLayout(origin);
  host.replaceChildren(root);
  const owner=pool.user.id,access=role();
  const field=name=>root.querySelector('#ex'+name);
  const query=field('Form'),stamp=field('Stamp'),results=field('Results'),share=field('Share'),note=field('ShareNote');
  let current=1,dirty=false,revision=0,received=null,resumePending=false;
  let demoBusy=false,demoUnknown=false,demoId='';
  const events=new AbortController();
  const session=executionsSession={dispose,sync,refresh:reloadSnapshot,offline};
  const live=()=>executionsSession===session&&page==='executions'&&root.isConnected&&
    pool?.user?.id===owner&&role()===access;
  function clearDialogs(){
    selected=null;
    $('#detail').close();
    views.delete($('#detailBody'));
    $('#detailBody').replaceChildren();
    resetAttempts();
  }
  function dispose(){
    revision++;
    events.abort();
    clearDialogs();
    root.remove();
    if(!pool&&location.hash.startsWith('#executions'))history.replaceState(null,'','#executions');
  }
  function hide(){
    revision++;
    clearDialogs();
    resumePending=true;
    if(demoBusy)demoUnknown=true;
    if(!dirty)notice('返回后重新读取执行记录。');
  }
  function offline(){
    if(!live())return;
    revision++;
    clearDialogs();
    if(demoBusy)demoUnknown=true;
    if(!dirty)notice('连接已中断，恢复网络后请重新查询。',true);
  }
  function reloadSnapshot(explicit){
    if(!live()||document.hidden||(!explicit&&!resumePending))return;
    resumePending=false;
    if(!dirty)return load(current);
  }
  function sync(){
    if(field('Demo')){
      demoId=pool.executionDemo?.id||demoId;
      if(demoId)demoUnknown=false;
      field('Demo').textContent=demoId?'查看重试演练':demoUnknown?'核对演练状态':'演练自动重试';
      field('Demo').disabled=demoBusy;
    }
    if(received===null)return;
    const stale=pool.now-received>=60000;
    stamp.textContent='截至 '+clock(received)+(stale?' · 建议刷新':'');
    stamp.classList.toggle('exOld',stale);
  }
  function notice(message,failed=false){
    received=null;
    note.hidden=true;
    note.replaceChildren();
    share.disabled=true;
    stamp.textContent='';
    results.innerHTML=failed?`<div class="panel exBar exError" id="exListError" role="alert">
      <span>${esc(message)}</span>${exButton('Retry','重新查询')}</div>`:empty(esc(message));
  }
  function read(){
    return {node:field('NodeFilter').value.trim(),agent:field('AgentFilter').value.trim(),
      period:field('Period').value,filter:field('Filter').value,target:field('Target').value,q:field('Q').value.trim()};
  }
  function fill({node='',agent='',period='',filter='',target='',q=''}){
    field('NodeFilter').value=node;
    field('AgentFilter').value=agent;
    field('Period').value=period;
    field('Filter').value=filter;
    field('Target').value=target;
    field('Q').value=q;
  }
  function showScope({node,agent,target,period,filter}){
    const applied=[node&&'实际设备 '+node,agent&&'实际智能体 '+agent,executionTargets[target],
      executionPeriods[period],executionFilters[filter]].filter(Boolean).join(' · ');
    field('Applied').textContent=applied||'输入完整 ID 可核对已移除的设备或智能体。';
  }
  function edit(){
    if(field('DemoNote')&&!demoUnknown)field('DemoNote').textContent='';
    revision++;
    dirty=true;
    field('Refresh').disabled=true;
    field('Applied').textContent='';
    notice('筛选条件已修改，请点击查询。');
  }
  async function load(pageNumber,scroll=false){
    if(!live()||document.hidden)return;
    const ticket=++revision,params=read();
    const fresh=()=>live()&&!document.hidden&&ticket===revision;
    if(!validExecutionScope(params)||!executionSafe(params.q))
      return notice('请检查完整设备和智能体 ID。不要输入令牌或控制字符。',true);
    dirty=resumePending=false;
    current=pageNumber;
    field('Refresh').disabled=false;
    const hash=executionHash(params,origin);
    if(location.hash!==hash)history.replaceState(null,'',hash);
    showScope(params);
    notice('正在读取执行记录…');
    try{
      const data=await request('executions/history',{page:pageNumber,...params});
      if(!fresh())return;
      const last=Math.max(1,Math.ceil(data.total/data.pageSize));
      if(pageNumber>last)return load(last,scroll);
      results.innerHTML=executionList(data,params.filter);
      received=data.now;
      share.disabled=false;
      sync();
      if(scroll)results.scrollIntoView({block:'start'});
    }catch{
      if(fresh())notice('无法读取执行记录。请检查网络和访问权限。',true);
    }
  }
  async function copyLink(){
    if(!live()||dirty||received===null||share.disabled)return;
    const ticket=revision,params=read();
    if(!validExecutionScope(params))return;
    const url=location.origin+location.pathname+executionHash(params);
    const active=()=>ticket===revision&&live()&&!document.hidden;
    try{
      await navigator.clipboard.writeText(url);
      if(!active())return;
      note.textContent='已复制内部筛选链接，不含搜索词或页码。请仅分享给有权限的同事。';
    }catch{
      if(!active())return;
      note.textContent='请手动复制内部链接，不含搜索词或页码。';
      const input=document.createElement('input');
      input.setAttribute('aria-label','内部筛选链接');
      input.readOnly=true;
      input.value=url;
      note.append(input);
      note.hidden=false;
      input.select();
    }
    note.hidden=false;
  }

  // This optional exercise only exists on the in-memory demonstration
  // controller. A lost POST is checked against state, never auto-replayed.
  async function practice(){
    if(!live()||demoBusy||!pool.executionDemo||!isAdmin())return;
    const hint=field('DemoNote');
    if(!demoId&&demoUnknown){
      demoBusy=true;
      sync();
      await refresh(false);
      if(!live())return;
      demoBusy=false;
      if($('#warning').hidden)demoUnknown=false;
      sync();
      if(!demoId){
        hint.textContent=demoUnknown?'连接未恢复，请稍后重新核对。':'暂未查到演练任务，请稍后刷新核对。';
        return;
      }
    }
    const ticket=revision;
    if(!demoId){
      if(!confirm('仅在模拟环境创建一份 brief 岗位任务。首次模拟失败后自动重排一次，通常由另一台空闲 Mac 接手。不调用模型。确定开始吗？'))return;
      demoBusy=true;
      sync();
      try{
        const result=await request('executions/demo',{confirm:true});
        if(!live())return;
        if(!executionId(result.id))throw Error();
        demoId=result.id;
      }catch{
        if(live()){
          demoUnknown=true;
          hint.textContent='未确认演练结果，请先核对状态。';
        }
        return;
      }finally{
        if(live()){
          demoBusy=false;
          sync();
        }
      }
    }
    if(!live()||ticket!==revision||document.hidden)return;
    hint.textContent='约 10 秒后刷新，比较同一任务两次领取的设备。部分设备暂停或繁忙时，可能由同一台接手。';
    fill({q:demoId});
    await load(1);
  }
  if(pool.executionDemo&&isAdmin()){
    const demo=document.createElement('div');
    demo.className='exDemo';
    demo.innerHTML=exButton('Demo','演练自动重试')+'<small id="exDemoNote" role="status"></small>';
    query.before(demo);
    field('Demo').onclick=practice;
    sync();
  }
  function expand(show){
    field('Toggle').setAttribute('aria-expanded',String(show));
    field('Fields').dataset.expanded=String(show);
  }
  query.oninput=edit;
  query.onchange=e=>{if(e.target.matches('select'))edit();};
  query.onsubmit=e=>{e.preventDefault();void load(1);};
  field('Toggle').onclick=()=>expand(field('Toggle').getAttribute('aria-expanded')!=='true');
  field('Reset').onclick=()=>{
    if(field('DemoNote')&&!demoUnknown)field('DemoNote').textContent='';
    fill({});expand(false);void load(1);
  };
  field('Refresh').onclick=()=>load(current);
  share.onclick=copyLink;
  results.addEventListener('click',e=>{
    const b=e.target.closest('button');
    if(!b||!live()||document.hidden)return;
    const state=b.dataset.state;
    if(state){
      const input=field('Filter');
      input.value=state==='all'||state===input.value?'':state;
      return void load(1);
    }
    if(b.dataset.action==='attempts'){
      e.stopPropagation();
      return openAttempts(b.dataset.id,Number(b.closest('.exRow').dataset.attempt));
    }
    switch(b.id){
      case 'exFirst':return void load(1,true);
      case 'exPrev':return void load(current-1,true);
      case 'exNext':return void load(current+1,true);
      case 'exRetry':return void load(current);
    }
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden)hide();},{signal:events.signal});
  window.addEventListener('pagehide',hide,{signal:events.signal});
  if(!valid){
    dirty=true;
    field('Refresh').disabled=true;
    history.replaceState(null,'','#executions');
    notice('筛选链接无效，请重置后重新选择条件。',true);
    field('Retry').remove();
    return;
  }
  fill(scope);
  if(document.hidden)hide();
  else void load(1);
}
