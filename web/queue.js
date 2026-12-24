'use strict';

// Queue diagnostics always start from a saved task. Rebuilding a manual
// dispatch preview here would lose the original grant and retry constraints.
let queueSession=null;
function resetQueueAnalysis(){
  queueSession?.dispose();
  queueSession=null;
}
function queueEntry(place){
  if(!canOperate())return '';
  const n=pool.counts?.queued||0, long=pool.attention?.queue?.total;
  return `<div class="qaEntry"><small>排队中 ${n} 项${long?' · 超过 5 分钟 '+long+' 项':''}</small>
    <div class="exQueueLinks">${place==='Jobs'?sentLink()+resultLink()+executionLink('Jobs'):''}
    <a href="#queue" id="qa${place}">${icon('clock')}排队诊断${icon('next')}</a></div></div>`;
}
function queueStatTitle(title){
  return title==='排队任务'&&canOperate()?
    `<a id="qaOverview" href="#queue" aria-label="排队任务，查看排队诊断">${esc(title)}${icon('next')}</a>`:`<span>${esc(title)}</span>`;
}

const queueStates={ready:'可领取',busy:'资源繁忙',unavailable:'暂不可用'};
const queueCauses={
  ready:'等待领取',desktop:'桌面占用',capacity:'并发已满',quota:'执行限额',skill:'技能不符',agent:'智能体不匹配',
  health:'运行异常',delivery:'文件交接或回传受阻',tag:'标签不符',paused:'暂停或维护',offline:'设备离线',
  scope:'无可选设备',authority:'授权变更',expired:'等待过期处理'
};
const queueSources={manual:'普通派单',employee:'员工派单',app:'外部应用',integration:'集成接口',workflow:'工作流',schedule:'定时计划',trial:'投产试单'};
const queueButton=(id,text,style='')=>`<button type="button" id="qa${id}" class="${style}">${text}</button>`;
const queueBadge=state=>`<span class="qaBadge" data-state="${esc(state)}">${esc(queueStates[state])}</span>`;
const queueLabel=j=>`<strong>${esc(j.agent)}</strong><span class="qaWay">${j.byRole?'岗位':'智能体'}</span>`;
const queueSource=j=>esc([queueSources[j.source],j.appId,j.capability].filter(Boolean).join(' · '));
const queueRules=j=>esc([j.pin&&'固定 '+j.pin,j.tag&&'标签 '+j.tag,j.skill&&'技能 '+j.skill,j.desktop&&'独占桌面'].filter(Boolean).join(' · ')||'自动调度');
const queueWait=(now,since)=>{
  const n=Math.max(0,Math.floor((now-since)/1000));
  if(n<60)return n+' 秒';
  if(n<3600)return Math.floor(n/60)+' 分 '+n%60+' 秒';
  return elapsedLabel(now,since);
};

function queueLayout(){
  return `<div class="qaIntro">
    <a href="#jobs" class="back">‹ 返回任务队列</a>
    <div><small id="qaStamp"></small>${queueButton('Refresh',icon('refresh')+'刷新')}</div>
  </div>
  <form id="qaForm" class="panel" autocomplete="off">
    <div class="qaFind">
      <label class="qaText">${icon('searchIcon')}<input id="qaQ" type="search" maxlength="120" spellcheck="false"
        placeholder="任务 ID、智能体、岗位、技能、标签、设备或应用" aria-label="搜索排队任务" enterkeyhint="search"></label>
      <button type="button" id="qaToggle" aria-controls="qaFilters" aria-expanded="false">${icon('controls')}筛选</button>
      <button id="qaSearch" class="primary">查询</button>
      ${queueButton('Reset','重置','simple')}
    </div>
    <div id="qaFilters">
      <label>派单来源<select id="qaSource">${option('','全部来源')}${options(queueSources)}</select></label>
      <label>固定设备<input id="qaPin" list="qaNodes" maxlength="64" placeholder="精确设备 ID" spellcheck="false"></label>
      <datalist id="qaNodes">${pool.nodes.slice(0,256).map(n=>option(n.id,n.name||n.id)).join('')}</datalist>
      <label>接单状态<select id="qaAvailability">${option('','全部状态')}${options(queueStates)}</select></label>
      <label>主要原因<select id="qaCause">${option('','全部原因')}${options(queueCauses)}</select></label>
      <div class="qaChecks">
        <label class="tick"><input id="qaLong" type="checkbox">超过 5 分钟</label>
        <label class="tick"><input id="qaDesktop" type="checkbox">独占桌面</label>
        <label class="tick"><input id="qaByRole" type="checkbox">按岗位</label>
      </div>
    </div>
    <small id="qaApplied" hidden></small>
  </form>
  <div id="qaResults" aria-live="polite"></div>`;
}

function queueOverview(data,filter){
  const {counts,causes,oldestAt,now,longCount}=data;
  const size=counts.ready+counts.busy+counts.unavailable;
  const metric=(key,label,n,checked,detail)=>`<button type="button" data-state="${key}" aria-pressed="${checked}">
    <span>${label}</span><strong>${n}</strong><small>${detail}</small></button>`;
  const groups=Object.keys(queueCauses).filter(key=>causes[key]>0).sort((a,b)=>causes[b]-causes[a]);
  return `<section class="qaOverview panel">
    <div class="qaCaption"><h2>排队概况 <small>共 ${size} 项</small></h2>
      <small>统计不受接单状态和主要原因筛选影响</small></div>
    <div id="qaSummary">
      ${metric('ready','可领取',counts.ready,filter.availability==='ready','有候选设备')}
      ${metric('busy','资源繁忙',counts.busy,filter.availability==='busy','等待释放资源')}
      ${metric('unavailable','暂不可用',counts.unavailable,filter.availability==='unavailable','需核对条件')}
      ${metric('long','超过 5 分钟',longCount,filter.longWait,oldestAt==null?'暂无等待':'最长 '+queueWait(now,oldestAt))}
    </div>
    <div id="qaCauses"><span>主要原因</span>
      ${groups.map(c=>`<button type="button" data-cause="${c}" aria-pressed="${filter.cause===c}">${queueCauses[c]}<strong>${causes[c]}</strong></button>`).join('')||'<small>暂无排队任务</small>'}
    </div>
  </section>`;
}

function queueRow(j,data){
  const long=data.now-j.since>data.thresholdSeconds*1000;
  const sameDay=new Date(j.since).toDateString()===new Date(data.now).toDateString();
  return `<article class="qaRow" data-id="${esc(j.id)}" data-cause="${esc(j.cause)}">
    <div class="qaSubject"><div>${queueLabel(j)}</div><small>${queueSource(j)}</small><small>${queueRules(j)}</small></div>
    <div class="qaTime" data-long="${long}"><strong>${queueWait(data.now,j.since)}</strong>
      <small title="${date(j.since)}">${sameDay?clock(j.since):date(j.since)} 入队</small></div>
    <div class="qaState">${queueBadge(j.availability)}<small>${j.summary.ready} 台可接 · 空闲 ${j.summary.freeSlots}</small></div>
    <div class="qaReason"><b>${esc(j.reason||queueCauses[j.cause])}</b>
      <small>${esc(j.action||'等待设备领取，最终以实际分配为准。')}</small>
      ${pool.demo&&j.tag==='demo-unmatched'?'<small>体验结束后，请在任务详情取消这项模拟任务。</small>':''}</div>
    <div class="qaControls"><button type="button" data-qa="inspect">查看诊断${icon('next')}</button>
      ${action('job',j.id,'任务详情')}</div>
    <small class="qaId">任务 ID · ${esc(j.id)}</small>
  </article>`;
}

function queueList(data,filter){
  const {items,total,page,pageSize}=data, pages=Math.max(1,Math.ceil(total/pageSize));
  const demo=pool.demo&&!Object.values(filter).some(Boolean)&&page===1;
  const blank=page>1?'这一页已无任务，请返回首页重新查询。':Object.values(filter).some(Boolean)?
    '没有符合这些条件的排队任务，请调整筛选。':'当前没有排队任务。';
  return queueOverview(data,filter)+`
    <div class="qaCaption qaListTitle"><h2>等待明细 <small>${total} 项</small></h2>
      <small>按本轮入队时间从早到晚排列</small></div>
    ${items.length?`<section class="qaRows panel">
      <div class="qaHead"><span>目标 / 来源</span><span>已等待</span><span>接单状态</span><span>原因与建议</span><span>核对</span></div>
      ${items.map(j=>queueRow(j,data)).join('')}</section>`:
      `<div class="qaBlank panel"><strong>${blank}</strong>
        ${demo?'<p>准备一个使用未匹配标签的模拟任务。手动提交后查看排队原因，体验结束请在任务详情取消。</p>'+queueButton('Demo','体验排队诊断','primary'):''}</div>`}
    <div class="qaPaging"><small>第 ${page} / ${pages} 页 · 每页 ${pageSize} 项</small>
      <div><button id="qaFirst" ${page<=1?'disabled':''}>首页</button>
        <button id="qaPrev" ${page<=1?'disabled':''}>上一页</button>
        <button id="qaNext" ${page>=pages?'disabled':''}>下一页</button></div>
    </div>`;
}

function queueAgent(a,n){
  const note=[a.reason!==n.reason&&a.reason,a.action!==n.action&&a.action].filter(Boolean).join(' · ');
  return `<div class="qaAgent" data-id="${esc(a.id)}">
    <div><strong>${esc(a.label||a.id)}</strong>${n.candidate===a.id?'<small>本机候选</small>':''}</div>
    <small>占用 ${a.active} / ${a.limit} · 空闲 ${a.freeSlots}</small>
    ${queueBadge(a.availability)}${note?`<p>${esc(note)}</p>`:''}
  </div>`;
}

function queueOccupants(n,now){
  if(!n.occupants?.length)return '';
  const rows=n.occupants.map(run=>{
    const label=run.desktop?'占用桌面':'占用并发';
    const elapsed=Number.isFinite(run.startedAt)&&run.startedAt<=now?queueWait(now,run.startedAt):'时长未知';
    const title='<strong>'+esc(run.agent||'未记录智能体')+'</strong>';
    const href=run.agent&&run.startedAt!=null&&validExecutionScope({node:n.id,agent:run.agent})?
      executionHash({node:n.id,agent:run.agent,filter:'running'}):'';
    return `<li>
      <span class="${run.desktop?'qaDesk':''}">${label}</span>${title}
      <span>${esc(elapsed)}</span>
      ${href?`<a href="${esc(href)}" aria-label="查看 ${esc(run.agent)} 在 ${esc(n.id)} 的在途执行">执行记录 ${icon('next')}</a>`:''}
    </li>`;
  });
  return `<div class="qaHolders"><b>同机执行中 · ${rows.length}</b>
    <ul>${rows.join('')}</ul><small>按检查时的状态列出，打开记录时任务可能已结束。</small></div>`;
}

function queueNode(n,first,now){
  const agents=n.agents||[];
  return `<details class="qaOption" data-node="${esc(n.id)}" ${first?'open':''}>
    <summary>
      <svg class="qaMac" aria-hidden="true"><use href="#mini"/></svg>
      <span><strong>${esc(n.name||n.id)}</strong>${n.name&&n.name!==n.id?`<small>${esc(n.id)}</small>`:''}</span>
      <span class="qaVerdict">${esc(n.candidate?(n.preferred?'优先 · ':'')+'候选 '+n.candidate:n.reason)}</span>
      ${queueBadge(n.availability)}${icon('next')}
    </summary>
    <div class="qaContents">
      <div class="qaUtil"><span>${n.slots?'设备占用 '+n.active+' / '+n.slots+' · 空闲 '+n.freeSlots:'暂无有效容量'}</span>
        ${findNode(n.id)&&n.cause!=='scope'?`${loadLink(n.id)}<a href="#nodes/${encodeURIComponent(n.id)}">设备详情 ${icon('next')}</a>`:''}</div>
      ${n.action?`<p class="qaHelp">${esc(n.reason)} · ${esc(n.action)}</p>`:''}
      ${queueOccupants(n,now)}
      ${agents.length?`<div class="qaAgents"></div>
        ${agents.length>1?'<small>同机智能体共享设备并发，空闲不能直接相加。</small>':''}`:''}
    </div>
  </details>`;
}

function queueDetail(j){
  const s=j.summary;
  return `<div id="qaDetail" data-id="${esc(j.id)}">
    <section class="qaHero">
      <div class="qaHeroHead"><div>${queueLabel(j)}</div>${queueBadge(j.availability)}</div>
      <p>${queueSource(j)} · ${queueRules(j)}</p>
      <small>已等 ${queueWait(j.now,j.since)} · 优先级 ${j.priority} · 已尝试 ${j.attempts} 次</small>
      <small>任务 ID · ${esc(j.id)}</small>
      <div class="qaAdvice"><strong>${esc(j.reason||queueCauses[j.cause])}</strong>
        <p>${esc(j.action||'等待设备领取，最终以实际分配为准。')}</p></div>
    </section>
    <section class="qaOptions">
      <div class="qaCaption"><h3>授权范围内的设备</h3><small>快照 · ${clock(j.now)}</small></div>
      <p>共 ${s.total} 台 · 可领取 ${s.ready} · 繁忙 ${s.busy} · 不可用 ${s.unavailable} · 空闲 ${s.freeSlots}</p>
      ${j.options.length>8||j.options.some(n=>n.agents.length>8)?`<div class="qaLocal">
        <input id="qaMatch" placeholder="查找设备或智能体" aria-label="查找设备或智能体" type="search" autocomplete="off">
        <select id="qaFilter" aria-label="按设备状态筛选">${option('','全部设备')}${options(queueStates)}</select></div>`:''}
      <div id="qaOptions"></div>
      <button type="button" id="qaMore" hidden>显示更多设备</button>
    </section>
    <div class="qaFoot">${queueButton('Recheck',icon('refresh')+'重新检查')}
      ${button('job',j.id,'任务详情','primary')}</div>
  </div>`;
}

function renderQueueAnalysis(){
  if(!canOperate())return resetQueueAnalysis();
  if(queueSession)return queueSession.sync();
  const host=$('#content'),root=document.createElement('section');
  views.delete(host);
  root.id='qaPage';
  root.innerHTML=queueLayout();
  host.replaceChildren(root);
  const field=name=>root.querySelector('#qa'+name);
  const owner=pool.user.id,access=role();
  const session=queueSession={sync,dispose,offline,refresh};
  const live=()=>queueSession===session&&page==='queue'&&pool?.user.id===owner&&role()===access&&root.isConnected;
  let dirty=false,current=1,version=0,timestamp=null,initialCount,resumePending=false;
  let dialog=null,detailVersion=0,jobId='',left=false;
  const signal=new AbortController();
  // mobile.js revalidates the account on foreground and calls refresh().
  const visibility=()=>{if(document.hidden)hide();};
  document.addEventListener('visibilitychange',visibility,{signal:signal.signal});
  window.addEventListener('pagehide',hide,{signal:signal.signal});

  function dispose(){
    version++;
    signal.abort();
    close();
    root.remove();
  }
  function hide(){
    resumePending=true;
    version++;
    if(dialog)detailError('已切到后台，需重新核对当前候选设备。');
  }
  function offline(){
    if(!live())return;
    resumePending=false;
    if(!dirty)listError('连接已中断，请恢复网络后重新查询。');
    if(dialog)detailError('连接中断，当前可用性尚未确认。');
  }
  function refresh(explicit){
    // If mobile.js skipped resume during another in-flight refresh, finish
    // on that state read. Other background polls do not trigger queue scans.
    if(!live()||document.hidden||(!explicit&&!resumePending))return;
    resumePending=false;
    const reads=[];
    if(dialog&&!left)reads.push(inspect(jobId));
    if(!dirty)reads.push(load(current));
    return Promise.all(reads);
  }
  // A full queue scan is an explicit snapshot. A 3 s heartbeat never fetches
  // every queued task, changes pagination or submits an in-progress filter.
  function sync(){
    if(timestamp===null)return;
    const outdated=pool.now-timestamp>=60000||initialCount!==pool.counts?.queued;
    field('Stamp').textContent='快照 · '+clock(timestamp)+(outdated?' · 建议刷新':'');
    field('Stamp').classList.toggle('qaOld',outdated);
  }
  function read(){
    return {q:field('Q').value.trim(),source:field('Source').value,pin:field('Pin').value.trim(),
      availability:field('Availability').value,cause:field('Cause').value,
      longWait:field('Long').checked,desktop:field('Desktop').checked,byRole:field('ByRole').checked};
  }
  function edit(){
    version++;
    dirty=true;
    timestamp=null;
    field('Stamp').textContent='';
    field('Applied').hidden=true;
    field('Results').innerHTML=empty('筛选条件已更改，点击查询查看结果。');
  }
  function listError(message){
    version++;
    timestamp=null;
    field('Stamp').textContent='';
    field('Results').innerHTML=`<div id="qaListError" class="qaNotice panel" role="alert">
      <p>${esc(message)}</p>${queueButton('ListRetry','重新查询')}</div>`;
  }
  async function load(pageNumber,correctPage=true){
    if(!live())return;
    const filter=read(),{q,pin,source,availability,cause,longWait,desktop,byRole}=filter;
    if([q,pin].some(v=>invalidHistoryInput(v)||/cp_[a-z0-9_-]{43}/i.test(v))||pin&&!portalId.test(pin))
      return listError('请检查搜索内容和完整设备 ID，请勿输入令牌。');
    const ticket=++version;
    current=pageNumber;dirty=false;timestamp=null;
    initialCount=pool.counts?.queued;
    const hint=[queueSources[source],pin&&'固定 '+pin,queueStates[availability],queueCauses[cause],
      longWait&&'超过 5 分钟',desktop&&'独占桌面',byRole&&'按岗位'].filter(Boolean).join(' · ');
    field('Applied').hidden=!hint;
    field('Applied').textContent=hint;
    field('Stamp').textContent='';
    field('Results').innerHTML=empty('正在核对排队任务和授权设备…');
    try{
      const result=await request('queue/analysis',{page:current,...filter});
      if(!live()||version!==ticket)return;
      // Workers can drain the entire last page between two snapshots.
      // Reposition once, without turning an explicit query into polling.
      if(correctPage&&current>1&&!result.items.length){
        const last=Math.max(1,Math.ceil(result.total/result.pageSize));
        if(last<current)return load(last,false);
      }
      field('Results').innerHTML=queueList(result,filter);
      timestamp=result.now;
      sync();
    }catch(error){
      if(live()&&ticket===version)listError(error.status?error.message:'无法读取队列，请检查连接后重试。');
    }
  }
  field('Form').oninput=edit;
  field('Form').onchange=e=>{if(e.target.matches('select,input[type=checkbox]'))edit();};
  field('Form').onsubmit=event=>{event.preventDefault();void load(1);};
  field('Toggle').onclick=()=>{
    const expanded=field('Filters').classList.toggle('expanded');
    field('Toggle').setAttribute('aria-expanded',String(expanded));
  };
  root.addEventListener('click',event=>{
    const b=event.target.closest('button');
    if(!b||!live())return;
    if(b.dataset.state||b.dataset.cause){
      const {state,cause}=b.dataset;
      if(state==='long')field('Long').checked=!field('Long').checked;
      else {
        const input=field(state?'Availability':'Cause');
        field(state?'Cause':'Availability').value='';
        input.value=input.value===(state||cause)?'':state||cause;
      }
      return void load(1);
    }
    if(b.dataset.qa==='inspect')return void inspect(b.closest('.qaRow').dataset.id);
    switch(b.id){
      case 'qaDemo':
        if(pool.demo&&canOperate()&&compose()){
          form.dataset.queueDemo='1';
          form.elements.agent.value='main';
          form.elements.tag.value='demo-unmatched';
          form.elements.prompt.value='排队诊断演示。仅回复「收到」，请勿使用工具或发送外部消息。';
          availability();
        }
        return;
      case 'qaRefresh':case 'qaListRetry':return void load(dirty?1:current);
      case 'qaReset':field('Form').reset();return void load(1);
      case 'qaFirst':case 'qaPrev':case 'qaNext':
        void load(b.id==='qaFirst'?1:current+(b.id==='qaNext'?1:-1));
        return field('Results').scrollIntoView({block:'start'});
    }
  });

  function close(){
    detailVersion++;
    jobId='';left=false;
    if(!dialog)return;
    const old=dialog;
    dialog=null;
    old.close();old.remove();
  }
  function modal(){
    if(!dialog){
      const el=dialog=document.createElement('dialog');
      el.id='qaDialog';
      el.setAttribute('aria-labelledby','qaTitle');
      el.innerHTML=`<div class="qaBar"><h2 id="qaTitle">${icon('clock')}任务排队诊断</h2>
        ${queueButton('Close','关闭','simple')}</div><div id="qaBody"></div>`;
      el.onclose=()=>{if(el===dialog)close();};
      el.onclick=event=>{
        const b=event.target.closest('button');
        if(!b||!live())return;
        if(b.id==='qaClose'||b.dataset.action==='job')return close();
        if(b.id==='qaReturn'){
          close();
          return void load(current);
        }
        if(b.id==='qaRetry'||b.id==='qaRecheck')void inspect(jobId);
      };
      document.body.append(el);
      el.showModal();
    }
    return dialog.querySelector('#qaBody');
  }
  function detailError(message,status){
    detailVersion++;
    if(!live()||!dialog)return;
    left=left||status===409||status===404;
    modal().innerHTML=`<div id="qaError" class="qaNotice" role="alert">
      <p>${esc(message)}</p>
      ${left?queueButton('Return','返回并刷新列表'):queueButton('Retry','重新检查')}
      ${status===409?button('job',jobId,'任务详情','primary'):''}</div>`;
  }
  function showOptions(body,rows,now){
    const box=body.querySelector('#qaOptions'),more=body.querySelector('#qaMore');
    const search=body.querySelector('#qaMatch'),state=body.querySelector('#qaFilter');
    // Only enrich agents in this job's authorized inspection. Never match
    // an unrelated agent installed on the same Mac.
    const devices=new Map(pool.nodes.map(n=>[n.id,n]));
    for(const row of rows){
      const roster=devices.get(row.id)?.machine?.agents||[];
      const names=new Map(roster.map(a=>[a.id,a.name]));
      for(const agent of row.agents)agent.label=agentWithId(names.get(agent.id),agent.id);
    }
    let filtered=[],shown=0;
    function append(){
      const end=Math.min(filtered.length,shown+12);
      while(shown<end){
        const n=filtered[shown];
        box.insertAdjacentHTML('beforeend',queueNode(n,shown===0,now));
        const detail=box.lastElementChild;
        const agents=detail.querySelector('.qaAgents');
        if(agents){
          let count=0;
          const add=()=>{
            if(agents.lastElementChild?.matches('button'))agents.lastElementChild.remove();
            const group=n.agents.slice(count,count+12);
            agents.insertAdjacentHTML('beforeend',group.map(a=>queueAgent(a,n)).join(''));
            count+=group.length;
            if(count<n.agents.length){
              const next=document.createElement('button');
              next.className='simple';next.type='button';next.textContent='更多智能体 · 还剩 '+(n.agents.length-count)+' 个';
              next.onclick=add;
              agents.append(next);
            }
          };
          add();
        }
        shown++;
      }
      more.hidden=shown>=filtered.length;
    }
    function filter(){
      const q=search?.value.trim().toLowerCase();
      const match=label=>label?.toLowerCase().includes(q);
      filtered=rows.flatMap(n=>{
        if(state?.value&&n.availability!==state.value)return [];
        if(!q||match(n.id)||match(n.name))return [n];
        const hits=n.agents.filter(a=>match(a.label));
        if(!hits.length)return (n.occupants||[]).some(a=>match(a.agent))?[n]:[];
        // Put matching agents on the first page without hiding other
        // candidates or changing the scheduler's actual selection.
        return [{...n,agents:[...hits,...n.agents.filter(a=>!match(a.label))]}];
      });
      shown=0;
      box.innerHTML=filtered.length?'':`<p>${rows.length?'没有符合当前筛选的设备。':'当前没有可展示的候选设备。'}</p>`;
      append();
    }
    more.onclick=append;
    if(search)search.oninput=state.onchange=filter;
    filter();
  }
  async function inspect(id){
    if(!live()||!id||document.hidden)return;
    const ticket=++detailVersion;
    jobId=id;
    left=false;
    const body=modal();
    body.innerHTML=empty('正在核对这项任务的实际派单范围…');
    try{
      const data=await request('queue/'+encodeURIComponent(id)+'/inspection');
      if(!live()||ticket!==detailVersion||document.hidden)return;
      if(data.id!==id||!Array.isArray(data.options))throw Error();
      body.innerHTML=queueDetail(data);
      showOptions(body,data.options,data.now);
      dialog.scrollTop=0;
    }catch(error){
      if(live()&&ticket===detailVersion)detailError(error.status?error.message:'未能读取候选设备，请检查网络。',error.status);
    }
  }
  void load(1);
}
