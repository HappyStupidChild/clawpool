'use strict';

let loadSession=null;
// Browser Back restores this tab's query and page, never the prior results.
// Only a transient lookup key is written to history, not the user's search.
const loadHistory=new Map();
function clearLoadHistory(){loadHistory.clear();}
function resetLoad(){
  loadSession?.dispose();
  loadSession=null;
}
const ldViews={nodes:'Mac 设备',agents:'智能体'};
const ldPeriods={'24h':'24 小时','7d':'7 天','30d':'30 天'};
const ldSorts={busy:'忙碌时间最多',least:'忙碌时间最少',peak:'并发峰值最高',attempts:'执行次数最多'};
const ldFilters={all:'全部',used:'有执行',unused:'无执行',history:'已离开名册'};
const ldMetrics={peak:'并发峰值',workMs:'累计耗时',attempts:'新领取'};
const ldNumber=n=>n.toLocaleString('zh-CN');
function ldTime(ms){
  if(ms===0)return '0 秒';
  if(ms<1000)return ms+' 毫秒';
  const seconds=Math.floor(ms/1000);
  if(seconds<60)return seconds+' 秒';
  const mins=Math.floor(seconds/60),hours=Math.floor(mins/60);
  if(!hours)return mins+' 分'+(seconds%60?' '+seconds%60+' 秒':'');
  return ldNumber(hours)+' 小时'+(mins%60?' '+mins%60+' 分':'');
}
function ldStamp(at){
  const d=new Date(at),two=n=>String(n).padStart(2,'0');
  return two(d.getMonth()+1)+'/'+two(d.getDate())+' '+two(d.getHours())+':'+two(d.getMinutes());
}
function ldTabs(key,labels,value){
  return Object.entries(labels).map(([id,title])=>`<button type="button" data-ld-${key}="${id}"
    aria-pressed="${id===value}">${title}</button>`).join('');
}
function ldTemplate(){
  return `<div class="ldTop ldLine">
    <a href="#nodes" id="ldBack">${icon('next')}节点管理</a>
    <div class="ldLine"><small id="ldStamp"></small>
      <button type="button" id="ldRefresh">${icon('refresh')}刷新</button></div>
  </div>
  <form class="panel" id="ldForm" autocomplete="off">
    <div class="ldLine">
      <div class="ldTabs" role="group" aria-label="分析对象">${ldTabs('view',ldViews,'nodes')}</div>
      <div class="ldTabs" role="group" aria-label="最近时间">${ldTabs('period',ldPeriods,'24h')}</div>
    </div>
    <div class="ldFields">
      <label><span id="ldQueryLabel">搜索 Mac</span><input id="ldQ" type="search" aria-label="搜索设备或智能体" placeholder="名称或 ID" spellcheck="false" autocapitalize="none" enterkeyhint="search"></label>
      <label>限定 Mac<input id="ldNode" list="ldNodes" placeholder="设备 ID" spellcheck="false" autocapitalize="none"></label>
      <datalist id="ldNodes">${selectItems(pool.nodes.slice(0,256).map(n=>n.id))}</datalist>
      <label>排行方式<select id="ldSort">${options(ldSorts)}</select></label>
      <button type="submit" id="ldSubmit" class="primary">${icon('searchIcon')}查询</button>
      <button type="button" id="ldClear" class="simple">重置</button>
    </div>
    <div id="ldFilters" class="ldLine" role="group" aria-label="按名册和执行情况筛选"></div>
  </form>
  <div id="ldResults"></div>`;
}

function ldSummary(data){
  const s=data.summary;
  const stat=(name,value)=>`<div><span>${name}</span><strong>${value}</strong></div>`;
  return `<section id="ldSummary" aria-label="当前筛选汇总">
    <div class="ldLead">${icon('events')}<span>忙碌时间</span><strong>${ldTime(s.busyMs)}</strong></div>
    <div class="ldStats">
      ${stat('涉及 Mac',ldNumber(s.nodes)+' 台')}
      ${stat('执行次数',ldNumber(s.attempts))}
      ${stat('并发峰值',ldNumber(s.peak))}
      ${stat('执行中',ldNumber(s.active))}
      ${stat('结果不确定',ldNumber(s.uncertain))}
      ${stat('累计耗时',ldTime(s.workMs))}
    </div>
  </section>`;
}
function ldBinLabel(bin){
  return ldStamp(bin.from)+' – '+ldStamp(bin.until);
}
function ldPlot(series,metric,selected){
  const max=Math.max(...series.map(b=>b[metric]));
  const bars=series.map((b,i)=>{
    const n=b[metric],height=n>0?Math.max(1,100*n/max):0;
    const value=metric==='workMs'?ldTime(n):ldNumber(n)+(metric==='peak'?' 个':' 次');
    const title=ldBinLabel(b)+'，'+ldMetrics[metric]+' '+value;
    return `<button type="button" data-ld-bin="${i}" aria-pressed="${i===selected}" tabindex="${i===selected?0:-1}"
      aria-label="${esc(title)}" title="${esc(title)}">
      <svg aria-hidden="true" viewBox="0 0 12 100" preserveAspectRatio="none">
        <rect x="0" width="12" y="${100-height}" height="${height}" rx="1" fill="currentColor"/>
      </svg>
    </button>`;
  }).join('');
  const high=metric==='workMs'?ldTime(max):ldNumber(max)+(metric==='peak'?' 个':' 次');
  return `<div class="ldLine ldScale"><small>${ldMetrics[metric]} · 最高 ${high}</small><small>本地时间</small></div>
    <div class="ldBars" role="group" aria-label="选择时段，方向键可切换">${bars}</div>
    <div class="ldLine ldAxis"><small>${ldStamp(series[0].from)}</small><small>${ldStamp(series.at(-1).until)}</small></div>`;
}
function ldChart(period,metric){
  const interval={'24h':'1 小时','7d':'6 小时','30d':'24 小时'}[period];
  return `<section class="panel ldChart">
    <div class="ldLine"><h2>负载趋势 <small>每段 ${interval}</small></h2>
      <div class="ldTabs" role="group" aria-label="趋势指标">${ldTabs('metric',ldMetrics,metric)}</div>
    </div>
    <div id="ldSeries"></div>
    <div class="ldInspect">
      <button type="button" id="ldEarlier" aria-label="上一时段">${icon('next')}</button>
      <div id="ldPoint" aria-live="polite"></div>
      <button type="button" id="ldLater" aria-label="下一时段">${icon('next')}</button>
    </div>
  </section>`;
}
function ldRow(item,rank,windowMs){
  const {node,agent,name,registered,online,attempts,busyMs}=item;
  const kind=agent?'智能体':'Mac';
  const title=agent?agentWithId(item.agentName,agent):name||node;
  const sub=agent?[node,name!==node&&name].filter(Boolean).join(' · '):title===node?'':node;
  const ratio=busyMs/windowMs*100;
  const percent=ratio===0?'0':ratio<0.1?'<0.1':ratio>99.9&&ratio<100?'>99.9':String(+ratio.toFixed(1));
  const waiting=registered&&!agent&&!online&&!findNode(node)?.lastSeen;
  const state=!registered?'历史':waiting?'未报到':online?'在线':'离线';
  const link=agent?agentRoute({id:node},agent):(waiting?'#connections/':'#nodes/')+encodeURIComponent(node);
  const main=`<strong>${esc(title)}</strong>`;
  const cell=(title,text)=>`<div class="ldCell"><small>${title}</small>${text}</div>`;
  return `<article class="ldRow" data-node="${esc(node)}" data-agent="${esc(agent)}">
    <div class="ldName"><span class="ldRank">${rank}</span><div>
      ${registered?`<a href="${esc(link)}" aria-label="查看${kind} ${esc(title)} 详情">${main}</a>`:main}
      <small>${esc(sub)} <span class="ldState" data-online="${registered&&online}">${state}</span></small>
    </div></div>
    <div class="ldBusy">
      <div class="ldLine"><strong>${ldTime(busyMs)}</strong><span>${esc(percent)}%</span></div>
      <progress max="${windowMs}" value="${busyMs}" aria-label="忙碌时间占整个窗口的比例"></progress>
    </div>
    ${cell('执行次数',ldNumber(attempts))}
    ${cell('并发峰值',ldNumber(item.peak))}
    ${cell('累计耗时',ldTime(item.workMs))}
    <div class="ldMeta">
      <span>执行中 ${ldNumber(item.active)} · 不确定 ${ldNumber(item.uncertain)}</span>
      <small>${item.lastAt===null?'窗口内无执行':'最近领取 '+ldStamp(item.lastAt)}</small>
    </div>
    <div class="ldLinks">
      ${waiting?`<a class="ldConnect" href="${esc(link)}">接入诊断</a>`:agent?'':`<a class="ldMembers" href="#load/${esc(node)}">查看成员</a>`}
      <a class="ldExecutions" href="${esc(executionHash({node,agent}))}">执行记录${icon('next')}</a>
    </div>
  </article>`;
}
function ldResults(data,metric){
  const {items,total,view,page,pageSize,period}=data;
  const pages=Math.ceil(total/pageSize);
  const start=(page-1)*pageSize;
  const unit=view==='nodes'?'台':'个';
  return `<div class="ldOverview">${ldSummary(data)}${ldChart(period,metric)}</div>
    <div class="ldHint">
      <p>从领取计至结束，未结束计至当前，只统计窗口内的时长。忙碌时间合并重叠时段，汇总时跨 Mac 也合并。累计耗时按每次执行相加。</p>
      <p>蓝条表示忙碌时间占整个时间窗的比例，不代表 CPU 使用率或在线率。无执行记录的设备也可能离线或无法接单。</p>
    </div>
    <div class="ldLine ldCaption" id="ldCaption"><h2>${ldViews[view]}排行 <small>共 ${ldNumber(total)} ${unit}</small></h2>
      <small>跨窗口任务也计入执行次数。执行记录链接不限时间。</small></div>
    ${items.length?`<section id="ldRows" class="panel">
        <div class="ldHead"><span>${ldViews[view]}</span><span>忙碌时间 / 占比</span><span>执行次数</span><span>并发峰值</span><span>累计耗时</span><span>执行状态</span><span>查看</span></div>
        ${items.map((r,i)=>ldRow(r,start+i+1,data.now-data.from)).join('')}
      </section>`:`<div id="ldRows">${empty('没有匹配项，请调整筛选条件或核对设备 ID。')}</div>`}
    ${pages>1?`<div class="ldLine ldPager">
      <button type="button" id="ldPrev" ${page===1?'disabled':''}>上一页</button>
      <span>第 ${page} / ${pages} 页</span>
      <button type="button" id="ldNext" ${page===pages?'disabled':''}>下一页</button>
    </div>`:''}`;
}

function ldValid(data,scope){
  const count=n=>Number.isSafeInteger(n)&&n>=0;
  const stats=r=>r && [r.attempts,r.active,r.peak,r.busyMs,r.workMs,r.uncertain].every(count)&&
    r.busyMs<=r.workMs&&r.busyMs<=data.now-data.from&&r.peak<=r.attempts&&r.active+r.uncertain<=r.attempts;
  const {counts,summary,items,series,period,view,page,total}=data;
  const [size,stepHours]={'24h':[24,1],'7d':[28,6],'30d':[30,24]}[scope.period];
  return view===scope.view&&period===scope.period&&page===scope.page&&data.pageSize===20&&
    count(data.from)&&count(data.now)&&data.now-data.from===size*stepHours*3600000&&
    Object.keys(ldFilters).every(k=>count(counts[k]))&&counts.all===counts.used+counts.unused+counts.history&&
    total===counts[scope.filter]&&stats(summary)&&count(summary.nodes)&&
    Array.isArray(series)&&series.length===size&&series.every((b,i)=>
      [b.from,b.until,b.attempts,b.peak,b.workMs].every(count)&&b.until-b.from===stepHours*3600000&&
      b.from===(i===0?data.from:series[i-1].until)&&b.until<=data.now)&&series.at(-1).until===data.now&&
    series.reduce((n,b)=>n+b.workMs,0)===summary.workMs&&Math.max(...series.map(b=>b.peak))===summary.peak&&
    series.reduce((n,b)=>n+b.attempts,0)<=summary.attempts&&
    Array.isArray(items)&&items.length===Math.max(0,Math.min(20,total-(page-1)*20))&&
    items.every(r=>stats(r)&&typeof r.node==='string'&&executionId(r.node)&&(!scope.node||r.node===scope.node)&&
      (view==='nodes'?r.agent===null:typeof r.agent==='string'&&executionId(r.agent))&&
      typeof r.name==='string'&&typeof r.registered==='boolean'&&typeof r.online==='boolean'&&
      (r.attempts===0?r.lastAt===null:count(r.lastAt)&&r.lastAt<=data.now)&&
      (r.agentName===undefined||r.registered&&view==='agents'&&typeof r.agentName==='string')&&
      (!scope.q||[r.node,r.name,r.agent,r.agentName].some(s=>s?.toLowerCase().includes(scope.q.toLowerCase())))&&
      (scope.filter==='all'||scope.filter===(!r.registered?'history':r.attempts?'used':'unused')))&&
    new Set(items.map(r=>r.node+'/'+r.agent)).size===items.length;
}

function renderLoad(){
  if(!canOperate())return resetLoad();
  if(loadSession)return loadSession.sync();
  const host=$('#content'),root=document.createElement('section');
  views.delete(host);
  root.id='ldPage';
  root.innerHTML=ldTemplate();
  host.replaceChildren(root);
  const owner=pool.user.id,access=role(),token=activeToken;
  const el=id=>root.querySelector('#ld'+id);
  const query=el('Form'),results=el('Results'),stamp=el('Stamp');
  const [routeName,node='',...extra]=location.hash.slice(1).split('/');
  const validRoute=routeName==='load'&&!extra.length&&(!node||executionId(node));
  const initial=()=>({node:'',q:'',view:'nodes',period:'24h',filter:'all',sort:'busy',page:1});
  let entryKey=history.state?.loadKey;
  const previous=loadHistory.get(entryKey);
  const restore=previous?.owner===owner&&previous.access===access&&previous.hash===location.hash;
  let scope=restore?{...previous.scope}:{...initial(),node:validRoute?node:'',view:node?'agents':'nodes'};
  let metric=restore?previous.metric:'peak',snapshot=null,point=0,revision=0,dirty=false,resume=false;
  const events=new AbortController();
  const session=loadSession={dispose,sync,refresh:reload,offline};
  const live=()=>loadSession===session&&root.isConnected&&page==='load'&&pool?.user.id===owner&&
    role()===access&&activeToken===token&&sessionStorage.getItem(tokenKey)===token;
  function remember(){
    let key=history.state?.loadKey;
    const hash=scope.node&&scope.view==='agents'?'#load/'+scope.node:'#load';
    if(!loadHistory.has(key))key=String(performance.now())+'-'+Date.now();
    if(history.state?.loadKey!==key||hash!==location.hash)history.replaceState({loadKey:key},'',hash);
    entryKey=key;
    loadHistory.delete(key);
    loadHistory.set(key,{owner,access,hash,scope:{...scope},metric});
    if(loadHistory.size>8)loadHistory.delete(loadHistory.keys().next().value);
  }
  function dispose(){
    revision++;
    events.abort();
    snapshot=null;
    root.remove();
  }
  function sync(){
    if(!snapshot)return;
    const stale=pool.now-snapshot.now>=60000;
    stamp.textContent='截至 '+clock(snapshot.now)+(stale?' · 建议刷新':'');
    stamp.classList.toggle('ldOld',stale);
  }
  function reload(explicit){
    if(!live()||document.hidden||dirty||(!explicit&&!resume))return;
    return read(scope.page);
  }
  function showFilters(){
    for(const key of ['period','view']){
      for(const b of query.querySelectorAll('[data-ld-'+key+']'))
        b.setAttribute('aria-pressed',String(scope[key]===b.getAttribute('data-ld-'+key)));
    }
    const filters=el('Filters');
    if(!filters.childElementCount)filters.innerHTML=Object.entries(ldFilters).map(([value,label])=>
      `<button type="button" data-ld-filter="${value}">${label}<b></b></button>`).join('');
    for(const button of filters.children){
      const value=button.dataset.ldFilter;
      button.setAttribute('aria-pressed',String(value===scope.filter));
      button.querySelector('b').textContent=snapshot?ldNumber(snapshot.counts[value]):'';
    }
    el('QueryLabel').textContent=scope.view==='nodes'?'搜索 Mac':'搜索 Mac 或智能体';
  }
  function fill(){
    el('Q').value=scope.q;
    el('Node').value=scope.node;
    el('Sort').value=scope.sort;
  }
  function notice(message,retry=false){
    snapshot=null;
    stamp.textContent='';
    showFilters();
    results.innerHTML=retry?`<div class="panel ldLine" role="alert" id="ldError">
      <span>${esc(message)}</span><button type="button" id="ldRetry">重新查询</button></div>`:empty(esc(message));
  }
  function hide(){
    if(!live())return;
    revision++;
    resume=true;
    notice(dirty?'筛选条件已修改，请点击查询。':'返回后重新读取负载分析。');
  }
  function offline(){
    if(!live())return;
    revision++;
    resume=true;
    notice('连接中断，恢复网络后请重新查询。',true);
  }
  function inspect(index,focus=false){
    const series=snapshot.series;
    point=Math.min(series.length-1,Math.max(0,index));
    const b=series[point];
    for(const btn of el('Series').querySelectorAll('[data-ld-bin]')){
      const selected=Number(btn.dataset.ldBin)===point;
      btn.setAttribute('aria-pressed',String(selected));
      btn.tabIndex=selected?0:-1;
      if(focus&&selected)btn.focus({preventScroll:true});
    }
    el('Point').innerHTML=`<span>${ldBinLabel(b)}</span>
      <span>峰值 <b>${ldNumber(b.peak)}</b> 个</span>
      <span>耗时 <b>${ldTime(b.workMs)}</b></span>
      <span>新领取 <b>${ldNumber(b.attempts)}</b> 次</span>`;
    el('Earlier').disabled=point===0;
    el('Later').disabled=point===series.length-1;
  }
  function plot(){
    const series=snapshot.series;
    for(const b of results.querySelectorAll('[data-ld-metric]'))b.setAttribute('aria-pressed',String(b.dataset.ldMetric===metric));
    point=series.reduce((best,b,i)=>b[metric]>=series[best][metric]?i:best,0);
    el('Series').innerHTML=ldPlot(series,metric,point);
    inspect(point);
  }
  async function read(number,scroll=false){
    if(!live()||document.hidden)return;
    const ticket=++revision;
    const fresh=()=>live()&&ticket===revision&&!document.hidden;
    const raw=el('Q').value,mac=el('Node').value.trim();
    if(!executionSafe(raw)||!raw.isWellFormed()||mac&&!executionId(mac)){
      dirty=true;
      if(!executionSafe(raw)||!raw.isWellFormed())el('Q').value='';
      if(mac&&!executionId(mac))el('Node').value='';
      return notice('关键词最多 120 字，设备 ID 须完整。不要输入令牌或控制字符。',true);
    }
    if(!$('#warning').hidden)return offline();
    scope={...scope,node:mac,q:raw.trim(),sort:el('Sort').value,page:number};
    dirty=resume=false;
    remember();
    notice('正在读取负载分析…');
    try{
      const data=await request('executions/load',scope);
      if(!fresh())return;
      if(!ldValid(data,scope))throw Error();
      const last=Math.max(1,Math.ceil(data.total/20));
      if(number>last)return read(last,scroll);
      snapshot=data;
      showFilters();
      results.innerHTML=ldResults(data,metric);
      plot();
      sync();
      if(scroll)el('Caption').scrollIntoView({block:'start'});
    }catch(e){
      if(fresh())notice(e.status===403?'当前账号无法查看负载。':'未能读取有效的负载数据，请检查网络后重新查询。',true);
    }
  }
  for(const input of [el('Node'),el('Q')])input.oninput=()=>{
    revision++;
    dirty=true;
    notice('筛选条件已修改，请点击查询。');
  };
  query.onsubmit=e=>{e.preventDefault();void read(1);};
  el('Sort').onchange=()=>read(1);
  query.onclick=e=>{
    const b=e.target.closest('button');
    if(!b)return;
    for(const key of ['view','period','filter']){
      const value=b.getAttribute('data-ld-'+key);
      if(value){
        scope[key]=value;
        return void read(1);
      }
    }
  };
  el('Clear').onclick=()=>{
    scope=initial();
    metric='peak';
    fill();
    void read(1);
  };
  el('Refresh').onclick=()=>read(dirty?1:scope.page);
  results.onclick=e=>{
    const member=e.target.closest('.ldMembers');
    if(member&&snapshot&&live()&&!document.hidden&&e.button===0&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&!e.shiftKey){
      e.preventDefault();
      // Carry the window into the breakdown. Back restores the original ranking.
      scope={...initial(),node:member.closest('.ldRow').dataset.node,view:'agents',period:scope.period,sort:scope.sort};
      history.pushState(null,'',member.hash);
      remember();
      return route();
    }
    const b=e.target.closest('button');
    if(!b||!live()||document.hidden)return;
    if(b.id==='ldRetry')return void read(dirty?1:scope.page);
    if(!snapshot)return;
    if(b.dataset.ldBin!==undefined)return inspect(Number(b.dataset.ldBin));
    if(b.dataset.ldMetric){
      metric=b.dataset.ldMetric;
      remember();
      return plot();
    }
    switch(b.id){
      case 'ldEarlier':return inspect(point-1);
      case 'ldLater':return inspect(point+1);
      case 'ldPrev':return void read(scope.page-1,true);
      case 'ldNext':return void read(scope.page+1,true);
    }
  };
  results.onkeydown=e=>{
    if(!snapshot||!e.target.matches('[data-ld-bin]'))return;
    const next={ArrowLeft:point-1,ArrowRight:point+1,Home:0,End:snapshot.series.length-1};
    if(!Object.hasOwn(next,e.key))return;
    e.preventDefault();
    inspect(next[e.key],true);
  };
  document.addEventListener('visibilitychange',()=>{if(document.hidden)hide();},{signal:events.signal});
  window.addEventListener('pagehide',hide,{signal:events.signal});
  // Clearing a node breakdown can leave adjacent entries at #load. Browsers
  // fire popstate without hashchange when Back moves between those entries.
  window.addEventListener('popstate',event=>{
    if(live()&&loadHistory.get(entryKey)?.hash===location.hash&&event.state?.loadKey!==entryKey)route();
  },{signal:events.signal});
  fill();
  if(!validRoute){
    history.replaceState(null,'','#load');
    dirty=true;
    return notice('设备筛选链接无效，请重置后重新查询。',true);
  }
  if(document.hidden)hide();
  else void read(scope.page);
}
